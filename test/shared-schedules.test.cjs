const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SharedSchedules } = require('../shared-schedules.cjs');
const { SharedScheduleDatabase, leaseMs } = require('../shared-schedules-host.cjs');
const { ScheduleStore } = require('../scheduler.cjs');

const initialTime = Date.UTC(2026, 10, 15, 12);
const machine = 'access:local';
const options = { enabled: true, host: 'schedule-host', port: 22, key: '' };
function message(threadId = 'same-local-chat', text = 'Check the deployment') {
  return { machine, thread: { id: threadId, cwd: '/work/project', name: 'Local chat' }, text, images: [], input: [{ type: 'text', text }], access: { sandbox: 'read-only', approvalPolicy: 'on-request' }, mode: 'default', turnSettings: { threadId, model: 'saved-model' } };
}
function nativeConnection(owner) {
  return {
    ready: true, session: {}, calls: [], turns: [],
    lookup: (_method, params) => ({ id: params.threadId, cwd: '/work/project', status: { type: 'idle' } }),
    async call(method, params) {
      this.calls.push({ method, params: structuredClone(params) });
      if (method === 'thread/read' || method === 'thread/resume') {
        const thread = this.lookup(method, params);
        return { thread: thread && { ...thread, ...(params.includeTurns ? { turns: structuredClone(this.turns) } : {}) } };
      }
      assert.equal(method, 'turn/start');
      const turn = { id: owner + '-turn-' + (this.turns.length + 1), status: 'inProgress' };
      this.turns.push(turn); return { turn: { ...turn } };
    }
  };
}
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-codex-schedule-coordinator-'));
  const database = new SharedScheduleDatabase(path.join(directory, 'shared.sqlite'));
  const clients = [], databases = [database], clock = { value: initialTime };
  t.after(() => {
    for (const client of clients) client.shared.close();
    for (const db of databases) db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const request = (method, params = {}, owner = 'seed') => database.request(method, params, owner, clock.value).result;
  const seed = (id, threadId) => request('create', { id, message: message(threadId), hours: 1 });
  function client(owner, connection = nativeConnection(owner)) {
    const db = new SharedScheduleDatabase(path.join(directory, 'shared.sqlite')); databases.push(db);
    const bridge = {
      child: {}, calls: [], before: null, after: null,
      async connect() { this.child ||= {}; },
      now: () => clock.value,
      async call(method, params = {}) {
        this.calls.push({ method, params: structuredClone(params) });
        await this.before?.(method, params);
        const result = db.request(method, params, owner, clock.value).result;
        await this.after?.(method, params, result);
        return structuredClone(result);
      },
      close() { this.child = null; }
    };
    const file = path.join(directory, owner + '-shared.json');
    const store = new ScheduleStore(path.join(directory, owner + '-local.json'));
    const shared = new SharedSchedules({ file, store, bridge, connection, machine: () => machine, blocked: () => false, dispatching: new Set(), available: () => true });
    const result = { shared, store, bridge, connection, file }; clients.push(result); return result;
  }
  return { directory, database, clock, request, seed, client };
}
const sends = client => client.connection.calls.filter(call => call.method === 'turn/start');

test('eight unchanged polls use eight fetches with no cache writes or UI notifications, while real changes and recovery still publish', async t => {
  const f = fixture(t), a = f.client('computer-a'); await a.shared.configure(options);
  const save = a.shared.save.bind(a.shared); let writes = 0, notices = 0;
  a.shared.save = () => { writes++; save(); }; a.shared.changed = () => notices++;
  a.bridge.calls.length = 0;
  for (let index = 0; index < 8; index++) { f.clock.value += 15000; await a.shared.tick(); }
  assert.equal(a.bridge.calls.filter(call => call.method === 'list' && !call.params.due).length, 8);
  assert.equal(writes, 0); assert.equal(notices, 0);
  f.seed('new-task'); await a.shared.tick();
  assert.equal(writes, 1); assert.equal(notices, 1);
  assert.equal(JSON.parse(fs.readFileSync(a.file)).tasks[0].id, 'new-task');
  f.request('cancel', { id: 'new-task' }); await a.shared.tick();
  assert.equal(writes, 2); assert.equal(notices, 2);
  assert.equal(a.shared.tasks()[0].status, 'cancelled');
  a.shared.failed(new Error('Offline')); a.shared.failed(new Error('Offline'));
  assert.equal(notices, 3); await a.shared.tick();
  assert.equal(writes, 2); assert.equal(notices, 4); assert.equal(a.shared.settings().error, null);
});

test('a failed cache write retries unchanged server data before reporting recovery, then resumes skipping unchanged saves', async t => {
  const f = fixture(t), a = f.client('computer-a'); await a.shared.configure(options);
  f.seed('retry-cache'); const previous = fs.readFileSync(a.file, 'utf8');
  const rename = fs.renameSync; let attempts = 0;
  fs.renameSync = (source, destination) => {
    if (destination === a.file && ++attempts === 1) throw new Error('Temporary cache write failure');
    return rename(source, destination);
  };
  try {
    await a.shared.tick();
    assert.match(a.shared.settings().error, /Temporary cache write failure/);
    assert.equal(fs.readFileSync(a.file, 'utf8'), previous);
    await a.shared.tick();
    assert.equal(attempts, 2); assert.equal(a.shared.settings().error, null);
    assert.equal(JSON.parse(fs.readFileSync(a.file)).tasks[0].id, 'retry-cache');
    await a.shared.tick(); assert.equal(attempts, 2);
  } finally { fs.renameSync = rename; }
});

function liveStatus(client, forceActive = false) {
  client.connection.lookup = (_method, params) => ({ id: params.threadId, cwd: '/work/project', status: { type: client.connection.turns.some(turn => forceActive || turn.status === 'inProgress') ? 'active' : 'idle' } });
}
const histories = client => client.connection.calls.filter(call => call.method === 'thread/read' && call.params.includeTurns);

test('completion events finish scheduled runs durably without full-history reads during normal execution', async t => {
  const f = fixture(t); f.seed('event-driven'); const a = f.client('computer-a'); liveStatus(a);
  await a.shared.configure(options); f.clock.value += 3600000; await a.shared.tick();
  for (let index = 0; index < 8; index++) { f.clock.value += 15000; await a.shared.tick(); }
  assert.equal(sends(a).length, 1); assert.equal(histories(a).length, 0);
  assert.equal(f.request('list')[0].active, true);
  const save = a.shared.save.bind(a.shared); let writes = 0;
  a.shared.save = () => { writes++; save(); };
  a.connection.turns[0].status = 'completed';
  a.shared.completed({ threadId: 'same-local-chat', turn: a.connection.turns[0] });
  a.shared.completed({ threadId: 'same-local-chat', turn: a.connection.turns[0] });
  assert.equal(writes, 1);
  assert.equal(JSON.parse(fs.readFileSync(a.file)).receipts[0].completed, true);
  await a.shared.tick();
  assert.equal(histories(a).length, 0); assert.equal(f.request('list')[0].active, false);
  assert.equal(a.shared.state.receipts.length, 0); assert.equal(a.shared.receiptChecks.size, 0);
});

test('a completion arriving during a lightweight status request releases delivery without starting a full-history request', async t => {
  const f = fixture(t); f.seed('completion-race'); const a = f.client('computer-a'); liveStatus(a);
  await a.shared.configure(options); f.clock.value += 3600000; await a.shared.tick();
  const call = a.connection.call.bind(a.connection); let arrived = false;
  a.connection.call = async (method, params, ...args) => {
    const snapshot = await call(method, params, ...args);
    if (!arrived && method === 'thread/read' && params.includeTurns === false) {
      arrived = true; a.connection.turns[0].status = 'completed';
      a.shared.completed({ threadId: 'same-local-chat', turn: a.connection.turns[0] });
    }
    return snapshot;
  };
  await a.shared.tick();
  assert.equal(arrived, true); assert.equal(histories(a).length, 0); assert.equal(sends(a).length, 1);
  assert.equal(f.request('list')[0].active, false); assert.equal(a.shared.state.receipts.length, 0);
});

test('a missed completion event recovers from an idle status without waiting for the history fallback', async t => {
  const f = fixture(t); f.seed('missed-event'); const a = f.client('computer-a'); liveStatus(a);
  await a.shared.configure(options); f.clock.value += 3600000; await a.shared.tick();
  a.connection.turns[0].status = 'completed'; await a.shared.tick();
  assert.equal(histories(a).length, 1); assert.equal(sends(a).length, 1);
  assert.equal(f.request('list')[0].active, false); assert.equal(a.shared.state.receipts.length, 0);
});

test('stale active status gets a bounded history fallback, and reconnect or wake forces recovery immediately', async t => {
  for (const trigger of ['fallback', 'session', 'wake']) {
    const f = fixture(t); f.seed(trigger); const a = f.client('computer-a'); liveStatus(a, true);
    await a.shared.configure(options); f.clock.value += 3600000; await a.shared.tick();
    a.connection.turns[0].status = 'interrupted';
    await a.shared.tick(); assert.equal(histories(a).length, 0);
    if (trigger === 'fallback') f.clock.value += 5 * 60000;
    if (trigger === 'session') a.connection.session = {};
    if (trigger === 'wake') a.shared.receiptChecks.clear();
    await a.shared.tick();
    assert.equal(histories(a).length, 1); assert.equal(sends(a).length, 1);
    assert.equal(f.request('list')[0].active, false); assert.equal(a.shared.state.receipts.length, 0);
  }
});

test('migrating a pending upload publishes its shared row even when the following fetch is unchanged', async t => {
  const f = fixture(t), a = f.client('computer-a'); await a.shared.configure(options);
  const task = a.store.enqueue(message(), 1, initialTime); let notices = 0;
  a.shared.changed = () => notices++;
  await a.shared.tick();
  assert.equal(notices, 1); assert.equal(a.shared.summaries()[0].shared, true);
  assert.equal(a.store.get(task.id).sharedImported, true);
});

test('retrying a local schedule after enabling sharing reuses its imported task', async t => {
  const f = fixture(t), a = f.client('computer-a');
  const draft = { ...message(), draftId: 'recovered-local-draft' };
  const original = a.store.enqueue(draft, 2, initialTime);
  await a.shared.configure(options);
  await a.shared.migrate();
  assert.equal(a.store.get(original.id).message, null);
  assert.equal((await a.shared.create(draft, 2)).id, original.id);
  await assert.rejects(a.shared.create({ ...draft, text: 'Edited', input: [{ type: 'text', text: 'Edited' }] }, 2), /already exists for this draft/);
  assert.deepEqual(f.request('list').map(task => [task.id, task.prompt]), [[original.id, draft.text]]);
});

for (const state of ['pending', 'sent', 'retired']) test(`a pre-upgrade imported schedule is recovered by its server-side draft ID when ${state}`, async t => {
  const f = fixture(t), a = f.client('computer-a');
  await a.shared.configure(options);
  const draft = { ...message(), draftId: 'pre-upgrade-draft' };
  const original = new ScheduleStore().enqueue(draft, 2, initialTime);
  delete original.sourceId;
  delete original.requestHash;
  f.database.put(original, initialTime);
  a.store.save([{ ...original, sharedTo: a.shared.key, sharedImported: true, message: null }]);
  if (state !== 'pending') {
    f.clock.value = Date.parse(original.runAt);
    const { token } = f.request('claim', { id: original.id }, 'runner');
    const receipt = { id: original.id, token, turnId: 'first-delivery' };
    f.request('begin', receipt, 'runner');
    f.request('finish', { ...receipt, status: 'sent' }, 'runner');
    f.request('complete', receipt, 'runner');
    if (state === 'retired') f.clock.value += 8 * 86400000;
  }
  await assert.rejects(a.shared.create({ ...draft, input: [{ type: 'text', text: 'Changed text' }] }, 2), /already exists for this draft/);
  const replay = await a.shared.create(draft, 2);
  assert.equal(replay.id, original.id);
  assert.equal(Boolean(replay.retired), state === 'retired');
  assert.equal((await a.shared.create(draft, 2)).id, original.id);
  assert.equal(a.store.list().length, 1);
  assert.deepEqual(f.request('list').map(task => task.id), state === 'retired' ? [] : [original.id]);
  assert.ok(a.store.get(original.id).sourceId);
  assert.equal(a.bridge.calls.filter(call => call.method === 'import').length, 0);
});

test('a retry stays available when older shared storage already discarded its draft identity', async t => {
  const f = fixture(t), a = f.client('computer-a');
  await a.shared.configure(options);
  const draft = { ...message(), draftId: 'unknown-pre-upgrade-draft', scheduleHours: 2 };
  const original = new ScheduleStore().enqueue(draft, 2, initialTime);
  delete original.sourceId;
  delete original.requestHash;
  const cleared = { ...original, status: 'sent', message: null };
  f.database.put(cleared, initialTime);
  a.store.save([{ ...cleared, sharedTo: a.shared.key, sharedImported: true }]);
  await assert.rejects(a.shared.create(draft, 2), /Your draft was kept/);
  assert.deepEqual(f.request('list').map(task => [task.id, task.status]), [[original.id, 'sent']]);
  assert.equal(a.store.list().length, 1);
  assert.equal(a.bridge.calls.filter(call => call.method === 'import').length, 0);
});

test('an identifiable older schedule does not block a different desktop draft retry', async t => {
  const f = fixture(t), a = f.client('computer-a');
  await a.shared.configure(options);
  const oldDraft = { ...message(), draftId: 'older-draft' };
  const { sourceId, requestHash, ...original } = new ScheduleStore().enqueue(oldDraft, 2, initialTime);
  f.database.put(original, initialTime);
  a.store.save([{ ...original, sharedTo: a.shared.key, sharedImported: true, message: null }]);

  const retry = { ...message(), draftId: 'another-draft', scheduleHours: 2 };
  const accepted = await a.shared.create(retry, retry.scheduleHours);
  assert.notEqual(accepted.id, original.id);
  assert.equal((await a.shared.create(retry, retry.scheduleHours)).id, accepted.id);
  assert.deepEqual(f.request('list').map(task => task.id).sort(), [original.id, accepted.id].sort());
  assert.equal(a.bridge.calls.filter(call => call.method === 'import').length, 1);
});

test('desktop reconciles a schedule accepted between draft lookup and import', async t => {
  const f = fixture(t), a = f.client('computer-a'); await a.shared.configure(options);
  const draft = { ...message(), draftId: 'racing-draft', scheduleHours: 1 };
  a.bridge.after = method => {
    if (method === 'find-draft-schedule') f.request('create', { id: 'companion-task', message: draft, hours: 1 });
  };
  assert.equal((await a.shared.create(draft, 1)).id, 'companion-task');
  const [outbox] = a.store.list();
  assert.equal(outbox.sharedImported, true);
  assert.equal(outbox.message, null);
  assert.deepEqual(a.shared.summaries().map(task => task.id), ['companion-task']);
  a.bridge.after = null;
  await a.shared.runNow(outbox.id, machine);
  assert.equal(f.request('list')[0].runAt, new Date(initialTime).toISOString());
  assert.equal((await a.shared.create({ ...draft, scheduleHours: undefined }, 1)).id, 'companion-task');
  assert.equal(f.request('list').length, 1);
});

test('a legacy import acknowledges a duplicate while unrelated due messages still run', async t => {
  const f = fixture(t), a = f.client('computer-a'); await a.shared.configure(options);
  const draft = { ...message(), draftId: 'legacy-retry' };
  f.request('create', { id: 'accepted', message: draft, hours: 1 });
  const outbox = a.store.enqueue(draft, 1, initialTime, a.shared.key);
  const call = a.bridge.call.bind(a.bridge);
  a.bridge.call = (method, params) => method === 'import' ? f.database.put(params.task, f.clock.value) : call(method, params);
  f.seed('other-due', 'other-chat');
  f.clock.value += 3600000;
  await a.shared.tick();
  assert.equal(a.store.get(outbox.id).sharedImported, true);
  assert.equal(f.database.get(outbox.id).status, 'duplicate');
  assert.equal(f.database.get('other-due').status, 'sent');
});

test('dismissing a parked outbox after import recovery leaves the original unconfirmed delivery alone', async t => {
  const f = fixture(t), a = f.client('computer-a'); await a.shared.configure(options);
  const draft = { ...message(), draftId: 'parked-retry' };
  const original = f.request('create', { id: 'accepted', message: draft, hours: 1 });
  const outbox = a.store.enqueue(draft, 1, initialTime, a.shared.key);
  f.database.put(outbox, initialTime);
  await a.shared.migrate();
  assert.equal(a.store.get(outbox.id).sharedId, original.id);
  f.clock.value = Date.parse(original.runAt);
  const { token } = f.request('claim', { id: original.id });
  f.request('begin', { id: original.id, token });
  f.request('finish', { id: original.id, token, status: 'unconfirmed' });
  await a.shared.mutation('dismiss', { id: outbox.id });
  assert.equal(f.database.get(outbox.id).dismissed, true);
  assert.equal(f.database.get(original.id).status, 'unconfirmed');
});

test('a full page of older duplicates cannot hide due schedules or unresolved deliveries', async t => {
  const f = fixture(t), a = f.client('computer-a'); await a.shared.configure(options);
  const task = f.seed('due', 'ready-chat');
  const uncertain = f.seed('uncertain', 'blocked-chat');
  const active = f.seed('active', 'active-chat');
  f.clock.value = Date.parse(task.runAt);
  for (const [delivery, status] of [[uncertain, 'unconfirmed'], [active, 'sent']]) {
    const { token } = f.request('claim', { id: delivery.id });
    f.request('begin', { id: delivery.id, token });
    f.request('finish', { id: delivery.id, token, status, turnId: 'active-turn' });
  }
  f.clock.value += leaseMs + 1;
  const parked = { ...task, status: 'duplicate', runAt: new Date(initialTime).toISOString() };
  f.database.db.exec('BEGIN');
  for (let i = 0; i < 2000; i++) f.database.put({ ...parked, id: 'parked-' + i }, initialTime);
  f.database.db.exec('COMMIT');
  await a.shared.tick();
  assert.equal(f.database.get(task.id).status, 'sent');
  assert.equal(sends(a).length, 1);
  assert.equal(a.shared.summaries().find(task => task.id === uncertain.id)?.status, 'unconfirmed');
  assert.equal(a.shared.summaries().find(task => task.id === active.id)?.needsReview, true);
  await a.shared.mutation('dismiss', { id: uncertain.id });
  assert.equal(f.database.get(uncertain.id).dismissed, true);
});

test('pending work runs before fetching a paged backlog of long unconfirmed messages', async t => {
  const f = fixture(t), a = f.client('computer-a'); await a.shared.configure(options);
  const task = f.seed('due', 'ready-chat');
  const prompt = 'Long message '.repeat(3000);
  f.database.db.exec('BEGIN');
  for (let i = 0; i < 501; i++) {
    f.database.put({ ...task, id: 'unconfirmed-' + i, threadId: 'chat-' + i, status: 'unconfirmed', prompt }, initialTime);
  }
  f.database.db.exec('COMMIT');
  f.clock.value = Date.parse(task.runAt);
  a.bridge.before = (method, params) => {
    if (method === 'list' && !params.due) throw new Error('Schedule display temporarily unavailable');
  };
  await a.shared.tick();
  assert.equal(f.database.get(task.id).status, 'sent');
  assert.match(a.shared.settings().error, /display temporarily unavailable/);
  a.bridge.before = null;
  await a.shared.refresh();
  assert.equal(a.shared.summaries().filter(task => task.status === 'unconfirmed').length, 501);
  assert.ok(a.shared.summaries().find(task => task.id === 'unconfirmed-500').prompt.length < prompt.length);
  assert.equal(f.database.get('unconfirmed-500').prompt, prompt);
  const displayResponses = [];
  a.bridge.after = (method, params, result) => {
    if (method === 'list' && !params.due) displayResponses.push(result);
  };
  await a.shared.tick();
  assert.deepEqual(displayResponses, [{ unchanged: true, revision: a.shared.listRevision }]);
  await a.shared.mutation('dismiss', { id: 'unconfirmed-500' });
  assert.equal(f.database.get('unconfirmed-500').dismissed, true);
});

test('an older paged refresh cannot overwrite the cache after a newer cancellation', async t => {
  const f = fixture(t), a = f.client('computer-a');
  const scheduled = f.seed('first', 'ready-chat');
  f.database.db.exec('BEGIN');
  for (let i = 0; i < 500; i++) f.database.put({ ...scheduled, id: 'parked-' + i, status: 'duplicate' }, initialTime);
  f.database.db.exec('COMMIT');
  await a.shared.configure(options);
  f.seed('another', 'other-chat');
  const paused = Promise.withResolvers(), resume = Promise.withResolvers();
  a.bridge.after = async (method, params) => {
    if (method === 'list' && params.after) {
      a.bridge.after = null;
      paused.resolve();
      await resume.promise;
    }
  };
  const older = a.shared.refresh();
  try {
    await paused.promise;
    await a.shared.mutation('cancel', { id: scheduled.id });
  } finally {
    resume.resolve();
    await older;
  }
  assert.equal(a.shared.tasks().find(task => task.id === scheduled.id).status, 'cancelled');
  const saved = JSON.parse(fs.readFileSync(a.file, 'utf8'));
  assert.equal(saved.tasks.find(task => task.id === scheduled.id).status, 'cancelled');
});

test('an upload conflict preserves the edited outbox and allows later schedules to sync', async t => {
  const f = fixture(t), a = f.client('computer-a'); await a.shared.configure(options);
  const draft = { ...message(), draftId: 'competing-edits' };
  f.request('create', { id: 'already-scheduled', message: draft, hours: 1 });
  const edited = { ...draft, text: 'Changed text', input: [{ type: 'text', text: 'Changed text' }] };
  await assert.rejects(a.shared.create(edited, 1), /already exists for this draft/);
  const [outbox] = a.store.list();
  assert.deepEqual(outbox.message, edited);
  assert.equal(a.shared.owns(outbox.id), false);
  await assert.rejects(a.shared.runNow(outbox.id, machine), /already exists for this draft/);
  const later = a.store.enqueue({ ...message(), draftId: 'unrelated-draft' }, 1, initialTime, a.shared.key);
  await a.shared.tick();
  assert.deepEqual(new Set(f.request('list').map(task => task.id)), new Set(['already-scheduled', later.id]));
  assert.ok(a.store.get(outbox.id).sharedConflict);
});

test('settings expose the folder and storage info, and a folder change cannot orphan pending shared work', async t => {
  const f = fixture(t), a = f.client('computer-a');
  await a.shared.configure({ ...options, folder: '/srv/shared schedules' });
  assert.equal(a.shared.settings().folder, '/srv/shared schedules');
  assert.equal((await a.shared.storageInfo()).directory, f.directory);
  f.seed('pending'); await a.shared.refresh();
  await assert.rejects(a.shared.configure({ ...options, folder: '/srv/different-folder' }), /Cancel or finish/);
  assert.equal(a.shared.settings().folder, '/srv/shared schedules');
});

for (const failure of ['before', 'after']) test(`an interrupted upload ${failure} server acceptance blocks destination changes across restart`, async t => {
  const f = fixture(t), a = f.client('computer-a');
  await a.shared.configure(options);
  a.bridge[failure] = method => { if (method === 'import') throw new Error('Upload interrupted'); };
  const task = await a.shared.create(message(), 1);
  const originalKey = a.shared.key;
  const originalSettings = fs.readFileSync(a.file, 'utf8');
  const originalTask = a.store.get(task.id);
  assert.equal(a.shared.tasks().length, 0);
  assert.equal(originalTask.sharedTo, originalKey); assert.notEqual(originalTask.sharedImported, true);
  a.shared.close();
  const reopened = f.client('computer-a');
  for (const destination of [{ ...options, folder: '/srv/new-folder' }, { ...options, host: 'another-server' }, { ...options, port: 2200 }]) {
    await assert.rejects(reopened.shared.configure(destination), /upload|sync/i);
    assert.equal(reopened.shared.key, originalKey);
    assert.equal(fs.readFileSync(reopened.file, 'utf8'), originalSettings);
    assert.deepEqual(reopened.store.get(task.id), originalTask);
  }
  assert.equal(reopened.bridge.calls.length, 0);
  // Same destination still allows updating connection settings and retrying the saved upload.
  await reopened.shared.configure({ ...options, key: '/keys/repaired-key' });
  await reopened.shared.migrate(); await reopened.shared.refresh();
  assert.equal(f.request('list').length, 1); assert.equal(f.request('list')[0].id, task.id);
  assert.equal(reopened.store.get(task.id).sharedImported, true);
  f.clock.value += 3600000;
  await reopened.shared.tick(); await reopened.shared.tick();
  assert.equal(sends(reopened).length, 1);
});

test('closing the app window or losing the native agent does not renew delivery ownership forever', async t => {
  const f = fixture(t); f.seed('window-closed');
  const a = f.client('computer-a'); await a.shared.configure(options); f.clock.value += 3600000;
  await a.shared.tick();
  assert.equal(sends(a).length, 1);
  a.shared.available = () => false; a.connection.ready = false;
  f.clock.value += 20000; await a.shared.renew();
  f.clock.value += leaseMs; await a.shared.renew();
  const task = f.request('list')[0];
  assert.equal(task.needsReview, true); assert.equal(task.active, true);
  assert.equal(a.shared.locks.size, 0);
  assert.equal(f.request('claim', { id: task.id }), null);
});

test('creating a shared schedule atomically marks its local outbox and accepts an interrupted import without local delivery', async t => {
  const f = fixture(t), a = f.client('computer-a');
  await a.shared.configure(options);
  const writes = [], save = a.store.save.bind(a.store);
  a.store.save = tasks => { writes.push(structuredClone(tasks)); return save(tasks); };
  a.bridge.before = method => {
    if (method !== 'import') return;
    const tasks = new ScheduleStore(a.store.file).list();
    assert.equal(tasks.length, 1); assert.equal(tasks[0].sharedTo, a.shared.key);
    throw new Error('Schedule storage disconnected during import');
  };
  const task = await a.shared.create(message(), 1);
  assert.equal(writes.length, 1); assert.equal(writes[0][0].id, task.id); assert.equal(writes[0][0].sharedTo, a.shared.key);
  assert.equal(a.store.get(task.id).status, 'pending'); assert.notEqual(a.store.get(task.id).sharedImported, true);
  assert.equal(a.shared.summaries()[0].id, task.id); assert.match(a.shared.settings().error, /disconnected during import/);
  assert.equal(f.request('list').length, 0); assert.equal(sends(a).length, 0);
  a.bridge.before = null;
  await a.shared.migrate(); await a.shared.refresh();
  assert.equal(f.request('list').length, 1); assert.equal(a.store.get(task.id).sharedImported, true);
  assert.equal(a.store.get(task.id).message, null); assert.equal(a.shared.summaries().length, 1);
});

test('two coordinators send a shared local-chat task once and wait for its native terminal receipt before the next task', async t => {
  const f = fixture(t);
  f.seed('first'); f.seed('second');
  const a = f.client('computer-a'), b = f.client('computer-b');
  await Promise.all([a.shared.configure(options), b.shared.configure(options)]);
  f.clock.value += 3600000;
  await Promise.all([a.shared.tick(), b.shared.tick()]);
  assert.equal(sends(a).length + sends(b).length, 1);
  const winner = sends(a).length ? a : b;
  assert.equal(f.request('list').find(task => task.id === 'first').active, true);
  assert.equal(f.request('list').find(task => task.id === 'second').status, 'pending');
  assert.equal(winner.shared.state.receipts.length, 1);
  await Promise.all([a.shared.tick(), b.shared.tick()]);
  assert.equal(sends(a).length + sends(b).length, 1);
  assert.deepEqual(sends(winner)[0].params.input, message().input);
  assert.equal(sends(winner)[0].params.model, 'saved-model');
  winner.connection.turns[0].status = 'completed';
  await winner.shared.tick();
  assert.equal(sends(a).length + sends(b).length, 2);
  assert.equal(f.request('list').find(task => task.id === 'first').active, false);
  assert.equal(f.request('list').find(task => task.id === 'second').active, true);
  assert.ok(a.shared.dispatching.size === 0 && b.shared.dispatching.size === 0);
});

test('send now reconciles a pending outbox entry and advances only its schedule on the shared server', async t => {
  const f = fixture(t), a = f.client('computer-a'), b = f.client('computer-b');
  const first = f.seed('untouched');
  await Promise.all([a.shared.configure(options), b.shared.configure(options)]);
  a.bridge.after = method => { if (method === 'import') throw new Error('Lost import acknowledgement'); };
  const selected = await a.shared.create(message(undefined, 'Send this first'), 2);
  assert.equal(a.store.get(selected.id).sharedImported, undefined);
  assert.equal(f.database.get(selected.id).runAt, selected.runAt);
  a.bridge.after = null;
  assert.throws(() => f.request('run-now', { id: selected.id, machine: 'access:other-host:22' }), /original machine/);
  const edit = f.request('edit-lock', { machine, threadId: selected.threadId });
  await assert.rejects(a.shared.runNow(selected.id, machine), /Close the scheduled editor/);
  f.request('unlock', { token: edit.token });
  await a.shared.runNow(selected.id, machine);
  assert.equal(a.store.get(selected.id).sharedImported, true);
  assert.equal(Date.parse(f.database.get(selected.id).runAt), f.clock.value);
  assert.deepEqual(f.database.get(first.id), first);
  await Promise.all([a.shared.tick(), b.shared.tick()]);
  const submitted = [...sends(a), ...sends(b)];
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].params.input[0].text, selected.prompt);
  await assert.rejects(a.shared.runNow(selected.id, machine), /no longer pending/);
});

