const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { once, EventEmitter } = require('node:events');
const { createInterface } = require('node:readline');
const { randomUUID } = require('node:crypto');
const { createCompanion, readConfig, recoverRunner } = require('../android/companion/server.cjs');
const { SharedScheduleDatabase } = require('../shared-schedules-host.cjs');

async function fixture(t, dispatchSchedules = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-mobile-'));
  const configPath = path.join(dir, 'config.json');
  const workspace = '/tmp/mobile-fixture';
  fs.writeFileSync(configPath, JSON.stringify({ desktopHost: 'tester@fixture', workspace, database: path.join(dir, 'sync.sqlite'), dispatchSchedules }));
  const config = readConfig(configPath, path.join(dir, 'm.sock'));
  const thread = { id: 'chat', cwd: workspace, createdAt: 1, status: { type: 'idle' } };
  const turns = [];
  const calls = [];
  const connections = [];
  class Agent extends EventEmitter {
    async connect() { this.ready = true; this.session = {}; }
    disconnect() { this.ready = false; }
    async call(method, params) {
      calls.push([method, params]);
      if (method === 'thread/list') return { data: [thread], nextCursor: null };
      if (method === 'thread/read' || method === 'thread/resume') return { thread };
      if (method === 'turn/start') {
        const turn = { id: randomUUID(), status: 'completed', items: [] };
        turns.push(turn);
        this.emit('notification', { method: 'turn/completed', params: { threadId: thread.id, turn } });
        return { turn };
      }
      throw new Error('Unexpected fixture agent call.');
    }
    async respond(id, value) { this.answer = { id, value }; }
  }
  const makeConnection = () => {
    const connection = new Agent();
    connections.push(connection);
    return connection;
  };
  let companion = createCompanion(config, makeConnection, message => assert.fail(message));
  const clients = new Set();
  const stop = async () => {
    for (const client of clients) client.destroy();
    clients.clear();
    await companion?.close();
    companion = null;
  };
  const restart = async () => {
    companion = createCompanion(config, makeConnection, message => assert.fail(message));
    await companion.start();
  };
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await companion.start();
  const connect = async () => {
    const socket = net.createConnection(config.socket);
    clients.add(socket);
    await once(socket, 'connect');
    const lines = createInterface({ input: socket });
    const events = new EventEmitter();
    const pending = new Map();
    let sequence = 0;
    lines.on('line', line => {
      const value = JSON.parse(line);
      if (value.notification) { events.emit('notification', value.notification); return; }
      const call = pending.get(value.id);
      pending.delete(value.id);
      if (value.error) call.reject(Object.assign(new Error(value.error), { requestNotSent: value.requestNotSent })); else call.resolve(value.result);
    });
    const rpc = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      socket.write(JSON.stringify({ id, method, params }) + '\n');
    });
    return { rpc, events, socket };
  };
  return { config, companion, connect, stop, restart, thread, calls, turns, connections };
}

