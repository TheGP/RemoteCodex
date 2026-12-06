const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { DraftStore, registerDraftIpc } = require('../drafts.cjs');
const { ScheduleStore } = require('../scheduler.cjs');
const { AgentConnection, connectionOptions, connectionKey } = require('../providers.cjs');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-codex-drafts-desktop-'));
app.setPath('userData', path.join(directory, 'profile'));
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const store = new DraftStore(path.join(directory, 'drafts'));
  const scheduled = new ScheduleStore(path.join(directory, 'schedules.json'));
  const index = path.resolve(__dirname, '..', 'index.html'); const page = pathToFileURL(index).href;
  const thread = { id: 'desktop-draft-chat', cwd: directory, name: 'Draft conversation', historyMode: 'paginated', status: { type: 'idle' } };
  const calls = []; let window, finishSend, settingsError = null, connections = 0, draftChanges = 0;
  let options = connectionOptions({ mode: 'local', localCwd: directory, host: 'unused', cwd: directory, port: 22, key: '', codexPath: '' });
  const project = { id: 'remote-project', name: 'Remote project', roots: [{ path: '/remote' }] };
  const pinned = { id: 'remote-pinned', name: 'Pinned remote chat', cwd: '/remote', projectId: project.id, status: { type: 'active' } };
  let remoteThreads, connectionGate, catalogGate, historyGate, failProjectList, failThreadRead, holdThreadRead, imageReads = 0;
  let failLocalProvider = true;
  let remotePins = [];
  const remoteHistory = Array.from({ length: 8 }, (_, index) => ({
    id: `remote-turn-${index}`, status: 'completed',
    items: [{ id: `remote-message-${index}`, type: 'agentMessage', text: `Earlier reply ${index}` }]
  }));
  remoteHistory.push({ id: 'remote-latest-turn', status: 'completed', items: [
    { id: 'remote-prompt', type: 'userMessage', content: [{ type: 'text', text: 'Remote prompt' }] },
    { id: 'remote-response', type: 'agentMessage', text: 'Saved remote reply ![Remote image](/remote/image.png)' }
  ] });
  const itemIds = turns => turns.flatMap(turn => turn.items.map(item => item.id));
  const providers = new AgentConnection().listProviders();
  const publicSettings = () => ({ ...options, machine: connectionKey(options), agents: providers, settingsError });
  registerDraftIpc(ipcMain, store, event => { if (event.sender !== window?.webContents || event.senderFrame?.url !== page) throw new Error('Untrusted draft caller'); }, () => {}, () => { draftChanges++; });
  ipcMain.handle('settings', publicSettings);
  ipcMain.handle('providers', () => providers);
  ipcMain.handle('preferences', () => ({ theme: 'system', startupProjects: {}, conversationStates: {}, threadOrders: {} }));
  ipcMain.handle('queues', () => []);
  ipcMain.handle('pins', () => remotePins);
  ipcMain.handle('set-pin', (_event, id, value) => {
    remotePins = value ? [...new Set([...remotePins, id])] : remotePins.filter(pin => pin !== id);
    return remotePins;
  });
  ipcMain.handle('scheduled-tasks', () => scheduled.summaries());
  ipcMain.handle('read-image', () => { imageReads++; return 'data:image/gif;base64,R0lGODlhAQABAIAAAP///////yH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='; });
  ipcMain.handle('scheduled-task', (_event, id) => scheduled.get(id));
  ipcMain.handle('edit-lock', (_event, _threadId, token) => token ? undefined : 'desktop-schedule-lock');
  ipcMain.handle('connect', async () => { connections++; await connectionGate; settingsError = null; return { options: publicSettings() }; });
  ipcMain.on('save-conversation-state', event => { event.returnValue = { ok: true }; });
  ipcMain.on('diagnostic', () => {});
  ipcMain.handle('rpc', (_event, method, params) => {
    calls.push(method);
    if (method === 'model/list') return { data: [{ model: 'draft-model', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }] };
    if (method === 'thread/read' || method === 'thread/resume') {
      if (failThreadRead && params.threadId === 'remote-grouped') throw new Error('Remote conversation metadata unavailable');
      if (holdThreadRead && params.threadId === 'remote-grouped') return holdThreadRead();
      return { thread: remoteThreads?.find(row => row.id === params.threadId) || thread };
    }
    if (method === 'turn/start') return new Promise(resolve => { finishSend = resolve; });
    if (method === 'project/list' && remoteThreads) return { data: [project], nextCursor: null };
    if (method === 'thread/name/set' && remoteThreads) {
      remoteThreads.find(row => row.id === params.threadId).name = params.name;
      return {};
    }
    if (method === 'thread/archive' && remoteThreads) {
      remoteThreads = remoteThreads.filter(row => row.id !== params.threadId);
      return {};
    }
    if (method === 'thread/list') {
      return Promise.resolve(catalogGate).then(() => {
        if (!remoteThreads) return { data: [thread], nextCursor: null, errors: failLocalProvider ? [{ provider: 'zcode', message: 'ZCode temporarily unavailable' }] : [] };
        if (failProjectList && params.projectId === project.id) throw new Error('Project conversations temporarily unavailable');
        return { data: remoteThreads.filter(row => row.projectId === (params.projectId || undefined)), nextCursor: null };
      });
    }
    if (method === 'thread/turns/list') {
      if (params.threadId === 'remote-grouped') {
        return Promise.resolve(historyGate).then(error => {
          if (error) throw error;
          const end = params.cursor ? Number(params.cursor) : remoteHistory.length;
          const start = Math.max(0, end - params.limit);
          return { data: remoteHistory.slice(start, end).reverse(), nextCursor: start ? String(start) : null };
        });
      }
      return { data: [{ id: 'desktop-edit-turn', status: 'completed', items: [{ id: 'desktop-edit-prompt', type: 'userMessage', content: [{ type: 'text', text: 'Original message' }] }] }], nextCursor: null };
    }
    if (method === 'account/rateLimits/read') return { rateLimits: null };
    return { data: [], nextCursor: null };
  });
  const evaluate = script => window.webContents.executeJavaScript(script);
  const ready = 'state.connected && !state.connecting && !state.loading';
  const waitFor = async condition => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await (typeof condition === 'function' ? condition() : evaluate(condition))) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('Draft UI did not initialize: ' + await evaluate("document.getElementById('error-text').textContent"));
  };
  const open = async (repair = false, condition = ready) => {
    window = new BrowserWindow({ show: false, webPreferences: { preload: path.resolve(__dirname, '..', 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    await window.loadFile(index);
    await waitFor(repair ? "!state.connected && $('settings-dialog').open && $('settings-error').textContent" : condition);
  };
  const close = async () => { const closing = window; await new Promise(resolve => { closing.once('closed', resolve); closing.close(); }); window = null; };
  try {
    if (process.env.PROFILE_TYPING) {
      await open(); await evaluate(`openThread(${JSON.stringify(thread)})`);
      await evaluate(`state.threads = [state.thread, ...Array.from({length: 299}, (_, index) => ({id: 'typing-profile-' + index, name: 'Conversation ' + index, cwd: state.thread.cwd}))]; renderThreads(); $('prompt').value = ''; saveComposerDraft();`);
      const before = draftChanges;
      const profile = await evaluate(`(() => {
        const prompt = $('prompt'), samples = [], observer = new MutationObserver(() => {});
        let mutations = 0; observer.observe($('threads'), {subtree: true, attributes: true, childList: true, characterData: true});
        for (let index = 0; index < 80; index++) {
          const start = performance.now(); prompt.value += 'x'; prompt.dispatchEvent(new Event('input', {bubbles: true})); samples.push(performance.now() - start);
          mutations += observer.takeRecords().length;
        }
        observer.disconnect(); samples.sort((a, b) => a - b);
        return {rows: 300, keystrokes: samples.length, p50Ms: samples[40], p95Ms: samples[76], maxMs: samples.at(-1), sidebarMutations: mutations};
      })()`);
      profile.draftChangesDuringInput = draftChanges - before;
      assert.equal(profile.draftChangesDuringInput, 0);
      assert.ok(profile.sidebarMutations < 20, 'Typing repeatedly rebuilt the conversation list');
      console.log('TYPING_PROFILE ' + JSON.stringify(profile));
      await close(); fs.rmSync(directory, { recursive: true, force: true }); app.exit(0); return;
    }
    settingsError = 'Saved connection settings could not be loaded: invalid configuration';
    await open(true);
    assert.equal(connections, 0); assert.equal(calls.length, 0);
    assert.equal(await evaluate("document.getElementById('connection-mode').value"), 'local');
    await evaluate("document.getElementById('settings-form').onsubmit({ preventDefault() {} })");
    assert.equal(connections, 1);
    assert.equal(await evaluate('state.connected && !state.connecting && !state.options.settingsError'), true);
    assert.equal(await evaluate("document.getElementById('settings-dialog').open"), false);
    console.log('PASS invalid settings keep the real UI open without connecting; saving repaired settings connects and clears the error');
    await close();
    let connectLocal, listLocal;
    connectionGate = new Promise(resolve => { connectLocal = resolve; });
    catalogGate = new Promise(resolve => { listLocal = resolve; });
    const beforeLocalStartup = calls.length, cachedLocalTitle = thread.name;
    thread.name = 'Updated local conversation';
    await open(false, 'state.connecting && !state.connected');
    const localRowTitle = `document.querySelector('[data-thread-id="desktop-draft-chat"]')?.textContent`;
    assert.equal(await evaluate(localRowTitle), cachedLocalTitle, 'Local conversations waited for the agent connection');
    assert.equal(calls.length, beforeLocalStartup, 'Showing the cached local list needed an agent RPC');
    connectLocal();
    await waitFor('state.connected && state.connecting');
    assert.equal(await evaluate(localRowTitle), cachedLocalTitle, 'The local cache disappeared before the live list arrived');
    listLocal();
    await waitFor(ready);
    assert.equal(await evaluate(localRowTitle), thread.name, 'The live list did not replace the cached local title');
    assert.equal(await evaluate("readSidebarSnapshot()?.threads.find(row => row.id === 'desktop-draft-chat')?.name"), thread.name, 'A failed provider prevented saving the refreshed Local row');
    failLocalProvider = false;
    connectionGate = catalogGate = undefined;
    console.log('PASS local conversations appear before connecting and keep updating the cache when another provider fails');
    const savesBeforeTyping = draftChanges;
    await evaluate(`(() => { const prompt = $('prompt'); for (const text of ['Fast', 'Fast typing', 'Fast typing saved']) { prompt.value = text; prompt.dispatchEvent(new Event('input', {bubbles: true})); } })()`);
    assert.equal(draftChanges, savesBeforeTyping, 'Keystrokes performed blocking draft writes');
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(draftChanges, savesBeforeTyping, 'Prompt autosave ran before typing had been idle');
    for (let attempt = 0; attempt < 70 && draftChanges === savesBeforeTyping; attempt++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(draftChanges, savesBeforeTyping + 1);
    assert.equal(new DraftStore(store.directory).last('access:local').draft.text, 'Fast typing saved');
    const continuous = draftChanges;
    for (let index = 0; index < 15; index++) {
      await evaluate(`$('prompt').value += 'x'; $('prompt').dispatchEvent(new Event('input', {bubbles: true}));`);
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    assert.equal(draftChanges, continuous, 'Continuous typing triggered a draft write');
    await evaluate(`$('prompt').value = 'Flush immediately on blur'; $('prompt').dispatchEvent(new Event('input', {bubbles: true})); $('prompt').dispatchEvent(new Event('blur'));`);
    assert.equal(new DraftStore(store.directory).last('access:local').draft.text, 'Flush immediately on blur');
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.equal(new DraftStore(store.directory).last('access:local').draft.text, 'Flush immediately on blur');
    console.log('PASS prompt typing defers asynchronous saves until idle and flushes its latest text on blur');
    await evaluate("document.getElementById('prompt').value = '  Unsent before restart\\n'; document.getElementById('prompt').dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('send-time').value = '24'; document.getElementById('send-time').dispatchEvent(new Event('change', { bubbles: true }));");
    assert.equal(new DraftStore(store.directory).last('access:local').draft.text, '  Unsent before restart\n');
    await evaluate("document.getElementById('prompt').value += 'last change before close';");
    await close();
    assert.equal(new DraftStore(store.directory).last('access:local').draft.text, '  Unsent before restart\nlast change before close');
    await open();
    assert.equal(await evaluate("document.getElementById('prompt').value"), '  Unsent before restart\nlast change before close');
    assert.equal(await evaluate("document.getElementById('send-time').value"), '24');
    console.log('PASS real Electron preload flushes settings and input before closing; reopening restores a new-chat draft and its send time');
    await evaluate(`openThread(${JSON.stringify(thread)})`);
    await evaluate("document.getElementById('prompt').value = 'Conversation draft'; document.getElementById('prompt').dispatchEvent(new Event('input', { bubbles: true }));");
    assert.equal(await evaluate("Boolean(document.querySelector('.thread-state.draft'))"), true);
    await close(); await open();
    assert.equal(await evaluate('state.thread.id'), thread.id);
    assert.equal(await evaluate("document.getElementById('prompt').value"), 'Conversation draft');
    assert.equal(await evaluate("Boolean(document.querySelector('.thread-state.draft'))"), true);
    await evaluate("resetThread(); renderThreadIndicators()");
    assert.equal(await evaluate("Boolean(document.querySelector('.thread-state.draft'))"), true);
    await evaluate(`openThread(${JSON.stringify(thread)})`);
    await evaluate("document.getElementById('prompt').value = ''; document.getElementById('prompt').dispatchEvent(new Event('input', { bubbles: true }));");
    assert.equal(await evaluate("Boolean(document.querySelector('.thread-state.draft'))"), false);
    await evaluate("document.getElementById('prompt').value = 'Conversation draft'; document.getElementById('prompt').dispatchEvent(new Event('input', { bubbles: true }));");
    console.log('PASS unsent draft dots update while typing, persist across restart and navigation, and disappear when the prompt is cleared');
    const messageTarget = await evaluate("document.querySelector('.edit-message').click(); state.messageEdit.draftTarget");
    const editWrites = draftChanges;
    await evaluate("for (const text of ['Unfinished', 'Unfinished history', 'Unfinished history edit']) { $('edited-message').value = text; $('edited-message').dispatchEvent(new Event('input', { bubbles: true })); }");
    assert.equal(draftChanges, editWrites);
    assert.equal(store.read(messageTarget), null);
    for (let attempt = 0; attempt < 100 && !store.read(messageTarget); attempt++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(store.read(messageTarget)?.text, 'Unfinished history edit');
    await evaluate("$('edited-message').value = 'Latest edit before closing'; $('edited-message').dispatchEvent(new Event('input', { bubbles: true }));");
    await close(); await open();
    assert.equal(await evaluate("!!document.querySelector('.userMessage #edit-message-form:not([hidden])')"), true);
    assert.equal(await evaluate("document.getElementById('edited-message').value"), 'Latest edit before closing');
    assert.equal(await evaluate("document.getElementById('prompt').value"), 'Conversation draft');
    assert.ok(!calls.some(method => ['turn/start', 'turn/steer', 'thread/resume', 'thread/revert'].includes(method)));
    console.log('PASS real renderer restart restores the same conversation, composer and open editor independently without sending or rewriting history');
    await evaluate("$('edited-message').value = 'Unfinished edit before switching'; resetThread();");
    assert.equal(await evaluate("!!document.querySelector('#edit-message-form')"), false);
    await evaluate(`openThread(${JSON.stringify(thread)})`);
    await evaluate("document.querySelector('.edit-message').click()");
    assert.equal(await evaluate("document.querySelector('.userMessage #edited-message').value"), 'Unfinished edit before switching');
    console.log('PASS leaving an inline edit keeps its draft on the original message and releases the editor for navigation');
    await evaluate("document.getElementById('cancel-message-edit').click();");
    const task = scheduled.enqueue({ machine: 'access:local', thread, text: 'Original scheduled prompt', input: [{ type: 'text', text: 'Original scheduled prompt' }], images: [], access: { sandbox: 'read-only', approvalPolicy: 'never' }, mode: 'default', turnSettings: { threadId: thread.id } }, 1);
    await evaluate(`(async () => { await refreshSchedules(); await openScheduledEdit(schedules.tasks.find(task => task.id === ${JSON.stringify(task.id)})); })()`);
    const editedTime = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 16);
    await evaluate(`document.getElementById('scheduled-text').value = 'Unfinished scheduled edit'; document.getElementById('scheduled-time').value = ${JSON.stringify(editedTime)}; document.getElementById('scheduled-text').dispatchEvent(new Event('input', { bubbles: true }));`);
    await close();
    assert.equal(new DraftStore(store.directory).last('access:local').target.kind, 'edit-schedule');
    await open();
    assert.equal(await evaluate("document.getElementById('edit-schedule-dialog').open"), true);
    assert.equal(await evaluate("document.getElementById('scheduled-text').value"), 'Unfinished scheduled edit');
    assert.equal(await evaluate("document.getElementById('scheduled-time').value"), editedTime);
    assert.equal(scheduled.get(task.id).prompt, 'Original scheduled prompt');
    await evaluate("document.getElementById('cancel-schedule-edit').click();");
    console.log('PASS scheduled editor text and local send-time drafts reopen after a real restart without changing the original scheduled task');
    await evaluate("document.getElementById('cancel-message-edit').click(); document.getElementById('prompt').value = 'Keep until send is acknowledged'; document.getElementById('send-time').value = '0'; document.getElementById('prompt').dispatchEvent(new Event('input', { bubbles: true })); send(); undefined;");
    for (let attempt = 0; attempt < 100 && !finishSend; attempt++) await new Promise(resolve => setTimeout(resolve, 25));
    assert.ok(finishSend);
    await close();
    assert.equal(new DraftStore(store.directory).last('access:local').draft.text, 'Keep until send is acknowledged');
    finishSend({ turn: { id: 'unconfirmed-test-turn', status: 'inProgress' } });
    await open();
    assert.equal(await evaluate("document.getElementById('prompt').value"), 'Keep until send is acknowledged');
    assert.equal(calls.filter(method => method === 'turn/start').length, 1);
    console.log('PASS closing during an unconfirmed send preserves its prompt without automatically retrying it');
    await close();

    options = { ...options, mode: 'ssh', host: 'test@sidebar.example', cwd: '/remote' };
    const grouped = { id: 'remote-grouped', name: 'Previous title', cwd: '/remote', projectId: project.id };
    const removed = { id: 'remote-removed', name: 'Older remote chat', cwd: '/remote' };
    const other = { id: 'remote-other', name: 'Other remote chat', cwd: '/remote' };
    remoteThreads = [grouped, pinned, removed, other]; remotePins = [pinned.id];
    await open();
    await evaluate(`(async () => {
      state.contextThread = state.threads.find(row => row.id === 'remote-grouped');
      openRename(); $('conversation-name').value = 'Renamed before restart';
      await $('rename-form').onsubmit({ preventDefault() {} });
      await togglePin(state.threads.find(row => row.id === 'remote-other'));
      $('search').value = 'Older remote'; await loadThreads();
      await archiveConversation(state.threads.find(row => row.id === 'remote-removed'));
      const snapshot = JSON.parse(localStorage.getItem(sidebarSnapshotKey()));
      const savedPin = snapshot.pinned.find(row => row.id === 'remote-pinned');
      snapshot.threads = snapshot.threads.filter(row => row.id !== savedPin.id);
      snapshot.threads.push({ ...savedPin, name: 'Old pinned title', projectId: null });
      localStorage.setItem(sidebarSnapshotKey(), JSON.stringify(snapshot));
    })()`);
    assert.equal(remoteThreads.some(row => row.id === removed.id), false, 'The archive fixture did not reach the backend');
    await close();
    remoteThreads = [pinned, other, { ...grouped, name: 'Updated remote title' }];
    let connect, list;
    connectionGate = new Promise(resolve => { connect = resolve; });
    catalogGate = new Promise(resolve => { list = resolve; });
    const beforeStartup = calls.length;
    await open(false, 'state.connecting && !state.connected');
    const cached = `document.querySelector('[data-project-id="remote-project"] .thread')?.matches('.pinned-thread [data-thread-id="remote-pinned"]') &&
      document.querySelector('[data-project-id="remote-project"] [data-thread-id="remote-grouped"]')?.textContent === 'Renamed before restart' &&
      !!document.querySelector('.pinned-thread [data-thread-id="remote-other"]') &&
      !document.querySelector('[data-thread-id="remote-removed"]')`;
    assert.equal(await evaluate(cached), true, 'The startup snapshot lost a confirmed rename, archive, or pin');
    assert.equal(await evaluate(`document.querySelector('[data-thread-id="remote-pinned"] strong')?.textContent`), pinned.name, 'Offline startup used the old title from a duplicate cached row');
    assert.equal(await evaluate("!!document.querySelector('.thread-state.working')"), false, 'Cached runtime status appeared to be live');
    assert.equal(calls.length, beforeStartup, 'Showing cached rows needed a network RPC');
    connect(); await waitFor('state.connected && state.connecting');
    assert.equal(await evaluate(cached), true, 'The cache disappeared while the remote list loaded');
    const newHealthyTitle = 'Updated title in a healthy conversation group';
    other.name = newHealthyTitle;
    failProjectList = true;
    list(); await waitFor(ready);
    assert.equal(await evaluate(`document.querySelector('[data-thread-id="remote-grouped"]:disabled')?.textContent`), 'Renamed before restart');
    assert.equal(await evaluate(`!!document.querySelector('[data-thread-id="remote-other"]:enabled')`), true, 'A failed project disabled an unrelated live conversation');
    const partialSnapshot = await evaluate('readSidebarSnapshot()');
    assert.equal(partialSnapshot.threads.find(row => row.id === grouped.id)?.name, 'Renamed before restart');
    assert.equal(partialSnapshot.pinned.find(row => row.id === pinned.id)?.name, pinned.name);
    assert.equal(partialSnapshot.pinned.find(row => row.id === other.id)?.name, newHealthyTitle, 'A healthy row was skipped when another project failed');
    failProjectList = false;
    await evaluate('refreshProjects()');
    assert.equal(await evaluate(`document.querySelector('[data-thread-id="remote-grouped"]:enabled')?.textContent`), 'Updated remote title');
    assert.equal(await evaluate(`!!document.querySelector('[data-thread-id="remote-removed"]')`), false);
    await evaluate(`document.querySelector('[data-thread-id="remote-grouped"]').onclick()`);
    const messageIds = `[...$('messages').querySelectorAll('.message')].map(row => row.dataset.itemId)`;
    assert.deepEqual(await evaluate(messageIds), itemIds(remoteHistory.slice(-8)));
    await evaluate('loadOlderTurns()');
    assert.deepEqual(await evaluate(messageIds), itemIds(remoteHistory));
    const completed = { id: 'remote-completed-after-load', status: 'completed', items: [
      { type: 'agentMessage', id: 'latest-remote-reply', text: 'Reply finished after loading' }
    ] };
    remoteHistory.push(completed);
    const savedMessages = itemIds(remoteHistory.slice(-8));
    await evaluate(`(() => {
      const turn = ${JSON.stringify(completed)}, turnId = turn.id, threadId = state.thread.id;
      handleNotification({ method: 'turn/started', params: { threadId, turn: { id: turnId } } });
      handleNotification({ method: 'item/completed', params: { threadId, turnId, item: turn.items[0] } });
      handleNotification({ method: 'turn/completed', params: { threadId, turn } });
    })()`);
    await waitFor(`readOfflineHistory([accessKey(), 'remote-grouped']).then(snapshot => snapshot?.turns.at(-1)?.id === 'remote-completed-after-load')`);
    await close();

    let offline;
    connectionGate = new Promise((_resolve, reject) => { offline = reject; });
    const beforeOffline = calls.length, beforeImages = imageReads;
    await open(false, 'state.connecting && !state.connected');
    assert.equal(await evaluate(`!!document.querySelector('[data-thread-id="remote-grouped"]:enabled')`), true);
    await evaluate(`document.querySelector('[data-thread-id="remote-grouped"]').onclick()`);
    assert.deepEqual(await evaluate(messageIds), savedMessages, 'Cached history did not retain the latest eight turns in timeline order');
    assert.match(await evaluate(`$('messages').textContent`), /Saved remote reply/);
    assert.match(await evaluate(`$('messages').textContent`), /Reply finished after loading/);
    assert.equal(await evaluate(`!!$('messages').querySelector('img')`), false);
    assert.equal(await evaluate(`$('prompt').disabled || !$('send').disabled || !$('older-turns').hidden`), false);
    window.webContents.send('notification', { method: 'connection/closed', params: { message: 'SSH server unavailable' } });
    offline(new Error('SSH server unavailable'));
    await waitFor(`!state.connecting && $('server-status').textContent === 'Offline'`);
    assert.equal(await evaluate(`$('settings-dialog').open`), false);
    await evaluate(`(async () => {
      $('prompt').value = 'Draft typed without the remote server';
      $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
      await send();
    })()`);
    assert.equal(calls.length, beforeOffline, 'Reading or drafting a cached chat made a remote RPC');
    assert.equal(imageReads, beforeImages, 'Viewing cached text tried to read a remote image');
    let finishCatalog, finishHistory;
    connectionGate = undefined;
    catalogGate = new Promise(resolve => { finishCatalog = resolve; });
    historyGate = new Promise(resolve => { finishHistory = resolve; });
    const reconnect = evaluate('connect(state.options)');
    await waitFor('state.connected && state.connecting');
    assert.deepEqual(await evaluate(messageIds), savedMessages, 'The timeline disappeared while refreshing the sidebar');
    assert.equal(await evaluate(`$('messages').querySelector('.edit-message').disabled`), true, 'Cached text can be edited before live history loads');
    finishCatalog();
    await waitFor('state.connected && state.loading');
    assert.deepEqual(await evaluate(messageIds), savedMessages, 'The timeline disappeared while requesting live history');
    finishHistory(new Error('Remote history service temporarily unavailable'));
    await reconnect;
    assert.equal(await evaluate(`state.thread?.id`), grouped.id);
    assert.equal(await evaluate(`$('prompt').value`), 'Draft typed without the remote server');
    assert.deepEqual(await evaluate(messageIds), savedMessages, 'A failed live history request cleared saved messages');
    assert.match(await evaluate(`$('activity').textContent`), /Live history unavailable/);
    historyGate = undefined;
    failThreadRead = true;
    await evaluate(`document.querySelector('[data-thread-id="remote-grouped"]').onclick()`);
    assert.deepEqual(await evaluate(messageIds), savedMessages, 'A failed metadata request cleared saved messages');
    await evaluate(`document.querySelector('[data-thread-id="remote-other"]').onclick()`);
    await evaluate(`document.querySelector('[data-thread-id="remote-grouped"]').onclick()`);
    assert.deepEqual(await evaluate(messageIds), savedMessages, 'Opening a chat during a history outage did not restore cached text');
    failThreadRead = false;
    completed.items[0].text = 'Reply read again from the remote server';
    await evaluate(`document.querySelector('[data-thread-id="remote-grouped"]').onclick()`);
    assert.deepEqual(await evaluate(messageIds), savedMessages);
    assert.match(await evaluate(`$('messages').textContent`), /Reply read again from the remote server/);
    assert.equal(await evaluate(`state.offlineHistory`), null);
    assert.equal(await evaluate(`$('prompt').value`), 'Draft typed without the remote server');
    assert.equal(calls.filter(method => method === 'turn/start').length, 1, 'Reconnecting sent an offline draft automatically');
    await waitFor(`readOfflineHistory([accessKey(), 'remote-grouped']).then(snapshot => snapshot?.turns.at(-1)?.items[0].text === 'Reply read again from the remote server')`);

    await evaluate(`$('prompt').value = 'Draft being restored'; saveComposerDraft();`);
    failThreadRead = true;
    await assert.rejects(evaluate('restoreLastDraft()'), /Remote conversation metadata unavailable/);
    failThreadRead = false;
    let finishThreadRead;
    holdThreadRead = () => new Promise((_resolve, reject) => { finishThreadRead = reject; });
    const pendingRestore = evaluate('restoreLastDraft()');
    await waitFor(() => Boolean(finishThreadRead));
    await evaluate(`document.querySelector('[data-thread-id="remote-other"]').onclick()`);
    finishThreadRead(new Error('Original chat metadata unavailable'));
    await pendingRestore;
    holdThreadRead = undefined;
    assert.equal(await evaluate('state.thread?.id'), other.id);
    assert.equal(await evaluate(`$('error').hidden`), true, 'A failed restore showed an error after switching chats');

    await evaluate(`(async () => {
      await document.querySelector('[data-thread-id="remote-other"]').onclick();
      $('prompt').value = 'Draft for the chat selected during reconnect';
      $('prompt').dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    console.log('PASS remote chats reopen from local text history and keep offline drafts through reconnect without sending');
    await close();

    let finishConnection;
    connectionGate = new Promise(resolve => { finishConnection = resolve; });
    catalogGate = new Promise(resolve => { finishCatalog = resolve; });
    await open(false, 'state.connecting && !state.connected');
    await evaluate(`document.querySelector('[data-thread-id="remote-grouped"]').onclick()`);
    assert.deepEqual(await evaluate(messageIds), savedMessages, 'Refreshing paginated history changed the saved timeline');
    finishConnection();
    await waitFor('state.connected && state.connecting');
    await evaluate(`document.querySelector('[data-thread-id="remote-other"]:enabled').click()`);
    await waitFor('state.thread?.id === "remote-other" && !state.loading');
    finishCatalog();
    await waitFor(ready);
    assert.equal(await evaluate('state.thread?.id'), other.id, 'Reconnect replaced the chat selected during catalog loading');
    assert.equal(await evaluate(`$('prompt').value`), 'Draft for the chat selected during reconnect');
    console.log('PASS reconnect respects chat selection and ignores stale draft restore errors with paginated Codex history');
    await close();

    options = { ...options, host: 'test@another-sidebar.example' };
    connectionGate = new Promise(() => {});
    await open(false, 'state.connecting && !state.connected');
    assert.equal(await evaluate("$('threads').querySelectorAll('.thread').length"), 0, 'A different SSH profile displayed cached conversations');
    assert.equal(await evaluate(`readOfflineHistory([accessKey(), 'remote-grouped']).then(snapshot => !!snapshot)`), false);
    console.log('PASS remote startup shows cached projects, pins and conversations before SSH, keeps them visible until refresh, and scopes the cache by connection');
    await close(); fs.rmSync(directory, { recursive: true, force: true }); app.exit(0);
  } catch (error) { console.error(error); if (window) window.destroy(); fs.rmSync(directory, { recursive: true, force: true }); app.exit(1); }
});