test('missing chats, mismatched local folders and a changed resume identity never start a scheduled turn', async t => {
  const f = fixture(t);
  for (const id of ['missing', 'wrong-folder', 'wrong-resume', 'wrong-resume-id']) f.seed(id, id);
  const a = f.client('computer-a');
  a.connection.lookup = (method, params) => {
    if (params.threadId === 'missing') return undefined;
    return { id: method === 'thread/resume' && params.threadId === 'wrong-resume-id' ? 'different-chat' : params.threadId, cwd: params.threadId === 'wrong-folder' || method === 'thread/resume' && params.threadId === 'wrong-resume' ? '/other/project' : '/work/project', status: { type: 'idle' } };
  };
  await a.shared.configure(options); f.clock.value += 3600000;
  await a.shared.tick();
  assert.equal(sends(a).length, 0);
  assert.ok(f.request('list').every(task => task.status === 'pending'));
  assert.equal(a.bridge.calls.filter(call => call.method === 'release').length, 2);
  assert.equal(a.bridge.calls.filter(call => call.method === 'begin').length, 0);
  assert.equal(a.shared.locks.size, 0); assert.equal(a.shared.dispatching.size, 0);
});

test('migration saves outbox intent before importing and never resurrects a previously imported pruned task', async t => {
  const f = fixture(t), a = f.client('computer-a');
  const task = a.store.enqueue(message(), 1, initialTime);
  await a.shared.configure(options);
  let imports = 0;
  a.bridge.before = method => {
    if (method !== 'import') return;
    const saved = new ScheduleStore(a.store.file).get(task.id);
    assert.equal(saved.sharedTo, a.shared.key);
    assert.notEqual(saved.sharedImported, true);
    if (++imports === 1) throw new Error('Import connection dropped');
  };
  await assert.rejects(a.shared.migrate(), /Import connection dropped/);
  assert.equal(new ScheduleStore(a.store.file).get(task.id).sharedTo, a.shared.key);
  assert.notEqual(a.store.get(task.id).sharedImported, true);
  assert.equal(f.request('list').length, 0);
  await a.shared.migrate();
  assert.equal(new ScheduleStore(a.store.file).get(task.id).sharedImported, true);
  assert.equal(f.request('list').length, 1);
  f.request('cancel', { id: task.id }); f.clock.value += 8 * 86400000;
  assert.equal(f.request('list').length, 0);
  a.shared.close();
  const reopened = f.client('computer-a');
  await reopened.shared.refresh(); await reopened.shared.migrate();
  assert.equal(reopened.bridge.calls.filter(call => call.method === 'import').length, 0);
  assert.equal(f.request('list').length, 0); assert.deepEqual(reopened.shared.summaries(), []);
});

