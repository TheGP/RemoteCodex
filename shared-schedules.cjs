const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { isDeepStrictEqual } = require('node:util');
const { connectionOptions } = require('./transport.cjs');
const { checkScheduleRetry, scheduleDraftConflict, scheduleDraftSource, validateScheduledMessage } = require('./scheduler.cjs');
const defaultFolder = '~/.local/share/remote-codex/schedule-sync';
const historyRecoveryMs = 5 * 60000;
const historyRetryMs = 60000;

function sharingOptions(value = {}) {
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') throw new Error('Invalid schedule sharing setting.');
  const { host, port, key } = connectionOptions({ mode: 'ssh', host: value.host, port: value.port, key: value.key });
  const folder = value.folder === undefined ? defaultFolder : value.folder;
  if (typeof folder !== 'string' || folder.length > 4096 || /[\x00-\x1f\x7f]/.test(folder) || !folder.startsWith('/') && !folder.startsWith('~/')) throw new Error('Use an absolute server folder or ~/folder.');
  const normalized = (folder.startsWith('~/') ? '~/' + path.posix.normalize(folder.slice(2)) : path.posix.normalize(folder)).replace(/\/$/, '');
  if (!normalized || normalized === '~/.' || normalized.startsWith('~/../') || normalized === '~/..') throw new Error('Choose a dedicated sync folder.');
  return { enabled: value.enabled ?? false, host, port, key, folder: normalized };
}
const serverKey = options => JSON.stringify([options.host, options.port, ...(options.folder && options.folder !== defaultFolder ? [options.folder] : [])]);

function writePrivate(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const descriptor = fs.openSync(file + '.tmp', 'w', 0o600);
  try { fs.writeFileSync(descriptor, JSON.stringify(value)); fs.fsyncSync(descriptor); }
  finally { fs.closeSync(descriptor); }
  fs.renameSync(file + '.tmp', file);
  if (process.platform !== 'win32') {
    const directory = fs.openSync(path.dirname(file), 'r');
    try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
  }
}

