const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const { AgentPool } = require('../../agent-pool.cjs');
const { rendererMethods, connectionKey } = require('../../providers.cjs');
const { CodexConnection, connectionOptions } = require('../../transport.cjs');
const { SharedScheduleDatabase } = require('../../shared-schedules-host.cjs');
const { SharedSchedules, sharingOptions, serverKey, writePrivate } = require('../../shared-schedules.cjs');
const { ScheduleStore, scheduleDraftSource } = require('../../scheduler.cjs');
const { normalizeShortcuts, reorderShortcuts, validateMessagePin } = require('../../preferences.cjs');
const { stateKey } = require('../../sync-state.cjs');

const rpcMethods = Object.freeze([
  'thread/list', 'thread/read', 'thread/resume', 'thread/start', 'thread/turns/list',
  'thread/items/read', 'thread/name/set', 'project/list', 'project/create',
  'thread/metadata/update', 'turn/start', 'turn/steer', 'turn/interrupt', 'model/list',
  'account/rateLimits/read', 'fs/readDirectory', 'skills/list', 'collaborationMode/list'
]);
const metadataKinds = ['pin', 'messagePin', 'shortcuts'];
const maxRequestBytes = 1024 * 1024;
const maxResponseBytes = 16 * 1024 * 1024;
const maxPendingRequests = 24;
const editingTtl = 20000;
const shortcutKey = stateKey('shortcuts', 'access:local', 'shortcuts');

function createAgentPool(config) {
  const registry = {
    codex: {
      id: 'codex', name: 'Codex', methods: [...new Set([...rpcMethods, 'thread/search'])],
      options: value => ({ ...connectionOptions(value), executablePath: config.codexPath || '' }),
      create: () => {
        const connection = new CodexConnection();
        const open = connection.connectLocalProxy.bind(connection);
        connection.connect = () => open({ localCwd: config.workspace, executablePath: config.codexPath });
        return connection;
      }
    }
  };
  return new AgentPool(registry);
}

function readConfig(file, socket) {
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  const options = connectionOptions({ mode: 'ssh', host: saved.desktopHost, port: saved.desktopPort, cwd: saved.workspace, sharedServer: true });
  if (!saved.desktopHost || !saved.workspace || !path.isAbsolute(saved.database || '') || !path.isAbsolute(socket || '') ||
      saved.codexPath && !path.isAbsolute(saved.codexPath) || saved.dispatchSchedules !== undefined && typeof saved.dispatchSchedules !== 'boolean') throw new Error('Invalid companion configuration.');
  const runnerFile = path.join(path.dirname(path.resolve(file)), 'runner.json');
  return { ...saved, socket, runnerFile, options, workspace: options.cwd, machine: connectionKey(options) };
}

const runnerOptions = config => sharingOptions({ ...config.options, enabled: true, folder: path.dirname(config.database) });

function recoverRunner(config) {
  if (fs.existsSync(config.socket)) throw new Error('Stop the companion service before recovering the schedule runner.');
  if (fs.existsSync(config.runnerFile)) throw new Error('The existing runner file may contain delivery receipts. Preserve it before recovering.');
  const store = new SharedScheduleDatabase(config.database);
  try {
    const device = store.getRunner(config.machine);
    if (!device) throw new Error('This profile has no registered schedule runner.');
    writePrivate(config.runnerFile, { version: 1, device, options: runnerOptions(config), tasks: [], receipts: [] });
  } finally { store.close(); }
}