test('a lost finish acknowledgment replays its durable receipt after restart without sending the input twice', async t => {
  const f = fixture(t); f.seed('once');
  const a = f.client('computer-a'); await a.shared.configure(options); f.clock.value += 3600000;
  let dropped = false;
  a.bridge.after = method => {
    if (method === 'finish' && !dropped) { dropped = true; throw new Error('Finish acknowledgment was lost'); }
  };
  await a.shared.tick();
  assert.equal(sends(a).length, 1);
  assert.equal(f.request('list')[0].status, 'sent'); assert.equal(f.request('list')[0].active, true);
  const saved = JSON.parse(fs.readFileSync(a.file, 'utf8'));
  assert.equal(saved.receipts.length, 1); assert.equal(saved.receipts[0].turnId, a.connection.turns[0].id);
  const sentAt = f.request('list')[0].sentAt;
  a.shared.close();
  const reopened = f.client('computer-a', a.connection);
  await reopened.shared.tick();
  assert.equal(sends(reopened).length, 1); assert.equal(reopened.shared.state.receipts.length, 1);
  assert.equal(f.request('list')[0].sentAt, sentAt);
  reopened.connection.turns[0].status = 'interrupted';
  await reopened.shared.tick();
  assert.equal(sends(reopened).length, 1); assert.equal(f.request('list')[0].active, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(reopened.file, 'utf8')).receipts, []);
  assert.ok(reopened.bridge.calls.filter(call => call.method === 'finish').length >= 2);
});