function spawnSsh(options, command, spawnProcess = spawn) {
  const args = ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2', '-p', String(options.port)];
  if (options.key) args.push('-i', options.key.replace(/^~(?=[/\\])/, os.homedir()));
  args.push(options.host, command);
  return spawnProcess(process.platform === 'win32' ? 'ssh.exe' : '/usr/bin/ssh', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
}

class ScheduleBridge {
  constructor(owner, spawnProcess = spawn, { transferOnly = false } = {}) {
    this.owner = owner; this.spawnProcess = spawnProcess; this.pending = new Map(); this.sequence = 0; this.generation = 0;
    this.transferOnly = transferOnly; this.transferCount = 0;
  }
  get busy() { return Boolean(this.connecting || this.pending.size || this.transferCount); }
  spawn(options, command) {
    return spawnSsh(options, command, this.spawnProcess);
  }
  async connect(options) {
    if (this.connecting) return this.connecting;
    if (this.child) return;
    this.options = options;
    const generation = this.generation;
    const opening = this.open(options, generation).finally(() => { if (this.connecting === opening) this.connecting = null; });
    this.connecting = opening; return opening;
  }
  async open(options, generation) {
    // Install only app-owned helpers; credentials stay on the client.
    const files = Object.fromEntries(['shared-schedules-host.cjs', 'scheduler.cjs', 'queues.cjs', 'sync-state.cjs'].map(name => [name, fs.readFileSync(path.join(__dirname, name), 'utf8')]));
    const install = `const fs=require("node:fs"),path=require("node:path"),os=require("node:os");process.umask(63);let input="";process.stdin.on("data",c=>input+=c);process.stdin.on("end",()=>{const files=JSON.parse(input),dir=path.join(os.homedir(),".local/share/remote-codex/schedule-sync/state-v1");fs.mkdirSync(dir,{recursive:true,mode:448});for(const name of ["shared-schedules-host.cjs","scheduler.cjs","queues.cjs","sync-state.cjs"]){if(typeof files[name]!=="string")throw Error("Missing schedule helper");const file=path.join(dir,name);if(fs.existsSync(file)&&fs.readFileSync(file,"utf8")===files[name])continue;const temp=file+"."+process.pid+".tmp";fs.writeFileSync(temp,files[name],{mode:384});fs.renameSync(temp,file);}});`;
    const child = this.spawn(options, "node -e '" + install + "'");
    this.installing = child;
    await new Promise((resolve, reject) => {
      let stderr = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('Schedule server installation timed out.')); }, 20000);
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.stdin.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(stderr.trim() || 'Could not install schedule server helpers.')); });
      child.stdin.end(JSON.stringify(files));
    });
    if (this.installing === child) this.installing = null;
    if (this.generation !== generation) throw new Error('Schedule storage connection changed.');
    const file = options.folder !== defaultFolder ? path.posix.join(options.folder, 'schedules.sqlite') : null;
    const argument = file ? " '" + file.replace(/'/g, "'\\''") + "'" : '';
    const process = this.spawn(options, 'exec node --no-warnings "$HOME/.local/share/remote-codex/schedule-sync/state-v1/shared-schedules-host.cjs"' + argument);
    this.child = process;
    let buffer = '', stderr = '';
    const decoder = new StringDecoder('utf8');
    const fail = error => { if (this.child === process) this.close(error); };
    process.on('error', fail); process.stdin.on('error', fail);
    process.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
    process.on('close', () => fail(new Error(stderr.trim() || 'Schedule server disconnected.')));
    process.stdout.on('data', chunk => {
      if (this.child !== process) return;
      if (this.transferOnly) for (const request of this.pending.values()) request.progress();
      buffer += decoder.write(chunk);
      if (Buffer.byteLength(buffer) > 64 * 1024 * 1024) return fail(new Error('Schedule server response exceeds 64 MB.'));
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
        let message;
        try { message = JSON.parse(line); } catch { return fail(new Error('Invalid schedule server response.')); }
        const request = this.pending.get(message.id);
        if (!request) continue;
        this.pending.delete(message.id); clearTimeout(request.timer);
        if (message.error) request.reject(Object.assign(new Error(message.error), { code: message.code }));
        else { this.clockOffset = message.serverNow - Date.now(); request.resolve(message.result); }
      }
    });
    try {
      const hello = await this.call('hello');
      if (this.generation !== generation) throw new Error('Schedule storage connection changed.');
      if (hello?.protocol !== 1) throw new Error('Unsupported schedule server version.');
    } catch (error) { if (this.child === process) this.close(error); throw error; }
  }
  now() { return Date.now() + (this.clockOffset || 0); }
  transfer(method, params) {
    // Bulk JSON must never sit ahead of editing, ownership or storage requests.
    const generation = this.generation, options = this.options;
    if (!this.transfers) {
      this.transfers = new ScheduleBridge(this.owner, this.spawnProcess, { transferOnly: true });
      this.transfers.spawn = (options, command) => this.spawn(options, command);
    }
    const bridge = this.transfers;
    this.transferCount++;
    const operation = (this.transferring || Promise.resolve()).then(async () => {
      if (this.generation !== generation) throw new Error('Schedule storage connection changed.');
      await bridge.connect(options);
      if (this.generation !== generation) throw new Error('Schedule storage connection changed.');
      return bridge.call(method, params);
    }).finally(() => { this.transferCount--; });
    this.transferring = operation.catch(() => {});
    return operation;
  }
  call(method, params = {}) {
    if (!this.child) return Promise.reject(new Error('Schedule server is offline.'));
    if (!this.transferOnly && (method === 'blob-put' || method === 'blob-get')) return this.transfer(method, params);
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const request = { resolve, reject, progress: () => {
        clearTimeout(request.timer);
        request.timer = setTimeout(() => this.close(new Error(`Schedule server request timed out (${method}).`)), 20000);
      } };
      this.pending.set(id, request); request.progress();
      try {
        const child = this.child, data = Buffer.from(JSON.stringify({ id, method, params, owner: this.owner }) + '\n');
        if (!this.transferOnly) { child.stdin.write(data); return; }
        // Follow pipe backpressure and renew the inactivity deadline as bytes move.
        const write = offset => {
          if (this.child !== child || !this.pending.has(id)) return;
          child.stdin.write(data.subarray(offset, offset + 64 * 1024), error => {
            if (this.child !== child || !this.pending.has(id)) return;
            if (error) { this.close(error); return; }
            request.progress();
            if (offset + 64 * 1024 < data.length) write(offset + 64 * 1024);
          });
        };
        write(0);
      }
      catch (error) { this.close(error); }
    });
  }
  close(error = new Error('Schedule server disconnected.')) {
    this.transfers?.close(error); this.transfers = null;
    this.generation++; this.installing?.kill(); this.installing = null; this.connecting = null;
    const child = this.child; this.child = null; child?.kill();
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(error); }
    this.pending.clear();
  }
}