function createCompanion(config, makeConnection = () => createAgentPool(config), log = console.error) {
  const store = new SharedScheduleDatabase(config.database);
  const registeredOwner = store.getRunner(config.machine);
  if (registeredOwner && !fs.existsSync(config.runnerFile)) {
    store.close();
    throw new Error('The schedule runner file is missing. Stop the companion and run it with --recover-runner.');
  }
  store.db.exec(`CREATE INDEX IF NOT EXISTS sync_mobile_pins ON sync_entries(machine,kind,revision)
    WHERE kind IN ('pin','messagePin') AND value NOT IN ('false','null')`);
  const selectPins = store.db.prepare(`SELECT * FROM sync_entries WHERE machine=?
    AND kind IN ('pin','messagePin') AND value NOT IN ('false','null') ORDER BY kind,revision LIMIT 10001`);
  const workerConnection = makeConnection();
  const registered = config.dispatchSchedules === true;
  const deliverySettings = runnerOptions(config);
  let runner;
  const bridge = {
    child: true, now: Date.now, async connect() {}, close() {},
    async call(method, params) { return store.request(method, method === 'list' ? { ...params, machine: config.machine } : params, runner.state.device).result; }
  };
  if (registered) {
    runner = new SharedSchedules({
      file: config.runnerFile, store: new ScheduleStore(null), connection: workerConnection,
      machine: () => config.machine, available: () => true, blocked: () => false,
      dispatching: new Set(), bridge, log: event => log(event)
    });
    if (runner.enabled && (runner.key !== serverKey(deliverySettings) || connectionKey({ ...runner.state.options, mode: 'ssh' }) !== config.machine)) throw new Error('Use a dedicated companion configuration folder for the new profile.');
    runner.state.options = deliverySettings;
    runner.save();
    store.registerRunner(config.machine, runner.state.device);
    workerConnection.on('notification', message => {
      if (message.method === 'turn/completed') {
        try { runner.completed(message.params); } catch { log('Could not persist schedule completion.'); }
      }
    });
  } else if (fs.existsSync(config.runnerFile)) {
    const previous = JSON.parse(fs.readFileSync(config.runnerFile, 'utf8'));
    if (serverKey(previous.options) === serverKey(deliverySettings)) {
      if (previous.receipts.length) throw new Error('Finish the server’s pending delivery receipts before disabling its scheduler.');
      store.unregisterRunner(config.machine, previous.device);
    }
  }
  const sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket);
    const owner = randomUUID(), connection = makeConnection(), pending = new Set(), locks = new Map();
    let initialized = false, buffer = '', bufferBytes = 0;
    const decoder = new StringDecoder('utf8');
    const write = message => {
      if (socket.destroyed) return;
      let json = JSON.stringify(message);
      if (Buffer.byteLength(json) > maxResponseBytes) {
        if (message.id == null) { socket.destroy(); return; }
        json = JSON.stringify({ id: message.id, error: 'Server response is too large for the mobile connection.' });
      }
      if (socket.writableLength > maxResponseBytes) { socket.destroy(); return; }
      socket.write(json + '\n');
    };
    const callStore = (method, params) => store.request(method, params, owner).result;
    const task = id => {
      const saved = store.get(id);
      if (!saved || saved.machine !== config.machine) throw new Error('Schedule not found in this profile.');
      return saved;
    };
    const pins = () => selectPins.all(config.machine).map(row => store.state.entry(row));
    const metadata = (kind, id, value, base) => {
      if (!metadataKinds.includes(kind)) throw new Error('Unsupported sync operation.');
      const machine = kind === 'shortcuts' ? 'access:local' : config.machine;
      const [result] = callStore('state-push', { operations: [{ kind, machine, id, value, base, opId: randomUUID() }] });
      if (result.conflict) throw new Error('This changed on another device. Refresh before saving again.');
      return result.current;
    };
    const preferences = (rows, shortcuts = store.state.get(shortcutKey)) => {
      if (rows.length > 10000) throw new Error('This profile has too many saved pins for mobile.');
      const messagePins = { [config.machine]: Object.create(null) };
      for (const { kind, id, value } of rows) {
        if (kind === 'messagePin' && value) {
          const [threadId] = JSON.parse(id);
          (messagePins[config.machine][threadId] ||= []).push(value);
        }
      }
      return { messagePins, ...(Array.isArray(shortcuts?.value) ? { shortcuts: shortcuts.value } : {}), shortcutRevision: shortcuts?.revision ?? 0 };
    };
    const acquire = threadId => {
      const lease = callStore('edit-lock', { machine: config.machine, threadId });
      locks.set(lease.token, threadId);
      return lease.token;
    };
    const release = token => {
      if (!locks.has(token)) return;
      callStore('unlock', { token });
      locks.delete(token);
    };
    const requireLock = (token, threadId) => {
      if (locks.get(token) !== threadId) throw new Error('Reopen the scheduled message editor.');
      if (!callStore('renew', { tokens: [token] }).includes(token)) {
        locks.delete(token); throw new Error('The schedule editor expired.');
      }
    };
    const renew = setInterval(() => {
      if (!locks.size) return;
      try {
        const renewed = new Set(callStore('renew', { tokens: [...locks.keys()] }));
        for (const token of locks.keys()) if (!renewed.has(token)) locks.delete(token);
      } catch { log('Could not renew a mobile editing lease.'); }
    }, editingTtl);
    renew.unref();

    const dispatch = async (method, p) => {
      if (method === 'initialize') {
        if (initialized || p.protocol !== 1) throw new Error('Unsupported or repeated mobile handshake.');
        initialized = true;
        await connection.connect(config.options);
        const agent = { id: 'codex', name: 'Codex', enabled: true, available: true, connected: true, methods: rendererMethods.filter(method => rpcMethods.includes(method)) };
        const { host, port, cwd } = config.options;
        return { protocol: 1, mode: 'ssh', sharedServer: true, host, port, cwd, machine: config.machine, agents: [agent],
          serverScheduling: registered, scheduleRunNow: true, scheduleDraftMatching: true, ...(p.setupCheck === true && { pid: process.pid }) };
      }
      if (!initialized || !connection.ready) throw new Error('Connect to the shared Codex server first.');
      if (method === 'rpc') {
        if (!rpcMethods.includes(p.method) || !p.params || typeof p.params !== 'object' || Array.isArray(p.params)) throw new Error('Unsupported mobile agent operation.');
        if (p.method === 'thread/list' && typeof p.params.searchTerm === 'string' && Number.isSafeInteger(p.searchPreview)) {
          return connection.call(p.method, p.params, undefined, { onSearchTitles: threads => write({ notification: { method: 'thread/search/titles', params: { searchPreview: p.searchPreview, threads } } }) });
        }
        if (p.method !== 'turn/start') return connection.call(p.method, p.params);
        const token = acquire(p.params.threadId);
        try { return await connection.call(p.method, p.params); }
        finally { try { release(token); } catch { log('Could not release a mobile sending lease.'); } }
      }
      if (method === 'respond') { await connection.respond(p.id, p.result); return null; }
      if (method === 'metadata') {
        const rows = pins();
        return { preferences: preferences(rows), pins: rows.filter(row => row.kind === 'pin' && row.value).map(row => row.id) };
      }
      if (method === 'setPin') {
        if (typeof p.threadId !== 'string' || !p.threadId || p.threadId.length > 200 || typeof p.pinned !== 'boolean') throw new Error('Invalid conversation pin.');
        metadata('pin', p.threadId, p.pinned, 0);
        return pins().filter(row => row.kind === 'pin').map(row => row.id);
      }
      if (method === 'savePreferences') {
        const patch = p.patch;
        if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).length !== 1) throw new Error('Save one mobile preference at a time.');
        if (patch.messagePin) {
          const { threadId, itemId, turnId, preview, pinned } = patch.messagePin;
          validateMessagePin({ machine: config.machine, threadId, itemId, turnId, preview, pinned });
          const existing = preferences(pins()).messagePins[config.machine][threadId] || [];
          if (pinned && existing.length >= 50 && !existing.some(pin => pin.itemId === itemId)) throw new Error('Pin up to 50 messages per conversation.');
          metadata('messagePin', JSON.stringify([threadId, itemId]), pinned ? { itemId, turnId, preview, pinId: randomUUID() } : null, 0);
        } else if (Object.hasOwn(patch, 'shortcuts')) {
          metadata('shortcuts', 'shortcuts', normalizeShortcuts(patch.shortcuts), p.base);
        } else if (Object.hasOwn(patch, 'shortcutMove')) {
          const current = store.state.get(shortcutKey);
          const shortcuts = current?.value ?? [];
          const reordered = reorderShortcuts(shortcuts, patch.shortcutMove);
          if (reordered !== shortcuts) metadata('shortcuts', 'shortcuts', reordered, current.revision);
        } else throw new Error('Unsupported shared mobile preference.');
        return preferences(pins());
      }
      if (method === 'schedules') {
        const result = callStore('list', { machine: config.machine, after: p.after, revision: p.revision });
        const markShared = task => ({ ...task, shared: true });
        if (Array.isArray(result)) return result.map(markShared);
        return result.unchanged ? result : { ...result, tasks: result.tasks.map(markShared) };
      }
      if (method === 'scheduleIdentity') {
        const sourceId = scheduleDraftSource({ machine: config.machine, draftId: p.draftId });
        if (!sourceId || typeof p.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(p.id)) throw new Error('Invalid schedule draft identity.');
        const saved = store.get(p.id);
        if (!saved || saved.machine !== config.machine || saved.threadId !== p.threadId) return null;
        if (saved.message?.draftId) return { matches: saved.message.draftId === p.draftId };
        if (typeof saved.sourceId !== 'string' || !saved.sourceId.startsWith('draft:')) return null;
        return { matches: saved.sourceId === sourceId || saved.sourceId === `draft:${JSON.stringify([config.machine, null, p.draftId])}` };
      }
      if (method === 'scheduleCreate') {
        if (!registered || p.message?.machine !== config.machine || !/^[0-9a-f-]{36}$/i.test(p.id ?? '')) throw new Error('Server scheduling is unavailable or the message belongs to another profile.');
        const { thread } = await connection.call('thread/read', { threadId: p.message.thread?.id, includeTurns: false });
        if (thread?.id !== p.message.thread?.id || thread?.cwd !== p.message.thread?.cwd) throw new Error('Reload the conversation before scheduling.');
        return callStore('create', { message: p.message, hours: p.hours, id: p.id });
      }
      if (method === 'editLock') return p.token ? (release(p.token), null) : acquire(p.threadId);
      if (method === 'scheduleGet' || method === 'scheduleEdit') {
        const saved = task(p.id);
        requireLock(p.token, saved.threadId);
        return callStore(method === 'scheduleGet' ? 'get' : 'edit', { id: p.id, token: p.token, patch: p.patch });
      }
      if (method === 'scheduleCancel' || method === 'scheduleDismiss') {
        task(p.id);
        return callStore(method === 'scheduleCancel' ? 'cancel' : 'dismiss', { id: p.id });
      }
      if (method === 'scheduleRunNow') {
        callStore('run-now', { id: p.id, machine: config.machine });
        runner?.retry.delete(p.id);
        void tick();
        return null;
      }
      throw new Error('Unsupported mobile operation.');
    };

    connection.on('notification', notification => {
      write({ notification });
      if (notification.method === 'connection/closed') socket.end();
    });
    socket.on('data', chunk => {
      bufferBytes += chunk.length;
      buffer += decoder.write(chunk);
      for (let newline; (newline = buffer.indexOf('\n')) !== -1;) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        const lineBytes = Buffer.byteLength(line);
        if (lineBytes > maxRequestBytes) { socket.destroy(); return; }
        bufferBytes -= lineBytes + 1;
        let request;
        try { request = JSON.parse(line); } catch { socket.destroy(); return; }
        const { id, method, params = {} } = request || {};
        if (!Number.isSafeInteger(id) || id <= 0 || pending.has(id) || typeof method !== 'string' ||
            !params || typeof params !== 'object' || Array.isArray(params)) { socket.destroy(); return; }
        if (pending.size >= maxPendingRequests) { write({ id, error: 'Server busy. Retry this request.', requestNotSent: true }); continue; }
        pending.add(id);
        dispatch(method, params).then(result => write({ id, result }), error => write({ id, error: error.message, ...(method === 'scheduleCreate' && { requestNotSent: true }) })).finally(() => pending.delete(id));
      }
      if (bufferBytes > maxRequestBytes) socket.destroy();
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      sockets.delete(socket);
      clearInterval(renew);
      connection.disconnect();
      for (const token of locks.keys()) {
        try { release(token); } catch { log('Could not release a mobile editing lease.'); }
      }
    });
  });
  server.maxConnections = 8;
  let ticking, timer, closed = false;
  function tick() {
    if (!runner || closed || ticking) return ticking;
    ticking = (async () => {
      if (!workerConnection.ready) await workerConnection.connect(config.options);
      if (!closed) await runner.tick();
    })().catch(() => log('The shared Codex schedule worker will retry.')).finally(() => { ticking = null; });
    return ticking;
  }
  return {
    async start() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.socket, () => { server.removeListener('error', reject); resolve(); });
      });
      fs.chmodSync(config.socket, 0o600);
      if (runner) { timer = setInterval(tick, 15000); tick(); }
    },
    async close() {
      closed = true;
      clearInterval(timer);
      for (const socket of sockets) socket.destroy();
      await new Promise(resolve => server.close(resolve));
      workerConnection.disconnect();
      await ticking;
      runner?.close();
      store.close();
    },
    tick
  };
}

if (require.main === module) {
  process.umask(0o077);
  const [first, second, third] = process.argv.slice(2);
  if (first === '--recover-runner') {
    recoverRunner(readConfig(second, third));
  } else {
    const companion = createCompanion(readConfig(first, second));
    companion.start().catch(error => { console.error(error.message); process.exitCode = 1; });
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => companion.close());
  }
}

module.exports = { createCompanion, readConfig, recoverRunner };