test('a restarted coordinator recovers its orphaned edit lock without allowing duplicate local editors', async t => {
  const f = fixture(t), a = f.client('computer-a');
  await a.shared.configure(options);
  const old = await a.shared.lock('same-local-chat');
  await assert.rejects(a.shared.lock('same-local-chat'), /already being edited on this computer/);
  a.shared.close();
  const restarted = f.client('computer-a');
  let release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  restarted.bridge.before = async method => { if (method === 'edit-lock') { entered(); await new Promise(resolve => { release = resolve; }); } };
  const acquiring = restarted.shared.lock('same-local-chat');
  await started;
  await assert.rejects(restarted.shared.lock('same-local-chat'), /already being edited on this computer/);
  release();
  const current = await acquiring;
  assert.notEqual(current, old);
  assert.deepEqual(f.request('renew', { tokens: [old] }, 'computer-a'), []);
  f.request('unlock', { token: old }, 'computer-a');
  await restarted.shared.verify(current);
  await restarted.shared.unlock(current);
});

test('coordinator editing leases expire locally and old tokens cannot renew or unlock another editor', async t => {
  const f = fixture(t), a = f.client('computer-a'), b = f.client('computer-b');
  await Promise.all([a.shared.configure(options), b.shared.configure(options)]);
  const expired = await a.shared.lock('same-local-chat');
  await assert.rejects(b.shared.lock('same-local-chat'), /Another computer/);
  f.clock.value += leaseMs + 1;
  const current = await b.shared.lock('same-local-chat');
  await assert.rejects(a.shared.verify(expired), /editing lock expired/);
  await a.shared.unlock(expired);
  await b.shared.verify(current);
  await b.shared.unlock(current);
  const fenced = await a.shared.lock('same-local-chat');
  f.request('unlock', { token: fenced }, 'computer-a');
  const replacement = await b.shared.lock('same-local-chat');
  await assert.rejects(a.shared.verify(fenced), /editing lock expired/);
  assert.equal(a.shared.locks.has(fenced), false);
  await a.shared.unlock(fenced);
  await b.shared.verify(replacement);
  await assert.rejects(a.shared.lock('same-local-chat'), /Another computer/);
});

