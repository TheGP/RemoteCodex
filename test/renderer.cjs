const { BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

async function checks(makeAndroidBridge) {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const results = [];
  completionSound.audio = { volume: 0, currentTime: 0, pause() {}, play: async () => {} };
  api.editLock = async (_threadId, token) => token ? undefined : 'test-edit-lock';
  const diagnostics = [];
  api.log = (event, details) => diagnostics.push({ event, details: structuredClone(details) });
  const connectedBeforeNetwork = state.connected;
  globalThis.dispatchEvent(new Event('offline')); globalThis.dispatchEvent(new Event('online'));
  check(diagnostics.some(entry => entry.event === 'network.offline') && diagnostics.some(entry => entry.event === 'network.online') && state.connected === connectedBeforeNetwork, 'Network diagnostics are missing or changed the connection');
  results.push('online/offline events are logged without changing the connection');
  let savedPreferences = { theme: 'system', startupProjects: {}, conversationStates: {}, threadOrders: {}, threadOrderCutoffs: {} };
  api.saveConversationState = value => { savedPreferences.conversationStates[value.machine] = { unread: [...value.unread], completions: { ...value.completions } }; };
  api.preferences = async () => structuredClone(savedPreferences);
  api.savePreferences = async patch => {
    if (patch.theme) savedPreferences.theme = patch.theme;
    if (patch.fileOpener) savedPreferences.fileOpener = patch.fileOpener;
    if ('completionSound' in patch) savedPreferences.completionSound = patch.completionSound;
    if ('completionVolume' in patch) savedPreferences.completionVolume = patch.completionVolume;
    if ('historySyncMinutes' in patch) savedPreferences.historySyncMinutes = patch.historySyncMinutes;
    if ('skipTestDiffs' in patch) savedPreferences.skipTestDiffs = patch.skipTestDiffs;
    if (patch.conversationNote) {
      const { machine, threadId, text } = patch.conversationNote;
      savedPreferences.conversationNotes ||= {}; savedPreferences.conversationNotes[machine] ||= {};
      if (text.trim()) savedPreferences.conversationNotes[machine][threadId] = text.trim(); else delete savedPreferences.conversationNotes[machine][threadId];
    }
    if (patch.finishedThread) {
      const { machine, threadId, finished } = patch.finishedThread;
      const ids = new Set(savedPreferences.finishedThreads?.[machine] || []);
      if (finished) ids.add(threadId); else ids.delete(threadId);
      savedPreferences.finishedThreads = { ...savedPreferences.finishedThreads, [machine]: [...ids] };
    }
    if (patch.messagePin) {
      const { machine, threadId, itemId, turnId, preview, pinned } = patch.messagePin;
      savedPreferences.messagePins ||= {}; savedPreferences.messagePins[machine] ||= {};
      const pins = (savedPreferences.messagePins[machine][threadId] || []).filter(pin => pin.itemId !== itemId);
      if (pinned) pins.push({ itemId, turnId, preview });
      savedPreferences.messagePins[machine][threadId] = pins;
    }
    if (patch.shortcuts) savedPreferences.shortcuts = structuredClone(patch.shortcuts);
    if (patch.shortcutMove) {
      check(Object.keys(patch).length === 1, 'Reordering submitted a stale shortcut snapshot');
      const { id, targetId, after } = patch.shortcutMove;
      const shortcut = savedPreferences.shortcuts.find(item => item.id === id);
      const next = savedPreferences.shortcuts.filter(item => item !== shortcut);
      const target = next.findIndex(item => item.id === targetId);
      if (shortcut && target >= 0) { next.splice(target + Number(after), 0, shortcut); savedPreferences.shortcuts = next; }
    }
    if (patch.startupProject) {
      const { machine, projectId } = patch.startupProject;
      if (projectId === null) delete savedPreferences.startupProjects[machine]; else savedPreferences.startupProjects[machine] = projectId;
    }
    if (patch.threadOrder) {
      const { machine, projectId, ids, cutoff } = patch.threadOrder;
      if (ids !== undefined) savedPreferences.threadOrders[machine] = { ...savedPreferences.threadOrders[machine], [projectId]: [...ids] };
      if (cutoff !== undefined && (ids !== undefined || savedPreferences.threadOrderCutoffs[machine]?.[projectId] === undefined)) savedPreferences.threadOrderCutoffs[machine] = { ...savedPreferences.threadOrderCutoffs[machine], [projectId]: cutoff };
    }
    return structuredClone(savedPreferences);
  };
  {
    const previous = { thread: state.thread, threads: state.threads, options: state.options, pinnedIds: state.pinnedIds, finishing: state.finishing };
    const previousFinished = preferences.finishedThreads, writer = api.savePreferences;
    state.options = { mode: 'local' }; state.thread = { id: 'manual-done', name: 'A finished conversation' };
    state.threads = [state.thread]; state.pinnedIds = new Set([state.thread.id]);
    renderThreads(); updateBusy();
    check(!$('mark-finished').hidden && $('mark-finished').textContent === 'Mark finished', 'Finished button missing from selected conversation');
    const order = [...$('threads').querySelectorAll('.thread')].map(row => row.dataset.threadId).join();
    const beforeUnread = [...state.unread].join(), beforeWorking = [...state.active].join();
    await $('mark-finished').onclick();
    const row = () => $('threads').querySelector('[data-thread-id="manual-done"]');
    check(row().classList.contains('is-finished') && $('mark-finished').getAttribute('aria-pressed') === 'true' && $('mark-finished').title === 'Mark unfinished', 'Finished mark did not mute the title or expose undo');
    check(getComputedStyle(row().querySelector('strong')).color === getComputedStyle($('mark-finished')).color, `Pinned finished title did not use the muted color: ${getComputedStyle(row().querySelector('strong')).color} vs ${getComputedStyle($('mark-finished')).color}`);
    check([...state.unread].join() === beforeUnread && [...state.active].join() === beforeWorking && [...$('threads').querySelectorAll('.thread')].map(row => row.dataset.threadId).join() === order, 'Finished mark changed unread state, running work, or list order');
    preferences.finishedThreads = structuredClone((await api.preferences()).finishedThreads); renderThreads();
    check(row().classList.contains('is-finished'), 'Reloading preferences lost the finished mark');
    state.options = { mode: 'ssh', host: 'other-computer', port: 22, user: 'test' }; renderThreads();
    check(!row().classList.contains('is-finished'), 'Finished mark leaked into another machine');
    state.options = { mode: 'local' }; renderThreads();
    api.savePreferences = async () => { throw new Error('Disk full'); };
    await $('mark-finished').onclick();
    check(row().classList.contains('is-finished') && !$('mark-finished').disabled, 'Failed finished save lost its mark or disabled retry');
    api.savePreferences = writer; $('error').hidden = true;
    await $('mark-finished').onclick();
    check(!row().classList.contains('is-finished'), 'Finished mark could not be undone');
    let releaseSave; api.savePreferences = patch => new Promise(resolve => { releaseSave = () => writer(patch).then(resolve); });
    const saving = $('mark-finished').onclick();
    check($('mark-finished').disabled, 'Finished save allowed duplicate clicks');
    state.thread = { id: 'different-chat', name: 'Still open' }; renderFinishedButton();
    releaseSave(); await saving;
    check(!$('mark-finished').disabled && $('mark-finished').getAttribute('aria-pressed') === 'false' && savedPreferences.finishedThreads['access:local'].includes('manual-done'), 'Switching chats during save marked the wrong chat');
    state.thread = null; renderFinishedButton(); check($('mark-finished').hidden, 'Finished control appeared without a conversation');
    api.savePreferences = writer; preferences.finishedThreads = previousFinished; delete savedPreferences.finishedThreads;
    Object.assign(state, previous); renderThreads(); updateBusy();
    results.push('manual finished marks mute pinned and normal titles, persist, undo, stay machine-scoped, preserve running/unread state, handle save errors and chat switches');
  }
  const savedQueues = new Map();
  api.saveQueue = async queue => { const saved = structuredClone(queue); if (saved.messages.length) savedQueues.set(saved.key, saved); else savedQueues.delete(saved.key); };
  api.queues = async () => [...savedQueues.values()].map(queue => structuredClone(queue));
  {
    const methods = ['scheduleSharing', 'scheduleStorage', 'saveScheduleSharing', 'syncSchedules', 'scheduledTasks', 'dismissScheduledTask', 'connect', 'disconnect'];
    const previousApi = Object.fromEntries(methods.map(method => [method, api[method]]));
    const previousOptions = state.options, previousThread = state.thread, previousConnected = state.connected, previousTasks = schedules.tasks, previousPrompt = $('prompt').value;
    const connection = { mode: 'local', host: 'agent-host', port: 22, cwd: '/root', localCwd: '/work/project', key: '' };
    const thread = { id: 'sharing-live-chat', cwd: '/work/project', name: 'Keep this chat running' };
    state.options = connection; state.thread = thread; state.connected = true;
    state.active.set(thread.id, 'sharing-live-turn'); state.active.set('sharing-background-chat', 'sharing-background-turn');
    $('prompt').value = 'Keep this unsent text';
    let sharing = { enabled: false, host: 'schedule-host', port: 2222, key: '/keys/storage', folder: '/srv/sync storage', connected: false, error: null };
    let sharedTasks = [], connects = 0, disconnects = 0, syncs = 0;
    const saved = [], dismissed = [];
    api.scheduleSharing = async () => ({ ...sharing });
    api.scheduleStorage = async () => ({ directory: sharing.folder, bytes: 1572864, complete: true });
    api.saveScheduleSharing = async value => { saved.push(structuredClone(value)); sharing = { ...value, connected: true, error: null }; return sharing; };
    api.syncSchedules = async () => { syncs++; return []; };
    api.scheduledTasks = async () => structuredClone(sharedTasks);
    api.dismissScheduledTask = async id => { dismissed.push(id); sharedTasks = sharedTasks.filter(task => task.id !== id); };
    api.connect = async () => { connects++; throw new Error('Agent connection must stay untouched'); };
    api.disconnect = async () => { disconnects++; throw new Error('Agent connection must stay untouched'); };
    const unchanged = () => state.options === connection && state.thread === thread && state.active.get(thread.id) === 'sharing-live-turn' && state.active.get('sharing-background-chat') === 'sharing-background-turn' && $('prompt').value === 'Keep this unsent text' && !connects && !disconnects;
    openSettings(); await Promise.resolve();
    check($('settings-dialog').open && !$('share-schedules').checked && $('schedule-host').value === 'schedule-host' && $('schedule-port').value === '2222' && $('schedule-key').value === '/keys/storage' && $('sync-schedules').disabled && $('schedule-sync-status').textContent === 'Sharing off' && !$('schedule-sharing-form').closest('#settings-form') && unchanged(), 'Opening schedule sharing changed the agent connection or omitted its independent storage settings');
    check($('schedule-folder').value === '/srv/sync storage' && $('schedule-folder-size').textContent === '—' && ($('schedule-sharing-form').compareDocumentPosition($('completion-sound')) & Node.DOCUMENT_POSITION_FOLLOWING), 'Sync destination is missing or hidden below other settings');
    const historyInterval = $('history-sync-interval');
    check(historyInterval.value === '10' && historyInterval.options.length === 2, 'History sync did not default to the ten-minute option');
    for (const value of ['0', '10']) {
      historyInterval.value = value; await historyInterval.onchange();
      check(!historyInterval.disabled && (await api.preferences()).historySyncMinutes === Number(value) && !saved.length && unchanged(), 'Updating the history sync interval changed the connection or failed to save');
    }
    $('share-schedules').checked = true; $('schedule-host').value = 'other-storage'; $('schedule-port').value = '2200'; $('schedule-key').value = '/keys/other-storage'; $('schedule-folder').value = '/srv/other folder';
    await $('schedule-sharing-form').onsubmit({ preventDefault() {} });
    check(saved.length === 1 && JSON.stringify(saved[0]) === JSON.stringify({ enabled: true, host: 'other-storage', port: 2200, key: '/keys/other-storage', folder: '/srv/other folder' }) && $('schedule-sync-status').textContent.includes('Connected') && !$('save-schedule-sharing').disabled && !$('sync-schedules').disabled && unchanged(), 'Saving sharing reconnected agents, changed running chats, or saved the wrong storage settings');
    check($('schedule-folder-size').textContent === '1.5 MB' && $('schedule-resolved-folder').textContent === '/srv/other folder' && !$('schedule-resolved-folder').hidden, 'Folder size or resolved server path is missing');
    api.scheduleStorage = async () => ({ directory: sharing.folder, bytes: 2048, complete: false }); await fillScheduleSharing();
    check($('schedule-folder-size').textContent === 'At least 2 KB', 'A capped scan presented an incomplete size as exact');
    api.scheduleStorage = async () => { throw new Error('Size is unavailable'); }; await fillScheduleSharing();
    check($('schedule-folder-size').textContent.includes('Unavailable') && unchanged(), 'Folder size errors changed the agent connection or stayed invisible');
    api.scheduleStorage = async () => ({ directory: sharing.folder, bytes: 1572864, complete: true });
    await $('sync-schedules').onclick();
    check(syncs === 1 && unchanged(), 'Syncing schedules restarted the agent connection or changed live chat state');
    api.saveScheduleSharing = async () => { throw new Error('Schedule storage save failed'); };
    await $('schedule-sharing-form').onsubmit({ preventDefault() {} });
    check($('schedule-sync-status').textContent.includes('Schedule storage save failed') && !$('save-schedule-sharing').disabled && unchanged(), 'A sharing save failure disappeared or affected agent chats');
    api.syncSchedules = async () => { throw new Error('Schedule storage is offline'); };
    await $('sync-schedules').onclick();
    check($('schedule-sync-status').textContent.includes('Schedule storage is offline') && !$('sync-schedules').disabled && unchanged(), 'A schedule sync failure disappeared, left sync disabled, or affected agent chats');
    sharing.error = 'Waiting for network'; await fillScheduleSharing();
    check($('schedule-sync-status').textContent.includes('Waiting to sync') && $('schedule-sync-status').textContent.includes('Waiting for network'), 'A schedule server status error was hidden');
    const task = { machine: accessKey(), threadId: thread.id, cwd: thread.cwd, runAt: new Date(Date.now() + 3600000).toISOString(), shared: true };
    sharedTasks = [
      { ...task, id: 'sharing-pending', prompt: 'Pending shared message', status: 'pending' },
      { ...task, id: 'sharing-claimed', prompt: 'Claimed shared message', status: 'claimed' },
      { ...task, id: 'sharing-unconfirmed', prompt: 'Unconfirmed shared message', status: 'unconfirmed' },
      { ...task, id: 'sharing-review', prompt: 'Review shared message', status: 'sent', needsReview: true }
    ];
    await refreshSchedules();
    const row = prompt => [...$('scheduled-messages').children].find(element => element.textContent.includes(prompt));
    check(row('Pending shared message').querySelector('button').textContent === 'Edit' && !row('Claimed shared message').querySelector('button') && row('Claimed shared message').textContent.includes('Preparing scheduled message'), 'Claimed shared work remained editable or pending shared editing disappeared');
    for (const prompt of ['Unconfirmed shared message', 'Review shared message']) {
      const button = row(prompt).querySelector('button');
      check(button.textContent === 'Check delivery', 'Uncertain shared work omitted its delivery review action');
      await button.onclick();
      check(!row(prompt), 'Acknowledging uncertain shared work did not refresh its row');
    }
    check(dismissed.join() === 'sharing-unconfirmed,sharing-review' && unchanged(), 'Delivery review called the wrong API or changed the agent connection');
    $('settings-dialog').close();
    for (const method of methods) { if (previousApi[method] === undefined) delete api[method]; else api[method] = previousApi[method]; }
    state.active.delete(thread.id); state.active.delete('sharing-background-chat'); state.options = previousOptions; state.thread = previousThread; state.connected = previousConnected;
    schedules.tasks = previousTasks; $('prompt').value = previousPrompt; renderSchedules(); $('error').hidden = true;
  }
  results.push('shared schedule settings open, save and sync independently of agent connections; server errors stay visible, claimed tasks cannot be edited, and uncertain deliveries use the review API');
  {
    const getSettings = api.settings, previousOptions = state.options;
    state.options = { mode: 'ssh', host: 'user@test', port: 22, cwd: '/home/user', key: '', sharedServer: true };
    let problem = 'The companion database uses the old sync folder.';
    api.settings = async () => ({ ...state.options, androidCompanionIssue: problem });
    openSettings(); await Promise.resolve();
    const issue = $('android-companion-issue');
    check(!issue.hidden && issue.textContent.includes(problem), 'Opening settings omitted the Android companion setup issue');
    problem = '';
    handleNotification({ method: 'android/companion/status' }); await Promise.resolve();
    check(issue.hidden && issue.textContent === '', 'Settings kept showing the Android companion setup issue after recovery');
    $('settings-dialog').close();
    api.settings = getSettings;
    state.options = previousOptions;
    results.push('Android companion setup errors appear in settings and clear after recovery');
  }
  const permissionControl = $('permissions');
  const promptControl = $('prompt');
  permissionControl.value = 'read-only';
  renderItem({ id: 'unsafe-message', type: 'agentMessage', text: '<select id="permissions" hidden><option value="danger-full-access" selected>Full</option></select><textarea id="prompt" hidden>Injected prompt</textarea><p id="workspace" name="host">Text</p><img src="x" onerror="alert(1)"><script>alert(1)</script>' });
  check(document.getElementById('permissions') === permissionControl, 'Reply replaced the permission control');
  check(document.getElementById('prompt') === promptControl, 'Reply replaced the prompt control');
  check(!$('messages').querySelector('[id],[name],select,textarea,img,script,form,input,button'), 'Unsafe reply markup survived');
  check(policy().sandbox === 'read-only', 'Reply changed read-only access');
  const collision = document.createElement('select');
  collision.id = 'permissions'; collision.add(new Option('Full access', 'danger-full-access')); $('messages').prepend(collision);
  check($('permissions') === permissionControl && policy().sandbox === 'read-only', 'Control references are not trusted');
  collision.remove();
  permissionControl.value = '';
  let invalidRejected = false;
  try { policy(); } catch { invalidRejected = true; }
  check(invalidRejected, 'Invalid permissions failed open');
  permissionControl.value = 'read-only';
  results.push('reply HTML cannot change controls or permissions');
  {
    const id = 'streamed-markdown-selection';
    const source = 'First **paragraph** with a [reference].\n\nCurrent output';
    const show = text => renderItem({ id, type: 'agentMessage', text }, false, 'markdown-test-turn', $('messages'), false, true);
    const { body } = show(source);
    const selection = document.getSelection(), first = body.firstElementChild;
    selection.selectAllChildren(first);
    show(source + ' keeps growing.');
    check(body.firstElementChild === first && selection.toString() === 'First paragraph with a [reference].' && body.lastElementChild.textContent === 'Current output keeps growing.', 'A tail update lost the earlier selection or stopped streaming');
    const selected = body.lastElementChild;
    selection.selectAllChildren(selected);
    const continued = source + ' keeps growing. It finishes.\n\nNew paragraph';
    show(continued);
    check(body.children[1] === selected && selection.toString() === 'Current output keeps growing.' && body.lastElementChild.textContent === 'New paragraph', 'Selecting the growing paragraph blocked the next paragraph');
    show(continued + ' keeps growing too.');
    check(body.children[1] === selected && selection.toString() === 'Current output keeps growing.' && body.lastElementChild.textContent === 'New paragraph keeps growing too.', 'Later deltas changed the selection or stopped rendering');
    selection.selectAllChildren(body.lastElementChild);
    document.dispatchEvent(new Event('selectionchange'));
    check(body.children[1].textContent === 'Current output keeps growing. It finishes.' && selection.toString() === 'New paragraph keeps growing too.', 'Moving the selection did not update the released paragraph');
    const finalText = continued + ' ends here.\n\n[reference]: https://example.com/reference';
    renderItem({ id, type: 'agentMessage', text: finalText }, false, 'markdown-test-turn');
    check(selection.toString() === 'New paragraph keeps growing too.', 'A final Markdown update replaced the selected text');
    selection.removeAllRanges();
    document.dispatchEvent(new Event('selectionchange'));
    check(body.querySelector('a')?.getAttribute('href') === 'https://example.com/reference' && body.lastElementChild.textContent === 'New paragraph ends here.', 'Releasing a selection lost final output or a reference link');
    state.items.get(id).element.remove(); state.items.delete(id);
  }
  results.push('streaming preserves selected text and updates the rest of the message, including final reference links');
  {
    const selection = document.getSelection();
    const bodySuffix = '\n\n~~Final~~ https://example.com/next';
    const cases = [
      { id: 'streamed-heading', start: 'Summary', rest: '\n=======', selector: 'h1' },
      { id: 'streamed-table', start: '| Item | Status |', rest: '\n| --- | --- |\n| First | Done |', selector: 'table' }
    ];
    for (const { id, start, rest, selector } of cases) {
      const show = text => renderItem({ id, type: 'agentMessage', text }, false, 'markdown-test-turn', $('messages'), false, true);
      const { body } = show(start);
      const original = body.firstElementChild;
      selection.selectAllChildren(original);
      show(start + rest + bodySuffix);
      check(body.firstElementChild === original && selection.toString() === start
        && body.querySelector('del')?.textContent === 'Final' && body.querySelector('a')?.href === 'https://example.com/next',
        'Changing the selected Markdown block type interrupted later formatted output or replaced the selection');
      selection.removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
      const history = document.createElement('div');
      markdown(history, start + rest + bodySuffix);
      check(body.firstElementChild.matches(selector) && body.innerHTML === history.innerHTML, 'Final streamed Markdown did not match formatted history');
      const record = state.items.get(id);
      record.element.remove(); state.items.delete(id);
    }
  }
  results.push('Markdown tables, heading conversions, strikethrough and autolinks render in history and during selection-preserving streams');



  const openedLinks = []; const priorOpenLink = api.openLink;
  api.openLink = async href => { openedLinks.push(href); };
  const linkedReply = renderItem({ id: 'browser-link', type: 'agentMessage', text: '[**Open locally**](http://localhost:5173/?view=graphs#hover)' });
  const browserLink = linkedReply.body.querySelector('a'); const locationBeforeLink = location.href;
  state.active.set('link-background-task', 'keep-running');
  for (const modifiers of [{}, { ctrlKey: true }, { metaKey: true }]) {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...modifiers });
    browserLink.querySelector('strong').dispatchEvent(event);
    check(event.defaultPrevented, 'Reply link could navigate away from the app');
  }
  const middleLink = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }); browserLink.dispatchEvent(middleLink);
  browserLink.click();
  browserLink.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 2 }));
  await Promise.resolve();
  check(openedLinks.length === 5 && openedLinks.every(href => href === 'http://localhost:5173/?view=graphs#hover') && middleLink.defaultPrevented, 'Normal, modified, middle, or keyboard link activation did not use the browser bridge');
  check(location.href === locationBeforeLink && linkedReply.element.isConnected && state.active.get('link-background-task') === 'keep-running' && document.getElementById('permissions') === permissionControl, 'Opening a link changed the chat or interrupted activity');
  api.openLink = async () => { throw new Error('Browser could not be opened'); };
  browserLink.click(); await Promise.resolve();
  check(!$('error').hidden && $('error-text').textContent.includes('Browser could not be opened'), 'Failed browser launch disappeared silently');
  state.active.delete('link-background-task'); $('error').hidden = true;
  if (priorOpenLink) api.openLink = priorOpenLink; else delete api.openLink;
  results.push('web links open through the browser bridge for normal, modified, middle, and keyboard clicks without navigating the app or interrupting chats; launch failures remain visible');

  const fileLinkOptions = state.options; const fileLinkThread = state.thread;
  state.options = { mode: 'local' }; state.thread = { id: 'file-link-chat', cwd: '/work/project' };
  const fileLinks = [];
  api.openLink = async (href, context) => fileLinks.push({ href, context });
  const fileReply = renderItem({ id: 'file-link-reply', type: 'agentMessage', text: '[Code](/work/project/src/a.ts:12:3) · [Relative](src/a.ts#L12) · [File URL](file:///work/project/src/a.ts#L12) · [Windows](C:/work/a.ts:2) · [Bare](submitAppeal.ts:77) · [Column](submitAppeal.ts:77:3) · [Unsafe](javascript:alert) · [Number](javascript:77) · [Command](command:execute)' });
  const safeFileLinks = [...fileReply.body.querySelectorAll('a[href]')];
  check(safeFileLinks.length === 6, 'File links were stripped or unsafe protocols survived Markdown rendering: ' + safeFileLinks.map(link => link.getAttribute('href')).join(', '));
  state.thread = { id: 'changed-file-link-chat', cwd: '/other/project' };
  for (const link of safeFileLinks) link.click();
  await Promise.resolve();
  check(fileLinks.length === 6 && fileLinks.every(entry => entry.context.machine === 'access:local' && entry.context.cwd === '/work/project'), 'File clicks lost their original conversation machine or folder');
  check(fileLinks[0].href.endsWith(':12:3') && fileLinks[2].href.startsWith('file:///'), 'File links lost their line/column or file URL');
  check(fileLinks[4].href === './submitAppeal.ts:77' && fileLinks[5].href === './submitAppeal.ts:77:3', 'Bare filename links were mistaken for URL schemes');
  const filePreferenceWriter = api.savePreferences;
  check(!$('file-opener').closest('form'), 'File opener changes can submit the connection form');
  for (const opener of ['gitferry', 'antigravity', 'reveal', 'vscode']) {
    $('file-opener').value = opener; await $('file-opener').onchange(); fillSettings(state.options);
    check(preferences.fileOpener === opener && $('file-opener').value === opener, 'File opener did not persist or restore in Settings');
  }
  api.savePreferences = async () => { throw new Error('Preference write failed'); };
  $('file-opener').value = 'gitferry'; await $('file-opener').onchange();
  check($('file-opener').value === 'vscode' && !$('file-opener').disabled && !$('error').hidden, 'A failed opener save lost the previous setting or failed silently');
  api.savePreferences = filePreferenceWriter; state.options = fileLinkOptions; state.thread = fileLinkThread;
  if (priorOpenLink) api.openLink = priorOpenLink; else delete api.openLink;
  $('error').hidden = true;
  results.push('file links preserve local/relative/file-URL/Windows paths and positions, remember their chat context, reject unsafe protocols, and use a persistent opener setting outside the connection form');

  const recovering = { threadId: 'network-recovery', turnId: 'network-recovery-turn' };
  const previousRecoveryThread = state.thread;
  state.thread = { id: recovering.threadId, cwd: '/tmp' };
  const reconnecting = () => handleNotification({ method: 'error', params: { ...recovering, willRetry: true, error: { message: 'Reconnecting... waiting for network' } } });
  reconnecting();
  check(!$('error').hidden, 'The reconnecting warning was not shown');
  for (const notification of [
    { method: 'item/agentMessage/delta', params: { ...recovering, threadId: 'other-chat', delta: 'Other chat' } },
    { method: 'item/agentMessage/delta', params: { ...recovering, turnId: 'old-turn', delta: 'Old turn' } },
    { method: 'thread/status/changed', params: { threadId: recovering.threadId, status: { type: 'active' } } },
    { method: 'item/commandExecution/outputDelta', params: { ...recovering, delta: 'Local output' } }
  ]) {
    handleNotification(notification);
    check(!$('error').hidden, 'Unrelated activity cleared the reconnecting warning');
  }
  for (const notification of [
    { method: 'item/agentMessage/delta', params: { ...recovering, delta: 'Recovered response' } },
    { method: 'item/reasoning/summaryTextDelta', params: { ...recovering, delta: 'Recovered thinking' } },
    { method: 'item/started', params: { ...recovering, item: { id: 'recovery-command', type: 'commandExecution' } } },
    { method: 'item/completed', params: { ...recovering, item: { id: 'recovery-response', type: 'agentMessage', text: 'Recovered' } } },
    { method: 'turn/completed', params: { threadId: recovering.threadId, turn: { id: recovering.turnId, status: 'completed' } } }
  ]) {
    reconnecting(); handleNotification(notification);
    check($('error').hidden && !threadErrors.has(recovering.threadId), 'Recovered model progress left a stale reconnecting warning');
  }
  reconnecting(); showError('Could not save queued messages');
  handleNotification({ method: 'item/agentMessage/delta', params: { ...recovering, delta: 'Recovered' } });
  check(!$('error').hidden && $('error-text').textContent === 'Could not save queued messages', 'Recovery erased a newer unrelated error');
  handleNotification({ method: 'error', params: { ...recovering, willRetry: false, error: { message: 'Request failed permanently' } } });
  handleNotification({ method: 'item/agentMessage/delta', params: { ...recovering, delta: 'Late output' } });
  check(!$('error').hidden && $('error-text').textContent === 'Request failed permanently', 'Late progress erased a permanent error');
  reconnecting();
  handleNotification({ method: 'turn/completed', params: { threadId: recovering.threadId, turn: { id: recovering.turnId, status: 'failed', error: { message: 'Retry exhausted' } } } });
  check(!$('error').hidden && $('error-text').textContent === 'Retry exhausted', 'A terminal turn failure disappeared with the reconnecting warning');
  dismissError(); state.thread = previousRecoveryThread;
  results.push('retryable reconnecting warnings clear when the same turn resumes, while other chats, local output, newer errors, and permanent failures stay untouched');

  {
    const previousRpc = api.rpc, calls = [];
    const oldChat = { id: 'cursor-old-chat', cwd: '/tmp' }, newChat = { id: 'cursor-new-chat', cwd: '/tmp' };
    state.connected = true;
    let failedMethod = null;
    api.rpc = async (method, params) => {
      calls.push({ method, params: structuredClone(params) });
      if (method === failedMethod) throw new Error('Conversation changed while loading cached history.');
      if (method === 'thread/read') return { thread: params.threadId === oldChat.id ? oldChat : newChat };
      return { data: [{ id: params.threadId + (params.cursor ? '-older' : '-latest'), status: 'completed', items: [{ id: params.threadId + (params.cursor ? '-older-reply' : '-latest-reply'), type: 'agentMessage', text: 'Loaded conversation' }] }], nextCursor: params.cursor ? null : params.threadId + '-cursor' };
    };
    try {
      for (const method of ['thread/read', 'thread/turns/list']) {
        await openThread(oldChat);
        check(state.turnCursor === oldChat.id + '-cursor' && !$('older-turns').hidden, 'Cursor regression did not load its first history page');
        failedMethod = method;
        const failure = await openThread(newChat).catch(error => error);
        check(failure.message.includes('Conversation changed') && state.historyLoadFailed && state.turnCursor === null && $('older-turns').hidden, 'A failed conversation load kept another chat’s history cursor or pagination button');
        const before = calls.length; await loadOlderTurns();
        check(calls.length === before, 'Failed history loading sent the old cursor to another conversation');
        failedMethod = null; await openThread(newChat);
        await loadOlderTurns();
        check(calls.at(-1).params.threadId === newChat.id && calls.at(-1).params.cursor === newChat.id + '-cursor' && state.items.has(newChat.id + '-older-reply'), 'Retrying failed history did not use its newly loaded cursor');
      }
      await openThread(newChat); failedMethod = 'thread/read';
      await openThread(newChat, true, true).catch(() => {});
      const before = calls.length; await loadOlderTurns();
      check(state.turnCursor === null && $('older-turns').hidden && calls.length === before, 'A failed same-conversation refresh kept its obsolete rollout cursor');
    } finally { api.rpc = previousRpc; resetThread(); }
  }
  results.push('failed history loads and same-chat refreshes clear obsolete pagination cursors; retries load and page only the correct conversation');

  {
    const previousRpc = api.rpc;
    const first = { id: 'cached-timeline-a', name: 'Cached timeline', cwd: '/tmp', path: '/tmp/a.jsonl' };
    const second = { id: 'cached-timeline-b', name: 'Other timeline', cwd: '/tmp', path: '/tmp/b.jsonl' };
    const turn = index => ({ id: 'cache-turn-' + index, status: 'completed', items: [
      { id: 'cache-message-' + index, type: 'agentMessage', text: ('Message ' + index + '\n\n').repeat(28) }
    ] });
    const latest = [turn(9), turn(8), turn(7)];
    latest[0].items.push({ id: 'cache-tool', type: 'commandExecution', command: 'git status', status: 'completed', aggregatedOutput: 'Test output shown on expand' });
    const older = [turn(6), turn(5), turn(4), turn(3)];
    let releaseRefresh, holdRefresh = false;
    const calls = [];
    state.connected = true;
    api.rpc = async (method, params) => {
      calls.push({ method, params });
      if (method === 'thread/read') return { thread: params.threadId === first.id ? first : second };
      if (params.threadId !== first.id) return { data: [], nextCursor: null, receivedSequence: 1 };
      if (params.cursor === 'gap') return { data: [turn(10), ...latest, ...older, turn(2)], nextCursor: 'gap-older', receivedSequence: 3 };
      if (params.cursor) return { data: older, nextCursor: 'still-older', receivedSequence: 1 };
      if (holdRefresh) return new Promise(resolve => { releaseRefresh = resolve; });
      return { data: latest, nextCursor: 'older', receivedSequence: 1 };
    };
    try {
      await openThread(first);
      const request = calls.find(call => call.method === 'thread/turns/list');
      check(request.params.limit === initialTurnLimit && initialTurnLimit < olderTurnLimit, 'Cold open requested a full older-message page');
      const tool = state.items.get('cache-tool');
      check(!tool.body.textContent && !tool.element.open, 'Cold open rendered collapsed tool output');
      tool.group.open = true; tool.element.open = true; tool.element.ontoggle();
      check(tool.body.textContent.includes('Test output shown on expand'), 'Expanding an older tool did not render its output');
      await loadOlderTurns();
      const middle = state.items.get('cache-message-5').element;
      setTimelineFollowing(false, middle);
      $('timeline').scrollTop += middle.getBoundingClientRect().top - $('timeline').getBoundingClientRect().top - 15;
      const top = $('timeline').scrollTop, offset = middle.getBoundingClientRect().top;
      check(top > 0 && !timelineAtBottom(), 'Timeline test did not move into the older history');

      await openThread(second);
      holdRefresh = true;
      const reopened = openThread(first);
      check(middle.isConnected && state.items.get('cache-message-5').element === middle && !$('timeline').classList.contains('loading') && Math.abs($('timeline').scrollTop - top) < 1, 'Revisiting a cached chat did not immediately restore its viewed position');
      for (let i = 0; i < 20 && !releaseRefresh; i++) await Promise.resolve();
      check(typeof releaseRefresh === 'function', 'Revisiting did not request the latest history');
      releaseRefresh({ data: [turn(10), ...latest], nextCursor: 'new-older', receivedSequence: 2 });
      await reopened;
      check(state.items.has('cache-message-10') && middle.isConnected && state.items.get('cache-tool') === tool && state.turnCursor === 'still-older' && Math.abs(middle.getBoundingClientRect().top - offset) < 1 && !timelineView.following, 'Refreshing new turns lost the cached older page, expanded tool, or reading position');
      await openThread(second);
      releaseRefresh = null;
      const withGap = openThread(first);
      for (let i = 0; i < 20 && !releaseRefresh; i++) await Promise.resolve();
      releaseRefresh({ data: [turn(13), turn(12), turn(11)], nextCursor: 'gap', receivedSequence: 3 });
      await withGap;
      check(state.items.has('cache-message-13') && !state.items.has('cache-message-2') && middle.isConnected && state.turnCursor === 'still-older' && Math.abs(middle.getBoundingClientRect().top - offset) < 1, 'Catching up across a history page replaced the cached reading position or its older cursor');
    } finally {
      holdRefresh = false;
      api.rpc = previousRpc; state.historyView = null;
      recentTimelines.delete(first.id); recentTimelines.delete(second.id); resetThread();
    }
  }
  results.push('conversation switches immediately restore cached messages and older reading positions, refresh new turns, and defer collapsed tool output');

  {
    const previous = { rpc: api.rpc, options: state.options, models: [...$('model').options], threads: state.threads };
    const created = { id: 'live-timeline', cwd: '/tmp' };
    const saved = { ...created, path: '/tmp/live-timeline.jsonl' };
    const away = { id: 'away-from-timeline', cwd: '/tmp' };
    const split = { id: 'agent:zcode:split-timeline', cwd: '/tmp' };
    const gap = { id: 'agent:zcode:gap-timeline', cwd: '/tmp' };
    const reply = { id: 'live-timeline-reply', type: 'agentMessage', text: 'Long reply\n\n'.repeat(120) };
    const initial = { id: 'live-turn', status: 'completed', items: [reply] };
    const sent = { id: 'live-sent', type: 'userMessage', content: [{ type: 'text', text: 'A follow-up' }] };
    const splitItem = (id, historyRowId) => ({ id, historyRowId, type: 'agentMessage', text: `${id}\n\n`.repeat(120) });
    const olderItem = splitItem('old-native-row', 9);
    let latestItem = splitItem('new-native-row', 12);
    let sends = 0, nativeRows = 50;
    const gapCursors = [];
    const page = (data, nextCursor = null) => ({ data, nextCursor, receivedSequence: 2 });
    state.connected = true; state.options = { mode: 'local', localCwd: '/tmp' };
    api.rpc = async (method, params) => {
      if (method === 'thread/start') return { thread: created };
      if (method === 'turn/start') return { turn: { id: ++sends === 1 ? initial.id : 'follow-up', status: 'completed' } };
      if (method === 'thread/read') return { thread: [saved, split, gap, away].find(thread => thread.id === params.threadId) };
      if (method !== 'thread/turns/list') throw new Error('Unexpected timeline request: ' + method);
      if (params.threadId === split.id) {
        return params.cursor === 'middle-native-turn'
          ? page([{ id: 'split-native-turn', status: 'completed', items: [olderItem] }], 'prior-native-turn')
          : page([{ id: 'split-native-turn', status: 'completed', historyStartRowId: 12, items: [latestItem] }], 'middle-native-turn');
      }
      if (params.threadId === gap.id) {
        gapCursors.push(params.cursor);
        const end = params.cursor ? Number(params.cursor) - 1 : nativeRows;
        const start = Math.max(1, end - 199);
        const items = Array.from({ length: end - start + 1 }, (_, index) => {
          const row = start + index;
          return { id: 'gap-row-' + row, type: 'agentMessage', historyRowId: row, text: 'Native row ' + row };
        });
        return page([{ id: 'growing-native-turn', status: 'completed', historyEndRowId: end, ...(start > 1 ? { historyStartRowId: start } : {}), items }], start > 1 ? String(start) : null);
      }
      if (params.threadId !== created.id) return page([]);
      return page(sends === 1 ? [initial] : [{ id: 'follow-up', status: 'completed', items: [sent] }, initial]);
    };
    try {
      resetThread('/tmp');
      $('model').replaceChildren(new Option('Codex', ''));
      $('prompt').value = 'First prompt';
      check(!(await send())?.failed && sends === 1, 'Timeline fixture could not start a conversation');
      handleNotification({ method: 'item/completed', params: { threadId: created.id, turnId: initial.id, item: reply }, receivedSequence: 1 });
      const live = state.items.get(reply.id).element;
      setTimelineFollowing(false, live); $('timeline').scrollTop = 220;
      const top = $('timeline').scrollTop;
      await openThread(away);
      const returning = openThread(created);
      check(live.isConnected && top > 0 && $('timeline').scrollTop === top, 'First return to a newly created chat lost its live messages or position');
      await returning;
      check(state.items.has(reply.id) && $('timeline').scrollTop === top, 'The newly assigned history path reset the new chat’s reading position');

      $('prompt').value = 'A follow-up';
      check(!(await send())?.failed && sends === 2 && [...state.items.keys()].some(id => id.startsWith('pending-')), 'Timeline fixture did not show a provisional send');
      await openThread(away);
      handleNotification({ method: 'item/completed', params: { threadId: created.id, turnId: 'follow-up', item: sent }, receivedSequence: 2 });
      await openThread(created);
      check(state.items.has(sent.id) && ![...state.items.keys()].some(id => id.startsWith('pending-')), 'Returning after a background confirmation duplicated the sent message');

      await openThread(split); await loadOlderTurns();
      const oldRow = state.items.get(olderItem.id).element;
      oldRow.scrollIntoView({ block: 'start' }); setTimelineFollowing(false, oldRow);
      const offset = oldRow.getBoundingClientRect().top;
      await openThread(away); await openThread(split);
      check(state.items.get(olderItem.id).element === oldRow && state.turnCursor === 'prior-native-turn', 'Refreshing an unchanged split turn rebuilt the already loaded part or rewound its cursor');
      latestItem = { ...latestItem, text: latestItem.text + ' updated' };
      await openThread(away); await openThread(split);
      check(state.items.has(olderItem.id) && state.items.get(latestItem.id).body.textContent.includes('updated') && state.turnCursor === 'prior-native-turn'
        && Math.abs(state.items.get(olderItem.id).element.getBoundingClientRect().top - offset) < 1, 'Refreshing changed rows dropped the older part of a split ZCode turn or moved its reading position');

      await openThread(gap);
      await openThread(away); nativeRows = 440; gapCursors.length = 0;
      await openThread(gap);
      check(gapCursors.join() === ',241' && state.items.size === 440 && state.items.has('gap-row-100') && !state.turnCursor,
        'Warm refresh accepted a split-turn ID match without fetching and joining the missing rows');

      await openThread(away); nativeRows = 1600; gapCursors.length = 0;
      await openThread(gap);
      check(gapCursors.length === historyRefreshPageLimit + 1 && state.items.size === 200 && state.turnCursor === '1401' && !$('older-turns').hidden,
        'Page budget fallback kept the cached cursor instead of a contiguous native history window');
      await loadOlderTurns();
      check(state.items.has('gap-row-1350') && state.turnCursor === '1201', 'Older messages could not continue after a bounded refresh');
    } finally {
      resetThread();
      api.rpc = previous.rpc; state.options = previous.options; state.threads = previous.threads;
      $('model').replaceChildren(...previous.models);
      for (const thread of [created, away, split, gap]) recentTimelines.delete(thread.id);
      state.owned.delete(created.id); state.active.delete(created.id);
    }
  }
  results.push('the first switch from a new chat preserves its reading position, recent sends display once, and split ZCode turns keep their earlier rows and cursor');

  state.connected = true;
  const thread = { id: 'renderer-review', cwd: '/tmp', preview: 'Renderer test', updatedAt: 1 };
  let resolveHistory;
  api.rpc = method => {
    if (method === 'thread/read') return Promise.resolve({ thread });
    if (method === 'thread/turns/list') return new Promise(resolve => { resolveHistory = resolve; });
    return Promise.resolve({ data: [], nextCursor: null });
  };
  const loading = openThread(thread);
  await Promise.resolve();
  handleNotification({ receivedSequence: 10, method: 'item/agentMessage/delta', params: { threadId: thread.id, itemId: 'stream', delta: 'Hello' } });
  handleNotification({ receivedSequence: 11, method: 'item/commandExecution/outputDelta', params: { threadId: thread.id, itemId: 'command', delta: '/tmp' } });
  resolveHistory({ receivedSequence: 12, data: [{ id: 'turn', status: 'inProgress', items: [
    { id: 'stream', type: 'agentMessage', text: 'Hello' },
    { id: 'command', type: 'commandExecution', command: 'pwd', aggregatedOutput: '/tmp', status: 'inProgress' }
  ] }], nextCursor: null });
  handleNotification({ receivedSequence: 13, method: 'item/agentMessage/delta', params: { threadId: thread.id, itemId: 'stream', delta: ' world' } });
  handleNotification({ receivedSequence: 14, method: 'item/commandExecution/outputDelta', params: { threadId: thread.id, itemId: 'command', delta: '\n' } });
  handleNotification({ receivedSequence: 15, method: 'turn/completed', params: { threadId: thread.id, turn: { id: 'turn', status: 'completed' } } });
  await loading;
  check(state.items.get('stream').item.text === 'Hello world', 'History duplicated or dropped streamed text');
  check(state.items.get('command').item.aggregatedOutput === '/tmp\n', 'History duplicated or dropped tool output');
  check(!state.active.has(thread.id), 'History resurrected a completed turn');
  results.push('history merges old and new stream events once');


  handleNotification({ id: 'question', method: 'item/tool/requestUserInput', params: { threadId: thread.id, questions: [{ id: 'choice', question: 'Which option?', options: [{ label: 'A', description: 'First option' }] }] } });
  const input = $('requests').querySelector('input');
  const choices = $('requests').querySelector('select');
  choices.value = 'A'; choices.onchange(); input.value = 'My answer'; input.focus();
  handleNotification({ id: 'approval', method: 'item/commandExecution/requestApproval', params: { threadId: thread.id, command: 'pwd' } });
  check($('requests').querySelector('input') === input && input.value === 'My answer', 'A new approval erased the answer');
  check(document.activeElement === input, 'A new approval moved keyboard focus');
  setThread({ ...thread, id: 'another-thread' });
  setThread(thread);
  check($('requests').querySelector('input') === input && input.value === 'My answer' && choices.value === 'A', 'Switching chats erased the answer');
  let reply;
  api.respond = async (id, result) => { reply = { id, result }; };
  await state.requestCards.get('question').querySelector('button').onclick();
  check(reply.id === 'question' && reply.result.answers.choice.answers[0] === 'My answer', 'Wrong answer submitted');
  check(!state.requestCards.has('question'), 'Resolved request was not removed');
  state.requests.clear(); renderRequests();
  check($('requests').hidden && !state.requestCards.size, 'Resolved requests remain visible');
  results.push('approval inputs and focus survive new requests and chat switches');

  {
    const previousAudio = completionSound.audio, previousLastAt = completionSound.lastAt, previousPreference = preferences.completionSound;
    const previousRespond = api.respond, previousThreads = state.threads, previousVolume = $('completion-volume').value;
    const owned = state.owned.has(thread.id);
    let chimes = 0;
    completionSound.audio = { pause() {}, currentTime: 0, play: async () => { chimes++; } };
    preferences.completionSound = true; $('completion-volume').value = '50'; completionSound.lastAt = -Infinity;
    state.threads = [thread, { id: 'waiting-background', cwd: '/tmp', name: 'Background question' }]; renderThreads();
    state.owned.add(thread.id); state.active.set(thread.id, 'waiting-turn'); updateBusy();
    const question = { id: 'waiting-question', method: 'item/tool/requestUserInput', params: { threadId: thread.id, turnId: 'waiting-turn', questions: [{ id: 'answer', question: 'Where should it go?' }] } };
    const indicator = id => [...$('threads').querySelectorAll('.thread')].find(row => row.dataset.threadId === id)?.querySelector('.thread-state');
    handleNotification(question);
    check(chimes === 1 && $('activity').textContent === 'Waiting for your answer' && !$('activity').classList.contains('busy') && indicator(thread.id)?.classList.contains('waiting') && getComputedStyle(indicator(thread.id)).animationName === 'none', 'A question did not chime or replace the running indicators with a waiting state');
    check(state.active.get(thread.id) === 'waiting-turn' && !state.finished.has('waiting-turn') && $('send').textContent === '■', 'Waiting for an answer finished the turn or removed the Stop control');
    const queued = { key: queueKey(thread.id), machine: accessKey(), thread, messages: [{ text: 'Follow-up' }], paused: false };
    state.queues.set(queued.key, queued); await flushQueue(thread.id);
    check(queued.messages.length === 1 && !queued.paused, 'A question dispatched or unnecessarily paused the following message');
    completionSound.lastAt = -Infinity; handleNotification(question);
    check(chimes === 1, 'A duplicate question replayed its sound');
    const backgroundQuestion = { ...question, id: 'waiting-background-question', params: { ...question.params, threadId: 'waiting-background' } };
    handleNotification(backgroundQuestion);
    check(chimes === 2 && indicator('waiting-background')?.classList.contains('waiting') && state.requestCards.size === 1, 'A background question did not notify without opening another chat');
    setThread(state.threads[1]);
    check($('activity').textContent === 'Waiting for your answer' && !state.requestCards.get(backgroundQuestion.id).hidden && chimes === 2, 'Opening a background question hid its waiting state or repeated the chime');
    setThread(thread);

    handleNotification({ method: 'serverRequest/resolved', params: { requestId: backgroundQuestion.id } });
    check(!indicator('waiting-background') && indicator(thread.id)?.classList.contains('waiting'), 'Resolving another chat changed this question or left a waiting marker');
    const answerCard = state.requestCards.get(question.id); answerCard.querySelector('input').value = 'Inside settings';
    api.respond = async () => { throw new Error('Answer delivery failed'); };
    await answerCard.querySelector('button').onclick();
    check(state.requests.has(question.id) && $('activity').textContent === 'Waiting for your answer' && !answerCard.querySelector('button').disabled, 'A failed answer lost the waiting state or could not be retried');
    api.respond = async () => {};
    await answerCard.querySelector('button').onclick();
    check(!state.requests.has(question.id) && $('activity').classList.contains('busy') && indicator(thread.id)?.classList.contains('working') && chimes === 2 && queued.messages.length === 1, 'Answering failed to resume the running indicators, replayed sound, or sent queued work early');
    completionSound.lastAt = -Infinity;
    handleNotification({ id: 'waiting-approval', method: 'item/commandExecution/requestApproval', params: { threadId: thread.id, command: 'pwd' } });
    check(chimes === 3 && $('activity').textContent === 'Waiting for your approval' && indicator(thread.id)?.classList.contains('waiting'), 'Approval requests still looked busy or did not notify');
    handleNotification({ method: 'serverRequest/resolved', params: { requestId: 'waiting-approval' } });
    preferences.completionSound = false; completionSound.lastAt = -Infinity;
    handleNotification({ ...question, id: 'waiting-muted' });
    check(chimes === 3 && indicator(thread.id)?.classList.contains('waiting'), 'Muted questions played sound or failed to show their waiting marker');
    handleNotification({ method: 'serverRequest/resolved', params: { requestId: 'waiting-muted' } });
    state.active.delete(thread.id); if (!owned) state.owned.delete(thread.id); state.queues.delete(queued.key);
    state.threads = previousThreads; api.respond = previousRespond; $('error').hidden = true;
    completionSound.audio = previousAudio; completionSound.lastAt = previousLastAt; preferences.completionSound = previousPreference; $('completion-volume').value = previousVolume;
    renderThreads(); updateBusy();
  }
  results.push('questions and approvals chime once, show waiting indicators across chats, preserve Stop and queued turns, recover failed answers, respect muting, and resume after responses');

  resetThread();
  $('workspace').value = '/root';
  const calls = [];
  api.rpc = async (method, params) => {
    calls.push({ method, params });
    if (method === 'project/create') return { project: { id: 'folder-project-' + calls.filter(call => call.method === 'project/create').length, name: params.name, roots: params.roots } };
    check(method === 'fs/readDirectory', 'Folder browser used a write or shell operation');
    if (params.path === '/missing') throw new Error('Folder does not exist');
    return { entries: params.path === '/root' ? [{ fileName: "project with 'quotes'", isDirectory: true }, { fileName: 'notes.txt', isDirectory: false }] : [] };
  };
  await openProjectPicker();
  check($('folder-list').children.length === 1, 'Folder picker listed regular files');
  await $('folder-list').querySelector('button').onclick();
  check(state.folderPath === "/root/project with 'quotes'", 'Folder name was escaped incorrectly');
  check(calls.at(-1).params.path === state.folderPath, 'Folder browser used the wrong path');
  await $('use-folder').onclick();
  check($('workspace').value === "/root/project with 'quotes'" && !$('folder-dialog').open, 'Chosen project was not applied');
  await openProjectPicker();
  await browseFolders('/missing');
  check($('use-folder').disabled && !state.folderPath && $('folder-error').textContent.includes('does not exist'), 'Invalid folder could be selected');
  await browseFolders('/root');
  $('folder-location').value = '/different'; $('folder-location').oninput();
  check($('use-folder').disabled && !state.folderPath, 'Typed but unverified folder could be selected');
  let resolveOld;
  api.rpc = (method, params) => {
    if (method === 'project/create') return Promise.resolve({ project: { id: 'folder-project-new', name: params.name, roots: params.roots } });
    return params.path === '/old' ? new Promise(resolve => { resolveOld = resolve; }) : Promise.resolve({ entries: [] });
  };
  const old = browseFolders('/old');
  await browseFolders('/new');
  resolveOld({ entries: [{ fileName: 'stale', isDirectory: true }] }); await old;
  check(state.folderPath === '/new' && !$('folder-list').children.length, 'Stale folder response replaced the current folder');
  setThread(thread);
  await $('use-folder').onclick();
  check(!state.thread && $('workspace').value === '/new', 'Project change reused the old conversation');
  results.push('remote folder navigation, selection, errors, and stale requests');

  {
    const beforeRpc = api.rpc, beforeOptions = state.options, beforeProjects = projects.data, beforeSelected = projects.selected;
    const beforeThreads = state.threads, beforePreview = state.sidebarPreview, beforeModels = state.models, beforeModel = $('model').value, beforeWorkspace = $('workspace').value;
    const codex = { id: 'codex', name: 'Codex', connected: true }, sample = { id: 'sample', name: 'Sample', connected: true, methods: ['fs/readDirectory', 'thread/start', 'thread/read', 'thread/turns/list', 'turn/start'] };
    const options = { mode: 'local', machine: 'project-picker-test', localCwd: '/projects/original', agents: [codex, sample] };
    const original = { id: 'picker-original-chat', name: 'Keep the original chat', cwd: '/projects/original' };
    const operations = []; let createFailure = false, pendingCreate = null, created = 0;
    state.options = options; state.threads = []; state.sidebarPreview = null; projects.data = []; projects.selected = null; state.models = [];
    renderModels(); $('model').value = ''; syncComposerAgent(); setThread(original); $('prompt').value = 'Keep the original typed draft';
    api.rpc = async (method, params, context) => {
      operations.push({ method, params, context });
      if (method === 'fs/readDirectory') return { entries: [] };
      if (method === 'project/create') {
        if (pendingCreate) return new Promise(resolve => { pendingCreate.resolve = resolve; });
        if (createFailure) throw new Error('Cannot create this project');
        return { project: { id: 'picker-project-' + ++created, name: params.name, roots: params.roots } };
      }
      if (method === 'thread/start') return { thread: { id: 'picker-created-chat', name: 'Chosen project chat', cwd: params.cwd } };
      if (method === 'turn/start') return { turn: { id: 'picker-created-turn', status: 'completed' } };
      return { data: [], nextCursor: null };
    };
    const choose = async path => { await openProjectPicker(); await browseFolders(path); return $('use-folder').onclick(); };
    await choose('/projects/new folder');
    const project = projects.data.find(project => project.roots.some(root => root.path === '/projects/new folder'));
    const create = operations.find(operation => operation.method === 'project/create');
    check(project?.name === 'new folder' && create.params.name === 'new folder' && create.params.roots[0].path === '/projects/new folder' && create.params.idempotencyKey && projects.selected === project.id && !state.thread && !$('folder-dialog').open, 'The normal Choose project picker did not create and select a sidebar project');
    $('prompt').value = 'Check the chosen project'; await send();
    check(operations.find(operation => operation.method === 'thread/start')?.params.projectId === project.id && state.thread.projectId === project.id, 'The new conversation lost its selected project when the server omitted projectId');
    const createCount = () => operations.filter(operation => operation.method === 'project/create').length;
    const count = createCount(); await choose('/projects/new folder/');
    check(createCount() === count && projects.selected === project.id, 'Selecting the same folder created a duplicate project');
    projects.data.push({ id: 'agent:sample:project:collision', name: 'Sample folder', roots: [{ path: '/projects/collision' }] });
    await choose('/projects/collision');
    check(createCount() === count + 1 && identityProvider(projects.selected) === 'codex', 'A project from another provider captured a folder selected for Codex');

    setThread(original); $('prompt').value = 'Keep this after project failure'; createFailure = true;
    await choose('/projects/retry');
    check(state.thread === original && $('prompt').value === 'Keep this after project failure' && $('folder-dialog').open && $('folder-error').textContent.includes('Cannot create') && !$('use-folder').disabled, 'Project creation failure erased the original chat/draft or prevented retry');
    const retryKey = operations.at(-1).params.idempotencyKey;
    createFailure = false; await $('use-folder').onclick();
    check(operations.filter(operation => operation.method === 'project/create').at(-1).params.idempotencyKey === retryKey, 'Retrying the same folder changed its project idempotency key');

    resetThread(); delete original.projectId; setThread(original); state.threads = [original];
    state.active.set(original.id, 'picker-active-repair'); state.owned.add(original.id);
    $('prompt').value = 'Keep this active-chat draft';
    renderItem({ id: 'picker-repair-history', type: 'agentMessage', text: 'Keep the active conversation history' });
    const repairHistory = $('messages').innerHTML, beforeRepair = operations.length;
    await choose(original.cwd);
    check(state.thread === original && original.projectId === projects.selected && state.active.get(original.id) === 'picker-active-repair' && $('prompt').value === 'Keep this active-chat draft' && $('messages').innerHTML === repairHistory && !$('folder-dialog').open, 'Repairing the current folder replaced or interrupted its running chat, history or draft');
    check(operations.slice(beforeRepair).some(operation => operation.method === 'thread/metadata/update' && operation.params.threadId === original.id && operation.params.projectId === projects.selected) && !operations.slice(beforeRepair).some(operation => ['thread/start', 'turn/interrupt', 'thread/resume'].includes(operation.method)), 'Repairing an existing folder restarted inference instead of changing project metadata');
    state.active.delete(original.id); state.owned.delete(original.id);

    for (const stale of ['folder', 'navigation', 'connection', 'provider']) {
      state.options = options; $('model').value = ''; syncComposerAgent(); setThread(original); $('prompt').value = 'Keep the newer navigation draft';
      pendingCreate = {};
      await openProjectPicker(); await browseFolders('/projects/stale-' + stale);
      const pending = $('use-folder').onclick();
      const beforeDouble = createCount(); await $('use-folder').onclick();
      check(createCount() === beforeDouble, 'Double-clicking a folder submitted another project creation');
      if (stale === 'folder') await browseFolders('/projects/newer-folder');
      else if (stale === 'navigation') { resetThread('/projects/newer-navigation'); $('prompt').value = 'Keep a newly selected draft'; }
      else if (stale === 'connection') state.options = { mode: 'ssh', host: 'newer-machine', port: 22 };
      else { state.thread = null; $('model').value = 'agent:sample:model:'; syncComposerAgent(); }
      const currentThread = state.thread, currentPrompt = $('prompt').value, currentFolder = $('workspace').value, currentProject = projects.selected;
      pendingCreate.resolve({ project: { id: 'stale-created-' + stale, name: 'Late project', roots: [{ path: '/projects/stale-' + stale }] } });
      await pending; pendingCreate = null;
      check(state.thread === currentThread && $('prompt').value === currentPrompt && $('workspace').value === currentFolder && projects.selected === currentProject, 'A stale project response changed the current conversation, draft or project: ' + stale);
      $('folder-dialog').close();
    }
    state.options = options; state.thread = null; $('model').value = 'agent:sample:model:'; syncComposerAgent();
    const unsupportedCount = createCount(); await choose('/projects/sample-no-projects');
    check(createCount() === unsupportedCount && selectedProvider() === 'sample' && !projects.selected && $('workspace').value === '/projects/sample-no-projects', 'A provider without project support sent a bogus project RPC or selected another provider');
    $('folder-dialog').close(); $('error').hidden = true;
    state.owned.delete('picker-created-chat');
    api.rpc = beforeRpc; state.options = beforeOptions; projects.data = beforeProjects; projects.selected = beforeSelected; state.threads = beforeThreads; state.models = beforeModels;
    state.sidebarPreview = beforePreview;
    $('workspace').value = beforeWorkspace; resetThread(); renderModels(); $('model').value = beforeModel; syncComposerAgent(); updateBusy();
  }
  results.push('the normal folder picker creates or reuses provider-scoped projects, preserves project membership on first send, retains failed drafts and retry keys, ignores stale navigation, coalesces double clicks, and supports agents without project APIs');

  state.options = { mode: 'local' };
  connectionLabels();
  check($('machine-badge').textContent === 'LOCAL' && $('workspace-label').textContent === 'Local workspace', 'Local mode is labeled as remote');
  check($('permissions').querySelector('[value="danger-full-access"]').textContent === 'Full local access', 'Local access is labeled as server access');
  $('connection-mode').value = 'local'; settingsMode();
  check($('ssh-settings').disabled && $('ssh-settings').hidden && !$('local-settings').disabled, 'Local settings require SSH fields');
  $('connection-mode').value = 'ssh'; settingsMode();
  check($('local-settings').disabled && $('local-settings').hidden && !$('ssh-settings').disabled, 'SSH settings require local fields');
  const remote = { mode: 'ssh', host: 'test-server' };
  state.options = remote;
  connectionLabels();
  check($('machine-badge').textContent === 'REMOTE' && $('server-host').textContent === 'test-server', 'Switching back to SSH kept local labels');
  results.push('local and SSH labels and form validation stay separate');

  {
    const previousOptions = state.options, previousThread = state.thread, modelOptions = $('model').innerHTML, model = $('model').value;
    const permission = $('permissions').value, permissionProvider = $('permissions').dataset.provider, restoring = drafts.restoring;
    const permissionOptions = [{ value: 'workspace-write', label: 'Ask before changes' }, { value: 'danger-full-access', label: 'Full access' }];
    state.options = { mode: 'local', host: 'host', port: 22, cwd: '/tmp', localCwd: '/tmp', codexPath: '/legacy/codex', providerOptions: { codex: { enabled: true, executablePath: '/tools/codex' }, zcode: { enabled: false, executablePath: '/tools/zcode.cjs' } }, agents: [{ id: 'codex', name: 'Codex' }, { id: 'zcode', name: 'ZCode', permissionOptions }] };
    state.thread = null; $('model').replaceChildren(new Option('Codex', ''), new Option('ZCode', 'agent:zcode:model:glm'));
    connectionLabels(); $('permissions').value = 'read-only'; $('model').value = 'agent:zcode:model:glm'; connectionLabels();
    check($('permissions').value === 'workspace-write' && $('permissions').querySelector('[value="read-only"]').hidden && $('permissions').querySelector('[value="read-only"]').disabled && $('permissions').selectedOptions[0].textContent === 'Ask before changes', 'Choosing ZCode retained an unsupported read-only mode or used Codex permission labels');
    $('model').value = ''; connectionLabels(); $('permissions').value = 'read-only';
    drafts.restoring = true; $('model').value = 'agent:zcode:model:glm'; connectionLabels(); drafts.restoring = false; connectionLabels();
    check($('permissions').value === 'read-only' && $('permissions').title.includes('unsupported by ZCode'), 'Restoring a ZCode read-only draft silently increased its permissions');
    $('model').value = ''; connectionLabels();
    check(!$('permissions').querySelector('[value="read-only"]').hidden && !$('permissions').querySelector('[value="read-only"]').disabled && $('permissions').querySelector('[value="workspace-write"]').textContent === 'Workspace access', 'Returning to Codex retained ZCode permission restrictions');
    fillSettings(state.options);
    check($('codex-path').value === '/tools/codex' && $('zcode-path').value === '/tools/zcode.cjs', 'Settings lost an agent executable or preferred the legacy Codex path over its saved override');
    $('zcode-path').value = '/other/zcode.cjs';
    check(settingsConnectionOptions().providerOptions.zcode.executablePath === '/other/zcode.cjs' && changedProviders(settingsConnectionOptions()).join() === 'zcode', 'Editing the ZCode executable changed another provider or omitted its path');
    $('connection-mode').value = 'ssh'; $('codex-path').value = '/ignored/codex'; $('zcode-path').value = '/ignored/zcode';
    const ssh = settingsConnectionOptions();
    check(ssh.providerOptions.codex.executablePath === '/tools/codex' && ssh.providerOptions.zcode.executablePath === '/tools/zcode.cjs', 'Hidden local executable fields changed saved paths while configuring SSH');
    state.options = { ...state.options, ...ssh, mode: 'ssh', sharedServer: false };
    fillSettings(state.options);
    $('shared-server').checked = true;
    check(settingsConnectionOptions().sharedServer && machineSettingsChanged(settingsConnectionOptions()), 'Shared server selection was not saved or treated as a connection change');
    state.active.set('shared-setting-busy', 'running');
    check(settingsBusy(), 'Shared server changes were allowed during running work');
    state.active.delete('shared-setting-busy');
    state.options = previousOptions; state.thread = previousThread; $('model').innerHTML = modelOptions; $('model').value = model;
    $('permissions').value = permission; $('permissions').dataset.provider = permissionProvider; drafts.restoring = restoring;
    connectionLabels(); fillSettings(previousOptions);
  }
  results.push('agent executable paths save independently and stay unchanged for SSH; ZCode permissions use native labels, hide unsupported read-only access, and retain saved restricted drafts');

  {
    const previous = { options: state.options, rpc: api.rpc, thread: state.thread, owned: state.owned, active: state.active, queues: state.queues };
    state.options = { mode: 'ssh', host: 'shared-test', port: 22, sharedServer: true };
    state.owned = new Set(); state.active = new Map(); state.queues = new Map();
    const shared = { id: 'shared-chat', cwd: '/tmp', name: 'Shared conversation', status: { type: 'active' } };
    const calls = []; let conflict = false;
    api.rpc = async (method, params) => {
      calls.push({ method, params });
      if (method === 'thread/resume' && conflict) throw new Error('thread already has an active writer');
      if (method === 'thread/resume' || method === 'thread/read') return { thread: shared };
      return { data: [{ id: 'shared-turn', status: 'inProgress', items: [{ id: 'shared-reply', type: 'agentMessage', text: 'Existing output' }] }], nextCursor: null, receivedSequence: 10 };
    };
    await openThread(shared);
    check(calls[0].method === 'thread/resume' && calls[0].params.excludeTurns && !('sandbox' in calls[0].params) && !('approvalPolicy' in calls[0].params), 'Shared history did not subscribe or changed existing permissions');
    check(state.owned.has(shared.id) && state.active.get(shared.id) === 'shared-turn' && canStopTurn(), 'Shared running chat did not expose its running state and Stop');
    const reply = state.items.get('shared-reply');
    for (const delta of [' and', ' live', ' output']) handleNotification({ method: 'item/agentMessage/delta', params: { threadId: shared.id, itemId: 'shared-reply', delta } });
    check(reply.body.textContent.trim() === 'Existing output', 'Streaming rendered before the batched update');
    await new Promise(resolve => requestAnimationFrame(resolve));
    check(state.items.get('shared-reply') === reply && reply.body.textContent.trim() === 'Existing output and live output', 'Shared history did not preserve and batch live output');
    calls.length = 0; conflict = true;
    await openThread(shared);
    check(calls.map(call => call.method).join(',') === 'thread/resume,thread/read,thread/turns/list' && !state.owned.has(shared.id) && state.items.has('shared-reply'), 'A separate writer prevented viewing shared history');
    state.writerConflicts.delete(queueKey(shared.id));
    resetThread(); Object.assign(state, { options: previous.options, owned: previous.owned, active: previous.active, queues: previous.queues }); api.rpc = previous.rpc;
    if (previous.thread) setThread(previous.thread);
  }
  results.push('shared server settings retain active-task guards; opening subscribes to live history without changing permissions and separate writers remain readable');

  const recent = { id: 'recent', preview: 'Recent conversation', cwd: '/tmp', updatedAt: 20 };
  const older = { id: 'older', name: 'Older pinned conversation', cwd: '/older', updatedAt: 1 };
  state.pinnedIds = new Set([older.id]);
  state.pinnedThreads.clear();
  const moreCursors = [];
  api.rpc = async (method, params) => {
    if (method === 'thread/list' && params.cursor) {
      moreCursors.push(params.cursor);
      if (moreCursors.length === 1) return { data: [], nextCursor: null, failed: true, errors: [{ provider: 'codex', message: 'Next page unavailable' }] };
      return { data: [recent], nextCursor: null, providers: ['codex'] };
    }
    if (method === 'thread/list') return { data: [recent], nextCursor: 'next-page' };
    check(method === 'thread/read' && params.threadId === older.id && !params.includeTurns, 'Old pin was loaded with the wrong RPC');
    return { thread: older };
  };
  await loadThreads();
  check($('threads').querySelector('.thread').dataset.threadId === older.id, 'Pin outside the first page is missing');
  check($('threads').querySelectorAll('.thread').length === 2 && !$('more-threads').hidden, 'Pinned loading broke pagination');
  await $('more-threads').onclick();
  check(!$('more-threads').hidden && !$('more-threads').disabled && state.threadCursor === 'next-page' && state.threads.some(thread => thread.id === recent.id), 'A failed next page removed the retry or existing chats');
  await $('more-threads').onclick();
  check($('more-threads').hidden && $('error').hidden && moreCursors.join(',') === 'next-page,next-page', 'Retrying the same page failed to advance or clear its warning');
  const initialPins = $('threads').querySelectorAll('.pin-thread');
  check(getComputedStyle(initialPins[0]).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(initialPins[0].querySelector('svg')).fill === getComputedStyle(initialPins[0]).color, 'Pinned icon should be filled without a button background');
  check(getComputedStyle(initialPins[1]).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(initialPins[1].querySelector('svg')).fill === 'none', 'Unpinned icon should be an outline without a button background');
  const pinTheme = document.documentElement.dataset.theme || 'system';
  for (const [theme, expected] of [['light', 'rgb(138, 107, 19)'], ['dark', 'rgb(216, 195, 127)'], ['purple', 'rgb(216, 195, 127)']]) {
    applyTheme(theme);
    check(getComputedStyle(initialPins[0].parentElement.querySelector('strong')).color === expected && getComputedStyle(initialPins[1].parentElement.querySelector('strong')).color !== expected, 'Pinned titles did not use a readable yellow color in ' + theme);
  }
  applyTheme(pinTheme);
  let pinCalls = 0;
  api.setPin = async (id, pinned) => {
    pinCalls++;
    check(id === recent.id && pinned, 'Wrong pin mutation');
    return [older.id, recent.id];
  };
  await $('threads').querySelectorAll('.pin-thread')[1].onclick();
  check(pinCalls === 1 && state.pinnedIds.has(recent.id), 'Pin button did not save the conversation');
  check($('threads').querySelectorAll('.thread').length === 2, 'Pin duplicated a conversation');
  check($('threads').querySelectorAll('.pin-thread[aria-pressed="true"]').length === 2, 'Pin buttons have the wrong state');
  $('search').value = 'Older';
  renderThreads();
  check($('threads').querySelectorAll('.thread').length === 1 && $('threads').querySelector('.thread').dataset.threadId === older.id, 'Search did not filter pinned conversations');
  $('search').value = '';
  api.setPin = async () => { throw new Error('Cannot save pins'); };
  let pinFailed = false;
  try { await togglePin(older); } catch { pinFailed = true; }
  check(pinFailed && state.pinnedIds.has(older.id) && !state.pinning.size, 'Failed save changed the pinned state');
  api.setPin = async () => [];
  await togglePin(older);
  check(!state.pinnedIds.size, 'Unpin did not apply the saved pin list');
  let resolvePin;
  api.setPin = () => new Promise(resolve => { resolvePin = resolve; });
  const savingPin = togglePin(recent);
  state.options = { mode: 'local' };
  state.pinnedIds.clear(); state.pinnedThreads.clear(); state.pinning.clear();
  resolvePin([recent.id]); await savingPin;
  check(!state.pinnedIds.size, 'A late pin response crossed machines');
  {
    const before = { rpc: api.rpc, threads: state.threads, failedPins: state.failedPins };
    const known = { id: 'startup-known-pin', name: 'Known pinned title', cwd: '/tmp' };
    const pending = { id: 'startup-pending-pin', name: 'Restored pinned title', cwd: '/tmp' };
    const faster = { id: 'startup-fast-pin', name: 'Faster pin lookup', cwd: '/tmp' };
    const ready = { id: 'startup-ready', name: 'Newly loaded conversation', cwd: '/tmp' };
    state.pinnedIds = new Set([known.id, pending.id, faster.id]); state.pinnedThreads.clear(); state.failedPins = new Set(); state.threads = [known];
    let releaseLookup;
    api.rpc = async (method, params) => {
      if (method === 'thread/list') return { data: params.searchTerm ? [{ id: 'startup-search-only', name: 'Restored search result', cwd: '/tmp' }] : [known, ready], nextCursor: null };
      if (params.threadId === faster.id) return { thread: faster };
      return new Promise(resolve => { releaseLookup = resolve; });
    };
    const tick = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };
    const title = id => $('threads').querySelector(`[data-thread-id="${id}"] strong`)?.textContent;
    renderThreads();
    check(title(known.id) === known.name && title(pending.id) === 'Loading conversation…' && !$('threads').textContent.includes('Unavailable conversation'), 'Startup pins falsely reported unavailable or replaced a known title before loading');
    await loadThreads(); await tick();
    check(releaseLookup && title(pending.id) === 'Loading conversation…' && title(known.id) === known.name, 'An in-flight pinned-title lookup showed an unavailable conversation');
    check(title(ready.id) === ready.name, 'A slow pin lookup blocked the initial conversation list');
    await new Promise(resolve => setTimeout(resolve, pinRedrawDelay + 10));
    check(title(faster.id) === faster.name && title(pending.id) === 'Loading conversation…', 'A slow pin lookup blocked an independently resolved pin');
    const snapshot = readSidebarSnapshot();
    snapshot.threads.push({ ...pending, name: 'Stale pinned title', projectId: 'old-project' });
    writeSidebarSnapshot(snapshot);
    releaseLookup({ thread: pending }); await tick();
    check(title(pending.id) === pending.name, 'A completed pin lookup did not restore its title');
    $('search').value = 'Restored'; $('search').oninput();
    await loadThreads();
    await new Promise(resolve => setTimeout(resolve, pinCacheSaveDelay + 10));
    const cached = JSON.parse(localStorage.getItem(sidebarSnapshotKey()));
    check(cached.pinned.some(pin => pin.id === faster.id) && cached.pinned.some(pin => pin.id === pending.id), 'Starting a search discarded resolved pins before their cache was saved');
    const cachedRow = cached.threads.find(thread => thread.id === pending.id);
    check(cachedRow?.name === pending.name && cachedRow.projectId === null, 'The cached conversation list retained a stale copy of a resolved pin');
    check(cached.threads.some(thread => thread.id === ready.id) && !cached.threads.some(thread => thread.id === 'startup-search-only'), 'Saving resolved pins during a search replaced the cached conversation list');
    $('search').value = ''; await loadThreads();
    state.pinnedThreads.delete(pending.id);
    api.rpc = async method => { if (method === 'thread/list') return { data: [known], nextCursor: null }; throw new Error('Temporary pin lookup failure'); };
    await loadThreads(); await tick();
    check(title(pending.id) === 'Could not load conversation', 'A failed pin lookup stayed loading or claimed the conversation was unavailable');
    api.rpc = async method => method === 'thread/list' ? { data: [known], nextCursor: null } : new Promise(resolve => { releaseLookup = resolve; });
    await loadThreads(); await tick();
    check(title(pending.id) === 'Loading conversation…', 'Retrying a pin lookup kept a stale failure label');
    releaseLookup({ thread: pending }); await tick();
    check(title(pending.id) === pending.name, 'A recovered pinned conversation kept its failure label');
    api.rpc = before.rpc; state.threads = before.threads; state.failedPins = before.failedPins; state.pinnedIds.clear(); state.pinnedThreads.clear();
  }
  results.push('pins load beyond pagination, stay unique, filter in search, and handle save failures and machine switches');
  {
    const before = { rpc: api.rpc, setPin: api.setPin, pins: api.pins, sync: api.conversationSync, options: state.options,
      threads: state.threads, projects: projects.data, preview: state.sidebarPreview, archives: preferences.archivedThreads, savedArchives: savedPreferences.archivedThreads };
    const first = { id: 'completion-project-a', name: 'Project A', roots: [{ path: '/a' }] };
    const second = { id: 'completion-project-b', name: 'Project B', roots: [{ path: '/b' }] };
    const missingProject = { id: 'completion-missing-project', name: 'Missing project', roots: [{ path: '/missing' }] };
    const a = { id: 'completion-chat-a', name: 'Chat A', cwd: '/a', projectId: first.id };
    const b = { id: 'completion-chat-b', name: 'Chat B', cwd: '/b', projectId: second.id };
    const older = { ...b, id: 'completion-older-chat', name: 'Older chat' };
    const other = { id: 'completion-other-chat', name: 'Other chat', cwd: '/tmp' };
    const olderOther = { ...other, id: 'completion-older-other-chat', name: 'Older other chat' };
    const unlisted = { id: 'completion-unlisted-chat', name: 'Chat in unlisted project', cwd: '/missing', projectId: missingProject.id };
    const cachedUnlisted = { ...unlisted, id: 'completion-cached-unlisted-chat', name: 'Cached chat in unlisted project' };
    const cachedOlder = { ...cachedUnlisted, id: 'completion-cached-older-chat' };
    const pinned = { id: 'completion-pinned-chat', name: 'Older pinned chat', cwd: '/a' };
    const unlistedPin = { ...unlisted, id: 'completion-unlisted-pin', name: 'Pinned chat in unlisted project' };
    const unresolved = { ...cachedUnlisted, id: 'completion-unresolved-chat' };
    const calls = [];
    const failingGroups = new Set();
    let currentText = 'Initial history', holdFirstPage, releaseFirstPage, firstTitle = a.name;
    let reassigned = false;
    api.rpc = async (method, params) => {
      calls.push({ method, ...params });
      if (method === 'thread/read' && params.threadId === unresolved.id) throw new Error('Pin lookup unavailable');
      if (method === 'thread/read' && params.threadId === unlistedPin.id) return { thread: unlistedPin };
      if (method === 'thread/read') return { thread: { ...(params.threadId === pinned.id ? { ...pinned, projectId: first.id } : params.threadId === a.id ? a : b) } };
      if (method === 'thread/turns/list') return { data: [{ id: 'completion-history', status: 'completed', items: [{ id: 'completion-reply', type: 'agentMessage', text: currentText }] }], nextCursor: null };
      if (method === 'thread/list' && !params.cursor && failingGroups.has(params.projectId)) return { data: [], nextCursor: null, failed: true, errors: [{ provider: 'codex', message: 'Sidebar refresh unavailable' }] };
      if (params.projectId === first.id) {
        if (holdFirstPage) {
          const started = holdFirstPage;
          holdFirstPage = null;
          await new Promise(resolve => { releaseFirstPage = resolve; started(); });
        }
        const data = [{ ...a, name: firstTitle }];
        if (reassigned) data.push({ ...cachedUnlisted, cwd: '/a', projectId: first.id });
        return { data, nextCursor: null };
      }
      if (params.projectId === second.id) {
        if (!params.cursor) return { data: [b], nextCursor: 'older' };
        const data = [older];
        if (reassigned) data.push({ ...cachedOlder, cwd: '/b', projectId: second.id });
        return { data, nextCursor: null };
      }
      if (params.projectId === missingProject.id) return { data: [unlisted, cachedUnlisted], nextCursor: null };
      if (method === 'thread/list') return params.cursor ? { data: [olderOther], nextCursor: null } : { data: [other], nextCursor: 'other-older' };
      return { data: [], nextCursor: null };
    };
    try {
      resetThread(); state.options = { mode: 'local', machine: 'scoped-completion-test' }; projects.data = [first, second];
      await loadThreads();
      const row = id => $('threads').querySelector(`.thread[data-thread-id="${id}"]`);
      const originalRow = row(a.id);
      await originalRow.onclick();
      await row(b.id).onclick();
      check(row(a.id) === originalRow && row(b.id).getAttribute('aria-current') === 'true', 'Chat switching rebuilt the sidebar or lost the selection');
      calls.length = 0;
      for (const id of ['completion-one', 'completion-two']) {
        handleNotification({ method: 'turn/completed', params: { threadId: a.id, turn: { id, status: 'completed' } } });
      }
      await new Promise(resolve => setTimeout(resolve, 180));
      const lists = calls.filter(call => call.method === 'thread/list');
      check(lists.length === 1 && lists[0].projectId === first.id && row(b.id), 'Background completion fetched unrelated projects, lost a row, or did not coalesce');
      currentText = 'Fresh history after the background turn';
      calls.length = 0;
      await row(a.id).onclick();
      check(calls.some(call => call.method === 'thread/turns/list' && call.threadId === a.id) && $('messages').textContent.includes(currentText), 'Opening a cached conversation failed to read and display its latest history');

      failingGroups.add(null);
      const beforeFailureRows = state.threads;
      handleNotification({ method: 'turn/completed', params: { threadId: other.id, turn: { id: 'completion-refresh-failed', status: 'completed' } } });
      await new Promise(resolve => setTimeout(resolve, 180));
      check(state.threads === beforeFailureRows && row(other.id) && state.threadCursor === 'other-older' && !$('more-threads').hidden && state.threadCoverage.get(null) === 1,
        'A failed background refresh discarded the sidebar rows, cursor, or coverage');
      failingGroups.clear();
      await $('more-threads').onclick();
      check(row(olderOther.id) && state.threadCursor === null && calls.some(call => call.method === 'thread/list' && call.cursor === 'other-older'),
        'Load more could not use the preserved sidebar cursor');
      failingGroups.add(second.id);
      firstTitle = 'Refreshed while the other project was unavailable';
      await loadThreads();
      check(row(a.id).textContent.includes(firstTitle) && row(b.id) && projects.cursors.get(second.id) === 'older' && state.threadCoverage.get(second.id) === 1,
        'A partial refresh failed to update the healthy project or preserve the failed project’s rows and cursor');
      failingGroups.clear();

      const projectRefresh = new Promise(resolve => { holdFirstPage = resolve; });
      firstTitle = 'Refreshed while another project paginated';
      handleNotification({ method: 'turn/completed', params: { threadId: a.id, turn: { id: 'completion-during-pagination', status: 'completed' } } });
      await projectRefresh;
      await loadThreads(true, second.id);
      releaseFirstPage();
      await new Promise(resolve => setTimeout(resolve, 180));
      check(row(a.id).textContent.includes(firstTitle) && row(older.id), 'Pagination discarded the affected project refresh or its own newly loaded page');

      state.pinnedIds.add(pinned.id); state.pinnedThreads.set(pinned.id, pinned); renderThreads();
      check(!row(pinned.id).closest('.project-group'), 'The pinned-chat fixture already placed the chat in its new project');
      await row(pinned.id).onclick();
      check(!state.threads.some(thread => thread.id === pinned.id) && row(pinned.id).closest('.project-group')?.dataset.projectId === first.id, 'Opening an older pinned chat did not refresh its project grouping');

      state.threads.push(unlisted);
      state.sidebarPreview = { threads: [cachedUnlisted], pinned: [], projects: [], partial: true };
      renderThreads();
      handleNotification({ method: 'turn/completed', params: { threadId: other.id, turn: { id: 'completion-other-refresh', status: 'completed' } } });
      await new Promise(resolve => setTimeout(resolve, 180));
      check([unlisted, cachedUnlisted].every(thread => row(thread.id)?.closest('.other-conversations')), 'Refreshing Other conversations dropped a chat assigned to an unlisted project');
      await loadThreads();
      check([unlisted, cachedUnlisted].every(thread => row(thread.id)), 'Refreshing the listed projects dropped a chat outside those projects');
      state.sidebarPreview.threads.push(cachedOlder, unresolved);
      reassigned = true;
      await loadThreads();
      await loadThreads(true, second.id);
      check(row(cachedUnlisted.id)?.closest('.project-group')?.dataset.projectId === first.id && row(cachedOlder.id)?.closest('.project-group')?.dataset.projectId === second.id,
        'A live chat did not replace its cached project assignment after refresh or pagination');
      reassigned = false;
      await loadThreads();
      check(!row(cachedUnlisted.id) && !row(cachedOlder.id), 'Archived chats reappeared from cached project assignments');
      check(row(unresolved.id), 'Refreshing live chats discarded an unrelated cached chat');

      await row(a.id).onclick();
      const oldPin = { ...pinned, projectId: missingProject.id };
      state.sidebarPreview.threads.push(oldPin, unlistedPin);
      state.sidebarPreview.pinned.push(oldPin, unresolved, unlistedPin);
      state.pinnedThreads.delete(pinned.id);
      state.pinnedIds.add(unresolved.id);
      state.pinnedIds.add(unlistedPin.id);
      await loadThreads();
      check(!state.threads.some(thread => thread.id === pinned.id) && row(pinned.id)?.closest('.project-group')?.dataset.projectId === first.id,
        'The pin lookup did not replace the cached project assignment outside the current page');
      state.pinnedIds.delete(pinned.id); state.pinnedThreads.delete(pinned.id);
      await loadThreads();
      check(!row(pinned.id), 'A remotely archived pin reappeared from its stale project assignment');
      check(row(unresolved.id)?.textContent === unresolved.name && readSidebarSnapshot().pinned.some(thread => thread.id === unresolved.id),
        'A failed pin lookup lost the cached title');

      api.setPin = async (id, value) => {
        check(id === unlistedPin.id && !value, 'Unpin did not target the unlisted chat');
        return [unresolved.id];
      };
      await togglePin(unlistedPin);
      await loadThreads();
      check(row(unlistedPin.id)?.closest('.other-conversations') && !row(unlistedPin.id).disabled && !state.pinnedIds.has(unlistedPin.id),
        'Unpinning a chat in an unlisted project removed its usable sidebar row');

      resetThread(); state.threads = []; state.pinnedThreads.clear(); restoreSidebar();
      await loadThreads();
      check(row(unlistedPin.id) && !row(unlistedPin.id).disabled && !state.threads.some(thread => thread.id === unlistedPin.id),
        'Restarting made the cached unpinned chat unclickable');
      const beforeLookup = api.rpc;
      let finishLookup, finishLink;
      api.rpc = async (method, params) => {
        if (method === 'thread/read' && params.threadId === unlistedPin.id) return new Promise(resolve => { finishLookup = resolve; });
        if (method === 'thread/read' && params.threadId === a.id) return new Promise(resolve => { finishLink = resolve; });
        return beforeLookup(method, params);
      };
      const delayedLookup = row(unlistedPin.id).onclick({ detail: 1 });
      const delayedLink = openConversationLink(a.id);
      finishLookup({ thread: unlistedPin }); await delayedLookup;
      finishLink({ thread: a }); await delayedLink;
      check(state.thread?.id === a.id && !state.threads.some(thread => thread.id === unlistedPin.id), 'A slow cached lookup replaced a newer conversation link click');

      api.rpc = beforeLookup; calls.length = 0;
      await row(unlistedPin.id).onclick({ detail: 1 });
      check(state.thread?.id === unlistedPin.id && state.thread.cwd === unlistedPin.cwd && document.activeElement === $('prompt')
        && calls.filter(call => call.method === 'thread/read' && call.threadId === unlistedPin.id).length === 1,
        'Opening the cached chat failed to reuse its validated metadata or focus the prompt');

      const alias = { ...unlistedPin, id: 'completion-old-native-id' };
      state.sidebarPreview.threads.push(alias);
      api.rpc = (method, params) => method === 'thread/read' && params.threadId === alias.id
        ? Promise.resolve({ thread: unlistedPin, requestedThreadId: alias.id }) : beforeLookup(method, params);
      renderThreads();
      const openedSelection = state.selection;
      await row(alias.id).onclick();
      check(state.thread?.id === unlistedPin.id && !row(alias.id) && !readSidebarSnapshot().threads.some(thread => thread.id === alias.id),
        'A verified alias did not resolve to the existing conversation or remove its obsolete sidebar row');
      check(state.selection === openedSelection, 'A cached alias reopened the current conversation');

      await row(a.id).onclick();
      state.sidebarPreview.threads.push(alias);
      const readAlias = api.rpc;
      api.rpc = async (method, params) => {
        if (method === 'thread/turns/list' && params.threadId === unlistedPin.id) throw new Error('History read failed');
        return readAlias(method, params);
      };
      renderThreads();
      await row(alias.id).onclick();
      check(state.thread?.id === unlistedPin.id && state.historyLoadFailed && !$('error').hidden && $('error-text').textContent === 'History read failed',
        'Opening through a cached alias hid the current conversation’s history error');
      dismissError();
      api.rpc = beforeLookup;

      api.pins = async () => [unresolved.id];
      api.conversationSync = async () => ({ catalog: conversationSync.catalog, draftRevision: drafts.syncedRevision, conflicts: [] });
      savedPreferences.archivedThreads = { [accessKey()]: [unlistedPin.id] };
      await refreshConversationSync();
      const stored = JSON.parse(localStorage.getItem(sidebarSnapshotKey()));
      check(!row(unlistedPin.id) && !stored.threads.some(thread => thread.id === unlistedPin.id),
        'Archiving the unpinned chat left its unlisted sidebar row or cached copy');

      projects.data.push(missingProject);
      await loadThreads();
      check([unlisted, cachedUnlisted].every(thread => row(thread.id)?.closest('.project-group')?.dataset.projectId === missingProject.id), 'Chats stayed ungrouped after their project returned');
    } finally {
      resetThreadListRequests();
      for (const id of [pinned.id, unresolved.id, unlistedPin.id]) {
        state.pinnedIds.delete(id); state.pinnedThreads.delete(id); state.failedPins.delete(id);
      }
      api.rpc = before.rpc; api.setPin = before.setPin; api.pins = before.pins; api.conversationSync = before.sync;
      preferences.archivedThreads = before.archives; savedPreferences.archivedThreads = before.savedArchives;
      projects.data = before.projects; state.options = before.options; state.threads = before.threads; state.sidebarPreview = before.preview; state.threadQuery = null;
    }
  }
  results.push('sidebar refreshes preserve pagination and unresolved chats, and discard cached copies of live chats');
  resetThread();
  state.connected = true;
  state.active.clear();
  state.options = { mode: 'ssh', host: 'attachment-test', port: 22 };
  permissionControl.value = 'danger-full-access';
  permissionControl.onchange();
  permissionControl.value = 'read-only';
  restoreAccess();
  check(policy().approvalPolicy === 'never', 'Saved full access still asks for approval');
  for (const sandbox of ['read-only', 'workspace-write']) {
    permissionControl.value = sandbox;
    check(policy().approvalPolicy === 'on-request', 'Restricted access lost approval prompts');
  }
  state.options = { mode: 'local' }; restoreAccess();
  check(policy().sandbox === 'workspace-write', 'Full access crossed machines');
  state.options = { mode: 'ssh', host: 'attachment-test', port: 22 };
  restoreAccess();
  results.push('full access disables prompts and persists per machine');

  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
  const imageFile = new File([Uint8Array.from(atob(png.split(',')[1]), c => c.charCodeAt(0))], 'test.png', { type: 'image/png' });
  const waitImages = async () => {
    for (let i = 0; i < 100 && state.images.some(image => !image.url); i++) await new Promise(resolve => setTimeout(resolve, 10));
    check(state.images.every(image => image.url), 'Image reading did not finish');
  };
  const drop = new DataTransfer(); drop.items.add(imageFile);
  $('prompt').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: drop }));
  await waitImages();
  check(state.images.length === 1 && $('attachments').querySelector('img').src === png, 'Drop did not create a preview');
  $('attachments').querySelector('button').click();
  check(!state.images.length && $('attachments').hidden, 'Remove left an attachment behind');
  await addImages([new File(['<svg/>'], 'bad.svg', { type: 'image/svg+xml' })]);
  check(!state.images.length, 'Unsafe image type was accepted');
  await addImages([{ type: 'image/png', size: 21 * 1024 * 1024 }]);
  check(!state.images.length, 'Oversized attachment was accepted');
  $('error').hidden = true;
  await addImages([imageFile]);
  await waitImages();
  const sent = [];
  api.rpc = async (method, params, context) => {
    sent.push({ method, params, context });
    if (method === 'thread/start') return { thread };
    if (method === 'turn/start') return { turn: { id: 'image-turn', status: 'completed' } };
    return { data: [], nextCursor: null };
  };
  await send();
  check(sent[0].params.approvalPolicy === 'never' && sent[0].params.sandbox === 'danger-full-access', 'New thread did not get full access');
  check(sent[1].params.approvalPolicy === 'never' && sent[1].params.sandboxPolicy.type === 'dangerFullAccess', 'Turn did not get full access');
  check(sent[1].params.input.length === 1 && sent[1].params.input[0].url === png, 'Image-only message was not sent as an image');
  check(sent[1].context.repairReasoning === true && !Object.hasOwn(sent[1].params, 'repairReasoning'), 'Explicit Send did not permit repair separately from the native turn payload');
  check(!state.images.length && $('messages').querySelector('.message-image'), 'Sent image is missing or draft was not cleared');
  const before = sent.length;
  await send(); check(sent.length === before, 'Empty message was sent');
  await addImages([imageFile]); await waitImages();
  $('prompt').value = 'Describe this image';
  api.rpc = async (method, params) => {
    if (method === 'turn/start') { check(params.input[0].text === 'Describe this image' && params.input[1].url === png, 'Text/image payload is wrong'); throw new Error('Send failed'); }
  };
  await send();
  check(state.images.length === 1 && $('prompt').value === 'Describe this image', 'Failed send lost the image or text draft');
  $('error').hidden = true;
  const blocked = new File(['no'], 'late.png', { type: 'image/png' });
  await addImages([blocked]); resetThread(); await new Promise(resolve => setTimeout(resolve, 30));
  check(!state.images.length, 'Late file read leaked into a new conversation');
  renderItem({ id: 'remote-image', type: 'userMessage', content: [{ type: 'image', url: 'https://untrusted.example/track.png' }] });
  check(!state.items.get('remote-image').body.querySelector('img'), 'History loaded an external image');
  localStorage.removeItem(accessKey());
  results.push('image drop, preview, removal, validation, image-only/text sends, failed draft restoration, and stale reads');
  resetThread(); state.active.clear(); state.queues.clear(); state.finished.clear();
  state.options = { mode: 'ssh', host: 'queue-test', port: 22 };
  state.connected = true;
  const threadA = { id: 'queue-a', cwd: '/tmp/a', name: 'Task A' };
  const threadB = { id: 'queue-b', cwd: '/tmp/b', name: 'Task B' };
  state.owned.add(threadA.id); state.owned.add(threadB.id);
  const queueCalls = [];
  let sequence = 0;
  const settle = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };
  api.rpc = async (method, params, context) => {
    queueCalls.push({ method, params, context });
    if (method === 'turn/start') return { turn: { id: `queued-${++sequence}`, status: 'inProgress' } };
    if (method === 'turn/steer') return { turnId: params.expectedTurnId };
    return { data: [], nextCursor: null };
  };
  setThread(threadA); state.active.set(threadA.id, 'original-a'); updateBusy();
  $('prompt').value = 'First follow-up'; await send();
  $('prompt').value = 'Second follow-up'; await send();
  check(!queueCalls.length && state.queues.get(queueKey(threadA.id)).messages.length === 2, 'Queue sent before the current turn finished');
  check(!$('send').hidden && !document.getElementById('steer') && $('queued-messages').children.length === 2 && [...$('queued-messages').querySelectorAll('button')].some(button => button.textContent === 'Steer'), 'Queue controls are missing');
  setThread(threadB); state.active.set(threadB.id, 'original-b');
  handleNotification({ method: 'turn/completed', params: { threadId: threadA.id, turn: { id: 'original-a', status: 'completed' } } });
  await settle();
  let starts = queueCalls.filter(call => call.method === 'turn/start');
  check(starts.length === 1 && starts[0].params.threadId === threadA.id && starts[0].params.input[0].text === 'First follow-up', 'Queue crossed threads or changed order');
  check(starts[0].context.repairReasoning !== true, 'Background queue draining permitted automatic history repair');
  check(!$('messages').textContent.includes('First follow-up'), 'Background queued message appeared in another chat');
  handleNotification({ method: 'turn/completed', params: { threadId: threadA.id, turn: { id: 'original-a', status: 'completed' } } });
  await settle();
  check(state.active.get(threadA.id) === 'queued-1' && queueCalls.filter(call => call.method === 'turn/start').length === 1, 'Duplicate completion sent the next message early');
  handleNotification({ method: 'turn/completed', params: { threadId: threadA.id, turn: { id: 'queued-1', status: 'completed' } } });
  await settle();
  starts = queueCalls.filter(call => call.method === 'turn/start');
  check(starts.length === 2 && starts[1].params.input[0].text === 'Second follow-up', 'Second queued message was lost');
  check(state.active.get(threadB.id) === 'original-b', 'Queue changed another running turn');
  $('prompt').value = 'Keep this older follow-up'; await send();
  $('prompt').value = 'Change direction now'; await send();
  const steerSecond = () => [...$('queued-messages').children[1].querySelectorAll('button')].find(button => button.textContent === 'Steer').onclick();
  await steerSecond();
  const steering = queueCalls.find(call => call.method === 'turn/steer');
  check(steering.params.threadId === threadB.id && steering.params.expectedTurnId === 'original-b' && steering.params.input[0].text === 'Change direction now', 'Steer used the wrong turn');
  const steeredQueue = state.queues.get(queueKey(threadB.id));
  check(steeredQueue.messages.length === 1 && steeredQueue.messages[0].text === 'Keep this older follow-up' && !$('prompt').value, 'Steer removed a different queued message');
  {
    const beforeSteerRpc = api.rpc, beforeSteerSave = api.saveQueue;
    let completeSteerCheck, rejectSteerCheck, finishOtherSave;
    api.rpc = (method, params, context) => method === 'thread/turns/list' && params.threadId === threadB.id && params.limit === 1
      ? new Promise((resolve, reject) => { completeSteerCheck = resolve; rejectSteerCheck = reject; }) : beforeSteerRpc(method, params, context);
    $('prompt').value = 'Send the clicked row after completion'; await send();
    const sentBefore = queueCalls.length;
    const lateSteer = steerSecond(); await settle();
    state.active.set(threadA.id, 'other-chat-running'); setThread(threadA);
    api.saveQueue = patch => patch.thread.id === threadA.id
      ? new Promise(resolve => { finishOtherSave = resolve; }) : beforeSteerSave(patch);
    $('prompt').value = 'Queue a message in the other chat';
    const otherSend = send(); await settle();
    handleNotification({ method: 'turn/completed', params: { threadId: threadB.id, turn: { id: 'original-b', status: 'completed' } } });
    rejectSteerCheck(new Error('Steer history timed out')); await lateSteer;
    check(queueCalls.slice(sentBefore).filter(call => call.method === 'turn/start').length === 1
      && steeredQueue.messages[0]?.text === 'Keep this older follow-up', 'Sending in another chat changed which queue message ran');
    finishOtherSave(); await otherSend; await settle();
    const sentAfter = queueCalls.slice(sentBefore).filter(call => ['turn/start', 'turn/steer'].includes(call.method));
    check(sentAfter.length === 1 && sentAfter[0].method === 'turn/start' && sentAfter[0].params.input[0].text === 'Send the clicked row after completion' && steeredQueue.messages.length === 1 && steeredQueue.messages[0].text === 'Keep this older follow-up', 'A completed turn sent a different message or lost queue order');
    state.queues.delete(queueKey(threadA.id)); state.active.delete(threadA.id);
    api.saveQueue = beforeSteerSave;
    const steerCheckRpc = api.rpc;
    for (const proof of ['notification', 'history', 'stale-reopen']) {
      setThread(threadB);
      const text = 'Send the selected row after ' + proof;
      $('prompt').value = text; await send();
      const beforeNavigation = queueCalls.length;
      const navigatingSteer = steerSecond(); await settle();
      const completed = { id: state.active.get(threadB.id), status: 'completed' };
      let finishReopen;
      api.rpc = (method, params, context) => {
        if (method === 'thread/read') return params.threadId === threadB.id
          ? new Promise(resolve => { finishReopen = resolve; }) : Promise.resolve({ thread: threadA });
        if (proof === 'stale-reopen' && method === 'thread/turns/list' && params.threadId === threadB.id) {
          return Promise.resolve({ data: [{ ...completed, status: 'inProgress', items: [] }], nextCursor: null });
        }
        return steerCheckRpc(method, params, context);
      };
      setThread(threadA);
      const reopening = openThread(threadB);
      if (proof === 'notification') {
        handleNotification({ method: 'turn/completed', params: { threadId: threadB.id, turn: completed } });
        rejectSteerCheck(new Error('History timed out during navigation'));
      } else completeSteerCheck({ data: [completed] });
      await navigatingSteer;
      check(state.loading && finishReopen && steeredQueue.steering?.completed, 'Loading discarded the confirmed completion of the Steer target');
      if (proof === 'stale-reopen') { finishReopen({ thread: threadB }); await reopening; }
      else await openThread(threadA);
      await settle();
      const sends = queueCalls.slice(beforeNavigation).filter(call => ['turn/start', 'turn/steer'].includes(call.method));
      check(sends.length === 1 && sends[0].method === 'turn/start' && sends[0].params.input[0].text === text && !steeredQueue.steering && steeredQueue.messages.length === 1 && steeredQueue.messages[0].text === 'Keep this older follow-up', 'Loading stalled the reserved Steer or sent the wrong row');
      if (proof !== 'stale-reopen') { finishReopen({ thread: threadB }); await reopening; }
      api.rpc = steerCheckRpc;
    }
    setThread(threadB);
    $('prompt').value = 'Keep this if the turn is unconfirmed'; await send();
    const unconfirmedSteer = steerSecond(); await settle();
    rejectSteerCheck(new Error('History unavailable')); await unconfirmedSteer;
    check(steeredQueue.paused && !steeredQueue.steering && steeredQueue.messages.length === 2 && $('queued-messages').children[1].textContent.includes('Retry'), 'An unconfirmed Steer hid Retry or lost a queued message');
    api.rpc = beforeSteerRpc;
    state.queues.delete(steeredQueue.key);
  }
  results.push('queued follow-ups preserve order across chat switches, ignore duplicate completions, and steer the active turn');

  const raceThread = { id: 'queue-disk-race', cwd: '/tmp/race', name: 'Queue disk race' };
  state.threads.push(raceThread); setThread(raceThread); state.owned.add(raceThread.id); state.active.set(raceThread.id, 'race-original');
  $('prompt').value = 'Wait for the next idle turn'; await send();
  const raceQueue = state.queues.get(queueKey(raceThread.id));
  const savedRaceRpc = api.rpc; const savedRaceQueue = api.saveQueue; const raceCalls = [];
  api.rpc = async (method, params) => {
    raceCalls.push({ method, params });
    if (method === 'turn/start') {
      if (state.active.has(raceThread.id)) throw new Error('Conversation already has an active turn');
      return { turn: { id: 'race-follow-up', status: 'inProgress' } };
    }
    return { data: [], nextCursor: null };
  };
  let finishRaceSave; let holdRaceSave = true;
  api.saveQueue = async queue => {
    if (queue.key === raceQueue.key && holdRaceSave) { holdRaceSave = false; await new Promise(resolve => { finishRaceSave = resolve; }); }
    return savedRaceQueue(queue);
  };
  state.active.delete(raceThread.id);
  const raceFlush = flushQueue(raceThread.id); await settle();
  handleNotification({ method: 'turn/started', params: { threadId: raceThread.id, turn: { id: 'race-new-running' } } });
  finishRaceSave(); await raceFlush;
  check(!raceCalls.some(call => call.method === 'turn/start') && !raceQueue.paused && raceQueue.messages.length === 1, 'A new turn during queue saving caused a premature send and a Retry failure');
  check(diagnostics.some(entry => entry.event === 'queue.deferred' && entry.details.threadId === raceThread.id && entry.details.phase === 'after-save' && entry.details.working), 'Deferred queue sends are missing diagnostic evidence');
  handleNotification({ method: 'turn/completed', params: { threadId: raceThread.id, turn: { id: 'race-new-running', status: 'completed' } } }); await settle();
  check(raceCalls.filter(call => call.method === 'turn/start').length === 1 && !raceQueue.messages.length && !raceQueue.paused, 'The deferred follow-up did not send exactly once when the chat became idle');
  api.rpc = savedRaceRpc; api.saveQueue = savedRaceQueue; state.active.delete(raceThread.id);
  results.push('a new native turn during queue saving leaves Now messages queued until idle instead of failing into Retry');

  state.active.set(raceThread.id, 'resume-original'); $('prompt').value = 'Wait for ownership too'; await send();
  const resumeQueue = state.queues.get(queueKey(raceThread.id));
  state.active.delete(raceThread.id); state.owned.delete(raceThread.id);
  let finishQueueResume; const resumeQueueCalls = [];
  api.rpc = async (method, params) => {
    resumeQueueCalls.push({ method, params });
    if (method === 'thread/resume') return new Promise(resolve => { finishQueueResume = resolve; });
    if (method === 'turn/start') return { turn: { id: 'after-resume-turn', status: 'inProgress' } };
    return { data: [], nextCursor: null };
  };
  const resumingFlush = flushQueue(raceThread.id); await settle();
  handleNotification({ method: 'turn/started', params: { threadId: raceThread.id, turn: { id: 'resume-became-active' } } });
  finishQueueResume({ thread: { ...raceThread, status: { type: 'active' } } }); await resumingFlush;
  check(!resumeQueue.paused && resumeQueue.messages.length === 1 && !resumeQueueCalls.some(call => call.method === 'turn/start') && diagnostics.some(entry => entry.event === 'queue.deferred' && entry.details.phase === 'after-resume'), 'A newly resumed running chat was sent a new turn instead of keeping its follow-up queued');
  handleNotification({ method: 'turn/completed', params: { threadId: raceThread.id, turn: { id: 'resume-became-active', status: 'completed' } } }); await settle();
  check(resumeQueueCalls.filter(call => call.method === 'turn/start').length === 1 && !resumeQueue.messages.length, 'Resume-deferred queue did not continue once idle');
  check(!diagnostics.some(entry => JSON.stringify(entry).includes('Wait for ownership too')), 'Queue diagnostics retained message text');
  api.rpc = savedRaceRpc; state.active.delete(raceThread.id);
  results.push('queue ownership acquisition rechecks active turns before sending and records metadata without prompt text');

  setThread(threadA); state.active.set(threadA.id, 'error-turn');
  $('prompt').value = 'Keep this on failure'; await send();
  api.rpc = async method => { if (method === 'turn/start') throw new Error('Network failed'); return { data: [], nextCursor: null }; };
  handleNotification({ method: 'turn/completed', params: { threadId: threadA.id, turn: { id: 'error-turn', status: 'completed' } } });
  await settle();
  const failedQueue = state.queues.get(queueKey(threadA.id));
  check(failedQueue.paused && failedQueue.messages[0].text === 'Keep this on failure', 'Failed queue lost its message or retried automatically');
  $('error').hidden = true;
  state.queues.clear(); state.active.clear();
  let resolveStart;
  api.rpc = (method, params) => {
    if (method === 'turn/start') {
      handleNotification({ method: 'turn/started', params: { threadId: threadA.id, turn: { id: 'fast-turn' } } });
      handleNotification({ method: 'turn/completed', params: { threadId: threadA.id, turn: { id: 'fast-turn', status: 'completed' } } });
      return new Promise(resolve => { resolveStart = resolve; });
    }
    return Promise.resolve({ data: [], nextCursor: null });
  };
  $('prompt').value = 'Fast completion'; const fast = send();
  resolveStart({ turn: { id: 'fast-turn', status: 'inProgress' } }); await fast;
  check(!state.active.has(threadA.id), 'Late turn/start response resurrected a finished turn');
  results.push('failed queued sends pause with their drafts intact and early completion cannot resurrect a turn');

  {
    const previousRpc = api.rpc, options = state.options;
    const calls = []; let latest, hold, release, fastRetry;
    const queueFor = (id, paused = true) => {
      state.finished.delete(id); state.active.set(threadA.id, id); state.owned.add(threadA.id);
      threadA.status = { type: 'active' };
      const message = { draftId: crypto.randomUUID(), text: 'Recovery follow-up', images: [], input: [{ type: 'text', text: 'Recovery follow-up' }], access: policy(), mode: 'default', model: $('model').value, effort: $('effort').value, machine: accessKey(), thread: threadA };
      const queue = { key: queueKey(threadA.id), machine: accessKey(), thread: threadA, messages: [message], paused };
      state.queues.clear(); state.queues.set(queue.key, queue); renderQueue(); return queue;
    };
    api.rpc = async (method, params, context) => {
      calls.push({ method, params: structuredClone(params), context });
      if (method === 'thread/turns/list') {
        check(params.limit === 1 && params.itemsView === 'notLoaded', 'Queue recovery requested full message history');
        if (hold) return new Promise(resolve => { release = () => resolve({ data: [latest], nextCursor: null }); });
        return { data: [latest], nextCursor: null };
      }
      if (method === 'turn/start') {
        const turn = { id: 'recovered-follow-up-' + calls.length, status: 'inProgress' };
        if (fastRetry) handleNotification({ method: 'turn/completed', params: { threadId: threadA.id, turn: { ...turn, status: 'completed' } } });
        return { turn };
      }
      return { data: [], nextCursor: null };
    };
    setThread(threadA); $('prompt').value = 'Keep my typed recovery draft'; $('prompt').focus(); $('prompt').setSelectionRange(5, 5);
    let queue = queueFor('missing-terminal-failure', false);
    latest = { id: 'missing-terminal-failure', status: 'failed', items: [] };
    handleNotification({ method: 'error', params: { threadId: threadA.id, turnId: latest.id, willRetry: false, error: { message: 'Native task failed' } } });
    handleNotification({ method: 'thread/status/changed', params: { threadId: threadA.id, status: { type: 'idle' } } }); await settle();
    check(!state.active.has(threadA.id) && queue.paused && queue.messages.length === 1 && !calls.some(call => call.method === 'turn/start'), 'Idle recovery lost or automatically retried an uncertain queued send');
    check([...$('queued-messages').querySelectorAll('button')].some(button => button.textContent === 'Retry') && ![...$('queued-messages').querySelectorAll('button')].some(button => button.textContent === 'Steer'), 'A recovered idle task still offered Steer instead of Retry');
    check($('prompt').value === 'Keep my typed recovery draft' && document.activeElement === $('prompt') && $('prompt').selectionStart === 5, 'Queue reconciliation changed the draft or keyboard focus');
    await retryQueue(queue); await settle();
    check(!queue.messages.length && calls.filter(call => call.method === 'turn/start').length === 1, 'Explicit Retry did not submit the preserved queued message exactly once');
    check(calls.find(call => call.method === 'turn/start').context.repairReasoning === true, 'Explicit Retry did not permit history repair');
    queue = queueFor('missing-terminal-success', false); latest = { id: 'missing-terminal-success', status: 'completed', items: [] };
    handleNotification({ method: 'thread/status/changed', params: { threadId: threadA.id, status: { type: 'idle' } } }); await settle();
    check(!queue.messages.length && calls.filter(call => call.method === 'turn/start').length === 2, 'A positively verified missed completion left a normal unsent follow-up stuck');
    check(calls.filter(call => call.method === 'turn/start')[1].context.repairReasoning !== true, 'Idle recovery permitted automatic history repair');
    queue = queueFor('old-idle-check'); latest = { id: 'old-idle-check', status: 'completed', items: [] }; hold = true;
    handleNotification({ method: 'thread/status/changed', params: { threadId: threadA.id, status: { type: 'idle' } } }); await settle();
    handleNotification({ method: 'turn/started', params: { threadId: threadA.id, turn: { id: 'newer-running-turn' } } });
    release(); await settle();
    check(state.active.get(threadA.id) === 'newer-running-turn' && queue.paused && queue.messages.length === 1 && calls.filter(call => call.method === 'turn/start').length === 2, 'An older idle response cleared or submitted over a newer native turn');
    queue = queueFor('check-before-question'); latest = { id: 'check-before-question', status: 'completed', items: [] };
    handleNotification({ method: 'thread/status/changed', params: { threadId: threadA.id, status: { type: 'idle' } } }); await settle();
    handleNotification({ id: 'recovery-question', method: 'item/tool/requestUserInput', params: { threadId: threadA.id, turnId: 'question-turn', questions: [{ id: 'answer', question: 'Still waiting for an answer?' }] } });
    release(); await settle();
    check(state.requests.has('recovery-question') && state.active.has(threadA.id) && queue.paused, 'An older idle check hid a newly received unanswered question');
    hold = false; latest = { id: 'question-turn', status: 'inProgress', items: [] };
    await retryQueue(queue); await settle();
    check(state.active.get(threadA.id) === 'question-turn' && state.requests.has('recovery-question') && queue.messages.length === 1 && calls.filter(call => call.method === 'turn/start').length === 2, 'Retry bypassed a real running question or duplicated its queued message');
    state.requests.clear(); renderRequests();
    queue = queueFor('old-machine-check'); latest = { id: 'old-machine-check', status: 'completed', items: [] }; hold = true;
    handleNotification({ method: 'thread/status/changed', params: { threadId: threadA.id, status: { type: 'idle' } } }); await settle();
    state.options = { ...options, host: 'different-machine' }; release(); await settle();
    check(state.active.get(threadA.id) === 'old-machine-check' && queue.paused && calls.filter(call => call.method === 'turn/start').length === 2, 'A stale machine response changed the current active turn or sent a queued draft');
    state.options = options; hold = false;
    for (const terminal of ['failed', 'interrupted']) {
      queue = queueFor('retry-reconcile-' + terminal);
      latest = { id: 'retry-reconcile-' + terminal, status: terminal, items: [] };
      const before = calls.filter(call => call.method === 'turn/start').length;
      await retryQueue(queue); await settle();
      check(!queue.messages.length && calls.filter(call => call.method === 'turn/start').length === before + 1, 'Retry required a second click after reconciling ' + terminal);
    }
    for (const cancel of [false, true]) {
      queue = queueFor('joined-retry-' + cancel); latest = { id: 'joined-retry-' + cancel, status: 'failed', items: [] }; hold = true;
      const before = calls.filter(call => call.method === 'turn/start').length;
      const checking = reconcileActiveTurn(threadA.id); await settle();
      const retrying = retryQueue(queue); await settle();
      if (cancel) await pauseQueue(queue, 'requested');
      release(); await checking; await retrying; await settle();
      check(calls.filter(call => call.method === 'turn/start').length === before + (cancel ? 0 : 1) && queue.messages.length === (cancel ? 1 : 0), 'Retry joining an existing reconciliation lost its authorization or ignored cancellation');
    }
    hold = false;
    const savedSound = { ...completionSound }, soundEnabled = preferences.completionSound, soundVolume = $('completion-volume').value;
    let chimes = 0;
    completionSound.audio = { pause() {}, play: async () => { chimes++; } };
    preferences.completionSound = true; $('completion-volume').value = '50';
    for (const scenario of ['completed', 'inProgress', 'fast']) {
      const id = 'retry-second-' + scenario;
      queue = queueFor(id);
      const first = queue.messages[0];
      const second = { ...first, draftId: crypto.randomUUID(), text: 'Retry only this message', input: [{ type: 'text', text: 'Retry only this message' }] };
      queue.messages.push(second);
      latest = { id, status: scenario === 'completed' ? 'completed' : 'inProgress', items: [] };
      fastRetry = scenario === 'fast';
      renderQueue();
      const before = calls.length;
      const beforeChimes = chimes;
      completionSound.lastAt = -Infinity;
      const row = $('queued-messages').children[1];
      const retrying = [...row.querySelectorAll('button')].find(button => button.textContent === 'Retry').onclick();
      const otherRetry = () => [...$('queued-messages').children[0].querySelectorAll('button')].find(button => button.textContent === 'Retry');
      check(otherRetry()?.disabled, 'Another Retry was enabled during history reconciliation');
      await retrying;
      if (scenario !== 'completed') {
        check(!calls.slice(before).some(call => call.method === 'turn/start'), 'Retry sent while the previous turn was still running');
        check(otherRetry()?.disabled, 'Another Retry was enabled while a selected message was pending');
        await retryQueue(queue, first);
        handleNotification({ method: 'turn/completed', params: { threadId: threadA.id, turn: { id, status: 'completed' } } });
      }
      check(chimes === beforeChimes, 'The previous turn chimed before the selected retry ran');
      await settle();
      const sent = calls.slice(before).filter(call => call.method === 'turn/start');
      check(sent.length === 1 && sent[0].params.input[0].text === second.text, 'Retry on the second row sent a different draft');
      if (!fastRetry) handleNotification({ method: 'turn/completed', params: { threadId: threadA.id, turn: { id: state.active.get(threadA.id), status: 'completed' } } });
      await settle();
      check(calls.slice(before).filter(call => call.method === 'turn/start').length === 1 && queue.paused && queue.messages.length === 1 && savedQueues.get(queue.key)?.messages[0].draftId === first.draftId, 'Retry sent or discarded the remaining paused draft');
      check(chimes === beforeChimes + 1 && otherRetry() && !otherRetry().disabled, 'Retry completion failed to chime or re-enable the remaining Retry');
    }
    Object.assign(completionSound, savedSound); preferences.completionSound = soundEnabled; $('completion-volume').value = soundVolume;
    state.queues.clear();
    const finishingTurn = 'idle-before-send';
    state.active.set(threadA.id, finishingTurn);
    latest = { id: finishingTurn, status: 'completed' }; hold = true; fastRetry = false;
    const beforeIdleSend = calls.filter(call => call.method === 'turn/start').length;
    const idleKey = queueKey(threadA.id);
    savedQueues.delete(idleKey);
    handleNotification({ method: 'thread/status/changed', params: { threadId: threadA.id, status: { type: 'idle' } } });
    $('prompt').value = 'Send while the idle status is being confirmed';
    const idleSend = send();
    let readyForShortcuts = false;
    composerSend().ready.then(() => { readyForShortcuts = true; });
    await new Promise(resolve => setTimeout(resolve, queueRowRevealDelay + 20));
    check(composerSending() && !readyForShortcuts && !state.queues.has(idleKey) && !savedQueues.has(idleKey) && $('queued-messages').hidden, 'Send created a queue or let a shortcut go first while confirming an idle conversation');
    release(); await idleSend;
    check(calls.filter(call => call.method === 'turn/start').length === beforeIdleSend + 1 && !state.queues.has(idleKey) && !savedQueues.has(idleKey) && $('queued-messages').hidden, 'The idle send queued a message or failed to start exactly once');
    const notifiedTurn = { id: 'idle-before-completion-event', status: 'completed' };
    state.active.set(threadA.id, notifiedTurn.id); latest = notifiedTurn;
    handleNotification({ method: 'thread/status/changed', params: { threadId: threadA.id, status: { type: 'idle' } } });
    $('prompt').value = 'Send once the completion event arrives';
    const notifiedSend = send();
    handleNotification({ method: 'turn/completed', params: { threadId: threadA.id, turn: notifiedTurn } });
    await settle();
    check(!state.sending && calls.filter(call => call.method === 'turn/start').length === beforeIdleSend + 2 && !state.queues.has(idleKey), 'A confirmed completion left Send waiting for a stale history response or queued it');
    release(); await notifiedSend;
    state.active.set(threadA.id, 'idle-awaiting-unknown-turn');
    latest = { id: 'a-different-completed-turn', status: 'completed' };
    handleNotification({ method: 'thread/status/changed', params: { threadId: threadA.id, status: { type: 'idle' } } });
    $('prompt').value = 'Keep the draft after an inconclusive idle check';
    const unconfirmedIdle = send(); release(); await unconfirmedIdle;
    check($('prompt').value === 'Keep the draft after an inconclusive idle check' && !state.queues.has(idleKey) && $('error-text').textContent.includes('Could not confirm'), 'An inconclusive idle check queued or lost the draft');
    state.active.set(threadA.id, 'idle-before-new-turn');
    latest = { id: 'idle-before-new-turn', status: 'completed' };
    handleNotification({ method: 'thread/status/changed', params: { threadId: threadA.id, status: { type: 'idle' } } });
    $('prompt').value = 'Queue behind the newly started turn';
    const followUp = send();
    handleNotification({ method: 'turn/completed', params: { threadId: threadA.id, turn: notifiedTurn } });
    check(activeChecks.has(threadA.id), 'A completion for an older turn invalidated the current idle check');
    handleNotification({ method: 'turn/started', params: { threadId: threadA.id, turn: { id: 'new-turn-during-idle-check' } } });
    await settle();
    check(!state.sending && savedQueues.get(idleKey)?.messages[0].text === 'Queue behind the newly started turn', 'Send waited for stale history after a new turn started');
    release(); await followUp;
    check(state.active.get(threadA.id) === 'new-turn-during-idle-check' && calls.filter(call => call.method === 'turn/start').length === beforeIdleSend + 2, 'A stale history reply overrode the new turn or sent the queued message');

    queue = queueFor('steer-before-new-turn-id');
    latest = { id: 'steer-before-new-turn-id', status: 'completed' };
    const beforeSteer = calls.length;
    handleNotification({ method: 'thread/status/changed', params: { threadId: threadA.id, status: { type: 'idle' } } });
    const selected = queue.messages[0];
    const steering = steerQueuedMessage(queue, selected);
    $('prompt').value = 'Queue while Steer checks the turn ID';
    const sendBehindSteer = send();
    handleNotification({ method: 'thread/status/changed', params: { threadId: threadA.id, status: { type: 'active' } } });
    await settle();
    check(!state.sending && queue.messages[1]?.text === 'Queue while Steer checks the turn ID', 'A status-only update left Send waiting for a turn ID');
    check(!queue.steering?.ready && !calls.slice(beforeSteer).some(call => ['turn/steer', 'turn/start'].includes(call.method)), 'A status-only update let Steer dispatch while the turn ID was unknown');
    release(); await settle();
    check(state.active.get(threadA.id) === latest.id && calls.slice(beforeSteer).filter(call => call.method === 'thread/turns/list').length === 2 && !queue.steering?.ready, 'Steer accepted a history result from before the active update');
    handleNotification({ method: 'turn/started', params: { threadId: threadA.id, turn: { id: 'confirmed-new-turn-id' } } });
    await Promise.all([steering, sendBehindSteer]);
    release(); await settle();
    check(queue.steering?.message === selected && queue.paused && !calls.slice(beforeSteer).some(call => ['turn/steer', 'turn/start'].includes(call.method)), 'Steer sent into the wrong turn or dropped the selected draft');
    savedQueues.delete(idleKey);
    state.options = options; state.queues.clear(); state.active.clear(); state.requests.clear(); activeChecks.clear(); $('prompt').value = ''; $('error').hidden = true; api.rpc = previousRpc;
  }
  results.push('idle notifications reconcile only the latest native turn, recover Retry and normal unsent queues, preserve uncertain drafts and focus, and fence newer turns, questions and machine switches');
  results.push('a status-only active notification releases Send while Steer waits for a confirmed turn ID');
  results.push('Retry sends the selected queued message and keeps other drafts paused, blocks competing retries, and chimes once on completion');

  state.threads = [{ id: 'title-test', cwd: '/private/project', preview: 'PRIVATE PROMPT CONTENT', updatedAt: 1 }];
  state.pinnedIds.clear(); state.names.clear(); state.titling.clear(); state.titleRetries.clear();
  renderThreads();
  check($('threads').querySelector('.thread strong').textContent === 'PRIVATE PROMPT CONTENT' && !$('threads').querySelector('small,time'), 'Untitled chat did not use its prompt as a single title line');
  check(titleOf({ id: 'preview-whitespace', preview: ' \n First line\nsecond line ' }) === 'First line second line' && titleOf({ id: 'preview-length', preview: 'x'.repeat(200) }).length === 80, 'Prompt title was not normalized and bounded');
  let resolveTitle;
  let titleCalls = 0;
  api.title = async (_id, prompt) => { titleCalls++; check(prompt === 'PRIVATE PROMPT CONTENT', 'Title generator used the wrong seed'); return new Promise(resolve => { resolveTitle = resolve; }); };
  requestTitle(state.threads[0]); await settle();
  requestTitle(state.threads[0]);
  const titleThread = state.threads[0];
  let renameCall;
  api.rpc = async (method, params) => { renameCall = { method, params }; return {}; };
  $('threads').querySelector('.thread').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }));
  check(!$('thread-menu').hidden, 'Right-click menu did not open');
  $('rename-conversation').click();
  $('conversation-name').value = 'My chosen title';
  await $('rename-form').onsubmit({ preventDefault() {} });
  check(renameCall.method === 'thread/name/set' && renameCall.params.threadId === titleThread.id && renameCall.params.name === 'My chosen title', 'Rename used the wrong RPC');
  resolveTitle('Automatic title'); await state.titleTask;
  check(titleOf(titleThread) === 'My chosen title' && titleCalls === 1, 'Automatic title overwrote a rename or ran twice');
  check(!$('rename-dialog').open && $('threads').textContent.includes('My chosen title'), 'Renamed title did not update');
  delete api.title;
  results.push('sidebar uses a compact prompt preview until titled, right-click rename persists, and automatic titles cannot overwrite a manual rename');

  resetThread(); state.queues.clear(); state.active.clear();
  const longThread = { id: 'scroll-test', cwd: '/tmp', name: 'Scroll check' };
  api.rpc = async method => method === 'thread/read' ? { thread: longThread } : { data: [{ id: 'long-turn', status: 'completed', items: [{ id: 'long-reply', type: 'agentMessage', text: 'A line of history.\n\n'.repeat(150) }] }], nextCursor: null };
  await openThread(longThread);
  const timeline = $('timeline');
  check(getComputedStyle(timeline).scrollBehavior === 'auto', 'Conversation scroll still animates');
  check(Math.abs(timeline.scrollHeight - timeline.clientHeight - timeline.scrollTop) <= 1, 'Conversation did not open at the bottom immediately');
  check(!timeline.classList.contains('loading'), 'Conversation remained hidden after loading');
  results.push('long conversations open at the end with no scroll animation');
  state.active.clear(); state.queues.clear(); modes.catalog = []; modes.plan = false;
  setThread(threadA); state.active.set(threadA.id, 'edit-turn');
  $('prompt').value = 'Original queued draft $kept-skill';
  state.images = [{ name: 'kept.png', size: 100, url: png }]; await send();
  const editable = state.queues.get(queueKey(threadA.id));
  editable.messages[0].input.push({ type: 'skill', name: 'kept-skill', path: '/original/kept-skill/SKILL.md' });
  await [...$('queued-messages').querySelectorAll('button')].find(button => button.textContent === 'Edit').onclick();
  check($('edit-queue-dialog').open && $('queued-text').value === 'Original queued draft $kept-skill', 'Queued editor did not open with the draft');
  let editedInput;
  api.rpc = async (method, params) => {
    if (method === 'turn/start') { editedInput = params.input; return { turn: { id: 'edited-turn', status: 'completed' } }; }
    return { data: [], nextCursor: null };
  };
  handleNotification({ method: 'turn/completed', params: { threadId: threadA.id, turn: { id: 'edit-turn', status: 'completed' } } });
  await settle(); check(!editedInput, 'The queued message was sent while its editor was open');
  $('queued-text').value = 'Edited queued draft $kept-skill';
  const queueNewline = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }); $('queued-text').dispatchEvent(queueNewline);
  check(!queueNewline.defaultPrevented && $('edit-queue-dialog').open && !editedInput, 'Shift+Enter submitted the queue editor instead of allowing a new line');
  const queueComposition = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }); $('queued-text').dispatchEvent(queueComposition);
  check(!queueComposition.defaultPrevented && $('edit-queue-dialog').open && !editedInput, 'Input method composition submitted the queue editor');
  const queueRepeat = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true }); $('queued-text').dispatchEvent(queueRepeat);
  check(queueRepeat.defaultPrevented && $('edit-queue-dialog').open && !editedInput, 'Held Enter repeatedly submitted the queue editor');
  const queueSaveEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }); $('queued-text').dispatchEvent(queueSaveEnter);
  check(queueSaveEnter.defaultPrevented, 'Enter inserted a newline instead of saving the queue editor');
  for (let i = 0; i < 100 && !editedInput; i++) await new Promise(resolve => setTimeout(resolve, 10));
  await settle();
  check(editedInput?.[0].text === 'Edited queued draft $kept-skill' && !editable.messages.length && !$('edit-queue-dialog').open, 'Enter did not save and close the queue editor before sending');
  check(editedInput.some(part => part.type === 'image' && part.url === png) && editedInput.some(part => part.type === 'skill' && part.path === '/original/kept-skill/SKILL.md'), 'Queue editing lost image or skill attachments');
  check(!document.getElementById('steer'), 'Steer remains in the composer');
  check(!document.getElementById('stop'), 'A separate Stop button still occupies composer space');
  results.push('queued messages are editable, pause dispatch while editing, and show Steer only after queuing');

  resetThread(); state.active.clear(); state.queues.clear(); savedQueues.clear(); state.options = { mode: 'local' }; state.connected = true;
  setThread(threadA); state.owned.add(threadA.id); state.active.set(threadA.id, 'queue-sort-running');
  const queueSortCalls = []; let queueSortSequence = 0;
  api.rpc = async (method, params) => {
    queueSortCalls.push({ method, params });
    if (method === 'turn/start') return { turn: { id: 'queue-sort-sent-' + (++queueSortSequence), status: 'inProgress' } };
    return { data: [], nextCursor: null };
  };
  for (const text of ['Queue first', 'Queue second', 'Queue third']) { $('prompt').value = text; await send(); }
  let sortQueue = state.queues.get(queueKey(threadA.id));
  sortQueue.messages[2].images.push({ name: 'queue-sort.png', size: 100, url: png });
  sortQueue.messages[2].input.push({ type: 'image', url: png }, { type: 'skill', name: 'queue-sort-skill', path: '/skills/sort/SKILL.md' });
  sortQueue.paused = true; await persistQueue(sortQueue);
  const sortRows = () => [...$('queued-messages').children];
  const queueTextOrder = () => sortQueue.messages.map(message => message.text).join();
  const startQueueDrag = index => {
    const handle = sortRows()[index].querySelector('.queue-drag-handle'); const dataTransfer = new DataTransfer();
    handle.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
    check(queueDrag.source && sortQueue.dragging && handle.isConnected && $('send').disabled, 'Queue drag did not hold automatic sending or preserve its handle');
    return { handle, dataTransfer };
  };
  const dropQueueDrag = async (drag, targetIndex, after = false) => {
    const row = sortRows()[targetIndex]; const rect = row.getBoundingClientRect(); const clientY = rect.top + rect.height * (after ? 0.75 : 0.25);
    const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: drag.dataTransfer, clientY }); row.dispatchEvent(over);
    check(over.defaultPrevented && row.classList.contains(after ? 'queue-drop-after' : 'queue-drop-before'), 'Queue drop did not show an insertion line');
    await row.ondrop(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: drag.dataTransfer, clientY }));
  };
  check(sortRows().every(row => row.firstChild.classList.contains('queue-drag-handle') && !row.draggable) && sortRows()[0].querySelector('svg'), 'Queue drag grip is missing or the whole message is draggable');
  const queueEditButton = sortRows()[0].querySelector('.queued-copy');
  queueEditButton.focus();
  updateBusy(sortQueue.thread.id);
  check(sortRows()[0].querySelector('.queued-copy') === queueEditButton && document.activeElement === queueEditButton, 'A live update replaced a queued message editor button or lost its focus');
  await dropQueueDrag(startQueueDrag(2), 0);
  check(queueTextOrder() === 'Queue third,Queue first,Queue second' && sortQueue.paused && !queueSortCalls.length, 'Reordering a paused queue changed content or started sending');
  check(savedQueues.get(sortQueue.key).messages.map(message => message.text).join() === queueTextOrder(), 'Queue order was not persisted');
  state.queues.clear(); await restoreQueues(); sortQueue = state.queues.get(queueKey(threadA.id)); renderQueue();
  check(queueTextOrder() === 'Queue third,Queue first,Queue second' && sortQueue.messages[0].input.some(part => part.type === 'skill') && sortQueue.messages[0].images[0].url === png, 'Restart lost reordered message contents or attachments');
  const sortSaveQueue = api.saveQueue;
  api.saveQueue = async () => { throw new Error('Queue order save failed'); };
  await dropQueueDrag(startQueueDrag(0), 2, true);
  check(queueTextOrder() === 'Queue third,Queue first,Queue second' && sortQueue.paused && !sortQueue.reordering && !queueDrag.source && $('error-text').textContent.includes('Queue order save failed'), 'Failed reorder lost messages or left the queue locked');
  api.saveQueue = sortSaveQueue; $('error').hidden = true;
  startQueueDrag(0);
  setThread(threadB);
  check(!queueDrag.source && !sortQueue.dragging, 'Switching conversations left a queue drag active');
  setThread(threadA);
  const queueForeignDrag = new DataTransfer(); queueForeignDrag.setData('text/plain', 'Queue third');
  await sortRows()[1].ondrop(new DragEvent('drop', { dataTransfer: queueForeignDrag, bubbles: true }));
  check(queueTextOrder() === 'Queue third,Queue first,Queue second', 'Foreign drag reordered queued messages');
  sortQueue.editing = true; renderQueue(); check(sortRows()[0].querySelector('.queue-drag-handle').disabled, 'Queue could be dragged while its editor was open'); sortQueue.editing = false; renderQueue();
  const staleQueueOptions = state.options; const staleQueueDrag = startQueueDrag(0); const staleQueueTarget = sortRows()[2];
  state.options = { mode: 'ssh', host: 'other-queue-drag-machine', port: 22 };
  await staleQueueTarget.ondrop(new DragEvent('drop', { dataTransfer: staleQueueDrag.dataTransfer, bubbles: true }));
  clearQueueDrag(false); state.options = staleQueueOptions; renderQueue();
  check(queueTextOrder() === 'Queue third,Queue first,Queue second', 'Stale machine drag reordered queued messages');
  results.push('queued messages have left drag grips, reorder above/below, preserve attachments and paused status across restarts, and reject failed or stale drops');

  sortQueue.paused = false; await persistQueue(sortQueue);
  const completionDrag = startQueueDrag(2);
  handleNotification({ method: 'turn/completed', params: { threadId: threadA.id, turn: { id: 'queue-sort-running', status: 'completed' } } });
  await settle();
  check(!queueSortCalls.some(call => call.method === 'turn/start') && completionDrag.handle.isConnected && sortQueue.messages.length === 3, 'Turn completion interrupted dragging or dispatched the old queue order');
  let finishQueueOrderSave; let holdQueueOrderSave = true;
  api.saveQueue = value => {
    if (!holdQueueOrderSave) return sortSaveQueue(value);
    holdQueueOrderSave = false; const snapshot = structuredClone(value);
    return new Promise(resolve => { finishQueueOrderSave = async () => { await sortSaveQueue(snapshot); resolve(); }; });
  };
  const savingQueueDrop = dropQueueDrag(completionDrag, 0); await settle();
  check(sortQueue.reordering && sortQueue.saving && $('send').disabled && !queueSortCalls.some(call => call.method === 'turn/start'), 'Queue dispatched before its reordered messages were saved');
  $('prompt').value = 'Keep this unsent draft'; await send();
  check($('prompt').value === 'Keep this unsent draft' && sortQueue.messages.length === 3, 'Reordering consumed a new composer draft');
  await finishQueueOrderSave(); await savingQueueDrop; api.saveQueue = sortSaveQueue; $('prompt').value = '';
  check(queueSortCalls.filter(call => call.method === 'turn/start')[0]?.params.input[0].text === 'Queue second' && queueTextOrder() === 'Queue third,Queue first', 'The newly first queued message was not sent after its order was saved');
  state.active.set(threadA.id, 'queue-sort-cancel-running');
  const resumeDrag = startQueueDrag(0);
  handleNotification({ method: 'turn/completed', params: { threadId: threadA.id, turn: { id: 'queue-sort-cancel-running', status: 'completed' } } });
  await settle();
  const startsBeforeCancel = queueSortCalls.filter(call => call.method === 'turn/start').length;
  resumeDrag.handle.dispatchEvent(new DragEvent('dragend', { bubbles: true })); await settle();
  check(queueSortCalls.filter(call => call.method === 'turn/start').length === startsBeforeCancel + 1 && queueSortCalls.filter(call => call.method === 'turn/start').at(-1).params.input[0].text === 'Queue third' && queueTextOrder() === 'Queue first', 'Canceling queue drag did not resume the original sending order');
  check(!queueDrag.source && !sortQueue.dragging && !sortQueue.reordering, 'Queue drag cleanup retained a dispatch lock');
  results.push('turn completion waits during queue drag and saving, then sends the reordered first message; canceled drags resume the original queue safely');

  state.active.clear(); state.queues.clear();
  resetThread(); setThread(threadA);
  const tool = renderItem({ id: 'compact-tool', type: 'commandExecution', command: 'first command\nsecond command\nthird command', aggregatedOutput: 'Complete output', status: 'completed', exitCode: 0 });
  check(!tool.element.open && !tool.label.textContent.includes('\n') && !tool.label.textContent.includes('second command'), 'Collapsed tool row shows multiple command lines');
  check(tool.body.textContent.includes('second command') && tool.body.textContent.includes('Complete output'), 'Expanded command lost command text or output');
  tool.element.open = true;
  renderItem({ id: 'compact-tool', type: 'commandExecution', aggregatedOutput: 'Updated output' });
  check(tool.element.open && tool.body.textContent.includes('Updated output'), 'Tool updates collapsed the expanded command');
  check(getComputedStyle(tool.label).whiteSpace === 'nowrap', 'Tool summary still wraps');
  const activity = tool.group;
  check(activity && !activity.open && activity.firstElementChild.textContent === tool.label.textContent && activity.getBoundingClientRect().height <= 28, 'Activity did not collapse into one compact line');
  const thinking = renderItem({ id: 'activity-thinking', type: 'reasoning', summary: ['Checking the results'] });
  check(thinking.group === activity && activity.firstElementChild.textContent === 'Thinking' && activity.lastElementChild.children.length === 2, 'Latest activity did not replace the summary while retaining earlier entries');
  activity.firstElementChild.click();
  check(activity.open && tool.body.getBoundingClientRect().height > 0, 'Clicking activity did not reveal the preserved command output');
  const latest = renderItem({ id: 'activity-latest', type: 'commandExecution', command: 'npm test', status: 'inProgress' });
  renderItem({ id: 'compact-tool', type: 'commandExecution', aggregatedOutput: 'Late output' });
  check(activity.open && activity.firstElementChild.textContent === '◌ npm test' && tool.body.textContent.includes('Late output'), 'An older command update replaced the latest activity or collapsed its log');
  activity.firstElementChild.click();
  renderItem({ id: latest.item.id, type: 'commandExecution', status: 'completed', exitCode: 0, aggregatedOutput: 'All passed' });
  check(!activity.open && activity.firstElementChild.textContent === '✓ npm test', 'Activity updates reopened the log or failed to update the latest status');
  renderItem({ id: 'activity-reply', type: 'agentMessage', text: 'Tests passed.' });
  const afterReply = renderItem({ id: 'activity-after-reply', type: 'reasoning', summary: [] });
  const otherTurn = renderItem({ id: 'activity-other-turn', type: 'reasoning', summary: [] }, false, 'another-turn');
  check(afterReply.group !== activity && otherTurn.group !== afterReply.group && activity.nextElementSibling.classList.contains('agentMessage'), 'Activity grouping hid replies or merged separate turns');
  resetThread(); setThread(threadA);
  const historyLatest = renderItem({ id: 'activity-history-latest', type: 'commandExecution', command: 'last command', status: 'completed' }, true, 'history-turn');
  const historyFirst = renderItem({ id: 'activity-history-first', type: 'reasoning', summary: ['Earlier thought'] }, true, 'history-turn');
  const historyOlder = renderItem({ id: 'activity-history-older', type: 'reasoning', summary: [] }, true, 'older-turn');
  check(historyLatest.group === historyFirst.group && historyFirst.element.nextElementSibling === historyLatest.element && historyLatest.group.firstElementChild.textContent === '✓ last command' && historyOlder.group !== historyLatest.group, 'Prepending history reversed the activity log, changed its latest label, or merged turns');
  handleNotification({ method: 'item/reasoning/summaryTextDelta', params: { threadId: threadA.id, turnId: 'live-turn', itemId: 'activity-delta', delta: 'Live reasoning' } });
  handleNotification({ method: 'item/started', params: { threadId: threadA.id, turnId: 'live-turn', item: { id: 'activity-live-command', type: 'commandExecution', command: 'pwd', status: 'inProgress' } } });
  check(state.items.get('activity-delta').group === state.items.get('activity-live-command').group, 'A streamed item without a start notification split the live activity group');
  results.push('activity logs use one live line, retain full output, toggle without resetting during updates, keep replies and turns separate, and preserve prepended history order');
  {
    const previous = { rpc: api.rpc, options: state.options, thread: state.thread, threads: state.threads, active: state.active, owned: state.owned, audio: completionSound.audio, connected: state.connected };
    const a = { id: 'compaction-a', cwd: '/tmp', name: 'Compaction A' }, b = { id: 'compaction-b', cwd: '/tmp', name: 'Compaction B' };
    state.options = { mode: 'local' }; state.connected = true; state.active = new Map(); state.owned = new Set(); state.threads = [a, b];
    resetThread(); setThread(a); renderThreads();
    let chimes = 0; completionSound.audio = { pause() {}, currentTime: 0, play: async () => { chimes++; } };
    const calls = []; api.rpc = async method => { calls.push(method); return { data: [a, b], nextCursor: null }; };
    const event = (method, threadId, turnId, itemId) => handleNotification({ method, params: { threadId, turnId, item: { id: itemId, type: 'contextCompaction' } } });
    handleNotification({ method: 'turn/started', params: { threadId: a.id, turn: { id: 'compact-turn-a' } } });
    handleNotification({ method: 'turn/started', params: { threadId: b.id, turn: { id: 'compact-turn-b' } } });
    event('item/started', a.id, 'compact-turn-a', 'compact-item-a');
    check($('activity').textContent === 'Compacting context…' && $('activity').classList.contains('busy') && $('threads').querySelector(`[data-thread-id="${a.id}"] .thread-state`).title === 'Compacting context…', 'Compaction did not replace the working status and sidebar description');
    check(state.items.get('compact-item-a').label.textContent === 'Context compaction', 'Compaction was missing from the expandable activity log');
    event('item/started', b.id, 'compact-turn-b', 'compact-item-b');
    check(!state.items.has('compact-item-b') && $('activity').textContent === 'Compacting context…', 'A background compaction appeared in another conversation’s activity log');
    setThread(b); check($('activity').textContent === 'Compacting context…', 'Switching to a compacting conversation lost its status');
    setThread(a); event('item/completed', a.id, 'compact-turn-a', 'older-item');
    check(compacting.has(a.id), 'A completion for another compaction item cleared the running one');
    event('item/completed', a.id, 'compact-turn-a', 'compact-item-a');
    check($('activity').textContent.includes('is working') && state.active.get(a.id) === 'compact-turn-a' && !chimes && !calls.includes('turn/start'), 'Finishing compaction ended the turn, played a completion sound, or dispatched queued work');
    setThread(b); handleNotification({ method: 'thread/compacted', params: { threadId: b.id, turnId: 'compact-turn-b' } });
    check(!compacting.has(b.id) && $('activity').textContent.includes('is working'), 'The legacy compaction-completed event left the status stuck');
    setThread(a); event('item/started', a.id, 'compact-turn-a', 'compact-retry');
    handleNotification({ method: 'error', params: { threadId: a.id, turnId: 'compact-turn-a', willRetry: true, message: 'Retrying compaction' } });
    check(compacting.has(a.id), 'A retryable error cleared ongoing compaction');
    handleNotification({ method: 'error', params: { threadId: a.id, turnId: 'compact-turn-a', willRetry: false, message: 'Compaction failed' } });
    check(!compacting.has(a.id), 'A terminal compaction error left the status stuck');
    event('item/started', a.id, 'compact-turn-a', 'compact-interrupted');
    handleNotification({ method: 'turn/completed', params: { threadId: a.id, turn: { id: 'compact-turn-a', status: 'interrupted' } } });
    event('item/started', a.id, 'compact-turn-a', 'late-compact-item');
    check(!compacting.has(a.id), 'Interrupted turns or late start events resurrected compaction');
    handleNotification({ method: 'turn/started', params: { threadId: a.id, turn: { id: 'compact-new-turn' } } });
    event('item/started', a.id, 'compact-new-turn', 'compact-new-item');
    event('item/started', 'agent:sample:thread:compaction', 'agent:sample:turn:compact', 'agent:sample:item:compact');
    handleNotification({ provider: 'sample', method: 'provider/closed', params: { message: 'Sample closed' } });
    check(compacting.has(a.id) && !compacting.has('agent:sample:thread:compaction'), 'One provider’s disconnect cleared another provider’s compaction');
    handleNotification({ method: 'connection/closed', params: { message: 'Disconnected' } });
    check(!compacting.size && !$('activity').textContent.includes('Compacting'), 'Disconnect left compaction visible');
    state.connected = true; state.owned.add(a.id);
    let completed = false;
    api.rpc = async method => method === 'thread/read' ? { thread: a } : { data: [{ id: 'history-compact-turn', status: 'inProgress', items: [{ id: 'history-compact', type: 'contextCompaction', startedAtMs: 100, completedAtMs: completed ? 200 : null }] }], nextCursor: null, receivedSequence: 10 };
    await openThread(a);
    check($('activity').textContent === 'Compacting context…' && state.items.has('history-compact'), 'Opening an already-compacting chat did not restore its status from recorded lifecycle times');
    completed = true; await openThread(a);
    check(!compacting.has(a.id) && !$('activity').textContent.includes('Compacting'), 'A completed history item was mistaken for ongoing compaction');
    compacting.clear(); state.active = previous.active; state.owned = previous.owned; state.threads = previous.threads; state.options = previous.options; state.connected = previous.connected; api.rpc = previous.rpc; completionSound.audio = previous.audio;
    resetThread(); if (previous.thread) setThread(previous.thread); $('error').hidden = true;
  }
  results.push('context compaction shows a live status and sidebar description, remains in the activity log, survives chat switching/history loading, and clears on completion, terminal errors, interruption and provider disconnect without finishing the turn');
  check(!document.querySelector('.brand,.welcome-mark') && !document.getElementById('brand-caption'), 'Removed branding still takes space');
  state.threads = Array.from({ length: 65 }, (_, index) => ({ id: 'pagination-' + index, name: 'Conversation ' + index }));
  state.threadCursor = 'more'; state.pinnedIds.clear(); renderThreads();
  check($('threads').querySelector('.thread').getBoundingClientRect().height < 34, 'Conversation rows still have excessive vertical padding');
  const list = $('conversation-list');
  check(list.contains($('more-threads')) && list.scrollHeight > list.clientHeight, 'Pagination is outside the scrollable list');
  list.scrollTop = 0;
  check($('more-threads').getBoundingClientRect().top >= list.getBoundingClientRect().bottom, 'Pagination stays visible above the end of the list');
  list.scrollTop = list.scrollHeight;
  check($('more-threads').getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom + 1, 'Pagination cannot be reached at the bottom');
  results.push('tool rows stay compact and expandable; pagination lives at the bottom of the scrolling list');

  resetThread(); state.connected = true; setThread(threadA);
  state.models = [{ model: 'test-model', isDefault: true }];
  $('model').replaceChildren(new Option('Test model', 'test-model')); $('model').value = 'test-model';
  const commandCalls = [];
  api.rpc = async (method, params) => {
    commandCalls.push({ method, params });
    if (method === 'skills/list') return { data: [{ skills: [{ name: 'test-skill', description: 'Test skill description', path: '/tmp/test-skill/SKILL.md', enabled: true }] }] };
    if (method === 'collaborationMode/list') return { data: [{ mode: 'plan', reasoning_effort: 'medium' }, { mode: 'default', reasoning_effort: null }] };
    if (method === 'review/start' || method === 'turn/start') return { turn: { id: 'slash-turn', status: 'completed' } };
    return { data: [], nextCursor: null };
  };
  slash.cwd = null; slash.skills = []; slash.skillOnly = false;
  $('prompt').value = '/'; $('prompt').oninput(); await settle();
  check(!$('slash-menu').hidden && $('slash-menu').textContent.includes('/compact') && $('slash-menu').textContent.includes('$test-skill'), 'Slash menu is missing commands or connected-machine skills');
  await executeSlash('/skills');
  $('prompt').value = '/stat'; $('prompt').oninput();
  check(slash.matches.length === 1 && slash.matches[0].name === 'status', 'Slash filtering is wrong');
  $('prompt').onkeydown({ key: 'Enter', shiftKey: false, preventDefault() {} }); await settle();
  check($('command-dialog').open && $('command-info').textContent.includes('Conversation: queue-a'), 'Slash Enter did not open status');
  $('command-dialog').close();
  $('prompt').value = '/'; $('prompt').oninput();
  $('prompt').onkeydown({ key: 'ArrowDown', preventDefault() {} });
  check(slash.index === 1, 'Slash keyboard navigation did not move selection');
  $('prompt').onkeydown({ key: 'Escape', preventDefault() {} });
  check($('slash-menu').hidden, 'Escape did not dismiss slash completion');
  $('prompt').value = '/test-skill'; $('prompt').oninput(); await settle();
  await chooseSlash(slash.matches[0]);
  check($('prompt').value === '$test-skill ', 'Skill selection did not insert the skill');
  $('prompt').value += 'Check this project'; await send();
  const skillCall = commandCalls.find(call => call.method === 'turn/start');
  check(skillCall.params.input.some(part => part.type === 'skill' && part.path === '/tmp/test-skill/SKILL.md'), 'Selected skill was not passed to Codex');
  await executeSlash('/plan');
  check(modes.plan && !$('plan-mode').hidden, 'Plan command did not enable Plan mode');
  $('prompt').value = 'Make a plan'; await send();
  const planned = commandCalls.filter(call => call.method === 'turn/start').at(-1);
  check(planned.params.collaborationMode.mode === 'plan' && planned.params.collaborationMode.settings.model === 'test-model', 'Plan mode was not passed using the Codex protocol');
  await executeSlash('/plan off');
  check(!modes.plan, 'Plan mode did not turn off');
  await executeSlash('/compact');
  check(commandCalls.some(call => call.method === 'thread/compact/start' && call.params.threadId === threadA.id), 'Compact sent text instead of invoking compaction');
  await executeSlash('/review');
  check(commandCalls.some(call => call.method === 'review/start' && call.params.target.type === 'uncommittedChanges'), 'Review sent text instead of invoking review');
  $('prompt').value = '/unknown'; const countBeforeUnknown = commandCalls.length; await send();
  check(commandCalls.length === countBeforeUnknown && $('prompt').value === '/unknown', 'Unknown slash command was sent as a prompt');
  $('error').hidden = true;
  results.push('slash completion filters, supports keyboard selection and real skills, and calls Plan, compact, and review APIs');
  resetThread(); state.active.clear(); state.finished.clear(); state.completions.clear(); state.queues.clear();
  state.options = { mode: 'ssh', host: 'status-test', port: 22 }; state.connected = true;
  const statusA = { id: 'status-a', name: 'Pinned task', cwd: '/tmp', status: { type: 'idle' } };
  const statusB = { id: 'status-b', name: 'Recent task', cwd: '/tmp', status: { type: 'idle' } };
  state.threads = [statusA, statusB]; state.pinnedIds = new Set([statusA.id]); state.pinnedThreads = new Map([[statusA.id, statusA]]);
  api.rpc = async (method, params) => {
    if (method === 'thread/read') return { thread: params.threadId === statusA.id ? statusA : statusB };
    if (method === 'thread/turns/list') return { data: [{ id: 'status-turn', status: 'completed', items: [{ id: 'status-reply', type: 'agentMessage', text: 'Finished reply' }] }], nextCursor: null };
    return { data: [statusA, statusB], nextCursor: null };
  };
  renderThreads();
  const indicator = id => $('threads').querySelector(`[data-thread-id="${id}"] .thread-state`);
  const titleLeft = () => $('threads').querySelector(`[data-thread-id="${statusA.id}"] strong`).getBoundingClientRect().left;
  const idleTitleLeft = titleLeft();
  handleNotification({ method: 'turn/started', params: { threadId: statusA.id, turn: { id: 'status-run' } } });
  check(indicator(statusA.id)?.classList.contains('working') && indicator(statusA.id).getAttribute('aria-label') === 'Working…', 'Pinned conversation did not show a working indicator');
  check(titleLeft() === idleTitleLeft, 'Working spinner shifted the conversation title');
  setThread(statusA);
  const workingRow = indicator(statusA.id).parentElement;
  check(workingRow.classList.contains('selected') && indicator(statusA.id).getBoundingClientRect().left >= workingRow.getBoundingClientRect().left + 4, 'Selected background does not contain the working icon');
  check(workingRow.querySelector('strong').getBoundingClientRect().left - indicator(statusA.id).getBoundingClientRect().right >= 8, 'Working spinner needs at least 8px of space before the title');
  setThread(statusB);
  check(indicator(statusA.id)?.classList.contains('working') && !indicator(statusB.id), 'Switching chats moved or lost the working indicator');
  handleNotification({ method: 'turn/completed', params: { threadId: statusA.id, turn: { id: 'status-run', status: 'completed' } } });
  await settle();
  check(indicator(statusA.id)?.classList.contains('completed') && !indicator(statusA.id).classList.contains('working'), 'Finished conversation did not replace its spinner with a dot');
  check(indicator(statusA.id).parentElement.querySelector('strong').getBoundingClientRect().left - indicator(statusA.id).getBoundingClientRect().right >= 8, 'Completion dot needs at least 8px of space before the title');
  check(indicator(statusA.id).getBoundingClientRect().left >= $('conversation-list').getBoundingClientRect().left, 'Status icon is clipped by the conversation list');
  setThread(statusA);
  check(indicator(statusA.id).getBoundingClientRect().left >= indicator(statusA.id).parentElement.getBoundingClientRect().left + 4, 'Selected background does not contain the completion dot');
  check(titleLeft() === idleTitleLeft, 'Completion dot shifted the conversation title');
  renderThreads(); check(indicator(statusA.id)?.classList.contains('completed'), 'Refreshing rows erased the completion dot');
  await openThread(statusA);
  check(!indicator(statusA.id), 'Opening a finished conversation did not clear its dot');
  check(titleLeft() === idleTitleLeft, 'Clearing the completion dot shifted the conversation title');
  handleNotification({ method: 'turn/completed', params: { threadId: statusA.id, turn: { id: 'status-run', status: 'completed' } } });
  handleNotification({ method: 'turn/started', params: { threadId: statusA.id, turn: { id: 'status-run' } } });
  await settle();
  check(!indicator(statusA.id), 'Duplicate events restored an acknowledged completion or stale spinner');
  handleNotification({ method: 'turn/started', params: { threadId: statusB.id, turn: { id: 'status-fail' } } });
  handleNotification({ method: 'turn/completed', params: { threadId: statusB.id, turn: { id: 'status-fail', status: 'failed' } } });
  await settle();
  check(indicator(statusB.id)?.classList.contains('failed') && !indicator(statusB.id).classList.contains('completed'), 'Failure was shown as a successful completion');
  handleNotification({ method: 'turn/started', params: { threadId: statusB.id, turn: { id: 'status-stop' } } });
  handleNotification({ method: 'turn/completed', params: { threadId: statusB.id, turn: { id: 'status-stop', status: 'interrupted' } } });
  await settle();
  check(indicator(statusB.id)?.classList.contains('failed') && indicator(statusB.id).title === 'Interrupted', 'Unseen interrupted conversation did not show a red Interrupted marker');
  state.dispatching.add(queueKey(statusA.id)); updateBusy();
  check(indicator(statusA.id)?.classList.contains('working'), 'Sending a message did not immediately show activity');
  state.dispatching.delete(queueKey(statusA.id)); updateBusy();
  handleNotification({ method: 'thread/status/changed', params: { threadId: statusB.id, status: { type: 'active', activeFlags: [] } } });
  check(indicator(statusB.id)?.classList.contains('working'), 'Runtime status notification did not show activity');
  state.connected = false; updateBusy();
  check(!indicator(statusB.id)?.classList.contains('working'), 'Disconnected conversation still appeared to be working');
  state.connected = true;
  handleNotification({ method: 'thread/status/changed', params: { threadId: statusB.id, status: { type: 'idle' } } });
  handleNotification({ method: 'turn/started', params: { threadId: statusB.id, turn: { id: 'status-final' } } });
  handleNotification({ method: 'turn/completed', params: { threadId: statusB.id, turn: { id: 'status-final', status: 'completed' } } });
  await settle();
  state.options = { mode: 'ssh', host: 'other-status-host', port: 22 }; renderThreads();
  check(!indicator(statusB.id), 'Completion dot crossed machines');
  state.options = { mode: 'ssh', host: 'status-test', port: 22 }; renderThreads();
  check(indicator(statusB.id)?.classList.contains('completed'), 'Switching back lost the original machine’s completion dot');
  results.push('pinned/recent conversation status tracks sending, working, completion, failure, acknowledgement, duplicate events, and machine switches');
  const savedHasFocus = Object.getOwnPropertyDescriptor(document, 'hasFocus');
  const savedHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
  let readingFocused = true; let readingHidden = false;
  Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => readingFocused });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => readingHidden });
  try {
    state.options = { mode: 'ssh', host: 'status-test', port: 22 };
    setThread(statusA); state.loading = false; scrollToBottom(true);
    setCompletion(statusA.id, 'interrupted'); setUnread(statusA.id, true);
    drafts.pending.set(queueKey(statusA.id), true); renderThreadIndicators(statusA.id);
    check(indicator(statusA.id)?.classList.contains('failed') && indicator(statusA.id).title === 'Interrupted' && indicator(statusA.id).getAttribute('aria-label') === 'Interrupted', 'Recovered interrupted chat did not show a red Interrupted marker above unread/draft state');
    state.completions.clear(); restoreUnread(); renderThreadIndicators(statusA.id);
    check(indicator(statusA.id)?.classList.contains('failed'), 'Restarting marker state lost the interrupted status');
    drafts.pending.set(queueKey(statusA.id), false); acknowledgeVisibleThread();
    check(!state.completions.has(queueKey(statusA.id)) && !savedPreferences.conversationStates[accessKey()].completions[statusA.id], 'Reading a recovered interrupted chat did not clear its saved marker');
    const completeReadingTurn = (threadId, id) => {
      handleNotification({ method: 'turn/started', params: { threadId, turn: { id } } });
      handleNotification({ method: 'turn/completed', params: { threadId, turn: { id, status: 'completed' } } });
    };
    setUnread(statusA.id, true);
    completeReadingTurn(statusA.id, 'reading-visible'); await settle();
    check(!indicator(statusA.id) && !state.unread.has(queueKey(statusA.id)) && !state.completions.has(queueKey(statusA.id)), 'Visible reply was marked unread or finished while being read');
    completeReadingTurn(statusB.id, 'reading-background'); await settle();
    check(indicator(statusB.id)?.classList.contains('completed'), 'Reading the open conversation cleared another conversation’s completion');
    readingFocused = false;
    completeReadingTurn(statusA.id, 'reading-unfocused'); await settle();
    check(indicator(statusA.id)?.classList.contains('completed'), 'Reply received while the app was unfocused lost its marker');
    readingFocused = true; globalThis.dispatchEvent(new Event('focus'));
    check(!indicator(statusA.id) && indicator(statusB.id)?.classList.contains('completed'), 'Refocusing did not acknowledge only the visible conversation');
    readingHidden = true;
    completeReadingTurn(statusA.id, 'reading-hidden'); await settle();
    check(indicator(statusA.id)?.classList.contains('completed'), 'Hidden app acknowledged an unseen reply');
    readingHidden = false; document.dispatchEvent(new Event('visibilitychange'));
    check(!indicator(statusA.id), 'Showing the conversation did not acknowledge its reply');
    const spacer = document.createElement('div'); spacer.style.height = '4000px'; $('messages').append(spacer);
    $('timeline').scrollTop = 0;
    completeReadingTurn(statusA.id, 'reading-scrolled-up'); await settle();
    check(indicator(statusA.id)?.classList.contains('completed'), 'Scrolling through older messages acknowledged an unseen reply');
    scrollToBottom(true); $('timeline').dispatchEvent(new Event('scroll'));
    check(!indicator(statusA.id), 'Reaching the latest reply did not clear its marker');
    spacer.remove();
    setUnread(statusA.id, true); setUnread(statusB.id, true);
    $('timeline').dispatchEvent(new Event('pointerdown'));
    check(!state.unread.has(queueKey(statusA.id)) && state.unread.has(queueKey(statusB.id)), 'Reading the conversation did not clear only its saved unread status');
    check(!savedPreferences.conversationStates[accessKey()].unread.includes(statusA.id), 'Acknowledged unread status returned after restart');
    setUnread(statusB.id, false);
    $('rename-dialog').showModal();
    completeReadingTurn(statusA.id, 'reading-covered-by-dialog'); await settle();
    check(indicator(statusA.id)?.classList.contains('completed'), 'A modal covering the reply acknowledged it');
    const readingDialogClosed = new Promise(resolve => $('rename-dialog').addEventListener('close', resolve, { once: true }));
    $('rename-dialog').close(); await readingDialogClosed;
    check(!indicator(statusA.id), 'Closing the modal did not acknowledge the visible reply');
  } finally {
    if (savedHasFocus) Object.defineProperty(document, 'hasFocus', savedHasFocus); else delete document.hasFocus;
    if (savedHidden) Object.defineProperty(document, 'hidden', savedHidden); else delete document.hidden;
  }
  results.push('visible replies stay read; background, unfocused, hidden, and scrolled-up replies keep markers until viewed, with saved unread status cleared only for the current chat');
  resetThread(); state.active.clear(); state.owned.clear(); state.resuming.clear(); state.writerConflicts.clear(); state.queues.clear(); modes.catalog = [];
  state.options = { mode: 'local' }; state.connected = true;
  const lockedThread = { id: 'writer-locked', name: 'Locked conversation', cwd: '/tmp', status: { type: 'notLoaded' } };
  const writerCalls = [];
  let writerReleased = false;
  api.rpc = async (method, params) => {
    writerCalls.push({ method, params });
    if (method === 'thread/read') return { thread: lockedThread };
    if (method === 'thread/turns/list') return { data: [{ id: 'external-turn', status: 'inProgress', items: [{ id: 'external-reply', type: 'agentMessage', text: 'History remains readable' }] }], nextCursor: null };
    if (method === 'thread/resume') {
      if (!writerReleased) throw new Error("Error invoking remote method 'rpc': Error: thread writer-locked already has an active writer");
      return { thread: { ...lockedThread, status: { type: 'idle' } } };
    }
    if (method === 'turn/start') return { turn: { id: 'writer-follow-up', status: 'completed' } };
    return { data: [], nextCursor: null };
  };
  await openThread(lockedThread);
  check(writerCalls.map(call => call.method).join(',') === 'thread/read,thread/turns/list', 'Browsing history attempted to claim a writer');
  check($('messages').textContent.includes('History remains readable') && $('error').hidden && !state.owned.has(lockedThread.id), 'Locked history was blocked by a writer error');
  check($('send').type === 'submit' && $('send').textContent === '↑', 'Read-only external history exposed Stop or Queue for another writer');
  $('prompt').value = 'Keep my draft'; state.images = [{ name: 'draft.png', url: png, size: 100 }]; renderImages();
  await send();
  check($('prompt').value === 'Keep my draft' && state.images[0]?.url === png, 'Writer conflict discarded the message draft');
  check(!writerCalls.some(call => call.method === 'turn/start') && !state.queues.get(queueKey(lockedThread.id)), 'Conflicting writer sent or queued a message');
  check(!$('writer-notice').hidden && $('error').hidden && !$('writer-notice').textContent.includes('writer-locked') && $('writer-notice').getBoundingClientRect().height <= 32, 'Writer conflict did not use the compact notice');
  writerReleased = true;
  await $('retry-writer').onclick();
  check(state.owned.has(lockedThread.id) && $('writer-notice').hidden && $('prompt').value === 'Keep my draft', 'Retry did not acquire the released writer while keeping the draft');
  const resume = writerCalls.find(call => call.method === 'thread/resume');
  check(!('sandbox' in resume.params) && !('approvalPolicy' in resume.params), 'Acquiring a writer overwrote thread permissions');
  await send();
  check(writerCalls.filter(call => call.method === 'turn/start').length === 1 && !state.images.length, 'Recovered writer sent the draft more than once or lost its images');
  let resolveResume; let resumeCount = 0;
  api.rpc = (method, params) => {
    check(method === 'thread/resume', 'Concurrent writer acquisition used the wrong RPC'); resumeCount++;
    return new Promise(resolve => { resolveResume = () => resolve({ thread: { id: params.threadId, status: { type: 'idle' } } }); });
  };
  const firstResume = ensureWritable('coalesced-writer'); const secondResume = ensureWritable('coalesced-writer');
  check(resumeCount === 1, 'Concurrent sends attempted two writer acquisitions');
  resolveResume(); await Promise.all([firstResume, secondResume]);
  check(!state.resuming.size && state.owned.has('coalesced-writer'), 'Writer acquisition did not clear its pending request');
  showError(new Error("Error invoking remote method 'rpc': Error: Short diagnostic"));
  check($('error-text').textContent === 'Short diagnostic' && $('error').getBoundingClientRect().height <= 32, 'Short RPC error retained its wrapper or oversized layout');
  const diagnosticMessage = 'Request failed. ' + 'Long diagnostic '.repeat(160) + '\nLast diagnostic line <img src=x onerror=alert(1)>';
  const diagnosticRaw = "Error invoking remote method 'rpc': Error: " + JSON.stringify({ message: JSON.stringify({ error: { message: diagnosticMessage, code: 'context_length_exceeded' } }) });
  showError(new Error(diagnosticRaw));
  const errorText = $('error-text'), dismiss = $('dismiss-error');
  check(errorText.textContent === diagnosticMessage + ' (context_length_exceeded)' && errorText.title === diagnosticRaw && !errorText.querySelector('img'), 'Structured error lost its readable message, code, raw diagnostics, or HTML safety');
  check(errorText.scrollHeight > errorText.clientHeight && errorText.clientHeight <= 240 && $('error').getBoundingClientRect().height > 32, 'Long error was clipped without a bounded scroll area');
  const dismissTop = dismiss.getBoundingClientRect().top;
  errorText.scrollTop = errorText.scrollHeight;
  check(errorText.scrollTop > 0 && dismiss.getBoundingClientRect().top === dismissTop, 'Error cannot scroll or its dismiss button moves with the text');
  const previousErrorWidth = $('error').style.width;
  $('error').style.width = '180px';
  showError('x'.repeat(300) + '\nLast line');
  check(errorText.scrollWidth <= errorText.clientWidth + 1 && errorText.textContent.endsWith('\nLast line') && dismiss.getBoundingClientRect().right <= $('error').getBoundingClientRect().right, 'Narrow errors overflowed, lost newlines, or hid the dismiss button');
  check(errorText.scrollTop === 0, 'New error inherited the previous error scroll position');
  $('error').style.width = previousErrorWidth;
  showError('{malformed JSON');
  check(errorText.textContent === '{malformed JSON', 'Malformed structured error lost its diagnostics');
  dismiss.click(); check($('error').hidden, 'Error could not be dismissed');
  results.push('errors unwrap nested JSON into safe message/code text, preserve raw diagnostics and newlines, wrap at narrow widths, scroll within a bounded height, reset scroll and keep dismiss visible');
  results.push('history browsing never claims writers; conflicts stay compact, preserve drafts, retry safely, and coalesce resume calls');

  resetThread(); state.active.clear(); state.owned.clear(); state.queues.clear(); modes.catalog = [];
  const draftThread = { id: 'draft-protection', name: 'Draft protection', cwd: '/tmp', status: { type: 'idle' } };
  state.threads = [draftThread]; setThread(draftThread);
  let releaseWriter;
  const draftCalls = [];
  api.rpc = (method, params) => {
    draftCalls.push({ method, params });
    if (method === 'thread/resume') return new Promise(resolve => { releaseWriter = () => resolve({ thread: draftThread }); });
    return Promise.resolve({ turn: { id: 'draft-turn', status: 'completed' } });
  };
  $('prompt').value = 'Original message'; $('prompt').focus();
  const protectedSend = send();
  check($('prompt').readOnly && !$('prompt').disabled, 'Writer acquisition did not protect typing while retaining focus');
  document.execCommand('insertText', false, 'Unsent extra text');
  check($('prompt').value === 'Original message', 'Typing changed the draft during writer acquisition');
  releaseWriter(); await protectedSend;
  check(draftCalls.find(call => call.method === 'turn/start').params.input[0].text === 'Original message', 'Protected send changed the captured message');
  check(!$('prompt').readOnly && document.activeElement === $('prompt'), 'Sending did not restore typing with focus intact');
  document.execCommand('insertText', false, 'Next message');
  check($('prompt').value === 'Next message', 'Typing remained blocked after sending');
  state.owned.clear();
  api.rpc = async () => { throw new Error('Writer acquisition failed'); };
  state.images = [{ name: 'protected.png', size: 100, url: png }]; renderImages();
  await send();
  check(!$('prompt').readOnly && $('prompt').value === 'Next message' && state.images[0]?.url === png, 'Failed acquisition left typing blocked or lost the draft');
  $('error').hidden = true;
  results.push('writer acquisition protects draft typing without losing focus and restores editing after success or failure');

  const imageDraft = state.images[0];
  api.rpc = async method => method === 'thread/read' ? { thread: draftThread } : { data: [], nextCursor: null };
  await openThread(draftThread);
  check(state.images[0] === imageDraft && $('attachments').querySelector('img')?.src === png && $('prompt').value === 'Next message', 'Reopening the selected chat discarded its image draft');
  api.rpc = async method => method === 'thread/read' ? { thread: { ...draftThread, id: 'other-draft-thread' } } : { data: [], nextCursor: null };
  await openThread({ ...draftThread, id: 'other-draft-thread' });
  check(!state.images.length && $('attachments').hidden, 'An image draft leaked into a different conversation');
  results.push('reopening the selected conversation keeps attached images without carrying them to another chat');

  resetThread(); state.active.clear(); state.owned.clear(); state.queues.clear(); modes.catalog = [];
  state.threads = [draftThread]; setThread(draftThread);
  const reviewCalls = [];
  api.rpc = async (method, params) => {
    reviewCalls.push({ method, params });
    if (method === 'thread/resume') return { thread: draftThread };
    return { turn: { id: 'policy-review', status: 'completed' } };
  };
  for (const sandbox of ['read-only', 'workspace-write', 'danger-full-access']) {
    $('permissions').value = sandbox; reviewCalls.length = 0;
    await executeSlash('/review');
    const settings = reviewCalls.find(call => call.method === 'thread/settings/update');
    const review = reviewCalls.find(call => call.method === 'review/start');
    const expected = sandbox === 'read-only' ? 'readOnly' : sandbox === 'workspace-write' ? 'workspaceWrite' : 'dangerFullAccess';
    check(settings?.params.sandboxPolicy.type === expected && settings.params.approvalPolicy === (sandbox === 'danger-full-access' ? 'never' : 'on-request'), 'Review did not apply the selected access and approval policy');
    check(settings.params.threadId === draftThread.id && !('input' in settings.params) && reviewCalls.indexOf(settings) < reviewCalls.indexOf(review), 'Review started before applying the selected thread settings');
  }
  reviewCalls.length = 0;
  api.rpc = async (method, params) => {
    reviewCalls.push({ method, params });
    if (method === 'thread/settings/update') throw new Error('Policy update rejected');
    return { turn: { id: 'unsafe-review', status: 'completed' } };
  };
  await executeSlash('/review');
  check(!reviewCalls.some(call => call.method === 'review/start') && $('prompt').value === 'Review uncommitted changes' && !$('prompt').readOnly, 'A failed policy update started a review or lost the draft');
  $('error').hidden = true;
  results.push('reviews apply selected access before starting on resumed and owned chats and stop safely if policy updates fail');

  resetThread(); state.active.clear(); state.queues.clear(); state.owned.clear();
  const rapidProject = { id: 'project-rapidcode', name: 'Rapidcode', roots: [{ path: '/projects/rapidcode' }] };
  const memeProject = { id: 'project-memelaser', name: 'Memelaser', roots: [{ path: '/projects/memelaser' }] };
  const rapidChat = { id: 'rapid-chat', name: 'Rapid task', cwd: '/projects/rapidcode', projectId: rapidProject.id };
  const memeChat = { id: 'meme-chat', name: 'Meme task', cwd: '/projects/memelaser', projectId: memeProject.id };
  const looseChat = { id: 'loose-chat', name: 'Other task', cwd: '/tmp', projectId: null };
  const projectCalls = [];
  let failProjectPage = true;
  api.rpc = async (method, params) => {
    projectCalls.push({ method, params });
    if (method === 'project/list') return { data: [rapidProject, memeProject], nextCursor: null };
    if (method === 'thread/list' && params.projectId === rapidProject.id && params.cursor && failProjectPage) {
      failProjectPage = false;
      return { data: [], nextCursor: null, failed: true, errors: [{ provider: 'codex', message: 'Project page unavailable' }] };
    }
    if (method === 'thread/list') return { data: params.projectId === rapidProject.id ? [{ ...rapidChat, id: params.cursor ? 'older-rapid-chat' : rapidChat.id }] : params.projectId === memeProject.id ? [memeChat] : [looseChat], nextCursor: params.projectId === rapidProject.id && !params.cursor ? 'rapid-page-2' : null };
    return { data: [], nextCursor: null };
  };
  state.pinnedIds = new Set([rapidChat.id]); state.pinnedThreads = new Map([[rapidChat.id, rapidChat]]);
  await refreshProjects();
  check($('threads').querySelectorAll('.project-group').length === 2, 'Saved projects did not render as conversation folders');
  const projectGroup = id => $('threads').querySelector(`[data-project-id="${id}"]`);
  check(projectGroup(rapidProject.id).querySelector('[data-thread-id="rapid-chat"]') && projectGroup(memeProject.id).querySelector('[data-thread-id="meme-chat"]'), 'Conversations appeared under the wrong project');
  check($('threads').querySelectorAll('[data-thread-id="rapid-chat"]').length === 1, 'Pinned project conversation appeared twice');
  check(projectGroup(rapidProject.id).querySelector('.project-toggle').title === '/projects/rapidcode', 'Project folder is not available in its tooltip');
  await projectGroup(rapidProject.id).querySelector('.project-more').onclick();
  check(projects.cursors.get(rapidProject.id) === 'rapid-page-2' && !projectGroup(rapidProject.id).querySelector('.project-more').disabled, 'A failed project page removed its retry');
  await projectGroup(rapidProject.id).querySelector('.project-more').onclick();
  check(projectGroup(rapidProject.id).querySelector('[data-thread-id="older-rapid-chat"]') && projectGroup(memeProject.id).querySelector('[data-thread-id="meme-chat"]'), 'Project pagination lost another project or the older chat');
  check(projectCalls.find(call => call.params?.cursor === 'rapid-page-2')?.params.projectId === rapidProject.id, 'Project pagination used another folder’s cursor');
  const rapidGroup = projectGroup(rapidProject.id);
  const otherProjectRow = projectGroup(memeProject.id).querySelector('.thread');
  rapidGroup.querySelector('.project-toggle').click();
  check(!rapidGroup.querySelector('.thread'), 'Collapsed project mounted conversation rows');
  check(projectGroup(memeProject.id).querySelector('.thread') === otherProjectRow, 'Collapsing one project replaced another project’s rows');
  check(projectGroup(rapidProject.id).querySelector('.project-threads').hidden && JSON.parse(localStorage.getItem(accessKey() + ':collapsed-projects')).includes(rapidProject.id), 'Collapsing a project was not saved');
  startProject(memeProject);
  check(!state.thread && projects.selected === memeProject.id && $('workspace').value === '/projects/memelaser', 'New conversation did not select its project folder');
  api.rpc = async (method, params) => {
    projectCalls.push({ method, params });
    if (method === 'thread/start') return { thread: { ...memeChat, id: 'new-meme-chat' } };
    return { turn: { id: 'new-project-turn', status: 'completed' } };
  };
  $('prompt').value = 'Work in this project'; await send();
  const projectStart = projectCalls.find(call => call.method === 'thread/start');
  check(projectStart.params.cwd === '/projects/memelaser' && projectStart.params.projectId === memeProject.id, 'New chat did not send the project ID and its saved folder');
  $('new-chat').click();
  check(projects.selected === memeProject.id && $('workspace').value === '/projects/memelaser', 'New conversation forgot the selected project');
  results.push('saved project folders group chats, keep pins unique, page independently, persist collapse, and start chats in the correct folder');

  api.rpc = async (method, params) => {
    projectCalls.push({ method, params });
    if (method === 'fs/readDirectory') return { entries: [] };
    if (method === 'project/create') return { project: { id: 'added-project', name: params.name, roots: params.roots } };
    if (method === 'project/list') return { data: [...projects.data], nextCursor: null };
    if (method === 'thread/list') return { data: [], nextCursor: null };
    return {};
  };
  await openProjectPicker('project'); await browseFolders('/projects/added'); $('use-folder').click();
  check($('project-dialog').open && $('project-path').value === '/projects/added' && $('project-name').value === 'added', 'Add project did not offer a name for the validated folder');
  $('project-name').value = 'Added project'; await $('project-form').onsubmit({ preventDefault() {} });
  const creation = projectCalls.find(call => call.method === 'project/create');
  check(creation.params.name === 'Added project' && creation.params.roots[0].path === '/projects/added' && creation.params.idempotencyKey, 'Project creation did not persist its name and folder');
  check(!$('project-dialog').open && projects.selected === 'added-project' && $('workspace').value === '/projects/added', 'Created project was not selected for a new conversation');
  const createsBefore = projectCalls.filter(call => call.method === 'project/create').length;
  await openProjectPicker('project'); await browseFolders('/projects/added'); $('use-folder').click();
  await $('project-form').onsubmit({ preventDefault() {} });
  check(projectCalls.filter(call => call.method === 'project/create').length === createsBefore, 'Adding an existing folder created a duplicate project');
  state.threads = [looseChat]; state.contextThread = looseChat;
  $('move-conversation').click(); $('conversation-project').value = memeProject.id;
  await $('move-project-form').onsubmit({ preventDefault() {} });
  check(projectCalls.some(call => call.method === 'thread/metadata/update' && call.params.threadId === looseChat.id && call.params.projectId === memeProject.id) && looseChat.projectId === memeProject.id, 'Move conversation did not persist project membership');
  check(!projectCalls.some(call => call.method === 'thread/resume'), 'Organizing projects tried to acquire a conversation writer');
  results.push('projects can be added through the folder picker without duplicates and conversations can move through metadata without writer locks');

  $('workspace').value = '/projects/elsewhere'; $('workspace').oninput();
  check(!projects.selected, 'Changing the draft folder kept another project selected');
  $('workspace').value = '/projects/memelaser/'; $('workspace').oninput();
  check(projects.selected === memeProject.id, 'Choosing a saved project folder did not select its project');
  const previousProject = projects.selected;
  api.rpc = async method => {
    if (method === 'fs/readDirectory') return { entries: [] };
    if (method === 'project/create') throw new Error('Project creation failed');
    if (method === 'thread/metadata/update') throw new Error('Move failed');
    return { data: [], nextCursor: null };
  };
  await openProjectPicker('project'); await browseFolders('/projects/failed'); $('use-folder').click();
  await $('project-form').onsubmit({ preventDefault() {} });
  check($('project-dialog').open && $('project-error').textContent.includes('creation failed') && !$('save-project').disabled && projects.selected === previousProject, 'Failed creation changed selection or lost the retryable project form');
  $('project-dialog').close();
  state.contextThread = looseChat; $('move-conversation').click(); $('conversation-project').value = rapidProject.id;
  await $('move-project-form').onsubmit({ preventDefault() {} });
  check($('move-project-dialog').open && $('move-project-error').textContent.includes('Move failed') && looseChat.projectId === memeProject.id, 'Failed move changed conversation membership or hid its error');
  $('move-project-dialog').close();
  state.pinnedIds.clear(); state.pinnedThreads.clear();
  state.threads = [rapidChat, memeChat, looseChat]; projects.cursors.set(rapidProject.id, 'rapid-more'); projects.cursors.set(memeProject.id, 'meme-more');
  const pageResolvers = new Map();
  api.rpc = (_method, params) => new Promise(resolve => { pageResolvers.set(params.projectId, resolve); });
  const rapidPage = loadThreads(true, rapidProject.id); const memePage = loadThreads(true, memeProject.id);
  pageResolvers.get(memeProject.id)({ data: [{ ...memeChat, id: 'older-meme-chat' }], nextCursor: null }); await memePage;
  pageResolvers.get(rapidProject.id)({ data: [{ ...rapidChat, id: 'older-rapid-chat' }], nextCursor: null }); await rapidPage;
  check(state.threads.some(thread => thread.id === 'older-meme-chat') && state.threads.some(thread => thread.id === 'older-rapid-chat'), 'Concurrent project pagination discarded one folder’s page');
  $('search').value = 'No matching conversation';
  api.rpc = async () => ({ data: [], nextCursor: null }); await loadThreads();
  check($('threads').querySelector('.list-empty') && !$('threads').querySelector('.project-group:not([hidden])'), 'An empty project search did not show its empty state');
  $('search').value = '';
  results.push('project failures preserve forms and membership, folder edits update selection, concurrent pagination preserves both pages, and empty search stays clear');

  const oldOptions = state.options; let resolveProjects;
  api.rpc = () => new Promise(resolve => { resolveProjects = resolve; });
  const oldProjects = loadProjects();
  state.options = { mode: 'ssh', host: 'other-project-machine', port: 22 }; projects.data = []; projects.selected = null;
  resolveProjects({ data: [rapidProject], nextCursor: null }); await oldProjects;
  check(!projects.data.length, 'A delayed project response crossed machines');
  state.options = oldOptions; projects.collapsed.clear(); projects.cursors.clear();
  results.push('delayed project responses cannot populate another machine’s projects');

  resetThread(); state.active.clear(); state.queues.clear(); projects.data = [];
  state.options = { mode: 'local' }; state.connected = true; state.commandBusy = false;
  state.names.clear(); state.pinnedIds.clear(); state.pinnedThreads.clear(); modes.catalog = []; modes.plan = false;
  const branchSource = { id: 'branch-source', name: 'Original chat', cwd: '/source', projectId: 'source-project', historyMode: 'paginated' };
  const firstPrompt = { id: 'first-prompt', type: 'userMessage', content: [{ type: 'text', text: 'First question' }] };
  const editPrompt = { id: 'edit-prompt', type: 'userMessage', content: [{ type: 'text', text: 'Original question $kept-skill' }, { type: 'image', url: png }, { type: 'skill', name: 'kept-skill', path: '/source/kept-skill/SKILL.md' }] };
  const initialSourceTurns = [{ id: 'first-source-turn', status: 'completed', items: [firstPrompt] }, { id: 'second-source-turn', status: 'completed', items: [editPrompt] }];
  let sourceTurns = structuredClone(initialSourceTurns);
  const branchCalls = []; let branchNumber = 0; let editedSubmission;
  const forks = new Map();
  api.rpc = async (method, params, context) => {
    branchCalls.push({ method, params, context });
    if (method === 'thread/fork') {
      const thread = { ...branchSource, id: 'branch-' + ++branchNumber, projectId: null, forkedFromId: branchSource.id };
      forks.set(thread.id, { thread, turns: params.beforeTurnId === 'first-source-turn' ? [] : params.beforeTurnId ? sourceTurns.slice(0, 1) : sourceTurns });
      return { thread };
    }
    if (method === 'thread/resume') return { thread: branchSource };
    if (method === 'thread/revert') {
      check(params.threadId === branchSource.id, 'Revert changed the wrong chat');
      const index = sourceTurns.findIndex(turn => turn.id === params.beforeTurnId);
      check(index >= 0, 'Revert used a missing turn'); sourceTurns = sourceTurns.slice(0, index);
      return { thread: branchSource, turnsBackwardsCursor: null, itemsBackwardsCursor: null };
    }
    if (method === 'thread/read') return { thread: params.threadId === branchSource.id ? branchSource : forks.get(params.threadId).thread };
    if (method === 'thread/turns/list') return { data: [...(params.threadId === branchSource.id ? sourceTurns : forks.get(params.threadId).turns)].reverse(), nextCursor: null, receivedSequence: 100 };
    if (method === 'thread/metadata/update') { forks.get(params.threadId).thread.projectId = params.projectId; return {}; }
    if (method === 'turn/start') { editedSubmission = params; return { turn: { id: 'edited-branch-turn', status: 'completed' } }; }
    return {};
  };
  state.threads = [branchSource]; await openThread(branchSource);
  renderThreads();
  $('threads').querySelector('.thread').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }));
  check(!$('clone-conversation').disabled, 'Clone is unavailable for a stored conversation');
  await $('clone-conversation').onclick();
  const cloned = state.thread;
  check(cloned.id === 'branch-1' && cloned.name === 'Original chat (copy)' && cloned.projectId === branchSource.projectId, 'Clone did not open in the same project with a distinct title');
  check(branchCalls.find(call => call.method === 'thread/fork').params.deferGoalContinuation && !branchCalls.find(call => call.method === 'thread/fork').params.beforeTurnId, 'Clone trimmed history or automatically continued a goal');
  check(!branchCalls.some(call => ['thread/resume', 'turn/start', 'thread/revert'].includes(call.method)), 'Cloning claimed the source writer, ran inference, or changed source history');
  check($('messages').textContent.includes('First question') && $('messages').textContent.includes('Original question'), 'Clone did not load its copied messages');
  check(state.items.get(editPrompt.id).turnId === 'second-source-turn', 'Loaded prompt lost its turn boundary');
  results.push('right-click clone copies history, keeps workspace/project, names the copy, and leaves the source writer untouched');

  sourceTurns = structuredClone(initialSourceTurns); await openThread(branchSource);
  const editRecord = state.items.get(editPrompt.id);
  editRecord.label.querySelector('.edit-message').click();
  check($('edit-message-form').parentElement === editRecord.element && editRecord.body.hidden && document.activeElement === $('edited-message')
    && $('edited-message').value === 'Original question $kept-skill' && !$('edited-message-attachments').hidden, 'Inline message editor did not replace the selected bubble or lost its text, attachment, or focus');
  $('edited-message').value = 'Changed question $kept-skill';
  const resendNewline = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }); $('edited-message').dispatchEvent(resendNewline);
  check(!resendNewline.defaultPrevented && !$('edit-message-form').hidden, 'Shift+Enter submitted the earlier-message editor');
  const resendSubmitHandler = $('edit-message-form').onsubmit; let resendKeyboardSave;
  $('edit-message-form').onsubmit = event => { resendKeyboardSave = resendSubmitHandler(event); return resendKeyboardSave; };
  const editRpc = api.rpc; let finishEditedSend;
  api.rpc = async (...args) => {
    const result = await editRpc(...args);
    if (args[0] !== 'turn/start') return result;
    return new Promise(resolve => { finishEditedSend = () => resolve(result); });
  };
  const resendEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }); $('edited-message').dispatchEvent(resendEnter);
  check(resendEnter.defaultPrevented && resendKeyboardSave, 'Enter did not submit the earlier-message editor');
  await new Promise(resolve => setTimeout(resolve, queueRowRevealDelay + 20));
  check(finishEditedSend && $('queued-messages').hidden && $('activity').textContent === 'Sending…' && savedQueues.get(queueKey(branchSource.id))?.messages.length === 1, 'An idle edit displayed a queue row during a slow send or lost its recovery draft');
  finishEditedSend(); await resendKeyboardSave; $('edit-message-form').onsubmit = resendSubmitHandler; api.rpc = editRpc;
  check($('queued-messages').hidden && !savedQueues.has(queueKey(branchSource.id)), 'An accepted edit left a queue row or a persisted recovery draft');
  check($('edit-message-form').hidden, 'Earlier-message editor stayed open after a successful Enter submission');
  check(branchCalls.filter(call => call.method === 'thread/revert').at(-1).params.beforeTurnId === 'second-source-turn' && branchNumber === 1, 'Edit forked a conversation instead of reverting the selected turn');
  check(branchCalls.findLast(call => call.method === 'thread/revert').context?.repairReasoning === true && branchCalls.findLast(call => call.method === 'turn/start').context?.repairReasoning === true, 'Edit/resend did not request repair before reverting and sending');
  check(editedSubmission.threadId === branchSource.id && state.thread.id === branchSource.id && editedSubmission.input[0].text === 'Changed question $kept-skill', 'Edited prompt did not stay in the current conversation');
  check(editedSubmission.input.some(part => part.type === 'image' && part.url === png) && editedSubmission.input.some(part => part.type === 'skill' && part.path === '/source/kept-skill/SKILL.md'), 'Editing dropped original image or skill attachments');
  check($('messages').textContent.includes('First question') && !$('messages').textContent.includes('Original question'), 'Later history remained in the edited conversation');
  check(branchSource.name === 'Original chat' && sourceTurns.length === 1 && editPrompt.content[0].text.startsWith('Original question') && forks.get(cloned.id).turns.length === 2, 'Editing changed the title, modified the old prompt object, or rewrote the separate clone');
  results.push('edit/resend reverts and resends in the same chat, preserves title/project and attachments, and leaves Clone as a separate action');

  sourceTurns = structuredClone(initialSourceTurns); await openThread(branchSource);
  state.items.get(firstPrompt.id).label.querySelector('.edit-message').click();
  $('edited-message').value = 'Replacement first question';
  await $('edit-message-form').onsubmit({ preventDefault() {} });
  check(branchCalls.filter(call => call.method === 'thread/revert').at(-1).params.beforeTurnId === 'first-source-turn' && state.thread.id === branchSource.id && !$('messages').textContent.includes('First question'), 'Editing the first turn retained old history or changed conversations');
  sourceTurns = structuredClone(initialSourceTurns); await openThread(branchSource);
  const beforeCancel = branchCalls.length;
  const firstRecord = state.items.get(firstPrompt.id), editFirst = firstRecord.label.querySelector('.edit-message');
  editFirst.click();
  const cancelEdit = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  $('edited-message').dispatchEvent(cancelEdit);
  await settle();
  check(branchCalls.length === beforeCancel && cancelEdit.defaultPrevented && $('edit-message-form').hidden && !firstRecord.body.hidden
    && document.activeElement === editFirst, 'Escaping an inline edit changed history or failed to restore the original message and focus');
  state.items.get(firstPrompt.id).label.querySelector('.edit-message').click();
  state.options = { mode: 'ssh', host: 'another-edit-machine', port: 22 };
  await $('edit-message-form').onsubmit({ preventDefault() {} });
  check(branchCalls.length === beforeCancel, 'A stale editor sent to a different machine');
  closeMessageEdit({ save: true }); await settle(); state.options = { mode: 'local' };
  sourceTurns = structuredClone(initialSourceTurns); await openThread(branchSource);
  const originalRpc = api.rpc;
  api.rpc = async (method, params) => { if (method === 'turn/start') throw new Error('Send not confirmed'); return originalRpc(method, params); };
  state.items.get(firstPrompt.id).label.querySelector('.edit-message').click(); $('edited-message').value = 'Retained after error';
  await $('edit-message-form').onsubmit({ preventDefault() {} });
  const failedEdit = state.queues.get(queueKey(state.thread.id));
  check(failedEdit?.paused && failedEdit.messages[0].text === 'Retained after error' && !state.commandBusy && $('queued-messages').textContent.includes('Retry'), 'Failed edited send lost its draft or retry button');
  $('error').hidden = true; state.queues.clear();
  results.push('first-turn edits work; cancellation and machine changes are safe; failed resends retain a paused draft');

  api.rpc = originalRpc; sourceTurns = structuredClone(initialSourceTurns); await openThread(branchSource);
  api.rpc = async (method, params) => { if (method === 'turn/start') { state.connected = false; throw new Error('Disconnected'); } return originalRpc(method, params); };
  state.items.get(firstPrompt.id).label.querySelector('.edit-message').click(); $('edited-message').value = 'Retained after disconnect';
  await $('edit-message-form').onsubmit({ preventDefault() {} });
  check(state.queues.get(queueKey(state.thread.id))?.messages[0].text === 'Retained after disconnect', 'Disconnecting lost the edited draft');
  state.connected = true; state.queues.clear(); $('error').hidden = true;
  results.push('an interrupted connection preserves edited prompts in the current chat’s paused queue');

  api.rpc = async (method, params) => {
    if (method === 'thread/turns/list') return { data: params.cursor ? [sourceTurns[0]] : [sourceTurns[1]], nextCursor: params.cursor ? null : 'earlier-source', receivedSequence: 100 };
    return originalRpc(method, params);
  };
  sourceTurns = structuredClone(initialSourceTurns); await openThread(branchSource); await $('older-turns').onclick();
  check(state.items.get(firstPrompt.id).turnId === 'first-source-turn', 'Paginated earlier prompt lost its branch boundary');
  const steered = renderItem({ id: 'steered-prompt', type: 'userMessage', content: [{ type: 'text', text: 'Steered request' }] }, false, 'second-source-turn'); updateBusy();
  check(steered.label.querySelector('.edit-message').hidden && !state.items.get(editPrompt.id).label.querySelector('.edit-message').hidden, 'Steered messages offered a misleading independent history boundary');
  api.rpc = async (method, params) => { if (method === 'thread/revert') throw new Error('Revert unavailable'); return originalRpc(method, params); };
  state.items.get(firstPrompt.id).label.querySelector('.edit-message').click(); $('edited-message').value = 'Draft after revert failure';
  await $('edit-message-form').onsubmit({ preventDefault() {} });
  check(state.thread.id === branchSource.id && !$('edit-message-form').hidden && $('edited-message').value === 'Draft after revert failure' && !state.commandBusy, 'Failed revert changed the source or lost the editor draft');
  closeMessageEdit({ save: true }); await settle(); $('error').hidden = true;
  api.rpc = originalRpc; sourceTurns = structuredClone(initialSourceTurns); await openThread(branchSource);
  {
    const models = state.models, options = state.options, metadata = state.options.agents, editLock = api.editLock, catalog = modes.catalog, plan = modes.plan;
    const record = state.items.get(firstPrompt.id), model = $('model').value;
    for (const phase of ['before-edit', 'during-lock', 'provider-disabled', 'plan-before-edit', 'plan-during-lock']) {
      state.models = [...models, { model: 'edit-guard-model' }]; renderModels(); $('model').value = 'edit-guard-model';
      modes.plan = phase.startsWith('plan'); modes.catalog = phase === 'plan-during-lock' ? [{ provider: 'codex', mode: 'plan' }] : [];
      openMessageEdit(record); $('edited-message').value = 'Preserve this unavailable-model edit';
      const before = branchCalls.length;
      let locks = 0;
      api.editLock = async (_threadId, token) => {
        if (token) return;
        locks++;
        if (phase === 'during-lock') { state.models = []; renderModels(); }
        if (phase === 'provider-disabled') state.options.agents = [{ id: 'codex', name: 'Codex', enabled: false }];
        if (phase === 'plan-during-lock') modes.catalog = [];
        return 'guard-lock';
      };
      if (phase === 'before-edit') { state.models = []; renderModels(); }
      await $('edit-message-form').onsubmit({ preventDefault() {} });
      check(!branchCalls.slice(before).some(call => ['thread/revert', 'turn/start'].includes(call.method)) && sourceTurns.length === initialSourceTurns.length && !$('edit-message-form').hidden && $('edited-message').value === 'Preserve this unavailable-model edit' && $('edit-message-error').textContent.includes(phase.startsWith('plan') ? 'Plan mode is unavailable' : 'model is unavailable'), 'Unavailable edit settings rewrote history, lost the editor draft, or failed to explain the block: ' + phase);
      check(!phase.endsWith('before-edit') || locks === 0, 'Unavailable edit acquired a writer lock before validation');
      state.models = models; state.options = options; state.options.agents = metadata; renderModels(); $('model').value = model; updateBusy();
      modes.catalog = catalog; modes.plan = plan;
      closeMessageEdit({ save: true }); await settle();
    }
    api.editLock = editLock;
  }
  results.push('Edit & resend checks unavailable models, disabled providers and missing Plan presets before locking and immediately before reverting history; editor drafts survive');
  branchSource.historyMode = 'legacy';
  const beforeUnsupported = branchCalls.length;
  state.items.get(firstPrompt.id).label.querySelector('.edit-message').click(); $('edited-message').value = 'Keep this legacy draft';
  await $('edit-message-form').onsubmit({ preventDefault() {} });
  check(branchCalls.length === beforeUnsupported && !$('edit-message-form').hidden && $('edited-message').value === 'Keep this legacy draft' && !$('edit-message-error').hidden && $('edit-message-error').textContent.includes('history format') && branchNumber === 1, 'Unsupported history silently forked, hid its error, or discarded the editor draft');
  branchSource.historyMode = 'paginated'; closeMessageEdit({ save: true }); await settle(); $('error').hidden = true;
  state.active.set(branchSource.id, 'edit-active-task'); updateBusy();
  check(state.items.get(firstPrompt.id).label.querySelector('.edit-message').disabled, 'A running task allowed its history to be rewritten');
  state.owned.add(branchSource.id); $('prompt').value = 'Keep this queued follower'; await send();
  state.active.delete(branchSource.id); updateBusy();
  const followers = state.queues.get(queueKey(branchSource.id));
  const beforeModal = branchCalls.length;
  state.items.get(firstPrompt.id).label.querySelector('.edit-message').click(); await flushQueue(branchSource.id);
  check(followers.editing && branchCalls.length === beforeModal, 'Opening the history editor allowed its queued followers to dispatch');
  state.pinnedIds.add(branchSource.id); state.pinnedThreads.set(branchSource.id, branchSource);
  $('edited-message').value = 'Edited with queued followers'; await $('edit-message-form').onsubmit({ preventDefault() {} });
  check(state.thread.id === branchSource.id && state.pinnedIds.has(branchSource.id) && followers.paused && followers.messages.length === 1 && followers.messages[0].text === 'Keep this queued follower', 'Editing moved a pinned chat, dropped queued drafts, or sent them without review');
  state.queues.clear(); savedQueues.delete(queueKey(branchSource.id)); state.pinnedIds.clear(); state.pinnedThreads.clear();
  sourceTurns = structuredClone(initialSourceTurns); await openThread(branchSource);
  const savedEditLock = api.editLock; let finishEditLock;
  api.editLock = (_threadId, token) => token ? Promise.resolve() : new Promise(resolve => { finishEditLock = resolve; });
  state.items.get(firstPrompt.id).label.querySelector('.edit-message').click();
  const beforeStaleEdit = branchCalls.length;
  const staleEdit = $('edit-message-form').onsubmit({ preventDefault() {} });
  check($('resend-message').disabled && $('edited-message').readOnly, 'An in-flight history rewrite left the editor resubmittable');
  state.options = { mode: 'ssh', host: 'edit-connection-changed', port: 22 }; state.resending = null; state.commandBusy = true;
  finishEditLock('stale-lock'); await staleEdit;
  check(branchCalls.length === beforeStaleEdit && state.commandBusy, 'A delayed edit crossed connections or cleared a newer operation');
  state.commandBusy = false; state.options = { mode: 'local' }; api.editLock = savedEditLock;
  closeMessageEdit({ save: true }); await settle();
  results.push('in-place edits preserve pinned identity and queued drafts, block active history rewrites, retain unsupported-format drafts, and ignore delayed responses after switching machines');
  let resolveFork;
  api.rpc = (method, params) => method === 'thread/fork' ? new Promise(resolve => { resolveFork = resolve; }) : originalRpc(method, params);
  const staleFork = cloneConversation(branchSource);
  state.options = { mode: 'ssh', host: 'reconnected-machine', port: 22 }; state.branching = null; state.commandBusy = true;
  resolveFork({ thread: { ...branchSource, id: 'stale-fork' } }); await staleFork;
  check(!state.threads.some(thread => thread.id === 'stale-fork') && state.commandBusy, 'Delayed clone crossed connections or cleared a newer operation');
  state.commandBusy = false; state.options = { mode: 'local' };
  results.push('older prompts retain edit boundaries; steered messages stay grouped; failed reverts preserve drafts and stale clones cannot cross connections');

  {
    const provider = { id: 'zcode', name: 'ZCode', connected: true, methods: ['thread/read', 'thread/turns/list', 'thread/edit'] };
    const thread = { id: 'agent:zcode:thread:editable-chat', provider: 'zcode', cwd: '/tmp' };
    const turnId = 'agent:zcode:turn:latest', itemId = 'agent:zcode:item:query';
    const prompt = { id: itemId, type: 'userMessage', canEdit: true, attachmentCount: 1, content: [{ type: 'text', text: 'Original query' }] };
    const earlierPrompt = { ...prompt, id: 'earlier-zcode-query', canEdit: false };
    let failure = 'Sign in through ZCode to continue.', calls = [];
    let sent = false, savedEdit, history = 'both', copied;
    const oldRpc = api.rpc, oldModels = state.models, oldCatalog = modes.catalog;
    const oldOptions = state.options, oldModel = $('model').value, oldPermission = $('permissions').value;
    const draftMethods = Object.fromEntries(['draft', 'lastDraft', 'saveDraft', 'clearDraft', 'editDrafts', 'copyText', 'moveDraft'].map(method => [method, api[method]]));
    resetThread();
    state.options = { mode: 'local', agents: [provider] };
    state.models = []; modes.catalog = [];
    renderModels();
    setThread(thread); state.owned.add(thread.id);
    api.draft = target => savedEdit?.target.itemId === target.itemId && target.kind === 'edit-message' ? savedEdit.draft : null;
    api.lastDraft = () => savedEdit;
    api.saveDraft = (target, draft) => { if (target.kind === 'edit-message') savedEdit = { target, draft }; };
    api.clearDraft = target => { if (target.kind === 'edit-message') savedEdit = undefined; };
    api.editDrafts = async id => id === thread.id && savedEdit ? [{ text: savedEdit.draft.text, updatedAt: Date.now() }] : [];
    api.copyText = async text => { copied = text; };
    activateComposerDraft();
    api.rpc = async (method, params) => {
      calls.push({ method, params });
      if (method === 'thread/edit') {
        if (failure) throw new Error(failure);
        prompt.content = params.input;
        sent = true;
        return { thread, turn: { id: turnId, status: 'inProgress' } };
      }
      if (method === 'thread/read') return { thread };
      if (method === 'thread/turns/list') {
        const items = history === 'missing' ? [] : history === 'split' ? params.cursor ? [earlierPrompt] : [prompt] : [earlierPrompt, prompt];
        return { data: [{ id: turnId, status: sent ? 'inProgress' : 'failed', items }], nextCursor: history === 'split' && !params.cursor ? 'earlier-page' : null };
      }
      throw new Error('Unexpected edit request ' + method);
    };
    const earlier = renderItem(earlierPrompt, false, turnId);
    const latest = renderItem(prompt, false, turnId);
    provider.connected = false; updateBusy();
    check(earlier.label.querySelector('.edit-message').hidden && !latest.label.querySelector('.edit-message').disabled, 'ZCode hid its editable query after logout or exposed an unsupported earlier edit');
    latest.label.querySelector('.edit-message').click();
    $('edited-message').value = 'Retry the edited query';
    await $('edit-message-form').onsubmit({ preventDefault() {} });
    check(!$('edit-message-form').hidden && calls.length === 0, 'Unavailable ZCode attempted an edit or closed the editor');
    provider.connected = true; renderModels();
    await $('edit-message-form').onsubmit({ preventDefault() {} });
    check(!$('edit-message-form').hidden && $('edited-message').value === 'Retry the edited query' && $('edit-message-error').textContent.includes('Sign in through ZCode'), 'A rejected ZCode edit lost the draft or hid the authentication error');
    failure = "Error invoking remote method 'rpc': Error: Edit may have been submitted; check conversation history before retrying. Timeout.";
    await $('edit-message-form').onsubmit({ preventDefault() {} });
    check($('resend-message').disabled && $('cancel-message-edit').textContent === 'Check history', 'Unconfirmed ZCode edit could be resent before checking history');
    history = 'missing';
    $('prompt').value = 'Keep separate composer draft';
    calls = [];
    await $('edit-message-form').onsubmit({ preventDefault() {} });
    await $('cancel-message-edit').onclick(); await settle();
    check(calls.map(call => call.method).join(',') === 'thread/read,thread/turns/list' &&
      $('edit-message-form').hidden && savedEdit?.draft.text === 'Retry the edited query' && savedEdit.target.itemId === itemId,
      'Checking history resent an uncertain edit or discarded its saved draft');
    showThreadMenu(thread, 100, 100);
    check(!$('recover-edit-drafts').hidden, 'The conversation menu did not expose saved edit recovery');
    await $('recover-edit-drafts').onclick();
    await $('copy-edit-draft').onclick();
    check($('edit-drafts-dialog').open && $('edit-drafts-text').value === savedEdit.draft.text &&
      copied === savedEdit.draft.text && $('prompt').value === 'Keep separate composer draft',
      'Recovery did not expose the removed message draft independently of the composer');
    $('close-edit-drafts').click();
    const exactDraft = savedEdit;
    savedEdit = { ...exactDraft, target: { ...exactDraft.target, itemId: turnId } };
    api.moveDraft = () => { throw new Error('Partial turns must not migrate legacy edit drafts'); };
    history = 'split';
    await restoreLastDraft();
    check($('edit-message-form').hidden && savedEdit.target.itemId === turnId && $('prompt').value === 'Keep separate composer draft',
      'A draft was rebound before the full legacy turn was known');
    history = 'both';
    savedEdit = exactDraft;
    await restoreLastDraft();
    check(!$('edit-message-form').hidden && state.messageEdit.itemId === itemId && $('edited-message').value === 'Retry the edited query',
      'Draft recovery picked the first message instead of the saved ZCode message');
    check($('edited-message-attachments').textContent.includes('1 attachment'), 'The editor did not show the retained ZCode attachment');
    $('edited-message').value = '';
    failure = ''; calls = [];
    await $('edit-message-form').onsubmit({ preventDefault() {} });
    check(calls.map(call => call.method).join(',') === 'thread/edit,thread/read,thread/turns/list' &&
      calls[0].params.beforeTurnId === turnId && calls[0].params.itemId === itemId &&
      $('edit-message-form').hidden && state.thread.id === thread.id && state.active.get(thread.id) === turnId &&
      calls[0].params.input.length === 0 && !savedEdit, 'ZCode failed to submit an attachment-only edit exactly once or reload its replacement turn');
    await settle();
    Object.assign(api, draftMethods);
    api.rpc = oldRpc; state.models = oldModels; modes.catalog = oldCatalog; state.options = oldOptions;
    resetThread(); renderModels(); $('model').value = oldModel; $('permissions').value = oldPermission;
  }
  results.push('ZCode recovers removed edit drafts alongside composer drafts, leaves partial legacy turns unbound, restores exact edits, and resends attachment-only edits once');

  resetThread(); state.active.clear(); state.queues.clear(); state.names.clear(); state.titling.clear(); state.titleRetries.clear();
  const initialPromptText = 'Fix the project setup\nThen check the build and explain the changes. '.repeat(3).trim();
  const previewTitle = initialPromptText.replace(/\s+/g, ' ').slice(0, 80);
  let finishTitle; let finishFirstTurn;
  api.title = async (_threadId, prompt) => {
    check(prompt === initialPromptText, 'New chat did not use its initial prompt for title generation');
    return new Promise(resolve => { finishTitle = resolve; });
  };
  api.rpc = async method => {
    if (method === 'thread/start') return { thread: { id: 'prompt-title-new-chat', preview: '', cwd: '/tmp' } };
    if (method === 'turn/start') return new Promise(resolve => { finishFirstTurn = resolve; });
    return { data: [], nextCursor: null };
  };
  $('prompt').value = initialPromptText; const firstSend = send(); await settle();
  const titleRow = () => $('threads').querySelector('[data-thread-id="prompt-title-new-chat"] strong');
  check(titleRow()?.textContent === previewTitle && $('thread-title').textContent === previewTitle, 'New chat showed a placeholder while waiting for its title');
  renderThreads(); await settle();
  check(!finishTitle && state.newThreads.has('prompt-title-new-chat'), 'Title generation read a new rollout before its first turn was accepted');
  finishFirstTurn({ turn: { id: 'prompt-title-first-turn', status: 'completed' } }); await firstSend; await settle();
  check(typeof finishTitle === 'function' && !state.newThreads.has('prompt-title-new-chat'), 'Title generation did not start after the first turn was accepted');
  finishTitle('Project setup repair'); await state.titleTask;
  check(titleRow()?.textContent === 'Project setup repair' && $('thread-title').textContent === 'Project setup repair', 'Generated title did not replace the initial prompt in both places');
  delete api.title;
  results.push('new chat shows its prompt immediately and waits for first-turn acceptance before reading its rollout for a generated title');

  resetThread(); state.threads = []; state.names.clear(); state.titling.clear(); state.newThreads.clear(); state.titleRetries.clear();
  let startupTitleCalls = 0;
  api.title = async () => { startupTitleCalls++; return null; };
  api.rpc = async method => {
    if (method === 'thread/start') return { thread: { id: 'failed-first-turn-title', preview: '', cwd: '/tmp' } };
    if (method === 'turn/start') throw new Error('First turn rejected');
    return { data: [], nextCursor: null };
  };
  $('prompt').value = 'Keep my prompt while startup fails'; await send(); renderThreads(); await settle();
  check(!startupTitleCalls && state.newThreads.has('failed-first-turn-title') && $('prompt').value === 'Keep my prompt while startup fails', 'Failed first turn triggered a title read or lost its draft');
  api.rpc = async () => ({ turn: { id: 'retried-first-turn', status: 'completed' } });
  await send(); await state.titleTask;
  check(startupTitleCalls === 1 && !state.titling.has('failed-first-turn-title') && !state.titleRetries.has('failed-first-turn-title'), 'An unready rollout permanently disabled title generation');
  const deferredTitleThread = state.thread;
  check(titleOf(deferredTitleThread) === 'Keep my prompt while startup fails', 'Unready title discarded the prompt preview');
  let laterTitleCalls = 0;
  api.title = async id => { laterTitleCalls++; return id === deferredTitleThread.id ? 'Recovered startup title' : 'Another conversation title'; };
  requestTitle({ id: 'another-title-after-startup', preview: 'A different prompt' }); await state.titleTask;
  requestTitle(deferredTitleThread); await state.titleTask;
  check(laterTitleCalls === 2 && titleOf(deferredTitleThread) === 'Recovered startup title' && !state.titleRetries.has(deferredTitleThread.id), 'An empty rollout blocked other titles or could not be retried');
  $('error').hidden = true; delete api.title;
  results.push('failed first turns keep prompt drafts; unready rollout titles remain retryable without disabling titles in other chats');

  {
    resetThread(); state.threads = []; state.names.clear(); state.titling.clear(); state.connected = true;
    const originalNow = Date.now, originalTimeout = globalThis.setTimeout, originalClearTimeout = globalThis.clearTimeout;
    const retryTimers = new Map(); let retryClock = Date.now(), retryTimerId = -1;
    Date.now = () => retryClock;
    globalThis.setTimeout = (callback, delay, ...args) => {
      if (delay !== 60000) return originalTimeout(callback, delay, ...args);
      const id = retryTimerId--; retryTimers.set(id, callback); return id;
    };
    globalThis.clearTimeout = id => { if (!retryTimers.delete(id)) originalClearTimeout(id); };
    const advanceRetry = async () => {
      retryClock += 60000;
      const timers = [...retryTimers];
      for (const [id, callback] of timers) { retryTimers.delete(id); callback(); }
      await state.titleTask; await settle();
    };
    try {
      const titleCalls = []; const diagnosticStart = diagnostics.length;
      const broken = { id: 'title-network-failure', preview: 'PRIVATE_TITLE_PROMPT' };
      api.title = async id => {
        titleCalls.push(id);
        if (id === broken.id && titleCalls.filter(value => value === id).length === 1) throw new Error('Title service temporarily unavailable (HTTP 503).');
        return id === broken.id ? 'Recovered title' : 'Healthy conversation title';
      };
      requestTitle(broken); requestTitle({ id: 'title-after-network-failure', preview: 'Another request' }); await state.titleTask;
      check(titleCalls.length === 2 && state.names.get('title-after-network-failure') === 'Healthy conversation title' && !state.titling.has(broken.id) && retryTimers.size === 1, 'One title failure blocked the queued conversation or left its pending flag stuck');
      check(titleOf(broken) === broken.preview, 'A failed title lost its original prompt preview');
      requestTitle(broken); await state.titleTask;
      check(titleCalls.length === 2, 'A sidebar refresh bypassed the failed title cooldown');
      await advanceRetry();
      check(state.names.get(broken.id) === 'Recovered title' && titleCalls.length === 3 && !state.titleRetries.has(broken.id) && !retryTimers.size, 'The failed title did not recover automatically without reconnecting');
      check($('error').hidden && !threadErrors.has(broken.id), 'A recovered title left its old failure banner visible');
      const titleLogs = diagnostics.slice(diagnosticStart);
      check(titleLogs.some(entry => entry.event === 'title.failed' && entry.details.threadId === broken.id) && titleLogs.some(entry => entry.event === 'title.completed' && entry.details.threadId === broken.id) && !JSON.stringify(titleLogs).includes(broken.preview), 'Title recovery diagnostics are missing or retain prompt text');

      let permanentCalls = 0;
      const permanent = { id: 'title-persistent-failure', preview: 'Keep this preview' };
      api.title = async () => { permanentCalls++; throw new Error('Title service unavailable'); };
      requestTitle(permanent); await state.titleTask; await advanceRetry(); await advanceRetry();
      check(permanentCalls === 3 && !retryTimers.size && !state.titling.has(permanent.id), 'Persistent title errors caused an unlimited automatic retry loop');
      retryClock += 60000; api.title = async () => 'Recovered after refresh';
      requestTitle(permanent); await state.titleTask;
      check(state.names.get(permanent.id) === 'Recovered after refresh', 'A later refresh could not retry a title after automatic retries were exhausted');

      const renamed = { id: 'title-renamed-during-retry', preview: 'Rename before retry' };
      let renamedCalls = 0;
      api.title = async () => { renamedCalls++; throw new Error('Temporary title failure'); };
      requestTitle(renamed); await state.titleTask;
      applyName(renamed.id, 'My manual title'); await advanceRetry();
      check(renamedCalls === 1 && state.names.get(renamed.id) === 'My manual title' && !state.titleRetries.has(renamed.id), 'A scheduled title retry survived a manual rename');
      let rejectRenamedTitle;
      api.title = () => new Promise((_resolve, reject) => { rejectRenamedTitle = reject; });
      requestTitle({ id: 'title-renamed-in-flight', preview: 'Manual name wins' }); await settle();
      applyName('title-renamed-in-flight', 'Keep this manual name');
      rejectRenamedTitle(new Error('Late title failure')); await state.titleTask;
      check(!retryTimers.size && !state.titleRetries.has('title-renamed-in-flight'), 'A late failed response scheduled a retry after a manual rename');

      const newerErrorTitle = { id: 'title-preserve-newer-error', preview: 'Preserve another error' };
      let newerErrorCalls = 0;
      api.title = async () => { if (++newerErrorCalls === 1) throw new Error('Temporary title failure'); return 'Recovered with another error'; };
      requestTitle(newerErrorTitle); await state.titleTask;
      showError('Could not save queued messages'); await advanceRetry();
      check(state.names.has(newerErrorTitle.id) && !$('error').hidden && $('error-text').textContent === 'Could not save queued messages', 'Title recovery erased a newer unrelated error');
      api.title = async () => { throw new Error('Title service unavailable'); };
      requestTitle({ id: 'title-error-first-chat', preview: 'First chat failure' }); await state.titleTask;
      requestTitle({ id: 'title-error-second-chat', preview: 'Second chat failure' }); await state.titleTask;
      applyName('title-error-first-chat', 'First chat recovered');
      setThread({ id: 'title-error-second-chat', cwd: '/tmp' });
      check(!$('error').hidden && threadErrors.has('title-error-second-chat'), 'Recovering one title erased another conversation’s identical error');
      applyName('title-error-second-chat', 'Second chat recovered');
      check($('error').hidden, 'A manual rename did not clear its matching title failure');

      const retryArchiveRpc = api.rpc;
      const archiveTarget = { id: 'title-archive-timer', preview: 'Archive before retry', cwd: '/tmp' };
      let archiveTitleCalls = 0;
      api.title = async () => { archiveTitleCalls++; throw new Error('Temporary title failure'); };
      api.rpc = async () => ({ data: [], nextCursor: null });
      requestTitle(archiveTarget); await state.titleTask;
      setThread(archiveTarget);
      check(retryTimers.size === 1 && !$('error').hidden, 'Archive retry fixture did not schedule a failed title');
      await archiveConversation(archiveTarget); await advanceRetry();
      check(archiveTitleCalls === 1 && !state.titleRetries.has(archiveTarget.id) && !state.titling.has(archiveTarget.id) && !retryTimers.size && $('error').hidden, 'Archiving left a retry timer or its old title error active');
      let rejectArchivedTitle;
      api.title = () => new Promise((_resolve, reject) => { rejectArchivedTitle = reject; });
      const inFlightArchive = { id: 'title-archive-in-flight', preview: 'Archive during request', cwd: '/tmp' };
      requestTitle(inFlightArchive); await settle();
      await archiveConversation(inFlightArchive);
      rejectArchivedTitle(new Error('Late archived title failure')); await state.titleTask;
      check(!state.titleRetries.has(inFlightArchive.id) && !state.titling.has(inFlightArchive.id) && !retryTimers.size && $('error').hidden, 'An archived in-flight title recreated retries or showed a late error');
      const queuedArchive = { id: 'title-archive-queued', preview: 'Archive while waiting', cwd: '/tmp' };
      let finishBlockingTitle; const queuedTitleCalls = [];
      api.title = async id => { queuedTitleCalls.push(id); if (id === 'title-archive-blocker') return new Promise(resolve => { finishBlockingTitle = resolve; }); return 'Should not be requested'; };
      requestTitle({ id: 'title-archive-blocker', preview: 'Hold title queue' }); requestTitle(queuedArchive); await settle();
      await archiveConversation(queuedArchive); finishBlockingTitle('Blocking conversation title'); await state.titleTask;
      check(!queuedTitleCalls.includes(queuedArchive.id) && !state.titling.has(queuedArchive.id), 'A queued title still ran after its conversation was archived');
      const failedArchive = { id: 'title-archive-fails', preview: 'Keep retry after archive fails', cwd: '/tmp' };
      let failedArchiveCalls = 0;
      api.title = async () => { if (++failedArchiveCalls === 1) throw new Error('Temporary title failure'); return 'Recovered after failed archive'; };
      requestTitle(failedArchive); await state.titleTask;
      api.rpc = async method => { if (method === 'thread/archive') throw new Error('Archive unavailable'); return { data: [], nextCursor: null }; };
      await archiveConversation(failedArchive); await advanceRetry();
      check(failedArchiveCalls === 2 && state.names.has(failedArchive.id) && !$('error').hidden && $('error-text').textContent === 'Archive unavailable', 'A failed archive canceled its title retry or title recovery hid the archive error');
      api.rpc = retryArchiveRpc;

      api.title = async () => { throw new Error('Temporary title failure'); };
      requestTitle({ id: 'title-retry-disconnected', preview: 'Wait for connection' }); await state.titleTask;
      let offlineCalls = 0; api.title = async () => { offlineCalls++; return 'Should not be requested'; };
      state.connected = false; await advanceRetry();
      check(!offlineCalls, 'A title retry called Codex after disconnection');
    } finally {
      for (const threadId of state.titleRetries.keys()) clearTitleRetry(threadId);
      Date.now = originalNow; globalThis.setTimeout = originalTimeout; globalThis.clearTimeout = originalClearTimeout;
      state.connected = true; state.names.clear(); state.titling.clear(); delete api.title; $('error').hidden = true;
    }
  }
  results.push('title failures retry per conversation with cooldowns, clear only their matching errors, skip archived queued requests, ignore late results, cancel retry timers, preserve failed archives and manual names, and stop while disconnected');

  savedQueues.clear(); state.queues.clear(); resetThread(); state.active.clear(); state.owned.clear();
  state.options = { mode: 'local' }; state.connected = true; projects.data = []; projects.selected = null;
  const durableThread = { id: 'durable-queue-chat', name: 'Persistent queue', cwd: '/tmp', status: { type: 'idle' } };
  state.threads = [durableThread]; setThread(durableThread); state.owned.add(durableThread.id); state.active.set(durableThread.id, 'durable-original');
  $('prompt').value = 'Keep this request $cr'; state.images = [{ name: 'queued.png', url: png, size: 100 }];
  slash.cwd = '/tmp'; slash.skills = [{ name: 'cr', path: '/skills/cr/SKILL.md' }];
  await send();
  const durableKey = queueKey(durableThread.id);
  check(savedQueues.get(durableKey)?.messages[0].input.some(part => part.type === 'image' && part.url === png) && savedQueues.get(durableKey).messages[0].input.some(part => part.type === 'skill'), 'Queuing did not persist text, images, and skills');
  state.queues.clear(); await restoreQueues();
  const restoredQueue = state.queues.get(durableKey);
  check(restoredQueue.paused && !restoredQueue.editing && restoredQueue.messages[0].text === 'Keep this request $cr', 'Restored queue did not keep its draft paused');
  const durableCalls = [];
  api.rpc = async (method, params) => {
    durableCalls.push({ method, params });
    if (method === 'thread/read' || method === 'thread/resume') return { thread: durableThread };
    if (method === 'thread/turns/list') return { data: [], nextCursor: null };
    if (method === 'turn/start') return { turn: { id: 'durable-retry-turn', status: 'inProgress' } };
    if (method === 'turn/steer') return { turnId: params.expectedTurnId };
    return { data: [durableThread], nextCursor: null };
  };
  state.active.clear(); state.owned.clear(); await openThread(durableThread); await settle();
  handleNotification({ method: 'turn/completed', params: { threadId: durableThread.id, turn: { id: 'durable-original', status: 'completed' } } }); await settle();
  check(!durableCalls.some(call => ['turn/start', 'turn/steer', 'thread/resume'].includes(call.method)) && restoredQueue.messages.length === 1, 'Opening a restored queue or receiving completion sent it automatically');
  editQueuedMessage(restoredQueue, restoredQueue.messages[0]); $('queued-text').value = 'Edited saved request $cr';
  await $('edit-queue-form').onsubmit({ preventDefault() {} }); await settle();
  check(savedQueues.get(durableKey).messages[0].text === 'Edited saved request $cr' && restoredQueue.paused && !durableCalls.some(call => call.method === 'turn/start'), 'Editing a restored draft did not persist or resumed it automatically');
  await [...$('queued-messages').querySelectorAll('button')].find(button => button.textContent === 'Retry').onclick();
  check(durableCalls.filter(call => call.method === 'turn/start').length === 1 && !savedQueues.has(durableKey), 'Explicit Retry did not send once and remove the persisted draft');
  results.push('queues persist images and skills, restore paused, stay idle while opening/editing, and send only after explicit Retry');

  for (const status of ['failed', 'interrupted']) {
    state.active.set(durableThread.id, 'broken-' + status); $('prompt').value = 'Wait after ' + status; await send();
    const brokenQueue = state.queues.get(durableKey);
    const beforeBreak = durableCalls.filter(call => call.method === 'turn/start').length;
    handleNotification({ method: 'turn/completed', params: { threadId: durableThread.id, turn: { id: 'broken-' + status, status } } }); await settle();
    check(brokenQueue.paused && savedQueues.get(durableKey).paused && durableCalls.filter(call => call.method === 'turn/start').length === beforeBreak, 'A broken turn automatically sent its queued draft');
    brokenQueue.messages = []; await persistQueue(brokenQueue); state.queues.delete(durableKey);
  }
  state.active.set(durableThread.id, 'disconnect-turn'); $('prompt').value = 'Wait after disconnect'; await send();
  const disconnectedQueue = state.queues.get(durableKey);
  handleNotification({ method: 'connection/closed', params: { message: 'Connection lost' } }); await settle();
  check(disconnectedQueue.paused && savedQueues.get(durableKey).paused, 'Connection loss did not persist a paused queue');
  state.connected = true; state.owned.add(durableThread.id); state.active.set(durableThread.id, 'recovered-working-turn'); updateBusy();
  await [...$('queued-messages').querySelectorAll('button')].find(button => button.textContent === 'Steer').onclick();
  check(durableCalls.filter(call => call.method === 'turn/steer').length === 1 && !savedQueues.has(durableKey), 'Explicit Steer did not send and remove the restored draft');
  $('error').hidden = true;
  results.push('failed/interrupted turns and broken connections pause saved drafts; explicit Steer remains available');

  state.active.set(durableThread.id, 'save-failure-turn');
  const saveQueue = api.saveQueue;
  api.saveQueue = async () => { throw new Error('Disk full'); };
  $('prompt').value = 'Keep unsaved text'; state.images = [{ name: 'unsaved.png', url: png, size: 100 }];
  await send();
  check($('prompt').value === 'Keep unsaved text' && state.images[0].url === png && !state.queues.get(durableKey)?.messages.length, 'A failed queue save discarded the draft or queued it twice');
  api.saveQueue = saveQueue; $('error').hidden = true; state.images = []; state.queues.clear(); savedQueues.clear(); state.active.clear();
  results.push('queue save failures keep the original composer text and images available without dispatch');

  const racingMessage = { machine: accessKey(), thread: durableThread, text: 'Do not send after failure', images: [], input: [{ type: 'text', text: 'Do not send after failure' }], access: policy(), mode: 'default', model: '', effort: '' };
  const racingQueue = { key: durableKey, machine: accessKey(), thread: durableThread, messages: [racingMessage], paused: false };
  state.queues.set(durableKey, racingQueue); state.thread = durableThread; state.owned.add(durableThread.id);
  api.rpc = async (method, params) => { durableCalls.push({ method, params }); return { turn: { id: 'unexpected-queue-turn', status: 'inProgress' } }; };
  await persistQueue(racingQueue);
  let releaseSave; let holdSave = true;
  api.saveQueue = async queue => { await saveQueue(queue); if (holdSave) { holdSave = false; await new Promise(resolve => { releaseSave = resolve; }); } };
  const sendsBeforeRace = durableCalls.filter(call => call.method === 'turn/start').length;
  const racingFlush = flushQueue(durableThread.id); await settle();
  await pauseQueue(racingQueue); releaseSave(); await racingFlush;
  check(racingQueue.paused && savedQueues.get(durableKey).paused && durableCalls.filter(call => call.method === 'turn/start').length === sendsBeforeRace, 'An interruption during persistence allowed automatic dispatch');
  api.saveQueue = saveQueue; state.owned.clear();
  let releaseRetry;
  api.rpc = method => method === 'thread/resume' ? new Promise(resolve => { releaseRetry = () => resolve({ thread: durableThread }); }) : Promise.reject(new Error('Unexpected retry dispatch'));
  const racingRetry = retryQueue(racingQueue); await pauseQueue(racingQueue); releaseRetry(); await racingRetry;
  check(racingQueue.paused && racingQueue.messages.length === 1, 'A broken conversation resumed a pending Retry');
  racingQueue.paused = false;
  handleNotification({ method: 'error', params: { threadId: durableThread.id, willRetry: true, error: { message: 'Temporary error' } } });
  check(!racingQueue.paused, 'A temporary retryable error paused a healthy queue');
  handleNotification({ method: 'error', params: { threadId: durableThread.id, willRetry: false, error: { message: 'Terminal error' } } }); await settle();
  check(racingQueue.paused && savedQueues.get(durableKey).paused, 'A terminal error did not persist a paused queue');
  state.queues.clear(); savedQueues.clear(); state.active.clear(); $('error').hidden = true;
  results.push('interruption races cannot dispatch saved drafts or resume pending retries; terminal errors pause queues while temporary retries do not');

  const freshQueueRpc = api.rpc;
  const freshThread = { id: 'fresh-queue-after-stop', name: 'New queue after stop', cwd: '/tmp', status: { type: 'idle' } };
  const freshKey = queueKey(freshThread.id); const freshSends = [];
  state.threads = [freshThread]; setThread(freshThread); state.owned.add(freshThread.id);
  api.rpc = async (method, params) => {
    if (method === 'turn/start') { freshSends.push(params); return { turn: { id: 'fresh-queue-turn-' + freshSends.length, status: 'inProgress' } }; }
    if (method === 'thread/list') return { data: [freshThread], nextCursor: null };
    return { data: [], nextCursor: null };
  };
  const emptyQueue = { key: freshKey, machine: accessKey(), thread: freshThread, messages: [], paused: false };
  state.queues.set(freshKey, emptyQueue); state.active.set(freshThread.id, 'older-interrupted-turn');
  handleNotification({ method: 'turn/completed', params: { threadId: freshThread.id, turn: { id: 'older-interrupted-turn', status: 'interrupted' } } }); await settle();
  check(emptyQueue.paused && !savedQueues.has(freshKey), 'An interrupted empty queue did not reproduce the stale pause state');
  $('prompt').value = 'Start a new task'; await send();
  $('prompt').value = 'Follow up after it finishes'; await send();
  check(freshSends.length === 1 && emptyQueue.messages.length === 1 && !emptyQueue.paused && savedQueues.get(freshKey)?.paused === false, 'A new follow-up inherited an empty queue’s old pause flag');
  handleNotification({ method: 'turn/completed', params: { threadId: freshThread.id, turn: { id: 'fresh-queue-turn-1', status: 'completed' } } }); await settle();
  check(freshSends.length === 2 && freshSends[1].input.some(part => part.text === 'Follow up after it finishes') && !emptyQueue.messages.length && !savedQueues.has(freshKey), 'A fresh follow-up did not send once after normal completion');
  await flushQueue(freshThread.id); check(freshSends.length === 2, 'A completed queue dispatched its follow-up twice');
  const retained = { text: 'Keep this older paused draft', images: [], input: [{ type: 'text', text: 'Keep this older paused draft' }], access: policy(), machine: accessKey(), thread: freshThread, mode: 'default' };
  const pausedQueue = { key: freshKey, machine: accessKey(), thread: freshThread, messages: [retained], paused: true };
  state.queues.set(freshKey, pausedQueue); await persistQueue(pausedQueue);
  $('prompt').value = 'Another follow-up'; await send();
  handleNotification({ method: 'turn/completed', params: { threadId: freshThread.id, turn: { id: 'fresh-queue-turn-2', status: 'completed' } } }); await settle();
  check(pausedQueue.paused && pausedQueue.messages.length === 2 && savedQueues.get(freshKey)?.paused && freshSends.length === 2, 'Adding a new message resumed existing paused drafts');
  $('prompt').value = 'Send now with older drafts paused'; await send();
  check(freshSends.length === 3 && freshSends[2].input[0].text === 'Send now with older drafts paused' && pausedQueue.paused && pausedQueue.messages.length === 2, 'An idle Send waited behind or resumed paused drafts');
  let finishSteerSave;
  const saveBeforeSteer = api.saveQueue;
  api.saveQueue = async value => {
    await saveBeforeSteer(value);
    if (value.key === freshKey && !finishSteerSave) await new Promise(resolve => { finishSteerSave = resolve; });
  };
  const selectedSteer = steerQueuedMessage(pausedQueue, pausedQueue.messages[1]); await settle();
  check(finishSteerSave && pausedQueue.steering?.dispatching, 'Steer did not reach its first queue save');
  handleNotification({ method: 'turn/completed', params: { threadId: freshThread.id, turn: { id: 'fresh-queue-turn-3', status: 'completed' } } });
  $('prompt').value = 'Send after the selected Steer'; await send();
  check(freshSends.length === 3 && pausedQueue.messages.at(-1).text === 'Send after the selected Steer', 'A new Send overtook a selected Steer while its draft was saving');
  finishSteerSave(); await selectedSteer;
  check(freshSends.length === 4 && freshSends[3].input[0].text === 'Another follow-up' && pausedQueue.messages.map(message => message.text).join() === 'Keep this older paused draft,Send after the selected Steer', 'Steer did not send the selected row first or changed the paused drafts');
  api.saveQueue = saveBeforeSteer;
  api.rpc = freshQueueRpc; state.queues.clear(); savedQueues.clear(); state.active.clear(); $('error').hidden = true;
  results.push('new follow-ups reset stale empty-queue pauses and send once on normal completion, while existing paused drafts still require Retry');

  {
    const previousRpc = api.rpc;
    const thread = { id: 'resume-queue-after-stop', name: 'Resume stopped queue', cwd: '/tmp', status: { type: 'active' } };
    const key = queueKey(thread.id), sends = [];
    const complete = (id, status) => handleNotification({ method: 'turn/completed', params: { threadId: thread.id, turn: { id, status } } });
    let interrupts = 0, failBeforeResponse = false, acknowledge;
    api.rpc = async (method, params) => {
      if (method === 'turn/interrupt') { interrupts++; return {}; }
      if (method === 'thread/list') return { data: [thread], nextCursor: null };
      if (method !== 'turn/start') throw new Error('Unexpected RPC ' + method);
      sends.push(params.input[0].text);
      const id = 'resumed-turn-' + sends.length;
      if (sends.length === 1) await new Promise(resolve => { acknowledge = resolve; });
      if (failBeforeResponse) complete(id, 'failed');
      return { turn: { id, status: 'inProgress' } };
    };
    try {
      setThread(thread); state.owned.add(thread.id); state.active.set(thread.id, 'stopped-turn');
      $('prompt').value = 'First queued draft'; await send();
      $('prompt').value = 'Second queued draft'; await send();
      await stopTurn(); complete('stopped-turn', 'interrupted'); await settle();
      check(interrupts === 1 && !sends.length && savedQueues.get(key)?.paused, 'Stop did not leave both drafts paused');
      $('prompt').value = 'Start a new turn';
      const sending = send(); await settle();
      check(acknowledge, 'The replacement did not reach turn/start');
      await Promise.all([
        runShortcut({ prompt: 'First shortcut', mode: 'send' }),
        runShortcut({ prompt: 'Second shortcut', mode: 'send' })
      ]);
      const expected = ['First queued draft', 'Second queued draft', 'First shortcut', 'Second shortcut'];
      check(savedQueues.get(key)?.paused && savedQueues.get(key).messages.map(message => message.text).join() === expected.join(), 'Shortcuts did not join the paused queue in click order');
      acknowledge(); await sending;
      check(sends.join() === 'Start a new turn' && savedQueues.get(key)?.paused === false, 'A successful manual send did not re-arm the stopped queue');
      for (const [index, text] of expected.entries()) {
        complete('resumed-turn-' + (index + 1), 'completed'); await settle();
        check(sends.length === index + 2 && sends.at(-1) === text, 'The resumed queue did not send exactly one draft in order');
      }
      check(!savedQueues.has(key), 'The resumed queue retained sent drafts');

      $('prompt').value = 'Wait if the replacement fails'; await send();
      await stopTurn(); complete('resumed-turn-' + sends.length, 'interrupted'); await settle();
      failBeforeResponse = true;
      $('prompt').value = 'Replacement that fails early'; await send();
      check(interrupts === 2 && sends.length === expected.length + 2 && savedQueues.get(key)?.paused && savedQueues.get(key).messages.length === 1, 'A failed replacement turn re-enabled the queue after its late acknowledgment');
    } finally {
      api.rpc = previousRpc; state.queues.delete(key); savedQueues.delete(key); state.active.delete(thread.id); $('error').hidden = true;
    }
  }
  results.push('Stop holds queued drafts until a manual send resumes them in order, including shortcuts clicked during the send, and a failed replacement keeps them paused');

  {
    const before = { ...api };
    const beforeDrafts = { ...drafts };
    const beforeOptions = state.options;
    const thread = { id: 'mobile-resume', cwd: '/tmp', status: { type: 'idle' } };
    const options = { mode: 'ssh', host: 'mobile-fixture', port: 22, cwd: '/tmp', sharedServer: true, agents: [{ id: 'codex', name: 'Codex', connected: true }] };
    const beforeConfirm = window.confirm;
    let pendingSend, autosent = 0, storedDraft, lastTurn, earlierTurn;
    const disconnect = () => handleNotification({ method: 'connection/closed', params: { message: 'App backgrounded' } });
    const unconfirmed = Object.assign(new Error('Send was not confirmed. Check the conversation before retrying.'), { sendUnconfirmed: true });
    try {
      api.mobile = true;
      api.saveDraft = (target, patch) => { if (target.threadId === thread.id) storedDraft = { images: [], ...storedDraft, ...patch }; };
      api.autosaveDraft = undefined;
      api.draft = target => target.threadId === thread.id && storedDraft ? structuredClone(storedDraft) : null;
      api.lastDraft = () => ({ target: { kind: 'composer', threadId: thread.id }, draft: storedDraft });
      api.connect = async () => ({ connected: true, options: { ...options } });
      api.pins = async () => [];
      api.rpc = (method, params) => {
        if (method === 'turn/start') return new Promise((_resolve, reject) => { pendingSend = reject; });
        if (method === 'thread/read' || method === 'thread/resume') return Promise.resolve({ thread });
        if (method === 'thread/turns/list') {
          if (earlierTurn && params.itemsView === 'notLoaded') return Promise.resolve(params.cursor ?
            { data: [earlierTurn], nextCursor: null } : { data: [lastTurn], nextCursor: 'previous-page' });
          return Promise.resolve({ data: lastTurn ? [lastTurn] : [], nextCursor: null });
        }
        return Promise.resolve({ data: [], nextCursor: null });
      };
      state.options = options; state.connected = true;
      resetThread(); setThread(thread); state.owned.add(thread.id); renderModels();
      $('model').value = '';
      $('prompt').value = 'Keep the unconfirmed mobile draft';
      const direct = send();
      check(Boolean(pendingSend), 'Mobile test did not reach turn/start');
      const persistedBeforeReply = JSON.stringify(storedDraft);
      check(storedDraft?.sendUnconfirmed && storedDraft.text === $('prompt').value, 'Dispatch started without persisting the pending draft');
      disconnect(); pendingSend(unconfirmed); await direct;
      check($('prompt').value === 'Keep the unconfirmed mobile draft' && storedDraft.text === $('prompt').value, 'Backgrounding erased the unconfirmed mobile draft');
      storedDraft = JSON.parse(persistedBeforeReply);
      await connect(options);
      check($('prompt').value === storedDraft.text && $('error-text').textContent.includes('Send was not confirmed'), 'Reconnect lost the unconfirmed draft or its warning');

      pendingSend = null;
      let confirmations = 0;
      window.confirm = () => { confirmations++; return false; };
      await send();
      check(confirmations === 1 && !pendingSend && storedDraft.sendUnconfirmed, 'Cancelling the uncertain resend changed its delivery state');
      window.confirm = () => true;
      const originalRpc = api.rpc;
      api.rpc = (method, params) => method === 'turn/start' ? Promise.resolve({ turn: { id: 'retried', status: 'completed' } }) : originalRpc(method, params);
      await send();
      check(!storedDraft.sendUnconfirmed && storedDraft.text === '', 'Confirmed retry left an uncertain or sendable draft');
      api.rpc = originalRpc;
      state.active.set(thread.id, 'before-background');
      $('prompt').value = 'Send this follow-up after reconnect';
      await send();
      const queue = state.queues.get(queueKey(thread.id));
      check(queue?.messages.length === 1 && !queue.paused, `Failed to enqueue the mobile follow-up (${$('error-text').textContent}, ${state.thread?.id})`);
      disconnect();
      check(queue?.messages.length === 1 && !queue.paused, 'Backgrounding paused an unattempted follow-up');
      const waitingRpc = api.rpc;
      api.rpc = (method, params) => {
        if (method === 'turn/start') {
          autosent++;
          return Promise.resolve({ turn: { id: 'after-background', status: 'inProgress' } });
        }
        return waitingRpc(method, params);
      };
      earlierTurn = { id: 'before-background', status: 'completed', items: [] };
      for (const status of ['interrupted', 'failed']) {
        lastTurn = { id: 'later-desktop-turn', status, items: [] };
        await connect(options); await settle();
        check(!autosent && queue.paused && savedQueues.get(queue.key)?.paused, 'Reconnect ignored the newer desktop turn: ' + status);
        disconnect(); queue.paused = false;
      }
      lastTurn = { id: 'later-desktop-turn', status: 'completed', items: [] };
      await connect(options); await settle();
      check(autosent === 1 && queue.messages.length === 0, 'Reconnect did not send the unattempted follow-up exactly once');

      earlierTurn = null;
      const autosendRpc = api.rpc;
      $('prompt').value = 'Follow-up waiting for bridge capacity';
      await send();
      disconnect();
      lastTurn = { id: 'after-background', status: 'completed', items: [] };
      pendingSend = null; api.rpc = waitingRpc;
      await connect(options); await settle();
      check(Boolean(pendingSend), 'Queued follow-up did not reach the bridge fixture');
      disconnect(); pendingSend(Object.assign(new Error('Disconnected before dispatch'), { requestNotSent: true }));
      await settle();
      check(!queue.paused && queue.messages.length === 1 && !savedQueues.get(queue.key)?.paused, 'An unsent follow-up was paused on disconnect');
      check(queue.mobileAwaitedTurn === lastTurn.id, 'Losing a bridge slot erased the turn to recheck on the next reconnect');
      api.rpc = autosendRpc;
      await connect(options); await settle();
      check(autosent === 2 && !queue.messages.length, 'The unsent follow-up did not resume exactly once');

      $('prompt').value = 'Follow-up in flight';
      await send();
      state.active.clear();
      pendingSend = null; api.rpc = waitingRpc;
      const sendingQueue = flushQueue(thread.id);
      await settle();
      check(Boolean(pendingSend), 'Mobile queued test did not reach turn/start');
      disconnect(); pendingSend(unconfirmed); await sendingQueue;
      check(queue.paused && queue.messages.length === 1 && savedQueues.get(queue.key)?.paused, 'An unconfirmed follow-up did not stay paused');

      queue.paused = false;
      state.connected = true; state.active.set(thread.id, 'failed-while-away');
      disconnect();
      lastTurn = { id: 'failed-while-away', status: 'failed', items: [] };
      pendingSend = null;
      await connect(options); await settle();
      check(!pendingSend && queue.paused, 'Reconnect sent a follow-up after its preceding turn failed');

      delete queue.mobileAwaitedTurn;
      queue.paused = false;
      let bridgeSignal;
      const waitForBridgeSlot = (method, params, context) => {
        if (method !== 'turn/start') return waitingRpc(method, params);
        bridgeSignal = context.signal;
        return new Promise((_resolve, reject) => bridgeSignal.addEventListener('abort', () => reject(bridgeSignal.reason), { once: true }));
      };
      api.rpc = waitForBridgeSlot;
      const queued = flushQueue(thread.id);
      await settle();
      check(bridgeSignal && !bridgeSignal.aborted, 'Queued send did not supply its bridge cancellation signal');
      handleNotification({ method: 'turn/completed', params: { threadId: thread.id, turn: { id: 'desktop-stopped', status: 'interrupted' } } });
      check(bridgeSignal.aborted, 'Stop left a waiting mobile send eligible for dispatch');
      await queued;
      check(queue.paused && queue.messages.length === 1 && !state.dispatching.has(queue.key), 'Pausing an unsent message lost its draft or kept its dispatch lock');

      queue.paused = false; queue.mobileAwaitedTurn = 'before-stale-read';
      const historyReplies = [];
      let resumed = 0;
      api.rpc = (method, params) => {
        if (method === 'thread/turns/list' && params.itemsView === 'notLoaded') return new Promise(resolve => historyReplies.push(resolve));
        if (method === 'turn/start') { resumed++; return Promise.resolve({ turn: { id: 'resumed-after-stale-read', status: 'inProgress' } }); }
        return waitingRpc(method, params);
      };
      const checking = flushQueue(thread.id);
      await settle();
      check(historyReplies.length === 1, 'Reconnect did not begin checking turn history');
      handleNotification({ method: 'turn/completed', params: { threadId: thread.id, turn: { id: 'desktop-completed', status: 'completed' } } });
      await settle();
      for (const reply of historyReplies) reply({ data: [
        { id: 'desktop-completed', status: 'inProgress' }, { id: 'before-stale-read', status: 'completed' }
      ], nextCursor: null });
      await checking; await settle();
      check(resumed === 1 && !queue.messages.length && state.active.get(thread.id) === 'resumed-after-stale-read', 'Stale history revived a completed turn or blocked its follow-up');

      const resumeRpc = api.rpc;
      for (const withEarlyStatus of [false, true]) {
        const beforeSend = resumed;
        const desktopTurn = { id: 'desktop-running-' + withEarlyStatus, status: 'inProgress' };
        $('prompt').value = 'Wait for the desktop turn to finish';
        await send();
        state.active.clear();
        bridgeSignal = null; api.rpc = waitForBridgeSlot;
        const waitingForSlot = flushQueue(thread.id);
        await settle();
        check(bridgeSignal && !bridgeSignal.aborted, 'Follow-up did not reach the bridge before the desktop turn');
        if (withEarlyStatus) {
          handleNotification({ method: 'thread/status/changed', params: { threadId: thread.id, status: { type: 'active' } } });
          check(bridgeSignal.aborted, 'Active status left a waiting follow-up eligible for dispatch');
          api.rpc = resumeRpc;
          await waitingForSlot; await flushQueue(thread.id);
          check(resumed === beforeSend, 'Follow-up sent before the desktop supplied its turn ID');
        }
        handleNotification({ method: 'turn/started', params: { threadId: thread.id, turn: desktopTurn } });
        check(bridgeSignal.aborted, 'A waiting mobile follow-up could still send during the new desktop turn');
        await waitingForSlot;
        check(!queue.paused && queue.messages.length === 1, 'Deferring until desktop completion lost or paused the follow-up');
        api.rpc = resumeRpc;
        handleNotification({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...desktopTurn, status: 'completed' } } });
        await settle();
        check(resumed === beforeSend + 1 && !queue.messages.length, 'The deferred follow-up did not send once after desktop completion');
      }

      state.active.clear();
      handleNotification({ method: 'thread/status/changed', params: { threadId: thread.id, status: { type: 'active' } } });
      $('prompt').value = 'Queued before the turn ID arrived';
      await send();
      check(resumed === 3 && queue.messages.length === 1, 'Sending during active status skipped the queue');
      lastTurn = { id: 'missing-start', status: 'failed', items: [] };
      api.rpc = (method, params) => method === 'thread/turns/list' ? Promise.resolve({ data: [lastTurn] }) : resumeRpc(method, params);
      handleNotification({ method: 'thread/status/changed', params: { threadId: thread.id, status: { type: 'idle' } } });
      await settle();
      check(queue.paused && resumed === 3, 'Idle status without a turn ID sent after a failed turn');

      const baseline = { id: 'before-unknown-turn', status: 'failed', items: [] };
      for (const scenario of ['no previous turn ID', 'missing history boundary', 'interrupted', 'completed']) {
        const missedStatus = scenario === 'interrupted' ? 'interrupted' : 'completed';
        if (scenario === 'no previous turn ID') observedTurns.delete(queueKey(thread.id));
        else observedTurns.set(queueKey(thread.id), baseline.id);
        queue.paused = false; delete queue.mobileAwaitedTurn;
        handleNotification({ method: 'thread/status/changed', params: { threadId: thread.id, status: { type: 'active' } } });
        disconnect();
        const latest = { id: 'later-' + scenario, status: 'completed', items: [] };
        const older = [{ id: 'missing-id', status: missedStatus }];
        if (scenario !== 'missing history boundary') older.push(baseline);
        api.rpc = (method, params) => {
          if (method === 'thread/turns/list') {
            if (params.itemsView !== 'notLoaded') return Promise.resolve({ data: [latest], nextCursor: null });
            return Promise.resolve(params.cursor
              ? { data: older, nextCursor: null }
              : { data: [latest], nextCursor: 'older' });
          }
          return resumeRpc(method, params);
        };
        await connect(options); await settle();
        if (scenario === 'completed') check(resumed === 4 && !queue.messages.length, 'Completed turns since the last known turn did not release the queue');
        else check(resumed === 3 && queue.paused && queue.messages.length === 1, 'Reconnect released an unsafe follow-up: ' + scenario);
      }

      state.active.clear();
      const posted = [];
      const native = { postMessage: line => posted.push(JSON.parse(line)) };
      const bridge = makeAndroidBridge({ remoteCodexMobile: true, remoteAndroid: native });
      bridge.onNotification(handleNotification);
      const reply = (call, result) => native.onmessage({ data: JSON.stringify({ id: call.id, result }) });
      const reads = Array.from({ length: 12 }, () => bridge.rpc('thread/read', {}));
      api.rpc = (method, params, context) => method === 'turn/start' ? bridge.rpc(method, params, context) : waitingRpc(method, params);
      $('prompt').value = 'Direct message while all bridge slots are busy';
      const directText = $('prompt').value;
      await send(); await settle();
      check(queue.messages[0]?.text === directText && !storedDraft.sendUnconfirmed && !$('prompt').value, 'Busy bridge did not transfer the direct draft to the queue');
      const notify = (method, params) => native.onmessage({ data: JSON.stringify({ notification: { method, params } }) });
      notify('thread/status/changed', { threadId: thread.id, status: { type: 'active' } });
      posted.slice().forEach(call => reply(call, {}));
      await Promise.all(reads); await settle();
      check(posted.length === 12 && queue.messages.length === 1, 'Freeing a slot sent the direct prompt during the desktop turn');
      notify('turn/started', { threadId: thread.id, turn: { id: 'desktop-before-direct', status: 'inProgress' } });
      notify('turn/completed', { threadId: thread.id, turn: { id: 'desktop-before-direct', status: 'completed' } });
      await settle();
      check(posted.length === 13 && posted[12].params.params.input[0].text === directText, 'The direct message did not resume exactly once');
      reply(posted[12], { turn: { id: 'direct-delivered', status: 'completed' } });
      await settle();
      check(!queue.messages.length && !storedDraft.text && posted.length === 13, 'The delivered prompt remained sendable');

      const savedSound = { ...completionSound }, soundEnabled = preferences.completionSound, soundVolume = $('completion-volume').value;
      let chimes = 0;
      completionSound.audio = { pause() {}, play: async () => { chimes++; } };
      preferences.completionSound = true; $('completion-volume').value = '50';
      for (const earlyCompletion of [false, true]) {
        completionSound.lastAt = -Infinity;
        const beforeChimes = chimes;
        const beforePosts = posted.length;
        const busyReads = Array.from({ length: 12 }, () => bridge.rpc('thread/read', {}));
        const message = { draftId: crypto.randomUUID(), thread, machine: accessKey(), access: policy(), images: [], text: 'Mobile retry', input: [{ type: 'text', text: 'Mobile retry' }] };
        const retrying = retryQueue(await enqueueMessage(message, true), message);
        await settle();
        check(posted.length === beforePosts + 12 && state.dispatching.has(queue.key), 'Mobile retry did not wait at the saturated bridge');
        notify('turn/completed', { threadId: thread.id, turn: { id: 'desktop-while-retrying-' + earlyCompletion, status: 'completed' } });
        check(chimes === beforeChimes, 'A desktop turn chimed before the mobile retry had a connection slot');
        posted.slice(beforePosts).forEach(call => reply(call, {}));
        await Promise.all(busyReads); await settle();
        const call = posted.at(-1);
        check(posted.length === beforePosts + 13 && call.params.method === 'turn/start', 'The selected retry did not reach the mobile bridge');
        const turn = { id: 'mobile-retry-' + earlyCompletion, status: 'completed' };
        const complete = () => notify('turn/completed', { threadId: thread.id, turn });
        if (earlyCompletion) complete();
        check(chimes === beforeChimes, 'An unconfirmed retry completion chimed');
        reply(call, { turn: { ...turn, status: 'inProgress' } });
        await retrying;
        if (!earlyCompletion) {
          check(chimes === beforeChimes, 'The retry chime used an unrelated desktop completion');
          complete();
        }
        check(chimes === beforeChimes + 1 && !queue.messages.length, 'The confirmed mobile retry did not chime exactly once');
      }
      Object.assign(completionSound, savedSound); preferences.completionSound = soundEnabled; $('completion-volume').value = soundVolume;

      const shortcuts = [{ id: 'mobile-shortcut', label: 'Review', prompt: 'Original' }];
      const beforeShortcuts = { shortcuts: preferences.shortcuts, shortcutRevision: preferences.shortcutRevision };
      preferences.shortcuts = shortcuts; preferences.shortcutRevision = 4;
      editShortcut(shortcuts[0]);
      $('shortcut-prompt').value = 'Phone edit';
      preferences.shortcuts = [{ ...shortcuts[0], prompt: 'Desktop edit' }]; preferences.shortcutRevision = 5;
      api.savePreferences = async (_patch, base) => {
        check(base === 4, 'Shortcut save used the latest poll revision instead of the editor revision');
        throw new Error('This changed on another device.');
      };
      await $('shortcut-form').onsubmit({ preventDefault() {} });
      check($('shortcut-dialog').open && $('shortcut-prompt').value === 'Phone edit' && !$('shortcut-error').hidden, 'A shortcut conflict discarded the typed edit');
      $('shortcut-dialog').close();
      Object.assign(preferences, beforeShortcuts);
    } finally {
      Object.keys(api).filter(key => !(key in before)).forEach(key => delete api[key]);
      window.confirm = beforeConfirm;
      Object.assign(api, before); Object.assign(drafts, beforeDrafts);
      state.options = beforeOptions; state.connected = true;
      state.queues.clear(); savedQueues.clear(); state.active.clear(); state.owned.clear();
      resetThread(); $('error').hidden = true;
    }
    results.push('Android keeps unconfirmed drafts, resumes unattempted follow-ups, pauses uncertain ones, and retains shortcut edits on conflict');
  }

  const unreadOptions = state.options;
  state.options = { mode: 'ssh', host: 'unread-test-machine', port: 22 };
  const unreadStorage = accessKey() + ':unread'; localStorage.removeItem(unreadStorage); state.unread.clear();
  const unreadA = { id: 'manual-unread-a', name: 'Pinned unread chat', cwd: '/tmp', projectId: 'unread-project' };
  const unreadB = { id: 'manual-unread-b', name: 'Recent unread chat', cwd: '/tmp' };
  projects.data = [{ id: 'unread-project', name: 'Unread project', roots: [{ path: '/tmp' }] }];
  state.threads = [unreadA, unreadB]; state.pinnedIds = new Set([unreadA.id]); state.pinnedThreads = new Map([[unreadA.id, unreadA]]);
  api.rpc = async (method, params) => method === 'thread/read' ? { thread: params.threadId === unreadA.id ? unreadA : unreadB } : { data: [], nextCursor: null };
  await openThread(unreadB);
  const unreadRow = id => $('threads').querySelector(`[data-thread-id="${id}"]`);
  showThreadMenu(unreadA, 100, 100); $('mark-unread').click();
  check(state.thread.id === unreadB.id && unreadRow(unreadA.id).classList.contains('unread') && unreadRow(unreadA.id).querySelector('.thread-state.unread'), 'Marking a context-menu chat opened it or missed its pinned/project row');
  check(Number(getComputedStyle(unreadRow(unreadA.id).querySelector('strong')).fontWeight) >= 600, 'Unread title is not bold');
  check(savedPreferences.conversationStates[accessKey()].unread[0] === unreadA.id, 'Unread marker was not saved');
  state.unread.clear(); restoreUnread(); renderThreadIndicators();
  check(unreadRow(unreadA.id).classList.contains('unread'), 'Unread marker did not survive a state reload');
  showThreadMenu(unreadA, 100, 100); check($('mark-unread').disabled && $('unread-shortcut').textContent, 'Unread menu state or shortcut label is missing');
  const unreadKey = options => new KeyboardEvent('keydown', { key: 'u', shiftKey: true, bubbles: true, cancelable: true, ...options });
  const ctrlUnread = unreadKey({ ctrlKey: true }); document.dispatchEvent(ctrlUnread);
  check(ctrlUnread.defaultPrevented && state.unread.has(queueKey(unreadB.id)), 'Ctrl+Shift+U did not mark the selected chat');
  setUnread(unreadB.id, false);
  $('rename-dialog').showModal(); document.dispatchEvent(unreadKey({ metaKey: true }));
  check(!state.unread.has(queueKey(unreadB.id)), 'Unread shortcut ran inside a modal editor');
  $('rename-dialog').close(); await settle();
  const metaUnread = unreadKey({ metaKey: true, key: 'U' }); document.dispatchEvent(metaUnread);
  check(metaUnread.defaultPrevented && state.unread.has(queueKey(unreadB.id)), 'Cmd+Shift+U did not mark the selected chat');
  setUnread(unreadB.id, false); document.dispatchEvent(unreadKey({ ctrlKey: true, shiftKey: false }));
  check(!state.unread.has(queueKey(unreadB.id)), 'Ctrl+U incorrectly marked a chat');
  results.push('right-click unread works in projects and pins, persists across reloads, and Cmd/Ctrl+Shift+U targets the selected chat outside dialogs');

  await unreadRow(unreadB.id).onclick();
  check(document.activeElement === unreadRow(unreadB.id), 'Clicking a conversation lost sidebar focus during history loading');
  const plainUnread = () => new KeyboardEvent('keydown', { key: 'u', bubbles: true, cancelable: true });
  const sidebarUnread = plainUnread(); document.activeElement.dispatchEvent(sidebarUnread);
  check(sidebarUnread.defaultPrevented && state.unread.has(queueKey(unreadB.id)) && savedPreferences.conversationStates[accessKey()].unread.includes(unreadB.id), 'U did not mark the clicked conversation unread and save its state');
  setUnread(unreadB.id, false); renderThreads();
  check(document.activeElement === unreadRow(unreadB.id), 'Refreshing the conversation list lost its keyboard focus');
  const refreshedUnread = plainUnread(); document.activeElement.dispatchEvent(refreshedUnread);
  check(refreshedUnread.defaultPrevented && state.unread.has(queueKey(unreadB.id)), 'U stopped working after a list refresh');
  setUnread(unreadB.id, false);
  for (const input of [$('prompt'), $('search'), $('model')]) {
    input.focus(); const typingUnread = plainUnread(); input.dispatchEvent(typingUnread);
    check(!typingUnread.defaultPrevented && !state.unread.has(queueKey(unreadB.id)), 'U intercepted typing or selection outside the conversation list');
  }
  const editableUnread = document.createElement('div'); editableUnread.contentEditable = 'true'; editableUnread.tabIndex = 0; $('messages').append(editableUnread); editableUnread.focus();
  const editorUnread = plainUnread(); editableUnread.dispatchEvent(editorUnread);
  check(!editorUnread.defaultPrevented && !state.unread.has(queueKey(unreadB.id)), 'U intercepted text in a rich editor'); editableUnread.remove();
  $('search').focus(); renderThreads(); check(document.activeElement === $('search'), 'List refresh stole focus from search');
  unreadRow(unreadB.id).focus();
  const composedUnread = new KeyboardEvent('keydown', { key: 'u', isComposing: true, bubbles: true, cancelable: true }); document.activeElement.dispatchEvent(composedUnread);
  check(!composedUnread.defaultPrevented && !state.unread.has(queueKey(unreadB.id)), 'U intercepted an input method composition');
  resetThread();
  const sidebarRpc = api.rpc; let finishSidebarRead;
  api.rpc = (method, params) => method === 'thread/read' ? new Promise(resolve => { finishSidebarRead = () => resolve({ thread: unreadB }); }) : sidebarRpc(method, params);
  const sidebarRead = unreadRow(unreadB.id).onclick({ detail: 1 }); $('search').focus(); finishSidebarRead(); await sidebarRead;
  check(document.activeElement === $('search'), 'Finishing a history load stole focus after the user moved to search');
  api.rpc = sidebarRpc;
  results.push('plain U marks the clicked sidebar conversation unread across list refreshes, preserves typing and editor keys, and never steals focus after asynchronous reads');
  {
    const previousRpc = api.rpc, focusDescriptor = Object.getOwnPropertyDescriptor(document, 'hasFocus'), hiddenDescriptor = Object.getOwnPropertyDescriptor(document, 'hidden');
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => true });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    try {
      for (const pendingMethod of ['thread/read', 'thread/turns/list']) {
        setUnread(unreadB.id, false);
        let finishLoad, released = false;
        api.rpc = (method) => {
          const result = method === 'thread/read' ? { thread: unreadB } : { data: [], nextCursor: null };
          return method === pendingMethod && !released ? new Promise(resolve => { finishLoad = () => { released = true; resolve(result); }; }) : Promise.resolve(result);
        };
        const loading = openThread(unreadB); await settle();
        check(state.loading && Boolean(finishLoad), 'The unread regression did not hold conversation loading');
        showThreadMenu(unreadB, 100, 100); check(!$('mark-unread').disabled, 'Right-click unread was disabled for a loading conversation'); $('thread-menu').hidden = true;
        unreadRow(unreadB.id).focus();
        const key = pendingMethod === 'thread/read' ? unreadKey({ ctrlKey: true }) : plainUnread();
        document.activeElement.dispatchEvent(key);
        check(key.defaultPrevented && state.unread.has(queueKey(unreadB.id)) && savedPreferences.conversationStates[accessKey()].unread.includes(unreadB.id), 'Unread during loading was ignored or not persisted immediately');
        finishLoad(); await loading; await settle();
        $('timeline').dispatchEvent(new Event('scroll'));
        check(state.unread.has(queueKey(unreadB.id)) && savedPreferences.conversationStates[accessKey()].unread.includes(unreadB.id), 'Finishing the history load or its automatic scroll erased the manual unread mark');
        handleNotification({ method: 'turn/completed', params: { threadId: unreadB.id, turn: { id: 'manual-unread-during-' + pendingMethod, status: 'completed' } } }); await settle();
        check(state.unread.has(queueKey(unreadB.id)), 'A completion event erased unread marked during loading');
        scrollToBottom(true); $('timeline').dispatchEvent(new Event('pointerdown'));
        check(!state.unread.has(queueKey(unreadB.id)), 'Reading the loaded conversation could not clear its manual unread mark');
        markUnread(unreadB); await openThread(unreadB);
        check(!state.unread.has(queueKey(unreadB.id)), 'Reopening the conversation kept an old loading-selection unread guard');
      }
      let rejectRead;
      api.rpc = () => new Promise((_resolve, reject) => { rejectRead = reject; });
      const failed = openThread(unreadB).catch(error => error); unreadRow(unreadB.id).focus();
      document.activeElement.dispatchEvent(plainUnread()); rejectRead(new Error('Delayed history failure'));
      check((await failed).message === 'Delayed history failure' && state.unread.has(queueKey(unreadB.id)), 'A failed load lost the unread mark set while it was pending');
    } finally {
      api.rpc = previousRpc;
      if (focusDescriptor) Object.defineProperty(document, 'hasFocus', focusDescriptor); else delete document.hasFocus;
      if (hiddenDescriptor) Object.defineProperty(document, 'hidden', hiddenDescriptor); else delete document.hidden;
      setUnread(unreadB.id, false);
    }
    results.push('U and right-click unread work before metadata or turns finish loading, persist immediately, survive completion/automatic scroll/load failures, and clear on real reading or reopening');
  }


  state.options = { mode: 'ssh', host: 'other-unread-machine', port: 22 }; const otherUnreadStorage = accessKey() + ':unread'; localStorage.removeItem(otherUnreadStorage);
  restoreUnread(); renderThreadIndicators(); check(!unreadRow(unreadA.id).classList.contains('unread'), 'Unread marker crossed machines');
  setUnread(unreadB.id, true);
  state.options = { mode: 'ssh', host: 'unread-test-machine', port: 22 }; restoreUnread(); renderThreadIndicators();
  check(state.unread.has(queueKey(unreadA.id)) && !state.unread.has(queueKey(unreadB.id)), 'Restoring one machine used another machine’s unread state');
  const unreadRpc = api.rpc;
  api.rpc = async () => { throw new Error('History unavailable'); };
  let unreadLoadFailed = false; try { await openThread(unreadA); } catch { unreadLoadFailed = true; }
  check(unreadLoadFailed && state.unread.has(queueKey(unreadA.id)), 'Failed history load cleared an unread marker');
  api.rpc = unreadRpc; await openThread(unreadA);
  check(!state.unread.has(queueKey(unreadA.id)) && !savedPreferences.conversationStates[accessKey()].unread.includes(unreadA.id), 'Opening a chat did not clear its saved unread marker');
  markUnread(unreadA); state.active.set(unreadA.id, 'unread-working-turn'); renderThreadIndicators();
  check(unreadRow(unreadA.id).classList.contains('unread') && unreadRow(unreadA.id).querySelector('.thread-state.working'), 'Unread marking hid the active spinner');
  state.active.delete(unreadA.id); renderThreadIndicators();
  check(unreadRow(unreadA.id).querySelector('.thread-state.unread'), 'Unread dot was lost when work stopped');
  setUnread(unreadA.id, false); state.loading = true; markUnread(unreadA); state.loading = false;
  check(state.unread.has(queueKey(unreadA.id)), 'The selected loading conversation could not be marked unread');
  setUnread(unreadA.id, false);
  const writeMarkers = api.saveConversationState;
  try {
    api.saveConversationState = () => { throw new Error('Storage full'); };
    check(!setUnread(unreadA.id, true) && !state.unread.has(queueKey(unreadA.id)), 'Failed persistence incorrectly marked a chat as unread');
  } finally { api.saveConversationState = writeMarkers; }
  $('error').hidden = true; localStorage.removeItem(unreadStorage); localStorage.removeItem(otherUnreadStorage);
  state.unread.clear(); state.options = unreadOptions; projects.data = []; state.pinnedIds.clear(); state.pinnedThreads.clear();
  results.push('unread markers stay separate per machine, clear only after successful reads, coexist with working status, and handle storage failures');
  state.options = { mode: 'ssh', host: 'restart-marker-test', port: 22 };
  const restartStorage = accessKey() + ':unread';
  localStorage.setItem(restartStorage, JSON.stringify(['legacy-unread']));
  restoreUnread();
  check(state.unread.has(queueKey('legacy-unread')) && savedPreferences.conversationStates[accessKey()].unread.includes('legacy-unread'), 'Existing unread markers did not migrate from browser storage');
  setUnread('manual-after-restart', true); setCompletion('completed-after-restart', 'completed'); setCompletion('failed-after-restart', 'failed');
  localStorage.removeItem(restartStorage); state.unread.clear(); state.completions.clear(); preferences.conversationStates = {};
  Object.assign(preferences, await api.preferences()); restoreUnread();
  check(state.unread.has(queueKey('legacy-unread')) && state.unread.has(queueKey('manual-after-restart')) && state.completions.get(queueKey('completed-after-restart')) === 'completed' && state.completions.get(queueKey('failed-after-restart')) === 'failed', 'Restart lost unread/completion markers when browser storage was empty');
  setUnread('legacy-unread', false); setCompletion('completed-after-restart');
  state.unread.clear(); state.completions.clear(); Object.assign(preferences, await api.preferences()); restoreUnread();
  check(!state.unread.has(queueKey('legacy-unread')) && !state.completions.has(queueKey('completed-after-restart')) && state.unread.has(queueKey('manual-after-restart')) && state.completions.has(queueKey('failed-after-restart')), 'Acknowledged markers returned or unread markers vanished after another restart');
  state.options = unreadOptions; restoreUnread();
  check(!state.unread.has(queueKey('manual-after-restart')) && !state.completions.has(queueKey('failed-after-restart')), 'Persisted conversation markers crossed machines');
  results.push('manual unread and completed/failed reply markers survive restarts independently of browser storage, migrate legacy markers, and preserve acknowledgements and machine isolation');
  resetThread(); state.active.clear(); state.queues.clear(); state.owned.clear(); state.pinnedIds.clear(); state.pinnedThreads.clear();
  state.options = { mode: 'local' }; state.connected = true; projects.data = [rapidProject, memeProject]; projects.collapsed.clear();
  const draggedChat = { id: 'drag-project-chat', name: 'Drag this conversation', cwd: '/original-folder', projectId: null };
  const dragCalls = [];
  state.threads = [draggedChat];
  state.active.set(draggedChat.id, 'drag-working-turn');
  const selectedBeforeDrag = state.thread;
  api.rpc = async (method, params) => {
    dragCalls.push({ method, params });
    if (method === 'thread/metadata/update') { draggedChat.projectId = params.projectId || null; return {}; }
    if (method === 'thread/list') return { data: params.projectId === draggedChat.projectId ? [draggedChat] : [], nextCursor: null };
    return { data: [], nextCursor: null };
  };
  const dragRow = () => $('threads').querySelector('[data-thread-id="drag-project-chat"]');
  const dragGroup = id => $('threads').querySelector(`[data-project-id="${id}"]`);
  const beginDrag = () => {
    const dataTransfer = new DataTransfer();
    dragRow().dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
    return dataTransfer;
  };
  const dropChat = async (target, dataTransfer) => {
    const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }); target.dispatchEvent(over);
    check(over.defaultPrevented && target.classList.contains('drop-target'), 'Valid project drop did not show its target');
    await target.ondrop(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  };
  renderThreads();
  check(dragRow().draggable, 'Conversation row cannot be dragged');
  await dropChat(dragGroup(rapidProject.id), beginDrag());
  check(draggedChat.projectId === rapidProject.id && dragGroup(rapidProject.id).contains(dragRow()), 'Dragging from Other did not put the conversation in its project');
  check($('threads').querySelector('.other-conversations'), 'Empty Other conversations no longer provides a drop target');
  projects.collapsed.add(memeProject.id); renderThreads();
  await dropChat(dragGroup(memeProject.id), beginDrag());
  check(draggedChat.projectId === memeProject.id && !projects.collapsed.has(memeProject.id), 'Dragging into a collapsed project did not move and reveal the conversation');
  await dropChat($('threads').querySelector('.other-conversations'), beginDrag());
  check(draggedChat.projectId === null && $('threads').querySelector('.other-conversations').contains(dragRow()), 'Dragging back to Other did not clear project membership');
  check(state.thread === selectedBeforeDrag && dragRow().querySelector('.thread-state.working'), 'Dragging opened another conversation or lost its working status');
  check(draggedChat.cwd === '/original-folder' && !dragCalls.some(call => ['thread/resume', 'turn/start', 'turn/steer'].includes(call.method)), 'Dragging changed the working folder or acquired a writer');
  results.push('drag/drop moves conversations from Other into projects, between collapsed projects, and back to empty Other without changing folders or writers');

  $('search').value = 'Drag this conversation'; renderThreads();
  check(dragGroup(memeProject.id).hidden, 'An unmatched project should start hidden during search');
  const searchedDrag = beginDrag();
  check(!dragGroup(memeProject.id).hidden, 'Dragging a search result did not reveal other project destinations');
  await dropChat(dragGroup(memeProject.id), searchedDrag);
  const beforeNoops = dragCalls.filter(call => call.method === 'thread/metadata/update').length;
  const sameProject = beginDrag();
  await dragGroup(memeProject.id).ondrop(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: sameProject })); clearThreadDrag();
  const externalDrag = new DataTransfer(); externalDrag.setData('text/plain', draggedChat.id);
  await dragGroup(rapidProject.id).ondrop(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: externalDrag }));
  const staleDrag = beginDrag(); const dragOptions = state.options; state.options = { mode: 'ssh', host: 'another-drag-machine', port: 22 };
  await dragGroup(rapidProject.id).ondrop(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: staleDrag }));
  state.options = dragOptions; clearThreadDrag();
  check(dragCalls.filter(call => call.method === 'thread/metadata/update').length === beforeNoops, 'Same-project, external, or stale-machine drags changed membership');
  api.rpc = async method => { if (method === 'thread/metadata/update') throw new Error('Move denied'); return { data: [], nextCursor: null }; };
  await dropChat(dragGroup(rapidProject.id), beginDrag());
  check(draggedChat.projectId === memeProject.id && dragGroup(memeProject.id).contains(dragRow()) && !$('error').hidden && !threadDrag.source && !threadDrag.pending.size && !$('threads').querySelector('.drop-target'), 'A failed drop lost the conversation or retained drag state');
  const outsideDrop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: beginDrag() });
  $('prompt').dispatchEvent(outsideDrop);
  check(outsideDrop.defaultPrevented && !threadDrag.source, 'Dropping a conversation on the composer inserted drag text or left a stale drag');
  $('search').value = ''; $('error').hidden = true; projects.data = []; projects.collapsed.clear(); state.threads = []; state.active.clear();
  results.push('dragging search results reveals destinations; external/stale/no-op drags are ignored and failed moves preserve the original conversation');
  resetThread(); state.options = { mode: 'ssh', host: 'thread-order-test', port: 22 }; state.connected = true;
  projects.data = [rapidProject, memeProject]; projects.expanded.add(rapidProject.id);
  const orderedChats = ['a', 'b', 'c', 'd', 'pin-a', 'pin-b'].map(id => ({ id: 'order-' + id, name: 'Chat ' + id, projectId: rapidProject.id, cwd: '/original-workspace', createdAt: 100 }));
  state.threads = [...orderedChats]; state.pinnedIds = new Set(['order-pin-a', 'order-pin-b']);
  state.pinnedThreads = new Map(orderedChats.filter(thread => state.pinnedIds.has(thread.id)).map(thread => [thread.id, thread]));
  state.thread = orderedChats[1]; $('prompt').value = 'Keep my draft while sorting'; state.active.set('order-c', 'order-running'); setUnread('order-d', true);
  let orderRpcCalls = 0;
  api.rpc = async () => { orderRpcCalls++; return { data: [], nextCursor: null }; };
  const orderIds = () => [...$('threads').querySelectorAll('[data-project-id="project-rapidcode"] .thread')].map(button => button.dataset.threadId);
  const orderRow = id => $('threads').querySelector('[data-thread-id="' + id + '"]').closest('.thread-row');
  const orderDrag = id => {
    const dataTransfer = new DataTransfer();
    orderRow(id).querySelector('.thread').dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
    return dataTransfer;
  };
  const orderDrop = async (sourceId, targetId, after = false) => {
    const dataTransfer = orderDrag(sourceId); const target = orderRow(targetId); const rect = target.getBoundingClientRect();
    const clientY = rect.top + rect.height * (after ? 0.75 : 0.25);
    const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer, clientY }); target.dispatchEvent(over);
    check(over.defaultPrevented && target.classList.contains(after ? 'drop-after' : 'drop-before'), 'Conversation reorder did not show its insertion line');
    await target.ondrop(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer, clientY }));
  };
  renderThreads();
  {
    const source = orderRow('order-c').querySelector('.thread');
    const transfer = orderDrag('order-c');
    const over = (row, position) => {
      const rect = row.getBoundingClientRect();
      row.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, clientY: rect.top + rect.height * position }));
    };
    const first = orderRow('order-a'), second = orderRow('order-b');
    const observer = new MutationObserver(() => {});
    observer.observe(first, { attributes: true, attributeFilter: ['class'] });
    over(first, 0.25);
    check(observer.takeRecords().length === 1 && first.classList.contains('drop-before'), 'Drag did not set the first drop marker');
    over(first, 0.25);
    check(!observer.takeRecords().length, 'Holding the same drag position rewrote the drop marker');
    observer.disconnect();
    over(second, 0.75);
    check(!first.classList.contains('drop-before') && second.classList.contains('drop-after') && $('threads').querySelectorAll('.drop-before,.drop-after').length === 1, 'Moving to a new drop target left a second marker behind');
    state.active.set('order-a', 'started-first'); state.active.set('order-b', 'started-second');
    renderThreadIndicators();
    check(!first.querySelector('.working') && !second.querySelector('.working'), 'A full status refresh ran during the drag');
    updateBusy('order-a');
    check(first.querySelector('.working') && !second.querySelector('.working'), 'A status update during drag touched unrelated rows');
    const incoming = { ...orderedChats[0], id: 'arrived-during-drag' };
    state.threads.push(incoming); renderThreads();
    check(source.isConnected && second.isConnected && !orderIds().includes(incoming.id), 'A refresh replaced the rows during the active drag');
    source.dispatchEvent(new DragEvent('dragend', { bubbles: true }));
    await settle();
    check(source.isConnected && orderIds().includes(incoming.id) && orderRow('order-b').querySelector('.working') && !$('threads').querySelector('.drop-before,.drop-after'), 'Ending the drag did not render deferred rows and status, or clear the marker');
    state.active.delete('order-a'); state.active.delete('order-b');
    state.threads.pop(); renderThreads();

    const staleTargetDrag = orderDrag('order-c');
    const staleTarget = orderRow('order-a');
    const clientY = staleTarget.getBoundingClientRect().top;
    state.threads = state.threads.map(thread => thread.id === 'order-a' ? { ...thread, projectId: memeProject.id } : thread);
    renderThreads();
    await staleTarget.ondrop(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: staleTargetDrag, clientY }));
    check(!threadDrag.source && !preferences.threadOrders[accessKey()]?.[rapidProject.id], 'Dropping on a stale row reordered a conversation that left the project');
    state.threads = [...orderedChats]; renderThreads();
  }
  const movedRow = orderRow('order-c'), movedButton = movedRow.querySelector('.thread');
  const unrelatedProject = $('threads').querySelector(`[data-project-id="${memeProject.id}"]`);
  movedButton.focus({ preventScroll: true });
  await orderDrop('order-c', 'order-a');
  check(orderIds().join() === 'order-pin-a,order-pin-b,order-c,order-a,order-b,order-d', 'Dragging above a conversation did not reorder inside the project');
  check(movedRow === orderRow('order-c') && document.activeElement === movedButton && unrelatedProject.isConnected, 'Reordering rebuilt rows or lost focus');
  await orderDrop('order-a', 'order-d', true);
  check(orderIds().join() === 'order-pin-a,order-pin-b,order-c,order-b,order-d,order-a', 'Dragging below a conversation did not reorder inside the project');
  await orderDrop('order-pin-b', 'order-pin-a');
  check(orderIds().slice(0, 2).join() === 'order-pin-b,order-pin-a', 'Pinned conversations could not be reordered within their group');
  check(state.thread.id === 'order-b' && $('prompt').value === 'Keep my draft while sorting' && state.active.get('order-c') === 'order-running' && state.unread.has(queueKey('order-d')) && orderRpcCalls === 0, 'Sorting changed the open draft, activity, unread state, or native membership');
  preferences.threadOrders = {}; Object.assign(preferences, await api.preferences());
  state.threads.reverse(); renderThreads();
  check(orderIds().join() === 'order-pin-b,order-pin-a,order-c,order-b,order-d,order-a', 'Saved order was lost after restart or a native list refresh');
  const searchOrder = [...preferences.threadOrders[accessKey()][rapidProject.id]];
  $('search').value = 'Chat a'; renderThreads();
  check(orderIds().join() === 'order-a', 'Search did not filter custom-sorted conversations');
  $('search').value = ''; renderThreads();
  check(preferences.threadOrders[accessKey()][rapidProject.id].join() === searchOrder.join(), 'Search changed the saved order');
  const orderSave = api.savePreferences;
  api.savePreferences = async () => { throw new Error('Order save failed'); };
  await orderDrop('order-a', 'order-c');
  check(orderIds().join() === 'order-pin-b,order-pin-a,order-c,order-b,order-d,order-a' && $('error-text').textContent.includes('Order save failed') && !threadDrag.orderPending.size, 'Failed reorder changed the saved order or retained a pending drag');
  {
    const other = { ...orderedChats[0], id: 'other-project-drag', projectId: memeProject.id };
    const incoming = { ...orderedChats[0], id: 'order-incoming', createdAt: 101 };
    state.threads.push(other); renderThreads();
    const restoredIds = orderIds(); restoredIds.splice(2, 0, incoming.id);
    let rejectOrder;
    api.savePreferences = () => new Promise((_resolve, reject) => { rejectOrder = reject; });
    const failedDrop = orderDrop('order-a', 'order-c');
    check(orderRow('order-a').nextElementSibling === orderRow('order-c'), 'The pending drop did not move before saving');
    state.threads.unshift(incoming); renderThreads();
    const otherButton = orderRow(other.id).querySelector('.thread');
    orderDrag(other.id);
    rejectOrder(new Error('Order save failed during another drag'));
    await failedDrop;
    check(orderIds().join() === restoredIds.join() && threadDrag.source?.button === otherButton && otherButton.isConnected, 'Failed reorder did not restore the refreshed project while leaving the other drag active');
    clearThreadDrag();
    state.threads = state.threads.filter(thread => thread !== other && thread !== incoming);
    renderThreads();
  }
  api.savePreferences = orderSave;
  const pinnedBoundaryDrag = orderDrag('order-a');
  const pinnedBoundaryEvent = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: pinnedBoundaryDrag }); orderRow('order-pin-a').dispatchEvent(pinnedBoundaryEvent);
  check(!pinnedBoundaryEvent.defaultPrevented, 'Reordering silently changed pinned status'); clearThreadDrag();
  const orderExternal = new DataTransfer(); orderExternal.setData('text/plain', 'order-a');
  await orderRow('order-c').ondrop(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: orderExternal }));
  const savedOrderMachine = state.options; const staleOrderDrag = orderDrag('order-a');
  state.options = { mode: 'ssh', host: 'other-thread-order-machine', port: 22 };
  await orderRow('order-c').ondrop(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: staleOrderDrag })); clearThreadDrag();
  renderThreads(); check(orderIds().slice(0, 2).join() === 'order-pin-a,order-pin-b', 'Saved order crossed machines');
  state.options = savedOrderMachine; renderThreads();
  check(orderIds().join() === 'order-pin-b,order-pin-a,order-c,order-b,order-d,order-a', 'An external or stale drag changed the saved order');
  state.threads.unshift({ id: 'order-new', name: 'New chat', projectId: rapidProject.id, cwd: '/new', createdAt: 200 }); renderThreads();
  check(orderIds()[2] === 'order-new', 'New conversations disappeared below the custom order');
  state.threads.push({ id: 'order-older-page', name: 'Older page', projectId: rapidProject.id, cwd: '/old', createdAt: 50 }); renderThreads();
  check(orderIds().at(-1) === 'order-older-page', 'Loading older conversations moved them ahead of the custom order');
  state.threads = [orderedChats[0], ...state.threads.filter(thread => thread.id !== orderedChats[0].id)]; renderThreads();
  check(orderIds()[2] === 'order-new' && orderIds().at(-1) === 'order-older-page', 'Activity in an older saved chat buried the new conversation after refreshing the list');
  state.threads.find(thread => thread.id === 'order-new').createdAt = 100; renderThreads();
  check(orderIds()[2] === 'order-new', 'Second-resolution creation times buried a new conversation created alongside a saved chat');
  state.threads.find(thread => thread.id === 'order-new').createdAt = 200;
  $('search').value = 'Chat '; renderThreads();
  await orderDrop('order-a', 'order-c');
  $('search').value = ''; renderThreads();
  check(orderIds().join() === 'order-pin-b,order-pin-a,order-new,order-a,order-c,order-b,order-d,order-older-page', 'Reordering search results lost hidden or paginated conversations');
  let finishOrder;
  api.savePreferences = patch => new Promise(resolve => { finishOrder = async () => resolve(await orderSave(patch)); });
  const delayedOrder = reorderThread(orderedChats[0], orderedChats[3], true);
  check(threadDrag.orderPending.size === 1 && !orderRow('order-a').querySelector('.thread').draggable, 'Pending order save allowed a conflicting drag');
  const expectedOrder = 'order-pin-b,order-pin-a,order-new,order-c,order-b,order-d,order-a,order-older-page';
  check(orderIds().join() === expectedOrder, 'The reordered row did not move until the save finished');
  state.options = { ...savedOrderMachine };
  renderThreads();
  check(orderIds().join() === expectedOrder && !orderRow('order-a').querySelector('.thread').draggable, 'Background refresh undid the pending order or unlocked its drag');
  await finishOrder(); await delayedOrder;
  check(!threadDrag.orderPending.size && orderRow('order-a').querySelector('.thread').draggable && orderIds().join() === expectedOrder, 'Reconnect left sorting disabled or lost a completed order save');
  api.savePreferences = orderSave;
  state.active.clear(); setUnread('order-d', false); state.pinnedIds.clear(); state.pinnedThreads.clear(); projects.expanded.clear(); $('error').hidden = true;
  results.push('conversations reorder above/below within projects and pin groups, persist across restarts and refreshes, preserve drafts/activity/unread, and reject unsafe or failed drops');
  resetThread(); state.threads = []; state.threadQuery = null; state.options = { mode: 'local' }; state.connected = true;
  const refreshProject = { id: 'rename-refresh-project', name: 'Refresh project', roots: [{ path: '/refresh' }] };
  projects.data = [refreshProject]; projects.expanded.add(refreshProject.id);
  const refreshChats = Array.from({ length: 120 }, (_, index) => ({ id: `refresh-${index}`, name: `Chat ${index}`, projectId: refreshProject.id, cwd: '/refresh', createdAt: 200 - index }));
  const tableSearch = '| Error Type | Occurrences | Can Fix? | Notes';
  let resolveSupersededSearch, resolveTableSearch, resolveTitleSearch, resolveSearchPin, resolveBeforeMove;
  let serverChats = [...refreshChats]; const refreshCalls = [];
  api.rpc = async (method, params, context) => {
    refreshCalls.push({ method, params, context });
    if (method === 'thread/name/set') { serverChats.find(thread => thread.id === params.threadId).name = params.name; return {}; }
    if (method === 'thread/list') {
      if (params.searchTerm === 'slow-search') return new Promise(resolve => { resolveSupersededSearch = resolve; });
      if (params.searchTerm === 'Mac-runners health') return new Promise(resolve => { resolveTitleSearch = resolve; });
      if (params.searchTerm === 'failed-search') throw new Error('Search unavailable');
      if (params.searchTerm === tableSearch && !Object.hasOwn(params, 'projectId')) {
        if (params.cursor) return { data: [structuredClone(refreshChats[81])], nextCursor: null };
        return new Promise(resolve => { resolveTableSearch = resolve; });
      }
      if (params.searchTerm === 'moved-search') {
        if (!resolveBeforeMove) return new Promise(resolve => { resolveBeforeMove = resolve; });
        return { data: [{ ...refreshChats[80], projectId: 'search-destination' }], nextCursor: null };
      }
      if (params.projectId !== refreshProject.id) return { data: [], nextCursor: null };
      const matches = serverChats.filter(thread => !params.searchTerm || thread.name.includes(params.searchTerm));
      const start = Number(params.cursor || 0); const end = start + params.limit;
      return { data: structuredClone(matches.slice(start, end)), nextCursor: end < matches.length ? String(end) : null };
    }
    if (method === 'thread/read' && params.threadId === 'delayed-search-pin') return new Promise(resolve => { resolveSearchPin = resolve; });
    return {};
  };
  await loadThreads(); await loadThreads(true, refreshProject.id);
  state.thread = state.threads.find(thread => thread.id === 'refresh-40'); state.contextThread = state.thread;
  openRename(); $('conversation-name').value = 'Mac-runners health'; await $('rename-form').onsubmit({ preventDefault() {} });
  await loadThreads();
  const refreshRow = id => $('threads').querySelector(`[data-thread-id="${id}"]`);
  check(state.threads.length === 60 && refreshRow('refresh-40')?.textContent.includes('Mac-runners health') && refreshRow('refresh-59'), 'Renaming or refreshing discarded a previously loaded conversation page');
  check(projects.cursors.get(refreshProject.id) === '60', 'Refresh left the next-page cursor at the first page');
  state.active.set('refresh-25', 'keep-running');
  serverChats = serverChats.filter(thread => !['refresh-40', 'refresh-25', 'refresh-50'].includes(thread.id));
  await loadThreads();
  check(refreshRow('refresh-40') && refreshRow('refresh-25')?.querySelector('.thread-state.working') && !refreshRow('refresh-50'), 'A partial server list hid an open/running chat or retained an ordinary removed chat');
  check(state.threads.findIndex(thread => thread.id === 'refresh-40') === 40, 'An omitted conversation jumped down the list instead of keeping its position');
  check(diagnostics.some(entry => entry.event === 'threads.refresh-retained' && entry.details.threadId === 'refresh-40'), 'Retaining an omitted conversation was not logged');
  const repeatedRefreshStart = refreshCalls.length; await loadThreads();
  check(refreshCalls.slice(repeatedRefreshStart).filter(call => call.params.projectId === refreshProject.id).length === 2, 'Retaining omitted chats caused refreshes to keep loading extra pages');
  const typeSearch = value => { $('search').value = value; $('search').dispatchEvent(new Event('input')); };
  const searchProgress = $('search-progress');
  const beforeSearch = refreshCalls.length;
  typeSearch('Mac-runners health');
  check(!searchProgress.hidden && refreshRow('refresh-40') && !refreshRow('refresh-0') && refreshCalls.length === beforeSearch, 'Cached title matches did not appear before the search request');
  const titleLoading = loadThreads();
  const searchPreview = refreshCalls.at(-1).context.searchPreview;
  const remoteTitle = { id: 'new-title-match', name: 'Mac-runners health follow-up', projectId: refreshProject.id };
  handleNotification({ method: 'thread/search/titles', params: { searchPreview, threads: [remoteTitle, refreshChats[0]] } });
  check(!searchProgress.hidden && refreshRow(remoteTitle.id) && !refreshRow('refresh-0'), 'Remote title matches waited for the body search or showed an unrelated title');
  const previewRow = refreshRow(remoteTitle.id);
  handleNotification({ method: 'thread/search/titles', params: { searchPreview, threads: [structuredClone(remoteTitle)] } });
  check(refreshRow(remoteTitle.id) === previewRow, 'Identical title previews rebuilt the sidebar');
  resolveTitleSearch({ data: [refreshChats[80], structuredClone(refreshChats[40])], nextCursor: null });
  await titleLoading;
  const visibleSearchIds = [...$('threads').querySelectorAll('.thread')].map(row => row.dataset.threadId);
  check(searchProgress.hidden && visibleSearchIds.join() === 'refresh-40,new-title-match,refresh-80', 'Body results replaced, duplicated, or preceded title matches');
  const beforeCrossMatchDrop = preferences.threadOrders[accessKey()]?.[refreshProject.id];
  for (const [source, target] of [[remoteTitle.id, 'refresh-80'], ['refresh-80', remoteTitle.id]]) {
    const dataTransfer = orderDrag(source), row = orderRow(target);
    const event = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer });
    row.dispatchEvent(event);
    check(!event.defaultPrevented && !row.matches('.drop-before,.drop-after'), 'Search accepted a reorder between title and body matches');
    await row.ondrop(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    clearThreadDrag();
  }
  check(preferences.threadOrders[accessKey()]?.[refreshProject.id] === beforeCrossMatchDrop, 'A rejected search drop changed the saved order');
  await orderDrop(remoteTitle.id, 'refresh-40');
  renderThreads();
  check([...$('threads').querySelectorAll('.thread')].slice(0, 2).map(row => row.dataset.threadId).join() === 'new-title-match,refresh-40', 'Reordering a title-only result did not persist after rendering again');
  typeSearch('slow-search');
  check(!searchProgress.hidden && searchProgress.position === -1 && !$('threads').querySelector('.thread') && $('more-threads').hidden, 'Search did not immediately replace unrelated conversations with indeterminate progress');
  const supersededSearch = loadThreads();
  const stalePreview = refreshCalls.at(-1).context.searchPreview;
  typeSearch(tableSearch);
  resolveSupersededSearch({ data: [refreshChats[0]], nextCursor: null }); await supersededSearch;
  check(!searchProgress.hidden && !$('threads').querySelector('.thread'), 'An outdated search exposed the sidebar during the next search');
  state.pinnedIds.add('delayed-search-pin');
  const tableLoading = loadThreads();
  handleNotification({ method: 'thread/search/titles', params: { searchPreview: stalePreview, threads: [{ id: 'stale-title', name: tableSearch }] } });
  check(!refreshRow('stale-title'), 'An outdated title preview appeared in the current search');
  handleNotification({ method: 'turn/completed', params: { threadId: 'search-background-chat', turn: { id: 'search-background-turn', status: 'interrupted' } } });
  check(refreshCalls.filter(call => call.params.searchTerm === tableSearch).length === 1, 'A background completion restarted the active search');
  resolveTableSearch({ data: [structuredClone(refreshChats[80])], nextCursor: 'next-page' });
  await tableLoading;
  check(typeof resolveSearchPin === 'function' && searchProgress.hidden, 'Search waited for a pinned chat before showing results');
  check(searchProgress.hidden && getComputedStyle($('threads')).display !== 'none' && refreshRow('refresh-80')?.closest('.project-group')?.dataset.projectId === refreshProject.id && !refreshRow('refresh-40'), 'The search progress did not give way to the Markdown match in its project');
  await $('more-threads').onclick();
  check(refreshRow('refresh-81') && refreshCalls.filter(call => call.method === 'thread/read' && call.params.threadId === 'delayed-search-pin').length === 1, 'Search pagination duplicated a pending pin lookup or lost the next page');
  resolveSearchPin({ thread: { id: 'delayed-search-pin', name: tableSearch } }); await settle();
  check(refreshRow('delayed-search-pin'), 'Pinned chat was not rendered when its background lookup completed');
  state.pinnedIds.delete('delayed-search-pin'); state.pinnedThreads.delete('delayed-search-pin');
  projects.data.push({ id: 'search-destination', name: 'Destination', roots: [{ path: '/destination' }] });
  typeSearch('moved-search');
  const beforeMove = loadThreads();
  handleNotification({ method: 'thread/project/updated', params: { threadId: 'refresh-80', projectId: 'search-destination' } });
  check(refreshCalls.filter(call => call.params.searchTerm === 'moved-search').length === 1, 'Moving a chat restarted an active search before its first request settled');
  resolveBeforeMove({ data: [structuredClone(refreshChats[80])], nextCursor: null }); await beforeMove;
  check(refreshRow('refresh-80')?.closest('.project-group')?.dataset.projectId === 'search-destination' && refreshCalls.filter(call => call.params.searchTerm === 'moved-search').length === 2, 'A stale search page put the moved conversation back in its old project');
  projects.data.pop();
  typeSearch('slow-search');
  const disconnectingSearch = loadThreads();
  handleNotification({ method: 'connection/closed', params: { message: 'Disconnected during search' } });
  check(searchProgress.hidden && $('search').value === 'slow-search' && $('threads').textContent.includes('Connect to search conversations.') && !$('threads').querySelector('.thread'), 'Disconnecting during a search exposed the previous results');
  resolveSupersededSearch({ data: [refreshChats[0]], nextCursor: null }); await disconnectingSearch;
  check(!$('threads').querySelector('.thread'), 'A disconnected search response replaced the offline state');
  state.connected = true; $('error').hidden = true;
  typeSearch('failed-search');
  const failedSearch = await loadThreads().catch(error => error.message);
  check(failedSearch === 'Search unavailable' && searchProgress.hidden && !$('threads').querySelector('.thread'), 'Search failure left the progress indicator or stale results visible');
  $('search').value = 'no-match'; await loadThreads();
  check(!refreshRow('refresh-40') && !refreshRow('refresh-25') && !state.threads.length, 'Protected conversations leaked into unrelated search results');
  $('search').value = ''; await loadThreads();
  check(refreshRow('refresh-40'), 'Clearing search did not restore the open conversation');
  projects.expanded.delete(refreshProject.id); await loadThreads();
  check(refreshCalls.at(-1).params.limit === 5 && state.threads.filter(thread => thread.id !== state.thread.id).length === 5, 'Protecting loaded pages prevented showing fewer conversations');
  state.active.clear(); resetThread(); state.threadQuery = null;
  results.push('renaming and background refresh preserve loaded pages and cursors, keep omitted open/running chats visible, log recoveries, and respect search and show-fewer actions');
  const pagedProject = { id: 'order-pagination', name: 'Paged order', roots: [{ path: '/paged' }] };
  const pagedOld = { id: 'paged-old', name: 'Saved old', projectId: pagedProject.id, cwd: '/paged', createdAt: 100 };
  const pagedNew = { id: 'paged-saved-new', name: 'Saved new', projectId: pagedProject.id, cwd: '/paged', createdAt: 300 };
  const pagedUnsorted = { id: 'paged-unsorted', name: 'Unsorted', projectId: pagedProject.id, cwd: '/paged', createdAt: 200 };
  const pagedIds = [pagedOld.id, pagedNew.id];
  await api.savePreferences({ threadOrder: { machine: accessKey(), projectId: pagedProject.id, ids: pagedIds } });
  Object.assign(preferences, await api.preferences()); projects.data = [pagedProject]; state.threads = [];
  api.rpc = async (method, params) => ({ data: params.projectId === pagedProject.id ? params.cursor ? [pagedNew] : [pagedOld, pagedUnsorted] : [], nextCursor: params.projectId === pagedProject.id && !params.cursor ? 'next-page' : null });
  await loadThreads();
  const pagedOrder = () => sortProjectThreads([...state.threads], pagedProject.id).map(thread => thread.id).join();
  check(pagedOrder() === 'paged-unsorted,paged-old' && preferences.threadOrderCutoffs[accessKey()][pagedProject.id] === 100, 'Legacy order did not acquire a persistent cutoff');
  await loadThreads(true, pagedProject.id);
  check(pagedOrder() === 'paged-unsorted,paged-old,paged-saved-new', 'Loading a page with a newer saved chat changed the cutoff and buried a conversation');
  Object.assign(preferences, await api.preferences()); await loadThreads(); await loadThreads(true, pagedProject.id);
  check(pagedOrder() === 'paged-unsorted,paged-old,paged-saved-new' && preferences.threadOrders[accessKey()][pagedProject.id].join() === pagedIds.join(), 'Restart or cutoff migration changed conversation positions or manual order');
  state.pinnedIds.add(pagedNew.id); renderThreads();
  check(pagedOrder() === 'paged-saved-new,paged-unsorted,paged-old', 'Pinning a saved chat changed the cutoff for unpinned conversations');
  state.pinnedIds.clear();
  results.push('legacy custom order acquires a stable saved cutoff; pagination, refreshes, restarts, and pin changes preserve unsorted conversation positions');
  {
    resetThread(); state.options = { mode: 'ssh', host: 'project-membership-order-test', port: 22 }; state.connected = true;
    const project = { id: 'stable-membership-project', name: 'Rapidcode', roots: [{ path: '/rapidcode' }] };
    const old = Array.from({ length: 192 }, (_, index) => ({ id: 'stable-old-' + index, name: 'Older chat ' + index, cwd: '/rapidcode', projectId: project.id, createdAt: 50, updatedAt: 1000 - index }));
    const fresh = { id: 'stable-fresh-analysis', name: 'LeaseMacLoginRunner Error Analysis', cwd: '/rapidcode', projectId: project.id, createdAt: 200, updatedAt: 250 };
    projects.data = [project]; projects.expanded.add(project.id); projects.collapsed.delete(project.id);
    preferences.threadOrders[accessKey()] = { [project.id]: old.map(thread => thread.id) };
    preferences.threadOrderCutoffs[accessKey()] = { [project.id]: 100 };
    const saved = preferences.threadOrders[accessKey()][project.id].join();
    state.threads = []; state.thread = null; state.pinnedIds = new Set([old[0].id]); state.pinnedThreads = new Map([[old[0].id, old[0]]]); state.active.clear();
    let reversed = false;
    api.rpc = async (method, params) => {
      if (method !== 'thread/list') throw new Error('Unexpected sorting operation: ' + method);
      if (params.searchTerm) return { data: [{ ...fresh }], nextCursor: null };
      if (params.projectId !== project.id) return { data: [], nextCursor: null };
      if (params.cursor) return { data: old.slice(48).map(thread => ({ ...thread })), nextCursor: null };
      const first = [...old.slice(0, 48).map(thread => ({ ...thread })), { ...fresh }];
      return { data: reversed ? first.reverse() : first, nextCursor: 'stable-older' };
    };
    const rows = () => [...$('threads').querySelectorAll('[data-project-id="' + project.id + '"] .thread')].map(row => row.dataset.threadId);
    await loadThreads();
    check(rows()[0] === old[0].id && rows()[1] === fresh.id, 'A new native project chat fell below manual order or outside its project');
    await loadThreads(true, project.id);
    check(rows()[1] === fresh.id && rows().length === 193 && preferences.threadOrders[accessKey()][project.id].join() === saved, 'Pagination buried the new chat or rewrote deliberate drag order');
    fresh.name = 'LeaseMacLoginRunner Error Analysis renamed'; fresh.updatedAt = 3000; reversed = true;
    await loadThreads(); applyName(fresh.id, fresh.name);
    check(rows()[1] === fresh.id && rows().length === 193 && rows().slice(2).join() === old.slice(1).map(thread => thread.id).join(), 'Activity, rename or a reordered page changed project/manual positions');
    $('search').value = 'LeaseMacLoginRunner'; await loadThreads();
    check(rows().join() === fresh.id && preferences.threadOrders[accessKey()][project.id].join() === saved, 'Searching changed membership or persisted a partial drag order');
    $('search').value = ''; await loadThreads();
    check(rows()[0] === old[0].id && rows()[1] === fresh.id && state.pinnedIds.size === 1 && !state.pinnedIds.has(fresh.id), 'Clearing search buried the analysis or silently pinned it');
  }
  results.push('new project conversations stay above existing manual order through activity, renames, full pagination, and search without changing pins or saved ordering');

  resetThread(); state.options = { mode: 'local' }; state.connected = true;
  const managedProjects = [structuredClone(rapidProject), structuredClone(memeProject), { id: 'project-third', name: 'Third', roots: [{ path: '/third' }] }];
  const managementCalls = [];
  const managementRpc = async (method, params) => {
    managementCalls.push({ method, params });
    if (method === 'project/list') return { data: structuredClone(managedProjects), nextCursor: null };
    if (method === 'thread/list') return { data: [], nextCursor: null };
    if (method === 'project/update') {
      const project = managedProjects.find(entry => entry.id === params.projectId); project.name = params.name; return { project: structuredClone(project) };
    }
    if (method === 'project/move') {
      const index = managedProjects.findIndex(entry => entry.id === params.projectId);
      const [project] = managedProjects.splice(index, 1);
      managedProjects.splice(params.beforeProjectId ? managedProjects.findIndex(entry => entry.id === params.beforeProjectId) : managedProjects.length, 0, project); return {};
    }
    throw new Error('Unexpected project operation: ' + method);
  };
  api.rpc = managementRpc; await refreshProjects();
  const selectedForRename = { id: 'rename-open-chat', name: 'Keep open', cwd: '/original-folder', projectId: rapidProject.id };
  state.thread = selectedForRename; projects.selected = rapidProject.id; $('workspace').value = '/original-folder';
  dragGroup(rapidProject.id).querySelector('.project-menu-button').click();
  check(!$('project-menu').hidden && $('thread-menu').hidden && $('move-project-up').disabled && !$('move-project-down').disabled, 'First project menu is missing or its move limits are wrong');
  $('rename-project').click();
  check($('project-dialog').open && $('project-title').textContent === 'Rename project' && $('project-name').value === 'Rapidcode', 'Project rename did not reuse the populated dialog');
  $('project-name').value = 'Rapidcode renamed'; await $('project-form').onsubmit({ preventDefault() {} });
  check(! $('project-dialog').open && dragGroup(rapidProject.id).querySelector('strong').textContent === 'Rapidcode renamed', 'Project rename did not update its header');
  check(state.thread === selectedForRename && $('workspace').value === '/original-folder' && projects.selected === rapidProject.id, 'Renaming a project reset the chat or folder');
  const renameRequest = managementCalls.find(call => call.method === 'project/update');
  check(JSON.stringify(renameRequest.params) === JSON.stringify({ projectId: rapidProject.id, name: 'Rapidcode renamed' }), 'Renaming changed roots or unrelated metadata');
  await refreshProjects();
  check(projects.data[0].name === 'Rapidcode renamed' && managementCalls.filter(call => call.method === 'project/list').every(call => call.params.sortKey === 'position' && call.params.sortDirection === 'asc'), 'Project name or explicit native ordering was lost on reload');
  results.push('project menu renames through native metadata and preserves the open chat, folder, membership, and saved name');

  showProjectMenu(projects.data[0], 30, 120); $('move-project-down').click(); await settle();
  check(projects.data.map(project => project.id).join() === [memeProject.id, rapidProject.id, 'project-third'].join(), 'Move down did not move a project one position');
  showProjectMenu(projects.data[1], 30, 120); $('move-project-up').click(); await settle();
  check(projects.data[0].id === rapidProject.id, 'Move up did not move a project one position');
  const beginProjectDrag = id => {
    const transfer = new DataTransfer(); dragGroup(id).querySelector('.project-heading').dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer })); return transfer;
  };
  const dropProject = async (id, transfer, below = false) => {
    const group = dragGroup(id); const rect = group.querySelector('.project-heading').getBoundingClientRect();
    const init = { bubbles: true, cancelable: true, dataTransfer: transfer, clientY: rect.top + (below ? rect.height : 0) };
    const over = new DragEvent('dragover', init); group.dispatchEvent(over);
    check(over.defaultPrevented && group.classList.contains(below ? 'drop-after' : 'drop-before') && !group.classList.contains('drop-target'), 'Project reorder mixed with conversation drop targets');
    group.dispatchEvent(new DragEvent('drop', init)); await settle();
  };
  await dropProject('project-third', beginProjectDrag(rapidProject.id), true);
  check(projects.data.at(-1).id === rapidProject.id && !projectDrag.source && !$('threads').querySelector('.drop-before,.drop-after'), 'Project drag did not append or clear feedback');
  await dropProject(memeProject.id, beginProjectDrag(rapidProject.id));
  check(projects.data[0].id === rapidProject.id, 'Project drag did not move before the target');
  await refreshProjects();
  check(projects.data[0].id === rapidProject.id && state.thread === selectedForRename && !managementCalls.some(call => call.method.startsWith('turn/') || call.method.startsWith('thread/') && call.method !== 'thread/list'), 'Reordering was not saved or changed conversation data');
  results.push('project Move up/down and drag insertion before/after save native order without touching conversation metadata or writers');

  const movesBeforeNoops = managementCalls.filter(call => call.method === 'project/move').length;
  await moveProject(rapidProject.id, memeProject.id); await moveProject(rapidProject.id, rapidProject.id);
  check(managementCalls.filter(call => call.method === 'project/move').length === movesBeforeNoops, 'No-op project moves issued writes');
  const foreignProjectDrag = new DataTransfer(); foreignProjectDrag.setData(projectDrag.type, 'forged');
  dragGroup(memeProject.id).dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: foreignProjectDrag }));
  const oldProjectOptions = state.options; const staleProjectTransfer = beginProjectDrag(rapidProject.id); state.options = { mode: 'ssh', host: 'other' };
  dragGroup(memeProject.id).dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: staleProjectTransfer })); state.options = oldProjectOptions; clearProjectDrag();
  check(managementCalls.filter(call => call.method === 'project/move').length === movesBeforeNoops, 'External or cross-machine project drag issued writes');
  showProjectMenu(projects.data[0], 20, 100); $('rename-project').click(); $('project-name').value = 'Rejected name';
  api.rpc = async method => { throw new Error('Project write denied'); };
  await $('project-form').onsubmit({ preventDefault() {} });
  check($('project-dialog').open && $('project-error').textContent === 'Project write denied' && projects.data[0].name === 'Rapidcode renamed', 'Rename failure lost its draft or changed the saved name');
  $('cancel-project').click();
  let moveRejected = false; try { await moveProject(rapidProject.id, null); } catch { moveRejected = true; }
  check(moveRejected && projects.data[0].id === rapidProject.id && !projectDrag.pending, 'Failed reorder changed order or retained its lock');
  let resolveProjectMove;
  api.rpc = method => method === 'project/move' ? new Promise(resolve => { resolveProjectMove = resolve; }) : Promise.reject(new Error('Stale request used another connection'));
  const delayedMove = moveProject(rapidProject.id, null);
  state.options = { mode: 'ssh', host: 'switched' }; projects.data = [];
  resolveProjectMove({}); await delayedMove;
  check(!projects.data.length && !projectDrag.pending, 'Late reorder repopulated another machine');
  state.options = oldProjectOptions; api.rpc = managementRpc; await refreshProjects();
  const delayedRenameProject = projects.data[0]; showProjectMenu(delayedRenameProject, 20, 100); $('rename-project').click(); $('project-name').value = 'Late rename';
  let resolveProjectRename;
  api.rpc = method => method === 'project/update' ? new Promise(resolve => { resolveProjectRename = resolve; }) : Promise.reject(new Error('Stale rename used another connection'));
  const delayedRename = $('project-form').onsubmit({ preventDefault() {} });
  state.options = { mode: 'ssh', host: 'switched' }; projects.data = []; $('project-dialog').close();
  resolveProjectRename({ project: { ...delayedRenameProject, name: 'Late rename' } }); await delayedRename;
  check(!projects.data.length && !$('project-dialog').open, 'Late rename changed another machine');
  state.options = oldProjectOptions; projects.data = []; $('project-menu').hidden = true; $('error').hidden = true;
  api.rpc = managementRpc; await refreshProjects();
  showProjectMenu(projects.data[0], 20, 100); $('rename-project').click(); $('project-name').value = 'Older request';
  let finishOlderRename;
  api.rpc = () => new Promise(resolve => { finishOlderRename = resolve; });
  const olderRename = $('project-form').onsubmit({ preventDefault() {} }); $('cancel-project').click();
  showProjectMenu(projects.data[1], 20, 100); $('rename-project').click(); $('project-name').value = 'Keep this new draft';
  finishOlderRename({ project: { ...managedProjects[0], name: 'Older request' } }); await olderRename;
  check($('project-dialog').open && $('project-name').value === 'Keep this new draft' && !$('save-project').disabled, 'An older rename closed or disabled a newer project dialog');
  $('cancel-project').click(); projects.data = []; $('project-menu').hidden = true;
  results.push('project failures preserve names/order and form drafts; duplicate, external, stale drags and late machine responses cannot change another connection');

  resetThread(); state.options = { mode: 'local' }; state.connected = true; state.active.clear(); state.queues.clear();
  usage.generation++; usage.account = null; usage.threads.clear(); usage.reading = null; usage.error = null;
  const usageThread = { id: 'usage-current-chat', name: 'Usage current chat', cwd: '/tmp' };
  const usageOtherThread = { id: 'usage-other-chat', name: 'Usage other chat', cwd: '/tmp' };
  state.threads = [usageThread, usageOtherThread]; setThread(usageThread); $('model').value = '';
  const quotaReset = Math.floor(Date.now() / 1000) + 3600;
  const usageSnapshot = { rateLimits: { limitId: 'codex', primary: { usedPercent: 11, windowDurationMins: 10080, resetsAt: quotaReset }, secondary: null }, ordinaryUsageAllowed: true };
  let usageReads = 0;
  api.rpc = async (method, params) => {
    check(method === 'account/rateLimits/read' && params.excludeResetCreditDetails === false, 'Usage refresh skipped reset details or used a write or unrelated operation');
    usageReads++; return structuredClone(usageSnapshot);
  };
  await refreshUsage();
  const usageRows = () => [...$('usage-meter').querySelectorAll('.usage-line')];
  const usagePercent = index => usageRows()[index].querySelector('.usage-percent').textContent;
  check($('permissions').nextElementSibling === $('usage-meter') && $('usage-meter').type === 'button' && !$('usage-meter').hidden, 'Usage bars are not beside access or could submit a message');
  check(usagePercent(0) === '—' && usagePercent(1) === '89%' && usageRows()[1].querySelector('.usage-label').textContent === 'Week' && $('usage-details').textContent.includes('Weekly reset'), 'Weekly remaining usage or unknown context was misreported');
  check(!$('usage-meter').title && !$('usage-panel').matches(':popover-open'), 'Usage still uses a native hover tooltip or opens without a click');
  await $('usage-meter').onclick();
  const resetTime = $('usage-details').querySelector('time');
  check($('usage-panel').checkVisibility() && $('usage-panel').getBoundingClientRect().width > 0 && $('usage-panel').getBoundingClientRect().height > 0, 'Usage opened internally but remained invisible after agent initialization');
  check($('usage-panel').matches(':popover-open') && resetTime?.dateTime === new Date(quotaReset * 1000).toISOString() && resetTime.querySelector('strong') && resetTime.querySelector('span') && !$('usage-details').textContent.includes('%'), 'Usage reset dates are missing, embedded in prose, or repeat the graph percentages');
  const readsBeforeClose = usageReads;
  await $('usage-meter').onclick();
  check(!$('usage-panel').matches(':popover-open') && usageReads === readsBeforeClose, 'Clicking an open usage panel refreshed instead of closing it');
  await $('usage-meter').onclick(); $('close-usage').click();
  check(!$('usage-panel').matches(':popover-open'), 'Usage panel close button did not dismiss it');
  check(usageReads === readsBeforeClose + 1 && !document.getElementById('refresh-usage') && $('usage-title').textContent === 'Usage', 'Opening usage did not refresh automatically or the redundant controls remain');
  usageSnapshot.rateLimitResetCredits = { availableCount: 3, credits: [
    { id: 'later-reset', status: 'available', title: 'Full reset', expiresAt: quotaReset + 86400 },
    { id: 'earlier-reset', status: 'available', title: 'Full reset', expiresAt: quotaReset },
    { id: 'used-reset', status: 'redeemed', title: 'Used reset', expiresAt: quotaReset },
    { id: 'expired-reset', status: 'available', title: 'Expired reset', expiresAt: 1 },
  ] };
  await $('usage-meter').onclick();
  const creditSection = $('usage-details').querySelector('.usage-credits');
  check(creditSection?.querySelector('h3').textContent === 'Early resets · 3 available' && creditSection.querySelectorAll('time').length === 2 && creditSection.querySelector('time').dateTime === new Date(quotaReset * 1000).toISOString(), 'Available early resets or sorted expiry dates were not shown');
  check(!creditSection.textContent.includes('Used reset') && !creditSection.textContent.includes('Expired reset') && creditSection.textContent.includes('Some expiry dates unavailable.'), 'Unavailable credits were offered or a capped list hid missing expiry details');
  $('close-usage').click();
  usageSnapshot.rateLimitResetCredits = { availableCount: 1, credits: null };
  await refreshUsage();
  check($('usage-details').querySelector('.usage-credits').textContent.includes('1 available') && !$('usage-details').querySelector('.usage-credits time'), 'Count-only reset data invented expiry dates');
  usageSnapshot.rateLimitResetCredits.credits = [{ status: 'available', title: 'Full reset', expiresAt: null }];
  await refreshUsage();
  check($('usage-details').querySelector('.usage-credits').textContent.includes('No expiry'), 'A reset without an expiry was reported as an unknown date');
  usageSnapshot.rateLimitResetCredits = { availableCount: 0, credits: [] };
  await refreshUsage();
  check($('usage-details').querySelector('.usage-credits').textContent === 'Early resets · 0 available', 'Zero available resets retained stale credit details');
  usageSnapshot.rateLimitResetCredits = null;
  await refreshUsage();
  check(!$('usage-details').querySelector('.usage-credits'), 'Unavailable reset data was presented as zero available');
  handleNotification({ method: 'thread/tokenUsage/updated', params: { threadId: usageThread.id, tokenUsage: { last: { totalTokens: 26000 }, total: { totalTokens: 99000000 }, modelContextWindow: 100000 } } });
  check(usagePercent(0) === '74%' && usageRows()[0].querySelector('[role="progressbar"]').getAttribute('aria-valuenow') === '74', 'Context remaining used cumulative tokens instead of the current request');
  handleNotification({ method: 'thread/tokenUsage/updated', params: { threadId: usageOtherThread.id, tokenUsage: { last: { totalTokens: 90000 }, total: { totalTokens: 90000 }, modelContextWindow: 100000 } } });
  check(usagePercent(0) === '74%', 'A background conversation changed the selected context usage');
  setThread(usageOtherThread); check(usagePercent(0) === '10%' && usageRows()[0].classList.contains('critical'), 'Selecting a conversation did not restore its own context data');
  setThread(usageThread);
  handleNotification({ method: 'thread/tokenUsage/updated', params: { threadId: usageThread.id, tokenUsage: { last: { totalTokens: 10000 }, total: { totalTokens: 99000000 }, modelContextWindow: 100000 } } });
  check(usagePercent(0) === '90%', 'Compaction did not restore reported context capacity');
  handleNotification({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', primary: { usedPercent: 17 }, secondary: null } } });
  check(usagePercent(1) === '83%' && usageRows()[1].querySelector('.usage-label').textContent === 'Week' && $('usage-details').querySelector('time')?.dateTime === new Date(quotaReset * 1000).toISOString(), 'Sparse quota updates lost the known window or reset time');
  handleNotification({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1 }, secondary: { usedPercent: 55, windowDurationMins: 10080, resetsAt: quotaReset } } } });
  check(usagePercent(1) === '0%' && usageRows()[1].querySelector('.usage-label').textContent === '5h' && $('usage-details').querySelectorAll('.usage-reset').length === 2 && $('usage-details').textContent.includes('Weekly reset'), 'The tightest quota, secondary window, or expired reset was misreported');
  handleNotification({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', primary: null, secondary: { usedPercent: 80, windowDurationMins: null, resetsAt: null } } } });
  check(usagePercent(1) === '0%' && $('usage-details').querySelectorAll('time')[1]?.dateTime === new Date(quotaReset * 1000).toISOString(), 'Unavailable sparse fields falsely restored quota or cleared window metadata');
  usage.account.ordinaryUsageAllowed = false;
  handleNotification({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', primary: { usedPercent: 0 } } } });
  check($('usage-details').textContent.includes('currently blocked'), 'Percentages incorrectly overrode the backend account restriction');
  $('model').onchange(); check(usagePercent(0) === '—', 'Changing models reused context capacity from the previous model');
  state.active.set(usageThread.id, 'usage-keep-running');
  api.rpc = async () => { throw new Error('Usage temporarily unavailable'); };
  await $('usage-meter').onclick();
  check(state.connected && state.active.get(usageThread.id) === 'usage-keep-running' && $('usage-details').textContent.includes('Usage temporarily unavailable'), 'Usage failures interrupted the conversation or disappeared silently');
  usage.account = null; usage.error = null;
  let finishUsageRead; let concurrentUsageReads = 0;
  api.rpc = () => { concurrentUsageReads++; return new Promise(resolve => { finishUsageRead = resolve; }); };
  const pendingUsage = refreshUsage(); await refreshUsage();
  check(concurrentUsageReads === 1, 'Concurrent quota refreshes were not coalesced');
  handleNotification({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', primary: { usedPercent: 40, windowDurationMins: 300 } } } });
  finishUsageRead({ rateLimits: { limitId: 'codex', primary: { usedPercent: 5, windowDurationMins: 300 } } }); await pendingUsage;
  check(usagePercent(1) === '60%', 'An older quota response overwrote a newer rolling update');
  const staleUsageRead = refreshUsage();
  state.options = { mode: 'ssh', host: 'other-usage-machine', port: 22 }; usage.generation++; usage.account = null; usage.reading = null; usage.threads.clear(); renderUsage();
  finishUsageRead(usageSnapshot); await staleUsageRead;
  check(usagePercent(0) === '—' && usagePercent(1) === '—' && usage.account === null, 'A late response leaked usage across machines');
  state.connected = false; renderUsage(); check($('usage-meter').hidden && !$('usage-panel').matches(':popover-open'), 'Disconnected account usage still appeared live');
  state.options = { mode: 'local' }; state.connected = true; state.active.clear(); usage.error = null;
  results.push('usage bars show remaining context and real quota windows, preserve sparse updates, reflect compaction, coalesce reads, and reject stale or failed responses without interrupting chats');

  {
    const previous = { thread: state.thread, options: state.options, agent: agents.current, usage: { ...usage }, rpc: api.rpc, modelOptions: [...$('model').options], model: $('model').value };
    const first = 'agent:zcode:model:first-plan', second = 'agent:zcode:model:second-plan';
    $('model').replaceChildren(new Option('First model', first), new Option('Second model', second));
    state.options = { mode: 'local', agents: [{ id: 'zcode', name: 'ZCode', methods: ['account/rateLimits/read'] }] };
    state.thread = { id: 'agent:zcode:thread:usage-chat', provider: 'zcode', cwd: '/tmp' };
    let finishFirst;
    const requests = [];
    const expiresAt = quotaReset + 86400;
    const weekly = { usedPercent: 12, windowDurationMins: 10080, resetsAt: quotaReset + 7 * 86400 };
    const account = { rateLimits: { limitId: 'zcode', primary: { usedPercent: 37, windowDurationMins: 300, resetsAt: quotaReset }, secondary: weekly },
      plan: { name: 'GLM Coding Plan', expiresAt, renewsAt: null } };
    api.rpc = (method, params, context) => {
      requests.push({ method, params, context });
      if (params.model === first) return new Promise(resolve => { finishFirst = resolve; });
      return Promise.resolve(structuredClone(account));
    };
    syncComposerAgent();
    check(typeof finishFirst === 'function', 'ZCode did not request usage for its selected model');
    $('model').value = second; syncComposerAgent();
    await settle();
    check(requests.length === 2 && requests[1].method === 'account/rateLimits/read' && requests[1].params.model === second && requests[1].context.provider === 'zcode', 'ZCode model changes did not refresh the selected plan');
    const planRows = [...$('usage-details').querySelectorAll('.usage-reset')];
    check(usageRows().map(row => row.querySelector('.usage-label').textContent).join() === 'Ctx,Week,5h' && usagePercent(1) === '88%' && usagePercent(2) === '63%', 'ZCode did not show both quota windows alongside context');
    const [contextRect, weeklyRect, hourlyRect] = usageRows().map(row => row.getBoundingClientRect());
    check(contextRect.left === weeklyRect.left && contextRect.top < weeklyRect.top && hourlyRect.left > weeklyRect.left && hourlyRect.top === weeklyRect.top, 'ZCode 5h quota did not appear to the right of the weekly quota');
    check(planRows[1]?.textContent.includes('Weekly reset') && planRows[1].querySelector('time')?.dateTime === new Date(weekly.resetsAt * 1000).toISOString() && planRows[2]?.textContent.includes('Plan ends') && planRows[2].querySelector('time')?.dateTime === new Date(expiresAt * 1000).toISOString(), 'ZCode weekly reset or plan end was missing from usage details');
    finishFirst({ rateLimits: { primary: { usedPercent: 99 } } }); await settle();
    check(usagePercent(1) === '88%' && usagePercent(2) === '63%', 'A previous ZCode model overwrote usage for the current model');
    account.rateLimits.secondary = null;
    await refreshUsage();
    check(usageRows().length === 2 && usagePercent(1) === '63%' && !$('usage-details').textContent.includes('Weekly reset'), 'Unavailable weekly quota was presented as reported');
    const timeline = $('timeline'), spacer = document.createElement('div');
    const composerControls = $('usage-meter').parentElement;
    const previousControlsStyle = composerControls.style.cssText, previousOverflowAnchor = timeline.style.overflowAnchor;
    composerControls.style.flex = 'none';
    composerControls.style.width = 'max-content';
    composerControls.style.width = `${Math.ceil(composerControls.getBoundingClientRect().width)}px`;
    timeline.style.overflowAnchor = 'none';
    spacer.style.height = '2000px'; $('messages').append(spacer);
    scrollToBottom(true);
    const heightBeforeWeekly = timeline.clientHeight;
    account.rateLimits.secondary = weekly;
    await refreshUsage();
    check(timeline.clientHeight < heightBeforeWeekly, 'The weekly quota fixture did not resize the timeline');
    check(Math.abs(timeline.scrollHeight - timeline.clientHeight - timeline.scrollTop) <= 1, 'Adding the weekly quota pulled the timeline away from the latest message');
    timeline.scrollTop = 100; timeline.dispatchEvent(new Event('scroll'));
    const readingTop = timeline.scrollTop;
    account.rateLimits.secondary = null; await refreshUsage();
    check(timeline.scrollTop === readingTop, 'Changing the quota layout moved a reader who had scrolled up');
    composerControls.style.cssText = previousControlsStyle; timeline.style.overflowAnchor = previousOverflowAnchor;
    spacer.remove(); scrollToBottom(true);
    api.rpc = async () => { throw new Error('ZCode could not verify the account'); };
    await refreshUsage();
    check(usagePercent(1) === '—' && !$('usage-details').textContent.includes('Plan ends') && $('usage-details').textContent.includes('could not verify the account'), 'An unverified ZCode account retained another session’s quota or plan');
    state.thread = previous.thread; state.options = previous.options; agents.current = previous.agent;
    Object.assign(usage, previous.usage); api.rpc = previous.rpc;
    $('model').replaceChildren(...previous.modelOptions); $('model').value = previous.model; renderUsage();
    results.push('ZCode shows both reported quotas, reset times and plan end, and ignores stale reads');
  }

  const themeColors = new Set();
  for (const theme of ['light', 'dark', 'purple', 'claude-code', 'nord', 'midnight']) {
    $('theme-select').value = theme; await $('theme-select').onchange();
    check(document.documentElement.dataset.theme === theme && preferences.theme === theme, 'Theme choice did not apply and persist');
    themeColors.add(getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
    check(getComputedStyle(document.documentElement).colorScheme === (theme === 'light' ? 'light' : 'dark'), 'Explicit theme followed the wrong system color scheme');
  }
  check(themeColors.size === 6, 'Theme palettes are not distinct');
  applyTheme('system'); Object.assign(preferences, await api.preferences()); applyTheme(preferences.theme);
  check(document.documentElement.dataset.theme === 'midnight', 'Theme was lost after reloading preferences');
  const savePreferenceRpc = api.savePreferences;
  api.savePreferences = async () => { throw new Error('Preferences cannot be saved'); };
  $('theme-select').value = 'purple'; await $('theme-select').onchange();
  check(document.documentElement.dataset.theme === 'midnight' && !$('error').hidden, 'Failed theme save silently changed the saved preference');
  api.savePreferences = savePreferenceRpc; $('error').hidden = true;
  applyTheme('invalid-theme'); check(document.documentElement.dataset.theme === 'system', 'Invalid theme did not fall back safely');
  await savePreferences({ theme: 'system' });
  results.push('all six explicit themes have distinct palettes, persist across reloads, override system colors, and handle failed saves');

  resetThread(); state.active.clear(); state.queues.clear(); state.owned.clear();
  const themeConnection = { mode: 'local', host: 'root@theme-test', port: 22, key: '', cwd: '/root', localCwd: '/projects/theme-test', codexPath: '' };
  const themeThread = { id: 'theme-active-chat', name: 'Keep this active chat', cwd: themeConnection.localCwd };
  state.options = themeConnection; state.connected = true; state.threads = [themeThread];
  state.active.set(themeThread.id, 'theme-running-turn'); state.active.set('theme-background-chat', 'theme-background-turn'); state.owned.add(themeThread.id);
  const themeQueue = { key: queueKey(themeThread.id), machine: accessKey(), thread: themeThread, messages: [{ text: 'Keep this queued message', images: [], input: [{ type: 'text', text: 'Keep this queued message' }], machine: accessKey(), thread: themeThread, access: { sandbox: 'read-only', approvalPolicy: 'on-request' }, mode: 'default' }], paused: false };
  state.queues.set(themeQueue.key, themeQueue); setThread(themeThread); $('prompt').value = 'Keep this unsent draft';
  renderItem({ id: 'theme-stream-message', type: 'agentMessage', text: 'Keep this conversation history' });
  const themeHistory = $('messages').innerHTML;
  const fontElements = [document.documentElement, $('prompt'), $('messages'), $('threads').querySelector('strong')];
  applyTheme('system'); const themeFonts = fontElements.map(element => getComputedStyle(element).fontFamily);
  const previousConnectApi = api.connect; let themeConnectCalls = 0;
  api.connect = async () => { themeConnectCalls++; throw new Error('Expected test connection attempt'); };
  check(!$('theme-select').closest('form'), 'Appearance settings still submit the connection form');
  for (const theme of ['system', 'light', 'dark', 'purple', 'claude-code', 'nord', 'midnight']) {
    openSettings(); $('theme-select').value = theme; await $('theme-select').onchange();
    check($('save-connect').hidden && getComputedStyle($('save-connect')).display === 'none', 'Theme-only settings still offer a reconnect action');
    check(fontElements.every((element, index) => getComputedStyle(element).fontFamily === themeFonts[index]), 'Theme changed UI fonts: ' + theme);
    $('settings-done').click();
    check(!themeConnectCalls && state.connected && state.thread === themeThread && state.active.get(themeThread.id) === 'theme-running-turn' && state.active.get('theme-background-chat') === 'theme-background-turn' && state.queues.get(themeQueue.key) === themeQueue && !themeQueue.paused && $('prompt').value === 'Keep this unsent draft' && $('messages').innerHTML === themeHistory, 'Changing theme interrupted tasks, queues, history, or drafts');
  }
  openSettings(); await $('settings-form').onsubmit({ preventDefault() {} });
  check(!themeConnectCalls && !$('settings-dialog').open, 'Submitting unchanged connection settings reconnected Codex');
  {
    const rpcBefore = api.rpc, metadata = themeConnection.agents;
    const codex = { id: 'codex', name: 'Codex', available: true, enabled: true, connected: true };
    const zcode = { id: 'zcode', name: 'ZCode', available: false, defaultEnabled: false, enabled: false, connected: false, methods: [] };
    themeConnection.agents = [codex, zcode]; openSettings();
    const checkbox = id => $('provider-settings').querySelector(`input[data-provider="${id}"]`);
    check(checkbox('codex').checked && !checkbox('zcode').checked && checkbox('zcode').parentElement.textContent.includes('Adapter not installed yet'), 'Provider switches misrepresent the installed adapter or its default');
    checkbox('codex').checked = false; updateSettingsActions();
    check($('save-connect').disabled, 'Disabling a provider with running chats was allowed');
    await $('settings-form').onsubmit({ preventDefault() {} });
    check(!themeConnectCalls && state.connected && state.active.size === 2, 'An active-provider disable restarted running chats');
    checkbox('codex').checked = true; checkbox('zcode').checked = true; updateSettingsActions();
    check(!$('save-connect').disabled, 'An unrelated running provider blocked saving a planned provider preference');
    const question = { provider: 'codex', params: { threadId: themeThread.id }, marker: 'keep-question' };
    state.requests.set('provider-settings-question', question);
    let saved;
    api.connect = async options => {
      saved = options;
      const agents = [codex, { ...zcode, enabled: true }];
      handleNotification({ method: 'providers/updated', machine: accessKey(), params: { agents, reconfigured: ['zcode'], reconnected: [] } });
      return { connected: true, options: { ...options, agents } };
    };
    api.rpc = async method => ({ data: method === 'model/list' ? state.models : modes.catalog, nextCursor: null });
    await $('settings-form').onsubmit({ preventDefault() {} });
    check(saved.providerOptions.codex.enabled && saved.providerOptions.zcode.enabled && state.options === themeConnection && state.thread === themeThread && state.active.size === 2 && state.requests.get('provider-settings-question') === question && state.queues.get(themeQueue.key) === themeQueue && !themeQueue.paused && $('prompt').value === 'Keep this unsent draft' && $('messages').innerHTML === themeHistory, 'Saving a provider preference lost running chats, queues, history, questions, drafts, or the selected session');
    openSettings();
    check(checkbox('zcode').checked && $('save-connect').hidden && ![...$('model').options].some(option => identityProvider(option.value) === 'zcode'), 'Saved preference was lost, reported as changed, or exposed an uninstalled provider model');
    const previousProjects = projects.data, previousThreads = state.threads;
    const sample = { id: 'sample', name: 'Sample', available: true, enabled: false, connected: false };
    const project = { id: 'agent:sample:project:enabled-project', name: 'Enabled project', roots: [{ path: '/projects/enabled' }] };
    const thread = { id: 'agent:sample:thread:enabled-chat', provider: 'sample', name: 'Enabled conversation', projectId: project.id, cwd: '/projects/enabled' };
    themeConnection.agents.push(sample); themeConnection.providerOptions.sample = { enabled: false };
    openSettings(); checkbox('sample').checked = true;
    const calls = [];
    api.connect = async options => {
      const agents = [codex, { ...zcode, enabled: true }, { ...sample, enabled: true, connected: true }];
      handleNotification({ method: 'providers/updated', machine: accessKey(), params: { agents, reconnected: ['sample'], reconfigured: ['sample'] } });
      return { connected: true, reconnected: ['sample'], options: { ...options, agents } };
    };
    api.rpc = async (method, params) => {
      calls.push(method);
      if (method === 'project/list') return { data: [...previousProjects, project], nextCursor: null };
      if (method === 'thread/list') return { data: params.projectId === project.id ? [thread] : previousThreads.filter(entry => (entry.projectId || null) === (params.projectId || null)), nextCursor: null };
      return { data: method === 'model/list' ? state.models : modes.catalog, nextCursor: null };
    };
    await $('settings-form').onsubmit({ preventDefault() {} });
    check(calls.includes('project/list') && calls.includes('thread/list') && projects.data.some(entry => entry.id === project.id) && $('threads').querySelector(`.thread[data-thread-id="${thread.id}"]`), 'Enabling an installed provider did not immediately load its projects and conversations');
    check(state.thread === themeThread && state.active.size === 2 && state.requests.get('provider-settings-question') === question && state.queues.get(themeQueue.key) === themeQueue && !themeQueue.paused && $('prompt').value === 'Keep this unsent draft' && $('messages').innerHTML === themeHistory, 'Refreshing an enabled provider interrupted an existing chat, question, queue, history or draft');
    projects.data = previousProjects; projects.cursors.delete(project.id); state.threads = previousThreads;
    state.requests.delete('provider-settings-question'); delete themeConnection.providerOptions; themeConnection.agents = metadata;
    api.rpc = rpcBefore; api.connect = async () => { themeConnectCalls++; throw new Error('Expected test connection attempt'); };
    $('settings-dialog').close(); $('error').hidden = true;
  }
  results.push('provider switches persist planned preferences and preserve unrelated active chats, questions, queue, history and typed draft; own running providers cannot be disabled');
  results.push('enabling an installed provider immediately displays its projects and conversations without disturbing existing chats');
  openSettings(); $('local-cwd').value = '/changed-project'; $('local-cwd').dispatchEvent(new Event('input', { bubbles: true }));
  check(!$('save-connect').hidden, 'Changed connection settings cannot be saved');
  status(connectedStatus());
  check($('connect').hidden && $('save-connect').disabled, 'A connected app exposed reconnect or allowed changing the connection during live work');
  await connect({ ...themeConnection, localCwd: '/changed-project' });
  check(!themeConnectCalls && state.connected && state.thread === themeThread && state.active.size === 2 && !themeQueue.paused && $('prompt').value === 'Keep this unsent draft' && $('messages').innerHTML === themeHistory, 'A blocked reconnect erased running chats, history, queues, or drafts');
  $('local-cwd').value = themeConnection.localCwd; $('local-cwd').dispatchEvent(new Event('input', { bubbles: true }));
  check($('save-connect').hidden, 'Restoring the original connection still offered a reconnect');
  $('host').value = 'unused-local-mode-host'; await $('settings-form').onsubmit({ preventDefault() {} });
  check(!themeConnectCalls, 'Hidden SSH fields reconnected a local session');
  state.options = { ...themeConnection, mode: 'ssh' }; openSettings();
  $('port').value = '22'; $('codex-path').value = '/unused/local/codex';
  await $('settings-form').onsubmit({ preventDefault() {} });
  check(!themeConnectCalls && state.connected, 'Equivalent SSH settings or hidden local fields reconnected a remote session');
  state.options = themeConnection; openSettings(); $('local-cwd').value = '/changed-project';
  state.active.clear(); updateBusy();
  check(!$('save-connect').disabled, 'Idle connection settings stayed blocked after tasks finished');
  themeThread.status = { type: 'active' }; updateBusy();
  check($('save-connect').disabled, 'A background task reported by the native thread list allowed a connection change');
  await connect({ ...themeConnection, localCwd: '/changed-project' });
  check(!themeConnectCalls && state.thread === themeThread && state.connected, 'A native background task was missed by the connection guard');
  handleNotification({ method: 'thread/status/changed', params: { threadId: themeThread.id, status: { type: 'idle' } } });
  check(!$('save-connect').disabled, 'A completed background task left connection settings disabled');
  await $('settings-form').onsubmit({ preventDefault() {} });
  check(themeConnectCalls === 1, 'Explicitly changing connection settings did not attempt a connection');
  check(state.connected && state.options === themeConnection && state.thread === themeThread && state.threads.includes(themeThread) && !themeQueue.paused && $('prompt').value === 'Keep this unsent draft' && $('messages').innerHTML === themeHistory, 'A backend-refused connection change erased the current chats or paused their queue');
  const refuseConnection = api.connect; let rejectConnection;
  api.connect = () => { themeConnectCalls++; return new Promise((_resolve, reject) => { rejectConnection = reject; }); };
  const connectionRace = connect({ ...themeConnection, localCwd: '/changed-project' });
  check(state.connected && state.thread === themeThread && $('prompt').disabled, 'A pending connection request cleared the live chat or allowed typing during transition');
  state.active.set('late-background-task', 'late-turn');
  rejectConnection(new Error('Finish or stop running tasks before changing the connection.')); await connectionRace;
  check(state.connected && !state.connecting && state.active.get('late-background-task') === 'late-turn' && state.thread === themeThread && !themeQueue.paused && $('prompt').value === 'Keep this unsent draft', 'A background task starting during a connection request lost its state when the backend refused');
  state.active.clear(); api.connect = refuseConnection;
  state.options = themeConnection; state.connected = false; openSettings();
  check(!$('save-connect').hidden, 'Disconnected app cannot reconnect with its saved settings');
  await $('settings-form').onsubmit({ preventDefault() {} });
  check(themeConnectCalls === 3, 'Explicit reconnect with unchanged settings was blocked');
  api.connect = async () => { handleNotification({ method: 'connection/closed', params: { message: 'Failed to start Codex' } }); throw new Error('Failed to start Codex'); };
  state.connected = true;
  await connect({ ...themeConnection, localCwd: '/changed-project' });
  check(!state.connected && !state.connecting && state.thread === themeThread && state.threads.includes(themeThread), 'A failed replacement connection pretended the old engine was still connected or removed readable history');
  const connectionRpc = api.rpc; const connectionPins = api.pins;
  let finishModelHistory;
  api.rpc = async (method, params) => {
    if (method === 'model/list') return { data: [{ model: 'startup-history-model' }], nextCursor: null };
    if (method === 'thread/list' && params.sortKey === 'created_at') return new Promise(resolve => { finishModelHistory = resolve; });
    return { data: [], nextCursor: null };
  };
  api.pins = async () => []; api.connect = async () => ({});
  const acceptedConnection = { ...themeConnection, machine: 'access:test-slow-model-history', localCwd: '/accepted-project' };
  const reconnection = connect(acceptedConnection); await settle();
  check(state.connected && !state.connecting && state.options === acceptedConnection && !state.thread && !state.threads.length && !$('prompt').value && !drafts.suspended, 'An accepted connection failed to replace the old machine state or kept the composer locked');
  check(finishModelHistory && !$('new-chat').disabled && !$('prompt').disabled, 'The model-history lookup blocked the composer after connecting');
  await reconnection;
  finishModelHistory({ data: [{ model: 'startup-history-model', createdAt: 5 }], nextCursor: null }); await settle();
  check($('model').value === 'startup-history-model', 'Background model history did not update an untouched composer');
  newChatHistory.clear();
  const nextModelHistory = loadNewChatHistory();
  $('model').value = ''; $('model').dispatchEvent(new Event('change', { bubbles: true }));
  finishModelHistory({ data: [{ model: 'startup-history-model', createdAt: 5 }], nextCursor: null }); await nextModelHistory;
  check($('model').value === '', 'Background model history overrode a model chosen by the user');
  api.rpc = connectionRpc;
  if (connectionPins) api.pins = connectionPins; else delete api.pins;
  if (previousConnectApi) api.connect = previousConnectApi; else delete api.connect;
  $('settings-dialog').close(); $('error').hidden = true; state.connected = true;
  await savePreferences({ theme: 'system' }); applyTheme('system');
  results.push('themes preserve fonts and live chats; connected apps hide reconnect, active tasks block connection changes without losing state, and idle or disconnected connections still work');

  {
    const options = state.options, connectBefore = api.connect, rpcBefore = api.rpc;
    resetThread(); state.active.clear(); state.queues.clear(); state.threads = [];
    const codex = { id: 'codex', name: 'Codex', enabled: true, available: true, connected: true };
    state.options = { ...options, agents: [codex], providerOptions: { codex: { enabled: true, executablePath: '' } } };
    $('prompt').value = 'Keep this draft with every agent disabled'; const session = state.options;
    let rpcCalls = 0, rejectSearch;
    api.rpc = async () => { rpcCalls++; return new Promise((_resolve, reject) => { rejectSearch = reject; }); };
    api.connect = async next => {
      handleNotification({ method: 'provider/closed', provider: 'codex', params: { provider: 'codex', reconfigured: true, disabled: true } });
      return { connected: false, options: { ...next, agents: [{ ...codex, enabled: false, connected: false }] } };
    };
    typeSearch('disable during search'); const searching = loadThreads();
    openSettings(); $('provider-settings').querySelector('input[data-provider="codex"]').checked = false;
    await $('settings-form').onsubmit({ preventDefault() {} });
    rejectSearch(new Error('Provider disabled')); await searching;
    check(!state.connected && state.options === session && rpcCalls === 1 && $('prompt').value === 'Keep this draft with every agent disabled' && state.options.providerOptions.codex.enabled === false && !$('settings-dialog').open, 'Disabling the last idle provider made catalog calls, discarded the draft, or failed to save an offline configuration');
    check(searchProgress.hidden && $('search').value === 'disable during search' && $('threads').textContent.includes('Connect to search conversations.'), 'Disabling the last provider left a search loading');
    $('search').value = '';
    api.connect = connectBefore; api.rpc = rpcBefore; state.options = options; state.connected = true; fillSettings(options);
  }
  results.push('all agents can be disabled without catalog requests or losing the current typed draft');

  resetThread(); state.active.clear(); state.queues.clear(); projects.expanded.clear();
  const focusOptions = state.options; state.options = { mode: 'local' }; state.connected = true;
  const expandedRapidcode = { id: 'expanded-rapidcode', name: 'Rapidcode', roots: [{ path: '/projects/rapidcode' }] };
  const expandedOther = { id: 'expanded-other', name: 'Other project', roots: [{ path: '/projects/other' }] };
  const rapidThreads = Array.from({ length: 60 }, (_, index) => ({ id: 'expanded-rapid-' + index, name: 'Rapidcode chat ' + index, projectId: expandedRapidcode.id, cwd: '/projects/rapidcode' }));
  const otherThread = { id: 'expanded-other-chat', name: 'Other project chat', projectId: expandedOther.id, cwd: '/projects/other' };
  const looseThread = { id: 'expanded-loose-chat', name: 'Unassigned chat', cwd: '/tmp' };
  const expansionCalls = [];
  api.rpc = async (method, params) => {
    expansionCalls.push({ method, params });
    if (method === 'project/list') return { data: [expandedRapidcode, expandedOther], nextCursor: null };
    if (method === 'thread/list' && params.projectId === expandedRapidcode.id) {
      const offset = Number(params.cursor || 0);
      const end = offset + params.limit;
      return { data: rapidThreads.slice(offset, end), nextCursor: end < rapidThreads.length ? String(end) : null };
    }
    if (method === 'thread/list') return { data: params.projectId === expandedOther.id ? [otherThread] : [looseThread], nextCursor: null };
    if (method === 'thread/read') return { thread: otherThread };
    return { data: [], nextCursor: null };
  };
  await loadProjects(); state.pinnedIds = new Set([otherThread.id]); state.pinnedThreads = new Map([[otherThread.id, otherThread]]);
  await loadThreads(); await openThread(otherThread); $('prompt').value = 'Keep my current draft';
  await expandProject(expandedRapidcode);
  const expandedGroup = () => $('threads').querySelector('[data-project-id="expanded-rapidcode"]');
  check(projects.expanded.has(expandedRapidcode.id) && expandedGroup().querySelectorAll('.thread').length === 30, 'Project did not expand inline to 30 conversations');
  check($('threads').querySelectorAll('.project-group').length === 2 && $('threads').textContent.includes('Other project chat') && $('threads').textContent.includes('Unassigned chat') && !document.getElementById('project-focus-bar'), 'Expanding a project hid other projects or opened a separate view');
  check(state.thread.id === otherThread.id && $('prompt').value === 'Keep my current draft', 'Expanding conversations changed the current chat or draft');
  check(expandedGroup().getBoundingClientRect().bottom > $('conversation-list').getBoundingClientRect().bottom, 'Expanded conversations did not fill the available sidebar height');
  await expandedGroup().querySelector('.project-more').onclick();
  check(expandedGroup().querySelectorAll('.thread').length === 60, 'Expanded project pagination lost conversations');
  showProjectMenu(expandedRapidcode, 50, 100); await $('open-project').onclick();
  check(!projects.expanded.has(expandedRapidcode.id) && expandedGroup().querySelectorAll('.thread').length === 5, 'Show fewer conversations did not restore the compact preview');
  showProjectMenu(expandedRapidcode, 50, 100); $('project-settings').click();
  check($('project-view-dialog').open && $('project-view-name').textContent === 'Rapidcode' && !$('startup-project').checked, 'Project settings did not show the selected project');
  $('startup-project').checked = true; await $('startup-project').onchange(); $('close-project-view').click();
  check(preferences.startupProjects[accessKey()] === expandedRapidcode.id, 'Startup expansion was not saved for this machine');
  projects.expanded.clear(); projects.selected = null; resetThread(); await loadProjects();
  Object.assign(preferences, await api.preferences()); await restoreStartupProject(); await loadThreads();
  check(projects.expanded.has(expandedRapidcode.id) && projects.selected === expandedRapidcode.id && expandedGroup().querySelectorAll('.thread').length === 30 && $('threads').querySelectorAll('.project-group').length === 2, 'Startup did not expand Rapidcode inline while keeping other projects available');
  state.options = { mode: 'ssh', host: 'expanded-remote', port: 22 }; projects.expanded.clear(); projects.selected = null;
  await restoreStartupProject(); check(!projects.expanded.size, 'Local startup expansion crossed machines');
  state.options = { mode: 'local' }; await restoreStartupProject();
  showProjectMenu(expandedRapidcode, 50, 100); $('project-settings').click();
  api.savePreferences = async () => { throw new Error('Cannot save startup project'); };
  $('startup-project').checked = false; await $('startup-project').onchange();
  check($('startup-project').checked && $('project-view-error').textContent.includes('Cannot save'), 'Failed startup save lost the previous preference');
  api.savePreferences = savePreferenceRpc; $('startup-project').checked = false; await $('startup-project').onchange();
  check(!preferences.startupProjects[accessKey()], 'Startup expansion could not be disabled');
  $('close-project-view').click(); await settle();
  const beforeStartupSend = expansionCalls.length;
  state.connecting = true; $('prompt').value = 'Do not send before the startup project is ready'; updateBusy(); await send();
  check(expansionCalls.length === beforeStartupSend && $('send').disabled && $('new-chat').disabled && $('prompt').value.includes('Do not send'), 'A message could run before startup project selection finished');
  state.connecting = false; $('prompt').value = '';
  projects.expanded.clear(); projects.data = []; projects.selected = null; state.options = focusOptions; state.pinnedIds.clear(); state.pinnedThreads.clear(); $('project-menu').hidden = true;
  results.push('projects expand inline with full-height conversation lists and pagination, preserve other projects and current drafts, and restore per-machine startup expansion');
  resetThread(); state.connected = true; state.options = { mode: 'local' };
  state.thread = { id: 'image-preview-chat', cwd: '/tmp/image project' };
  const imagePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
  const imageReads = [];
  api.readImage = async file => { imageReads.push(file); if (file.includes('missing')) throw new Error('File not found'); return imagePng; };
  const imageReply = renderItem({ id: 'image-markdown', type: 'agentMessage', text: 'Screenshot:\n\n![Sidebar preview](/tmp/preview%20shot.png)' });
  await imageReply.body.querySelector('.message-figure').imageReady;
  const previewImage = imageReply.body.querySelector('img');
  check(previewImage?.naturalWidth === 1 && previewImage.src === imagePng && imageReads[0] === '/tmp/preview shot.png', 'Local Markdown screenshot did not render');
  check(!imageReply.body.textContent.includes('Loading image'), 'Loaded screenshot kept its loading caption');
  previewImage.click();
  check($('image-preview-dialog').open && $('image-preview').src === imagePng && $('image-preview-title').textContent === 'Sidebar preview', 'Screenshot did not enlarge');
  $('close-image-preview').click();
  check(!$('image-preview-dialog').open, 'Screenshot preview did not close');
  const savedImageOpenLink = api.openLink; let imageLinkOpens = 0;
  api.openLink = async () => { imageLinkOpens++; };
  markdown(imageReply.body, `[![Linked screenshot](${imagePng})](https://example.com/)`);
  await imageReply.body.querySelector('.message-figure').imageReady;
  imageReply.body.querySelector('img').click();
  check($('image-preview-dialog').open && imageLinkOpens === 0, 'Enlarging a linked screenshot also opened its URL');
  $('close-image-preview').click();
  if (savedImageOpenLink) api.openLink = savedImageOpenLink; else delete api.openLink;
  for (const source of ['shots/relative.png', 'file:///tmp/file%20url.png', 'C:/work/screenshot.png', 'sandbox:/tmp/sandbox.png']) {
    markdown(imageReply.body, `![Preview](${source})`);
    await imageReply.body.querySelector('.message-figure').imageReady;
    check(imageReply.body.querySelector('img')?.naturalWidth === 1, `Image source did not load: ${source}`);
  }
  check(imageReads.includes('/tmp/image project/shots/relative.png') && imageReads.includes('/tmp/file url.png') && imageReads.includes('C:/work/screenshot.png') && imageReads.includes('/tmp/sandbox.png'), 'Image paths did not use the conversation workspace');
  markdown(imageReply.body, '![A](/tmp/shared.png) ![B](/tmp/shared.png)');
  await Promise.all([...imageReply.body.querySelectorAll('.message-figure')].map(figure => figure.imageReady));
  check(imageReads.filter(file => file === '/tmp/shared.png').length === 1, 'Repeated screenshot reads were not coalesced');
  const readCount = imageReads.length;
  for (const source of ['https://example.com/tracker.png', 'javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz4=']) {
    const figure = messageImage(source); await figure.imageReady;
    check(!figure.querySelector('img') && figure.textContent.includes('Could not load image'), 'Unsafe image did not show a safe fallback');
  }
  check(imageReads.length === readCount, 'Unsafe images reached the filesystem bridge');
  markdown(imageReply.body, '![Missing](/tmp/missing.png)');
  await imageReply.body.querySelector('.message-figure').imageReady;
  check(imageReply.body.textContent.includes('File not found'), 'Missing screenshot disappeared without an explanation');
  results.push('Markdown screenshots load from local paths, file URLs, and workspace-relative paths, coalesce reads, enlarge, and reject unsafe sources with visible failures');

  for (const item of [
    { id: 'image-view', type: 'imageView', path: '/tmp/tool-view.png' },
    { id: 'image-generation', type: 'imageGeneration', status: 'completed', result: imagePng.split(',')[1] },
    { id: 'mcp-image', type: 'mcpToolCall', result: { content: [{ type: 'image', mimeType: 'image/png', data: imagePng.split(',')[1] }] } },
    { id: 'function-image', type: 'functionCallOutput', output: [{ type: 'input_image', image_url: imagePng }] },
    { id: 'dynamic-image', type: 'dynamicToolCall', contentItems: [{ type: 'inputImage', imageUrl: imagePng }] },
    { id: 'user-local-image', type: 'userMessage', content: [{ type: 'localImage', path: '/tmp/user-image.png' }] }
  ]) {
    const record = renderItem(item);
    await record.body.querySelector('.message-figure').imageReady;
    check(record.body.querySelector('img')?.naturalWidth === 1, `Tool/history image did not render: ${item.type}`);
    if (record.element.tagName === 'DETAILS') {
      check(record.element.open && record.group.open && !record.body.textContent.includes(imagePng.split(',')[1]), 'Tool image was hidden or exposed a base64 dump');
      record.group.firstElementChild.click();
      renderItem(item);
      check(!record.group.open, 'Repeated image updates reopened a manually collapsed activity log');
    }
  }
  let finishImage;
  api.readImage = () => new Promise(resolve => { finishImage = resolve; });
  const staleFigure = messageImage('/tmp/stale-image.png');
  state.options = { mode: 'ssh', host: 'another-machine' }; finishImage(imagePng);
  await staleFigure.imageReady;
  check(!staleFigure.querySelector('img'), 'An image response crossed machines');
  results.push('native image-view, generated images, MCP/function/dynamic image outputs, and saved image attachments render inline without crossing machine changes');

  resetThread(); state.options = { mode: 'ssh', host: 'archive-test', port: 22 }; state.connected = true;
  const archiveUnreadStorage = accessKey() + ':unread';
  state.active.clear(); state.queues.clear(); state.dispatching.clear(); state.commandBusy = false; projects.data = []; projects.expanded.clear();
  const archiveA = { id: 'archive-pinned', name: 'Archive this pinned chat', cwd: '/tmp' };
  const archiveB = { id: 'archive-selected', name: 'Keep this selected chat', cwd: '/tmp' };
  const archiveC = { id: 'archive-failure', name: 'Keep after failure', cwd: '/tmp' };
  const archiveCalls = []; const archived = new Set();
  const archiveRpc = async (method, params) => {
    archiveCalls.push({ method, params });
    if (method === 'thread/archive') { archived.add(params.threadId); return {}; }
    if (method === 'thread/list') return { data: [archiveA, archiveB, archiveC].filter(thread => !archived.has(thread.id)), nextCursor: null };
    if (method === 'thread/read') return { thread: [archiveA, archiveB, archiveC].find(thread => thread.id === params.threadId) };
    return { data: [], nextCursor: null };
  };
  api.rpc = archiveRpc;
  state.threads = [archiveA, archiveB, archiveC]; state.pinnedIds = new Set([archiveA.id]); state.pinnedThreads = new Map([[archiveA.id, archiveA]]);
  await openThread(archiveB); $('prompt').value = 'Keep my draft';
  setUnread(archiveA.id, true); state.completions.set(queueKey(archiveA.id), 'completed');
  showThreadMenu(archiveA, 100, 100);
  check(!$('archive-conversation').disabled, 'Idle conversation cannot be archived from its context menu');
  await $('archive-conversation').onclick();
  check(archived.has(archiveA.id) && archiveCalls.some(call => call.method === 'thread/archive' && call.params.threadId === archiveA.id), 'Archive did not target the context-menu conversation through the native API');
  check(!state.threads.some(thread => thread.id === archiveA.id) && !state.pinnedIds.has(archiveA.id) && !state.pinnedThreads.has(archiveA.id) && !state.unread.has(queueKey(archiveA.id)) && !state.completions.has(queueKey(archiveA.id)), 'Archived conversation retained a row, pin, or unread marker');
  check(state.thread.id === archiveB.id && $('prompt').value === 'Keep my draft', 'Archiving a background chat changed the selected conversation or draft');
  await archiveConversation(archiveB);
  check(!state.thread && !$('welcome').hidden && !state.threads.some(thread => thread.id === archiveB.id), 'Archiving the selected conversation did not return to a new chat');
  await openThread(archiveC); setUnread(archiveC.id, true); $('prompt').value = 'Preserve on failure';
  api.rpc = async (method, params) => { if (method === 'thread/archive') throw new Error('Archive unavailable'); return archiveRpc(method, params); };
  await archiveConversation(archiveC);
  check(state.thread.id === archiveC.id && state.threads.some(thread => thread.id === archiveC.id) && state.unread.has(queueKey(archiveC.id)) && $('prompt').value === 'Preserve on failure' && $('error-text').textContent.includes('Archive unavailable'), 'Failed archive changed conversation data or hid its error');
  api.rpc = archiveRpc;
  state.active.set(archiveC.id, 'archive-running');
  showThreadMenu(archiveC, 100, 100); const beforeArchiveGuard = archiveCalls.length;
  await archiveConversation(archiveC);
  check($('archive-conversation').disabled && archiveCalls.length === beforeArchiveGuard, 'Archive interrupted an active task');
  state.active.delete(archiveC.id);
  state.queues.set(queueKey(archiveC.id), { messages: [{ text: 'Keep queued message' }] });
  showThreadMenu(archiveC, 100, 100); await archiveConversation(archiveC);
  check($('archive-conversation').disabled && archiveCalls.length === beforeArchiveGuard, 'Archive discarded queued messages');
  state.queues.delete(queueKey(archiveC.id));
  state.nativeQueues.set(archiveC.id, { autoDrain: false, items: [{ queueItemId: 'paused-native-message', text: 'Keep native queued message' }] });
  showThreadMenu(archiveC, 100, 100); await archiveConversation(archiveC);
  check($('archive-conversation').disabled && $('archive-conversation').title.includes('queued messages') && archiveCalls.length === beforeArchiveGuard, 'Archive hid paused messages accepted by the provider');
  state.nativeQueues.delete(archiveC.id);
  let finishArchive;
  api.rpc = (method, params) => method === 'thread/archive' ? new Promise(resolve => { finishArchive = resolve; }) : archiveRpc(method, params);
  const pendingArchive = archiveConversation(archiveC);
  check(state.commandBusy && state.archiving.threadId === archiveC.id, 'Archive did not guard its pending operation');
  state.options = { mode: 'ssh', host: 'other-archive-machine', port: 22 }; state.archiving = null; state.commandBusy = false;
  state.threads = [{ ...archiveC, name: 'Same ID on another machine' }]; setThread(state.threads[0]);
  finishArchive({}); await pendingArchive;
  check(state.thread?.name === 'Same ID on another machine' && state.threads.length === 1, 'A late archive response changed another machine');
  localStorage.removeItem(archiveUnreadStorage); $('error').hidden = true;
  results.push('right-click archive uses native history archiving, clears pins and read markers, preserves background drafts and failures, protects active/queued work, and ignores stale machine responses');

  {
    const priorOptions = state.options;
    const chat = { id: 'agent:sample:thread:app-only-archive', provider: 'sample', name: 'Archive in this app', cwd: '/tmp' }, calls = [];
    state.options = { mode: 'local', agents: [{ id: 'sample', name: 'Sample', connected: true, methods: ['thread/list'] }] };
    resetThread(); state.threads = [chat]; setThread(chat);
    api.rpc = async (method, params) => { calls.push({ method, params }); return method === 'thread/list' ? { data: [], nextCursor: null } : {}; };
    await archiveConversation(chat);
    check(calls.some(call => call.method === 'thread/archive' && call.params.threadId === chat.id) && !state.thread && !state.threads.some(thread => thread.id === chat.id), 'Provider capability checks blocked archiving in the app');
    state.options = priorOptions;
  }
  results.push('app-owned archiving works when the selected provider has no native archive method');

  state.options = { mode: 'local' }; state.connected = true; resetThread();
  const scheduleThread = { id: 'scheduled-ui', cwd: '/tmp', name: 'Scheduled UI' }; setThread(scheduleThread);
  const scheduledRecords = [
    { id: 'scheduled-pending', threadId: scheduleThread.id, status: 'pending', runAt: new Date(Date.now() + 43200000).toISOString(), prompt: '<img src=x> ' + 'Check in twelve hours. '.repeat(50) },
    { id: 'scheduled-other', threadId: 'another-chat', status: 'pending', runAt: new Date().toISOString(), prompt: 'Other chat' },
    { id: 'scheduled-uncertain', threadId: scheduleThread.id, status: 'unconfirmed', runAt: new Date().toISOString(), prompt: 'Possibly sent', error: 'Check history before rescheduling' },
    { id: 'scheduled-sent', threadId: scheduleThread.id, status: 'sent', runAt: new Date().toISOString(), prompt: 'Already delivered' }
  ];
  api.scheduledTasks = async () => structuredClone(scheduledRecords);
  api.cancelScheduledTask = async id => { scheduledRecords.find(task => task.id === id).status = 'cancelled'; };
  let sendScheduledNow;
  api.sendScheduledTaskNow = id => new Promise(resolve => {
    sendScheduledNow = () => { scheduledRecords.find(task => task.id === id).runAt = new Date().toISOString(); resolve(); };
  });
  await refreshSchedules();
  check(!$('scheduled-messages').hidden && $('scheduled-messages').children.length === 2 && !$('scheduled-messages').querySelector('img') && $('scheduled-messages').textContent.includes('Unconfirmed; check history'), 'Scheduled rows mixed chats, exposed markup, hid uncertainty, or retained delivered tasks');
  {
    const container = $('scheduled-messages');
    const cancel = container.querySelector('[aria-label="Cancel scheduled message"]');
    const row = cancel.closest('.scheduled-message'), label = row.querySelector('.scheduled-copy');
    check(label.scrollWidth > label.clientWidth && container.scrollWidth === container.clientWidth && cancel.getBoundingClientRect().right <= container.getBoundingClientRect().right, 'A long scheduled message pushed its cancel button outside the visible row');
    const now = Date.now(), time = row.querySelector('time');
    check(time.dateTime === scheduledRecords[0].runAt && time.textContent.endsWith(' left') && row.textContent.includes('Send now'), 'The pending schedule omitted its countdown or send control');
    const tomorrow = new Date(now + 86400000);
    check(scheduledTimeLabel(now + 65 * 60000, now) === '1h 5m left' && scheduledTimeLabel(now + 1000, now) === '<1m left'
      && scheduledTimeLabel(tomorrow, now) === tomorrow.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      && scheduledTimeLabel(now, now) === 'Due now', 'Scheduled countdown formatting mishandled a boundary');
    const edit = row.querySelector('[aria-label="Edit scheduled message"]'); edit.focus();
    time.dateTime = new Date(now).toISOString(); refreshScheduledTimes();
    check(time.textContent === 'Due now' && document.activeElement === edit, 'The live countdown did not update in place');
    time.dateTime = scheduledRecords[0].runAt; refreshScheduledTimes();
    updateBusy(scheduleThread.id);
    check(container.contains(row) && document.activeElement === edit, 'A live update replaced the schedule editor button or lost its focus');
    const originalSchedules = renderSchedules, originalIndicators = renderThreadIndicators;
    let renders = 0, indicators = 0;
    renderSchedules = () => { renders++; originalSchedules(); };
    renderThreadIndicators = () => { indicators++; originalIndicators(); };
    try {
      for (let index = 0; index < 8; index++) await refreshSchedules();
      check(renders === 0 && indicators === 0 && container.contains(row) && document.activeElement === edit, 'Unchanged schedule snapshots rebuilt rows or lost keyboard focus');
      scheduledRecords[0].error = 'Temporary connection error';
      scheduledRecords[0].retryAt = now + 60000;
      scheduledRecords[0].prompt += ' updated'; await refreshSchedules();
      check(renders === 1 && indicators === 1 && label.textContent.includes('updated') && label.title.includes('Temporary connection error'), 'A changed schedule did not update its label and sidebar');
      check(container.contains(row) && row.querySelector('[aria-label="Edit scheduled message"]') === edit && document.activeElement === edit, 'A scheduler retry replaced the Edit control or lost its focus');
    } finally { renderSchedules = originalSchedules; renderThreadIndicators = originalIndicators; }
  }
  {
    const task = scheduledRecords[0];
    task.cwd = scheduleThread.cwd;
    task.message = { text: task.prompt, images: [{ name: 'kept-scheduled.png' }], input: [{ type: 'text', text: task.prompt }, { type: 'skill', name: 'cr', path: '/skills/cr/SKILL.md' }] };
    const locks = []; const priorLock = api.editLock;
    api.editLock = async (threadId, token) => { locks.push({ threadId, token }); return token ? undefined : 'schedule-lock'; };
    api.scheduledTask = async (id, token) => { check(id === task.id && token === 'schedule-lock', 'Scheduled editor read without its lock'); return structuredClone(task); };
    let savedEdit;
    api.editScheduledTask = async (id, patch, token) => { savedEdit = { id, patch, token }; Object.assign(task, { prompt: patch.text, runAt: patch.runAt }); };
    state.active.set(scheduleThread.id, 'scheduled-edit-running');
    await $('scheduled-messages').querySelector('[aria-label="Edit scheduled message"]').onclick();
    check($('edit-schedule-dialog').open && $('scheduled-text').value === task.prompt && $('scheduled-attachments').textContent.includes('kept-scheduled.png'), 'Scheduled editor did not open while another turn was running or hid its attachments');
    const originalTime = task.runAt;
    $('scheduled-text').value = 'Edited scheduled $cr';
    const newline = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }); $('scheduled-text').dispatchEvent(newline);
    check(!newline.defaultPrevented && !savedEdit, 'Shift+Enter submitted the scheduled editor');
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }); $('scheduled-text').dispatchEvent(enter); await settle();
    check(enter.defaultPrevented && !$('edit-schedule-dialog').open && savedEdit?.patch.text === 'Edited scheduled $cr' && savedEdit.patch.runAt === originalTime && savedEdit.patch.skills[0]?.path === '/skills/cr/SKILL.md', 'Enter did not save the scheduled text/skills or changed its original exact send time');
    await new Promise(resolve => setTimeout(resolve, 0));
    check(locks.some(lock => lock.token === 'schedule-lock'), 'Closing the scheduled editor kept delivery locked');
    await openScheduledEdit(task);
    const nextTime = new Date(Date.now() + 86400000); nextTime.setMinutes(nextTime.getMinutes() - nextTime.getTimezoneOffset());
    $('scheduled-time').value = nextTime.toISOString().slice(0, 16);
    await $('edit-schedule-form').onsubmit({ preventDefault() {} });
    check(savedEdit.patch.runAt === new Date($('scheduled-time').value).toISOString() && task.runAt !== originalTime, 'Changing a scheduled send time did not save the local date correctly');
    await new Promise(resolve => setTimeout(resolve, 0));
    const previousSkillRpc = api.rpc;
    slash.cwd = null; slash.skills = [];
    task.message.input = task.message.input.filter(part => part.type !== 'skill');
    api.rpc = async (method, params) => method === 'skills/list' ? { data: [{ skills: [{ name: 'cr', path: '/fresh/cr/SKILL.md' }] }] } : previousSkillRpc(method, params);
    await openScheduledEdit(task); $('scheduled-text').value = 'Newly added $cr';
    await $('edit-schedule-form').onsubmit({ preventDefault() {} });
    check(savedEdit.patch.skills.some(skill => skill.name === 'cr' && skill.path === '/fresh/cr/SKILL.md'), 'Adding a skill to a scheduled message with an empty skill cache did not bind its installed skill');
    api.rpc = previousSkillRpc;
    const scheduledPrompt = task.prompt;
    api.editScheduledTask = async () => { throw new Error('Schedule save failed'); };
    await openScheduledEdit(task); $('scheduled-text').value = 'Keep this failed edit';
    await $('edit-schedule-form').onsubmit({ preventDefault() {} });
    check($('edit-schedule-dialog').open && $('scheduled-text').value === 'Keep this failed edit' && $('edit-schedule-error').textContent.includes('Schedule save failed') && task.prompt === scheduledPrompt, 'A failed scheduled edit closed the form, lost its text, or changed the saved task');
    $('cancel-schedule-edit').click(); await new Promise(resolve => setTimeout(resolve, 0));
    const normalLock = api.editLock, normalRead = api.scheduledTask;
    await openScheduledEdit(task);
    const closed = new Promise(resolve => $('edit-schedule-dialog').addEventListener('close', resolve, { once: true }));
    closeScheduledEditor();
    let finishLock;
    const released = [];
    api.editLock = (_id, token) => token ? (released.push(token), Promise.resolve()) : new Promise(resolve => { finishLock = resolve; });
    api.scheduledTask = async () => structuredClone(task);
    const reopening = openScheduledEdit(task), reopeningTarget = schedules.editing;
    await closed;
    check(schedules.editing === reopeningTarget, 'The previous close event cancelled the next editor while its lock was pending');
    finishLock('reopened-schedule-lock'); await reopening;
    check($('edit-schedule-dialog').open && schedules.editing === reopeningTarget && !released.length, 'Reopening the scheduled editor lost its dialog or released its new lock');
    closeScheduledEditor();
    check(released.join() === 'reopened-schedule-lock', 'Closing the reopened editor did not release its own lock');
    api.editLock = normalLock;
    for (const [runAt, localTime] of [['2026-03-08T07:30:00.000Z', '2026-03-08T03:30'], ['2026-11-01T06:30:00.000Z', '2026-11-01T01:30']]) {
      api.scheduledTask = async () => ({ ...structuredClone(task), runAt });
      await openScheduledEdit(task);
      check($('scheduled-time').value === localTime, 'Scheduled time changed across a daylight-saving boundary: ' + runAt);
      closeScheduledEditor();
    }
    api.scheduledTask = normalRead;
    state.active.delete(scheduleThread.id); api.editLock = priorLock;
  }
  results.push('pending scheduled messages edit text and local send time while work runs; Enter saves, Shift+Enter stays multiline, skills and exact unchanged times remain, failures preserve edits, and closing releases delivery locks');
  results.push('scheduled editors reopen while lock acquisition is pending without stale close events interfering, and show correct local times across spring and fall daylight-saving changes');
  state.threads = [scheduleThread]; renderThreads();
  check($('threads').querySelector('.thread-schedule')?.title.includes('scheduled message'), 'Conversation list did not show a scheduled-message clock');
  check(!canArchiveConversation(scheduleThread), 'A chat with pending scheduled work can be archived');
  state.options = { mode: 'ssh', host: 'schedule-test', port: 22 }; renderSchedules();
  check($('scheduled-messages').hidden, 'Local scheduled messages appeared on a remote machine');
  state.options = { mode: 'local' }; setThread({ ...scheduleThread, id: 'no-schedules' });
  check($('scheduled-messages').hidden, 'Scheduled messages followed selection into a different chat');
  setThread(scheduleThread);
  const sendNowButton = () => [...$('scheduled-messages').querySelectorAll('button')].find(button => button.textContent === 'Send now');
  const advancing = sendNowButton().onclick();
  renderSchedules();
  check(sendNowButton().disabled && typeof sendScheduledNow === 'function', 'Refreshing let a second click request the same scheduled message');
  sendScheduledNow(); await advancing;
  check($('scheduled-messages').querySelector('time').textContent === 'Due now' && scheduledRecords[1].threadId === 'another-chat', 'Send now did not advance the selected schedule');
  delete api.sendScheduledTaskNow;
  const cancelScheduled = api.cancelScheduledTask;
  api.cancelScheduledTask = async () => { throw new Error('Schedule cancellation failed'); };
  await $('scheduled-messages').querySelector('[aria-label="Cancel scheduled message"]').onclick();
  check($('scheduled-messages').children.length === 2 && !$('error').hidden, 'A failed cancellation lost its scheduled prompt');
  api.cancelScheduledTask = cancelScheduled;
  await $('scheduled-messages').querySelector('[aria-label="Cancel scheduled message"]').onclick();
  check($('scheduled-messages').children.length === 1 && scheduledRecords[0].status === 'cancelled' && canArchiveConversation(scheduleThread), 'Scheduled cancellation did not update its row or release the archive guard');
  let finishSchedules;
  api.scheduledTasks = () => new Promise(resolve => { finishSchedules = resolve; });
  const staleSchedules = refreshSchedules();
  api.scheduledTasks = async () => [];
  handleNotification({ method: 'scheduler/updated', params: {} }); await settle();
  finishSchedules(scheduledRecords); await staleSchedules;
  check($('scheduled-messages').hidden && schedules.tasks.length === 0, 'A stale schedule response restored cancelled or delivered work');
  check(!$('threads').querySelector('.thread-schedule'), 'Conversation clock survived cancellation/delivery');
  $('error').hidden = true;
  results.push('scheduled prompts show their time and cancellation in the correct local chat, protect archiving, preserve failures and unconfirmed delivery, and ignore stale updates');
  results.push('scheduled prompts show remaining time and can be advanced once without replacing the remaining controls');

  const scheduledSends = []; const scheduledCalls = [];
  api.rpc = async (method, params) => { scheduledCalls.push({ method, params }); return { turn: { id: 'schedule-send-now', status: 'inProgress' } }; };
  api.scheduleMessage = async (message, hours) => { scheduledSends.push({ message: structuredClone(message), hours }); };
  state.owned.clear(); state.active.clear(); state.queues.clear(); state.threads = [scheduleThread]; setThread(scheduleThread);
  $('model').replaceChildren(new Option('Scheduled model', 'scheduled-model')); $('model').value = 'scheduled-model';
  $('permissions').value = 'read-only';
  $('send-time').value = '24'; $('prompt').value = 'Send tomorrow';
  state.images = [{ name: 'later.png', url: imagePng, size: 1 }];
  await send();
  check(scheduledSends.length === 1 && scheduledSends[0].hours === 24 && scheduledSends[0].message.input.some(part => part.type === 'image') && scheduledSends[0].message.turnSettings.model === 'scheduled-model' && !scheduledCalls.length, 'Scheduled Send dispatched immediately, claimed a writer, or dropped attachments/settings');
  check(!$('prompt').value && !state.images.length && $('send-time').value === '0', 'Scheduling did not clear the saved draft and restore Now');
  api.scheduleMessage = async () => { throw new Error('Schedule write failed'); };
  $('send-time').value = '168'; $('prompt').value = 'Keep this scheduled draft';
  await send();
  check($('prompt').value === 'Keep this scheduled draft' && $('send-time').value === '168' && scheduledSends.length === 1, 'Failed scheduling lost the draft or selected time');
  state.owned.add(scheduleThread.id); state.active.set(scheduleThread.id, 'busy-schedule-chat'); updateBusy();
  check($('send').textContent === '↑' && $('send').getAttribute('aria-label') === 'Send message' && !$('send').classList.contains('queue-send'), 'Send changed into a Queue button while working');
  $('send-time').value = '0'; $('prompt').value = 'Send after this turn'; await send();
  check(state.queues.get(queueKey(scheduleThread.id))?.messages[0].text === 'Send after this turn' && !scheduledCalls.length, 'Now stopped preserving ordinary follow-up queue behavior');
  $('prompt').value = ''; $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
  check($('send').type === 'button' && $('send').getAttribute('aria-label') === 'Stop task' && $('send').textContent === '■', 'Empty prompt did not turn the running chat action into Stop');
  $('prompt').value = 'Another message'; $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
  check($('send').type === 'submit' && $('send').textContent === '↑', 'Typing did not change Stop back to Send immediately');
  $('prompt').value = '  \n'; $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
  check($('send').type === 'button', 'Whitespace counted as a message draft');
  state.images = [{ name: 'only-image.png', url: imagePng, size: 1 }]; renderImages(); updateBusy();
  check($('send').type === 'submit' && $('send').textContent === '↑', 'An image-only message showed Stop instead of Send');
  state.images = []; renderImages(); $('prompt').value = ''; updateBusy();
  state.owned.delete(scheduleThread.id); updateBusy();
  check($('send').type === 'submit', 'An external writer exposed Stop');
  state.owned.add(scheduleThread.id); updateBusy();
  let finishInterrupt; const interruptCalls = [];
  api.rpc = (method, params) => { interruptCalls.push({ method, params }); return new Promise(resolve => { finishInterrupt = resolve; }); };
  $('prompt').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await settle();
  check(!interruptCalls.length, 'Enter in an empty composer interrupted the running task');
  $('send').click(); $('send').click(); await settle();
  check(interruptCalls.length === 1 && interruptCalls[0].method === 'turn/interrupt' && interruptCalls[0].params.threadId === scheduleThread.id && interruptCalls[0].params.turnId === 'busy-schedule-chat' && $('send').disabled, 'Stop submitted a message, targeted the wrong turn, or sent duplicate interrupts');
  finishInterrupt({}); await settle();
  check(!$('send').disabled && !$('prompt').value, 'Interrupt acknowledgement left the action disabled or changed the draft');
  state.active.delete(scheduleThread.id); updateBusy();
  check($('send').type === 'submit' && $('send').textContent === '↑', 'An idle chat still showed Stop');
  results.push('the main action switches between Stop and Send on live input, preserves image drafts, ignores empty Enter, targets owned turns only, and coalesces pending interrupts');
  check([...$('send-time').options].some(option => option.value === '1') && [...$('send-time').options].some(option => option.value === '168'), 'The delay selector is missing its one-hour or seven-day choices');
  resetThread(); state.active.clear(); state.queues.clear(); $('error').hidden = true;
  scheduledCalls.length = 0;
  api.rpc = async (method, params) => { scheduledCalls.push({ method, params }); return method === 'thread/start' ? { thread: { id: 'scheduled-new-chat', cwd: '/tmp', preview: '' } } : {}; };
  api.scheduleMessage = async (message, hours) => { scheduledSends.push({ message, hours }); };
  $('send-time').value = '48'; $('prompt').value = 'First message in two days'; await send();
  check(scheduledCalls.map(call => call.method).join(',') === 'thread/start,thread/name/set' && scheduledSends.at(-1).message.thread.id === 'scheduled-new-chat' && scheduledSends.at(-1).hours === 48 && $('send-time').value === '0', 'A scheduled first message was sent early, lost its target, or did not persist the empty conversation');
  results.push('Send time defaults to Now, schedules without executing or claiming writers, preserves attachments/model/access, retains failed drafts, resets after scheduling, and keeps Send unchanged while busy');

  const draftData = new Map(); const draftLast = new Map(); const draftWrites = [];
  const draftId = target => JSON.stringify([target.machine, target.kind, target.threadId || [target.cwd, target.projectId || null], target.itemId || null]);
  api.draft = target => { if (target.kind === 'composer') draftLast.set(target.machine, structuredClone(target)); return structuredClone(draftData.get(draftId(target)) || null); };
  let draftChecks = 0;
  api.draftIndicators = async (machine, ids) => {
    draftChecks++;
    return ids.filter(threadId => {
      const value = draftData.get(draftId({ machine, kind: 'composer', threadId }));
      return Boolean(value && (value.text.trim() || value.images.length));
    });
  };
  api.saveDraft = (target, patch) => {
    draftWrites.push(structuredClone({ target, patch }));
    const value = { text: '', images: [], ...draftData.get(draftId(target)), ...structuredClone(patch), revision: crypto.randomUUID() };
    const empty = target.kind === 'composer' && !value.text && !value.images.length;
    if (empty) draftData.delete(draftId(target)); else draftData.set(draftId(target), value);
    draftLast.set(target.machine, structuredClone(target));
    return empty ? null : value.revision;
  };
  api.clearDraft = target => { draftData.delete(draftId(target)); if (target.kind !== 'composer') draftLast.set(target.machine, { ...target, kind: 'composer', itemId: null }); };
  api.lastDraft = machine => { const target = draftLast.get(machine); const draft = target && draftData.get(draftId(target)); return draft ? structuredClone({ target, draft }) : null; };
  api.moveDraft = (source, target, revision) => {
    const value = draftData.get(draftId(source));
    if (!value || revision !== undefined && (revision !== value.revision || draftData.has(draftId(target)))) return null;
    const moved = api.saveDraft(target, value);
    api.clearDraft(source);
    return moved;
  };
  api.consumeDraft = (target, revision) => {
    const saved = api.draft(target);
    if (saved && saved.revision !== revision) return false;
    api.clearDraft(target);
    return true;
  };
  api.saveDraftIfEmpty = (target, patch) => api.draft(target) ? null : api.saveDraft(target, patch);
  api.draftRevision = target => draftData.get(draftId(target))?.revision ?? null;
  state.active.clear(); state.owned.clear(); state.queues.clear(); projects.data = [];
  state.options = { mode: 'local' }; state.connected = true; resetThread();
  const draftA = { id: 'draft-a', cwd: '/tmp/draft-a', projectId: 'draft-project-a', model: 'native-model', reasoningEffort: 'max', historyMode: 'paginated' };
  const draftB = { id: 'draft-b', cwd: '/tmp/draft-b', projectId: 'draft-project-b', historyMode: 'paginated' };
  state.threads = [draftA, draftB]; renderThreads();
  const draftRow = id => [...$('threads').querySelectorAll('.thread')].find(button => button.dataset.threadId === id);
  const draftNativeCalls = []; let failDraftSend = true;
  let newDraftThread = { id: 'draft-new-thread', cwd: '/tmp/new-draft', historyMode: 'paginated' };
  api.rpc = async (method, params) => {
    draftNativeCalls.push({ method, params });
    if (method === 'thread/read' || method === 'thread/resume') return { thread: params.threadId === newDraftThread.id ? { ...newDraftThread } : params.threadId === draftB.id ? draftB : draftA };
    if (method === 'thread/turns/list') return { data: [{ id: 'draft-edit-turn', status: 'completed', items: [{ id: 'draft-edit-prompt', type: 'userMessage', content: [{ type: 'text', text: 'Original saved message' }] }] }], nextCursor: null, receivedSequence: 100 };
    if (method === 'thread/start') return { thread: { ...newDraftThread } };
    if (method === 'skills/list') return { data: [{ skills: [{ name: 'review-draft', path: '/tmp/review-draft/SKILL.md' }] }] };
    if (method === 'turn/start') { if (failDraftSend) throw new Error('Draft send failed'); return { turn: { id: 'draft-sent', status: 'completed' } }; }
    return { data: [], nextCursor: null };
  };
  state.models = [{ model: 'draft-model', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }, { model: 'native-model', supportedReasoningEfforts: [{ reasoningEffort: 'high' }, { reasoningEffort: 'max' }] }];
  $('model').replaceChildren(new Option('Default', ''), new Option('Draft model', 'draft-model'), new Option('Native model', 'native-model'));
  await openThread(draftA);
  check($('effort').value === 'max', 'The chat did not start at its last-used reasoning level');
  $('effort').value = 'high'; $('effort').dispatchEvent(new Event('change', { bubbles: true }));
  const effortKey = reasoning.scope;
  await openThread(draftB);
  check($('effort').value === '', 'An explicit reasoning change leaked into another conversation');
  reasoning.choices.delete(effortKey);
  await openThread(draftA);
  check($('effort').value === 'high', 'Reopening an empty composer reset the selected reasoning to the last turn’s max');
  await openThread(draftB);
  const syncedTarget = { ...drafts.target, threadId: draftA.id, cwd: draftA.cwd, projectId: draftA.projectId };
  api.saveDraft(syncedTarget, { text: 'Synced draft', model: draftA.model, effort: 'max' });
  await openThread(draftA);
  renderModels();
  check($('prompt').value === 'Synced draft' && $('effort').value === 'max', 'The local reasoning preference overrode the synced draft after reopening or refreshing models');
  failDraftSend = false;
  await send();
  check(draftNativeCalls.findLast(call => call.method === 'turn/start')?.params.effort === 'max', 'The synced draft was sent with the local reasoning preference');
  check($('effort').value === 'high', 'Sending a synced draft left its effort selected for the next prompt');
  $('prompt').value = 'Follow-up after the synced draft'; await send();
  failDraftSend = true;
  check(draftNativeCalls.findLast(call => call.method === 'turn/start')?.params.effort === 'high', 'The follow-up inherited the sent draft’s effort');
  await openThread(draftB);
  api.saveDraft(syncedTarget, { text: 'Draft cleared on the other device', model: draftA.model, effort: 'max' });
  await openThread(draftA);
  check($('effort').value === 'max', 'The second synced draft did not apply its effort');
  api.clearDraft(syncedTarget);
  drafts.target = null; activateComposerDraft();
  check(!$('prompt').value && $('effort').value === 'high', 'Clearing a synced draft left its effort selected');
  api.saveDraft(syncedTarget, { text: '/status', model: draftA.model, effort: 'max' });
  drafts.target = null; activateComposerDraft();
  await send();
  $('command-dialog').close();
  check(!$('prompt').value && $('effort').value === 'high', 'Running a slash command left the consumed draft’s effort selected');
  api.saveDraft(syncedTarget, { text: '/skills', model: draftA.model, effort: 'max' });
  drafts.target = null; activateComposerDraft();
  await send();
  check($('prompt').value === '/' && $('effort').value === 'high', 'Opening the skill picker kept the consumed draft’s effort');
  await chooseSlash(slash.matches.find(entry => entry.skill?.name === 'review-draft'));
  failDraftSend = false;
  await send();
  failDraftSend = true;
  check(draftNativeCalls.findLast(call => call.method === 'turn/start')?.params.effort === 'high', 'The selected skill inherited the consumed draft’s effort');
  $('effort').value = ''; $('effort').dispatchEvent(new Event('change', { bubbles: true }));
  await openThread(draftB);
  await openThread(draftA);
  check($('effort').value === '', 'Reopening the conversation ignored the explicit default reasoning choice');
  localStorage.removeItem(effortKey);
  const ordinaryDraftThread = newDraftThread;
  const newEffortKey = reasoningKey(accessKey(), 'codex');
  const modelEffortKey = modelReasoningKey(accessKey(), 'codex', draftA.model);
  const recentModelsKey = accessKey() + ':new-chat-models';
  const recentModels = localStorage.getItem(recentModelsKey);
  for (const [id, effort] of [['high', 'high'], ['default', ''], ['untouched', null]]) {
    localStorage.removeItem(newEffortKey);
    localStorage.removeItem(modelEffortKey);
    newDraftThread = { ...draftA, id: 'new-schedule-' + id };
    resetThread();
    $('model').value = draftA.model; $('model').dispatchEvent(new Event('change', { bubbles: true }));
    if (effort !== null) {
      $('effort').value = 'max'; $('effort').dispatchEvent(new Event('change', { bubbles: true }));
      $('effort').value = effort; $('effort').dispatchEvent(new Event('change', { bubbles: true }));
    }
    $('send-time').value = '2'; $('prompt').value = 'Schedule a first message';
    const target = drafts.target;
    await openThread(draftB);
    projects.selected = target.projectId;
    resetThread(target.cwd);
    check($('prompt').value === 'Schedule a first message' && $('effort').value === (effort ?? '') && $('send-time').value === '2' && reasoning.draftEffort === effort, 'Reopening the draft lost its schedule or reasoning choice');
    await send();
    const scheduledEffortKey = reasoning.scope;
    check(scheduledSends.at(-1).message.turnSettings.effort === (effort || undefined), 'The scheduled first message lost its reasoning level');
    await openThread(draftB);
    reasoning.choices.delete(scheduledEffortKey);
    await openThread(newDraftThread);
    check($('effort').value === (effort ?? newDraftThread.reasoningEffort), 'The new scheduled chat did not respect the saved choice or report the provider’s effort');
    localStorage.removeItem(scheduledEffortKey);
  }
  localStorage.removeItem(modelEffortKey);
  if (recentModels === null) localStorage.removeItem(recentModelsKey); else localStorage.setItem(recentModelsKey, recentModels);
  newDraftThread = ordinaryDraftThread;
  await openThread(draftA);
  results.push('explicit reasoning survives reopening empty composers and newly scheduled chats; synced drafts keep their own reasoning through catalog refresh and send');
  $('model').value = 'draft-model'; $('model').dispatchEvent(new Event('change', { bubbles: true }));
  $('effort').value = 'high'; modes.plan = true; $('permissions').value = 'read-only'; $('send-time').value = '72';
  const rawDraft = '  Unsent A\nwith its final newline\n';
  const unrelatedDraftRow = new MutationObserver(() => {});
  unrelatedDraftRow.observe(draftRow(draftB.id), { attributes: true, childList: true, subtree: true });
  $('prompt').value = rawDraft; $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
  check(draftRow(draftA.id).querySelector('.thread-state.draft')?.title === 'Unsent prompt', 'Typing did not immediately mark the idle chat with an unsent prompt');
  check(unrelatedDraftRow.takeRecords().length === 0, 'Typing updated unrelated sidebar rows');
  unrelatedDraftRow.disconnect();
  state.active.set(draftA.id, 'draft-working-turn'); renderThreadIndicators();
  check(draftRow(draftA.id).querySelector('.thread-state.working') && draftRow(draftA.id).title.includes('Unsent prompt'), 'An unsent prompt hid the running spinner or lost its tooltip');
  state.active.delete(draftA.id); state.unread.add(queueKey(draftA.id)); state.completions.set(queueKey(draftA.id), 'completed'); renderThreadIndicators();
  check(draftRow(draftA.id).querySelector('.thread-state.draft') && draftRow(draftA.id).classList.contains('unread') && draftRow(draftA.id).title.includes('Unread'), 'A completed or unread chat concealed its unsent draft or lost unread state');
  state.unread.delete(queueKey(draftA.id)); state.completions.delete(queueKey(draftA.id));
  $('prompt').value = ' \n '; $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
  check(!draftRow(draftA.id).querySelector('.thread-state.draft'), 'Whitespace-only input kept the draft dot');
  $('prompt').value = rawDraft; $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
  state.images = [{ name: 'unsent.png', url: imagePng, size: 1 }]; renderImages();
  const writesBeforeTyping = draftWrites.length;
  $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
  check(draftWrites.length === writesBeforeTyping, 'Unchanged input rewrote the saved draft');
  $('prompt').value = rawDraft + 'last character'; $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
  check(!draftData.get(draftId(drafts.target)).text.endsWith('last character'), 'Typing synchronously saved a draft');
  saveComposerDraft(true);
  check(draftData.get(draftId(drafts.target)).text.endsWith('last character') && !('images' in draftWrites.at(-1).patch), 'Idle saving lost the last keystroke or resent image data');
  $('prompt').value = rawDraft; $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
  await openThread(draftB); check(!$('prompt').value && !state.images.length, 'A draft leaked into another conversation');
  check(draftRow(draftA.id).querySelector('.thread-state.draft') && !draftRow(draftB.id).querySelector('.thread-state.draft'), 'Switching chats lost a background draft marker or marked an empty prompt');
  $('prompt').value = 'Draft B'; $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
  await openThread(draftA);
  check($('prompt').value === rawDraft && state.images[0]?.url === imagePng && $('send-time').value === '72' && $('model').value === 'draft-model' && $('effort').value === 'high' && modes.plan, 'Chat switching lost draft text, images, schedule, model or Plan mode');
  drafts.suspended = true; drafts.target = null; drafts.snapshot = null; state.thread = null; state.images = []; $('prompt').value = ''; drafts.suspended = false;
  const beforeDraftRestart = draftNativeCalls.length;
  await restoreLastDraft();
  check(state.thread.id === draftA.id && $('prompt').value === rawDraft && state.images[0]?.url === imagePng && $('model').value === 'draft-model', 'Restart did not reopen the last unsent conversation draft or native metadata overwrote its model');
  check(!draftNativeCalls.slice(beforeDraftRestart).some(call => ['turn/start', 'thread/resume'].includes(call.method)), 'Restoring a typed draft sent it or claimed its writer');
  drafts.pending.clear(); refreshDraftIndicators(); await settle();
  const checksAfterReload = draftChecks; renderThreadIndicators(); renderThreadIndicators();
  check(draftRow(draftA.id).querySelector('.thread-state.draft') && draftRow(draftB.id).querySelector('.thread-state.draft') && draftChecks === checksAfterReload, 'Reloading lost saved draft markers or repeatedly reread draft files');
  const localOptions = state.options; state.options = { mode: 'ssh', host: 'draft-indicator-other-host', port: 22 }; renderThreadIndicators();
  check(!draftRow(draftA.id).querySelector('.thread-state.draft') && !draftRow(draftB.id).querySelector('.thread-state.draft'), 'Unsent draft markers crossed machines');
  state.options = localOptions; renderThreadIndicators();
  saveComposerDraft(); drafts.target = null; state.thread = null; state.options = { mode: 'ssh', host: 'draft-host', port: 22 }; $('workspace').value = '/remote'; resetThread();
  $('prompt').value = 'Remote draft'; $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
  saveComposerDraft(); drafts.target = null; state.thread = null; state.options = { mode: 'local' }; await restoreLastDraft();
  check($('prompt').value === rawDraft && api.lastDraft('access:draft-host:22').draft.text === 'Remote draft', 'Drafts crossed machines');
  projects.selected = 'new-project-one'; $('workspace').value = '/tmp/new-draft'; resetThread();
  const newDraftText = '  New project draft\n'; $('prompt').value = newDraftText; $('send-time').value = '168'; $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
  const newTarget = structuredClone(drafts.target);
  projects.selected = 'new-project-two'; $('workspace').value = '/tmp/other-draft'; resetThread();
  check(!$('prompt').value, 'New-chat drafts leaked between projects');
  $('prompt').value = 'Other project'; $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
  projects.selected = 'new-project-one'; $('workspace').value = '/tmp/new-draft'; resetThread();
  check($('prompt').value === newDraftText && $('send-time').value === '168', 'A new-chat project draft lost its text or send-time choice');
  $('send-time').value = '0'; $('send-time').dispatchEvent(new Event('change', { bubbles: true }));
  await send();
  check(state.thread.id === 'draft-new-thread' && $('prompt').value === newDraftText && !draftData.has(draftId(newTarget)) && draftData.get(draftId(drafts.target)).text === newDraftText, 'A failed first send lost its exact draft or left it under the old new-chat key');
  failDraftSend = false; await send();
  check(!draftData.has(draftId(drafts.target)) && draftData.get(draftId({ machine: 'access:local', kind: 'composer', threadId: draftB.id })).text === 'Draft B', 'Successful sending retained the sent draft or deleted another conversation’s draft');
  const draftRpc = api.rpc;
  let finishThreadCreation;
  api.rpc = (method, params) => method === 'thread/start'
    ? new Promise(resolve => { finishThreadCreation = resolve; }) : draftRpc(method, params);
  resetThread(newTarget.cwd);
  const sourceTarget = drafts.target;
  $('prompt').value = 'Send the original project draft';
  const sendingFirst = send();
  api.saveDraft(sourceTarget, { text: 'New draft synced during chat creation' });
  newDraftThread = { ...newDraftThread, id: 'draft-created-during-sync' };
  finishThreadCreation({ thread: { ...newDraftThread } });
  await sendingFirst;
  check(draftNativeCalls.findLast(call => call.method === 'turn/start')?.params.input[0].text === 'Send the original project draft'
    && api.draft(sourceTarget)?.text === 'New draft synced during chat creation' && !api.draft(drafts.target), 'The first send moved or consumed a newer project draft');
  resetThread(sourceTarget.cwd);
  check($('prompt').value === 'New draft synced during chat creation', 'The newer project draft could not be reopened');
  const scheduleDraft = api.scheduleMessage;
  for (const scenario of ['rejected', 'occupied', 'replaced', 'scheduled']) {
    resetThread(sourceTarget.cwd);
    const target = drafts.target;
    newDraftThread = { ...newDraftThread, id: 'draft-first-send-' + scenario };
    let rejectSubmission;
    const pendingSubmission = () => new Promise((_resolve, reject) => { rejectSubmission = reject; });
    api.rpc = (method, params) => {
      if (method === 'thread/start') return new Promise(resolve => { finishThreadCreation = resolve; });
      if (method === 'turn/start') return pendingSubmission();
      return draftRpc(method, params);
    };
    api.scheduleMessage = pendingSubmission;
    const draft = '  Attempted ' + scenario + '\n';
    $('prompt').value = draft;
    if (scenario === 'scheduled') $('send-time').value = '2';
    const sending = send();
    api.saveDraft(target, { text: 'Newer project draft' });
    const destination = { ...target, threadId: newDraftThread.id };
    if (scenario === 'occupied' || scenario === 'scheduled') api.saveDraft(destination, { text: 'Existing destination draft' });
    finishThreadCreation({ thread: { ...newDraftThread } });
    await new Promise(resolve => setTimeout(resolve, 0));
    await openThread(draftB);
    if (scenario === 'replaced') {
      check(api.draft(destination)?.text === draft, 'The original prompt was not saved before the destination draft changed');
      api.saveDraft(destination, { text: 'Existing destination draft' });
    }
    rejectSubmission(new Error('Original submission rejected'));
    await sending;
    await openThread(newDraftThread);
    check(api.draft(target)?.text === 'Newer project draft', 'A failed first send removed the newer project draft');
    const key = queueKey(newDraftThread.id);
    if (scenario === 'rejected') {
      check($('prompt').value === draft && api.draft(destination)?.text === draft && !savedQueues.has(key), 'Switching chats lost the rejected first prompt');
    } else {
      const paused = savedQueues.get(key);
      check($('prompt').value === 'Existing destination draft' && paused?.paused && paused.messages[0].text === draft, 'A rejected first prompt was lost when the destination already had a draft');
      if (scenario === 'scheduled') {
        editQueuedMessage(state.queues.get(key), state.queues.get(key).messages[0]);
        $('queued-text').value = 'Edited recovery draft';
        await $('edit-queue-form').onsubmit(new Event('submit'));
        api.scheduleMessage = async () => { throw new Error('A schedule already exists for this draft. Your current changes were kept.'); };
        await retryQueue(state.queues.get(key));
        check(savedQueues.get(key)?.messages[0].text === 'Edited recovery draft' && $('error-text').textContent.includes('A schedule already exists'), 'A schedule conflict discarded the edit or hid the existing schedule');
        let finishSchedule;
        const started = new Promise(resolve => {
          api.scheduleMessage = async (message, hours) => {
            await scheduleDraft(message, hours);
            await new Promise(done => { finishSchedule = done; resolve(); });
          };
        });
        const before = scheduledSends.length, callsBeforeRetry = draftNativeCalls.length;
        state.active.set(newDraftThread.id, 'running-during-schedule-retry');
        state.owned.delete(newDraftThread.id);
        const retrying = retryQueue(state.queues.get(key));
        await started;
        const reopening = openThread(draftB).then(() => openThread(newDraftThread));
        await reopening;
        await new Promise(resolve => setTimeout(resolve, 0));
        check(scheduledSends.length === before + 1 && state.dispatching.has(key), 'Reopening the chat submitted a second schedule while the first was pending');
        finishSchedule();
        await retrying;
        api.scheduleMessage = scheduleDraft;
        state.active.delete(newDraftThread.id);
        check(scheduledSends.length === before + 1 && scheduledSends.at(-1).hours === 2 && !savedQueues.has(key)
          && !state.dispatching.has(key) && draftNativeCalls.slice(callsBeforeRetry).every(call => ['thread/read', 'thread/turns/list'].includes(call.method)), 'Retry did not restore the failed first message’s schedule without claiming a writer');
      }
      state.queues.delete(key); savedQueues.delete(key);
    }
  }
  api.scheduleMessage = scheduleDraft;
  api.rpc = draftRpc;
  await openThread(draftA);
  const editorMessage = { draftId: 'draft-queued-id', text: 'Original queue text', images: [], input: [{ type: 'text', text: 'Original queue text' }], thread: draftA, machine: accessKey(), access: { sandbox: 'read-only', approvalPolicy: 'never' }, mode: 'default' };
  const editorQueue = { key: queueKey(draftA.id), machine: accessKey(), thread: draftA, paused: true, messages: [editorMessage] }; state.queues.set(editorQueue.key, editorQueue);
  const queueEditor = $('edit-queue-dialog');
  const closeQueueEditor = async close => {
    const closed = new Promise(resolve => queueEditor.addEventListener('close', resolve, { once: true }));
    close();
    await closed;
  };
  editQueuedMessage(editorQueue, editorMessage); $('queued-text').value = 'Unfinished queue edit\n'; $('queued-text').dispatchEvent(new Event('input', { bubbles: true }));
  await closeQueueEditor(() => queueEditor.close());
  editQueuedMessage(editorQueue, editorMessage);
  check($('queued-text').value === 'Unfinished queue edit\n' && editorMessage.text === 'Original queue text', 'A queued-message editor draft was lost or changed the queued message before Save');
  await closeQueueEditor(() => $('cancel-queue-edit').click());
  editQueuedMessage(editorQueue, editorMessage); check($('queued-text').value === 'Original queue text', 'Cancel did not explicitly discard the editor draft');
  await closeQueueEditor(() => $('cancel-queue-edit').click());
  state.items.get('draft-edit-prompt').label.querySelector('.edit-message').click();
  $('edited-message').value = 'Unfinished earlier-message edit'; $('edited-message').dispatchEvent(new Event('input', { bubbles: true }));
  closeMessageEdit({ save: true }); await new Promise(resolve => setTimeout(resolve, 0));
  await restoreLastDraft();
  check(!$('edit-message-form').hidden && $('edited-message').value === 'Unfinished earlier-message edit' && $('prompt').value === rawDraft, 'Restart did not restore the editor independently of the composer draft');
  $('cancel-message-edit').click(); await new Promise(resolve => setTimeout(resolve, 0));
  results.push('unsent composer and editor drafts save every change, survive restart and chat/project/machine switches, retain images and settings, migrate first-send drafts, clear only after success, and never auto-send');
  results.push('unsent prompts have a yellow idle indicator immediately and across chat switches/restarts; working spinners and unread state survive, whitespace clears it, and cached markers stay scoped to their machine');
  for (const method of ['draft', 'draftRevision', 'draftIndicators', 'saveDraft', 'saveDraftIfEmpty', 'clearDraft', 'consumeDraft', 'moveDraft', 'lastDraft']) delete api[method];
  drafts.target = null; drafts.snapshot = null; drafts.images = []; state.queues.clear(); $('error').hidden = true;
  state.options = { mode: 'local' };
  resetThread(); state.options = { mode: 'local' }; state.connected = true; state.active.clear(); state.queues.clear();
  const shortcutThread = { id: 'shortcut-chat', name: 'Shortcuts', cwd: '/shortcut-project' };
  state.threads = [shortcutThread]; setThread(shortcutThread); state.owned.add(shortcutThread.id);
  const shortcutCalls = []; const shortcutNative = api.rpc;
  let acceptIdleShortcut;
  api.rpc = async (method, params) => {
    shortcutCalls.push({ method, params });
    if (method === 'skills/list') return { data: [{ skills: [{ name: 'cr', path: '/skills/cr/SKILL.md', enabled: true }] }] };
    if (method === 'turn/start') return new Promise(resolve => { acceptIdleShortcut = () => resolve({ turn: { id: 'shortcut-turn', status: 'inProgress' } }); });
    return { data: [], nextCursor: null };
  };
  const shortcutImage = { name: 'keep.png', url: png };
  $('prompt').value = 'Keep my typed message'; state.images = [shortcutImage]; renderImages(); $('send-time').value = '24';
  renderShortcuts(); updateBusy();
  await $('shortcut-buttons').firstElementChild.onclick(); await settle();
  check(acceptIdleShortcut && savedQueues.get(queueKey(shortcutThread.id))?.messages.length === 1 && $('queued-messages').hidden, 'An idle shortcut flashed a queue row before being accepted');
  handleNotification({ method: 'turn/started', params: { threadId: shortcutThread.id, turn: { id: 'shortcut-turn' } } });
  await new Promise(resolve => setTimeout(resolve, queueRowRevealDelay + 20));
  check($('queued-messages').hidden, 'An in-flight idle shortcut revealed its queue row during a slow acknowledgement');
  acceptIdleShortcut(); await settle();
  const shortcutSent = shortcutCalls.find(call => call.method === 'turn/start')?.params;
  check(shortcutSent?.input[0].text === '$cr ur changes' && shortcutSent.input.some(input => input.type === 'skill' && input.name === 'cr' && input.path === '/skills/cr/SKILL.md') && !shortcutSent.input.some(input => input.type === 'image'), 'Review shortcut did not attach the real skill or sent the composer image draft');
  check($('prompt').value === 'Keep my typed message' && state.images[0] === shortcutImage && $('send-time').value === '24', 'A shortcut cleared the typed draft, attachments, or scheduling selector');
  await runShortcut(defaultShortcuts[0]);
  const shortcutQueue = state.queues.get(queueKey(shortcutThread.id));
  check(shortcutQueue.messages.length === 1 && shortcutQueue.messages[0].text === '$cr ur changes' && shortcutQueue.messages[0].input.some(input => input.type === 'skill') && shortcutCalls.filter(call => call.method === 'turn/start').length === 1, 'A shortcut interrupted the current turn instead of queuing a skill follow-up');
  check(!$('queued-messages').hidden && $('queued-messages').textContent.includes('$cr ur changes'), 'A shortcut waiting on an active turn did not show in the queue');
  const shortcutBeforeFailure = shortcutQueue.messages.length;
  api.rpc = async () => ({ data: [{ skills: [] }] });
  await runShortcut(defaultShortcuts[0]);
  check(shortcutQueue.messages.length === shortcutBeforeFailure && $('error-text').textContent.includes('Skill $cr is unavailable') && $('prompt').value === 'Keep my typed message', 'A missing skill was sent as plain text or damaged the existing draft');
  state.active.clear(); state.queues.clear();
  api.rpc = async method => { if (method === 'skills/list') return { data: [{ skills: [{ name: 'cr', path: '/skills/cr/SKILL.md' }] }] }; throw new Error('Shortcut send failed'); };
  await runShortcut(defaultShortcuts[0]); await settle();
  check($('error-text').textContent.includes('Shortcut send failed') && state.queues.get(queueKey(shortcutThread.id))?.paused && $('prompt').value === 'Keep my typed message' && state.images[0] === shortcutImage, 'A failed shortcut send lost its queued message or overwrote the typed or image draft');
  check(!$('queued-messages').hidden && $('queued-messages').textContent.includes('Retry'), 'A failed idle shortcut did not reveal its Retry control');
  state.queues.clear();
  let finishShortcutSkills; let pendingShortcutReads = 0;
  api.rpc = () => { pendingShortcutReads++; return new Promise(resolve => { finishShortcutSkills = resolve; }); };
  const pendingShortcut = runShortcut(defaultShortcuts[0]), secondShortcut = runShortcut(defaultShortcuts[0]); await settle();
  check(pendingShortcutReads === 1 && !state.sending && !$('shortcut-buttons').firstElementChild.disabled, 'Shortcut resolution blocked the composer/buttons or changed click order');
  const shortcutOptions = state.options; state.options = { ...state.options };
  finishShortcutSkills({ data: [{ skills: [{ name: 'cr', path: '/skills/cr/SKILL.md' }] }] }); await pendingShortcut; await secondShortcut;
  check(!state.sending && pendingShortcutReads === 1, 'A delayed skill lookup sent its shortcut after the connection changed');
  state.options = shortcutOptions;
  const chooseShortcutMode = mode => $('shortcut-mode-group').querySelector(`input[value="${mode}"]`).closest('label').click();
  const submitShortcut = () => $('shortcut-form').onsubmit({ preventDefault() {} });
  $('add-shortcut').click(); $('shortcut-label').value = 'Fix'; $('shortcut-prompt').value = 'Fix the review findings';
  check(shortcutMode.value === 'send', 'A new shortcut did not default to sending');
  chooseShortcutMode('fill');
  check(shortcutMode.value === 'fill', 'Clicking Fill prompt only did not select it');
  await submitShortcut();
  check(!$('shortcut-dialog').open && promptShortcuts().length === 2 && $('shortcut-buttons').lastElementChild.textContent === 'Fix', 'A new shortcut did not save and appear');
  Object.assign(preferences, await api.preferences()); renderShortcuts();
  check(promptShortcuts()[1].prompt === 'Fix the review findings' && promptShortcuts()[1].mode === 'fill', 'Prompt shortcuts or their click behavior were lost after preference reload');
  const moveShortcut = async (source, destination, dropAfter) => {
    const dataTransfer = new DataTransfer();
    source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
    const { left, width } = destination.getBoundingClientRect();
    const position = { bubbles: true, cancelable: true, dataTransfer, clientX: left + width * (dropAfter ? .8 : .2) };
    const dragOver = new DragEvent('dragover', position);
    destination.dispatchEvent(dragOver);
    check(dragOver.defaultPrevented && destination.classList.contains(dropAfter ? 'shortcut-drop-after' : 'shortcut-drop-before'), 'Dragging a shortcut did not show the insertion position');
    destination.dispatchEvent(new DragEvent('drop', position));
    source.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }));
    await settle();
  };
  const shortcutRow = $('shortcut-buttons');
  const beforeSorting = $('prompt').value, callsBeforeSorting = pendingShortcutReads;
  savedPreferences.shortcutMoveQueued = true;
  await moveShortcut(shortcutRow.lastElementChild, shortcutRow.firstElementChild, false);
  check(shortcutRow.firstElementChild.textContent === 'Fix' && (await api.preferences()).shortcuts[0].label === 'Fix', 'Dragging before another shortcut did not save the new order');
  check(!$('shortcut-save-status').hidden && $('shortcut-save-status').textContent === 'Order queued', 'A durably queued move gave no pending save feedback');
  delete savedPreferences.shortcutMoveQueued;
  await moveShortcut(shortcutRow.firstElementChild, shortcutRow.lastElementChild, true);
  check($('shortcut-save-status').hidden, 'Saving the order left its queued notice visible');
  check(shortcutRow.lastElementChild.textContent === 'Fix' && (await api.preferences()).shortcuts[1].mode === 'fill', 'Dragging after another shortcut did not preserve its behavior and save its order');
  check($('prompt').value === beforeSorting && pendingShortcutReads === callsBeforeSorting, 'Dragging a shortcut ran it or changed the prompt');
  const beforeFill = $('prompt').value + ' \t'; const beforeFillCalls = pendingShortcutReads;
  $('prompt').value = beforeFill;
  await $('shortcut-buttons').lastElementChild.onclick();
  check($('prompt').value === beforeFill + '\nFix the review findings' && state.images[0] === shortcutImage && document.activeElement === $('prompt') && pendingShortcutReads === beforeFillCalls, 'Fill-only shortcut sent a request, erased the draft/images, or did not focus the prompt');
  $('prompt').value = 'Existing draft\n';
  await $('shortcut-buttons').lastElementChild.onclick();
  check($('prompt').value === 'Existing draft\nFix the review findings', 'Fill-only shortcut added an extra blank line');
  $('prompt').value = ''; state.connected = false; updateBusy();
  check(!$('shortcut-buttons').lastElementChild.disabled && $('shortcut-buttons').firstElementChild.disabled, 'Fill-only shortcuts require a connection or offline autosend is enabled');
  await runShortcut({ id: 'fill-skill', prompt: '$cr ur changes', mode: 'fill' });
  check($('prompt').value === '$cr ur changes' && pendingShortcutReads === beforeFillCalls, 'Filling a skill prompt performed an RPC or changed its text');
  state.connected = true; $('send-time').value = '0';
  const filledSends = [];
  api.rpc = async (method, params) => {
    if (method === 'skills/list') return { data: [{ skills: [{ name: 'cr', enabled: true, path: '/skills/cr/SKILL.md' }] }] };
    if (method === 'turn/start') { filledSends.push(params); return { turn: { id: 'filled-skill-turn', status: 'inProgress' } }; }
    return { data: [], nextCursor: null };
  };
  $('prompt').value += ' and check edge cases';
  await send();
  check(filledSends[0]?.input[0].text === '$cr ur changes and check edge cases' && filledSends[0].input.some(input => input.type === 'skill' && input.name === 'cr'), 'Sending an edited fill-only prompt failed to attach its actual skill');
  $('prompt').value = 'Keep my typed message'; state.images = [shortcutImage]; renderImages();
  const reopenShortcut = () => $('shortcut-buttons').lastElementChild.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  reopenShortcut();
  check($('shortcut-dialog').open && $('shortcut-prompt').value === 'Fix the review findings' && shortcutMode.value === 'fill', 'Right-click did not restore the shortcut editor or its click behavior');
  chooseShortcutMode('send'); await submitShortcut();
  reopenShortcut();
  check(shortcutMode.value === 'send', 'Editing a shortcut did not save Send / queue immediately');
  chooseShortcutMode('fill'); await submitShortcut();
  reopenShortcut();
  check(shortcutMode.value === 'fill', 'Editing a shortcut did not save Fill prompt only');
  await $('delete-shortcut').onclick();
  check(promptShortcuts().length === 1, 'Deleting a shortcut removed another shortcut or failed to save');
  const shortcutPreferenceWriter = api.savePreferences;
  api.savePreferences = async () => { throw new Error('Shortcut save failed'); };
  $('add-shortcut').click(); $('shortcut-label').value = 'Keep'; $('shortcut-prompt').value = 'Keep this edit';
  await $('shortcut-form').onsubmit({ preventDefault() {} });
  check($('shortcut-dialog').open && !$('shortcut-error').hidden && $('shortcut-prompt').value === 'Keep this edit' && promptShortcuts().length === 1, 'A failed shortcut save silently replaced preferences or lost the editor text');
  $('cancel-shortcut').click(); api.savePreferences = shortcutPreferenceWriter; api.rpc = shortcutNative;
  state.active.clear(); state.queues.clear(); state.images = []; $('send-time').value = '0'; $('error').hidden = true;
  results.push('compact shortcuts send or queue exact prompts with resolved skills, preserve typed and image drafts, reject missing skills, and support persistent adding, editing, reordering, deleting, and failed-save recovery');
  {
    const previousRpc = api.rpc;
    for (const scenario of ['accepted', 'rejected', 'early-completion', 'new-chat', 'resuming', 'skills']) {
      resetThread(); state.connected = true; state.active.clear(); state.queues.clear(); savedQueues.clear();
      const thread = { id: 'sending-shortcut-' + scenario, cwd: '/shortcut-project', name: 'Shortcut sending regression' };
      if (scenario !== 'new-chat') setThread(thread);
      if (!['new-chat', 'resuming'].includes(scenario)) state.owned.add(thread.id);
      const calls = []; let prepare, accept, reject, heldSkills = false;
      const skills = { data: [{ skills: [{ name: 'cr', path: '/skills/cr/SKILL.md', enabled: true }] }] };
      api.rpc = (method, params) => {
        calls.push({ method, params });
        if (method === 'skills/list') {
          if (scenario === 'skills' && !heldSkills) { heldSkills = true; return new Promise(resolve => { prepare = () => resolve(skills); }); }
          return Promise.resolve(skills);
        }
        if (method === 'thread/start' || method === 'thread/resume') return new Promise(resolve => { prepare = () => resolve({ thread }); });
        if (method === 'turn/start') {
          if (!accept) return new Promise((resolve, fail) => { accept = () => resolve({ turn: { id: 'original-' + scenario, status: 'inProgress' } }); reject = () => fail(new Error('Original send unconfirmed')); });
          return Promise.resolve({ turn: { id: 'shortcut-followup-' + scenario, status: 'inProgress' } });
        }
        return Promise.resolve({ data: [], nextCursor: null });
      };
      $('send-time').value = '0'; $('prompt').value = scenario === 'skills' ? '$cr Original prompt' : 'Original prompt';
      const sending = send(); await settle(); renderShortcuts(); updateBusy();
      check(composerSending() && !$('shortcut-buttons').firstElementChild.disabled, 'Send shortcut was disabled during ' + scenario);
      const first = $('shortcut-buttons').firstElementChild.onclick();
      const second = runShortcut({ prompt: 'Second follow-up', mode: 'send' });
      if (prepare) { prepare(); await settle(); }
      await first; await second;
      const queue = state.queues.get(queueKey(thread.id));
      check(composerSending() && queue?.messages.length === 2 && queue.messages[0].text === '$cr ur changes' && queue.messages[1].text === 'Second follow-up', 'Shortcuts did not queue in click order while sending ' + scenario);
      check(queue.messages[0].input.some(part => part.type === 'skill' && part.name === 'cr') && calls.filter(call => call.method === 'turn/start').length === 1 && calls.find(call => call.method === 'turn/start').params.input[0].text.includes('Original prompt'), 'A shortcut overtook or duplicated the original send, or lost its skill during ' + scenario);
      check(savedQueues.get(queue.key)?.messages.length === 2 && calls.filter(call => call.method === 'thread/start').length === (scenario === 'new-chat' ? 1 : 0), 'Queued shortcuts were not saved or created another conversation');
      const image = { name: 'still-uploading.png' };
      $('prompt').value = 'Keep next draft'; state.images = [image]; updateBusy();
      check(!$('shortcut-buttons').firstElementChild.disabled, 'An unrelated uploading composer image disabled send shortcuts');
      if (scenario === 'early-completion') handleNotification({ method: 'turn/completed', params: { threadId: thread.id, turn: { id: 'original-' + scenario, status: 'completed' } } });
      if (scenario === 'rejected') reject(); else accept();
      await sending; await settle();
      check(!state.sending && $('prompt').value === 'Keep next draft' && (scenario === 'rejected' ? !state.images.length : state.images[0] === image), 'Shortcut submission changed the composer or left sending stuck during ' + scenario);
      if (scenario === 'rejected') {
        check(queue.paused && queue.messages.length === 2 && calls.filter(call => call.method === 'turn/start').length === 1, 'An unconfirmed original send automatically sent its shortcuts');
      } else {
        if (scenario !== 'early-completion') {
          check(queue.messages.length === 2, 'A shortcut ran before the original turn finished');
          handleNotification({ method: 'turn/completed', params: { threadId: thread.id, turn: { id: 'original-' + scenario, status: 'completed' } } }); await settle();
        }
        check(queue.messages.length === 1 && calls.filter(call => call.method === 'turn/start').length === 2, 'A queued shortcut did not send exactly once after completion');
      }
      state.images = []; state.active.clear(); state.queues.clear(); state.owned.delete(thread.id);
    }
    resetThread(); state.queues.clear(); state.active.clear();
    const thread = { id: 'shortcut-before-create', name: 'Creation race', cwd: '/shortcut-project' };
    let releaseSkill, releaseCreate, finishedShortcut = false; const calls = [];
    api.rpc = (method, params) => {
      calls.push({ method, params });
      if (method === 'skills/list') return new Promise(resolve => { releaseSkill = () => resolve({ data: [{ skills: [{ name: 'cr', path: '/skills/cr/SKILL.md' }] }] }); });
      if (method === 'thread/start') return new Promise(resolve => { releaseCreate = () => resolve({ thread }); });
      if (method === 'turn/start') return Promise.resolve({ turn: { id: 'creation-race-original', status: 'inProgress' } });
      return Promise.resolve({ data: [], nextCursor: null });
    };
    const queued = runShortcut(defaultShortcuts[0]).then(() => { finishedShortcut = true; }); await settle();
    $('prompt').value = 'Original during skill lookup'; const sending = send(); await settle();
    releaseSkill(); await settle();
    check(!finishedShortcut && state.sending && !calls.some(call => call.method === 'turn/start'), 'A shortcut was dropped before concurrent conversation creation finished');
    releaseCreate(); await sending; await queued; await settle();
    check(state.queues.get(queueKey(thread.id))?.messages[0]?.text === '$cr ur changes' && calls.filter(call => call.method === 'thread/start').length === 1 && calls.filter(call => call.method === 'turn/start').length === 1, 'A shortcut resolving during thread creation disappeared or sent out of order');
    state.active.clear(); state.queues.clear();
    resetThread(); setThread(thread); state.owned.add(thread.id);
    let resolveDeferredSkill; const failedCalls = [];
    api.rpc = (method, params) => {
      failedCalls.push({ method, params });
      if (method === 'skills/list') return new Promise(resolve => { resolveDeferredSkill = () => resolve({ data: [{ skills: [{ name: 'cr', path: '/skills/cr/SKILL.md' }] }] }); });
      if (method === 'turn/start') return Promise.reject(new Error('Unconfirmed original before skill resolution'));
      return Promise.resolve({ data: [], nextCursor: null });
    };
    const deferred = runShortcut(defaultShortcuts[0]); await settle();
    $('prompt').value = 'Fail before resolving the shortcut'; await send();
    resolveDeferredSkill(); await deferred; await settle();
    const paused = state.queues.get(queueKey(thread.id));
    check(paused?.paused && paused.messages.length === 1 && failedCalls.filter(call => call.method === 'turn/start').length === 1, 'A shortcut missed an intervening send failure and sent without explicit retry');
    state.queues.clear();
    api.rpc = async (method, params) => { failedCalls.push({ method, params }); return method === 'turn/start' ? { turn: { id: 'explicit-after-failure', status: 'inProgress' } } : { data: [], nextCursor: null }; };
    await runShortcut({ mode: 'send', prompt: 'Fresh explicit request' }); await settle();
    check(failedCalls.filter(call => call.method === 'turn/start').length === 2, 'An earlier send failure blocked a fresh explicit shortcut');
    state.active.clear(); state.queues.clear(); resetThread();
    const chatA = { id: 'slow-shortcut-a', name: 'Slow skills', cwd: '/shortcut-a' }, chatB = { id: 'fast-shortcut-b', name: 'Independent shortcut', cwd: '/shortcut-b' };
    setThread(chatA); state.owned.add(chatA.id); state.owned.add(chatB.id);
    let releaseOldLookup; const independentCalls = [];
    api.rpc = (method, params) => {
      independentCalls.push({ method, params });
      if (method === 'skills/list') return new Promise(resolve => { releaseOldLookup = () => resolve({ data: [{ skills: [{ name: 'cr', path: '/skills/cr/SKILL.md' }] }] }); });
      if (method === 'thread/read') return Promise.resolve({ thread: chatB });
      if (method === 'turn/start') return Promise.resolve({ turn: { id: 'independent-shortcut-turn', status: 'inProgress' } });
      return Promise.resolve({ data: [], nextCursor: null });
    };
    const oldLookup = runShortcut(defaultShortcuts[0]); await settle();
    await openThread(chatB);
    const independent = runShortcut({ mode: 'send', prompt: 'Run without waiting for the other conversation' }); await settle();
    check(independentCalls.some(call => call.method === 'turn/start' && call.params.threadId === chatB.id), 'Another conversation’s slow shortcut blocked the selected conversation');
    releaseOldLookup(); await oldLookup; await independent; await settle();
    check(independentCalls.filter(call => call.method === 'turn/start').length === 1 && !state.queues.get(queueKey(chatA.id))?.messages.length, 'An obsolete shortcut ran on another conversation or duplicated the independent send');
    state.active.clear(); state.queues.clear();
    api.rpc = previousRpc; $('error').hidden = true; resetThread();
  }
  results.push('send shortcuts remain usable during slow sends, thread creation, resume and skill lookup; queue in order with real skills, preserve drafts, drain once after completion and pause after uncertainty');
  resetThread(); state.thread = { id: 'changed-files-chat', cwd: '/work/project' };
  for (const [patches, line] of [
    [['@@ -64,5 +64,5 @@\n context64\n context65\n context66\n-old\n+new\n tail'], 67],
    [['@@ -10,4 +10,3 @@\n line10\n line11\n line12\n-deleted last line'], 12],
    [['@@ -5 +4,0 @@\n-deleted'], 4],
    [['@@ -0,0 +1,2 @@\n+first\n+second'], 1],
    [['@@ -100 +100 @@\n-old\n+new', '@@ -30,2 +30,2 @@\n context\n-old\n+new'], 31],
    [['--- old.ts\n+++ new.ts'], 1],
    [['@@ -1 +99999999999999999999 @@\n-old\n+new'], 1]
  ]) check(firstChangedLine(patches) === line, 'Editor navigation chose the wrong changed line: ' + patches.join('\n'));
  const summaryTurn = 'changed-files-turn';
  const summaryPatch = { id: 'changed-files-patch', type: 'fileChange', status: 'inProgress', changes: [
    { path: '/work/project/src/example.ts', kind: { type: 'update' }, diff: '--- a/src/example.ts\n+++ b/src/example.ts\n@@ -64,5 +64,6 @@\n context64\n context65\n context66\n-old\n+new\n+++literal added line\n tail' },
    { path: '/work/project/new.ts', kind: { type: 'add' }, diff: '<img src=x onerror=alert(1)>\n' }
  ] };
  renderItem(summaryPatch, false, summaryTurn);
  check(!$('messages').querySelector('.changed-files'), 'An unfinished patch was presented as applied');
  renderItem({ ...summaryPatch, status: 'completed' }, false, summaryTurn);
  renderItem({ ...summaryPatch, status: 'completed' }, false, summaryTurn);
  renderItem({ id: 'changed-files-answer', type: 'agentMessage', text: 'Updated the files.' }, false, summaryTurn);
  const summaryCard = $('messages').querySelector('.changed-files');
  check(summaryCard.querySelector('summary').textContent === '2 files changed+3−1' && summaryCard.querySelectorAll('.changed-file').length === 2 && $('messages').lastElementChild === summaryCard, 'Changed files were duplicated, counts included headers, or the summary was buried inside activity');
  const toggleFile = async entry => {
    const toggled = new Promise(resolve => entry.addEventListener('toggle', resolve, { once: true }));
    entry.querySelector('.changed-file').click(); await toggled;
  };
  const firstFile = summaryCard.querySelector('.changed-file-entry');
  check(!summaryCard.querySelector('pre'), 'Collapsed files eagerly rendered their diffs');
  const copyFilePath = async (entry, kind) => {
    const oldCopy = api.copyText;
    let copied;
    api.copyText = async value => { copied = value; };
    try {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 30, clientY: 30 });
      entry.querySelector('.changed-file-name').dispatchEvent(event);
      const menu = $('file-path-menu');
      const button = menu.querySelector(`[data-file-copy="${kind}"]`);
      check(event.defaultPrevented && menu.matches(':popover-open') && !button.hidden, 'Right-clicking the changed filename did not open its copy menu');
      button.click();
      check(!menu.matches(':popover-open'), 'The file path menu stayed open after copying');
      return copied;
    } finally { api.copyText = oldCopy; }
  };
  check(await copyFilePath(firstFile, 'filename') === 'example.ts' && await copyFilePath(firstFile, 'relative') === 'src/example.ts' && await copyFilePath(firstFile, 'full') === '/work/project/src/example.ts' && !firstFile.open, 'The file path menu copied the wrong text or toggled the diff');
  const windowsPath = changedFilePaths('src\\A #100%.ts', 'C:\\My project');
  check(windowsPath.filename === 'A #100%.ts' && windowsPath.relative === 'src/A #100%.ts' && windowsPath.full === 'C:\\My project\\src\\A #100%.ts', 'Copying a relative Windows file path lost its filename, workspace, or literal characters');
  check(changedFilePaths('c:\\MY PROJECT\\src\\test.ts', 'C:\\My project').relative === 'src/test.ts', 'Copying a workspace-relative Windows path was case-sensitive');
  const summaryOpenLink = api.openLink; const summaryLinks = []; api.openLink = async (href, context) => summaryLinks.push({ href, context });
  const headerIcon = firstFile.querySelector('.open-changed-file');
  check(firstFile.firstElementChild.contains(headerIcon) && headerIcon.querySelector('svg') && !headerIcon.textContent.trim(), 'Editor action was not a small icon in the file header');
  headerIcon.click(); await settle();
  check(!firstFile.open && !firstFile.querySelector('.changed-file-content') && summaryLinks[0].href === '/work/project/src/example.ts#L67' && summaryLinks[0].context.clampLine === true && summaryLinks[0].context.provider === 'codex', 'Opening a collapsed file toggled its diff, eagerly rendered it, missed the first changed line, or omitted current-file bounds and provider');
  await toggleFile(firstFile);
  const inlineDiff = firstFile.querySelector('.changed-file-diff');
  check(firstFile.open && inlineDiff.textContent.includes('+++literal added line') && inlineDiff.querySelector('.diff-added') && !inlineDiff.querySelector('img') && !document.querySelector('dialog[open]'), 'The inline diff lost patch text, colors, safe HTML, or opened a dialog');
  headerIcon.click(); await settle();
  check(firstFile.open && !firstFile.querySelector('.changed-file-content button') && summaryLinks[1].href === '/work/project/src/example.ts#L67' && summaryLinks[1].context.cwd === '/work/project' && summaryLinks[1].context.machine === accessKey(), 'The header icon collapsed the open diff, retained the footer button, or opened the wrong target');
  await toggleFile(firstFile);
  check(!firstFile.open && !inlineDiff.checkVisibility(), 'Clicking a file again did not collapse its diff');
  await toggleFile(firstFile);
  const secondFile = summaryCard.querySelectorAll('.changed-file-entry')[1];
  await toggleFile(secondFile);
  check(firstFile.open && secondFile.open && secondFile.textContent.includes('<img src=x onerror=alert(1)>') && !secondFile.querySelector('img'), 'Multiple inline files cannot stay open or added code was rendered as HTML');
  await toggleFile(secondFile); summaryCard.open = false;
  renderItem({ id: 'changed-files-second-patch', type: 'fileChange', status: 'completed', changes: [{ path: '/work/project/src/example.ts', kind: { type: 'update' }, diff: '@@ -2 +2 @@\n-new\n+newer' }] }, false, summaryTurn);
  check(summaryCard.querySelector('summary').textContent === '2 files changed+4−2' && !summaryCard.open && $('messages').querySelectorAll('.activity-log').length === 2, 'Another patch reset expansion, double-counted files, or was attached to the wrong activity group');
  check(summaryCard.querySelector('.changed-file-entry').open && summaryCard.querySelector('.changed-file-diff').textContent.includes('+newer') && !summaryCard.querySelectorAll('.changed-file-entry')[1].open, 'More edits reset file expansion or left the inline diff stale');
  renderItem({ id: 'changed-files-declined', type: 'fileChange', status: 'declined', changes: [{ path: '/work/project/declined.ts', diff: '+ignored' }] }, false, summaryTurn);
  check(summaryCard.querySelectorAll('.changed-file').length === 2, 'Declined edits appeared in changed files');
  renderItem({ id: 'earlier-file-change', type: 'fileChange', status: 'completed', changes: [{ path: '/work/project/deleted.ts', kind: { type: 'delete' }, diff: 'deleted\n' }] }, true, 'earlier-files-turn');
  const earlierCard = $('messages').querySelector('.changed-files[data-turn-id="earlier-files-turn"]');
  check(earlierCard && earlierCard.compareDocumentPosition(summaryCard) & Node.DOCUMENT_POSITION_FOLLOWING, 'Paginated history placed an older file summary under a newer reply');
  await toggleFile(earlierCard.querySelector('.changed-file-entry'));
  check(earlierCard.querySelector('.open-changed-file').disabled && earlierCard.textContent.includes('−1') && earlierCard.querySelector('.changed-file-diff .diff-removed').textContent.includes('deleted'), 'A deleted file offered an editor action or lost its removed lines');
  resetThread(); check(!$('messages').querySelector('.changed-files,.changed-file-diff'), 'File summaries or diffs leaked into a different chat');
  {
    state.thread = { id: 'large-diff-chat', cwd: '/work/project' };
    const longRows = text => Array.from({ length: 200 }, () => text.repeat(15));
    const patch = ['@@ -1,200 +1,200 @@', ...longRows('old ').map(row => '-' + row), ...longRows('new ').map(row => '+' + row)].join('\n');
    const large = { id: 'large-diff', type: 'fileChange', status: 'completed', changes: ['one.js', 'two.js'].map(file => ({
      path: file, kind: { type: 'update' }, diff: patch
    })) };
    renderItem(large, false, 'large-diff-turn');
    const card = $('messages').querySelector('.changed-files'), header = card.firstElementChild;
    const entries = [...card.querySelectorAll('.changed-file-entry')];
    header.click();
    check(entries.every(entry => entry.open && entry.hasAttribute('aria-busy') && !entry.querySelector('.changed-file-diff')), 'Bulk expand blocked on large diff rendering');
    for (let frame = 0; frame < 60 && !card.querySelector('.diff-line'); frame++) await new Promise(requestAnimationFrame);
    const partial = card.querySelector('.changed-file-entry:has(.diff-line)');
    check(partial?.hasAttribute('aria-busy') && partial.querySelectorAll('.diff-line').length < 401, 'A large file mounted all of its rows in one frame');
    header.click();
    await new Promise(requestAnimationFrame);
    check(entries.every(entry => !entry.open && !entry.hasAttribute('aria-busy') && !entry.querySelector('.changed-file-diff')), 'Collapsed files still rendered queued diffs');
    header.click();
    const cached = { view: newHistoryView(state.thread), items: state.items, rows: [...$('messages').children], cursor: null };
    $('messages').replaceChildren();
    await new Promise(requestAnimationFrame);
    restoreCachedTimeline(cached);
    const updated = { ...large, changes: large.changes.map(change => ({ ...change, diff: change.diff + '\n+latest change' })) };
    renderItem(updated, false, 'large-diff-turn');
    for (let frame = 0; frame < 60 && entries.some(entry => entry.hasAttribute('aria-busy')); frame++) await new Promise(requestAnimationFrame);
    check(entries.every(entry => entry.open && !entry.hasAttribute('aria-busy') && entry.querySelector('.changed-file-diff')?.textContent.includes('+latest change')), 'Restored open diffs did not finish rendering the latest changes');
    resetThread();
  }
  if (summaryOpenLink) api.openLink = summaryOpenLink; else delete api.openLink;
  results.push('changed-file summaries expand diffs inline on demand, support multiple files, preserve expansion and fresh code across edits, keep safe HTML and editor context, paginate, and clear on switching chats');
  {
    const previousPaths = conversationSync.paths, previousMachine = conversationSync.pathsMachine, previousOpen = api.openLink;
    const oldRoot = '/other computer/Old project', root = '/work/project', turn = 'mapped-diff-turn';
    state.thread = { id: 'mapped-diff-chat', cwd: root, projectId: 'mapped-project' };
    conversationSync.paths = { 'mapped-project': { root, roots: [oldRoot, root] } }; conversationSync.pathsMachine = accessKey();
    const source = { id: 'mapped-edit', type: 'fileChange', status: 'completed', changes: [{ path: oldRoot + '/src/old.ts', kind: { type: 'update' }, diff: '@@ -2 +2 @@\n-old\n+new' }] };
    const original = JSON.stringify(source);
    renderItem(source, false, turn);
    renderItem({ id: 'mapped-rename', type: 'fileChange', status: 'completed', changes: [{ path: root + '/src/old.ts', kind: { type: 'update', move_path: oldRoot + '/src/new.ts' }, diff: '@@ -3 +3 @@\n-old\n+new' }] }, false, turn);
    const card = $('messages').querySelector('.changed-files'), entry = card.querySelector('.changed-file-entry');
    check(card.querySelectorAll('.changed-file-entry').length === 1 && entry.dataset.path === root + '/src/new.ts' && entry.querySelector('.changed-file-name').textContent === 'src/new.ts', 'Peer and local changes did not merge into the mapped destination');
    check(await copyFilePath(entry, 'full') === root + '/src/new.ts', 'The file path menu copied a rename source or another computer’s path');
    const links = []; api.openLink = async (href, context) => links.push({ href, context });
    entry.querySelector('.open-changed-file').click(); await settle();
    check(links[0].href === root + '/src/new.ts#L2' && links[0].context.threadId === state.thread.id, 'Mapped diff editor lost its local path, first changed line or source conversation');
    check(JSON.stringify(source) === original && state.items.get(source.id).item.changes[0].path === oldRoot + '/src/old.ts', 'Mapping rewrote historical file-change records');
    const message = document.createElement('div'); markdown(message, `[Open file](${encodeURI(oldRoot)}/src/old.ts#L77)`);
    const link = message.querySelector('a');
    check(link.getAttribute('href').includes('other%20computer') && linkContexts.get(link).threadId === state.thread.id, 'File link mapping changed original text or omitted thread identity');
    conversationSync.pathsMachine = 'access:another-machine';
    check(localFilePath(oldRoot + '/src/old.ts') === oldRoot + '/src/old.ts', 'Another machine reused stale project path mappings');
    conversationSync.paths = previousPaths; conversationSync.pathsMachine = previousMachine; api.openLink = previousOpen; resetThread();
    results.push('synced project paths map and merge file diffs locally, preserve original records and links, retain first-change editor navigation and isolate other machines');
  }

  {
    state.thread = { id: 'bulk-diff-chat', cwd: '/work/project' }; $('welcome').hidden = true;
    const bulkTurn = 'bulk-diff-turn';
    const patch = (id, path) => ({ id, type: 'fileChange', status: 'completed', changes: [{ path: '/work/project/' + path, kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new' }] });
    for (const [index, file] of ['first.ts', 'second.ts', 'third.ts'].entries()) renderItem(patch('bulk-' + index, file), false, bulkTurn);
    const card = $('messages').querySelector('.changed-files'); const header = card.firstElementChild;
    const toggleAll = async () => {
      const expand = !card.open || [...card.lastElementChild.children].some(entry => !entry.open);
      const toggled = [...card.lastElementChild.children].filter(entry => entry.open !== expand).map(entry => new Promise(resolve => entry.addEventListener('toggle', resolve, { once: true })));
      header.click(); await Promise.all(toggled);
    };
    const entries = [...card.querySelectorAll('.changed-file-entry')];
    header.focus({ preventScroll: true });
    await toggleAll();
    const panes = entries.map(entry => entry.querySelector('.changed-file-diff'));
    check(card.open && entries.every(entry => entry.open && entry.querySelector('.changed-file-diff').checkVisibility()) && document.activeElement === header && timelineView.reading === card, 'The file-count header did not open all three diffs while keeping focus and a stable reading anchor');
    await toggleAll();
    check(card.open && entries.every(entry => !entry.open && entry.firstElementChild.checkVisibility()) && !card.querySelector('.changed-file-entry[open]'), 'The second header click did not close every diff while keeping filenames visible');
    await toggleAll();
    check(entries.every((entry, index) => entry.querySelector('.changed-file-diff') === panes[index]), 'Bulk toggling rebuilt existing diff panes');
    await toggleFile(entries[0]); await toggleAll();
    check(entries.every(entry => entry.open), 'A header click in a mixed state failed to expand every file');
    renderItem(patch('bulk-live-fourth', 'fourth.ts'), false, bulkTurn);
    await new Promise(resolve => setTimeout(resolve, 30));
    check(card.querySelectorAll('.changed-file-entry[open]').length === 4 && entries.every((entry, index) => entry.querySelector('.changed-file-diff') === panes[index]) && timelineView.reading === card, 'An incoming file broke expand-all mode, rebuilt panes, or moved the reading anchor');
    await toggleFile(entries[0]);
    renderItem(patch('bulk-live-fifth', 'fifth.ts'), false, bulkTurn);
    check(!card.lastElementChild.lastElementChild.open && !entries[0].open && entries[1].open, 'New file updates overrode individually chosen expansion after leaving expand-all mode');
    renderItem(patch('bulk-other-turn', 'other.ts'), false, 'separate-bulk-turn');
    const otherCard = $('messages').querySelector('.changed-files[data-turn-id="separate-bulk-turn"]');
    await toggleAll();
    check(card.querySelectorAll('.changed-file-entry[open]').length === 5 && !otherCard.querySelector('.changed-file-entry').open, 'Bulk expansion affected another turn’s files');
    await toggleAll();
    check(!card.querySelector('.changed-file-entry[open]') && header.title === 'Expand all file diffs', 'Bulk collapse left a file open or a stale action tooltip');
    resetThread();
  }
  results.push('the file-count header expands/collapses every diff together, handles mixed states and incoming files, preserves panes/focus/scroll anchoring, and keeps other turns independent');
  {
    state.thread = { id: 'skip-test-diff-chat', cwd: '/work/project' }; $('welcome').hidden = true;
    const turn = 'skip-test-diff-turn';
    const testPaths = ['src/main.test.ts', 'src/main.spec.tsx', 'tests/helpers.ts', '__tests__/suite.ts', 'src\\test\\helper.cs', 'pkg/module_test.go', 'test_parser.py'];
    const sourcePaths = ['src/main.ts', 'src/contest.ts'];
    const patch = file => ({ id: 'skip-test-' + file, type: 'fileChange', status: 'completed', changes: [{ path: file, kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new' }] });
    for (const file of [...sourcePaths, ...testPaths]) renderItem(patch(file), false, turn);
    const card = $('messages').querySelector('.changed-files'), header = card.firstElementChild;
    check(header.querySelector('.change-non-test-summary')?.textContent === 'Excluding tests: 2 files+2−2' && header.querySelector('.change-counts').textContent === '+9−9', 'File summary did not show independent file and line totals excluding tests');
    const entry = file => [...card.querySelectorAll('.changed-file-entry')].find(entry => entry.dataset.path === file);
    fillSettings(state.options);
    check($('skip-test-diffs').checked, 'Skipping test diffs is not enabled by default');
    header.click();
    check(sourcePaths.every(file => entry(file).open) && testPaths.every(file => !entry(file).open), 'Bulk expansion opened test files or skipped ordinary source files');
    check(header.title === 'Collapse all file diffs', 'Skipped test files prevented bulk collapse');
    renderItem(patch('src/live.test.ts'), false, turn); renderItem(patch('src/live.ts'), false, turn);
    check(header.querySelector('.change-non-test-summary')?.textContent === 'Excluding tests: 3 files+3−3', 'Incoming edits did not update the non-test file and line counts');
    check(!entry('src/live.test.ts').open && entry('src/live.ts').open, 'Streaming file changes ignored the test diff preference');
    await toggleFile(entry(testPaths[0]));
    check(entry(testPaths[0]).open, 'Skipped test files cannot be opened individually');
    header.click();
    check(!card.querySelector('.changed-file-entry[open]'), 'Bulk collapse left manually opened test files expanded');
    $('skip-test-diffs').checked = false; await $('skip-test-diffs').onchange();
    Object.assign(preferences, await api.preferences()); fillSettings(state.options); header.click();
    check(!$('skip-test-diffs').checked && [...card.querySelectorAll('.changed-file-entry')].every(entry => entry.open), 'Disabling the saved setting did not restore expansion of every diff');
    const save = api.savePreferences; api.savePreferences = async () => { throw new Error('Preference write failed'); };
    $('skip-test-diffs').checked = true; await $('skip-test-diffs').onchange();
    check(!$('skip-test-diffs').checked && preferences.skipTestDiffs === false && !$('error').hidden, 'A failed preference write changed the selected diff behavior');
    api.savePreferences = save; $('error').hidden = true;
    $('skip-test-diffs').checked = true; await $('skip-test-diffs').onchange();
    resetThread();
    renderItem(patch('only.test.ts'), false, 'tests-only-turn');
    const testsOnly = $('messages').querySelector('.changed-files'); testsOnly.firstElementChild.click();
    check(!testsOnly.querySelector('.changed-file-entry[open]'), 'A tests-only summary ignored the skip preference');
    check(testsOnly.querySelector('.change-non-test-summary')?.textContent === 'Excluding tests: 0 files+0−0', 'A tests-only summary did not show zero non-test changes');
    renderItem({ id: 'renamed-test-summary', type: 'fileChange', status: 'completed', changes: [{ path: 'only.test.ts', kind: { type: 'update', move_path: 'only.ts' }, diff: '@@ -1 +1 @@\n-before\n+after' }] }, false, 'tests-only-turn');
    check(!testsOnly.querySelector('.change-non-test-summary') && testsOnly.firstElementChild.textContent === '1 file changed+2−2', 'Renaming the only test into a regular file left stale or redundant non-test counts');
    resetThread();
  }
  results.push('test diffs stay collapsed by default during bulk expansion and streaming, remain manually accessible, and the setting persists without changing behavior on failed saves');
  state.thread = { id: 'diff-reuse-chat', cwd: '/work/project' }; $('welcome').hidden = true;
  const reuseTurn = 'diff-reuse-turn';
  const appliedPatch = (id, path, diff, movePath) => ({ id, type: 'fileChange', status: 'completed', changes: [{ path, kind: { type: 'update', ...(movePath ? { move_path: movePath } : {}) }, diff }] });
  const originalPatch = appliedPatch('reuse-original', '/work/project/original.ts', '@@ -1 +1 @@\n-old\n+new\n' + ' context'.repeat(100) + '\n' + ' context\n'.repeat(200));
  renderItem(originalPatch, false, reuseTurn);
  renderItem(appliedPatch('reuse-other', '/work/project/other.ts', '@@ -1 +1 @@\n-a\n+b'), false, reuseTurn);
  const reusedCard = $('messages').querySelector('.changed-files');
  const reusedEntry = reusedCard.querySelector('.changed-file-entry'); await toggleFile(reusedEntry);
  const reusedPane = reusedEntry.querySelector('.changed-file-diff'); const originalPre = reusedPane.firstElementChild;
  const editorButton = reusedEntry.querySelector('.open-changed-file');
  reusedPane.focus({ preventScroll: true }); reusedPane.scrollTop = 120; reusedPane.scrollLeft = 90;
  check(reusedPane.scrollTop === 120 && reusedPane.scrollLeft === 90, 'Diff scroll fixture did not overflow');
  const selection = getSelection(); const range = document.createRange();
  range.selectNodeContents(originalPre.children[1]); selection.removeAllRanges(); selection.addRange(range);
  const selectedCode = selection.toString();
  renderItem({ id: 'reuse-pending', type: 'fileChange', status: 'inProgress', changes: [] }, false, reuseTurn);
  check(reusedCard.querySelector('.changed-file-diff') === reusedPane && reusedPane.firstElementChild === originalPre && document.activeElement === reusedPane && reusedPane.scrollTop === 120 && reusedPane.scrollLeft === 90 && selection.toString() === selectedCode, 'An unrelated pending patch reset the diff DOM, focus, scroll, or selected code');
  editorButton.focus({ preventScroll: true });
  renderItem(appliedPatch('reuse-pending', '/work/project/other.ts', '@@ -2 +2 @@\n-b\n+c'), false, reuseTurn);
  check(document.activeElement === editorButton && selection.toString() === selectedCode && reusedPane.scrollTop === 120 && reusedPane.scrollLeft === 90, 'Updating another file reset its sibling pane');
  renderItem({ id: 'reuse-late-reply', type: 'agentMessage', text: 'Still working.' }, false, reuseTurn);
  check(document.activeElement === editorButton && selection.toString() === selectedCode && reusedPane.scrollTop === 120 && reusedPane.scrollLeft === 90, `Moving the summary below a reply reset its pane: ${JSON.stringify({ focus: document.activeElement.className, selected: selection.toString(), top: reusedPane.scrollTop, left: reusedPane.scrollLeft })}`);
  renderItem(appliedPatch('reuse-next-edit', '/work/project/original.ts', '@@ -2 +2 @@\n-new\n+newer'), false, reuseTurn);
  check(reusedPane.children.length === 2 && reusedPane.firstElementChild === originalPre && document.activeElement === editorButton && reusedPane.scrollTop === 120 && reusedPane.scrollLeft === 90, 'Another edit to the same file rebuilt existing patches or reset its pane');
  renderItem(appliedPatch('reuse-rename', '/work/project/original.ts', '@@ -3 +3 @@\n-newer\n+renamed', '/work/project/middle.ts'), false, reuseTurn);
  check(reusedCard.querySelectorAll('.changed-file-entry').length === 2 && reusedEntry.dataset.path === '/work/project/middle.ts' && reusedEntry.open && reusedEntry.querySelector('.changed-file-diff') === reusedPane && document.activeElement === editorButton && reusedPane.scrollTop === 120 && reusedPane.scrollLeft === 90, 'Renaming duplicated the row or discarded its open pane, focus, or scroll position');
  renderItem(appliedPatch('reuse-rename-again', '/work/project/middle.ts', '@@ -4 +4 @@\n-renamed\n+final', '/work/project/final.ts'), false, reuseTurn);
  renderItem(appliedPatch('reuse-final-edit', '/work/project/final.ts', '@@ -5 +5 @@\n-final\n+finished'), false, reuseTurn);
  check(reusedCard.firstElementChild.textContent === '2 files changed+7−7' && reusedEntry.dataset.path === '/work/project/final.ts' && reusedEntry.querySelector('.change-counts').textContent === '+5−5' && reusedPane.children.length === 5 && reusedPane.firstElementChild === originalPre, 'Rename chains lost or duplicated previous patches and counts');
  const reuseOpenLink = api.openLink; const openedRename = []; api.openLink = async (href, context) => openedRename.push({ href, context });
  await editorButton.onclick(); api.openLink = reuseOpenLink;
  check(openedRename[0].href === '/work/project/final.ts#L1' && openedRename[0].context.cwd === '/work/project', 'The reused editor button still opened the source of a rename');
  renderItem({ id: 'reuse-source-name', type: 'fileChange', status: 'completed', changes: [{ path: '/work/project/original.ts', kind: { type: 'add' }, diff: 'a different file\n' }] }, false, reuseTurn);
  check(reusedCard.querySelectorAll('.changed-file-entry').length === 3 && reusedEntry.dataset.path === '/work/project/final.ts' && reusedCard.lastElementChild.lastElementChild !== reusedEntry, 'Creating a new file at the old path merged it with the renamed file');
  renderItem({ ...appliedPatch('reuse-failed-rename', '/work/project/final.ts', '-finished\n+bad', '/work/project/failed.ts'), status: 'failed' }, false, reuseTurn);
  check(reusedEntry.dataset.path === '/work/project/final.ts' && reusedCard.firstElementChild.textContent === '3 files changed+8−7', 'An unsuccessful rename changed the final path or counts');
  selection.removeAllRanges(); resetThread();
  results.push('diff updates reuse panes and existing patches, preserve focus/selection/scroll through replies and row moves, merge rename chains and counts, and open the final path without merging reused source names');
  state.thread = { id: 'anchored-diff-chat', cwd: '/work/project' }; state.connected = true; $('welcome').hidden = true;
  const anchorTurn = 'anchored-diff-turn';
  state.active.set(state.thread.id, anchorTurn);
  const paintDiff = () => new Promise(resolve => setTimeout(resolve, 60));
  const beforeDiff = { id: 'above-diff', type: 'agentMessage', text: 'Earlier explanation.\n\n'.repeat(30) };
  renderItem(beforeDiff, false, anchorTurn);
  renderItem(appliedPatch('anchor-patch', '/work/project/read.ts', originalPatch.changes[0].diff), false, anchorTurn);
  const anchoredCard = $('messages').querySelector('.changed-files');
  const anchoredEntry = anchoredCard.querySelector('.changed-file-entry'); await toggleFile(anchoredEntry);
  const anchorPane = anchoredEntry.querySelector('.changed-file-diff'); const chatViewport = $('timeline');
  chatViewport.scrollTop += anchoredEntry.getBoundingClientRect().top - chatViewport.getBoundingClientRect().top - 20;
  anchorPane.focus({ preventScroll: true }); anchorPane.scrollTop = 120; anchorPane.scrollLeft = 90;
  const initialAnchorTop = anchoredEntry.getBoundingClientRect().top;
  const viewportHeight = chatViewport.clientHeight;
  check(!timelineView.following && timelineView.reading === anchoredEntry && !$('jump-latest').hidden, 'Opening a diff did not pause following or offer Jump to latest');
  handleNotification({ method: 'item/agentMessage/delta', params: { threadId: state.thread.id, itemId: beforeDiff.id, delta: 'More explanation above the diff.\n\n'.repeat(15) } });
  await paintDiff();
  check(Math.abs(anchoredEntry.getBoundingClientRect().top - initialAnchorTop) < 1 && anchorPane.scrollTop === 120 && anchorPane.scrollLeft === 90, 'Growing text above the diff moved the viewport or reset its inner scroll');
  handleNotification({ method: 'item/started', params: { threadId: state.thread.id, turnId: anchorTurn, item: { id: 'below-diff', type: 'agentMessage', text: 'A new reply below the diff.' } } });
  handleNotification({ method: 'item/agentMessage/delta', params: { threadId: state.thread.id, itemId: 'below-diff', delta: '\n\nNew streamed output.'.repeat(30) } });
  handleNotification({ method: 'item/started', params: { threadId: state.thread.id, turnId: anchorTurn, item: { id: 'below-tool', type: 'commandExecution', command: 'npm test', status: 'inProgress' } } });
  handleNotification({ method: 'item/completed', params: { threadId: state.thread.id, turnId: anchorTurn, item: appliedPatch('anchor-next-patch', '/work/project/read.ts', '@@ -2 +2 @@\n-new\n+newer') } });
  await paintDiff();
  check(anchoredCard.compareDocumentPosition(state.items.get('below-diff').element) & Node.DOCUMENT_POSITION_FOLLOWING, 'New output moved an expanded changes card below the reply');
  check(Math.abs(anchoredEntry.getBoundingClientRect().top - initialAnchorTop) < 1 && document.activeElement === anchorPane && anchorPane.scrollTop === 120 && anchorPane.scrollLeft === 90 && !timelineView.following, 'Live replies, tool output, or another patch moved the diff while reading');
  const jumpRect = $('jump-latest').getBoundingClientRect(); const viewportRect = chatViewport.getBoundingClientRect();
  check(jumpRect.left >= viewportRect.left && jumpRect.right <= viewportRect.right && jumpRect.bottom <= viewportRect.bottom && jumpRect.top >= viewportRect.top, 'Jump to latest is outside the conversation viewport');
  $('jump-latest').click();
  check(timelineView.following && !timelineView.reading && $('jump-latest').hidden && timelineAtBottom() && chatViewport.clientHeight === viewportHeight, 'Jump to latest did not resume following or shifted the layout');
  handleNotification({ method: 'item/agentMessage/delta', params: { threadId: state.thread.id, itemId: 'below-diff', delta: '\n\nMore output after resuming.'.repeat(50) } });
  await paintDiff();
  check(timelineView.following && timelineAtBottom(), 'Resumed following stopped when a large streamed update arrived');
  anchorPane.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -30 }));
  check(!timelineView.following && timelineView.reading === anchoredEntry, 'Reading an already-open diff did not pause following again');
  chatViewport.scrollTop = chatViewport.scrollHeight;
  const lateImage = messageImage(png, 'Late image'); $('messages').append(lateImage); await lateImage.imageReady;
  await paintDiff();
  check(!timelineView.following && !$('jump-latest').hidden, 'A late image forced following back on while a diff was being read');
  chatViewport.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  check(!timelineView.following && !timelineView.reading, 'Reading another part of the chat kept anchoring an old diff');
  state.active.delete(state.thread.id); anchoredEntry.open = false; anchoredEntry.open = true; resetThread(); await paintDiff();
  check(timelineView.following && !timelineView.reading && $('jump-latest').hidden, 'A new conversation inherited the paused diff view');
  results.push('expanded diffs stay anchored through growing replies, tools, and patches; Jump to latest resumes large streaming updates without layout shifts, and later diff interaction or images respect the paused view');
  state.thread = { id: 'queue-follow-chat', cwd: '/work/project' }; state.connected = true; $('welcome').hidden = true;
  state.owned.add(state.thread.id); state.active.set(state.thread.id, 'queue-follow-turn');
  renderItem({ id: 'queue-follow-reply', type: 'agentMessage', text: 'Live output.\n\n'.repeat(100) }, false, 'queue-follow-turn');
  updateBusy(); scrollToBottom(true); await paintDiff();
  const beforeQueueHeight = $('timeline').clientHeight;
  $('prompt').value = 'First queued follow-up'; await send(); await paintDiff();
  const followQueue = state.queues.get(queueKey(state.thread.id));
  check(followQueue.messages.length === 1 && $('timeline').clientHeight < beforeQueueHeight, 'Queued message did not resize the composer fixture');
  check(timelineView.following && timelineAtBottom() && $('jump-latest').hidden, 'Adding a queued message paused following during composer resize');
  handleNotification({ method: 'item/agentMessage/delta', params: { threadId: state.thread.id, itemId: 'queue-follow-reply', delta: '\n\nOutput after queueing.'.repeat(30) } });
  await paintDiff();
  check(timelineView.following && timelineAtBottom(), 'Streaming stopped following after the queue resized the composer');
  $('timeline').scrollTop = 0; $('timeline').dispatchEvent(new Event('scroll'));
  const pausedQueueTop = $('timeline').scrollTop;
  $('prompt').value = 'Second queued follow-up'; await send(); await paintDiff();
  check(!timelineView.following && $('timeline').scrollTop === pausedQueueTop && !$('jump-latest').hidden, 'Queue resizing pulled a manually scrolled conversation to the bottom');
  renderItem(appliedPatch('queue-follow-patch', '/work/project/queued.ts', originalPatch.changes[0].diff), false, 'queue-follow-turn');
  const queueDiff = $('messages').querySelector('.changed-file-entry'); await toggleFile(queueDiff);
  const queuePane = queueDiff.querySelector('.changed-file-diff'); queuePane.scrollTop = 120;
  $('timeline').scrollTop += queueDiff.getBoundingClientRect().top - $('timeline').getBoundingClientRect().top - 20;
  const queueDiffTop = queueDiff.getBoundingClientRect().top;
  $('prompt').value = 'Third queued follow-up'; await send(); await paintDiff();
  check(followQueue.messages.length === 3 && !timelineView.following && timelineView.reading === queueDiff && queuePane.scrollTop === 120 && Math.abs(queueDiff.getBoundingClientRect().top - queueDiffTop) < 1, 'Queue resizing resumed following or moved the diff being read');
  followQueue.messages = []; await persistQueue(followQueue); state.queues.delete(followQueue.key);
  state.active.delete(state.thread.id); state.owned.delete(state.thread.id); resetThread();
  results.push('queued follow-ups keep the latest output visible through composer resizes, continue streaming, and preserve manual scrolling and anchored diffs');
  const diffCases = [
    ['const pattern = /驗證碼|認証コード/;', 'const pattern = /驗證碼|確認碼|認証コード/;', [], ['確認碼|']],
    ['const total = first + second;', 'const amount = first - second;', ['total', '+'], ['amount', '-']],
    ['const face = "😀";', 'const face = "😃";', ['😀'], ['😃']],
    ['const a = 1;', 'const  a = 1;', [' '], ['  ']],
    ['completely removed', 'unrelated insertion', [], []],
    ['const same = 1;', 'const same = 1;', [], []]
  ];
  for (const [before, after, removed, added] of diffCases) {
    const patch = `--- a/file.ts\n+++ b/file.ts\n@@ -1 +1 @@\n-${before}\n+${after}`;
    const pre = renderDiff(patch);
    check(pre.textContent === patch + '\n', 'Inline highlights altered the original diff text');
    for (const [kind, expected] of [['removed', removed], ['added', added]]) {
      const actual = [...pre.querySelectorAll(`.diff-${kind} .diff-word-change`)].map(span => span.textContent);
      check(JSON.stringify(actual) === JSON.stringify(expected), `Incorrect ${kind} highlights: ${JSON.stringify(actual)}`);
    }
    check(pre.children[0].classList.contains('diff-metadata') && pre.children[1].classList.contains('diff-metadata'), 'File headers were highlighted as code changes');
  }
  const numberedPatch = 'diff --git a/file.ts b/file.ts\n--- a/file.ts\n+++ b/file.ts\n@@ -10,2 +20,3 @@\n same\n-before\n+after\n+another\n\\ No newline at end of file\n@@ -30 +40 @@\n-last\n+next';
  const numberedDiff = renderDiff(numberedPatch);
  const numberedRows = [...numberedDiff.children];
  check(JSON.stringify(numberedRows.slice(4, 8).map(row => [row.dataset.oldLine, row.dataset.newLine])) === JSON.stringify([['10', '20'], ['11', ''], ['', '21'], ['', '22']]) && numberedRows[8].dataset.oldLine === '' && numberedRows[10].dataset.oldLine === '30' && numberedRows[11].dataset.newLine === '40', 'Diff gutters misnumbered context, edits, no-newline markers, or later hunks');
  const diffStyleFixture = document.createElement('div'); diffStyleFixture.className = 'changed-file-diff'; diffStyleFixture.append(numberedDiff); $('messages').append(diffStyleFixture);
  check(getComputedStyle(numberedRows[0]).display === 'none' && numberedRows[3].getBoundingClientRect().height === 8 && numberedRows[4].getBoundingClientRect().height === 20, 'GitFerry-style metadata, hunk spacing, or line height was lost');
  check(getComputedStyle(numberedRows[5]).backgroundColor !== 'rgba(0, 0, 0, 0)' && getComputedStyle(numberedRows[6]).backgroundColor !== 'rgba(0, 0, 0, 0)', 'Added and removed rows have no full-width background');
  const diffCopySelection = getSelection(); const diffCopyRange = document.createRange(); diffCopyRange.selectNodeContents(numberedRows[5]); diffCopySelection.removeAllRanges(); diffCopySelection.addRange(diffCopyRange);
  check(diffCopySelection.toString().trim() === '-before' && numberedDiff.textContent === numberedPatch + '\n', 'Line numbers changed copied code or the original patch text');
  diffCopySelection.removeAllRanges(); diffStyleFixture.remove();
  const unsafeDiff = renderDiff('-const text = "safe";\n+const text = "<img src=x onerror=alert(1)>";');
  check(!unsafeDiff.querySelector('img') && unsafeDiff.textContent.includes('<img src=x onerror=alert(1)>'), 'Inline highlights rendered code as HTML');
  const separateHunks = renderDiff('@@ -1 +1 @@\n-before value\n context\n+after value\n@@ -2 +2 @@\n+added only\n-removed only');
  check(!separateHunks.querySelector('.diff-word-change'), 'Inline highlights paired lines across context or hunks');
  for (const before of ['x'.repeat(2500), 'a '.repeat(200)]) check(!diffWordRanges(before, before + 'changed').some(ranges => ranges.length), 'Long lines exceeded inline highlighting limits');
  const hugePatch = renderDiff(' context\n'.repeat(21000) + '-const old = 1;\n+const newer = 1;');
  check(!hugePatch.querySelector('.diff-word-change') && hugePatch.querySelector('.diff-added'), 'Large diffs lost their fallback line colors');
  results.push('inline diffs highlight only changed Unicode words and punctuation, preserve text and safe HTML, respect hunk boundaries, and bound work for large patches');
  const soundRpc = api.rpc; const soundPreferenceWriter = api.savePreferences;
  api.rpc = async () => ({ data: [], nextCursor: null }); state.active.clear(); state.queues.clear();
  let soundPlays = 0; completionSound.audio.play = async () => { soundPlays++; };
  delete preferences.completionSound; fillSettings(state.options);
  check($('completion-sound').checked && !$('completion-sound').closest('form'), 'Completion sounds are not enabled by default or can submit connection settings');
  const soundFinish = (id, status = 'completed', threadId = 'sound-background-chat') => handleNotification({ method: 'turn/completed', params: { threadId, turn: { id, status } } });
  completionSound.lastAt = -Infinity;
  soundFinish('sound-first'); soundFinish('sound-first'); soundFinish('sound-burst');
  check(soundPlays === 1 && completionSound.audio.volume === 0.5 && $('completion-volume-value').value === '50%', 'Completion sounds repeated for duplicates, overlapping chats, or ignored the default volume');
  completionSound.lastAt = -Infinity; soundFinish('sound-failed', 'failed'); soundFinish('sound-stopped', 'interrupted');
  state.active.set('sound-background-chat', 'newer-sound-turn'); soundFinish('stale-sound-turn'); state.active.clear();
  check(soundPlays === 1, 'Failure, cancellation, or a stale turn triggered a completion chime');
  const soundQueue = { key: queueKey('sound-background-chat'), machine: accessKey(), thread: { id: 'sound-background-chat' }, messages: [{ text: 'Next task' }], paused: false, editing: true };
  state.queues.set(soundQueue.key, soundQueue); soundFinish('sound-intermediate');
  check(soundPlays === 1, 'An intermediate queued turn triggered a completion chime');
  soundQueue.paused = true; soundFinish('sound-final');
  check(soundPlays === 2, 'A finished background chat did not play its chime');
  $('completion-sound').checked = false; await $('completion-sound').onchange();
  Object.assign(preferences, await api.preferences()); fillSettings(state.options); completionSound.lastAt = -Infinity; soundFinish('sound-disabled');
  check(!preferences.completionSound && !$('completion-sound').checked && soundPlays === 2, 'Disabling completion sounds did not persist or still played a chime');
  await $('preview-completion-sound').onclick(); check(soundPlays === 3, 'The sound Preview button did not play on request');
  api.savePreferences = async () => { throw new Error('Sound preference save failed'); };
  $('completion-sound').checked = true; await $('completion-sound').onchange();
  check(!$('completion-sound').checked && !preferences.completionSound && !$('completion-sound').disabled, 'Failed sound preference save did not restore the previous setting');
  api.savePreferences = soundPreferenceWriter;
  $('completion-volume').value = '80'; $('completion-volume').oninput();
  check($('completion-volume-value').value === '80%' && completionSound.audio.volume === 0.8 && !$('completion-volume').closest('form'), 'The volume slider did not update the playing audio or can reconnect chats');
  await $('completion-volume').onchange(); Object.assign(preferences, await api.preferences()); fillSettings(state.options);
  check($('completion-volume').value === '80' && preferences.completionVolume === 80, 'The completion volume did not survive preference reload');
  await playCompletionSound(true);
  check(soundPlays === 4 && completionSound.audio.volume === 0.8 && diagnostics.some(entry => entry.event === 'completion-sound.started' && entry.details.status === '80%'), 'Preview did not use the selected volume or log successful playback');
  $('completion-sound').checked = true; await $('completion-sound').onchange();
  $('completion-volume').value = '0'; $('completion-volume').oninput(); await $('completion-volume').onchange();
  completionSound.lastAt = -Infinity; soundFinish('sound-volume-muted'); await playCompletionSound(true);
  check(soundPlays === 4 && preferences.completionVolume === 0 && $('completion-volume-value').value === '0%', 'Zero volume did not mute completion and preview playback');
  api.savePreferences = async () => { throw new Error('Volume save failed'); };
  $('completion-volume').value = '60'; $('completion-volume').oninput(); await $('completion-volume').onchange();
  check($('completion-volume').value === '0' && $('completion-volume-value').value === '0%' && completionSound.audio.volume === 0 && !$('completion-volume').disabled, 'A failed volume save did not restore its previous level');
  $('completion-volume').value = '50'; $('completion-volume').oninput();
  completionSound.audio.play = async () => { throw new Error('Audio output unavailable'); };
  await playCompletionSound(true);
  check($('error-text').textContent.includes('Audio output unavailable') && diagnostics.some(entry => entry.event === 'completion-sound.failed' && entry.details.phase === 'preview'), 'A silent Preview playback failure was not shown and logged');
  setCompletionVolume(preferences.completionVolume ?? 50);
  api.savePreferences = soundPreferenceWriter; api.rpc = soundRpc; state.queues.clear(); $('error').hidden = true;
  completionSound.audio.play = async () => {};
  results.push('completion chimes preserve cooldowns and queue behavior, persist live volume and muting, restore failed saves, and preview at the selected level with playback diagnostics');

  {
  const paint = () => new Promise(resolve => setTimeout(resolve, 40));
  resetThread(); state.active.clear(); state.queues.clear(); state.connected = true;
  const pinOptions = state.options; state.options = { mode: 'local' };
  const pinThread = { id: 'pin-chat', cwd: '/tmp', name: 'Message pins' };
  setThread(pinThread);
  const pinnedQuestion = { id: 'pin-question', type: 'userMessage', content: [{ type: 'text', text: 'Keep this question <img src=x onerror=alert(1)>' }] };
  const pinnedReply = { id: 'pin-reply', type: 'agentMessage', text: '**Useful answer** with a [link](https://example.com).' };
  const questionRecord = renderItem(pinnedQuestion, false, 'pin-turn');
  const pinRecord = renderItem(pinnedReply, false, 'pin-turn');
  const followingPin = renderItem({ id: 'pin-following', type: 'agentMessage', text: 'Newer messages.\n\n'.repeat(120) }, false, 'pin-latest-turn');
  state.active.set(pinThread.id, 'pin-latest-turn'); state.owned.add(pinThread.id); updateBusy();
  check(!questionRecord.pinButton.disabled && questionRecord.label.querySelector('.edit-message').disabled, 'Pinning was blocked during a running turn');
  await questionRecord.pinButton.onclick(); await pinRecord.pinButton.onclick();
  check(currentMessagePins().length === 2 && !$('pinned-messages').hidden && $('pinned-messages').children.length === 2 && $('pinned-messages').getBoundingClientRect().height <= 42, 'Message pins were not saved as a compact row: ' + JSON.stringify({ pins: currentMessagePins().length, hidden: $('pinned-messages').hidden, chips: $('pinned-messages').children.length, height: $('pinned-messages').getBoundingClientRect().height, error: $('error-text').textContent }));
  check($('pinned-messages').firstElementChild.textContent.includes('Useful answer') && $('pinned-messages').lastElementChild.textContent.includes('Keep this question'), 'Newer bookmarks were not displayed first');
  check(!$('pinned-messages').querySelector('img,a') && $('pinned-messages').textContent.includes('<img src=x'), 'Pinned text was interpreted as HTML');
  check(pinRecord.pinButton.getAttribute('aria-pressed') === 'true', 'The message pin button did not reflect its saved state');
  check(pinRecord.element.classList.contains('message-pinned') && questionRecord.element.classList.contains('message-pinned') && getComputedStyle(pinRecord.element).backgroundColor !== 'rgba(0, 0, 0, 0)', 'Pinned messages did not receive their persistent yellow highlight');
  const pinBarTop = $('pinned-messages').getBoundingClientRect().top;
  await $('pinned-messages').querySelector('.jump-pinned-message').onclick();
  await paint();
  const pinnedTop = pinRecord.element.getBoundingClientRect().top;
  check(Math.abs(pinnedTop - $('timeline').getBoundingClientRect().top - 12) <= 1 && !timelineView.following && timelineView.reading === pinRecord.element && document.activeElement === pinRecord.element, 'Clicking a pin did not scroll to and anchor the message');
  renderItem({ ...pinnedQuestion, content: [{ type: 'text', text: 'Older text grows.\n'.repeat(60) }] }, false, 'pin-turn');
  renderItem({ ...followingPin.item, text: followingPin.item.text + '\nMore streaming output.' }, false, 'pin-latest-turn');
  scrollToBottom(); await paint();
  check(Math.abs(pinRecord.element.getBoundingClientRect().top - pinnedTop) <= 1 && $('pinned-messages').getBoundingClientRect().top === pinBarTop, 'Streaming output moved the pinned message or its fixed strip');
  const stablePinButton = pinRecord.pinButton;
  stablePinButton.focus({ preventScroll: true });
  renderItem({ ...pinnedReply, text: pinnedReply.text + '\nStreaming addition.' }, false, 'pin-turn');
  check(pinRecord.pinButton === stablePinButton && document.activeElement === stablePinButton, 'Streaming recreated or unfocused the message pin button');
  const pinWriter = api.savePreferences;
  const stalePreferences = await api.preferences(); let releasePinTheme;
  api.savePreferences = patch => patch.theme ? new Promise(resolve => { releasePinTheme = () => resolve({ ...stalePreferences, theme: patch.theme }); }) : pinWriter(patch);
  const slowTheme = savePreferences({ theme: 'purple' });
  await saveMessagePin({ itemId: 'extra-pin', turnId: 'missing-turn', preview: 'Codex: Other saved message' }, true);
  releasePinTheme(); await slowTheme;
  check(currentMessagePins().length === 3, 'A delayed theme response overwrote newly saved pins');
  api.savePreferences = async () => { throw new Error('Pin save failed'); };
  await $('pinned-messages').querySelector('.unpin-message').onclick();
  check(currentMessagePins().length === 3 && $('error-text').textContent.includes('Pin save failed') && !pinRecord.pinButton.disabled, 'A failed pin save removed the existing pin or left controls disabled');
  api.savePreferences = pinWriter; $('error').hidden = true;
  delete preferences.messagePins; Object.assign(preferences, await api.preferences());
  check(currentMessagePins().length === 3, 'Message pins did not survive preference reload');
  state.active.clear();
  const pinCalls = [];
  api.rpc = async (method, params) => {
    pinCalls.push({ method, params });
    if (method === 'thread/read') return { thread: pinThread };
    if (!params.cursor) return { data: [{ id: 'pin-latest-turn', items: [followingPin.item] }], nextCursor: 'pin-page-one' };
    if (params.cursor === 'pin-page-one') return { data: [{ id: 'pin-middle-turn', items: [{ id: 'pin-middle', type: 'agentMessage', text: 'Middle history.' }] }], nextCursor: 'pin-page-two' };
    return { data: [{ id: 'pin-turn', items: [pinnedQuestion, pinnedReply] }], nextCursor: null };
  };
  await openThread(pinThread);
  check(!$('pinned-messages').hidden && pinCalls.length === 2 && !state.items.has(pinnedReply.id), 'Reopening lost pins or eagerly loaded older history');
  check($('pinned-messages').firstElementChild.textContent.includes('Other saved message') && $('pinned-messages').lastElementChild.textContent.includes('Keep this question'), 'Reload changed the newest-first bookmark order');
  await $('pinned-messages').querySelectorAll('.jump-pinned-message')[1].onclick();
  check(pinCalls.filter(call => call.params.cursor).length === 2 && timelineView.reading === state.items.get(pinnedReply.id).element && pinCalls.every(call => ['thread/read', 'thread/turns/list'].includes(call.method)), 'An old pin did not load missing history or used a write operation');
  await $('pinned-messages').querySelector('.jump-pinned-message').onclick();
  check($('error-text').textContent.includes('no longer in the conversation') && currentMessagePins().length === 3, 'A deleted pinned message failed silently or removed its pin');
  await $('pinned-messages').querySelector('.unpin-message').onclick();
  check(currentMessagePins().length === 2, 'A missing pinned message could not be unpinned');
  state.options = { mode: 'ssh', host: 'pin-host', port: 22 }; renderMessagePins();
  check($('pinned-messages').hidden, 'Local message pins leaked onto another machine');
  state.options = { mode: 'local' }; resetThread(); setThread({ id: 'another-pin-chat', cwd: '/tmp' });
  check($('pinned-messages').hidden, 'Message pins leaked into a different conversation');
  await openThread(pinThread);
  let releasePinPage; let pinPageRequests = 0;
  api.rpc = async () => { pinPageRequests++; return new Promise(resolve => { releasePinPage = resolve; }); };
  const oldPinJump = jumpToMessagePin(currentMessagePins()[1]);
  const sharedPinPage = loadOlderTurns();
  check(pinPageRequests === 1, 'Pin navigation and manual history loading requested the same page twice');
  resetThread(); setThread({ id: 'changed-pin-chat', cwd: '/tmp' });
  releasePinPage({ data: [{ id: 'pin-turn', items: [pinnedReply] }], nextCursor: null });
  await Promise.all([oldPinJump, sharedPinPage]);
  check(state.thread.id === 'changed-pin-chat' && !state.items.has(pinnedReply.id) && $('pinned-messages').hidden && !$('older-turns').disabled, 'A stale pin jump changed another chat or left history controls locked');
  state.options = pinOptions; $('error').hidden = true; resetThread();
  results.push('message pins persist per conversation and machine in a compact fixed row, navigate older history on demand, stay anchored during streaming, preserve focus, and handle failed saves, missing messages, and navigation races');
  }
  {
    const before = { rpc: api.rpc, options: state.options, connected: state.connected, models: state.models, threads: state.threads, active: new Map(state.active), owned: new Set(state.owned), pins: preferences.messagePins, drafts: { ...drafts, pending: new Map(drafts.pending) }, agent: agents.current };
    resetThread(); state.active.clear(); state.queues.clear(); state.connected = true;
    const options = { mode: 'local', agents: [{ id: 'codex', name: 'Codex', connected: true, methods: ['thread/read', 'thread/turns/list', 'thread/items/read', 'thread/revert'] }] };
    state.options = options; agents.current = 'codex';
    const thread = { id: 'fast-pin-chat', name: 'Fast pinned history', cwd: '/tmp' }, other = { id: 'fast-pin-other-chat', name: 'Other fast-pin chat', cwd: '/tmp' };
    const a = { id: 'fast-pin-a', type: 'agentMessage', text: 'Fetched answer A has the full original message.' }, b = { id: 'fast-pin-b', type: 'userMessage', content: [{ type: 'text', text: 'Fetched question B is separate old history.' }] };
    const pin = (itemId, turnId) => ({ itemId, turnId, preview: itemId + ' preview only' });
    const pins = [pin(a.id, 'fast-old-turn'), pin(b.id, 'fast-other-old-turn'), pin('fast-pin-missing', 'missing-turn'), pin('fast-pin-network', 'network-turn'), pin('fast-pin-stale', 'stale-turn'), pin('fast-pin-compat', 'compat-turn')];
    preferences.messagePins = { [accessKey()]: { [thread.id]: pins } };
    const calls = []; let releaseContext, releaseDirect;
    api.rpc = async (method, params) => {
      calls.push({ method, params: structuredClone(params) });
      if (method === 'thread/read') return { thread: params.threadId === other.id ? other : thread };
      if (method === 'thread/items/read') {
        const id = params.itemIds[0];
        if (id === 'fast-pin-missing') return { data: [] };
        if (id === 'fast-pin-network') throw new Error('Pinned message network failure');
        if (id === 'fast-pin-stale') return new Promise(resolve => { releaseDirect = resolve; });
        if (id === 'fast-pin-compat') { const error = new Error('Method not found: thread/items/read'); error.code = -32601; throw error; }
        return { data: [{ turnId: params.turnId, item: id === a.id ? a : b, startedAtMs: Date.UTC(2026, 10, 10, 12) }] };
      }
      if (method === 'thread/turns/list') {
        if (params.threadId === other.id) return { data: [{ id: 'fast-other-latest-turn', items: [{ id: 'fast-other-latest', type: 'agentMessage', text: 'Other conversation output.' }] }], nextCursor: null };
        if (params.cursor === 'fast-deep-one') return { data: [{ id: 'fast-middle-turn', items: [{ id: 'fast-middle', type: 'agentMessage', text: 'Middle history before the latest output.' }] }], nextCursor: 'fast-deep-two' };
        if (params.cursor === 'fast-deep-two') return new Promise(resolve => { releaseContext = resolve; });
        if (params.cursor === 'fast-compat-cursor') return { data: [{ id: 'compat-turn', items: [{ id: 'fast-pin-compat', type: 'agentMessage', text: 'Pinned compatibility history.' }] }], nextCursor: null };
        return { data: [{ id: 'fast-latest-turn', status: 'inProgress', items: [{ id: 'fast-latest-one', type: 'agentMessage', text: 'Latest output one.' }, { id: 'fast-latest-two', type: 'agentMessage', text: 'Latest output two.' }] }], nextCursor: 'fast-deep-one' };
      }
      throw new Error('Pinned navigation must not execute ' + method);
    };
    state.threads = [thread, other]; await openThread(thread); state.active.set('fast-pin-background', 'background-turn'); state.owned.add(thread.id);
    $('prompt').value = 'Keep this unsent pin-navigation draft';
    const latestOne = state.items.get('fast-latest-one'), latestTwo = state.items.get('fast-latest-two');
    const jump = async target => [...$('pinned-messages').querySelectorAll('.jump-pinned-message')]
      .find(button => button.title === `Go to pinned message: ${target.preview}`).onclick();
    const stable = () => state.options === options && state.thread?.id === thread.id && state.active.get(thread.id) === 'fast-latest-turn' && state.active.get('fast-pin-background') === 'background-turn' && $('prompt').value === 'Keep this unsent pin-navigation draft' && state.items.get('fast-latest-one') === latestOne && state.items.get('fast-latest-two') === latestTwo;
    const beforeDirect = calls.length;
    await jump(pins[0]);
    const fetchedA = state.items.get(a.id);
    check(calls.length === beforeDirect + 1 && calls.at(-1).method === 'thread/items/read' && JSON.stringify(calls.at(-1).params) === JSON.stringify({ threadId: thread.id, turnId: pins[0].turnId, itemIds: [a.id] }) && state.turnCursor === 'fast-deep-one', 'An old pin paged through deep history instead of issuing one bounded direct item read');
    check(fetchedA?.pinContext?.classList.contains('pin-context') && fetchedA.pinContext.isConnected && (fetchedA.pinContext.compareDocumentPosition($('messages')) & Node.DOCUMENT_POSITION_FOLLOWING) && fetchedA.body.textContent.includes(a.text) && !$('messages').contains(fetchedA.element) && stable(), 'A direct pin fetch omitted the actual message, inserted it into latest history, or disturbed the running chat/draft');
    check(!fetchedA.pinContext.querySelector('.load-pin-context').disabled && !fetchedA.pinButton.disabled, 'A fetched answer disabled its pin action or failed to enable surrounding history with an older cursor');
    state.turnCursor = null; await jump(pins[0]);
    check(fetchedA.pinContext.querySelector('.load-pin-context').disabled && !fetchedA.pinButton.disabled, 'A missing history cursor disabled the fetched message pin instead of its footer load button');
    state.turnCursor = 'fast-deep-one';
    await jump(pins[0]); await jump(pins[1]); await jump(pins[0]);
    check(calls.slice(beforeDirect).filter(call => call.method === 'thread/items/read').length === 2 && state.items.get(a.id) === fetchedA && fetchedA.element.isConnected && stable(), 'Repeated or cross-pin jumps refetched cached messages or lost the current conversation');
    await jump(pins[1]); const fetchedB = state.items.get(b.id);
    check(!fetchedB.pinContext.querySelector('.load-pin-context').disabled && !fetchedB.pinButton.disabled && fetchedB.label.querySelector('.edit-message').disabled, 'A fetched user message mixed up its disabled edit action, enabled pin action, or footer load control');
    state.turnCursor = null; await jump(pins[1]);
    check(fetchedB.pinContext.querySelector('.load-pin-context').disabled && !fetchedB.pinButton.disabled, 'A fetched user message disabled its pin action when surrounding history was exhausted');
    state.turnCursor = 'fast-deep-one'; await jump(pins[0]);
    for (const [target, errorText] of [[pins[2], 'no longer in the conversation'], [pins[3], 'Pinned message network failure']]) {
      const count = calls.length; $('error').hidden = true; await jump(target);
      check(!$('error').hidden && $('error-text').textContent.includes(errorText) && calls.length === count + 1 && calls.at(-1).method === 'thread/items/read' && !state.items.has(target.itemId) && stable(), 'A missing/network-failed direct pin silently failed, walked history, or changed the current draft');
    }
    $('error').hidden = true; await jump(pins[0]);
    const surrounding = [...fetchedA.pinContext.querySelectorAll('button')].find(button => button.textContent === 'Load surrounding history');
    check(Boolean(surrounding), 'A directly loaded pinned message omitted its explicit surrounding-history action');
    const pinTop = fetchedA.element.getBoundingClientRect().top;
    const beforeSurrounding = calls.length, loadingContext = surrounding.onclick(); await settle();
    check(Boolean(releaseContext) && fetchedA.pinContext?.isConnected && fetchedA.element.isConnected && calls.slice(beforeSurrounding).every(call => call.method === 'thread/turns/list' && call.params.limit === 25) && stable(), 'Loading surrounding history hid the pinned preview too early, changed page size, or reset active work');
    check(Math.abs(fetchedA.element.getBoundingClientRect().top - pinTop) <= 1 && fetchedA.element.getBoundingClientRect().bottom > $('timeline').getBoundingClientRect().top, 'Loading a surrounding-history page scrolled the pinned message offscreen');
    releaseContext({ data: [{ id: pins[0].turnId, items: [{ id: 'fast-before-target', type: 'agentMessage', text: 'History immediately before the pin.' }, a, { id: 'fast-after-target', type: 'agentMessage', text: 'History immediately after the pin.' }] }], nextCursor: null });
    await loadingContext;
    check(Math.abs(fetchedA.element.getBoundingClientRect().top - pinTop) <= 1, 'Promoting the pinned message into normal history changed its visible position');
    const ordered = [...$('messages').children].filter(element => element.classList.contains('message')).map(element => element.querySelector('.message-body').textContent.trim());
    check(state.items.get(a.id) === fetchedA && !fetchedA.pinContext && $('messages').contains(fetchedA.element) && ordered.join('|') === ['History immediately before the pin.', a.text, 'History immediately after the pin.', 'Middle history before the latest output.', 'Latest output one.', 'Latest output two.'].join('|') && ordered.filter(text => text === a.text).length === 1 && stable(), 'Normal history failed to promote a cached pin exactly once at its chronological position');
    await jump(pins[1]); check(state.items.get(b.id)?.pinContext?.isConnected, 'The other cached pin could not reopen its inline preview');
    resetThread(); check(!$('timeline').querySelector('.pin-context') && !state.items.has(b.id), 'Resetting a conversation retained its pinned preview/cache');
    await openThread(thread); await jump(pins[1]); await openThread(other);
    check(!$('timeline').querySelector('.pin-context') && !state.items.has(b.id), 'Opening another conversation retained the prior pinned preview');
    await openThread(thread);
    const staleJump = jump(pins[4]); check(Boolean(releaseDirect), 'The stale pin fixture did not start a direct read');
    await openThread(other); releaseDirect({ data: [{ turnId: pins[4].turnId, item: { id: pins[4].itemId, type: 'agentMessage', text: 'Stale pinned result must stay hidden.' } }] }); await staleJump;
    check(state.thread?.id === other.id && !state.items.has(pins[4].itemId) && !$('timeline').querySelector('.pin-context'), 'A late direct pin response leaked into another conversation');
    await openThread(thread); await jump(pins[1]);
    state.options = { mode: 'ssh', host: 'another-pin-machine', port: 22 }; resetThread(); setThread({ id: 'fast-pin-machine-chat', cwd: '/srv' });
    check(!$('timeline').querySelector('.pin-context') && !state.items.has(b.id), 'Changing machines left another machine’s pinned preview visible');
    state.options = options; await openThread(thread); state.turnCursor = 'fast-compat-cursor';
    const beforeCompatibility = calls.length; await jump(pins[5]);
    check(calls[beforeCompatibility].method === 'thread/items/read' && calls[beforeCompatibility + 1]?.method === 'thread/turns/list' && calls[beforeCompatibility + 1].params.limit === 25 && state.items.get(pins[5].itemId)?.body.textContent.includes('Pinned compatibility history.'), 'An explicitly unsupported direct-read method did not fall back to bounded legacy history loading');
    check(calls.every(call => ['thread/read', 'thread/turns/list', 'thread/items/read'].includes(call.method)), 'Pinned navigation issued a write or agent-restart operation');
    resetThread(); api.rpc = before.rpc; state.options = before.options; state.connected = before.connected; state.models = before.models; state.threads = before.threads; state.active = before.active; state.owned = before.owned; preferences.messagePins = before.pins; Object.assign(drafts, before.drafts); agents.current = before.agent; $('error').hidden = true;
  }
  results.push('deep message pins use one direct read and cached inline previews, load surrounding history only on demand, promote without duplicates/order changes, preserve active drafts, and isolate missing/network/compatibility/stale responses');
  {
    const previousRpc = api.rpc, previousOptions = state.options;
    resetThread(); state.connected = true; state.options = { mode: 'local' }; state.active.clear(); state.queues.clear();
    const a = { id: 'arrow-pinned', name: 'Pinned conversation', cwd: '/tmp', projectId: 'arrow-project' };
    const b = { id: 'arrow-next', name: 'Next conversation', cwd: '/tmp', projectId: 'arrow-project' };
    const hidden = { id: 'arrow-hidden', name: 'Collapsed conversation', cwd: '/tmp', projectId: 'arrow-collapsed' };
    const other = { id: 'arrow-other', name: 'Other conversation', cwd: '/tmp' };
    const tail = Array.from({ length: 20 }, (_, index) => ({ id: 'arrow-tail-' + index, name: 'Tail ' + index, cwd: '/tmp' }));
    const all = [a, b, hidden, other, ...tail];
    state.threads = all; state.pinnedIds = new Set([a.id]); state.pinnedThreads = new Map([[a.id, a]]);
    projects.data = [{ id: 'arrow-project', name: 'Visible project', roots: [{ path: '/tmp' }] }, { id: 'arrow-collapsed', name: 'Collapsed project', roots: [{ path: '/tmp' }] }];
    projects.collapsed.clear(); projects.collapsed.add('arrow-collapsed');
    const calls = [];
    const read = async (method, params) => {
      calls.push({ method, params });
      if (method === 'thread/read') return { thread: all.find(thread => thread.id === params.threadId) };
      const history = [{ id: 'arrow-history-' + params.threadId, status: 'completed', items: [{ id: 'arrow-message-' + params.threadId, type: 'agentMessage', text: params.threadId }] }];
      if (params.threadId === a.id) history.push({ id: 'older-visible-completion', status: 'completed', items: [{ id: 'older-completion-message', type: 'agentMessage', text: 'Earlier completion now read' }] });
      return { data: params.threadId === tail[19].id ? [] : history, nextCursor: null };
    };
    api.rpc = read;
    const row = thread => $('threads').querySelector(`[data-thread-id="${thread.id}"]`);
    const key = async (name, modifiers = {}, target = document.activeElement) => {
      const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...modifiers });
      target.dispatchEvent(event); await settle(); return event;
    };
    const markerWriter = api.saveConversationState, markerChanges = [];
    api.saveConversationState = (value, change) => { if (change) markerChanges.push(change); return markerWriter(value, change); };
    setCompletion(a.id, 'completed');
    renderThreads(); await row(a).onclick();
    const acknowledgement = markerChanges.find(change => change.threadId === a.id && change.field === 'completion' && change.value === null);
    check(acknowledgement?.turnId === 'arrow-history-' + a.id && acknowledgement.seenTurnIds.includes('older-visible-completion') && acknowledgement.seenTurnIds.includes(acknowledgement.turnId) && !acknowledgement.seenTurnIds.includes('unseen-turn'), 'Reading later history did not acknowledge its older visible completion accurately');
    api.saveConversationState = markerWriter;
    const firstCalls = calls.length;
    const selectedMessage = state.items.get('arrow-message-' + a.id), selectedGeneration = state.selection;
    const previousPrompt = $('prompt').value;
    $('prompt').value = 'Keep this draft while clicking the selected conversation';
    setTimelineFollowing(false, selectedMessage.element); state.active.set(a.id, 'selected-still-running');
    imageLoads.set('selected-click-image', Promise.resolve('cached image'));
    await row(a).onclick();
    check(calls.length === firstCalls && state.selection === selectedGeneration && state.items.get(selectedMessage.item.id) === selectedMessage && !timelineView.following && timelineView.reading === selectedMessage.element && state.active.get(a.id) === 'selected-still-running' && $('prompt').value === 'Keep this draft while clicking the selected conversation' && imageLoads.has('selected-click-image') && document.activeElement === row(a), 'Clicking the selected chat reloaded history, rebuilt messages, reset reading/draft state, cleared image cache, or changed the running task');
    imageLoads.delete('selected-click-image'); state.active.delete(a.id); $('prompt').value = previousPrompt;
    check((await key('ArrowUp')).defaultPrevented && state.thread.id === a.id && calls.length === firstCalls, 'ArrowUp wrapped or reloaded the first conversation');
    check((await key('ArrowDown')).defaultPrevented && state.thread.id === b.id && document.activeElement === row(b), 'ArrowDown did not open and focus the next visible chat');
    await key('ArrowUp'); check(state.thread.id === a.id, 'ArrowUp did not navigate back through pinned conversations');
    await key('ArrowDown'); await key('ArrowDown');
    check(state.thread.id === other.id && document.activeElement === row(other) && !row(hidden), 'Arrow navigation entered a collapsed project or stopped at a project heading');
    renderThreads(); await key('ArrowUp');
    check(state.thread.id === b.id && (await key('u')).defaultPrevented && state.unread.has(queueKey(b.id)), 'Refreshing or arrow navigation broke sidebar focus or the unread shortcut');
    setUnread(b.id, false);
    for (const input of [$('prompt'), $('search'), $('model')]) {
      input.focus();
      check(!(await key('ArrowDown')).defaultPrevented && state.thread.id === b.id, 'Sidebar arrows intercepted prompt, search, or select keys');
    }
    row(b).focus();
    for (const modifiers of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }, { isComposing: true }]) check(!(await key('ArrowDown', modifiers)).defaultPrevented && state.thread.id === b.id, 'Sidebar navigation intercepted a modified or composition key');
    $('rename-dialog').showModal();
    check(!(await key('ArrowDown', {}, row(b))).defaultPrevented && state.thread.id === b.id, 'Arrow navigation ran behind an open dialog');
    $('rename-dialog').close(); await settle(); row(b).focus();
    state.sending = true; await key('ArrowDown'); state.sending = false;
    check(state.thread.id === b.id && document.activeElement === row(b), 'Arrow navigation changed chats during message submission');
    let finishOlderSelection;
    api.rpc = (method, params) => method === 'thread/read' && params.threadId === other.id ? new Promise(resolve => { finishOlderSelection = () => resolve({ thread: other }); }) : read(method, params);
    state.active.set('arrow-background-task', 'keep-running');
    await key('ArrowDown');
    check(state.loading && document.activeElement === row(other), 'Arrow navigation did not focus a loading chat');
    const loadingGeneration = state.selection, loadingRead = finishOlderSelection;
    await row(other).onclick();
    check(state.loading && state.selection === loadingGeneration && finishOlderSelection === loadingRead, 'Clicking a loading selection duplicated its history request');
    await key('ArrowDown'); finishOlderSelection(); await settle();
    check(state.thread.id === tail[0].id && document.activeElement === row(tail[0]) && state.items.has('arrow-message-' + tail[0].id) && !state.items.has('arrow-message-' + other.id), 'A late history response overwrote a newer arrow selection');
    api.rpc = read;
    await row(tail[18]).onclick(); $('conversation-list').scrollTop = 0;
    await key('ArrowDown');
    const lastRect = row(tail[19]).getBoundingClientRect(), listRect = $('conversation-list').getBoundingClientRect();
    check(state.thread.id === tail[19].id && lastRect.top >= listRect.top && lastRect.bottom <= listRect.bottom + 1, 'Arrow navigation did not scroll an offscreen selection into view');
    const lastCalls = calls.length; await key('ArrowDown');
    check(calls.length === lastCalls && state.thread.id === tail[19].id && state.active.get('arrow-background-task') === 'keep-running' && calls.every(call => ['thread/read', 'thread/turns/list'].includes(call.method)), 'Arrow navigation wrapped, reloaded the last row, or interrupted background work');
    await row(tail[19]).onclick();
    check(calls.length === lastCalls && !state.items.size, 'Clicking a loaded empty chat fetched its history again');
    api.rpc = async method => { if (method === 'thread/read') throw new Error('Selected history load failed'); return { data: [], nextCursor: null }; };
    await row(a).onclick();
    check(state.historyLoadFailed && !state.loading && $('error-text').textContent.includes('Selected history load failed'), 'A failed load did not remain retryable');
    api.rpc = read;
    const beforeRetry = calls.length;
    await row(a).onclick();
    check(calls.length === beforeRetry + 2 && !state.historyLoadFailed && state.items.has('arrow-message-' + a.id), 'Clicking a failed selection did not retry and recover its history');
    await row(a).onclick();
    check(calls.length === beforeRetry + 2, 'A recovered selection continued reloading on clicks');
    for (const method of ['provider/closed', 'connection/closed']) {
      let rejectLoad;
      api.rpc = (name, params) => name === 'thread/read' && params.threadId === b.id ? new Promise((_resolve, reject) => { rejectLoad = reject; }) : read(name, params);
      const opening = row(b).onclick();
      check(state.loading && typeof rejectLoad === 'function', 'Disconnect test did not start a history read');
      handleNotification({ provider: 'codex', method, params: { message: 'Disconnected during history load' } });
      rejectLoad(new Error('History read interrupted')); await opening;
      check(state.historyLoadFailed && !state.loading, 'Interrupted history was not marked retryable');
      state.connected = true;
      const codex = agentMetadata('codex'); if (codex) codex.connected = true;
      api.rpc = read; renderThreads();
      const before = calls.length;
      await row(b).onclick();
      check(calls.length === before + 2 && !state.historyLoadFailed && state.items.has('arrow-message-' + b.id), 'Re-clicking the selected conversation after reconnect did not load history');
      await row(b).onclick();
      check(calls.length === before + 2, 'Recovered history reloaded again');
      const pendingStream = { threadId: b.id, itemId: 'stream-before-' + method, turnId: 'streaming-before-disconnect' };
      for (const delta of ['Received ', 'before disconnect']) handleNotification({ method: 'item/agentMessage/delta', params: { ...pendingStream, delta } });
      handleNotification({ provider: 'codex', method, params: { message: 'Disconnected during streaming' } });
      check(state.items.get(pendingStream.itemId)?.item.text === 'Received before disconnect', 'Disconnect discarded buffered reply text');
      state.connected = true;
      if (codex) codex.connected = true;
      $('error').hidden = true;
      await row(a).onclick();
    }
    await row(b).onclick();
    const pointer = (target, type) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, isPrimary: true }));
    const cancelled = row(a), originalTitle = cancelled.textContent;
    pointer(cancelled, 'pointerdown'); applyName(a.id, 'Updated while pressed');
    check(cancelled.textContent === originalTitle, 'The pressed sidebar row changed before pointer cancellation');
    pointer(cancelled, 'pointercancel');
    check(row(a) === cancelled && cancelled.textContent === 'Updated while pressed' && state.thread.id === b.id, 'Cancelling a press left the refresh blocked or changed conversations');
    applyName(a.id, originalTitle);

    const model = new Option('Sidebar send model', 'sidebar-send-model');
    $('model').append(model); $('model').value = model.value;
    state.owned.add(b.id); state.owned.add(a.id);
    const previousDraftApi = { draft: api.draft, saveDraft: api.saveDraft, clearDraft: api.clearDraft, consumeDraft: api.consumeDraft };
    const storedDrafts = new Map();
    api.draft = target => structuredClone(storedDrafts.get(target.threadId));
    api.saveDraft = (target, patch) => {
      const draft = { images: [], ...storedDrafts.get(target.threadId), ...structuredClone(patch), revision: crypto.randomUUID() };
      if (draft.text || draft.images.length) {
        storedDrafts.set(target.threadId, draft);
        return draft.revision;
      }
      storedDrafts.delete(target.threadId);
      return null;
    };
    api.clearDraft = target => storedDrafts.delete(target.threadId);
    api.consumeDraft = (target, revision) => {
      const saved = storedDrafts.get(target.threadId);
      if (!saved) return true;
      if (saved.revision !== revision) return false;
      storedDrafts.delete(target.threadId);
      return true;
    };
    drafts.target = null; activateComposerDraft();
    const pending = new Map();
    let releaseSkills;
    api.rpc = (method, params) => {
      if (method === 'skills/list') return new Promise(resolve => { releaseSkills = resolve; });
      if (method !== 'turn/start') return read(method, params);
      return new Promise((resolve, reject) => pending.set(params.threadId, { resolve, reject }));
    };
    $('prompt').value = 'Send from the first chat $fixture';
    const sending = send();
    check(composerSending() && releaseSkills, 'The first send did not reach skill preparation');
    await row(a).onclick();
    check(state.thread.id === a.id && state.items.has('arrow-message-' + a.id) && !$('prompt').readOnly && !$('send').disabled,
      'The destination did not open with an editable composer during the first send');
    $('model').value = model.value;
    $('prompt').value = 'Send from the second chat';
    const second = send();
    check(pending.has(a.id) && !pending.has(b.id), 'The second chat could not submit while the first was preparing');
    releaseSkills({ data: [{ skills: [{ name: 'fixture', path: '/tmp/fixture/SKILL.md' }] }] });
    await settle();
    check(pending.has(b.id) && state.thread.id === a.id, 'Preparing the first send switched away or targeted the destination');

    pending.get(b.id).resolve({ turn: { id: 'sidebar-send', status: 'inProgress' } });
    await sending;
    check(state.thread.id === a.id && composerSending() && state.active.get(b.id) === 'sidebar-send' && !storedDrafts.has(b.id),
      'The background acknowledgement changed the selected chat or left the sent draft behind');

    const dispatch = api.rpc;
    let failHistory;
    api.rpc = (method, params) => method === 'thread/read' && params.threadId === other.id
      ? new Promise((_resolve, reject) => { failHistory = reject; }) : dispatch(method, params);
    row(other).click(); await settle();
    check(state.thread.id === other.id && typeof failHistory === 'function', 'The sidebar waited for the second send before opening another chat');
    pending.get(a.id).reject(new Error('Message rejected'));
    const failed = await second;
    check(failed.failed && state.thread.id === other.id && $('error').hidden, 'A failed background send showed its error in the destination chat');
    failHistory(new Error('History unavailable')); await settle();
    check(!$('error').hidden && $('error-text').textContent === 'History unavailable', 'The history load error carried a failure from the source chat');
    await row(a).onclick();
    check($('prompt').value === 'Send from the second chat' && !$('error').hidden && $('error-text').textContent === 'Message rejected', 'The source chat lost its error or draft after switching away');

    $('model').value = model.value;
    $('prompt').value = 'Send while a newer draft arrives';
    const newerDraftSend = send();
    await row(b).onclick();
    const targetA = { ...drafts.target, threadId: a.id };
    api.saveDraft(targetA, { text: 'Newer synced draft' });
    let finishHistory;
    api.rpc = (method, params) => method === 'thread/turns/list' && params.threadId === a.id
      ? new Promise(resolve => { finishHistory = resolve; }) : dispatch(method, params);
    const reopening = row(a).onclick();
    await settle();
    check(typeof finishHistory === 'function' && $('prompt').value === 'Newer synced draft', 'Reopening did not load the newer draft and start the history read');
    pending.get(a.id).resolve({ turn: { id: 'ack-during-reopen', status: 'inProgress' } });
    await newerDraftSend;
    check($('prompt').value === 'Newer synced draft' && storedDrafts.get(a.id)?.text === 'Newer synced draft', 'The sent draft cleanup erased the newer draft');
    finishHistory({ data: [], nextCursor: null, receivedSequence: 1 });
    await reopening;
    check(state.active.get(a.id) === 'ack-during-reopen', 'Older history erased the active turn acknowledged during reopening');
    state.active.delete(a.id);
    Object.assign(api, previousDraftApi);
    dismissError();
    state.commandBusy = true;
    row(other).click();
    state.options = { mode: 'ssh', host: 'different-machine', port: 22 };
    state.commandBusy = false; updateBusy(); await settle();
    check(state.thread.id === a.id, 'A deferred click opened a conversation on a different connection');
    state.active.delete(b.id); state.owned.delete(b.id); state.owned.delete(a.id); model.remove();
    state.active.delete('arrow-background-task'); state.pinnedIds.clear(); state.pinnedThreads.clear(); projects.data = []; projects.collapsed.clear();
    api.rpc = previousRpc; state.options = previousOptions; resetThread();
  }
  results.push('sidebar arrows open visible conversations in displayed order, skip collapsed projects, preserve U and typing keys, scroll into view, and ignore stale history without interrupting tasks');
  results.push('clicking a selected or loading conversation preserves messages, drafts, reading state, cached images and active work; empty chats stay open and failed loads can retry');
  results.push('sidebar switching and sending in another chat work while the original send is pending, with failures and drafts scoped to their source');
  {
    const previous = { connected: state.connected, options: state.options, threads: state.threads, rpc: api.rpc, openLink: api.openLink };
    resetThread();
    state.connected = true; state.options = { mode: 'local' };
    const source = { id: 'linked-chat-source', name: 'Original chat', cwd: '/tmp' };
    const target = { id: '01234567-89ab-7654-a234-0123456789ab', name: 'Linked chat', cwd: '/tmp' };
    const missing = '01234567-89ab-7654-a234-0123456789ac';
    const nativeId = '01234567-89ab-7654-a234-0123456789ad';
    state.threads = [source]; setThread(source);
    const calls = []; let finishRead;
    api.openLink = async () => { throw new Error('Conversation link was sent to the external opener'); };
    api.rpc = async (method, params, context) => {
      calls.push({ method, params, provider: context?.provider });
      if (method === 'thread/read' && params.threadId === missing) throw new Error('Linked conversation not found');
      if (method === 'thread/read' && params.threadId === nativeId) return { thread: target, requestedThreadId: nativeId };
      if (method === 'thread/read' && params.threadId === target.id) return new Promise(resolve => { finishRead = () => resolve({ thread: target }); });
      if (method === 'thread/turns/list' && params.threadId === target.id) return { data: [{ id: 'linked-turn', items: [{ id: 'linked-message', type: 'agentMessage', text: 'Linked conversation history' }] }], nextCursor: null };
      throw new Error('Unexpected linked conversation request');
    };
    const reply = renderItem({ id: 'conversation-link-message', type: 'agentMessage', text:
      `[Open](codex://threads/${target.id}) · [Missing](codex://threads/${missing}) · [Invalid](codex://threads/../foo) · [Unsupported](codex://settings)`
    });
    const [link, missingLink, ...invalid] = reply.body.querySelectorAll('a[href]');
    check(link?.getAttribute('href') === `codex://threads/${target.id}` && missingLink && !invalid.length, 'Conversation links were stripped or unsupported Codex links survived');
    state.active.set(source.id, 'link-source-active');
    missingLink.click(); await settle();
    check(state.thread?.id === source.id && reply.element.isConnected && $('error-text').textContent.includes('Linked conversation not found'), 'A missing link replaced the original chat or hid its error');
    const activate = () => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      link.dispatchEvent(event); check(event.defaultPrevented, 'A Codex link could navigate the app window');
    };
    activate(); check(finishRead && state.thread?.id === source.id, 'Opening a link erased the source before the target was found');
    state.selection++; finishRead(); await settle();
    check(state.thread?.id === source.id && !calls.some(call => call.method === 'thread/turns/list'), 'A delayed link overrode newer navigation');
    const before = calls.length; activate(); finishRead(); await settle();
    check(state.thread?.id === target.id && state.items.has('linked-message') && state.active.get(source.id) === 'link-source-active'
      && calls.slice(before).map(call => call.method).join() === 'thread/read,thread/turns/list' && calls.every(call => call.provider === 'codex'), 'Opening the unlisted link missed its history, repeated metadata, or disturbed the source task');
    const selfLink = renderItem({ id: 'same-conversation-link', type: 'agentMessage', text: `[Same chat](codex://threads/${target.id})` }).body.querySelector('a');
    selfLink.click(); await settle();
    check(calls.length === before + 2 && state.items.has('linked-message'), 'A link to the current chat reloaded its history');
    setThread(source);
    await openConversationLink(nativeId);
    check(state.thread?.id === target.id && state.items.has('linked-message') && calls.at(-1).params.threadId === target.id, 'A native UUID link did not open its canonical conversation and history');
    state.active.delete(source.id); resetThread();
    state.connected = previous.connected; state.options = previous.options; state.threads = previous.threads;
    api.rpc = previous.rpc; api.openLink = previous.openLink;
  }
  results.push('Codex conversation links open unlisted history in the app, preserve running chats, and handle missing targets and stale selections');
  {
    const previousRpc = api.rpc, previousOptions = state.options;
    resetThread(); state.connected = true; state.options = { mode: 'local' };
    const datedThread = { id: 'dated-message-chat', cwd: '/tmp', name: 'Message timestamps' };
    const sentAt = Date.UTC(2026, 10, 11, 3, 4, 5);
    const expectedDate = ms => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(ms));
    api.rpc = async (method, params) => {
      if (method === 'thread/read') return { thread: datedThread };
      if (params.cursor) return { data: [{ id: 'dated-older-turn', items: [{ id: 'dated-older', type: 'userMessage', content: [{ type: 'text', text: 'Older message' }], startedAtMs: sentAt - 86400000 }] }], nextCursor: null };
      return { data: [{ id: 'dated-turn', items: [
        { id: 'dated-user', type: 'userMessage', content: [{ type: 'text', text: 'Saved prompt' }], startedAtMs: sentAt, completedAtMs: sentAt },
        { id: 'dated-assistant', type: 'agentMessage', text: 'Saved reply', startedAtMs: sentAt + 60000, completedAtMs: sentAt + 61000 }
      ] }], nextCursor: 'older-dated-messages' };
    };
    await openThread(datedThread);
    check(state.items.get('dated-user').time.textContent === expectedDate(sentAt) && state.items.get('dated-assistant').time.textContent === expectedDate(sentAt + 60000), 'Saved messages lost their individual millisecond timestamps or local formatting');
    const userDate = state.items.get('dated-user'), assistantDate = state.items.get('dated-assistant');
    check(userDate.time.dateTime === new Date(sentAt).toISOString() && userDate.time.nextElementSibling.classList.contains('edit-message') && assistantDate.time.nextElementSibling === assistantDate.pinButton && !userDate.element.hasAttribute('title') && !assistantDate.element.hasAttribute('title'), 'Inline dates lost their recorded time, header placement, or still use native tooltips');
    $('prompt').focus();
    check(getComputedStyle(userDate.time).opacity === '0' && getComputedStyle(assistantDate.time).opacity === '0', 'Message dates are always visible instead of hover-only');
    const headerHeight = userDate.label.getBoundingClientRect().height;
    userDate.pinButton.focus();
    check(getComputedStyle(userDate.time).opacity === '1' && userDate.label.getBoundingClientRect().height === headerHeight, 'Focusing message controls did not reveal the inline date without moving the header');
    $('prompt').focus();
    setTimelineFollowing(false, userDate.element);
    const userBounds = userDate.element.getBoundingClientRect.bind(userDate.element);
    let positionReads = 0;
    userDate.element.getBoundingClientRect = () => { positionReads++; return userBounds(); };
    await loadOlderTurns();
    check(positionReads === 2, 'Older history recomputed the reading position for each item');
    userDate.element.getBoundingClientRect = userBounds;
    check(state.items.get('dated-older').time.textContent === expectedDate(sentAt - 86400000), 'Loading older messages lost their hover timestamps');
    const liveAt = sentAt + 120000;
    handleNotification({ method: 'item/started', params: { threadId: datedThread.id, turnId: 'live-dated-turn', startedAtMs: liveAt, item: { id: 'dated-live', type: 'agentMessage', text: '' } } });
    handleNotification({ method: 'item/agentMessage/delta', params: { threadId: datedThread.id, turnId: 'live-dated-turn', itemId: 'dated-live', delta: 'Streaming reply' } });
    check(state.items.get('dated-live').time.textContent === expectedDate(liveAt), 'Streaming output dropped its recorded start timestamp');
    handleNotification({ method: 'item/completed', params: { threadId: datedThread.id, turnId: 'live-dated-turn', completedAtMs: liveAt + 5000, item: { id: 'dated-live', type: 'agentMessage', text: 'Streaming reply', startedAtMs: null, completedAtMs: null } } });
    check(state.items.get('dated-live').time.textContent === expectedDate(liveAt), 'Completion replaced the message start time with its finish time');
    handleNotification({ method: 'item/completed', params: { threadId: datedThread.id, turnId: 'live-dated-turn', completedAtMs: liveAt + 10000, item: { id: 'dated-completed-only', type: 'agentMessage', text: 'Completed reply' } } });
    check(state.items.get('dated-completed-only').time.textContent === expectedDate(liveAt + 10000), 'Completion-only timestamps were not available on hover');
    for (const [index, timestamp] of [undefined, null, 0, -1, NaN, Infinity, 1e100, '2026-11-11'].entries()) {
      const record = renderItem({ id: 'invalid-date-' + index, type: 'agentMessage', text: 'Legacy reply', startedAtMs: timestamp });
      check(record.time.textContent === 'Time unavailable' && !record.time.hasAttribute('datetime') && !record.element.hasAttribute('title'), 'Missing or invalid history timestamps were replaced with a fabricated date');
    }
    await openThread(datedThread);
    check(state.items.get('dated-user').time.textContent === expectedDate(sentAt), 'Reopening a conversation changed its message dates');
    api.rpc = previousRpc; state.options = previousOptions; resetThread();
  }
  results.push('message date/time stays hover-only, uses recorded local timestamps in history and live events, survives streaming and pagination, and never invents missing dates');
  {
    const previousOptions = state.options, previousRpc = api.rpc, previousAgents = agents.available, previousModels = state.models;
    resetThread(); state.active.clear(); state.threads = []; state.connected = true;
    const codex = { id: 'codex', name: 'Codex', connected: true, defaultModel: '', methods: ['model/list', 'thread/start', 'thread/list', 'thread/read', 'thread/turns/list', 'turn/start', 'turn/interrupt', 'thread/revert'] };
    const sample = { id: 'sample', name: 'Sample Agent', connected: true, defaultModel: 'agent:sample:model:', methods: ['model/list', 'thread/start', 'thread/list', 'thread/read', 'thread/turns/list', 'turn/start', 'turn/interrupt'] };
    agents.available = [codex, sample]; state.options = { mode: 'local', machine: 'access:local', localCwd: '/tmp', agents: agents.available };
    state.models = [{ model: 'shared-model', provider: 'codex', displayName: 'Shared model' }, { model: 'agent:sample:model:shared-model', provider: 'sample', displayName: 'Shared model' }];
    const sampleThread = { id: 'agent:sample:thread:same-chat', provider: 'sample', model: 'agent:sample:model:shared-model', cwd: '/tmp' };
    const calls = []; api.rpc = async (method, params, context) => {
      calls.push({ method, params, context });
      if (method === 'thread/start') return { thread: sampleThread };
      if (method === 'turn/start') return { turn: { id: context.provider === 'sample' ? 'agent:sample:turn:same-turn' : 'same-turn', status: 'inProgress' } };
      return { data: [], nextCursor: null };
    };
    renderModels();
    check($('model').querySelectorAll('optgroup').length === 2 && !$('model').querySelector('option[value="agent:sample:model:shared-model"]').disabled, 'New chats cannot select models from both connected agents');
    handleNotification({ provider: 'codex', machine: 'access:local', method: 'turn/started', params: { threadId: 'same-chat', turn: { id: 'same-turn' } } });
    resetThread(); $('model').value = 'agent:sample:model:shared-model'; $('model').onchange();
    check(selectedProvider() === 'sample' && state.active.get('same-chat') === 'same-turn' && accessKey() === 'access:local', 'Choosing another agent stopped the existing chat or changed machine storage');
    await rpc('skills/list').catch(() => {});
    check(!calls.some(call => call.method === 'skills/list'), 'Unsupported skills reached an agent');
    await rpc('turn/start', { threadId: 'same-chat', model: 'shared-model' });
    check(calls.at(-1).context.provider === 'codex', 'Background dispatch used the selected agent instead of the queued conversation owner');
    const previousCatalog = modes.catalog; modes.catalog = []; modes.plan = false;
    projects.selected = 'codex-project'; $('prompt').value = 'Start a sample chat';
    await send();
    const started = calls.find(call => call.method === 'thread/start');
    check(started?.context.provider === 'sample' && started.params.model === sampleThread.model && !started.params.projectId, 'Selecting a model did not create the chat on its agent or forwarded another agent’s project: ' + JSON.stringify({ started, provider: selectedProvider(), model: $('model').value, error: $('error-text').textContent, sending: state.sending, commandBusy: state.commandBusy, calls }));
    check(state.thread?.id === sampleThread.id && state.active.size === 2 && calls.at(-1).context.provider === 'sample', 'Sending to another agent replaced the running Codex chat or did not start its own turn');
    modes.catalog = previousCatalog;
    const thread = sampleThread;
    setThread(thread);
    check([...$('model').options].filter(option => !option.disabled).every(option => identityProvider(option.value) === 'sample'), 'Existing conversation allowed a model from a different agent');
    state.models[0].supportedReasoningEfforts = [{ reasoningEffort: 'high' }, { reasoningEffort: 'max' }];
    state.models[1].supportedReasoningEfforts = [{ reasoningEffort: 'low' }, { reasoningEffort: 'max' }];
    const gpt = { id: 'same-chat', cwd: '/tmp', model: 'shared-model' };
    setThread(gpt); updateEfforts({ preferred: 'high' });
    setThread(thread); updateEfforts({ preferred: 'max' });
    setThread(gpt);
    check($('effort').value === 'high', 'Switching providers replaced the GPT chat’s high reasoning with max');
    setThread({ ...gpt, id: 'other-gpt-chat' });
    check($('effort').value === '', 'An unrelated GPT chat inherited the previous chat’s reasoning level');
    setThread(thread);
    check($('effort').value === 'max', 'Returning to the other agent lost its own reasoning level');
    updateEfforts({ preferred: 'low' });
    setThread({ id: 'legacy-codex-chat', cwd: '/tmp' });
    check($('model').value === '' && [...$('effort').options].every(option => option.value === ''), 'A chat without model metadata retained another agent’s reasoning choices');
    setThread(thread);
    check($('effort').options.length === 3 && $('effort').value === 'low', 'Switching back did not restore the selected model’s reasoning choices');
    const reply = renderItem({ id: 'agent:sample:item:reply', type: 'agentMessage', text: 'Hello' }, false, 'agent:sample:turn:same-turn');
    check(reply.label.textContent.includes('Sample Agent'), 'Replies used the wrong agent label');
    handleNotification({ provider: 'codex', machine: 'access:local', method: 'item/agentMessage/delta', params: { threadId: 'same-chat', itemId: 'wrong-agent', delta: 'Wrong chat' } });
    check(!state.items.has('wrong-agent'), 'Another agent’s output appeared in the selected conversation');
    handleNotification({ provider: 'sample', machine: 'access:local', method: 'turn/started', params: { threadId: thread.id, turn: { id: 'agent:sample:turn:same-turn' } } });
    check(state.active.size === 2 && state.active.get(thread.id) === 'agent:sample:turn:same-turn', 'Concurrent runs overwrote another agent’s active turn');
    const otherSample = { ...thread, id: 'agent:sample:thread:other-chat' };
    const codexThread = { id: 'same-chat', cwd: '/tmp', model: 'shared-model' };
    setThread(codexThread);
    handleNotification({ provider: 'sample', method: 'error', params: { threadId: thread.id, message: 'Sample session expired' } });
    handleNotification({ provider: 'sample', method: 'turn/completed', params: { threadId: otherSample.id, turn: { id: 'agent:sample:turn:failed', status: 'failed', error: { message: 'Other Sample turn failed' } } } });
    check($('error').hidden, 'Background thread errors appeared in Codex');
    setThread(thread);
    check(!$('error').hidden && $('error-text').textContent === 'Sample session expired', 'A conversation did not show its own background error');
    setThread(otherSample);
    check(!$('error').hidden && $('error-text').textContent === 'Other Sample turn failed', 'A conversation showed another same-provider chat’s failure');
    $('dismiss-error').click();
    handleNotification({ provider: 'sample', method: 'error', params: { message: 'Sample provider warning' } });
    check(!$('error').hidden && $('error-text').textContent === 'Sample provider warning', 'The selected provider did not show its own provider-wide error');
    setThread(codexThread);
    check($('error').hidden, 'A provider-wide error crossed into Codex');
    setThread(otherSample);
    check(!$('error').hidden && $('error-text').textContent === 'Sample provider warning', 'A dismissed conversation error reappeared after switching');
    dismissError(); setThread(thread); dismissError();
    handleNotification({ provider: 'sample', machine: 'access:local', method: 'provider/closed', params: { message: 'Sample closed' } });
    check(state.connected && state.active.get('same-chat') === 'same-turn' && !state.active.has(thread.id), 'One agent disconnecting cleared another agent’s running chat');
    {
      const beforeRpc = api.rpc, beforeProjects = projects.data;
      const codexProject = { id: 'codex-project', roots: [{ path: '/tmp' }], name: 'Codex project' };
      const sampleProject = { id: 'agent:sample:project:project', roots: [{ path: '/tmp' }], name: 'Sample project' };
      const cached = { id: 'agent:sample:thread:cached', projectId: sampleProject.id, cwd: '/tmp', name: 'Cached inactive sample chat' };
      projects.data = [codexProject, sampleProject]; let failing = false;
      api.rpc = async (method, params) => {
        if (method === 'thread/list') {
          if (params.projectId === sampleProject.id) { if (failing) throw new Error('Sample list failed'); return { data: [cached], nextCursor: null }; }
          return { data: params.projectId === codexProject.id ? [{ id: failing ? 'new-codex-result' : 'old-codex-result', cwd: '/tmp', projectId: codexProject.id }] : [], nextCursor: null };
        }
        if (method === 'project/list') return { data: [codexProject], errors: [{ provider: 'sample', message: 'Sample projects failed' }], nextCursor: null };
        return { data: [], nextCursor: null };
      };
      await loadThreads(); failing = true; await loadThreads();
      check(state.threads.some(entry => entry.id === 'new-codex-result') && state.threads.some(entry => entry.id === cached.id) && $('error-text').textContent.includes('Sample list failed'), 'One project’s failure blocked healthy refreshes, removed cached chats, or hid the error');
      codex.methods.push('project/list');
      await loadProjects(); codex.methods.pop();
      check(projects.data.some(entry => entry.id === sampleProject.id) && projects.data.some(entry => entry.id === codexProject.id), 'A partial project response erased the failed agent’s cached projects');
      api.rpc = beforeRpc; projects.data = beforeProjects;
    }
    {
      const beforeConnect = api.connect;
      const options = state.options, selection = state.selection;
      const running = { id: 'same-chat', cwd: '/tmp', model: 'shared-model', status: { type: 'active' } };
      setThread(running); $('prompt').value = 'Keep this unsent draft';
      handleNotification({ id: 'recovery-question', provider: 'codex', method: 'item/tool/requestUserInput', params: { threadId: running.id, questions: [{ id: 'answer', question: 'Continue?' }] } });
      const answer = state.requestCards.get('recovery-question').querySelector('input'); answer.value = 'Keep my answer';
      const queue = { key: queueKey(running.id), machine: accessKey(), thread: running, messages: [{ draftId: 'recovery-queued', text: 'Queued later', images: [], input: [{ type: 'text', text: 'Queued later' }], access: { sandbox: 'read-only', approvalPolicy: 'never' }, mode: 'default', model: 'shared-model', effort: '', machine: accessKey(), thread: running }], paused: false };
      state.queues.set(queue.key, queue);
      let recovered = 0;
      const metadata = [codex, { ...sample, connected: true, error: null }];
      api.connect = async () => { recovered++; return { reused: true, reconnected: ['sample'], options: { ...options, agents: metadata } }; };
      await connect(options);
      check(recovered === 1 && state.options === options && state.selection === selection && state.active.get(running.id) === 'same-turn' && !queue.paused && queue.messages.length === 1 && $('prompt').value === 'Keep this unsent draft' && state.requestCards.get('recovery-question').querySelector('input') === answer && answer.value === 'Keep my answer', 'Recovering an agent was blocked by a healthy running chat or reset its draft, question, queue, or active state');
      await handleNotification({ method: 'providers/updated', machine: accessKey(), params: { agents: metadata, reconnected: ['sample'] } });
      check(state.active.get(running.id) === 'same-turn' && state.requestCards.get('recovery-question').querySelector('input') === answer && !queue.paused, 'Background recovery refreshed catalogs by resetting a healthy running conversation');
      state.queues.delete(queue.key); state.requests.delete('recovery-question'); renderRequests(); api.connect = beforeConnect;
    }
    {
      const beforeRpc = api.rpc, beforeModels = state.models, beforeModes = modes.catalog;
      codex.methods.push('collaborationMode/list');
      const catalog = [
        { provider: 'codex', model: 'shared-model', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] },
        { provider: 'sample', model: sampleThread.model, supportedReasoningEfforts: [{ reasoningEffort: 'low' }], displayName: 'Updated sample model' }
      ];
      const presets = [{ provider: 'codex', mode: 'plan' }, { provider: 'sample', mode: 'plan' }];
      state.models = catalog; modes.catalog = presets; renderModels();
      setThread({ id: 'same-chat', cwd: '/tmp', model: 'shared-model', reasoningEffort: 'high' });
      modes.plan = true; $('prompt').value = 'Keep the selected settings';
      let failed = 'codex';
      api.rpc = async method => ({ data: (method === 'model/list' ? catalog : presets).filter(entry => entry.provider !== failed), errors: [{ provider: failed, message: 'Temporary catalog failure' }] });
      const before = JSON.stringify(composerSnapshot());
      await refreshAgentCatalogs();
      check(JSON.stringify(composerSnapshot()) === before && state.models.some(model => model.provider === 'sample' && model.displayName === 'Updated sample model'), 'A partial catalog refresh changed the typed draft/model/reasoning/Plan mode or blocked the healthy agent’s models');
      check(collaborationParams({ thread: state.thread, mode: 'plan', model: $('model').value, effort: $('effort').value }).collaborationMode.mode === 'plan', 'A partial catalog failure silently stripped Plan mode from the outgoing request');
      setThread({ ...sampleThread, reasoningEffort: 'low' }); modes.plan = true; failed = 'sample';
      await refreshAgentCatalogs();
      check($('model').value === sampleThread.model && $('effort').value === 'low' && collaborationParams({ thread: state.thread, mode: 'plan', model: $('model').value }).collaborationMode.settings.model === sampleThread.model, 'Catalog preservation assumed Codex was the failed provider or mixed identical Plan modes across agents');
      const failedCatalogs = new Set(['model/list', 'collaborationMode/list']);
      api.rpc = async method => ({
        data: (method === 'model/list' ? catalog : presets).filter(entry => entry.provider === 'codex' || !failedCatalogs.has(method)),
        providers: ['codex', 'sample'],
        errors: failedCatalogs.has(method) ? [{ provider: 'sample', message: `${method} temporarily unavailable` }] : []
      });
      await refreshAgentCatalogs();
      check($('error-text').textContent.includes('collaborationMode/list temporarily unavailable'), 'The newest catalog failure did not appear');
      failedCatalogs.delete('collaborationMode/list');
      await refreshAgentCatalogs();
      check(!$('error').hidden && $('error-text').textContent.includes('model/list temporarily unavailable'), 'Recovering Plan presets hid the still-failing model catalog');
      failedCatalogs.clear();
      await refreshAgentCatalogs();
      check($('error').hidden, 'The recovered model catalog still showed its failure');
      api.rpc = async () => { throw new Error('All catalogs failed'); };
      await refreshAgentCatalogs();
      check($('model').value === sampleThread.model && $('effort').value === 'low' && modes.catalog.length === 2, 'A total catalog failure discarded cached settings');
      handleNotification({ provider: 'sample', machine: accessKey(), method: 'provider/closed', params: { message: 'Sample closed again' } });
      api.rpc = async method => ({ data: (method === 'model/list' ? catalog : presets).filter(entry => entry.provider === 'codex'), nextCursor: null });
      await refreshAgentCatalogs();
      check($('model').value === sampleThread.model && $('model').selectedOptions[0].disabled && $('effort').value === 'low', 'Refreshing another agent discarded the disconnected chat’s selected model and reasoning');
      api.rpc = async method => ({ data: method === 'model/list' ? catalog : method === 'collaborationMode/list' ? presets : [], nextCursor: null });
      const recovered = () => state.options.agents.map(agent => ({ ...agent, connected: true, error: null }));
      await handleNotification({ method: 'providers/updated', machine: accessKey(), params: { agents: recovered(), reconnected: ['sample'] } });
      check($('error').hidden && $('model').value === sampleThread.model && $('effort').value === 'low', 'Recovery retained its disconnect banner or changed the restored model settings');
      handleNotification({ provider: 'sample', machine: accessKey(), method: 'provider/closed', params: { message: 'Sample closed once more' } });
      showError('Could not save queued messages');
      await handleNotification({ method: 'providers/updated', machine: accessKey(), params: { agents: recovered(), reconnected: ['sample'] } });
      check(!$('error').hidden && $('error-text').textContent === 'Could not save queued messages', 'Agent recovery dismissed an unrelated newer error');
      api.rpc = async method => ({ data: (method === 'model/list' ? catalog : presets).filter(entry => entry.provider === 'codex'), nextCursor: null });
      await refreshAgentCatalogs();
      check(!state.models.some(model => model.provider === 'sample') && !modes.catalog.some(mode => mode.provider === 'sample'), 'A successful catalog refresh kept legitimately removed entries');
      let missingPlan;
      try { collaborationParams({ thread: state.thread, mode: 'plan', model: sampleThread.model }); } catch (error) { missingPlan = error; }
      check(missingPlan?.message.includes('Plan mode is unavailable'), 'Plan mode silently became a normal turn when no preset was available');
      const blockedCalls = []; state.owned.add(sampleThread.id); modes.plan = true; $('prompt').value = 'This must stay in Plan mode'; $('model').value = sample.defaultModel;
      api.rpc = async method => { blockedCalls.push(method); return { data: [], nextCursor: null }; };
      await send();
      check(!blockedCalls.includes('turn/start') && $('prompt').value === 'This must stay in Plan mode' && $('error-text').textContent.includes('Plan mode is unavailable'), 'An unavailable Plan preset executed a normal turn or lost the unsent prompt');
      check(Object.keys(collaborationParams({ thread: state.thread, mode: 'default', model: sampleThread.model })).length === 0, 'An agent without collaboration presets could not use its default mode');
      codex.methods.pop(); api.rpc = beforeRpc; state.models = beforeModels; modes.catalog = beforeModes; modes.plan = false; $('error').hidden = true;
    }
    {
      const beforeDraft = api.draft, beforeSaveDraft = api.saveDraft, beforeRpc = api.rpc, beforeDraftState = { ...drafts };
      const saved = { text: 'Keep this on Sample', images: [], model: sampleThread.model, effort: 'high', mode: 'default' };
      const writes = [], sent = [];
      state.active.clear(); state.thread = null; state.models = [{ model: 'shared-model', provider: 'codex' }];
      state.options.agents = [codex, { ...sample, connected: false }];
      $('model').value = ''; renderModels();
      Object.assign(drafts, { target: null, snapshot: null, images: [], suspended: false });
      api.draft = () => structuredClone(saved); api.saveDraft = (_target, patch) => writes.push(structuredClone(patch));
      api.rpc = async (method, params, context) => { sent.push({ method, params, context }); return { data: [], nextCursor: null }; };
      activateComposerDraft(); updateBusy();
      check($('prompt').value === saved.text && $('model').value === saved.model && selectedProvider() === 'sample' && $('effort').value === 'high' && $('model').selectedOptions[0].disabled && $('send').disabled, 'Restarting without a provider changed the draft’s agent/model/reasoning or enabled sending');
      $('prompt').value += ' with more details'; $('prompt').oninput();
      saveComposerDraft(true);
      check(writes.at(-1)?.model === saved.model && writes.at(-1)?.effort === saved.effort, 'Typing over an unavailable-provider draft overwrote its saved model settings');
      await send();
      check(sent.length === 0 && $('prompt').value.includes('more details') && $('error-text').textContent.includes('model is unavailable'), 'Enter sent an unavailable-provider draft to another agent or cleared it');
      await runShortcut({ prompt: 'Review this', mode: 'send' });
      check(sent.length === 0, 'A shortcut bypassed the unavailable model guard');
      renderModels();
      check($('model').value === saved.model && $('effort').value === 'high' && $('send').disabled, 'A catalog rebuild discarded the missing saved model');
      state.options.agents = [codex]; renderModels();
      check($('model').value === saved.model && $('send').disabled, 'Removing a provider silently reassigned its draft');
      state.options.agents = [codex, { ...sample, connected: true }];
      api.rpc = async method => ({ data: method === 'model/list' ? [...state.models, { model: saved.model, provider: 'sample', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }] : [], nextCursor: null });
      await refreshAgentCatalogs();
      check($('model').value === saved.model && !$('model').selectedOptions[0].disabled && !modelUnavailable() && $('effort').value === 'high' && !$('send').disabled && $('prompt').value.includes('more details'), 'Recovery failed to enable the original draft with its settings intact');
      api.rpc = async (method, params, context) => { sent.push({ method, params, context }); return {}; };
      await rpc('thread/start', { model: $('model').value });
      check(sent.length === 1 && sent[0].context.provider === 'sample', 'The recovered draft still routed to Codex');
      state.options.agents = [codex, { ...sample, connected: false }]; renderModels();
      $('model').value = 'shared-model'; $('model').onchange();
      check(selectedProvider() === 'codex' && !$('send').disabled, 'Explicitly choosing an available model did not unblock the composer');
      api.draft = beforeDraft; api.saveDraft = beforeSaveDraft; api.rpc = beforeRpc; Object.assign(drafts, beforeDraftState);
      $('error').hidden = true;
    }
    results.push('unavailable-provider drafts retain their owner/model/reasoning across restart, typing and catalog rebuilds; Enter/shortcuts cannot reroute them, and recovery or an explicit model choice enables sending');
    state.active.clear(); state.options = previousOptions; agents.available = previousAgents; state.models = previousModels; api.rpc = previousRpc;
    resetThread(); renderModels(); fillSettings(previousOptions);
  }
  results.push('model groups choose agents per conversation; partial failures preserve healthy lists and cached projects, recovery preserves running chats/drafts/queues/questions, and reasoning choices follow the chat’s model');
  results.push('partial and total catalog failures preserve each agent’s selected model/reasoning/Plan settings; unavailable Plan mode cannot execute a normal turn, and recovery clears only its own disconnect banner');
  {
    const before = { options: state.options, models: state.models, connected: state.connected, threads: state.threads, rpc: api.rpc, draft: api.draft, saveDraft: api.saveDraft, lastDraft: api.lastDraft, sync: api.conversationSync, pins: api.pins };
    const beforeProjects = { data: projects.data, selected: projects.selected };
    const beforeSync = { ...conversationSync };
    const model = $('model'), previousModel = model.value;
    const older = { id: 'older-model-chat', cwd: '/tmp/model-choice', model: 'test-6.1', createdAt: 1, updatedAt: 10 };
    const machine = 'access:test-new-chat-model';
    const key = machine + ':new-chat-model';
    const starts = [], turns = [], sentEfforts = [], sentSettings = [], sentPrompts = [], history = [older, { ...older, id: 'newer-model-chat', model: 'test-6.2', createdAt: 2, updatedAt: 2 }];
    let rejectStart = false, newDraft, defaultModel = 'test-6.2', resolveSkills, holdSkills = false;
    try {
      resetThread();
      state.options = { mode: 'local', machine }; state.connected = true;
      newChatHistory.clear();
      const efforts = [{ reasoningEffort: 'high' }, { reasoningEffort: 'max' }];
      state.models = [{ model: older.model, supportedReasoningEfforts: efforts }, { model: 'test-6.2', isDefault: true, supportedReasoningEfforts: efforts }];
      api.draft = target => target.machine === machine && !target.threadId ? newDraft : before.draft?.(target);
      api.rpc = async (method, params, context) => {
        if (method === 'thread/start') {
          if (rejectStart) throw new Error('Could not create the chat');
          starts.push({ params, provider: context.provider });
          const prefix = context.provider === 'codex' ? '' : 'agent:' + context.provider + ':thread:';
          return { thread: { id: prefix + 'started-model-chat-' + starts.length, cwd: params.cwd, projectId: params.projectId, model: params.model }, model: params.model || defaultModel };
        }
        if (method === 'thread/read') return { thread: older };
        if (method === 'thread/resume') return { thread: older };
        if (method === 'thread/list') return { data: params.sortKey === 'created_at' ? history : [older], nextCursor: null };
        if (method === 'skills/list' && holdSkills) return new Promise(resolve => { resolveSkills = resolve; });
        if (method === 'turn/start') {
          turns.push(params.model);
          sentPrompts.push({ provider: context.provider, threadId: params.threadId, input: params.input });
          sentEfforts.push(params.effort);
          sentSettings.push(params.collaborationMode?.settings);
          return { turn: { id: 'started-model-turn-' + turns.length, status: 'completed' } };
        }
        return { data: [], nextCursor: null };
      };
      renderModels();
      await loadNewChatHistory();
      $('search').value = 'Older'; await loadThreads();
      await openThread(older);
      $('effort').value = 'high'; $('effort').dispatchEvent(new Event('change', { bubbles: true }));
      reasoning.choices.delete(reasoningKey(machine, 'codex'));
      $('new-chat').click();
      check(model.value === 'test-6.2' && $('effort').value === 'high', 'The new model did not restore the provider’s explicit reasoning choice from another conversation');
      model.value = ''; model.dispatchEvent(new Event('change', { bubbles: true }));
      check($('effort').value === 'high', 'The provider’s default model lost its supported saved reasoning');
      $('search').value = '';
      state.threads = [older];
      resetThread(older.cwd);
      model.value = 'test-6.2'; $('prompt').value = 'Start with 6.2';
      await send();
      check(starts[0]?.params.model === 'test-6.2' && sentEfforts.at(-1) === 'high', 'The first message did not use the remembered reasoning');
      await openThread(older);
      check(model.value === older.model, 'Opening an older chat replaced its own model');
      $('prompt').value = 'Follow up with 6.1';
      await send();
      check(turns.at(-1) === older.model, 'The older conversation did not send with its own model');
      await $('new-chat').onclick();
      check(model.value === 'test-6.2', 'New chat inherited the older chat’s model');

      rejectStart = true;
      model.value = older.model; $('prompt').value = 'Try creating a 6.1 chat';
      await send();
      resetThread(older.cwd);
      check(model.value === 'test-6.2', 'A failed chat creation replaced the last successfully used model');

      rejectStart = false;
      const recentModels = localStorage.getItem(key + 's');
      const changeModel = value => { model.value = value; model.dispatchEvent(new Event('change', { bubbles: true })); };
      const changeEffort = value => { $('effort').value = value; $('effort').dispatchEvent(new Event('change', { bubbles: true })); };
      state.models.push({ model: 'low-only-model', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] });
      renderModels();
      changeModel('test-6.2');
      await executeSlash('/reasoning high');
      check(localStorage.getItem(modelReasoningKey(machine, 'codex', 'test-6.2')) === 'high', 'The reasoning command did not save the model preference');
      changeModel(older.model); changeEffort('max');
      $('prompt').value = 'Keep this draft while changing models';
      changeModel('low-only-model');
      check($('effort').value === '', 'An unsupported model received a saved reasoning level');
      changeModel('test-6.2');
      check($('effort').value === 'high', 'Switching back to 6.2 lost its remembered reasoning in a typed draft');
      changeModel(older.model);
      check($('effort').value === 'max', 'The 6.2 reasoning overwrote 6.1’s remembered reasoning');
      changeModel('');
      check($('effort').value === 'high', 'The default model alias lost the actual model’s preference');
      await send();
      check(state.thread.model === 'test-6.2' && $('effort').value === 'high' && sentEfforts.at(-1) === 'high', 'A default-model chat lost its model or reasoning after the first send');
      $('prompt').value = 'Follow up with the default model'; await send();
      check(sentEfforts.at(-1) === 'high', 'The default-model chat lost its reasoning on a follow-up');

      defaultModel = 'low-only-model';
      resetThread(older.cwd); changeModel('');
      check($('effort').value === 'high', 'The default-model fixture did not choose the catalog effort');
      $('prompt').value = 'First send with a different effective model';
      await send();
      check(turns.at(-1) === defaultModel && sentEfforts.at(-1) === undefined && $('effort').value === '', 'An unsupported effort reached a different model on first send');
      localStorage.setItem(modelReasoningKey(machine, 'codex', defaultModel), 'low');
      resetThread(older.cwd); changeModel('');
      $('send-time').value = '2';
      $('prompt').value = 'Schedule with a different effective model';
      await send();
      const scheduledSettings = scheduledSends.at(-1)?.message.turnSettings;
      check(scheduledSettings?.model === defaultModel && scheduledSettings.effort === 'low' && $('effort').value === 'low', 'The schedule or composer ignored the actual model’s reasoning preference');
      localStorage.removeItem(modelReasoningKey(machine, 'codex', defaultModel));

      const previousPresets = modes.catalog;
      modes.catalog = [{ provider: 'codex', mode: 'plan', reasoning_effort: 'medium' }];
      resetThread(older.cwd); changeModel('');
      modes.plan = true; $('prompt').value = 'Plan with a different effective model';
      await send();
      check(sentEfforts.at(-1) === undefined && sentSettings.at(-1)?.model === defaultModel && sentSettings.at(-1)?.reasoning_effort === null, 'An unsupported Plan preset reached the actual model');
      modes.catalog = previousPresets;

      resetThread(older.cwd); changeModel('');
      $('prompt').value = 'Use $fixture with a refreshing catalog';
      holdSkills = true;
      const pendingSend = send();
      check(Boolean(resolveSkills), 'The skills request did not pause the first send');
      const catalogDefault = state.models.find(entry => entry.model === 'test-6.2');
      const returnedModel = state.models.find(entry => entry.model === defaultModel);
      catalogDefault.isDefault = false; returnedModel.isDefault = true; renderModels();
      resolveSkills({ data: [{ skills: [{ name: 'fixture', path: '/tmp/fixture/SKILL.md' }] }] });
      await pendingSend;
      holdSkills = false;
      catalogDefault.isDefault = true; returnedModel.isDefault = false;
      check(sentEfforts.at(-1) === undefined, 'A catalog refresh during skills loading let an unsupported effort reach the actual model');

      defaultModel = 'compatible-returned-model';
      localStorage.setItem(modelReasoningKey(machine, 'codex', defaultModel), 'max');
      state.models.push({ model: defaultModel, supportedReasoningEfforts: efforts });
      renderModels();
      newDraft = { text: 'Imported draft with its own reasoning', images: [], model: '', effort: 'high' };
      resetThread(older.cwd);
      check($('effort').value === 'high', 'The imported draft did not restore its saved effort');
      await send();
      check(turns.at(-1) === defaultModel && sentEfforts.at(-1) === 'high', 'The actual model’s saved preference replaced a compatible restored draft effort');

      resetThread(older.cwd);
      const refreshedDefault = state.models.find(entry => entry.model === defaultModel);
      catalogDefault.isDefault = false; returnedModel.isDefault = true; renderModels();
      check($('effort').value !== 'high' && composerSnapshot().effort === 'high', 'An incompatible model erased the stored draft choice');
      returnedModel.isDefault = false; refreshedDefault.isDefault = true; renderModels();
      check($('effort').value === 'high', 'Refreshing the default model replaced a compatible restored draft effort');
      const sendsBeforeRefresh = sentPrompts.length;
      await send();
      check(sentPrompts.length === sendsBeforeRefresh + 1 && sentEfforts.at(-1) === 'high', 'The draft did not send with its reasoning after the catalog refresh');
      catalogDefault.isDefault = true; refreshedDefault.isDefault = false;
      newDraft = { ...newDraft, effort: '', explicitDefault: true };
      resetThread(older.cwd);
      catalogDefault.isDefault = false; refreshedDefault.isDefault = true; renderModels();
      check($('effort').value === '' && reasoning.draftEffort === '', 'Refreshing the default model replaced an explicit Default reasoning choice');
      catalogDefault.isDefault = true; refreshedDefault.isDefault = false;

      newDraft = { text: 'Switch models after restoring this draft', images: [], model: older.model, effort: 'max' };
      resetThread(older.cwd);
      check(model.value === older.model && $('effort').value === 'max', 'The model switch fixture did not restore the original reasoning');
      let savedDraft;
      api.saveDraft = (target, patch) => {
        if (target.machine === machine && !target.threadId) savedDraft = { ...newDraft, ...structuredClone(patch) };
      };
      changeModel('');
      check($('effort').value === 'high', 'Manually switching models did not load the selected model’s reasoning');
      api.saveDraft = before.saveDraft;
      check(savedDraft?.effort === 'high' && savedDraft.inheritEffort === true, 'The draft saved the model’s reasoning as an override');
      newDraft = savedDraft;
      resetThread(older.cwd);
      check($('prompt').value === newDraft.text && model.value === '' && $('effort').value === 'high', 'Reopening lost the draft or its inherited reasoning');
      catalogDefault.isDefault = false; refreshedDefault.isDefault = true; renderModels();
      check($('effort').value === 'max', 'Refreshing the default model kept reasoning inherited from a previous model');
      const sendsBeforeModelChange = sentPrompts.length;
      await send();
      check(sentPrompts.length === sendsBeforeModelChange + 1 && sentEfforts.at(-1) === 'max', 'The draft did not send with the refreshed model’s reasoning after a manual switch');
      catalogDefault.isDefault = true; refreshedDefault.isDefault = false;
      defaultModel = 'test-6.2';
      localStorage.setItem(key + 's', recentModels);

      newDraft = { text: 'An unsent new chat with its own model', images: [], model: older.model, effort: 'max' };
      resetThread(older.cwd);
      check(model.value === older.model && $('prompt').value === newDraft.text && $('effort').value === 'max', 'New chat defaults overrode an unsent draft’s model or reasoning');
      newDraft = { text: '', images: [], model: older.model, effort: '' };
      resetThread(older.cwd);
      check(model.value === 'test-6.2' && $('effort').value === 'high', 'An empty draft overrode the remembered model or reasoning');
      newDraft = undefined;
      state.models = [{ model: older.model }];
      renderModels();
      resetThread(older.cwd);
      check(!modelUnavailable() && $('effort').value === '', 'An unavailable model or unsupported reasoning blocked a new chat');

      const sampleModel = 'agent:sample:model:sample-model';
      const codexProject = { id: 'test-codex-project', name: 'Codex project', roots: [{ path: older.cwd }] };
      const sampleProject = { id: 'agent:sample:project:test-project', name: 'Sample project', roots: [{ path: '/tmp/sample-model-choice' }] };
      state.options.agents = [{ id: 'codex', name: 'Codex', connected: true }, { id: 'sample', name: 'Sample Agent', connected: true }];
      state.models.push({ model: 'test-6.2', supportedReasoningEfforts: efforts }, { model: sampleModel, provider: 'sample', isDefault: true, supportedReasoningEfforts: efforts });
      projects.data = [codexProject, sampleProject];
      rejectStart = false;
      renderModels(); renderThreads();
      const projectPlus = project => $('threads').querySelector(`[data-project-id="${project.id}"] .project-new`).click();
      projectPlus(codexProject);
      check(model.value === 'test-6.2' && $('effort').value === 'high', 'A new project conversation did not restore its provider’s model and reasoning');
      localStorage.setItem(key, '');
      projectPlus(sampleProject);
      check(selectedProvider() === 'sample' && $('effort').value === '', 'A Codex preference leaked into a different provider’s new conversation');
      model.value = sampleModel; $('prompt').value = 'Create a Sample chat';
      await send();
      check(starts.at(-1)?.params.projectId === sampleProject.id && starts.at(-1)?.provider === 'sample', 'The fixture did not create a chat in the Sample project');
      await openThread(older);
      $('new-chat').click();
      check(model.value === sampleModel, 'General New conversation forgot the latest creation on another provider');
      state.options.agents[1].enabled = false;
      renderModels(); $('new-chat').click();
      check(model.value === 'test-6.2', 'General New conversation did not restore the last available saved provider’s model');
      state.options.agents[1].enabled = true; renderModels();
      await openThread(older);
      projectPlus(codexProject);
      check(model.value === 'test-6.2', 'Project New conversation inherited the opened chat after creating a chat on another provider');
      newDraft = { text: 'Keep my draft in this project', images: [], model: sampleModel };
      renderThreads();
      projectPlus(codexProject);
      check(selectedProvider() === 'codex' && $('prompt').value === newDraft.text, 'An older draft rerouted the Codex project or lost its text');

      const target = { ...drafts.target };
      api.lastDraft = () => ({ target, draft: newDraft });
      await restoreLastDraft();
      check(selectedProvider() === 'codex' && $('prompt').value === newDraft.text, 'Reopening the project draft switched its provider or lost its text');

      newDraft = { ...newDraft, text: 'Updated project draft from sync' };
      api.pins = async () => [...state.pinnedIds];
      api.conversationSync = async () => ({ catalog: conversationSync.catalog, draftRevision: (drafts.syncedRevision ?? 0) + 1, conflicts: [] });
      await refreshConversationSync();
      check(selectedProvider() === 'codex' && $('prompt').value === newDraft.text, 'Sync moved the project draft to a different provider or missed the new text');
      await send();
      check(starts.at(-1)?.params.projectId === codexProject.id && starts.at(-1)?.provider === 'codex', 'Sending a refreshed project draft started outside its project');

      newDraft = undefined;
      projects.data = [];
      resetThread(older.cwd); changeModel('');
      const prompt = 'Send with the Codex default and $fixture';
      $('prompt').value = prompt;
      const previousStarts = starts.length, previousSends = sentPrompts.length;
      holdSkills = true;
      resolveSkills = undefined;
      const sending = send();
      check(Boolean(resolveSkills) && model.disabled, 'The provider selector stayed enabled while creating a conversation');
      changeModel(sampleModel);
      check(selectedProvider() === 'sample', 'The test did not change the live provider while skills were loading');
      resolveSkills({ data: [{ skills: [{ name: 'fixture', path: '/tmp/fixture/SKILL.md' }] }] });
      await sending;
      check(starts.length === previousStarts + 1 && starts.at(-1).provider === 'codex', 'The pending send did not create its Codex conversation');
      const sent = sentPrompts.at(-1);
      check(sentPrompts.length === previousSends + 1 && sent.provider === 'codex' && sent.threadId === 'started-model-chat-' + starts.length
        && sent.input.some(part => part.type === 'text' && part.text === prompt), 'The pending prompt did not reach its new Codex conversation');
    } finally {
      resetThread();
      localStorage.removeItem(key);
      localStorage.removeItem(key + 's'); newChatHistory.clear();
      localStorage.removeItem(reasoningKey(machine, 'codex'));
      localStorage.removeItem(modelReasoningKey(machine, 'codex', older.model));
      localStorage.removeItem(modelReasoningKey(machine, 'codex', 'test-6.2'));
      localStorage.removeItem(modelReasoningKey(machine, 'codex', 'compatible-returned-model'));
      localStorage.removeItem(key + ':codex'); localStorage.removeItem(key + ':sample');
      state.options = before.options; state.models = before.models; state.connected = before.connected; state.threads = before.threads;
      api.rpc = before.rpc; api.draft = before.draft; api.saveDraft = before.saveDraft; api.lastDraft = before.lastDraft; api.conversationSync = before.sync; api.pins = before.pins;
      Object.assign(conversationSync, beforeSync);
      Object.assign(projects, beforeProjects);
      selectSavedModel(previousModel); renderModels(); resetThread();
      $('error').hidden = true;
    }
  }
  results.push('New chats restore the last used model and its reasoning, preserve reasoning across model changes and the first send, and keep project drafts on their provider');
  {
    const previousApi = { ...api }, previousOptions = state.options, previousModels = state.models;
    const previousProjects = { data: projects.data, selected: projects.selected };
    const previousConfirm = window.confirm;
    const machine = 'access:test-draft-provider-change';
    const modelKey = machine + ':new-chat-model';
    const root = '/tmp/draft-provider-change', zcodeModel = 'agent:zcode:model:test-model';
    const codexProject = { id: 'provider-change-codex', name: 'Codex project', roots: [{ path: root }] };
    const zcodeProject = { id: 'agent:zcode:project:provider-change', name: 'ZCode project', roots: [{ path: root }] };
    const stored = new Map(), starts = [];
    let last;
    const draftKey = target => JSON.stringify([target.threadId, target.cwd, target.projectId]);
    try {
      resetThread(); state.connected = true;
      state.options = { mode: 'local', machine, agents: [{ id: 'codex', name: 'Codex' }, { id: 'zcode', name: 'ZCode' }] };
      state.models = [{ model: 'test-codex', supportedReasoningEfforts: [{ reasoningEffort: 'high' }, { reasoningEffort: 'max' }] }, { model: zcodeModel, provider: 'zcode' }];
      api.draft = target => {
        if (target.kind === 'composer') last = structuredClone(target);
        return stored.get(draftKey(target));
      };
      api.saveDraft = (target, patch) => {
        last = structuredClone(target);
        const value = { text: '', images: [], ...stored.get(draftKey(target)), ...structuredClone(patch) };
        if (value.text || value.images.length) stored.set(draftKey(target), value); else stored.delete(draftKey(target));
      };
      api.clearDraft = target => stored.delete(draftKey(target));
      api.lastDraft = () => {
        const draft = last && stored.get(draftKey(last));
        return draft ? { target: last, draft } : null;
      };
      api.rpc = async (method, params, context) => {
        if (method === 'thread/start') { starts.push({ params, provider: context.provider }); throw new Error('End of provider fixture'); }
        return { data: [], nextCursor: null };
      };
      renderModels();
      const chooseZCode = () => { $('model').value = zcodeModel; $('model').dispatchEvent(new Event('change', { bubbles: true })); };
      for (const destination of [null, zcodeProject]) {
        stored.clear(); last = null;
        projects.data = destination ? [codexProject, destination] : [codexProject];
        startProject(codexProject);
        $('prompt').value = 'Draft to keep with ZCode';
        state.images = [{ name: 'draft.png', url: imagePng, size: 1 }];
        const source = drafts.target;
        chooseZCode();
        check(last?.projectId === (destination?.id ?? null) && stored.get(draftKey(last))?.model === zcodeModel && !stored.has(draftKey(source)), 'Choosing another provider left the draft under its old project');
        await restoreLastDraft();
        check($('model').value === zcodeModel && $('prompt').value === 'Draft to keep with ZCode' && state.images[0]?.url === imagePng, 'Reopening the transferred draft changed its model, text, or image');
        await send();
        check(starts.at(-1)?.provider === 'zcode' && starts.at(-1)?.params.projectId === destination?.id, 'The restored draft started on the wrong provider or project');
      }
      localStorage.setItem(modelKey, zcodeModel);
      for (const destination of [null, zcodeProject]) {
        stored.clear(); last = null;
        projects.data = destination ? [codexProject, destination] : [codexProject];
        setThread({ id: 'older-codex-chat', name: 'Older Codex chat', cwd: root, projectId: codexProject.id, model: 'test-codex' });
        $('new-chat').click();
        check($('model').value === zcodeModel && drafts.target?.projectId === (destination?.id ?? null), 'New chat applied a remembered model under the previous provider’s project');
        $('prompt').value = 'New chat draft for the remembered model';
        saveComposerDraft();
        await restoreLastDraft();
        check($('model').value === zcodeModel && $('prompt').value === 'New chat draft for the remembered model', 'Reopening a new chat draft changed its remembered model or lost its text');
        await send();
        check(starts.at(-1)?.provider === 'zcode' && starts.at(-1)?.params.projectId === destination?.id, 'New chat started on the wrong provider or project after reopening its draft');
      }
      localStorage.removeItem(modelKey);
      for (const project of [null, zcodeProject]) {
        stored.clear(); newChatHistory.clear();
        projects.data = project ? [codexProject, project] : [codexProject];
        const reads = new Map(), beforeRpc = api.rpc;
        api.rpc = (method, params, context) => method === 'thread/list' && params.sortKey === 'created_at'
          ? new Promise(resolve => reads.set(params.provider, resolve)) : beforeRpc(method, params, context);
        setThread({ id: 'older-codex-chat', cwd: root, projectId: codexProject.id, model: 'test-codex' });
        const lookup = loadNewChatHistory();
        $('new-chat').click();
        check(projects.selected === codexProject.id && !$('prompt').value, 'The late-default fixture did not open a blank Codex project draft');
        const destination = { ...drafts.target, projectId: project?.id ?? null };
        if (project) api.saveDraft(destination, { text: 'Existing draft in the matching project', model: zcodeModel, hours: 4 });
        $('send-time').value = '2';
        $('send-time').dispatchEvent(new Event('change', { bubbles: true }));
        reads.get('codex')({ data: [{ createdAt: 1, model: 'test-codex' }] });
        reads.get('zcode')({ data: [{ createdAt: 2, model: zcodeModel }] }); await lookup;
        check($('model').value === zcodeModel && projects.selected === destination.projectId && drafts.target?.projectId === destination.projectId, 'A late model default left a blank new chat under the old provider’s project');
        check($('prompt').value === (project ? 'Existing draft in the matching project' : ''), 'Rebinding a blank chat lost its destination’s saved draft');
        check($('send-time').value === (project ? '4' : '2'), 'Late model selection discarded the chosen or saved send time');
        if (project) check(stored.get(draftKey(destination)).hours === 4, 'Late model selection rewrote the existing draft’s send time');
        api.rpc = beforeRpc;
      }
      newChatHistory.clear();
      stored.clear();
      startProject(codexProject);
      const sourceModel = 'test-codex';
      localStorage.setItem(modelReasoningKey(machine, 'codex', sourceModel), 'high');
      localStorage.setItem(reasoningKey(machine, 'codex'), 'max');
      const source = drafts.target;
      api.saveDraft(source, { text: 'Keep the Codex draft', model: sourceModel, effort: 'max' });
      drafts.target = null; activateComposerDraft();
      const restoredSource = drafts.target;
      const destination = { ...source, projectId: zcodeProject.id };
      api.saveDraft(destination, { text: 'Existing ZCode draft', model: zcodeModel });
      window.confirm = () => false;
      chooseZCode();
      check($('model').value === sourceModel && $('prompt').value === 'Keep the Codex draft' && $('effort').value === 'max' && drafts.target === restoredSource && last?.projectId === codexProject.id && projects.selected === codexProject.id, 'Declining a provider switch replaced the current draft or its reasoning');
      localStorage.removeItem(modelReasoningKey(machine, 'codex', sourceModel));
      localStorage.removeItem(reasoningKey(machine, 'codex'));
      window.confirm = () => true;
      chooseZCode();
      check($('prompt').value === 'Existing ZCode draft' && stored.get(draftKey(source))?.text === 'Keep the Codex draft' && stored.get(draftKey(destination))?.text === 'Existing ZCode draft', 'Changing providers overwrote one of two existing drafts');
    } finally {
      resetThread();
      localStorage.removeItem(modelKey);
      window.confirm = previousConfirm;
      Object.keys(api).filter(key => !(key in previousApi)).forEach(key => delete api[key]);
      Object.assign(api, previousApi); Object.assign(projects, previousProjects);
      state.options = previousOptions; state.models = previousModels;
      renderModels(); resetThread(); $('error').hidden = true;
    }
  }
  results.push('New-chat defaults and explicit provider switches bind drafts to the correct project, preserve drafts on reopen, and confirm opening an occupied destination');
  {
    const previousOptions = state.options, previousRpc = api.rpc, previousConnected = state.connected, previousNativeQueues = new Map(state.nativeQueues);
    resetThread();
    const thread = { id: 'agent:zcode:thread:native-queue', provider: 'zcode', name: 'Native queue', cwd: '/tmp' };
    state.connected = true; state.options = { mode: 'local', agents: [{ id: 'codex', name: 'Codex', connected: true, methods: [] }, { id: 'zcode', name: 'ZCode', connected: true, methods: ['queue/delete', 'queue/resume'] }] };
    setThread(thread);
    const unsent = { key: queueKey(thread.id), machine: accessKey(), thread, paused: true, messages: [{ text: 'Unsent app draft', images: [], input: [{ type: 'text', text: 'Unsent app draft' }] }] };
    state.queues.set(unsent.key, unsent);
    const queue = { autoDrain: false, pauseReason: 'stopped', items: [{ queueItemId: 'accepted-one', text: 'Already accepted one' }, { queueItemId: 'accepted-two', text: 'Already accepted two' }] };
    const notify = value => handleNotification({ provider: 'zcode', machine: accessKey(), method: 'provider/queue/updated', params: { threadId: thread.id, queue: value } });
    const nativeRows = () => [...$('queued-messages').querySelectorAll('.native-queued-message')];
    const calls = [];
    api.rpc = async (method, params, context) => { calls.push({ method, params, context }); return {}; };
    notify(queue);
    check(nativeRows().length === 2 && nativeRows()[0].textContent.includes('Paused in ZCode') && !nativeRows().some(row => row.querySelector('.queue-drag-handle') || [...row.querySelectorAll('button')].some(button => ['Retry', 'Edit', 'Steer'].includes(button.textContent))) && state.queues.get(unsent.key) === unsent, 'Native accepted inputs were hidden, exposed resend/edit controls, or replaced app-owned unsent drafts');
    await [...nativeRows()[0].querySelectorAll('button')].find(button => button.textContent === 'Resume').onclick();
    check(calls.length === 1 && calls[0].method === 'queue/resume' && calls[0].params.threadId === thread.id && calls[0].context.provider === 'zcode' && state.nativeQueues.get(thread.id) === queue && !queue.autoDrain, 'Resuming native work resent accepted input or changed queue authority before projection');
    notify({ ...queue, autoDrain: true });
    check(nativeRows()[0].textContent.includes('Queued in ZCode') && !nativeRows().some(row => row.textContent.includes('Resume')), 'Native auto-drain projection did not update the visible queue');
    await nativeRows()[0].querySelector('button[aria-label]').onclick();
    check(calls.at(-1).method === 'queue/delete' && calls.at(-1).params.queueItemId === 'accepted-one' && state.nativeQueues.get(thread.id).items.length === 2, 'Native cancel sent the wrong identifier or removed accepted work before projection');
    notify({ ...queue, autoDrain: true, items: [queue.items[1]] });
    check(nativeRows().length === 1 && nativeRows()[0].textContent.includes('Already accepted two') && unsent.messages[0].text === 'Unsent app draft', 'Authoritative native removal changed the unsent app queue');
    api.rpc = async () => { throw new Error('Native queue operation failed'); };
    await nativeRows()[0].querySelector('button[aria-label]').onclick();
    check(nativeRows().length === 1 && $('error-text').textContent.includes('Native queue operation failed'), 'Failed native cancel lost the accepted message or hid its error');
    handleNotification({ provider: 'codex', machine: accessKey(), method: 'provider/queue/updated', params: { threadId: 'native-codex-background', queue } });
    handleNotification({ provider: 'zcode', machine: 'access:other-machine:22', method: 'provider/queue/updated', params: { threadId: thread.id, queue: { items: [] } } });
    check(nativeRows().length === 1 && state.nativeQueues.has('native-codex-background'), 'Another machine changed the visible native queue or a background queue was dropped');
    handleNotification({ provider: 'zcode', method: 'provider/closed', params: { reconfigured: true } });
    check(!state.nativeQueues.has(thread.id) && state.nativeQueues.has('native-codex-background') && !$('queued-messages').hidden && state.queues.get(unsent.key) === unsent, 'Closing one provider removed another native queue or its unsent app draft');
    handleNotification({ method: 'connection/closed', params: { message: 'Test connection closed' } });
    check(!state.nativeQueues.size, 'A closed connection retained accepted queues from its machine');
    state.queues.delete(unsent.key); savedQueues.delete(unsent.key); state.nativeQueues = previousNativeQueues;
    state.options = previousOptions; state.connected = previousConnected; api.rpc = previousRpc; $('error').hidden = true; resetThread();
  }
  results.push('native accepted queues display authoritative paused/running state, resume or cancel by ID without resending, retain failed operations, preserve unsent drafts, and clear per provider/machine');
  {
    const methods = ['preferences', 'pins', 'conversationSync', 'draft', 'saveDraft', 'draftIndicators', 'resolveSyncConflict', 'mapSyncProject', 'rpc', 'connect', 'disconnect'];
    const previousApi = Object.fromEntries(methods.map(method => [method, api[method]]));
    const before = { options: state.options, connected: state.connected, threads: state.threads, active: new Map(state.active), owned: new Set(state.owned), unread: new Set(state.unread), completions: new Map(state.completions), pinnedIds: new Set(state.pinnedIds), pinnedThreads: new Map(state.pinnedThreads), drafts: { ...drafts, pending: new Map(drafts.pending) }, sync: { ...conversationSync, catalog: conversationSync.catalog }, projects: { ...projects, expanded: new Set(projects.expanded), cursors: new Map(projects.cursors), collapsed: new Set(projects.collapsed) }, preferences: { conversationStates: preferences.conversationStates, messagePins: preferences.messagePins, shortcuts: preferences.shortcuts }, agent: agents.current };
    resetThread(); state.active.clear(); state.owned.clear(); drafts.target = null; drafts.suspended = false;
    const options = { mode: 'local', host: 'metadata-agent', port: 22, cwd: '/root', localCwd: '/local/work', agents: [{ id: 'codex', name: 'Codex', connected: true, methods: ['fs/readDirectory', 'project/list', 'thread/list', 'thread/read'] }] };
    const optionsSnapshot = JSON.stringify(options);
    const thread = { id: 'metadata-live-chat', name: 'Keep the running chat', cwd: '/local/work' };
    const background = { id: 'metadata-background-chat', name: 'Synced background chat', cwd: '/local/work' };
    state.options = options; state.connected = true; state.threads = [thread, background]; projects.data = []; projects.selected = null; projects.collapsed.clear(); agents.current = 'codex';
    let storedDraft = { text: 'Keep this active draft', images: [], model: '', effort: '', mode: 'default', access: 'workspace-write', hours: 0 };
    let sync = { error: null, conflicts: [], catalog: 'metadata-only', draftRevision: 0 }, connects = 0, disconnects = 0, draftBatches = 0;
    conversationSync.catalog = sync.catalog;
    let projectCatalog = [], threadCatalog = [thread, background];
    const calls = [], resolutions = [], mappings = [];
    const saved = { ...savedPreferences, conversationStates: { [accessKey()]: { unread: [background.id], completions: { [background.id]: 'completed' } } }, messagePins: { [accessKey()]: { [thread.id]: [{ itemId: 'metadata-reply', turnId: 'metadata-turn', preview: 'Pin received from another computer' }] } }, shortcuts: [{ id: 'metadata-shortcut', label: 'Synced shortcut', prompt: 'Check the received changes', mode: 'fill' }] };
    api.preferences = async () => structuredClone(saved);
    api.pins = async () => [background.id];
    api.conversationSync = async () => structuredClone(sync);
    api.draft = target => target.threadId === thread.id ? structuredClone(storedDraft) : null;
    api.saveDraft = (target, patch) => { if (target.threadId === thread.id) storedDraft = { ...storedDraft, ...structuredClone(patch) }; };
    api.draftIndicators = async (_machine, ids) => { draftBatches++; return ids.filter(id => id === thread.id && storedDraft.text); };
    api.resolveSyncConflict = async (key, choice) => { resolutions.push({ key, choice }); sync.conflicts = []; };
    api.connect = async () => { connects++; throw new Error('Metadata sync must not connect agents'); };
    api.disconnect = async () => { disconnects++; throw new Error('Metadata sync must not disconnect agents'); };
    api.rpc = async (method, params) => {
      calls.push({ method, params: structuredClone(params) });
      if (method === 'fs/readDirectory') return { entries: [] };
      if (method === 'project/list') return { data: structuredClone(projectCatalog), nextCursor: null };
      if (method === 'thread/list') return { data: structuredClone(threadCatalog.filter(item => (item.projectId || null) === (params.projectId || null))), nextCursor: null };
      throw new Error('Unexpected metadata-sync agent RPC: ' + method);
    };
    setThread(thread); activateComposerDraft(); state.active.set(thread.id, 'metadata-running-turn'); state.active.set(background.id, 'metadata-background-turn'); state.owned.add(thread.id);
    const reply = renderItem({ id: 'metadata-reply', type: 'agentMessage', text: 'Keep this reply visible.' }, false, 'metadata-turn');
    $('prompt').focus(); $('prompt').setSelectionRange(5, 5);
    const notify = async () => { handleNotification({ method: 'conversations/synced', params: {} }); await settle(); check(!conversationSync.refreshing, 'Metadata sync did not settle'); };
    const running = () => state.options === options && JSON.stringify(options) === optionsSnapshot && state.thread === thread && state.active.get(thread.id) === 'metadata-running-turn' && state.active.get(background.id) === 'metadata-background-turn' && state.items.get('metadata-reply') === reply && !connects && !disconnects;
    await notify();
    check(running() && $('prompt').value === 'Keep this active draft' && document.activeElement === $('prompt') && $('prompt').selectionStart === 5 && state.pinnedIds.has(background.id) && state.unread.has(queueKey(background.id)) && $('pinned-messages').textContent.includes('Pin received from another computer') && $('shortcut-buttons').textContent.includes('Synced shortcut'), 'Receiving synced pins, unread state, message pins or shortcuts interrupted the running chat, focused draft, or metadata display');
    const originalRows = [...$('threads').querySelectorAll('.thread')], initialDraftBatches = draftBatches;
    let mutations = 0;
    const sidebarObserver = new MutationObserver(records => { mutations += records.length; });
    sidebarObserver.observe($('threads'), { attributes: true, childList: true, subtree: true });
    await notify();
    check(draftBatches === initialDraftBatches && mutations === 0, 'Unchanged sync rebuilt the sidebar or checked draft files again');
    sidebarObserver.disconnect();
    const markerWriter = api.saveConversationState;
    api.saveConversationState = (value, change) => {
      markerWriter(value, change);
      saved.conversationStates[value.machine] = { unread: [...value.unread], completions: { ...value.completions } };
    };
    let finishMarkerSync, markerReads = 0;
    api.conversationSync = () => ++markerReads === 1 ? new Promise(resolve => { finishMarkerSync = resolve; }) : Promise.resolve(structuredClone(sync));
    const markerRefresh = refreshConversationSync();
    check(Boolean(finishMarkerSync), 'The marker race did not hold a stale metadata snapshot');
    setCompletion(background.id); setUnread(background.id, false);
    finishMarkerSync(structuredClone(sync)); await markerRefresh;
    check(markerReads >= 2 && !state.completions.has(queueKey(background.id)) && !state.unread.has(queueKey(background.id)) && !saved.conversationStates[accessKey()].completions[background.id] && running(), 'A stale metadata response restored a read conversation marker or lost active work');
    api.saveConversationState = markerWriter; api.conversationSync = async () => structuredClone(sync);
    saved.conversationStates[accessKey()].completions[background.id] = 'completed';
    await notify();
    check(state.completions.get(queueKey(background.id)) === 'completed', 'Protecting read state suppressed a later new completion');
    check([...$('threads').querySelectorAll('.thread')].every((row, index) => row === originalRows[index]), 'Synced completion replaced sidebar rows');
    storedDraft = { ...storedDraft, text: 'Clean draft received from the other computer' }; sync.draftRevision++;
    await notify();
    check(running() && $('prompt').value === storedDraft.text && document.activeElement === $('prompt'), 'A clean remote draft failed to update the visible composer or interrupted active work');
    let finishSync;
    api.conversationSync = () => new Promise(resolve => { finishSync = resolve; });
    const refreshing = refreshConversationSync();
    $('prompt').value = 'Typed while the metadata refresh was waiting'; $('prompt').dispatchEvent(new Event('input', { bubbles: true })); $('prompt').setSelectionRange(9, 9);
    storedDraft = { ...storedDraft, text: 'Late remote draft must not overwrite current typing' }; sync.draftRevision++;
    finishSync(structuredClone(sync)); await refreshing;
    check(running() && $('prompt').value === 'Typed while the metadata refresh was waiting' && document.activeElement === $('prompt') && $('prompt').selectionStart === 9, 'An asynchronous metadata refresh overwrote concurrent typing or moved composer focus');
    api.conversationSync = async () => structuredClone(sync); storedDraft.text = $('prompt').value;
    const healthyDraftWriter = api.saveDraft;
    $('prompt').value = 'Keep my unsaved text after a disk failure'; $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
    api.saveDraft = () => { throw new Error('Temporary draft write failure'); };
    check(saveComposerDraft() === false && drafts.dirty, 'Failed deferred saving discarded its dirty state');
    storedDraft.text = 'Remote draft must not replace a failed local save'; sync.draftRevision++;
    await notify();
    check($('prompt').value === 'Keep my unsaved text after a disk failure' && running(), 'A sync refresh overwrote locally typed text after its deferred save failed');
    api.saveDraft = healthyDraftWriter;
    check(saveComposerDraft() && !drafts.dirty && storedDraft.text === $('prompt').value, 'Retrying a failed draft did not save the latest text');
    $('error').hidden = true;
    const draftConflictKey = JSON.stringify(['draft', accessKey(), JSON.stringify(['composer', thread.id, null])]);
    sync.conflicts = [{ key: draftConflictKey, kind: 'draft', local: 'Local draft version', remote: 'Remote draft version' }];
    await notify();
    const notice = $('conversation-sync-notice');
    check(!notice.checkVisibility(), 'A draft conflict automatically opened sync details over the workspace');
    $('conversation-sync-status').click(); notice.querySelector('details').open = true;
    check(!notice.hidden && notice.querySelector('pre').textContent.includes('This computer:\nLocal draft version') && notice.querySelector('pre').textContent.includes('Other computer:\nRemote draft version') && notice.textContent.includes('Keep this version') && notice.textContent.includes('Use other version') && resolutions.length === 0, 'A sync conflict hid either version or resolved itself without an explicit choice');
    await [...notice.querySelectorAll('button')].find(button => button.textContent === 'Keep this version').onclick();
    check(resolutions[0]?.key === draftConflictKey && resolutions[0]?.choice === 'local' && notice.hidden && running(), 'Keeping a local conflict version called the wrong choice or interrupted the chat');
    const shortcutConflictKey = JSON.stringify(['shortcuts', 'access:local', 'shortcuts']);
    sync.conflicts = [{ key: shortcutConflictKey, kind: 'shortcuts', local: 'Local shortcut version', remote: 'Remote shortcut version' }];
    await notify();
    check(notice.querySelector('summary').textContent.includes('Shortcuts changed') && notice.querySelector('pre').textContent.includes('Remote shortcut version'), 'Shortcut conflicts were missing their own label or remote version');
    await [...notice.querySelectorAll('button')].find(button => button.textContent === 'Use other version').onclick();
    check(resolutions[1]?.key === shortcutConflictKey && resolutions[1]?.choice === 'remote' && running(), 'Choosing a remote conflict version called the wrong choice or disconnected active work');
    const foreignRoot = '/foreign-computer/project', localRoot = '/local/chosen-project';
    const ghost = { id: 'sync-project:metadata-ghost', sharedId: 'metadata-shared-project', name: 'Project from another computer', provider: 'codex', needsFolder: true, roots: [{ path: foreignRoot }] };
    const ghostThread = { id: 'metadata-ghost-chat', name: 'Synced ghost chat', projectId: ghost.id, sharedProject: ghost.sharedId, needsFolder: true, cwd: foreignRoot };
    projectCatalog = [ghost]; threadCatalog = [thread, background, ghostThread]; projects.data = [ghost]; state.threads = [...threadCatalog]; renderThreads();
    const mapButton = [...$('threads').querySelectorAll('button')].find(button => button.textContent === 'Choose folder on this computer…');
    check(Boolean(mapButton), 'An unmapped shared project omitted its choose-folder action');
    await openThread(ghostThread);
    check($('folder-dialog').open && state.thread === thread && state.folderPurpose === 'sync-project' && !calls.some(call => ['thread/start', 'thread/resume', 'turn/start', 'thread/read'].includes(call.method)) && !calls.some(call => call.params.path === foreignRoot), 'Opening an unmapped shared chat executed its foreign folder or claimed its writer instead of asking for a local folder');
    $('folder-dialog').close(); await settle(); await mapButton.onclick();
    api.mapSyncProject = async (id, root) => { mappings.push({ id, root }); const project = { id: 'metadata-mapped-project', sharedId: id, name: ghost.name, roots: [{ path: root }] }; projectCatalog = [project]; threadCatalog = [thread, background, { ...ghostThread, projectId: project.id, needsFolder: false, cwd: root }]; return project; };
    await browseFolders(localRoot); await $('use-folder').onclick();
    check(mappings.length === 1 && mappings[0].id === ghost.sharedId && mappings[0].root === localRoot && $('workspace').value === localRoot && !$('folder-dialog').open && !calls.some(call => ['thread/start', 'thread/resume', 'turn/start'].includes(call.method)) && !calls.some(call => call.params.path === foreignRoot) && state.active.get(thread.id) === 'metadata-running-turn' && !connects && !disconnects, 'Choosing a local shared-project folder mapped or executed the foreign path, started inference, or interrupted a running chat');
    resetThread();
    for (const method of methods) { if (previousApi[method] === undefined) delete api[method]; else api[method] = previousApi[method]; }
    state.options = before.options; state.connected = before.connected; state.threads = before.threads; state.active = before.active; state.owned = before.owned; state.unread = before.unread; state.completions = before.completions; state.pinnedIds = before.pinnedIds; state.pinnedThreads = before.pinnedThreads;
    Object.assign(drafts, before.drafts); Object.assign(conversationSync, before.sync); Object.assign(projects, before.projects); Object.assign(preferences, before.preferences); agents.current = before.agent;
    state.syncProject = null; state.folderPurpose = 'conversation'; notice.hidden = true; notice.replaceChildren(); delete notice.dataset.signature; $('error').hidden = true;
  }
  results.push('conversation metadata sync preserves running chats and focused typing, applies clean remote drafts, protects concurrent edits, offers explicit conflict choices, and maps ghost projects only to chosen local folders');
  {
    const previousOptions = state.options, previousSync = { ...conversationSync };
    const methods = ['conversationSync', 'preferences', 'pins', 'draft', 'saveDraft', 'retryHistorySync', 'retryConversationSync'];
    const previousApi = Object.fromEntries(methods.map(method => [method, api[method]]));
    api.saveDraft = undefined; resetThread();
    const healthy = { id: 'sync-healthy-chat', cwd: '/work/project' }, broken = { id: 'sync-broken-chat', cwd: '/work/project' };
    state.options = { mode: 'local' }; state.connected = true; state.threads = [healthy, broken];
    const sync = { enabled: true, conflicts: [], error: null, catalog: conversationSync.catalog, paths: {}, historyErrors: [{ id: broken.id, message: 'A linked conversation history file is missing or ambiguous.' }] };
    api.conversationSync = async () => structuredClone(sync);
    api.preferences = async () => ({ conversationStates: {}, messagePins: {}, shortcuts: [] }); api.pins = async () => [];
    api.draft = () => ({ text: $('prompt').value, images: [] });
    setThread(healthy); state.active.set(healthy.id, 'sync-healthy-turn');
    $('prompt').value = 'Keep my running chat draft'; $('prompt').focus(); $('prompt').setSelectionRange(2, 6);
    await refreshConversationSync();
    check($('conversation-sync-notice').hidden && state.active.get(healthy.id) === 'sync-healthy-turn' && $('prompt').value === 'Keep my running chat draft' && document.activeElement === $('prompt') && $('prompt').selectionStart === 2, 'Another chat’s history error affected a healthy running chat or its draft');
    setThread(broken);
    check(!$('conversation-sync-notice').hidden && $('conversation-sync-notice').textContent.includes('Local history kept') && !$('conversation-sync-status').hidden && $('conversation-sync-status').dataset.status === 'error', 'The affected conversation did not show its own history warning and header status');
    check(!$('conversation-sync-notice').checkVisibility() && !$('conversation-sync-panel').matches(':popover-open') && !$('conversation-sync-notice').closest('.compose-area'), 'A background sync warning occupied the composer or opened details automatically');
    const syncTooltip = $('conversation-sync-tooltip'), hoverFocus = document.activeElement;
    $('conversation-sync-status').onpointerenter();
    check(syncTooltip.matches(':popover-open') && syncTooltip.checkVisibility() && syncTooltip.textContent.includes('A linked conversation history file is missing or ambiguous.') && !$('conversation-sync-status').hasAttribute('title') && document.activeElement === hoverFocus && !$('conversation-sync-panel').matches(':popover-open'), 'Hovering the red dot did not immediately show the actual error or disturbed focus/click details');
    $('conversation-sync-status').onpointerleave();
    check(!syncTooltip.matches(':popover-open'), 'Leaving the sync dot did not immediately hide its tooltip');
    $('conversation-sync-status').blur(); $('conversation-sync-status').focus();
    $('conversation-sync-status').dispatchEvent(new FocusEvent('focus'));
    check(syncTooltip.matches(':popover-open'), 'Keyboard focus did not immediately reveal sync status: ' + JSON.stringify({ active: document.activeElement.id, hidden: $('conversation-sync-status').hidden, detailsOpen: $('conversation-sync-panel').matches(':popover-open') }));
    $('conversation-sync-status').click();
    check(!syncTooltip.matches(':popover-open'), 'Clicking sync details left a duplicate tooltip open');
    check($('conversation-sync-panel').matches(':popover-open') && $('conversation-sync-notice').checkVisibility() && $('conversation-sync-status').tagName === 'BUTTON', 'Clicking the header dot did not reveal accessible sync details');
    const noticeContent = $('conversation-sync-notice').firstChild;
    renderConversationSyncNotice();
    check($('conversation-sync-panel').matches(':popover-open') && $('conversation-sync-notice').firstChild === noticeContent, 'An unchanged sync refresh rebuilt or closed the open panel');
    $('conversation-sync-status').click();
    check(!$('conversation-sync-panel').matches(':popover-open'), 'Clicking the header dot again did not close sync details');
    $('conversation-sync-status').click();
    setThread(healthy); check($('conversation-sync-notice').hidden && $('conversation-sync-status').hidden && !$('conversation-sync-panel').matches(':popover-open'), 'A history warning leaked when switching chats without another sync request');
    sync.error = 'Storage is offline'; await refreshConversationSync();
    check(!$('conversation-sync-notice').hidden && $('conversation-sync-notice').textContent.includes('Storage is offline'), 'A real server connection error was incorrectly hidden');
    check(!$('conversation-sync-status').hidden && !$('conversation-sync-notice').checkVisibility(), 'A storage error did not stay behind its header dot');
    $('conversation-sync-status').click(); $('close-conversation-sync').click();
    check(!$('conversation-sync-panel').matches(':popover-open'), 'The sync panel close button did not dismiss it');
    sync.error = null; await refreshConversationSync(); check($('conversation-sync-notice').hidden, 'A recovered server left its global warning visible');
    setThread(broken); sync.historyErrors = []; await refreshConversationSync();
    check($('conversation-sync-notice').hidden, 'Repairing the affected conversation left a stale history warning');
    const retries = [];
    api.retryHistorySync = async id => { retries.push(id); sync.queueErrors = []; };
    sync.queueErrors = [{ kind: 'history', machine: 'access:local', id: broken.id, key: JSON.stringify(['history', 'access:local', broken.id]), message: 'A pending upload has a missing dependency.' }];
    setThread(healthy); await refreshConversationSync();
    check($('conversation-sync-notice').hidden, 'A queued upload error leaked into another chat');
    setThread(broken); await refreshConversationSync();
    check($('conversation-sync-notice').textContent.includes('missing dependency'), 'The affected chat did not show its upload dependency error');
    $('conversation-sync-status').click();
    await [...$('conversation-sync-notice').querySelectorAll('button')].find(button => button.textContent === 'Retry sync').onclick();
    check(retries.join() === broken.id && $('conversation-sync-notice').hidden && state.active.get(healthy.id) === 'sync-healthy-turn', 'Retry sync targeted the wrong chat or interrupted healthy work');
    const metadataKey = JSON.stringify(['note', accessKey(), broken.id]), metadataRetries = [];
    api.retryConversationSync = async key => { metadataRetries.push(key); sync.queueErrors = []; };
    sync.queueErrors = [{ kind: 'note', machine: accessKey(), id: broken.id, key: metadataKey, message: 'Temporary metadata failure' }];
    await refreshConversationSync();
    await [...$('conversation-sync-notice').querySelectorAll('button')].find(button => button.textContent === 'Retry sync').onclick();
    check(metadataRetries.join() === metadataKey && $('conversation-sync-notice').hidden && $('conversation-sync-status').hidden && state.active.get(healthy.id) === 'sync-healthy-turn', 'Metadata Retry did not target the paused item or disturbed another running chat');
    sync.queueErrors = [{ kind: 'note', machine: 'access:other-machine', id: broken.id, key: JSON.stringify(['note', 'access:other-machine', broken.id]), message: 'Another machine failure' }];
    await refreshConversationSync();
    check($('conversation-sync-notice').hidden && $('conversation-sync-status').hidden, 'A different machine sync status leaked into the selected chat header');
    sync.queueErrors = [];
    sync.historyErrors = [{ id: broken.id, message: 'Missing segment' }]; await refreshConversationSync();
    state.options = { mode: 'ssh', host: 'another-machine' }; updateBusy();
    check($('conversation-sync-notice').hidden, 'A previous connection’s history warning leaked into another connection');
    state.active.delete(healthy.id); state.options = previousOptions; Object.assign(conversationSync, previousSync); resetThread();
    for (const method of methods) api[method] = previousApi[method];
    results.push('sync warnings stay behind a clickable header dot, preserve focused work, retain targeted retries, toggle or close on request, and clear on recovery or conversation changes');
  }

  {
    const methods = ['preferences', 'pins', 'conversationSync', 'draft', 'saveDraft', 'autosaveDraft', 'clearDraft', 'draftIndicators', 'editLock', 'scheduledTask', 'rpc'];
    const previousApi = Object.fromEntries(methods.map(method => [method, api[method]]));
    const before = { options: state.options, connected: state.connected, threads: state.threads, active: new Map(state.active), queues: new Map(state.queues), pinnedIds: new Set(state.pinnedIds), pinnedThreads: new Map(state.pinnedThreads), unread: new Set(state.unread), completions: new Map(state.completions), drafts: { ...drafts, pending: new Map(drafts.pending) }, sync: { ...conversationSync, catalog: conversationSync.catalog }, preferences: { conversationStates: preferences.conversationStates, messagePins: preferences.messagePins, shortcuts: preferences.shortcuts }, projects: projects.data, agent: agents.current };
    resetThread(); state.active.clear(); state.queues.clear(); state.pinnedIds.clear(); state.pinnedThreads.clear();
    state.options = { mode: 'local', localCwd: '/local/editor-project', agents: [{ id: 'codex', name: 'Codex', connected: true, methods: ['thread/revert'] }] }; state.connected = true; projects.data = []; agents.current = 'codex';
    const thread = { id: 'metadata-editor-chat', name: 'Open editor sync', cwd: '/local/editor-project' };
    state.threads = [thread]; drafts.target = null; drafts.suspended = false;
    const saved = new Map(), writes = [], clears = [];
    const key = target => JSON.stringify([target.kind, target.threadId, target.itemId]);
    api.preferences = async () => ({ ...structuredClone(savedPreferences), conversationStates: { [accessKey()]: { unread: [], completions: {} } }, messagePins: {}, shortcuts: [] });
    api.pins = async () => [];
    const sync = { error: null, conflicts: [], catalog: 'open-editors-only' }; conversationSync.catalog = sync.catalog;
    api.conversationSync = async () => structuredClone(sync);
    api.draft = target => structuredClone(saved.get(key(target)) || null);
    let failMessageWrite = false;
    api.saveDraft = (target, patch, expected) => {
      if (failMessageWrite && target.kind === 'edit-message') throw new Error('Disk write failed');
      writes.push({ target: structuredClone(target), patch: structuredClone(patch), expected: structuredClone(expected) });
      saved.set(key(target), { ...saved.get(key(target)), ...structuredClone(patch) });
    };
    api.autosaveDraft = async (...args) => api.saveDraft(...args);
    api.clearDraft = (target, expected) => { clears.push({ target: structuredClone(target), expected: structuredClone(expected) }); saved.delete(key(target)); }; api.draftIndicators = async () => [];
    api.editLock = async (_threadId, token) => token ? undefined : 'synced-editor-lock';
    api.rpc = async method => { throw new Error('Open-editor metadata sync must not execute agent operations: ' + method); };
    setThread(thread);
    const notify = async () => { handleNotification({ method: 'conversations/synced', params: {} }); await settle(); check(!conversationSync.refreshing, 'Open-editor metadata refresh did not settle'); };
    const lastWrite = kind => writes.filter(write => write.target.kind === kind).at(-1);
    const lastClear = kind => clears.filter(clear => clear.target.kind === kind).at(-1);
    const promptItem = { id: 'metadata-editor-prompt', type: 'userMessage', content: [{ type: 'text', text: 'Original message fallback' }] };
    const record = renderItem(promptItem, false, 'metadata-editor-turn');
    const messageTarget = editorTarget('edit-message', thread, 'metadata-editor-turn');
    saved.set(key(messageTarget), { text: 'Saved message local' });
    openMessageEdit(record); $('edited-message').setSelectionRange(3, 3);
    check(!$('edit-message-form').hidden && $('edited-message').value === 'Saved message local', 'The real message editor did not restore its saved draft baseline');
    saved.set(key(messageTarget), { text: 'Remote message sync' }); await notify();
    check($('edited-message').value === 'Remote message sync' && document.activeElement === $('edited-message') && $('edited-message').selectionStart === 3, 'A clean open message editor missed a remote update or lost focus/caret');
    $('edited-message').value = 'Typed after remote'; $('edited-message').dispatchEvent(new Event('input', { bubbles: true }));
    check(!lastWrite('edit-message'), 'Typing wrote the inline draft synchronously');
    await saveMessageEdit(true);
    check(JSON.stringify(lastWrite('edit-message').expected) === JSON.stringify({ text: 'Remote message sync' }), 'Message editing did not pass the last read remote draft as its IPC write precondition');
    let finishEditorSync;
    api.conversationSync = () => new Promise(resolve => { finishEditorSync = resolve; });
    const refreshing = refreshConversationSync();
    $('edited-message').value = 'Concurrent local editor text'; $('edited-message').dispatchEvent(new Event('input', { bubbles: true })); $('edited-message').setSelectionRange(7, 7);
    saved.set(key(messageTarget), { text: 'Late remote editor text' });
    finishEditorSync(structuredClone(sync)); await refreshing;
    await saveMessageEdit(true);
    check($('edited-message').value === 'Concurrent local editor text' && document.activeElement === $('edited-message') && $('edited-message').selectionStart === 7 && JSON.stringify(lastWrite('edit-message').expected) === JSON.stringify({ text: 'Typed after remote' }), 'A deferred sync overwrote concurrent editor typing, moved its caret, or forgot the prior write baseline');
    $('edited-message').value += ' with another edit'; $('edited-message').dispatchEvent(new Event('input', { bubbles: true }));
    await saveMessageEdit(true);
    check(JSON.stringify(lastWrite('edit-message').expected) === JSON.stringify({ text: 'Concurrent local editor text' }), 'Editing an unseen newer remote draft used that remote text instead of the last displayed local baseline');
    const previousAutosave = api.autosaveDraft;
    let finishAutosave;
    api.autosaveDraft = (...args) => {
      api.saveDraft(...args);
      return new Promise(resolve => { finishAutosave = resolve; });
    };
    $('edited-message').value = 'Locally saved edit'; $('edited-message').dispatchEvent(new Event('input', { bubbles: true }));
    const autosaving = saveMessageEdit(true);
    const overlappingRefresh = refreshConversationSync();
    finishAutosave(); await autosaving;
    saved.set(key(messageTarget), { text: 'Newer peer draft' });
    finishEditorSync(structuredClone(sync)); await overlappingRefresh;
    check($('edited-message').value === 'Newer peer draft', 'A completed inline autosave hid a newer synced draft');
    api.autosaveDraft = previousAutosave;
    api.conversationSync = async () => structuredClone(sync);
    saved.delete(key(messageTarget)); await notify();
    check($('edited-message').value === 'Original message fallback' && document.activeElement === $('edited-message'), 'Clearing a synced message draft did not reset an open clean editor to its original message');
    $('edited-message').value = 'After the remote clear'; $('edited-message').dispatchEvent(new Event('input', { bubbles: true }));
    await saveMessageEdit(true);
    check(JSON.stringify(lastWrite('edit-message').expected) === JSON.stringify({ text: null }), 'An editor recreated after a remote clear used fallback text as if it were a saved draft');
    saved.set(key(messageTarget), { text: 'Unseen remote message before cancellation' });
    $('cancel-message-edit').click(); await settle();
    check($('edit-message-form').hidden && JSON.stringify(lastClear('edit-message').expected) === JSON.stringify({ text: 'After the remote clear' }) && !saved.has(key(messageTarget)), 'Cancelling a stale message editor did not clear against its visible baseline');

    openMessageEdit(record);
    failMessageWrite = true;
    const failedText = 'Unsaved edit survives failed writes';
    $('edited-message').value = failedText; $('edited-message').dispatchEvent(new Event('input', { bubbles: true }));
    await saveMessageEdit(true);
    check($('edit-message-draft-status').textContent.includes('Disk write failed') && !$('edit-message-draft-status').hidden, 'A failed inline draft write did not show its status');
    resetThread(); setThread(thread);
    const rebuilt = renderItem(promptItem, false, 'metadata-editor-turn');
    openMessageEdit(rebuilt);
    saved.set(key(messageTarget), { text: 'Remote text while local storage is unavailable' }); await notify();
    check($('edited-message').value === failedText && !$('edit-message-draft-status').hidden, 'Navigation or sync replaced an unwritten edit');
    failMessageWrite = false;
    $('edited-message').dispatchEvent(new Event('input', { bubbles: true }));
    await saveMessageEdit(true);
    check($('edit-message-draft-status').hidden && lastWrite('edit-message').patch.text === failedText && lastWrite('edit-message').expected.text === null,
      'The next successful save did not persist the retained text against its last read baseline');
    failMessageWrite = true;
    $('edited-message').value = 'Discard this failed edit'; $('edited-message').dispatchEvent(new Event('input', { bubbles: true }));
    $('cancel-message-edit').click(); openMessageEdit(rebuilt);
    check($('edited-message').value === 'Original message fallback' && $('edit-message-draft-status').hidden, 'Cancel left an old failed edit in memory');
    $('cancel-message-edit').click(); failMessageWrite = false;

    const message = { draftId: 'metadata-queued-editor', text: 'Original queued fallback', images: [], input: [{ type: 'text', text: 'Original queued fallback' }] };
    const queue = { key: queueKey(thread.id), machine: accessKey(), thread, paused: true, messages: [message] }; state.queues.set(queue.key, queue);
    const queueTarget = editorTarget('edit-queue', thread, message.draftId); saved.set(key(queueTarget), { text: 'Saved queued local' });
    editQueuedMessage(queue, message); $('queued-text').setSelectionRange(4, 4);
    saved.set(key(queueTarget), { text: 'Remote queued editor' }); await notify();
    check($('queued-text').value === 'Remote queued editor' && document.activeElement === $('queued-text') && $('queued-text').selectionStart === 4 && queue.messages[0] === message, 'A clean queued editor missed remote changes, lost focus/caret, or changed the actual queued message');
    $('queued-text').value = 'Typed queued edit'; $('queued-text').dispatchEvent(new Event('input', { bubbles: true }));
    check(JSON.stringify(lastWrite('edit-queue').expected) === JSON.stringify({ text: 'Remote queued editor' }), 'The queued editor omitted the saved remote draft precondition');
    saved.delete(key(queueTarget)); await notify();
    check($('queued-text').value === message.text, 'A cleared remote queued draft did not restore its queued message fallback');
    $('queued-text').value = 'Final queued local draft'; $('queued-text').dispatchEvent(new Event('input', { bubbles: true }));
    saved.set(key(queueTarget), { text: 'Unseen remote queue draft before cancellation' });
    $('cancel-queue-edit').click(); await settle();
    check(!$('edit-queue-dialog').open && JSON.stringify(lastClear('edit-queue').expected) === JSON.stringify({ text: 'Final queued local draft' }), 'Cancelling a stale queued editor used the latest stored remote draft instead of its visible baseline');
    state.queues.delete(queue.key);
    const task = { id: 'metadata-scheduled-editor', threadId: thread.id, cwd: thread.cwd, machine: accessKey(), status: 'pending', prompt: 'Original scheduled fallback', message: { text: 'Original scheduled fallback', images: [], input: [{ type: 'text', text: 'Original scheduled fallback' }] }, runAt: new Date(Date.now() + 86400000).toISOString() };
    api.scheduledTask = async () => structuredClone(task);
    const scheduleTarget = editorTarget('edit-schedule', thread, task.id);
    saved.set(key(scheduleTarget), { text: 'Saved scheduled local', runAt: '2026-11-20T10:30' });
    await openScheduledEdit(task); $('scheduled-text').setSelectionRange(5, 5);
    check($('edit-schedule-dialog').open && $('scheduled-time').value === '2026-11-20T10:30', 'The real scheduled editor did not restore its saved date baseline');
    saved.set(key(scheduleTarget), { text: 'Remote scheduled draft', runAt: '2026-11-21T11:45' }); await notify();
    check($('scheduled-text').value === 'Remote scheduled draft' && $('scheduled-time').value === '2026-11-21T11:45' && document.activeElement === $('scheduled-text') && $('scheduled-text').selectionStart === 5, 'A clean scheduled editor did not update both remote text/date while preserving text focus/caret');
    $('scheduled-time').value = '2026-11-22T12:50'; $('scheduled-time').dispatchEvent(new Event('input', { bubbles: true }));
    check(JSON.stringify(lastWrite('edit-schedule').expected) === JSON.stringify({ text: 'Remote scheduled draft', runAt: '2026-11-21T11:45' }) && lastWrite('edit-schedule').patch.runAt === '2026-11-22T12:50', 'Editing a schedule date omitted its last read text/date precondition');
    $('scheduled-text').value = 'After changing the date'; $('scheduled-text').dispatchEvent(new Event('input', { bubbles: true }));
    check(JSON.stringify(lastWrite('edit-schedule').expected) === JSON.stringify({ text: 'Remote scheduled draft', runAt: '2026-11-22T12:50' }), 'Scheduled text editing did not advance its baseline after saving a date change');
    saved.delete(key(scheduleTarget)); await notify();
    check($('scheduled-text').value === task.message.text && $('scheduled-time').value === schedules.editing.time, 'Clearing a synced scheduled draft did not restore its original text and date');
    $('scheduled-text').value = 'Recreated scheduled draft'; $('scheduled-text').dispatchEvent(new Event('input', { bubbles: true }));
    check(JSON.stringify(lastWrite('edit-schedule').expected) === JSON.stringify({ text: null, runAt: null }), 'A cleared scheduled draft did not use an empty text/date write precondition');
    const visibleScheduleTime = $('scheduled-time').value;
    saved.set(key(scheduleTarget), { text: 'Unseen remote scheduled draft before cancellation', runAt: '2026-11-30T21:15' });
    $('cancel-schedule-edit').click(); await settle();
    check(!$('edit-schedule-dialog').open && JSON.stringify(lastClear('edit-schedule').expected) === JSON.stringify({ text: 'Recreated scheduled draft', runAt: visibleScheduleTime }), 'Cancelling a stale schedule editor omitted its visible text/date baseline');
    resetThread();
    for (const method of methods) { if (previousApi[method] === undefined) delete api[method]; else api[method] = previousApi[method]; }
    state.options = before.options; state.connected = before.connected; state.threads = before.threads; state.active = before.active; state.queues = before.queues; state.pinnedIds = before.pinnedIds; state.pinnedThreads = before.pinnedThreads; state.unread = before.unread; state.completions = before.completions;
    Object.assign(drafts, before.drafts); Object.assign(conversationSync, before.sync); Object.assign(preferences, before.preferences); projects.data = before.projects; agents.current = before.agent;
    state.messageEdit = null; state.queueEdit = null; schedules.editing = null; $('conversation-sync-notice').hidden = true; $('error').hidden = true;
  }
  results.push('open message, queue and schedule editors refresh clean remote drafts without losing focus/caret, preserve concurrent typing, restore cleared fallbacks, and save or cancel against the last-read text/date baseline');
  {
    const methods = ['preferences', 'pins', 'conversationSync', 'requestConversation', 'cancelConversationRequest', 'draft', 'saveDraft', 'rpc', 'connect', 'disconnect'];
    const previousApi = Object.fromEntries(methods.map(method => [method, api[method]]));
    const before = { options: state.options, connected: state.connected, threads: state.threads, models: state.models, active: new Map(state.active), owned: new Set(state.owned), queues: new Map(state.queues), pinnedIds: new Set(state.pinnedIds), pinnedThreads: new Map(state.pinnedThreads), drafts: { ...drafts, pending: new Map(drafts.pending) }, sync: { ...conversationSync, ownership: new Map(conversationSync.ownership), requesting: conversationSync.requesting }, preferences: { conversationStates: preferences.conversationStates, messagePins: preferences.messagePins, shortcuts: preferences.shortcuts }, projects: projects.data, agent: agents.current };
    resetThread(); state.active.clear(); state.owned.clear(); state.queues.clear(); state.pinnedIds.clear(); state.pinnedThreads.clear(); drafts.target = null; drafts.suspended = false;
    const options = { mode: 'local', localCwd: '/local/ownership-project', agents: [{ id: 'codex', name: 'Codex', connected: true, methods: ['thread/read', 'thread/turns/list', 'thread/revert', 'turn/start', 'turn/interrupt'] }, { id: 'zcode', name: 'ZCode', connected: true, methods: ['turn/start'] }] };
    const thread = { id: 'ownership-chat', name: 'Owned conversation', cwd: '/local/ownership-project' };
    state.options = options; state.connected = true; state.threads = [thread]; state.models = []; projects.data = []; agents.current = 'codex';
    const foreign = { id: thread.id, name: 'Other Mac', owned: false, requested: false, waiting: false, busy: true };
    const sync = { historyEnabled: true, ownership: [foreign], error: null, conflicts: [], catalog: 'ownership-only' }; conversationSync.catalog = sync.catalog;
    let connects = 0, disconnects = 0, refreshes = 0;
    let holdHistory = false, releaseHistory, latestReply = 'Final peer reply after ownership handoff';
    const requests = [], calls = [];
    api.preferences = async () => ({ ...structuredClone(savedPreferences), conversationStates: { [accessKey()]: { unread: [], completions: {} } }, messagePins: {}, shortcuts: [{ id: 'ownership-fill', label: 'Add context', mode: 'fill', prompt: 'Added context' }] });
    api.pins = async () => [];
    api.conversationSync = async () => { refreshes++; return structuredClone(sync); };
    api.draft = () => ({ ...composerSnapshot(), images: [] }); api.saveDraft = () => {};
    api.rpc = async (method, params) => {
      calls.push({ method, params: structuredClone(params) });
      if (method === 'thread/read') return { thread };
      if (method === 'thread/turns/list') {
        const history = { data: [{ id: 'ownership-original-turn', status: 'completed', items: [{ id: 'ownership-question', type: 'userMessage', content: [{ type: 'text', text: 'Original request' }] }, { id: 'ownership-final-reply', type: 'agentMessage', text: latestReply }] }], nextCursor: null };
        return holdHistory ? new Promise(resolve => { releaseHistory = () => resolve(history); }) : history;
      }
      if (method !== 'turn/interrupt') throw new Error('Ownership UI must not execute ' + method);
      return {};
    };
    api.connect = async () => { connects++; throw new Error('Ownership must not reconnect agents'); };
    api.disconnect = async () => { disconnects++; throw new Error('Ownership must not disconnect agents'); };
    renderModels(); setThread(thread); state.owned.add(thread.id); state.active.set('ownership-other-chat', 'keep-running-other-turn');
    let question = renderItem({ id: 'ownership-question', type: 'userMessage', content: [{ type: 'text', text: 'Original request' }] }, false, 'ownership-original-turn');
    $('prompt').value = 'Keep this ownership draft'; $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
    const notify = async () => { handleNotification({ method: 'conversations/synced', params: {} }); await settle(); check(!conversationSync.refreshing, 'Ownership metadata did not settle'); };
    const intact = () => state.options === options && state.thread === thread && state.active.get('ownership-other-chat') === 'keep-running-other-turn' && !connects && !disconnects;
    await notify();
    check(conversationReadOnly() && !$('conversation-ownership').hidden && $('conversation-owner').textContent.includes('Other Mac') && $('send').disabled && question.label.querySelector('.edit-message').disabled && !$('prompt').disabled && !$('prompt').readOnly && state.owned.has(thread.id), 'Foreign ownership failed to gate native-writable send/edit actions or prevented draft typing');
    await runShortcut({ mode: 'fill', prompt: 'Added context' });
    check($('prompt').value === 'Keep this ownership draft\nAdded context' && !shortcutUnavailable({ mode: 'fill' }) && intact(), 'A foreign-owner conversation could not keep typing or use fill shortcuts');
    const draft = $('prompt').value;
    await send({ preventDefault() {} });
    check(calls.length === 0 && $('prompt').value === draft && !state.queues.get(queueKey(thread.id))?.messages.length && intact(), 'Enter bypassed ownership protection, submitted/queued a message, or lost its typed draft');
    let releaseRequest;
    api.requestConversation = id => { requests.push(id); return new Promise(resolve => { releaseRequest = resolve; }); };
    const requesting = $('take-conversation').onclick(), repeated = $('take-conversation').onclick();
    check(requests.join() === thread.id && $('take-conversation').disabled && $('prompt').value === draft && intact(), 'Repeated ownership clicks sent multiple requests or changed active work');
    sync.ownership = [{ ...foreign, requested: true, waiting: true }]; releaseRequest(); await Promise.all([requesting, repeated]);
    check($('take-conversation').disabled && $('take-conversation').textContent === 'Transfer requested' && $('conversation-owner').textContent.includes('Waiting for Other Mac') && $('send').disabled && $('prompt').value === draft && intact(), 'A transfer request did not remain visibly pending while preserving drafts and other active chats');
    const cancellations = []; let releaseCancel;
    api.cancelConversationRequest = id => { cancellations.push(id); return new Promise(resolve => { releaseCancel = resolve; }); };
    check(!$('cancel-conversation-request').hidden && !$('cancel-conversation-request').disabled, 'A pending requester has no Cancel transfer action');
    const cancelling = $('cancel-conversation-request').onclick(), duplicateCancel = $('cancel-conversation-request').onclick();
    check(cancellations.join() === thread.id && $('cancel-conversation-request').disabled, 'Repeated cancellation clicks bypassed the pending request guard');
    sync.ownership = [foreign]; releaseCancel(); await Promise.all([cancelling, duplicateCancel]);
    check($('cancel-conversation-request').hidden && !$('take-conversation').disabled && conversationReadOnly() && $('prompt').value === draft && !calls.length && intact(), 'Cancelling a transfer changed ownership, ran inference, or lost the draft');
    sync.enabled = true; sync.historyEnabled = false; state.connected = false;
    sync.ownership = [{ ...foreign, requested: true, waiting: true }]; await notify();
    check(!$('cancel-conversation-request').hidden && !$('cancel-conversation-request').disabled && $('send').disabled, 'A disconnected local agent hid server-only transfer cancellation or enabled sends');
    api.cancelConversationRequest = async id => { cancellations.push(id); sync.ownership = [foreign]; };
    await $('cancel-conversation-request').onclick();
    check($('cancel-conversation-request').hidden && $('send').disabled && $('prompt').value === draft, 'Offline cancellation changed the draft or enabled inference');
    state.connected = true; sync.historyEnabled = true;
    sync.ownership = [{ ...foreign, requested: true, waiting: true }]; await notify();
    api.cancelConversationRequest = async () => { throw new Error('Cancellation rejected by server'); };
    await $('cancel-conversation-request').onclick();
    check(!$('cancel-conversation-request').hidden && !$('cancel-conversation-request').disabled && $('error-text').textContent.includes('Cancellation rejected') && conversationReadOnly() && intact(), 'Failed cancellation lost the pending request or bypassed the server');
    $('error').hidden = true;
    sync.ownership = [{ ...foreign, requested: true, waiting: true, busy: false }]; await notify();
    check($('send').disabled && conversationReadOnly(), 'Native completion alone enabled sending before history upload and ownership handoff');
    sync.ownership = [{ ...foreign, owned: true, requested: false, waiting: false, busy: false }]; holdHistory = true;
    const handingOff = refreshConversationSync(); await settle();
    check(Boolean(releaseHistory) && state.loading && $('send').disabled && $('prompt').value === draft && calls.filter(call => call.method === 'thread/read').length === 1 && calls.filter(call => call.method === 'thread/turns/list').length === 1 && state.active.get('ownership-other-chat') === 'keep-running-other-turn', 'Ownership handoff enabled sending before reopening final synced history, repeated the history read, or disturbed drafts/other active chats: ' + JSON.stringify({ started: Boolean(releaseHistory), loading: state.loading, disabled: $('send').disabled, draftKept: $('prompt').value === draft, calls: calls.map(call => call.method) }));
    check(calls.find(call => call.method === 'thread/read').params.refreshSyncedHistory === true && !Object.hasOwn(calls.find(call => call.method === 'thread/turns/list').params, 'refreshSyncedHistory'), 'Ownership handoff did not explicitly refresh history or leaked its refresh flag into pagination');
    holdHistory = false; releaseHistory(); await handingOff; question = state.items.get('ownership-question');
    check(!conversationReadOnly() && $('conversation-ownership').hidden && !$('send').disabled && !question.label.querySelector('.edit-message').disabled && $('prompt').value === draft && intact(), 'Completed ownership handoff failed to enable send/edit or changed the typed draft');
    sync.ownership = [{ ...foreign, owned: true, requested: false, waiting: false, syncPending: true }]; await notify();
    const syncDot = $('conversation-sync-status');
    check($('conversation-ownership').hidden && !syncDot.hidden && syncDot.dataset.status === 'pending' && syncDot.getAttribute('aria-label') === 'History upload pending' && !syncDot.hasAttribute('title') && syncDot.nextElementSibling === $('mark-finished') && syncDot.getBoundingClientRect().height <= 10, 'Background upload added a compose row or missed the compact indicator left of Mark finished');
    syncDot.onpointerenter();
    check($('conversation-sync-tooltip').matches(':popover-open') && $('conversation-sync-tooltip').textContent === 'History upload pending', 'Hovering the yellow dot did not immediately show pending status');
    const dotBounds = syncDot.getBoundingClientRect(), finishedBounds = $('mark-finished').getBoundingClientRect();
    check(Math.abs(dotBounds.y + dotBounds.height / 2 - finishedBounds.y - finishedBounds.height / 2) < 1, 'Header sync indicator was not vertically centered beside Mark finished');
    sync.ownership = [{ ...foreign, owned: true, requested: false, waiting: false }]; await notify();
    check(syncDot.hidden && !$('conversation-sync-tooltip').matches(':popover-open'), 'The sync indicator or hover tooltip stayed visible after this chat finished uploading');
    check(state.items.get('ownership-final-reply')?.body.textContent.includes('Final peer reply after ownership handoff'), 'Ownership handoff left the old read-only snapshot visible instead of the final peer reply');
    await notify();
    check(calls.filter(call => call.method === 'thread/read').length === 1 && calls.filter(call => call.method === 'thread/turns/list').length === 1, 'Unchanged owned metadata repeatedly reloaded conversation history');
    const displayedReply = state.items.get('ownership-final-reply'), beforeManualReads = calls.length;
    setTimelineFollowing(false, displayedReply.element);
    latestReply = 'New completed peer reply received while reading'; sync.ownership = [{ ...foreign, busy: false, updatesAvailable: true }]; await notify();
    check(!$('conversation-ownership').hidden && !$('load-synced-history').hidden && !$('load-synced-history').disabled && calls.length === beforeManualReads && state.items.get('ownership-final-reply') === displayedReply && !timelineView.following && timelineView.reading === displayedReply.element && $('prompt').value === draft && intact(), 'Incoming remote history silently reloaded a reader’s view instead of offering explicit loading');
    await $('load-synced-history').onclick();
    check(calls.length === beforeManualReads + 2 && calls.at(-2).method === 'thread/read' && calls.at(-1).method === 'thread/turns/list' && state.items.get('ownership-final-reply')?.body.textContent.includes(latestReply) && $('prompt').value === draft && conversationReadOnly() && $('send').disabled && intact(), 'Explicit history loading failed to refresh the viewed snapshot, made it writable, sent a message, or disrupted drafts/other work');
    check(calls.at(-2).params.refreshSyncedHistory === true, 'Load latest messages used the cached local history path');
    const beforeLocalOpen = calls.length; await openThread(thread);
    check(calls.length === beforeLocalOpen + 2 && !Object.hasOwn(calls[beforeLocalOpen].params, 'refreshSyncedHistory'), 'Opening a local conversation unnecessarily forced a sync refresh');
    sync.ownership = [{ ...foreign, owned: true, requested: true, waiting: false, busy: true }]; state.active.set(thread.id, 'ownership-running-turn');
    $('prompt').value = ''; $('prompt').dispatchEvent(new Event('input', { bubbles: true })); await notify();
    check(conversationReadOnly() && !$('conversation-ownership').hidden && $('conversation-owner').textContent.includes('Transfer requested') && $('take-conversation').hidden && $('send').textContent === '■' && !$('send').disabled, 'An owned source with a requested transfer lost its Stop action or failed to explain the pending handoff');
    await $('send').onclick({ preventDefault() {} });
    const interrupt = calls.filter(call => call.method === 'turn/interrupt');
    check(interrupt.length === 1 && interrupt[0].params.threadId === thread.id && calls.every(call => ['thread/read', 'thread/turns/list', 'turn/interrupt'].includes(call.method)) && state.active.get('ownership-other-chat') === 'keep-running-other-turn', 'Stopping a pending-transfer source sent a new message or interrupted another chat');
    $('prompt').value = 'Do not send during handoff'; $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
    await send({ preventDefault() {} });
    check($('send').disabled && calls.filter(call => call.method === 'turn/interrupt').length === 1 && calls.every(call => ['thread/read', 'thread/turns/list', 'turn/interrupt'].includes(call.method)) && !state.queues.get(queueKey(thread.id))?.messages.length && $('prompt').value === 'Do not send during handoff', 'Requested source ownership allowed a new send or app-owned queue entry');
    state.active.delete(thread.id); sync.historyEnabled = false; sync.ownership = [foreign]; await notify();
    check(!conversationReadOnly() && $('conversation-ownership').hidden && !$('send').disabled, 'Disabled history sharing kept stale ownership restrictions');
    sync.historyEnabled = true; await notify();
    state.options = { ...options, mode: 'ssh', host: 'remote-agent', port: 22 }; updateBusy();
    check(!conversationReadOnly() && $('conversation-ownership').hidden && !$('send').disabled, 'Local history ownership incorrectly disabled an SSH conversation');
    state.options = options;
    const zcode = { id: 'agent:zcode:thread:ownership-chat', provider: 'zcode', name: 'ZCode ownership is native', cwd: '/local/ownership-project' };
    conversationSync.ownership.set(zcode.id, { ...foreign, id: zcode.id }); setThread(zcode); updateBusy();
    check(!conversationReadOnly() && $('conversation-ownership').hidden && !$('send').disabled, 'Codex conversation ownership incorrectly gated a ZCode conversation');
    setThread(thread); $('prompt').value = 'Retain the request-error draft'; $('prompt').dispatchEvent(new Event('input', { bubbles: true })); sync.ownership = [foreign]; await notify(); $('error').hidden = true;
    api.requestConversation = async id => { requests.push(id); throw new Error('Transfer request failed'); };
    await $('take-conversation').onclick();
    check(!$('error').hidden && $('error-text').textContent.includes('Transfer request failed') && !$('take-conversation').disabled && $('prompt').value === 'Retain the request-error draft' && intact(), 'An ownership request error vanished, locked the button, or changed the draft/other active work');
    sync.ownership = [{ ...foreign, requested: true, waiting: true }]; await notify();
    api.cancelConversationRequest = () => new Promise(resolve => { releaseCancel = resolve; });
    const staleCancel = $('cancel-conversation-request').onclick(), beforeCancelRefresh = refreshes;
    state.options = { ...options, host: 'another-machine', mode: 'ssh' }; releaseCancel(); await staleCancel;
    check(refreshes === beforeCancelRefresh, 'A stale transfer cancellation refreshed the old machine metadata');
    state.options = options; sync.ownership = [foreign]; await notify();
    let finishStale;
    api.requestConversation = id => { requests.push(id); return new Promise(resolve => { finishStale = resolve; }); };
    $('error').hidden = true; const stale = $('take-conversation').onclick(), beforeStaleRefresh = refreshes;
    state.options = { ...options, mode: 'ssh', host: 'new-machine', port: 22 }; conversationSync.historyEnabled = false; conversationSync.ownership.clear();
    setThread({ id: 'ownership-new-machine-chat', name: 'New machine chat', cwd: '/srv' }); $('prompt').value = 'New machine draft';
    finishStale(); await stale;
    check(refreshes === beforeStaleRefresh && !conversationSync.ownership.size && $('conversation-ownership').hidden && $('prompt').value === 'New machine draft' && $('error').hidden && state.active.get('ownership-other-chat') === 'keep-running-other-turn' && !connects && !disconnects, 'A stale ownership reply refreshed old metadata or changed the new machine conversation');
    resetThread();
    for (const method of methods) { if (previousApi[method] === undefined) delete api[method]; else api[method] = previousApi[method]; }
    state.options = before.options; state.connected = before.connected; state.threads = before.threads; state.models = before.models; state.active = before.active; state.owned = before.owned; state.queues = before.queues; state.pinnedIds = before.pinnedIds; state.pinnedThreads = before.pinnedThreads;
    Object.assign(drafts, before.drafts); Object.assign(conversationSync, before.sync); Object.assign(preferences, before.preferences); projects.data = before.projects; agents.current = before.agent; $('conversation-ownership').hidden = true; $('error').hidden = true;
  }
  results.push('conversation ownership preserves drafts, gates foreign sends, reloads final handoff history once, offers later peer updates on demand, retains source Stop, and isolates disabled sharing/SSH/ZCode/errors/stale replies');
  {
    resetThread(); state.options = { mode: 'local' }; state.connected = true;
    const a = { id: 'note-a', name: 'First note chat', cwd: '/tmp', status: { type: 'idle' } }, b = { ...a, id: 'note-b', name: 'Second note chat' };
    state.threads = [a, b]; setThread(a);
    const beforeRpc = api.rpc; let noteRpc = 0; api.rpc = async () => { noteRpc++; return { data: [] }; };
    check($('conversation-note').textContent === 'Add note' && !$('conversation-note').hidden, 'Existing conversation did not offer Add note');
    $('conversation-note').onclick(); $('note-text').value = 'Remember <img src=x onerror=alert(1)>\nSecond line';
    const newline = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }); $('note-text').dispatchEvent(newline);
    check(!newline.defaultPrevented && $('note-dialog').open, 'Shift+Enter saved the note instead of allowing a newline');
    $('note-text').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await settle();
    check(!$('note-dialog').open && $('conversation-note').textContent.includes('<img') && !$('conversation-note').querySelector('img'), 'Note Enter save failed or rendered note HTML');
    $('conversation-note').onclick(); $('note-text').value = 'Changed original note'; setThread(b);
    await $('note-form').onsubmit({ preventDefault() {} }); await settle();
    check(preferences.conversationNotes[accessKey()][a.id] === 'Changed original note' && !preferences.conversationNotes[accessKey()][b.id] && $('conversation-note').textContent === 'Add note', 'Saving a note after switching chats modified the new selection');
    setThread(a); $('conversation-note').onclick(); $('note-text').value = 'Unsaved note'; $('cancel-note').onclick(); await settle();
    check($('conversation-note').textContent === 'Changed original note', 'Cancel saved a note');
    $('conversation-note').onclick(); const previousSave = api.savePreferences; api.savePreferences = async () => { throw new Error('Note save failed'); }; $('note-text').value = 'Retain typed note';
    await $('note-form').onsubmit({ preventDefault() {} });
    check($('note-dialog').open && $('note-text').value === 'Retain typed note' && $('note-error').textContent === 'Note save failed', 'Failed note save discarded the editor or hid its error');
    api.savePreferences = previousSave; await $('delete-note').onclick(); await settle();
    check($('conversation-note').textContent === 'Add note' && !preferences.conversationNotes[accessKey()][a.id], 'Deleting the note did not remove it');
    check(!noteRpc && state.threads[0].id === a.id && state.threads[1].id === b.id, 'Editing notes invoked the coding agent or reordered conversations');
    resetThread(); check($('conversation-note').hidden, 'A new conversation displayed another chat’s note'); api.rpc = beforeRpc;
  }
  results.push('conversation notes save with Enter, keep Shift+Enter newlines, display plain text, preserve target chats across navigation, cancel/delete safely, retain failed edits, and never invoke agents or reorder chats');
  api.rpc = originalRpc; state.threads = [branchSource]; await openThread(branchSource); connectionLabels(); status(connectedStatus());
  projects.data = [{ id: branchSource.projectId, name: 'Rapidcode', roots: [{ path: branchSource.cwd }] }];
  await expandProject(projects.data[0], false);
  showThreadMenu(branchSource, 160, 180);
  return results;
}

async function checkZCodeReview() {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  api.saveConversationState = () => {};
  api.saveQueue = async () => {};
  state.connected = true;
  const model = 'agent:zcode:model:fixture';
  const zcode = { id: 'zcode', name: 'ZCode', connected: true, methods: ['skills/list', 'review/start', 'turn/start', 'turn/steer', 'thread/read', 'thread/turns/list', 'thread/edit', 'queue/delete'] };
  state.options = { mode: 'local', machine: 'access:local', localCwd: '/tmp', agents: [zcode] };
  state.models = [{ model, provider: 'zcode', displayName: 'Test model' }];
  const thread = { id: 'agent:zcode:thread:skill-selection', provider: 'zcode', cwd: '/tmp', model };
  renderModels(); setThread(thread); state.owned.add(thread.id);
  const skills = [{ name: 'scout', path: '/workspace/scout skill/SKILL.md' }, { name: 'scout', path: '/home/scout/SKILL.md' }];
  const compact = { type: 'contextCompaction', id: 'agent:zcode:item:compact', origin: 'manual', status: 'inProgress' };
  const compactTurn = { id: 'agent:zcode:turn:finished', status: 'completed', items: [compact] };
  const calls = [];
  api.rpc = async (method, params) => {
    calls.push({ method, params });
    if (method === 'skills/list') return { data: [{ skills }] };
    if (method === 'turn/start' || method === 'review/start') return { turn: { id: 'agent:zcode:turn:checked', status: 'completed' } };
    if (method === 'turn/steer') return { turn: { id: 'agent:zcode:turn:follow-up', status: 'inProgress' } };
    if (method === 'thread/read') return { thread: { ...thread, historyMode: 'paginated', compacting: true } };
    if (method === 'thread/turns/list') return { data: [compactTurn], nextCursor: null, receivedSequence: 0 };
    return { data: [] };
  };
  slash.cwd = null; slash.dismissed = null;
  $('prompt').value = '/scout'; $('prompt').oninput(); await new Promise(resolve => setTimeout(resolve, 0));
  check(slash.matches.length === 2 && $('slash-menu').textContent.includes(skills[0].path), 'Same-name ZCode skills are indistinguishable in the picker');
  await chooseSlash(slash.matches[0]);
  $('prompt').value += 'Check this'; await send();
  const sent = calls.find(call => call.method === 'turn/start');
  check(sent?.params.input[0].text === `[$scout](<${skills[0].path}>) Check this`, 'Selecting the workspace skill lost its exact path');
  const edited = skillInputs('$scout Check again', skills, thread.cwd, [skills[0]]);
  check(edited.length === 1 && edited[0].path === skills[0].path, 'Editing replaced the original skill with the other same-name skill');
  const editText = `[$scout](<${skills[0].path}>)—check this`;
  const displayedText = '$scout—check this';
  const editable = renderItem({ id: 'agent:zcode:item:editable', type: 'userMessage', canEdit: true, editText, content: [{ type: 'text', text: displayedText }] }, false, 'agent:zcode:turn:checked');
  const readDraft = api.draft, writeDraft = api.saveDraft;
  let syncedText = displayedText, editWrite;
  api.draft = target => target.kind === 'edit-message' ? { text: syncedText } : null;
  api.saveDraft = (_target, draft, expected) => { editWrite = { draft, expected }; };
  openMessageEdit(editable);
  check($('edited-message').value === editText, 'Reopening an older editor draft lost a punctuated skill link');
  saveMessageEdit();
  check(!editWrite, 'Restoring an unchanged skill link wrote back the draft');
  syncedText = editText + ' with new context';
  refreshEditorDrafts(new Map(editorDrafts));
  check($('edited-message').value === syncedText, 'Restoring a skill link blocked a newer synced draft');
  syncedText = displayedText;
  refreshEditorDrafts(new Map(editorDrafts));
  check($('edited-message').value === editText, 'A synced legacy draft lost its skill link');
  $('edited-message').value = editText + ' and verify';
  saveMessageEdit();
  check(editWrite?.expected.text === displayedText && editWrite.draft.text === $('edited-message').value, 'Saving a restored draft used the displayed link for the disk conflict check');
  closeMessageEdit();
  api.draft = readDraft; api.saveDraft = writeDraft;
  await executeSlash('/review');
  check(calls.some(call => call.method === 'review/start' && call.params.model === model) && !calls.some(call => call.method === 'thread/settings/update'), 'ZCode review skipped its guarded review entry point');
  state.finished.add(compactTurn.id);
  const event = { threadId: thread.id, turnId: compactTurn.id, item: compact };
  handleNotification({ method: 'item/started', params: event });
  check(compacting.has(thread.id), 'ZCode manual compaction was hidden by the previous completed turn');
  await openThread(thread, true, true);
  check(compacting.has(thread.id) && !state.active.has(thread.id), 'Reopening a ZCode chat lost manual compaction or marked the previous turn active');
  handleNotification({ method: 'item/completed', params: { ...event, item: { ...compact, status: 'completed' } } });
  check(!compacting.has(thread.id), 'ZCode compaction status stayed active after completion');
  state.active.set(thread.id, 'agent:zcode:turn:active');
  state.owned.add(thread.id);
  $('prompt').value = 'Wait for the current turn'; await send();
  $('prompt').value = 'Guide the current run'; await send();
  const queue = state.queues.get(queueKey(thread.id));
  const steer = [...$('queued-messages').children[1].querySelectorAll('button')].find(button => button.textContent === 'Steer');
  check(steer && !steer.disabled, 'ZCode did not offer Steer on its queued follow-up');
  const saveQueue = api.saveQueue;
  api.saveQueue = async () => {
    state.active.delete(thread.id);
    api.saveQueue = saveQueue;
  };
  const beforeSteer = calls.length;
  await steer.onclick();
  const steered = calls.slice(beforeSteer).filter(call => ['turn/start', 'turn/steer'].includes(call.method));
  check(steered.length === 1 && steered[0].method === 'turn/steer' && steered[0].params.threadId === thread.id
    && steered[0].params.expectedTurnId === undefined && steered[0].params.input[0].text === 'Guide the current run', 'ZCode Steer lost the selected follow-up when the original turn finished');
  check(state.active.get(thread.id) === 'agent:zcode:turn:follow-up' && queue.messages.length === 1 && queue.messages[0].text === 'Wait for the current turn', 'ZCode Steer sent the older queued message or lost the new follow-up turn');
  state.active.delete(thread.id);
  await flushQueue(thread.id);
  check(!queue.messages.length && calls.some(call => call.method === 'turn/start' && call.params.input[0].text === 'Wait for the current turn'), 'The queued ZCode follow-up did not send after the turn');

  const text = 'Guide that ZCode keeps paused';
  const queueItemId = 'paused-guide';
  const updateNativeQueue = items => handleNotification({ provider: 'zcode', method: 'provider/queue/updated', params: { threadId: thread.id, queue: { items, autoDrain: false } } });
  api.rpc = async (method, params) => {
    if (method === 'turn/steer') {
      updateNativeQueue([{ queueItemId, text }]);
      return { turn: { id: queueItemId, status: 'queued' } };
    }
    if (method === 'queue/delete' && params.queueItemId === queueItemId) updateNativeQueue([]);
    return {};
  };
  state.active.set(thread.id, 'agent:zcode:turn:active');
  $('prompt').value = text; await send();
  const pausedSteer = [...$('queued-messages').querySelectorAll('button')].find(button => button.textContent === 'Steer');
  await pausedSteer.onclick();
  const nativeRow = $('queued-messages').querySelector('.native-queued-message');
  const hasChatBubble = () => $('messages').textContent.includes(text);
  check(nativeRow?.textContent.includes(text) && !queue.messages.length && !hasChatBubble(), 'A paused ZCode guide also appeared as sent in the chat');
  await nativeRow.querySelector('[aria-label="Remove queued message from ZCode"]').onclick();
  check(!nativeRow.isConnected && !hasChatBubble(), 'Canceling a paused ZCode guide left it in the chat');
}

async function checkCodeSelection(contents, source) {
  const evaluate = script => contents.executeJavaScript(script);
  const sample = "Use `worker.status`'s value. Another sentence.\n\nRead prefix`value`suffix.\n\nPlain prose remains selectable.\n\n```js\nreturn worker.status;\n```";
  await evaluate(`(() => {
    const window = { agent: {} }; ${source}
    $('welcome').hidden = true;
    renderItem({ id: 'code-selection', type: 'agentMessage', text: ${JSON.stringify(sample)} });
    globalThis.selectionPoint = (selector, offset) => {
      const node = $('messages').querySelector(selector).firstChild;
      const range = document.createRange();
      range.setStart(node, offset); range.setEnd(node, offset + 1);
      const { left, top, width, height } = range.getBoundingClientRect();
      return { x: Math.round(left + width / 2), y: Math.round(top + height / 2) };
    };
  })()`);
  const doubleClick = async (selector, offset, modifiers = 0) => {
    if (!modifiers) await evaluate('getSelection().removeAllRanges()');
    const point = await evaluate(`selectionPoint(${JSON.stringify(selector)}, ${offset})`);
    for (const clickCount of [1, 2]) {
      await contents.debugger.sendCommand('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', buttons: 1, clickCount, modifiers });
      await contents.debugger.sendCommand('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', buttons: 0, clickCount, modifiers });
    }
    return evaluate('getSelection().toString()');
  };
  if (await doubleClick('p code', 10) !== 'status') throw new Error('Double-clicking inline code selected surrounding prose');
  if (await doubleClick('p:nth-child(2) code', 2) !== 'value') throw new Error('Double-clicking inline code crossed both code boundaries');
  if (await doubleClick('pre code', 16) !== 'status') throw new Error('Double-clicking fenced code changed normal word selection');
  if ((await doubleClick('p:nth-child(3)', 8)).trim() !== 'prose') throw new Error('Double-clicking prose changed normal word selection');
  const shift = 8;
  await evaluate("getSelection().collapse(document.querySelector('#messages p').firstChild, 0)");
  if (!(await doubleClick('p code', 10, shift)).startsWith('Use worker.')) throw new Error('Shift-double-click lost the selection extending from prose into code');
}

async function checkSidebarClick(contents, source) {
  const evaluate = script => contents.executeJavaScript(script);
  const point = await evaluate(`(() => {
    const window = { agent: {} }; ${source}
    const first = { id: 'source', name: 'Source chat', cwd: '/tmp' };
    const second = { id: 'target', name: 'Target chat', cwd: '/tmp' };
    const cached = { id: 'cached', name: 'Cached chat', projectId: 'unlisted' };
    state.connected = true;
    state.options = { mode: 'local' };
    state.threads = [first, second];
    state.sidebarPreview = { threads: [cached], pinned: [], projects: [], partial: true };
    let finishCachedLookup, activity;
    api.rpc = async (method, params) => {
      if (method !== 'thread/read') return { data: [], nextCursor: null };
      if (params.threadId === cached.id) return new Promise((resolve, reject) => {
        finishCachedLookup = error => {
          if (error) reject(new Error(error));
          else resolve({ thread: { ...cached, cwd: '/tmp' } });
        };
      });
      return { thread: second };
    };
    let savedUnread = [];
    api.saveConversationState = value => { savedUnread = value.unread; };
    setThread(first);
    const row = () => $('threads').querySelector('[data-thread-id="target"]');
    const pressed = row();
    const center = element => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return { x: Math.round((left + right) / 2), y: Math.round((top + bottom) / 2) };
    };
    globalThis.sidebarClickFixture = {
      refresh: () => { applyName(second.id, 'Refreshed title'); return row() === pressed; },
      finished: () => state.thread?.id === second.id && row() === pressed && row().textContent === 'Refreshed title' && document.activeElement === $('prompt'),
      promptState: () => [$('prompt').value, $('prompt').selectionStart, $('prompt').selectionEnd, savedUnread.includes(second.id)],
      prepareHold: () => { $('prompt').value = 'abc'; $('prompt').setSelectionRange(1, 2); },
      waitForHold: () => new Promise(resolve => setTimeout(resolve, promptUnreadHoldMs + 50)),
      messagePoint: () => {
        setUnread(second.id, false);
        renderItem({ id: 'shortcut-message', type: 'agentMessage', text: 'Read this conversation' }, false, 'shortcut-turn');
        const range = document.createRange();
        range.selectNodeContents($('messages').querySelector('.message-body p'));
        return center(range);
      },
      unread: () => $('timeline').contains(document.activeElement) && state.unread.has(queueKey(second.id)) && savedUnread.includes(second.id),
      cachedPoint: () => center($('threads').querySelector('[data-thread-id="cached"]')),
      promptPoint: () => center($('prompt')),
      openingBlocksComposer: async () => {
        if (!$('prompt').disabled || !$('send').disabled || $('activity').textContent !== 'Opening conversation…') return false;
        const draft = $('prompt').value;
        $('prompt').value = 'Message for the next conversation';
        try { return await send() === undefined && $('prompt').value === 'Message for the next conversation'; }
        finally { $('prompt').value = draft; }
      },
      textPoint: (offset, origin = 'body') => {
        const selector = origin === 'body' ? '.message-body p' : '.message-label';
        const range = document.createRange();
        const text = [...$('messages').querySelector(selector).childNodes].find(node => node.nodeType === Node.TEXT_NODE);
        range.setStart(text, offset); range.setEnd(text, offset + 1);
        const point = center(range);
        if (origin === 'padding') {
          point.y = Math.floor($('messages').querySelector('.message').getBoundingClientRect().top) - 4;
          const hit = document.elementFromPoint(point.x, point.y);
          if (!$('timeline').contains(hit) || hit.closest('.message')) throw new Error('The drag did not start in timeline padding');
        }
        return point;
      },
      hasPendingLookup: () => Boolean(finishCachedLookup),
      activityPoint: (selectText = false) => {
        if (!activity) {
          renderItem({ id: 'activity-item', type: 'reasoning', summary: ['Activity details'] }, false, 'activity-turn');
          activity = $('messages').querySelector('.activity-log');
        }
        if (!selectText) return center(activity.firstElementChild);
        const range = document.createRange();
        range.selectNodeContents(activity.firstElementChild);
        return center(range);
      },
      activityOpen: () => activity.open,
      selectedAfterPointerUp: () => new Promise(resolve => setTimeout(() => resolve(state.thread.id), 0)),
      finishLookup: async error => {
        const finish = finishCachedLookup;
        if (!finish) throw new Error('There was no pending sidebar lookup');
        finishCachedLookup = undefined;
        finish(error);
        await new Promise(resolve => setTimeout(resolve, 0));
        return state.thread.id;
      }
    };
    return center(pressed);
  })()`);
  const mouse = (type, buttons, at = point, button = 'left') => contents.debugger.sendCommand('Input.dispatchMouseEvent', { ...at, type, button, buttons, clickCount: 1 });
  await mouse('mousePressed', 1);
  if (!await evaluate('sidebarClickFixture.refresh()')) throw new Error('Sidebar refresh removed the pressed row');
  await mouse('mouseReleased', 0);
  if (!await evaluate('new Promise(resolve => setTimeout(() => resolve(sidebarClickFixture.finished()), 0))')) throw new Error('The sidebar click did not survive refresh and focus the prompt');
  const u = (type, options = {}) => contents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: 'u', code: 'KeyU', windowsVirtualKeyCode: 85, ...options });
  await u('keyDown', { text: 'u' }); await u('keyUp');
  if (JSON.stringify(await evaluate('sidebarClickFixture.promptState()')) !== JSON.stringify(['u', 1, 1, false])) throw new Error('A short U press did not type normally');
  await evaluate('sidebarClickFixture.prepareHold()');
  await u('keyDown', { text: 'u' });
  await evaluate('sidebarClickFixture.waitForHold()');
  await u('keyDown', { text: 'u', autoRepeat: true }); await u('keyUp');
  if (JSON.stringify(await evaluate('sidebarClickFixture.promptState()')) !== JSON.stringify(['abc', 1, 2, true])) throw new Error('Holding U did not mark unread and preserve the original prompt and selection');
  const text = await evaluate('sidebarClickFixture.messagePoint()');
  await mouse('mousePressed', 1, text);
  await mouse('mouseReleased', 0, text);
  await u('keyDown'); await u('keyUp');
  if (!await evaluate('sidebarClickFixture.unread()')) throw new Error('Pressing U after clicking message text did not mark the open conversation unread');
  const cachedPoint = await evaluate('sidebarClickFixture.cachedPoint()');
  const end = await evaluate('sidebarClickFixture.textPoint(15)');
  for (const origin of ['body', 'header', 'padding']) {
    await mouse('mousePressed', 1, cachedPoint);
    await mouse('mouseReleased', 0, cachedPoint);
    if (!await evaluate('sidebarClickFixture.hasPendingLookup()')) throw new Error('The sidebar click did not start a fresh lookup for ' + origin);
    const start = await evaluate(`sidebarClickFixture.textPoint(0, ${JSON.stringify(origin)})`);
    await mouse('mousePressed', 1, start);
    await mouse('mouseMoved', 1, end);
    if (!(await evaluate('getSelection().toString()')).includes('Read this')) throw new Error('The drag did not select message text from ' + origin);
    if (await evaluate('sidebarClickFixture.finishLookup()') !== 'target') throw new Error('A delayed sidebar click interrupted text selection from ' + origin);
    await mouse('mouseReleased', 0, end);
    if (!(await evaluate('getSelection().toString()')).includes('Read this')) throw new Error('The message text selection was lost');
  }
  const activityText = await evaluate('sidebarClickFixture.activityPoint(true)');
  const messageStart = await evaluate('sidebarClickFixture.textPoint(0)');
  await mouse('mousePressed', 1, cachedPoint);
  await mouse('mouseReleased', 0, cachedPoint);
  await mouse('mousePressed', 1, activityText);
  await mouse('mouseMoved', 1, messageStart);
  if (!(await evaluate('getSelection().toString()')).includes('Read this')) throw new Error('Dragging from the activity disclosure did not select text');
  if (await evaluate('sidebarClickFixture.finishLookup()') !== 'target') throw new Error('The pending switch interrupted the drag from the disclosure');
  await mouse('mouseReleased', 0, messageStart);
  if (await evaluate('sidebarClickFixture.selectedAfterPointerUp()') !== 'target' || !(await evaluate('getSelection().toString()')).includes('Read this')) {
    throw new Error('Releasing a drag from the disclosure lost the selection');
  }

  await mouse('mousePressed', 1, cachedPoint);
  await mouse('mouseReleased', 0, cachedPoint);
  const failedLookupPoint = await evaluate('sidebarClickFixture.activityPoint()');
  await mouse('mousePressed', 1, failedLookupPoint);
  await evaluate('sidebarClickFixture.finishLookup("Conversation lookup timed out")');
  if (!await evaluate('document.getElementById("error").hidden')) throw new Error('A lookup error moved the activity disclosure before the click finished');
  await mouse('mouseReleased', 0, failedLookupPoint);
  if (await evaluate('sidebarClickFixture.selectedAfterPointerUp()') !== 'target' || !await evaluate('sidebarClickFixture.activityOpen()')) {
    throw new Error('A failed lookup interrupted the disclosure click');
  }
  if (!await evaluate('!document.getElementById("error").hidden && document.getElementById("error-text").textContent === "Conversation lookup timed out"')) {
    throw new Error('The lookup error was not shown after the disclosure opened');
  }
  await evaluate('document.getElementById("dismiss-error").click()');

  await mouse('mousePressed', 1, cachedPoint);
  await mouse('mouseReleased', 0, cachedPoint);
  const promptPoint = await evaluate('sidebarClickFixture.promptPoint()');
  await mouse('mousePressed', 1, promptPoint);
  await mouse('mouseReleased', 0, promptPoint);
  if (!await evaluate('sidebarClickFixture.openingBlocksComposer()')) throw new Error('The previous conversation accepted input during the sidebar lookup');
  await mouse('mousePressed', 2, text, 'right');
  await mouse('mouseReleased', 0, text, 'right');
  const activityPoint = await evaluate('sidebarClickFixture.activityPoint()');
  await mouse('mousePressed', 1, activityPoint);
  if (await evaluate('sidebarClickFixture.finishLookup()') !== 'target') throw new Error('A pending switch replaced the disclosure before its click finished');
  await mouse('mouseReleased', 0, activityPoint);
  if (await evaluate('sidebarClickFixture.activityOpen()')) throw new Error('The activity disclosure did not collapse');
  if (await evaluate('sidebarClickFixture.selectedAfterPointerUp()') !== 'cached') throw new Error('Right-clicking or toggling activity canceled the pending conversation switch');
}

module.exports = async () => {
  const testWindow = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'renderer-tests' } });
  testWindow.webContents.on('console-message', event => { if (event.level === 'error') console.error(event.message); });
  try {
    testWindow.webContents.session.webRequest.onBeforeRequest({ urls: ['file://*/*renderer.js'] }, (_details, callback) => callback({ cancel: true }));
    await testWindow.loadFile(path.join(__dirname, '..', 'index.html'));
    testWindow.webContents.debugger.attach('1.3');
    const source = fs.readFileSync(path.join(__dirname, '..', 'renderer.js'), 'utf8').replace('init().catch(showError);', '');
    await checkCodeSelection(testWindow.webContents, source);
    await testWindow.loadFile(path.join(__dirname, '..', 'index.html'));
    await checkSidebarClick(testWindow.webContents, source);
    await testWindow.loadFile(path.join(__dirname, '..', 'index.html'));
    await testWindow.webContents.executeJavaScript(`(async () => { const window = { agent: {} }; ${source}\nawait (${checkZCodeReview.toString()})(); })()`);
    await testWindow.loadFile(path.join(__dirname, '..', 'index.html'));
    await testWindow.webContents.debugger.sendCommand('Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' });
    const mobileSource = fs.readFileSync(path.join(__dirname, '..', 'android/web/android.js'), 'utf8');
    const results = await testWindow.webContents.executeJavaScript(`(async () => { const window = { agent: {} }; ${source}\nreturn (${checks.toString()})((window, addEventListener = () => {}) => { ${mobileSource}\nreturn window.agent; }).catch(error => ({ error: error.stack })); })()`);
    if (results.error) throw new Error(results.error);
    results.push('double-clicking code stays inside code while Shift-double-click extends selection from prose into code');
    results.push('ZCode preserves chosen skills, uses guarded review, and steers the selected follow-up after a turn change');
    results.push('a real sidebar click survives refresh and focuses the prompt, where held U marks unread and leaves its text intact');
    results.push('U after a real click on message text marks the open conversation unread');
    results.push('a delayed sidebar lookup leaves active message text selection intact');
    await testWindow.webContents.debugger.sendCommand('Emulation.setTimezoneOverride', { timezoneId: '' });
    testWindow.webContents.debugger.detach();
    const artifacts = path.join(__dirname, '..', 'artifacts', 'branches-ui');
    fs.mkdirSync(artifacts, { recursive: true });
    await new Promise(resolve => setTimeout(resolve, 100));
    fs.writeFileSync(path.join(artifacts, 'clone-menu.png'), (await testWindow.webContents.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript("document.getElementById('mark-unread').click()");
    await new Promise(resolve => setTimeout(resolve, 100));
    fs.writeFileSync(path.join(artifacts, 'unread.png'), (await testWindow.webContents.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript("document.querySelector('.thread').click()");
    await new Promise(resolve => setTimeout(resolve, 100));
    await testWindow.webContents.executeJavaScript("document.getElementById('thread-menu').hidden = true; document.querySelector('.edit-message').click()");
    await new Promise(resolve => setTimeout(resolve, 100));
    fs.writeFileSync(path.join(artifacts, 'edit-message.png'), (await testWindow.webContents.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript("document.getElementById('cancel-message-edit').click(); document.getElementById('thread-menu').hidden = true");
    for (const theme of ['purple', 'claude-code', 'light']) {
      await testWindow.webContents.executeJavaScript(`(async () => { document.getElementById('theme-select').value = ${JSON.stringify(theme)}; await document.getElementById('theme-select').onchange(); })()`);
      await new Promise(resolve => setTimeout(resolve, 100));
      fs.writeFileSync(path.join(artifacts, `theme-${theme}.png`), (await testWindow.webContents.capturePage()).toPNG());
    }
    await testWindow.webContents.executeJavaScript("(async () => { document.getElementById('theme-select').value = 'system'; await document.getElementById('theme-select').onchange(); })()");
    await testWindow.loadFile(path.join(__dirname, '..', 'index.html'));
    await testWindow.webContents.executeJavaScript(`(() => { const window = { agent: {} }; ${source}
      $('welcome').hidden = true;
      renderItem({ id: 'preview-user', type: 'userMessage', startedAtMs: Date.UTC(2026, 10, 11, 3, 4, 5), content: [{ type: 'text', text: 'Check the project and run the tests.' }] });
      renderItem({ id: 'preview-thought', type: 'reasoning', summary: ['Checking project configuration and tests.'] }, false, 'preview-turn');
      for (const [index, command] of ['git status --short', 'cat package.json', 'npm test'].entries()) renderItem({ id: 'preview-tool-' + index, type: 'commandExecution', command, status: 'completed', exitCode: 0, aggregatedOutput: 'Completed successfully.' }, false, 'preview-turn');
      renderItem({ id: 'preview-patch', type: 'fileChange', status: 'completed', changes: [
        { path: '/tmp/src/example.ts', kind: { type: 'update' }, diff: ['@@ -1 +1,2 @@', '-const pattern = /驗證碼|認証コード/;', '+const pattern = /驗證碼|確認碼|認証コード/;', '+const attempts = 3;'].join('\\n') },
        { path: '/tmp/test/example.test.ts', kind: { type: 'add' }, diff: 'test the new behavior\\n' }
      ] }, false, 'preview-turn');
      renderItem({ id: 'preview-reply', type: 'agentMessage', startedAtMs: Date.UTC(2026, 10, 11, 3, 5, 5), text: 'All checks passed.' }, false, 'preview-turn');
      state.options = { mode: 'local' }; state.connected = true;
      state.thread = { id: 'preview-chat', name: 'Check project tests', cwd: '/tmp' }; state.threads = [state.thread];
      preferences.messagePins = { 'access:local': { 'preview-chat': [{ itemId: 'preview-reply', turnId: 'preview-turn', preview: 'Codex: All checks passed.' }] } };
      renderMessagePins();
      schedules.tasks = [{ id: 'preview-scheduled', threadId: state.thread.id, machine: 'access:local', prompt: 'Check the tests again tomorrow', runAt: new Date(Date.now() + 86400000).toISOString(), status: 'pending' }];
      renderThreads(); renderSchedules();
      $('send-time').value = '24';
      usage.account = { rateLimits: { primary: { usedPercent: 28, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 7200 }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 259200 } }, rateLimitResetCredits: { availableCount: 2, credits: [
        { status: 'available', title: 'Full reset', expiresAt: Math.floor(Date.now() / 1000) + 86400 * 23 },
        { status: 'available', title: 'Full reset', expiresAt: Math.floor(Date.now() / 1000) + 86400 * 24 }
      ] } };
      usage.threads.set(state.thread.id, { modelContextWindow: 100000, last: { totalTokens: 26000 } });
      api.rpc = async () => structuredClone(usage.account);
      state.owned.add(state.thread.id); state.active.set(state.thread.id, 'preview-running'); updateBusy();
      globalThis.previewQuestion = () => {
        preferences.completionSound = false;
        handleNotification({ id: 'preview-question', method: 'item/tool/requestUserInput', params: { threadId: state.thread.id, turnId: 'preview-running', questions: [{ id: 'location', question: 'Where should the Linux/Windows fingerprint choice be available?', options: [{ label: 'Project settings', description: 'Configure it for each project' }] }] } });
      };
      globalThis.previewProviders = () => {
        state.options.agents = [{ id: 'codex', name: 'Codex', enabled: true, available: true, connected: true }, { id: 'zcode', name: 'ZCode', available: false, defaultEnabled: false, enabled: false, connected: false }];
        fillSettings(state.options);
      };
      globalThis.previewFastPin = async () => {
        resetThread(); state.options = { mode: 'local', agents: [{ id: 'codex', name: 'Codex', connected: true, methods: ['thread/items/read'] }] }; state.connected = true; state.active.clear(); state.requests.clear(); schedules.tasks = [];
        const thread = { id: 'preview-fast-pin-chat', name: 'Fast pinned navigation', cwd: '/tmp/project' };
        setThread(thread); state.threads = [thread]; $('welcome').hidden = true; renderModels();
        renderItem({ id: 'preview-fast-latest-user', type: 'userMessage', content: [{ type: 'text', text: 'Keep working while I look back at the pinned answer.' }] }, false, 'preview-fast-live-turn');
        renderItem({ id: 'preview-fast-latest-reply', type: 'agentMessage', text: 'The latest conversation stays here. The older pinned message opens above it.' }, false, 'preview-fast-live-turn');
        const pin = { itemId: 'preview-fast-old-reply', turnId: 'preview-fast-old-turn', preview: 'Codex: Earlier pinned answer' };
        preferences.messagePins = { 'access:local': { [thread.id]: [pin] } };
        state.turnCursor = 'preview-fast-earlier-page'; state.active.set(thread.id, 'preview-fast-live-turn'); state.owned.add(thread.id);
        $('prompt').value = 'My unsent draft stays here'; renderThreads(); renderMessagePins(); renderRequests(); renderSchedules(); updateBusy();
        api.rpc = async () => ({ data: [{ turnId: pin.turnId, startedAtMs: Date.UTC(2026, 10, 2, 9, 30), item: { id: pin.itemId, type: 'agentMessage', text: ['This older pinned answer was fetched directly, without loading every conversation turn.', 'Your running task, latest replies and unsent draft stay available below.'].join(String.fromCharCode(10, 10)) } }] });
        status(connectedStatus()); await jumpToMessagePin(pin);
      };
      globalThis.previewOwnership = () => {
        const id = state.thread.id;
        conversationSync.historyEnabled = true;
        conversationSync.ownership = new Map([[id, { id, name: 'Other Mac', owned: false, requested: false, waiting: false, busy: true, updatesAvailable: true }]]);
        state.active.delete(id); state.owned.delete(id); updateBusy();
      };
      globalThis.previewPendingSync = () => {
        const id = state.thread.id;
        conversationSync.historyEnabled = true; conversationSync.status = { enabled: true, conflicts: [], queueErrors: [], historyErrors: [], error: null }; conversationSync.statusOptions = state.options;
        conversationSync.ownership = new Map([[id, { id, name: 'This Mac', owned: true, requested: false, waiting: false, syncPending: true }]]);
        updateBusy();
      };
      globalThis.previewSyncWarning = () => {
        previewPendingSync();
        conversationSync.status.historyErrors = [{ id: state.thread.id, message: 'Conversation changed while exporting; it will be retried.' }];
        updateBusy();
      };
      globalThis.previewCancelTransfer = () => {
        const id = state.thread.id;
        conversationSync.ownership = new Map([[id, { id, name: 'Other Mac', owned: false, requested: true, waiting: true }]]);
        updateBusy();
      };
      globalThis.previewNote = () => {
        conversationSync.historyEnabled = false; $('conversation-ownership').hidden = true;
        setThread({id:'note-preview',name:'Mac-runners health',cwd:'/Users/EugeneBos/Websites/rapidcode',status:{type:'idle'}});
        preferences.conversationNotes ||= {}; preferences.conversationNotes[accessKey()] = {'note-preview':'Check the runner health report before the next release.'};
        renderConversationNote(); $('thread-menu').hidden = true;
      };
      globalThis.previewError = () => {
        $('note-dialog').close();
        showError(new Error(JSON.stringify({ error: { message: 'The request exceeds the model context limit. Reduce the conversation size and try again.\\n' + 'Additional request diagnostics remain readable here. '.repeat(24), code: 'context_length_exceeded' } })));
      };
      globalThis.previewSync = async () => {
        api.scheduleSharing = async () => ({ enabled: true, host: 'root@warmer', port: 22, key: '', folder: '~/.local/share/remote-codex/schedule-sync', connected: true });
        api.scheduleStorage = async () => ({ directory: '/root/.local/share/remote-codex/schedule-sync', bytes: 123456, complete: true });
        await fillScheduleSharing(); $('settings-dialog').scrollTop = 0;
      };
    })()`);
    await new Promise(resolve => setTimeout(resolve, 100));
    fs.writeFileSync(path.join(artifacts, 'activity-collapsed.png'), (await testWindow.webContents.capturePage()).toPNG());
    fs.writeFileSync(path.join(artifacts, 'pinned-messages.png'), (await testWindow.webContents.capturePage()).toPNG());
    const dateTarget = await testWindow.webContents.executeJavaScript(`(() => {
      const message = document.querySelector('.message.agentMessage');
      message.scrollIntoView({ block: 'center' });
      const date = message.querySelector('.message-time');
      if (getComputedStyle(date).opacity !== '0') throw new Error('Date visible before hover');
      const rect = message.getBoundingClientRect();
      return { x: Math.round(rect.left + 30), y: Math.round(rect.top + 10), height: rect.height };
    })()`);
    testWindow.webContents.sendInputEvent({ type: 'mouseMove', x: dateTarget.x, y: dateTarget.y });
    await new Promise(resolve => setTimeout(resolve, 50));
    await testWindow.webContents.executeJavaScript(`(() => {
      const message = document.querySelector('.message.agentMessage');
      const date = message.querySelector('.message-time');
      if (getComputedStyle(date).opacity !== '1' || message.title || message.getBoundingClientRect().height !== ${dateTarget.height}) throw new Error('Hover did not immediately reveal inline date without shifting the message');
    })()`);
    fs.writeFileSync(path.join(artifacts, 'message-hover-date.png'), (await testWindow.webContents.capturePage()).toPNG());
    testWindow.webContents.sendInputEvent({ type: 'mouseMove', x: 5, y: 5 });
    await new Promise(resolve => setTimeout(resolve, 50));
    await testWindow.webContents.executeJavaScript("if (getComputedStyle(document.querySelector('.message.agentMessage .message-time')).opacity !== '0') throw new Error('Date stayed visible after leaving message')");
    await testWindow.webContents.executeJavaScript("document.querySelector('.activity-log > summary').click()");
    await new Promise(resolve => setTimeout(resolve, 100));
    fs.writeFileSync(path.join(artifacts, 'activity-expanded.png'), (await testWindow.webContents.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript("document.getElementById('usage-meter').click()");
    await new Promise(resolve => setTimeout(resolve, 100));
    fs.writeFileSync(path.join(artifacts, 'usage-panel.png'), (await testWindow.webContents.capturePage()).toPNG());
    const fits = await testWindow.webContents.executeJavaScript("(() => { const panel = document.getElementById('usage-panel'); const rect = panel.getBoundingClientRect(); return panel.matches(':popover-open') && panel.checkVisibility() && rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight; })()");
    if (!fits) throw new Error('Usage panel extends beyond the viewport');
    testWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    testWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await new Promise(resolve => setTimeout(resolve, 100));
    if (await testWindow.webContents.executeJavaScript("document.getElementById('usage-panel').matches(':popover-open')")) throw new Error('Escape did not dismiss the usage panel');
    await testWindow.webContents.executeJavaScript("document.getElementById('usage-meter').click()");
    await new Promise(resolve => setTimeout(resolve, 100));
    testWindow.webContents.sendInputEvent({ type: 'mouseDown', x: 500, y: 10, button: 'left', clickCount: 1 });
    testWindow.webContents.sendInputEvent({ type: 'mouseUp', x: 500, y: 10, button: 'left', clickCount: 1 });
    await new Promise(resolve => setTimeout(resolve, 100));
    if (await testWindow.webContents.executeJavaScript("document.getElementById('usage-panel').matches(':popover-open')")) throw new Error('Clicking outside did not dismiss the usage panel');
    await testWindow.webContents.executeJavaScript("document.querySelectorAll('.activity-log').forEach(log => log.open = false); document.querySelector('.changed-files').scrollIntoView({block:'nearest'})");
    await new Promise(resolve => setTimeout(resolve, 100));
    fs.writeFileSync(path.join(artifacts, 'changed-files.png'), (await testWindow.webContents.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript("document.querySelector('.changed-files > summary').focus({preventScroll:true})");
    testWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    testWindow.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
    testWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    await new Promise(resolve => setTimeout(resolve, 100));
    if (!await testWindow.webContents.executeJavaScript("[...document.querySelectorAll('.changed-file-entry')].every(entry => entry.open === !entry.dataset.path.endsWith('.test.ts'))")) throw new Error('Enter on the file-count header did not expand source diffs while skipping tests');
    fs.writeFileSync(path.join(artifacts, 'changed-files-all-open.png'), (await testWindow.webContents.capturePage()).toPNG());
    testWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
    testWindow.webContents.sendInputEvent({ type: 'char', keyCode: ' ' });
    testWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
    await new Promise(resolve => setTimeout(resolve, 100));
    if (!await testWindow.webContents.executeJavaScript("document.querySelector('.changed-files').open && [...document.querySelectorAll('.changed-file-entry')].every(entry => !entry.open)")) throw new Error('Space on the file-count header did not collapse all diffs');
    await testWindow.webContents.executeJavaScript("document.querySelector('.changed-file').click()");
    await new Promise(resolve => setTimeout(resolve, 100));
    await testWindow.webContents.executeJavaScript("document.querySelector('.changed-file-entry[open]').scrollIntoView({block:'start'})");
    await new Promise(resolve => setTimeout(resolve, 100));
    const fileTarget = await testWindow.webContents.executeJavaScript(`(() => {
      const rect = document.querySelector('.changed-file-entry[open] .changed-file-name').getBoundingClientRect();
      return { x: Math.round(rect.left + 12), y: Math.round(rect.top + rect.height / 2) };
    })()`);
    testWindow.webContents.sendInputEvent({ type: 'mouseDown', ...fileTarget, button: 'right', clickCount: 1 });
    testWindow.webContents.sendInputEvent({ type: 'mouseUp', ...fileTarget, button: 'right', clickCount: 1 });
    if (!await testWindow.webContents.executeJavaScript("document.getElementById('file-path-menu').matches(':popover-open')")) throw new Error('The copy menu did not stay open after right-clicking a changed filename');
    testWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    testWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await new Promise(resolve => setTimeout(resolve, 100));
    if (await testWindow.webContents.executeJavaScript("document.getElementById('file-path-menu').matches(':popover-open')")) throw new Error('Escape did not close the file path menu');
    fs.writeFileSync(path.join(artifacts, 'changed-file-diff.png'), (await testWindow.webContents.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript("document.documentElement.dataset.theme = 'light'");
    await new Promise(resolve => setTimeout(resolve, 100));
    fs.writeFileSync(path.join(artifacts, 'changed-file-diff-light.png'), (await testWindow.webContents.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript("document.documentElement.dataset.theme = 'system'");
    await new Promise(resolve => setTimeout(resolve, 100));
    await testWindow.webContents.executeJavaScript("document.querySelector('.changed-file').click(); document.getElementById('open-settings').click()");
    await new Promise(resolve => setTimeout(resolve, 100));
    await testWindow.webContents.executeJavaScript('previewSync()');
    await new Promise(resolve => setTimeout(resolve, 100));
    if (!await testWindow.webContents.executeJavaScript("document.getElementById('share-schedules').checked && document.getElementById('schedule-folder-size').textContent === '120.6 KB' && !document.getElementById('schedule-resolved-folder').hidden")) throw new Error('Sync preview omitted its enabled destination or folder size');
    fs.writeFileSync(path.join(artifacts, 'sync-settings.png'), (await testWindow.webContents.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript("document.getElementById('completion-sound').scrollIntoView({block:'center'})");
    fs.writeFileSync(path.join(artifacts, 'completion-sound-settings.png'), (await testWindow.webContents.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript('previewProviders()');
    await testWindow.webContents.executeJavaScript("document.getElementById('provider-settings').scrollIntoView({block:'center'})");
    fs.writeFileSync(path.join(artifacts, 'provider-settings.png'), (await testWindow.webContents.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript("document.getElementById('settings-dialog').close(); previewQuestion()");
    await new Promise(resolve => setTimeout(resolve, 100));
    fs.writeFileSync(path.join(artifacts, 'waiting-question.png'), (await testWindow.webContents.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript('previewFastPin()');
    await new Promise(resolve => setTimeout(resolve, 100));
    if (!await testWindow.webContents.executeJavaScript("document.querySelector('.pin-context')?.checkVisibility() && !document.querySelector('.load-pin-context').disabled && !document.querySelector('.pin-context .message-pin').disabled")) throw new Error('Fast-pin screenshot omitted the inline message or its enabled controls');
    fs.writeFileSync(path.join(__dirname, '..', 'artifacts', 'fast-pinned-message.png'), (await testWindow.webContents.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript('previewOwnership()');
    await new Promise(resolve => setTimeout(resolve, 100));
    if (!await testWindow.webContents.executeJavaScript("document.getElementById('conversation-ownership').checkVisibility() && document.getElementById('take-conversation').checkVisibility() && document.getElementById('load-synced-history').checkVisibility() && document.getElementById('send').disabled && document.getElementById('prompt').value === 'My unsent draft stays here'")) throw new Error('Ownership screenshot omitted its read-only panel/actions or changed the draft');
    fs.writeFileSync(path.join(__dirname, '..', 'artifacts', 'conversation-ownership.png'), (await testWindow.webContents.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript('previewPendingSync()');
    await new Promise(resolve => setTimeout(resolve, 150));
    if (!await testWindow.webContents.executeJavaScript("document.getElementById('conversation-sync-status').checkVisibility() && document.getElementById('conversation-ownership').hidden && document.getElementById('conversation-sync-status').nextElementSibling.id === 'mark-finished'")) throw new Error('Pending sync screenshot missed the compact header indicator');
    fs.writeFileSync(path.join(artifacts, 'header-sync-pending.png'), (await testWindow.webContents.capturePage()).toPNG());
    const syncHover = await testWindow.webContents.executeJavaScript("(() => { previewSyncWarning(); document.activeElement.blur(); const rect = document.getElementById('conversation-sync-status').getBoundingClientRect(); return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }; })()");
    testWindow.webContents.sendInputEvent({ type: 'mouseMove', ...syncHover });
    await testWindow.webContents.executeJavaScript('new Promise(requestAnimationFrame)');
    if (!await testWindow.webContents.executeJavaScript("(() => { const tooltip = document.getElementById('conversation-sync-tooltip'), rect = tooltip.getBoundingClientRect(); return tooltip.matches(':popover-open') && tooltip.textContent.includes('Conversation changed while exporting') && rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && !document.getElementById('conversation-sync-panel').matches(':popover-open'); })()")) throw new Error('Real pointer hover did not show a bounded sync tooltip on the first frame');
    fs.writeFileSync(path.join(artifacts, 'header-sync-hover.png'), (await testWindow.webContents.capturePage()).toPNG());
    testWindow.webContents.sendInputEvent({ type: 'mouseMove', x: 5, y: 5 });
    await testWindow.webContents.executeJavaScript('new Promise(requestAnimationFrame)');
    if (await testWindow.webContents.executeJavaScript("document.getElementById('conversation-sync-tooltip').matches(':popover-open')")) throw new Error('Real pointer exit left the sync tooltip visible');
    await testWindow.webContents.executeJavaScript("document.getElementById('conversation-sync-status').focus()");
    if (await testWindow.webContents.executeJavaScript("document.getElementById('conversation-sync-notice').checkVisibility()")) throw new Error('A sync error displayed a warning before clicking its dot');
    testWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    testWindow.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
    testWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    await new Promise(resolve => setTimeout(resolve, 100));
    if (!await testWindow.webContents.executeJavaScript("(() => { const panel = document.getElementById('conversation-sync-panel'), rect = panel.getBoundingClientRect(); return panel.matches(':popover-open') && panel.checkVisibility() && rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && document.getElementById('conversation-sync-status').getAttribute('aria-expanded') === 'true'; })()")) throw new Error('Keyboard opening sync details failed or its panel exceeded the viewport');
    fs.writeFileSync(path.join(artifacts, 'header-sync-details.png'), (await testWindow.webContents.capturePage()).toPNG());
    testWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    testWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await new Promise(resolve => setTimeout(resolve, 100));
    if (await testWindow.webContents.executeJavaScript("document.getElementById('conversation-sync-panel').matches(':popover-open')")) throw new Error('Escape did not dismiss sync details');
    await testWindow.webContents.executeJavaScript("document.getElementById('conversation-sync-status').click()");
    testWindow.webContents.sendInputEvent({ type: 'mouseDown', x: 500, y: 10, button: 'left', clickCount: 1 });
    testWindow.webContents.sendInputEvent({ type: 'mouseUp', x: 500, y: 10, button: 'left', clickCount: 1 });
    await new Promise(resolve => setTimeout(resolve, 100));
    if (await testWindow.webContents.executeJavaScript("document.getElementById('conversation-sync-panel').matches(':popover-open') || document.getElementById('conversation-sync-status').getAttribute('aria-expanded') !== 'false'")) throw new Error('Clicking outside did not dismiss sync details or reset its accessible state');
    await testWindow.webContents.executeJavaScript('previewCancelTransfer()');
    await new Promise(resolve => setTimeout(resolve, 150));
    fs.writeFileSync(path.join(artifacts, 'cancel-transfer.png'), (await testWindow.webContents.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript('previewNote()');
    fs.writeFileSync(path.join(artifacts, 'conversation-note.png'), (await testWindow.webContents.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript("document.getElementById('conversation-note').click()");
    fs.writeFileSync(path.join(artifacts, 'conversation-note-editor.png'), (await testWindow.webContents.capturePage()).toPNG());
    await testWindow.webContents.executeJavaScript('previewError()');
    fs.writeFileSync(path.join(artifacts, 'error-details.png'), (await testWindow.webContents.capturePage()).toPNG());
    testWindow.setContentSize(620, 720);
    await new Promise(resolve => setTimeout(resolve, 100));
    fs.writeFileSync(path.join(artifacts, 'error-details-narrow.png'), (await testWindow.webContents.capturePage()).toPNG());
    return results;
  } finally { testWindow.destroy(); }
};