test('mobile clients use the desktop profile for chat, pins, and shortcut revisions', { timeout: 10000 }, async t => {
  const f = await fixture(t);
  const first = await f.connect();
  const second = await f.connect();
  await assert.rejects(first.rpc('rpc', { method: 'thread/list', params: {} }), /Connect/);
  const hello = await first.rpc('initialize', { protocol: 1 });
  assert.equal(hello.machine, 'access:tester@fixture:22');
  assert.equal(hello.pid, undefined);
  const setup = await second.rpc('initialize', { protocol: 1, setupCheck: true });
  assert.equal(setup.pid, process.pid);
  assert.equal((await first.rpc('rpc', { method: 'thread/list', params: {} })).data[0].id, f.thread.id);
  await assert.rejects(first.rpc('rpc', { method: 'command/exec', params: {} }), /Unsupported/);
  await first.rpc('setPin', { threadId: f.thread.id, pinned: true });
  assert.deepEqual((await second.rpc('metadata')).pins, [f.thread.id]);
  await first.rpc('savePreferences', { patch: { messagePin: { threadId: f.thread.id, itemId: 'reply', turnId: 'turn', preview: 'Earlier reply', pinned: true } } });
  const syncedPin = (await second.rpc('metadata')).preferences.messagePins[hello.machine].chat[0];
  assert.equal(syncedPin.itemId, 'reply');
  assert.match(syncedPin.pinId, /^[a-f0-9-]{36}$/);
  await first.rpc('setPin', { threadId: f.thread.id, pinned: false });
  await first.rpc('savePreferences', { patch: { messagePin: { threadId: f.thread.id, itemId: 'reply', pinned: false } } });
  const unpinned = await second.rpc('metadata');
  assert.deepEqual(unpinned.pins, []);
  assert.deepEqual(unpinned.preferences.messagePins[hello.machine], {});
  const shortcuts = [{ id: 'test', label: 'Tests', prompt: 'Run tests', mode: 'fill' }, { id: 'review', label: 'Review', prompt: 'Review this' }];
  const preferences = await first.rpc('savePreferences', { patch: { shortcuts }, base: 0 });
  assert.ok(preferences.shortcutRevision > 0);
  assert.deepEqual((await second.rpc('metadata')).preferences.shortcuts, shortcuts);
  await assert.rejects(second.rpc('savePreferences', { patch: { shortcuts: [] }, base: 0 }), /another device/);
  const changed = [{ ...shortcuts[0], label: 'Updated tests' }, shortcuts[1]];
  await first.rpc('savePreferences', { patch: { shortcuts: changed }, base: preferences.shortcutRevision });
  const moved = await second.rpc('savePreferences', { patch: { shortcutMove: { id: 'review', targetId: 'test', after: false } } });
  assert.deepEqual(moved.shortcuts, [changed[1], changed[0]]);
  const unchanged = await second.rpc('savePreferences', { patch: { shortcutMove: { id: 'review', targetId: 'test', after: false } } });
  assert.equal(unchanged.shortcutRevision, moved.shortcutRevision);
  const next = once(first.events, 'notification');
  f.connections[1].emit('notification', { id: 'answer-id', method: 'item/tool/requestUserInput', params: { threadId: f.thread.id } });
  assert.equal((await next)[0].id, 'answer-id');
  await first.rpc('respond', { id: 'answer-id', result: { answers: {} } });
  assert.equal(f.connections[1].answer.id, 'answer-id');
});

test('a lost schedule runner can recover its identity and review an unconfirmed delivery on Android', { timeout: 10000 }, async t => {
  const f = await fixture(t, true);
  await f.companion.tick();
  assert.throws(() => recoverRunner(f.config), /Stop the companion/);
  const desktop = new SharedScheduleDatabase(f.config.database);
  try {
    const owner = desktop.getRunner(f.config.machine);
    const now = Date.now();
    const message = {
      machine: f.config.machine, thread: f.thread, text: 'Check delivery', images: [],
      input: [{ type: 'text', text: 'Check delivery' }], mode: 'default', access: { sandbox: 'read-only', approvalPolicy: 'never' },
      turnSettings: { threadId: f.thread.id }
    };
    const { id } = desktop.request('create', { message, hours: 1 }, 'desktop', now - 3601000).result;
    const { token } = desktop.request('claim', { id }, owner, now).result;
    desktop.request('begin', { id, token }, owner, now);
    desktop.request('finish', { id, token, status: 'unconfirmed' }, owner, now);

    await f.stop();
    assert.throws(() => recoverRunner(f.config), /existing runner file/);
    fs.renameSync(f.config.runnerFile, f.config.runnerFile + '.saved');
    await assert.rejects(f.restart(), /--recover-runner/);
    recoverRunner(f.config);
    assert.equal(JSON.parse(fs.readFileSync(f.config.runnerFile, 'utf8')).device, owner);
    await f.restart();
    const phone = await f.connect();
    await phone.rpc('initialize', { protocol: 1 });
    const [task] = await phone.rpc('schedules');
    assert.equal(task.id, id);
    assert.equal(task.shared, true);
    assert.equal(task.status, 'unconfirmed');
    assert.equal((await phone.rpc('scheduleDismiss', { id })).status, 'cancelled');
    assert.equal(desktop.get(id).dismissed, true);
    assert.equal(f.turns.length, 0);
  } finally { desktop.close(); }
});