test('an uncertain native send releases its local starting marker while retaining its durable reservation', async t => {
  const f = fixture(t); f.seed('history-timeout'); const a = f.client('computer-a');
  await a.shared.configure(options);
  const reservation = { runToken: 'reserved-run' }; let uncertain = 0, cancelled = 0;
  a.shared.beforeSend = async () => reservation;
  a.shared.uncertainSend = (id, value) => { assert.equal(id, 'same-local-chat'); assert.equal(value, reservation); uncertain++; };
  a.shared.cancelSend = async () => { cancelled++; };
  const call = a.connection.call.bind(a.connection);
  a.connection.call = async (method, params) => { if (method === 'turn/start') throw new Error('Native request timed out'); return call(method, params); };
  f.clock.value += 3600000; await a.shared.tick();
  assert.equal(uncertain, 1); assert.equal(cancelled, 0);
  assert.equal(a.shared.state.receipts.length, 0);
  assert.equal(f.request('list')[0].status, 'unconfirmed');
});

test('a confirmed native send stays sent when recording its completed history reservation needs retry', async t => {
  const f = fixture(t); f.seed('history-after-send'); const a = f.client('computer-a');
  await a.shared.configure(options);
  const reservation = { runToken: 'reserved-run' }; let recorded = 0;
  a.shared.beforeSend = async () => reservation;
  a.shared.afterSend = async (id, value, result) => { assert.equal(id, 'same-local-chat'); assert.equal(value, reservation); assert.ok(result.turn.id); recorded++; throw new Error('Sync server temporarily offline'); };
  f.clock.value += 3600000; await a.shared.tick(); await a.shared.tick();
  assert.equal(recorded, 1); assert.equal(sends(a).length, 1);
  assert.equal(f.request('list')[0].status, 'sent');
});

