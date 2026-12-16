(() => {
  const bridge = window.remoteAndroid;
  if (!window.remoteCodexMobile || !bridge) return;
  const read = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  };
  const write = (key, value) => localStorage.setItem(key, JSON.stringify(value));
  const agent = { id: 'codex', name: 'Codex', enabled: true, available: true, connected: false };
  let profile = read('android-profile', { mode: 'ssh', sharedServer: true, host: 'Shared Codex server', port: 22, cwd: '/', machine: 'access:android-unpaired', agents: [agent] });
  let sequence = 0, connected = false, active = true, attempted = false, configured = false, metadataTask = null, connectTask = null;
  let disconnectReason = null;
  const callbacks = new Map();
  const maxInFlight = 12;
  const maxRequestBytes = 1024 * 1024;
  const encoder = new TextEncoder();
  const scheduling = new Map();
  let scheduleSnapshot, scheduleRead = 0;
  const scheduleJournal = 'android-schedule-requests';
  const scheduleKey = async value => {
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  };
  async function compactScheduleJournal() {
    const old = read(scheduleJournal, []).filter(entry => entry.key.startsWith('['));
    if (!old.length) return;
    const keys = new Map(await Promise.all(old.map(async entry => [entry.key, await scheduleKey(entry.key)])));
    write(scheduleJournal, read(scheduleJournal, []).map(entry => ({ ...entry, key: keys.get(entry.key) || entry.key })));
  }
  const waiting = new Set();
  const drain = () => {
    for (const call of waiting) {
      if (callbacks.size >= maxInFlight) break;
      waiting.delete(call);
      call.start();
    }
  };
  const listeners = new Set();
  const emit = message => {
    for (const listener of listeners) listener(message);
  };
  const requestFailure = (message, sending) => {
    if (!sending) return new Error(message);
    return Object.assign(new Error('Send was not confirmed. Check the conversation before retrying.'), { sendUnconfirmed: true });
  };
  const request = (method, params = {}, signal, onValidated) => {
    const id = ++sequence;
    const sending = method === 'rpc' && ['turn/start', 'turn/steer'].includes(params.method);
    let cancel;
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const line = JSON.stringify({ id, method, params });
      if (line.length > maxRequestBytes || encoder.encode(line).byteLength > maxRequestBytes) {
        reject(Object.assign(new Error('The request exceeds the 1 MiB limit. Shorten it and try again.'), { requestNotSent: true }));
        return;
      }
      onValidated?.();
      const start = () => {
        const timer = setTimeout(() => {
          callbacks.delete(id);
          reject(requestFailure('The shared server did not respond.', sending));
        }, 95000);
        callbacks.set(id, { resolve, reject, timer, sending });
        try { bridge.postMessage(line); }
        catch (error) { callbacks.delete(id); clearTimeout(timer); reject(error); }
      };
      if (method.startsWith('app/') || callbacks.size < maxInFlight) { start(); return; }
      if (method === 'rpc' && params.method === 'turn/start' && !signal) {
        reject(Object.assign(new Error('Waiting for a mobile send slot.'), { requestNotSent: true, queueRequired: true }));
        return;
      }
      const call = { start, reject };
      waiting.add(call);
      if (signal) {
        cancel = () => { if (waiting.delete(call)) reject(signal.reason); };
        signal.addEventListener('abort', cancel, { once: true });
      }
    }).finally(() => {
      if (cancel) signal.removeEventListener('abort', cancel);
      drain();
    });
  };
  const disconnected = message => {
    if (disconnectReason !== null) return;
    message ||= 'The Android companion connection closed.';
    disconnectReason = message;
    for (const call of waiting) call.reject(Object.assign(new Error(message), { requestNotSent: true }));
    waiting.clear();
    connected = false;
    for (const call of callbacks.values()) {
      clearTimeout(call.timer);
      call.reject(requestFailure(message, call.sending));
    }
    callbacks.clear();
    emit({ method: 'connection/closed', params: { message } });
  };
  bridge.onmessage = event => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.notification) {
      if (message.notification.method === 'connection/closed') disconnected(message.notification.params.message);
      else emit(message.notification);
      return;
    }
    const callback = callbacks.get(message.id);
    if (!callback) return;
    callbacks.delete(message.id);
    clearTimeout(callback.timer);
    if (message.error) {
      const error = requestFailure(message.error, callback.sending && (message.deliveryUnknown || /timed out|disconnected|connection changed/i.test(message.error)));
      if (message.deliveryUnknown) error.deliveryUnknown = true;
      if (message.requestNotSent) error.requestNotSent = true;
      callback.reject(error);
    }
    else callback.resolve(message.result);
  };
  const localPreferences = () => read('android-preferences', {});
  const cachedMetadata = () => read('android-metadata:' + profile.machine, { preferences: {}, pins: [] });
  const refreshMetadata = () => {
    if (!connected) return Promise.resolve(cachedMetadata());
    if (!metadataTask) {
      const scope = profile.machine;
      metadataTask = request('metadata').then(value => {
        if (profile.machine === scope) write('android-metadata:' + scope, value);
        return value;
      }).finally(() => { metadataTask = null; });
    }
    return metadataTask;
  };
  const preferences = async () => ({ theme: 'system', startupProjects: {}, ...localPreferences(), ...(await refreshMetadata()).preferences });
  const draftKey = target => JSON.stringify([target.machine, target.kind, target.threadId || [target.cwd, target.projectId], target.itemId ?? null]);
  const draft = target => {
    const saved = read('android-draft:' + draftKey(target), null)?.draft;
    if (saved) saved.revision ??= 'legacy';
    return saved;
  };
  const saveDraft = (target, patch) => {
    const previous = draft(target);
    const revision = crypto.randomUUID();
    write('android-draft:' + draftKey(target), { target, draft: { images: [], ...previous, ...patch, revision } });
    write('android-last-draft:' + target.machine, target);
    return revision;
  };
  const clearDraft = target => {
    localStorage.removeItem('android-draft:' + draftKey(target));
    const last = read('android-last-draft:' + target.machine, null);
    if (last && draftKey(last) === draftKey(target)) {
      write('android-last-draft:' + target.machine, { ...target, kind: 'composer', itemId: null });
    }
  };
  const connect = () => {
    if (!configured || !active) return Promise.resolve({ connected: false, options: profile });
    if (connectTask) return connectTask;
    disconnectReason = null;
    connectTask = (async () => {
      attempted = true;
      await request('app/connect');
      if (disconnectReason !== null) throw new Error(disconnectReason);
      const server = await request('initialize', { protocol: 1 });
      if (disconnectReason !== null) throw new Error(disconnectReason);
      if (!active) throw new Error('Open the app to connect.');
      profile = server;
      write('android-profile', server);
      connected = true;
      document.body.classList.toggle('server-scheduling', server.serverScheduling === true);
      setTimeout(() => {
        if (!connected) return;
        emit({ method: 'conversations/synced', params: {} });
        emit({ method: 'scheduler/updated', params: {} });
      }, 500);
      return { connected: true, options: server };
    })().catch(error => {
      if (error.deliveryUnknown && disconnectReason !== null) throw new Error(disconnectReason);
      if (!error.deliveryUnknown) disconnectReason ??= error.message;
      throw error;
    }).finally(() => { connectTask = null; });
    return connectTask;
  };

  window.agent = {
    mobile: true,
    settings: async () => {
      void compactScheduleJournal().catch(() => {});
      const settings = await request('app/settings');
      configured = settings.configured;
      return profile;
    },
    providers: async () => [agent],
    connect,
    rpc: (method, params, context) => request('rpc', { method, params, searchPreview: context?.searchPreview }, context?.signal),
    respond: (id, result) => request('respond', { id, result }),
    onNotification: callback => { listeners.add(callback); return () => listeners.delete(callback); },
    copyText: text => request('app/copy', { text }),
    openLink: href => request('app/openLink', { href }),
    linkMenu: href => request('app/copy', { text: href }),
    readImage: async () => { throw new Error('Open remote image attachments on the desktop.'); },
    preferences,
    savePreferences: async (patch, base) => {
      if (patch.messagePin || Object.hasOwn(patch, 'shortcuts') || patch.shortcutMove) {
        const saved = await request('savePreferences', { patch, base });
        write('android-metadata:' + profile.machine, { ...cachedMetadata(), preferences: saved });
        return { ...localPreferences(), ...saved };
      }
      const saved = localPreferences();
      if (patch.conversationNote) {
        const { machine, threadId, text } = patch.conversationNote;
        saved.conversationNotes ||= {};
        saved.conversationNotes[machine] = { ...saved.conversationNotes[machine], [threadId]: text };
      } else if (patch.finishedThread) {
        const { machine, threadId, finished } = patch.finishedThread;
        saved.finishedThreads ||= {};
        const ids = new Set(saved.finishedThreads[machine]);
        if (finished) ids.add(threadId); else ids.delete(threadId);
        saved.finishedThreads[machine] = [...ids];
      } else if (patch.startupProject) {
        const { machine, projectId } = patch.startupProject;
        saved.startupProjects = { ...saved.startupProjects, [machine]: projectId };
      } else Object.assign(saved, patch);
      write('android-preferences', saved);
      return { ...saved, ...cachedMetadata().preferences };
    },
    saveConversationState: ({ machine, unread, completions }) => {
      const saved = localPreferences();
      saved.conversationStates = { ...saved.conversationStates, [machine]: { unread, completions } };
      write('android-preferences', saved);
    },
    pins: async () => (await refreshMetadata()).pins,
    setPin: async (threadId, pinned) => {
      const pins = await request('setPin', { threadId, pinned });
      write('android-metadata:' + profile.machine, { ...cachedMetadata(), pins });
      return pins;
    },
    conversationSync: async () => ({ enabled: false, historyEnabled: false, conflicts: [], catalog: 'android:' + profile.machine }),
    draft: target => {
      if (target.kind === 'composer') write('android-last-draft:' + target.machine, target);
      return draft(target);
    },
    saveDraft,
    draftRevision: target => draft(target)?.revision ?? null,
    saveDraftIfEmpty: (target, patch) => draft(target) ? null : saveDraft(target, patch),
    autosaveDraft: async (target, patch) => saveDraft(target, patch),
    clearDraft,
    consumeDraft: (target, revision) => {
      const saved = draft(target);
      if (!saved) return true;
      if (saved.revision !== revision) return false;
      clearDraft(target);
      return true;
    },
    moveDraft: (source, target, revision) => {
      if (draftKey(source) === draftKey(target)) return null;
      const previous = draft(source);
      if (!previous || revision !== undefined && (previous.revision !== revision || draft(target))) return null;
      const moved = saveDraft(target, previous);
      clearDraft(source);
      return moved;
    },
    lastDraft: machine => {
      const target = read('android-last-draft:' + machine, null);
      return target ? { target, draft: draft(target) || { text: '', images: [] } } : null;
    },
    draftIndicators: async (machine, ids) => ids.filter(threadId => draft({ machine, kind: 'composer', threadId })?.text?.trim()),
    queues: async () => Object.values(read('android-queues', {})),
    saveQueue: async queue => {
      const before = read('android-queues', {});
      const next = { ...before };
      if (queue.messages.length) next[queue.key] = queue; else delete next[queue.key];
      write('android-queues', next);
      const removed = before[queue.key]?.messages.filter(message => !queue.messages.some(saved => saved.draftId === message.draftId));
      if (removed?.length) {
        const entries = read(scheduleJournal, []);
        const retained = entries.filter(entry => !entry.draftId || !removed.some(message => message.draftId === entry.draftId));
        if (retained.length !== entries.length) write(scheduleJournal, retained);
      }
    },
    scheduledTasks: async () => {
      const target = profile, read = ++scheduleRead;
      const cached = scheduleSnapshot?.target === target ? scheduleSnapshot : null;
      if (!connected) return [];
      for (let attempt = 0; attempt < 2; attempt++) {
        const tasks = [];
        let after = '', revision;
        while (connected && target === profile && read === scheduleRead) {
          const page = await request('schedules', { after, revision: cached?.revision });
          if (!connected || target !== profile || read !== scheduleRead) return null;
          if (Array.isArray(page)) return page;
          if (page.unchanged) return cached.tasks;
          if (after && revision !== page.revision) break;
          revision = page.revision;
          tasks.push(...page.tasks);
          if (page.next === null) {
            scheduleSnapshot = { target, revision, tasks };
            return tasks;
          }
          after = page.next;
        }
      }
      return null;
    },
    scheduleMessage: async (message, hours) => {
      const target = profile;
      const draftId = typeof message.draftId === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(message.draftId) ? message.draftId : null;
      const identity = JSON.stringify([target.machine, message.thread.id, hours, message.input, message.turnSettings]);
      const key = await scheduleKey(identity);
      if (!connected || profile !== target) throw new Error('Reconnect before scheduling this message.');
      const inFlight = draftId ? `${draftId}:${key}` : key;
      if (scheduling.has(inFlight)) return scheduling.get(inFlight);
      const task = (async () => {
        const pending = read(scheduleJournal, []);
        const legacy = pending.find(entry => !entry.draftId && (entry.key === key || entry.key === identity));
        let known = draftId ? pending.find(entry => entry.draftId === draftId) : legacy;
        if (draftId && message.scheduleHours && !known && !legacy && !target.scheduleDraftMatching) {
          throw new Error('Update the Android companion to check the earlier schedule before retrying. Your draft was kept.');
        }
        if (!known && draftId && legacy) {
          const saved = await request('scheduleIdentity', { id: legacy.id, threadId: message.thread.id, draftId }).catch(error => {
            if (error.message === 'Unsupported mobile operation.') return null;
            throw error;
          });
          if (!connected || profile !== target) throw new Error('Reconnect before scheduling this message.');
          if (saved?.matches) known = legacy;
          if (saved?.matches == null && !window.confirm('An older matching schedule may already exist. Create a separate schedule for this draft?')) {
            throw new Error('Check Scheduled messages or conversation history for the earlier request. Your draft was kept.');
          }
        }
        const id = known?.id || draftId || crypto.randomUUID();
        const forget = () => {
          const entries = read(scheduleJournal, []);
          if (entries.some(entry => entry.id === id)) write(scheduleJournal, entries.filter(entry => entry.id !== id));
        };
        const result = await request('scheduleCreate', { message, hours, id }, undefined, () => {
          const entries = read(scheduleJournal, []);
          if (!known && !draftId) write(scheduleJournal, [...entries, { key, id }]);
          if (known && draftId && !known.draftId) {
            write(scheduleJournal, entries.map(entry => entry.id === id ? { ...entry, draftId } : entry));
          }
        }).catch(error => {
          if (!known && error.requestNotSent) forget();
          throw error;
        });
        if (draftId && result.status) {
          const payload = JSON.stringify([message.input, message.turnSettings]);
          const text = message.input.length === 1 && message.input[0]?.type === 'text' && message.input[0].text;
          const matches = result.message && JSON.stringify([result.message.input, result.message.turnSettings]) === payload ||
            result.requestHash && result.requestHash === await scheduleKey(payload) ||
            !result.message && !result.requestHash && typeof text === 'string' && result.prompt === text.trim();
          if (!matches) throw new Error('A schedule already exists for this draft. Check Scheduled messages or conversation history. Your current changes were kept.');
        }
        const queue = draftId && read('android-queues', {})[`${target.machine}:${message.thread.id}`];
        if (!known || !queue?.messages.some(entry => entry.draftId === draftId)) forget();
        return result;
      })().finally(() => scheduling.delete(inFlight));
      scheduling.set(inFlight, task);
      return task;
    },
    scheduledTask: (id, token) => request('scheduleGet', { id, token }),
    editScheduledTask: (id, patch, token) => request('scheduleEdit', { id, patch, token }),
    cancelScheduledTask: id => request('scheduleCancel', { id }),
    sendScheduledTaskNow: id => request('scheduleRunNow', { id }),
    dismissScheduledTask: id => {
      if (!window.confirm('Have you checked the history for this delivery?')) return;
      return request('scheduleDismiss', { id });
    },
    editLock: (threadId, token) => request('editLock', { threadId, token })
  };

  window.pauseRemoteAndroid = () => {
    active = false;
    if (connected || connectTask) disconnected('Paused. Reconnect to check for new messages.');
  };
  window.resumeRemoteAndroid = () => {
    active = true;
    if (configured && attempted && !connected && !connectTask && typeof state !== 'undefined' && !state.connecting) void window.connectAndroid();
  };
  window.connectAndroid = () => {
    if (!configured) return request('app/pair');
    if (typeof state !== 'undefined' && state.options) return connectRenderer();
  };
  async function connectRenderer() {
    // The renderer owns conversation selection and restoration.
    return window.remoteCodexConnect();
  }

  addEventListener('DOMContentLoaded', () => {
    document.body.dataset.mobile = '';
    document.querySelector('#prompt').placeholder = 'Message Codex…';
    const header = document.querySelector('main > header');
    const sidebar = document.querySelector('.sidebar');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mobile-drawer-toggle subtle';
    button.setAttribute('aria-label', 'Conversations');
    button.setAttribute('aria-expanded', 'false');
    button.textContent = '☰';
    header.prepend(button);
    const drawer = open => {
      document.body.classList.toggle('drawer-open', open);
      button.setAttribute('aria-expanded', String(open));
      sidebar.inert = !open;
    };
    drawer(false);
    button.onclick = () => drawer(!document.body.classList.contains('drawer-open'));
    sidebar.addEventListener('click', event => {
      if (event.target.closest('.thread,#new-chat,.project-new')) drawer(false);
    });
    document.querySelector('#open-settings').onclick = () => request('app/pair');
    document.querySelector('#connect').onclick = () => window.connectAndroid();
    addEventListener('keydown', event => { if (event.key === 'Escape') drawer(false); });

    let press, consumed = false;
    const cancelPress = () => { clearTimeout(press); press = null; };
    let x, y;
    document.addEventListener('pointerdown', event => {
      cancelPress(); consumed = false;
      const target = event.target.closest('.thread,#shortcut-buttons button');
      if (event.pointerType !== 'touch' || !target) return;
      x = event.clientX; y = event.clientY;
      press = setTimeout(() => {
        consumed = true;
        target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
      }, 500);
    });
    document.addEventListener('pointermove', event => { if (Math.abs(event.clientX - x) > 8 || Math.abs(event.clientY - y) > 8) cancelPress(); });
    document.addEventListener('pointerup', cancelPress);
    document.addEventListener('pointercancel', cancelPress);
    document.addEventListener('click', event => {
      if (consumed) { event.preventDefault(); event.stopImmediatePropagation(); consumed = false; }
    }, true);
    setInterval(() => {
      if (!connected || document.hidden) return;
      emit({ method: 'conversations/synced', params: {} });
      emit({ method: 'scheduler/updated', params: {} });
    }, 15000);
  });
})();