class SharedSchedules {
  constructor({ file, store, connection, machine, blocked, dispatching, available, changed = () => {}, log = () => {}, bridge }) {
    Object.assign(this, { file, store, connection, machine, blocked, dispatching, available, changed, log });
    this.state = { version: 1, device: randomUUID(), options: sharingOptions(), tasks: [], receipts: [] };
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data.version !== 1 || typeof data.device !== 'string' || !Array.isArray(data.tasks) || !Array.isArray(data.receipts)) throw new Error('Invalid shared schedule settings.');
      this.state = { ...data, options: sharingOptions(data.options) };
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    this.bridge = bridge || new ScheduleBridge(this.state.device);
    this.refreshGeneration = 0;
    this.locks = new Map(); this.editing = new Set(); this.retry = new Map(); this.finished = new Set(); this.receiptChecks = new Map(); this.error = null;
    this.timer = setInterval(() => this.renew().catch(error => this.failed(error)), 20000); this.timer.unref();
  }
  get enabled() { return this.state.options.enabled; }
  get key() { return serverKey(this.state.options); }
  save() { this.dirty = true; writePrivate(this.file, this.state); this.dirty = false; }
  settings() { return { ...this.state.options, connected: Boolean(this.bridge.child), error: this.error }; }
  async storageInfo() {
    const key = this.key;
    await this.online();
    const info = await this.bridge.call('storage-info');
    if (this.key !== key) throw new Error('Schedule storage changed. Try again.');
    return info;
  }
  tasks() { return this.state.server === this.key ? this.state.tasks.map(task => ({ ...structuredClone(task), shared: true })) : []; }
  summaries() {
    const shared = this.tasks();
    return [...this.store.summaries().filter(task => !task.sharedTo || !task.sharedImported && !shared.some(saved => saved.id === task.id)), ...shared];
  }
  owns(id) { return this.tasks().some(task => task.id === id) || this.store.tasks.some(task => task.id === id && task.sharedTo && !task.sharedConflict); }
  acceptedId(id) {
    return this.store.tasks.find(task => task.id === id && task.sharedTo === this.key)?.sharedId ?? id;
  }
  failed(error) { if (this.error === error.message) return; this.log('schedule.sync.failed', { error: error.message }); this.error = error.message; this.changed(); }
  async configure(value) {
    const options = sharingOptions(value);
    if (this.enabled && this.state.receipts.length && !this.running && !this.changing && !this.bridge.busy) { await this.online(); await this.flushReceipts(false); }
    if (this.running || this.changing || this.bridge.busy || this.bridge.connecting || this.bridge.pending?.size || this.locks.size || this.state.receipts.length) throw new Error('Wait for schedule sync to finish and close message editors before changing sharing.');
    if (serverKey(options) !== this.key && this.store.tasks.some(task => task.status === 'pending' && task.sharedTo === this.key && !task.sharedImported && !task.sharedConflict)) throw new Error('Finish uploading scheduled messages before choosing another server or folder.');
    if (serverKey(options) !== this.key && this.tasks().some(task => ['pending', 'claimed', 'sending', 'unconfirmed'].includes(task.status) || task.active)) throw new Error('Cancel or finish shared schedules before choosing another server or folder.');
    this.changing = true;
    try {
      this.bridge.close(); this.state.options = options; this.save(); this.error = null;
      if (options.enabled) await this.refresh(); this.changed(); return this.settings();
    }
    catch (error) { this.failed(error); throw error; }
    finally { this.changing = false; }
  }
  async online() {
    if (this.closed) throw new Error('Shared schedule client closed.');
    if (!this.enabled) throw new Error('Enable shared schedules in Settings first.');
    const options = this.state.options;
    await this.bridge.connect(options);
    if (this.state.options !== options) throw new Error('Schedule storage changed. Try again.');
  }
  async refresh() {
    const generation = ++this.refreshGeneration, options = this.state.options, key = this.key;
    await this.online();
    const args = { revision: this.state.server === key && !this.dirty ? this.listRevision : undefined };
    let snapshot = await this.list(args);
    if (!snapshot && generation === this.refreshGeneration && this.state.options === options) snapshot = await this.list(args);
    if (this.closed || this.state.options !== options) throw new Error('Schedule storage changed. Try again.');
    if (!snapshot || generation !== this.refreshGeneration) return;
    const tasks = snapshot.unchanged ? this.state.tasks : snapshot.tasks;
    const changed = this.state.server !== key || !isDeepStrictEqual(this.state.tasks, tasks);
    const recovered = Boolean(this.error);
    if (changed || this.dirty) { this.state.server = key; this.state.tasks = tasks; this.save(); }
    this.listRevision = snapshot.revision;
    this.error = null;
    if (changed || recovered) this.changed();
  }
  async list(options = {}) {
    const tasks = [];
    let after = '', revision;
    do {
      const page = await this.bridge.call('list', { ...options, after });
      if (Array.isArray(page)) return { tasks: page };
      if (page.unchanged) return page;
      if (after && revision !== page.revision) return null;
      revision = page.revision;
      tasks.push(...page.tasks);
      after = page.next;
    } while (after !== null);
    return { tasks, revision };
  }
  async migrate(id) {
    let changed = false;
    try {
      for (const task of this.store.list().filter(task => (!id || task.id === id) && task.status === 'pending' && !task.sharedImported && !task.sharedConflict && (!task.sharedTo || task.sharedTo === this.key))) {
        if (!task.sharedTo) this.store.update(task.id, { sharedTo: this.key });
        let saved;
        try { saved = await this.bridge.call('import', { task }); }
        catch (error) {
          if (error.code !== scheduleDraftConflict) throw error;
          this.store.update(task.id, { sharedConflict: error.message });
          changed = true;
          if (id) throw error;
          continue;
        }
        const { message, ...summary } = saved;
        if (!saved.retired) {
          this.refreshGeneration++;
          this.listRevision = undefined;
          this.state.server = this.key;
          this.state.tasks = [...this.state.tasks.filter(entry => entry.id !== saved.id), summary]; this.save();
        }
        this.store.update(task.id, { sharedImported: true, message: null, ...(saved.id !== task.id && { sharedId: saved.id }) });
        changed = true;
        if (id) return saved;
      }
    } finally { if (changed) this.changed(); }
  }
  async create(message, hours) {
    await this.online();
    const key = this.key;
    const sourceId = scheduleDraftSource(message);
    if (sourceId) validateScheduledMessage(message, hours);
    const local = sourceId && this.store.findDraftSchedule(message);
    const uploading = local?.sharedTo === key && local.status === 'pending' && !local.sharedImported && !local.sharedConflict;
    const legacyIds = sourceId ? this.store.tasks.filter(task => task.machine === message.machine && task.threadId === message.thread?.id &&
      task.sharedTo === key && task.sharedImported && !task.sourceId).map(task => task.id) : [];
    if (sourceId && !uploading && (legacyIds.length || message.scheduleHours)) {
      const found = await this.bridge.call('find-draft-schedule', { machine: message.machine, threadId: message.thread.id, draftId: message.draftId, legacyIds });
      if (!this.enabled || this.key !== key) throw new Error('Schedule storage changed. Try again.');
      const hasLegacyCheck = typeof found?.unidentifiedLegacy === 'boolean';
      const accepted = hasLegacyCheck ? found.task : found;
      if (accepted) {
        const requestHash = checkScheduleRetry(accepted, message);
        if (this.store.get(accepted.id)?.sharedImported) this.store.update(accepted.id, { sourceId, requestHash: accepted.requestHash ?? requestHash });
        await this.refresh().catch(error => this.failed(error));
        return accepted;
      }
      if (message.scheduleHours && (hasLegacyCheck ? found.unidentifiedLegacy : legacyIds.length) && !this.store.findDraftSchedule(message)) {
        throw new Error('An older schedule in this conversation has no draft ID. Check Scheduled messages or conversation history before creating a separate schedule. Your draft was kept.');
      }
    }
    const task = this.store.enqueue(message, hours, this.bridge.now(), key);
    if (task.sharedConflict) throw new Error(task.sharedConflict);
    // Once saved locally, delivery belongs to the outbox even if SSH drops before acknowledgement.
    let saved;
    try { saved = await this.migrate(task.id); await this.refresh(); }
    catch (error) {
      if (this.store.get(task.id)?.sharedConflict) throw error;
      this.failed(error);
    }
    this.changed(); return saved ?? { ...task, id: this.acceptedId(task.id) };
  }
  async mutation(method, params) {
    await this.online();
    const task = await this.bridge.call(method, method === 'dismiss' ? params : { ...params, id: this.acceptedId(params.id) });
    await this.refresh(); return task;
  }
  async runNow(id, machine) {
    const key = this.key, local = this.store.tasks.find(task => task.id === id);
    if (local?.sharedConflict) throw new Error(local.sharedConflict);
    if (local?.sharedTo && local.sharedTo !== key) throw new Error('Connect to this message’s schedule server first.');
    await this.online();
    if (local?.sharedTo && !local.sharedImported) await this.migrate(id);
    if (this.key !== key || this.machine() !== machine) throw new Error('Schedule connection changed. Try again.');
    id = this.acceptedId(id);
    await this.bridge.call('run-now', { id, machine });
    this.retry.delete(id);
    await this.refresh().catch(error => this.failed(error));
  }
  async lock(threadId) {
    if (this.editing.has(threadId) || [...this.locks.values()].some(lease => lease.kind === 'edit' && lease.threadId === threadId && lease.expiresAt > this.bridge.now())) throw new Error('This conversation is already being edited on this computer.');
    this.editing.add(threadId);
    try {
      await this.online();
      const lease = await this.bridge.call('edit-lock', { threadId, machine: this.machine(), recoverOwn: true });
      this.locks.set(lease.token, { ...lease, threadId, kind: 'edit' }); return lease.token;
    } finally { this.editing.delete(threadId); }
  }
  async unlock(token) {
    this.locks.delete(token);
    if (this.enabled) { await this.online(); await this.bridge.call('unlock', { token }); }
  }
  async verify(token) {
    const lease = this.locks.get(token);
    if (!lease || lease.expiresAt <= this.bridge.now()) throw new Error('Shared editing lock expired. Reopen the message editor; your draft is saved.');
    await this.online();
    const tokens = await this.bridge.call('renew', { tokens: [token] });
    if (!tokens.includes(token)) { this.locks.delete(token); throw new Error('Shared editing lock expired. Reopen the message editor; your draft is saved.'); }
    lease.expiresAt = this.bridge.now() + 60000;
  }
  async renew() {
    if (!this.enabled || !this.locks.size) return;
    const eligible = [...this.locks].filter(([, lease]) => this.connection.ready && this.available() && (lease.kind === 'edit' || lease.task?.machine === this.machine())).map(([token]) => token);
    if (!eligible.length) {
      for (const [token, lease] of this.locks) if (lease.expiresAt <= this.bridge.now()) this.locks.delete(token);
      return;
    }
    await this.online();
    const tokens = await this.bridge.call('renew', { tokens: eligible });
    for (const [token, lease] of this.locks) {
      if (tokens.includes(token)) lease.expiresAt = this.bridge.now() + 60000;
      else if (eligible.includes(token) || lease.expiresAt <= this.bridge.now()) this.locks.delete(token);
    }
  }
  async flushReceipts(checkNative = true) {
    for (const receipt of [...this.state.receipts]) {
      if (receipt.server !== this.key) continue;
      const saved = await this.bridge.call('finish', receipt);
      if (receipt.status === 'sent' && saved.status !== 'cancelled' && saved.active !== false) {
        if (!receipt.completed && (!checkNative || !this.connection.ready || !this.available())) continue;
        if (!receipt.completed && receipt.machine !== this.machine()) continue;
        if (!receipt.completed) {
          const session = this.connection.session, now = this.bridge.now();
          const checked = this.receiptChecks.get(receipt.token);
          if (checked?.session === session && checked.machine === this.machine() && checked.nextAt > now) {
            const status = await this.connection.call('thread/read', { threadId: receipt.threadId, includeTurns: false }, 5000).catch(() => ({}));
            if (this.connection.session !== session || receipt.machine !== this.machine()) continue;
            if (!receipt.completed && (status.thread?.id !== receipt.threadId || status.thread.cwd !== receipt.cwd || status.thread.status?.type !== 'idle')) continue;
          }
          if (!receipt.completed) {
            this.receiptChecks.set(receipt.token, { session, machine: this.machine(), nextAt: now + historyRetryMs });
            const result = await this.connection.call('thread/read', { threadId: receipt.threadId, includeTurns: true }, 5000).catch(error => {
              this.log('schedule.receipt.deferred', { threadId: receipt.threadId, error: error.message }); return {};
            });
            if (this.connection.session !== session || receipt.machine !== this.machine()) continue;
            const turn = result.thread?.turns?.find(turn => turn.id === receipt.turnId);
            if (!receipt.completed) {
              if (result.thread?.id !== receipt.threadId || result.thread.cwd !== receipt.cwd || !turn) continue;
              if (!['completed', 'failed', 'interrupted'].includes(turn.status)) {
                this.receiptChecks.set(receipt.token, { session, machine: this.machine(), nextAt: now + historyRecoveryMs });
                continue;
              }
              receipt.completed = true; this.save();
            }
          }
        }
        await this.bridge.call('complete', receipt);
      }
      this.locks.delete(receipt.token); this.receiptChecks.delete(receipt.token);
      this.state.receipts = this.state.receipts.filter(entry => entry !== receipt); this.save();
    }
  }
  matches(task, thread, before = false) {
    return thread?.id === task.threadId && typeof task.cwd === 'string' && (thread.cwd === task.cwd || before && thread.cwd === task.sourceCwd) && (!task.message?.thread.createdAt || task.message.thread.createdAt === thread.createdAt);
  }
  completed({ threadId, turn } = {}) {
    if (!threadId || !turn?.id || !['completed', 'failed', 'interrupted'].includes(turn.status)) return;
    const key = JSON.stringify([this.machine(), threadId, turn.id]);
    this.finished.add(key);
    if (this.finished.size > 1000) this.finished.delete(this.finished.values().next().value);
    let changed = false;
    for (const receipt of this.state.receipts) if (!receipt.completed && receipt.machine === this.machine() && receipt.threadId === threadId && receipt.turnId === turn.id) { receipt.completed = true; changed = true; }
    if (changed) this.save();
  }
  async tick() {
    if (!this.enabled || this.running) return;
    this.running = true;
    const session = this.connection.session, machine = this.machine();
    const current = () => this.enabled && this.connection.ready && this.connection.session === session && this.machine() === machine && this.available();
    try {
      await this.online(); await this.migrate();
      await this.flushReceipts(current());
      const due = current() ? (await this.list({ due: true, machine })).tasks : [];
      due.sort((a, b) => Date.parse(a.runAt) - Date.parse(b.runAt) || (a.id > b.id) - (a.id < b.id));
      for (const task of due) {
        if (!current()) break;
        if (task.machine !== machine || task.status !== 'pending' || Date.parse(task.runAt) > this.bridge.now()) continue;
        if (this.blocked(task.threadId) || (this.retry.get(task.id) || 0) > Date.now()) continue;
        this.dispatching.add(task.threadId);
        let claim, begun = false, historyReservation;
        try {
          const local = this.resolveTask ? await this.resolveTask(task) : task;
          if (!local) continue;
          const before = await this.connection.call('thread/read', { threadId: task.threadId, includeTurns: false }, 5000);
          if (!current() || !this.matches(local, before.thread, true) || before.thread.status?.type === 'active') continue;
          claim = await this.bridge.call('claim', { id: task.id });
          if (!claim) continue;
          this.locks.set(claim.token, { ...claim, threadId: task.threadId, kind: 'delivery' });
          if (this.resolveTask) { claim.task = await this.resolveTask(claim.task); if (!claim.task) continue; }
          const resumed = await this.connection.call('thread/resume', { threadId: task.threadId, excludeTurns: true, ...(claim.task.sourceCwd ? { cwd: claim.task.cwd } : {}) });
          if (!current() || !this.matches(claim.task, resumed.thread) || resumed.thread.status?.type === 'active' || this.blocked(task.threadId)) continue;
          if (this.beforeSend) historyReservation = await this.beforeSend(task.threadId);
          await this.bridge.call('begin', { id: task.id, token: claim.token }); begun = true;
          let receipt;
          try {
            if (!current()) throw new Error('Agent connection changed before delivery.');
            const message = claim.task.message;
            const result = await this.connection.call('turn/start', message ? { ...message.turnSettings, threadId: task.threadId, input: message.input } : { threadId: task.threadId, input: [{ type: 'text', text: claim.task.prompt }] });
            if (historyReservation) await this.afterSend?.(task.threadId, historyReservation, result).catch(error => this.failed(error));
            if (!result.turn?.id) throw new Error('Agent did not confirm a turn identity.');
            receipt = { id: task.id, token: claim.token, threadId: task.threadId, cwd: claim.task.cwd, machine, turnId: result.turn.id, status: 'sent', server: this.key, completed: ['completed', 'failed', 'interrupted'].includes(result.turn.status) || this.finished.has(JSON.stringify([machine, task.threadId, result.turn.id])) };
          } catch (error) {
            if (historyReservation) this.uncertainSend?.(task.threadId, historyReservation);
            if (historyReservation && current() && !/timeout|timed out|connection|closed|disconnect/i.test(error.message)) this.cancelSend?.(task.threadId, historyReservation).catch(failure => this.failed(failure));
            receipt = { id: task.id, token: claim.token, threadId: task.threadId, machine, status: 'unconfirmed', server: this.key };
            this.log('schedule.delivery.unconfirmed', { threadId: task.threadId, error: error.message });
          }
          this.state.receipts.push(receipt); this.save();
          if (receipt.status === 'sent') this.receiptChecks.set(receipt.token, { session, machine, nextAt: this.bridge.now() + historyRecoveryMs });
          await this.flushReceipts();
        } catch (error) {
          this.retry.set(task.id, Date.now() + 60000); this.log('schedule.delivery.deferred', { threadId: task.threadId, error: error.message });
        } finally {
          if (claim && !begun) {
            if (historyReservation) await this.cancelSend?.(task.threadId, historyReservation).catch(error => this.failed(error));
            await this.bridge.call('release', { id: task.id, token: claim.token }).catch(error => this.failed(error));
            this.locks.delete(claim.token);
          }
          this.dispatching.delete(task.threadId);
        }
      }
      await this.refresh();
    } catch (error) { this.failed(error); }
    finally { this.running = false; }
  }
  close() { this.closed = true; clearInterval(this.timer); this.bridge.close(); }
}
module.exports = { SharedSchedules, ScheduleBridge, sharingOptions, serverKey, writePrivate, defaultFolder, spawnSsh };