test('server-only receipt cleanup works without a native provider and releases settings only after delivery is cleared', async t => {
  for (const outcome of ['dismissed', 'completed', 'active']) await t.test(outcome, async t => {
    const f = fixture(t), a = f.client('computer-a'), task = f.seed('provider-off-' + outcome);
    await a.shared.configure(options); f.clock.value += 3600000;
    const claim = f.request('claim', { id: task.id }, 'computer-a');
    f.request('begin', { id: task.id, token: claim.token }, 'computer-a');
    f.request('finish', { id: task.id, token: claim.token, status: 'sent', turnId: 'synthetic-finished-turn' }, 'computer-a');
    a.shared.state.receipts.push({ id: task.id, token: claim.token, status: 'sent', turnId: 'synthetic-finished-turn', completed: outcome === 'completed', threadId: task.threadId, machine, cwd: task.cwd, server: a.shared.key });
    a.shared.save(); a.connection.ready = false; a.shared.available = () => false;
    if (outcome === 'dismissed') { f.clock.value += leaseMs + 1; f.request('list'); f.request('dismiss', { id: task.id }, 'peer'); }
    await a.shared.tick();
    assert.equal(a.connection.calls.length, 0);
    if (outcome === 'active') {
      assert.equal(a.shared.state.receipts.length, 1); assert.equal(f.request('list')[0].active, true);
      await assert.rejects(a.shared.configure({ ...options, enabled: false }), /Wait for schedule sync/);
    } else {
      assert.equal(a.shared.state.receipts.length, 0); assert.equal(f.request('list')[0].active, false);
      await a.shared.configure({ ...options, enabled: false }); assert.equal(a.shared.enabled, false);
    }
  });
});