test('shared mobile schedules are idempotent and delivered once by the server with the apps closed', { timeout: 10000 }, async t => {
  const f = await fixture(t, true);
  await f.companion.tick();
  const phone = await f.connect();
  const hello = await phone.rpc('initialize', { protocol: 1 });
  assert.equal(hello.serverScheduling, true);
  assert.equal(hello.scheduleRunNow, true);
  const id = randomUUID();
  const message = {
    machine: hello.machine, thread: f.thread, text: 'Review the test', images: [],
    input: [{ type: 'text', text: 'Review the test' }], mode: 'default', access: { sandbox: 'read-only', approvalPolicy: 'never' },
    turnSettings: { threadId: f.thread.id, cwd: f.thread.cwd, approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly' } }
  };
  const argumentsForCreate = { id, message, hours: 1 };
  await assert.rejects(phone.rpc('scheduleCreate', { ...argumentsForCreate, hours: -1 }), error => error.requestNotSent === true);
  assert.equal((await phone.rpc('scheduleCreate', argumentsForCreate)).id, id);
  assert.equal((await phone.rpc('scheduleCreate', argumentsForCreate)).id, id);
  assert.equal((await phone.rpc('schedules')).length, 1);
  const token = await phone.rpc('editLock', { threadId: f.thread.id });
  const now = Date.now();
  const runAt = new Date(now + 3600000).toISOString();
  assert.equal((await phone.rpc('scheduleEdit', { id, token, patch: { text: 'Run this offline', runAt } })).prompt, 'Run this offline');
  await assert.rejects(phone.rpc('scheduleRunNow', { id }), /Close the scheduled editor/);
  await phone.rpc('editLock', { threadId: f.thread.id, token });
  f.thread.status = { type: 'active' };
  await phone.rpc('scheduleRunNow', { id });
  assert.ok(Date.parse((await phone.rpc('schedules'))[0].runAt) <= Date.now());
  assert.equal(f.turns.length, 0);
  phone.socket.destroy();

  const desktop = new SharedScheduleDatabase(f.config.database);
  try {
    assert.equal(desktop.request('claim', { id }, 'desktop', now + 1000).result, null);
    await f.companion.tick();
    f.thread.status = { type: 'idle' };
    await f.companion.tick();
    await f.companion.tick();
    assert.equal(f.turns.length, 1);
    assert.equal(f.calls.find(([method]) => method === 'turn/start')[1].input[0].text, 'Run this offline');
    const saved = desktop.get(id);
    assert.equal(saved.status, 'sent');
    assert.equal(saved.active, false);
    assert.equal(saved.turnId, f.turns[0].id);
  } finally { desktop.close(); }
});

test('excess concurrent requests can retry on the same socket', { timeout: 10000 }, async t => {
  const f = await fixture(t);
  const phone = await f.connect();
  await phone.rpc('initialize', { protocol: 1 });
  let release;
  const parked = new Promise(resolve => { release = resolve; });
  f.connections.at(-1).call = () => parked;
  const reads = Array.from({ length: 24 }, () => phone.rpc('rpc', { method: 'thread/read', params: { threadId: f.thread.id } }));
  try { await assert.rejects(phone.rpc('metadata'), /Server busy.*Retry/); }
  finally { release({ thread: f.thread }); }
  assert.equal((await Promise.all(reads)).length, 24);
  assert.deepEqual((await phone.rpc('metadata')).pins, []);
});

function mobileBridge(sent, storage = new Map()) {
  const bridge = { postMessage: line => sent.push(JSON.parse(line)) };
  const window = { remoteAndroid: bridge, remoteCodexMobile: true };
  require('node:vm').runInNewContext(fs.readFileSync(require.resolve('../android/web/android.js'), 'utf8'), {
    window, TextEncoder, crypto: require('node:crypto').webcrypto,
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    document: { body: { classList: { toggle() {} } } }, setTimeout, clearTimeout, addEventListener() {}
  });
  return { bridge, window };
}

test('Android preserves the companion startup failure across SSH channel closure', async () => {
  const sent = [], notices = [];
  const { bridge, window } = mobileBridge(sent);
  const receive = value => bridge.onmessage({ data: JSON.stringify(value) });
  const close = message => receive({ notification: { method: 'connection/closed', params: { message } } });
  window.agent.onNotification(message => notices.push(message.params.message));
  const settings = window.agent.settings();
  receive({ id: sent.at(-1).id, result: { configured: true } });
  await settings;

  const first = window.agent.connect();
  assert.equal(sent.at(-1).method, 'app/connect');
  const missing = 'SSH connected, but the Android companion relay is missing.';
  receive({ id: sent.at(-1).id, result: true });
  close(missing);
  close('The Android companion connection closed.');
  await assert.rejects(first, error => error.message === missing);
  assert.equal(sent.some(request => request.method === 'initialize'), false);
  assert.deepEqual(notices, [missing]);

  const retry = window.agent.connect();
  receive({ id: sent.at(-1).id, result: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent.at(-1).method, 'initialize');
  receive({ id: sent.at(-1).id, error: 'Could not connect to the Codex daemon.' });
  await assert.rejects(retry, /Could not connect to the Codex daemon/);
  close('The Android companion connection closed.');
  assert.deepEqual(notices, [missing]);

  for (const closeBeforeRejection of [false, true]) {
    const interrupted = window.agent.connect();
    receive({ id: sent.at(-1).id, result: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sent.at(-1).method, 'initialize');
    receive({ id: sent.at(-1).id, error: 'Already closed', deliveryUnknown: true });
    if (closeBeforeRejection) close(missing);
    await assert.rejects(interrupted, { message: closeBeforeRejection ? missing : 'Already closed' });
    if (!closeBeforeRejection) close(missing);
    close('The Android companion connection closed.');
  }
  assert.deepEqual(notices, [missing, missing, missing]);
});

test('Android drains a burst in order and abandons unsent requests on disconnect', async () => {
  const sent = [];
  const { bridge, window } = mobileBridge(sent);
  const rpc = method => window.agent.rpc(method, {});
  const reply = request => bridge.onmessage({ data: JSON.stringify({ id: request.id, result: request.id }) });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const reads = Array.from({ length: 40 }, () => rpc('thread/read'));
  const initial = sent.length;
  assert.ok(initial > 0 && initial < 24);
  for (let i = 0; i < reads.length; i++) {
    reply(sent[i]);
    await settle();
    assert.ok(sent.length - i - 1 <= initial);
  }
  assert.deepEqual(await Promise.all(reads), sent.map(request => request.id));
  const partial = rpc('turn/start');
  bridge.onmessage({ data: JSON.stringify({ id: sent.at(-1).id, error: 'Broken pipe', deliveryUnknown: true }) });
  await assert.rejects(partial, error => error.sendUnconfirmed === true);
  const sentBeforeDisconnect = sent.length;
  const sends = Array.from({ length: initial + 1 }, () => rpc('turn/start'));
  bridge.onmessage({ data: JSON.stringify({ notification: { method: 'connection/closed', params: { message: 'Disconnected' } } }) });
  const outcomes = await Promise.allSettled(sends);
  assert.ok(outcomes.slice(0, initial).every(call => call.status === 'rejected' && call.reason.sendUnconfirmed));
  assert.equal(outcomes.at(-1).reason.requestNotSent, true);
  assert.equal(outcomes.at(-1).reason.sendUnconfirmed, undefined);
  assert.equal(sent.length, sentBeforeDisconnect + initial);
});


test('pausing one queued Android send cancels it until it reaches the bridge', async () => {
  const sent = [];
  const { bridge, window } = mobileBridge(sent);
  const rpc = window.agent.rpc;
  const reply = (request, result = 'ok') => bridge.onmessage({ data: JSON.stringify({ id: request.id, result }) });
  const reads = Array.from({ length: 12 }, () => rpc('thread/read', {}));
  const paused = new AbortController(), other = new AbortController();
  const dropped = rpc('turn/start', { threadId: 'paused' }, { signal: paused.signal });
  const kept = rpc('turn/start', { threadId: 'other' }, { signal: other.signal });
  const rejected = assert.rejects(dropped, error => error === paused.signal.reason);
  paused.abort();
  await rejected;
  assert.equal(sent.length, reads.length);
  sent.slice().forEach(request => reply(request));
  await Promise.all(reads);
  assert.deepEqual(sent.filter(request => request.params.method === 'turn/start').map(request => request.params.params.threadId), ['other']);
  other.abort();
  reply(sent.at(-1), 'accepted');
  assert.equal(await kept, 'accepted');
});

test('Android validates the serialized UTF-8 byte limit before queuing a request', { timeout: 2000 }, async () => {
  const sent = [];
  const { bridge, window } = mobileBridge(sent);
  const send = text => window.agent.rpc('turn/start', { text });
  const empty = { id: 1, method: 'rpc', params: { method: 'turn/start', params: { text: '' } } };
  const room = 1024 * 1024 - Buffer.byteLength(JSON.stringify(empty));
  const text = 'é'.repeat(Math.floor(room / 2)) + 'a'.repeat(room % 2);
  const accepted = send(text);
  assert.equal(Buffer.byteLength(JSON.stringify(sent[0])), 1024 * 1024);
  bridge.onmessage({ data: JSON.stringify({ id: 1, result: 'accepted' }) });
  assert.equal(await accepted, 'accepted');

  const reads = Array.from({ length: 12 }, () => window.agent.rpc('thread/read', {}));
  try {
    for (const oversized of [text + 'é', 'x'.repeat(1024 * 1024)]) {
      await assert.rejects(send(oversized), error => error.requestNotSent && /1 MiB/.test(error.message));
    }
    assert.equal(sent.length, 13);
  } finally {
    bridge.onmessage({ data: JSON.stringify({ notification: { method: 'connection/closed', params: { message: 'Disconnected' } } }) });
    await Promise.allSettled(reads);
  }
});

test('Android schedules retain compact retry IDs and skip oversized requests', { timeout: 3000 }, async () => {
  const journal = 'android-schedule-requests';
  const machine = 'test-server';
  const message = { thread: { id: 'thread' }, input: [{ type: 'text', text: 'previous pending message' }] };
  const legacyKey = JSON.stringify([machine, 'thread', 1, message.input, null]);
  const storage = new Map([[journal, JSON.stringify([{ key: legacyKey, id: 'previous-id' }])]]);
  const sent = [];
  const { bridge, window } = mobileBridge(sent, storage);
  const until = async (ready, description) => {
    for (let i = 0; !ready() && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(ready(), description);
  };
  const takeRequest = async method => {
    await until(() => sent.length, 'Expected bridge request ' + method);
    const call = sent.shift();
    assert.equal(call.method, method);
    return call;
  };
  const respond = (call, fields) => bridge.onmessage({ data: JSON.stringify({ id: call.id, ...fields }) });
  const settings = window.agent.settings();
  respond(await takeRequest('app/settings'), { result: { configured: true } });
  await settings;
  const connection = window.agent.connect();
  respond(await takeRequest('app/connect'), { result: true });
  respond(await takeRequest('initialize'), { result: { machine } });
  await connection;

  await until(() => /^[0-9a-f]{64}$/.test(JSON.parse(storage.get(journal))[0].key), 'Legacy retry record was not compacted');
  const first = window.agent.scheduleMessage(message, 1);
  const replay = await takeRequest('scheduleCreate');
  assert.equal(replay.params.id, 'previous-id');
  respond(replay, { result: { id: 'previous-id' } });
  await first;

  const short = { ...message, input: [{ type: 'text', text: 'private prompt' }] };
  const scheduling = window.agent.scheduleMessage(short, 2);
  const scheduled = await takeRequest('scheduleCreate');
  const entries = JSON.parse(storage.get(journal));
  assert.equal(entries.length, 1);
  assert.match(entries[0].key, /^[0-9a-f]{64}$/);
  assert.equal(entries[0].id, scheduled.params.id);
  respond(scheduled, { error: 'Timed out' });
  await assert.rejects(scheduling, /Timed out/);
  for (const text of ['x'.repeat(1024 * 1024), '界'.repeat(360000)]) {
    await assert.rejects(window.agent.scheduleMessage({ ...short, input: [{ text }] }, 2), err => err.requestNotSent === true);
    assert.deepEqual(JSON.parse(storage.get(journal)), entries);
    assert.equal(sent.length, 0);
  }
  const rejectSchedule = async (payload, error) => {
    const attempt = window.agent.scheduleMessage(payload, 2);
    const call = await takeRequest('scheduleCreate');
    respond(call, error);
    await assert.rejects(attempt);
    return call.params.id;
  };
  for (let i = 0; i < 100; i++) {
    await rejectSchedule({ ...short, input: [{ text: 'Rejected ' + i }] }, { error: 'Server busy', requestNotSent: true });
  }
  assert.deepEqual(JSON.parse(storage.get(journal)), entries);
  assert.equal(await rejectSchedule(short, { error: 'Server busy', requestNotSent: true }), scheduled.params.id);
  assert.deepEqual(JSON.parse(storage.get(journal)), entries);

  // Older entries may all have been accepted before their connections dropped.
  const unresolved = Array.from({ length: 99 }, (_, i) => ({ key: String(i).padStart(64, '0'), id: randomUUID() }));
  storage.set(journal, JSON.stringify([...entries, ...unresolved]));
  await rejectSchedule({ ...short, input: [{ text: 'One more' }] }, { error: 'Disconnected', deliveryUnknown: true });
  assert.equal(JSON.parse(storage.get(journal)).length, 101);
  const retry = window.agent.scheduleMessage(short, 2);
  const retried = await takeRequest('scheduleCreate');
  assert.equal(retried.params.id, scheduled.params.id);
  respond(retried, { result: { id: scheduled.params.id } });
  await retry;
  const remaining = JSON.parse(storage.get(journal));
  assert.equal(remaining.length, 100);
  assert.deepEqual(remaining.slice(0, 99), unresolved);
  assert.ok(remaining.every(entry => entry.id !== scheduled.params.id));
});
