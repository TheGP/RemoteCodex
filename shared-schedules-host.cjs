const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { ScheduleStore, checkScheduleRetry, scheduleDraftConflict, scheduleDraftSource, retainScheduleIdentity } = require('./scheduler.cjs');
const { StateDatabase } = require('./sync-state.cjs');

const leaseMs = 60000;
const schedulePageSize = 500;
const schedulePageBytes = 4 * 1024 * 1024;
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 200;
const scope = (machine, threadId) => {
  if (typeof machine !== 'string' || !machine.startsWith('access:') || machine.length > 500 || !validId(threadId)) throw new Error('Invalid conversation.');
  return JSON.stringify([machine, threadId]);
};

function rememberScheduleDrafts(rows) {
  return `INSERT INTO schedule_drafts(task_id,machine,thread_id,draft_id,request_hash)
    SELECT id, machine, thread_id, draft_id, request_hash FROM (
      SELECT id, machine, thread_id, json_extract(payload,'$.requestHash') AS request_hash,
        COALESCE(CASE WHEN json_valid(source) THEN
          CASE WHEN json_extract(source,'$[0]')=machine THEN json_extract(source,'$[#-1]') END
        END, json_extract(payload,'$.message.draftId')) AS draft_id
      FROM (SELECT *, CASE WHEN substr(json_extract(payload,'$.sourceId'),1,6)='draft:'
        THEN substr(json_extract(payload,'$.sourceId'),7) END AS source FROM (${rows}))
    ) WHERE typeof(draft_id)='text' AND length(draft_id) BETWEEN 1 AND 200
    ON CONFLICT(task_id) DO UPDATE SET request_hash=excluded.request_hash
    WHERE schedule_drafts.request_hash IS NULL AND excluded.request_hash IS NOT NULL
      AND schedule_drafts.draft_id=excluded.draft_id`;
}

class SharedScheduleDatabase {
  constructor(file) {
    this.file = path.resolve(file);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    fs.chmodSync(file, 0o600);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=256; PRAGMA max_page_count=2097152;
      CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, machine TEXT NOT NULL, thread_id TEXT NOT NULL, status TEXT NOT NULL, run_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, summary TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS due_tasks ON tasks(machine,thread_id,status,run_at);
      CREATE INDEX IF NOT EXISTS schedule_pending_by_id ON tasks(machine,id,run_at) WHERE status='pending';
      CREATE TABLE IF NOT EXISTS schedule_list_revision(id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
      INSERT OR IGNORE INTO schedule_list_revision VALUES(1,lower(hex(randomblob(16))));
      ${['INSERT', 'UPDATE', 'DELETE'].map(event => `CREATE TRIGGER IF NOT EXISTS schedule_list_after_${event.toLowerCase()}
        AFTER ${event} ON tasks BEGIN UPDATE schedule_list_revision SET value=lower(hex(randomblob(16))) WHERE id=1; END;`).join('\n')}
      CREATE TABLE IF NOT EXISTS schedule_profile_revision(machine TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT OR IGNORE INTO schedule_profile_revision VALUES('',lower(hex(randomblob(16))));
      ${Object.entries({
        INSERT: 'SELECT NEW.machine AS machine',
        UPDATE: 'SELECT NEW.machine AS machine UNION SELECT OLD.machine',
        DELETE: 'SELECT OLD.machine AS machine'
      }).map(([event, machines]) => `CREATE TRIGGER IF NOT EXISTS schedule_profile_after_${event.toLowerCase()}
        AFTER ${event} ON tasks BEGIN
          INSERT INTO schedule_profile_revision SELECT machine,lower(hex(randomblob(16))) FROM (${machines}) WHERE true
          ON CONFLICT(machine) DO UPDATE SET value=excluded.value;
        END;`).join('\n')}
      CREATE TABLE IF NOT EXISTS tombstones(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS leases(resource TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL, owner TEXT NOT NULL, kind TEXT NOT NULL, task_id TEXT, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS server_schedule_runners(machine TEXT PRIMARY KEY, owner TEXT NOT NULL);`);
    this.migrateScheduleDrafts();
    this.state = new StateDatabase(this.db);
  }
  migrateScheduleDrafts() {
    const migrated = this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='park_schedule_duplicate'");
    if (migrated.get()) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!migrated.get()) {
        const rememberNew = rememberScheduleDrafts('SELECT NEW.id AS id, NEW.machine AS machine, NEW.thread_id AS thread_id, NEW.payload AS payload');
        if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='schedule_drafts'").get()) {
          this.db.exec(`CREATE TABLE schedule_drafts(task_id TEXT PRIMARY KEY, machine TEXT NOT NULL, thread_id TEXT NOT NULL, draft_id TEXT NOT NULL, request_hash TEXT);
          CREATE INDEX schedule_drafts_scope ON schedule_drafts(machine,thread_id,draft_id);
          ${rememberScheduleDrafts(`SELECT id,machine,thread_id,payload FROM tasks UNION ALL
            SELECT id,json_extract(payload,'$.machine'),json_extract(payload,'$.threadId'),payload FROM tombstones`)};
          CREATE TRIGGER remember_schedule_draft_update AFTER UPDATE OF payload ON tasks
            WHEN NOT EXISTS (SELECT 1 FROM schedule_drafts WHERE task_id=NEW.id AND request_hash IS NOT NULL)
            BEGIN ${rememberNew}; END;`);
          const legacy = this.db.prepare(`SELECT tasks.payload FROM tasks JOIN schedule_drafts AS draft ON draft.task_id=tasks.id
            WHERE draft.request_hash IS NULL`);
          const saveHash = this.db.prepare('UPDATE schedule_drafts SET request_hash=? WHERE task_id=?');
          for (const { payload } of legacy.iterate()) {
            const task = retainScheduleIdentity(JSON.parse(payload));
            if (task.requestHash) saveHash.run(task.requestHash, task.id);
          }
        }
        // Duplicate rows remain readable by their original IDs so legacy outboxes can finish importing.
        this.db.exec(`DROP TRIGGER IF EXISTS remember_schedule_draft_insert;
          DROP TRIGGER IF EXISTS reserve_schedule_draft_insert;
          CREATE TABLE IF NOT EXISTS schedule_duplicates(id TEXT PRIMARY KEY, original_id TEXT NOT NULL);
          CREATE TRIGGER park_schedule_duplicate AFTER INSERT ON schedule_duplicates BEGIN
            UPDATE tasks SET status='duplicate',
              summary=json_set(summary,'$.status','duplicate','$.needsReview',json('true'),'$.duplicateOf',NEW.original_id),
              payload=json_set(payload,'$.status','duplicate','$.needsReview',json('true'),'$.duplicateOf',NEW.original_id)
              WHERE id=NEW.id AND status IN ('pending','claimed');
            DELETE FROM leases WHERE task_id=NEW.id AND EXISTS (SELECT 1 FROM tasks WHERE id=NEW.id AND status='duplicate');
          END;
          INSERT INTO schedule_duplicates
            SELECT id, original_id FROM (
              SELECT d.task_id AS id, t.status,
                first_value(d.task_id) OVER (PARTITION BY d.machine,d.thread_id,d.draft_id
                  ORDER BY CASE WHEN t.status IS NULL OR t.status IN ('sent','sending','unconfirmed','cancelled') THEN 0
                    WHEN t.status='claimed' THEN 1 ELSE 2 END, t.run_at,d.task_id) AS original_id
              FROM schedule_drafts d LEFT JOIN tasks t ON t.id=d.task_id
            ) WHERE id<>original_id AND status IN ('pending','claimed');
          CREATE TRIGGER reserve_schedule_draft_insert AFTER INSERT ON tasks BEGIN
            ${rememberNew};
            INSERT INTO schedule_duplicates(id,original_id)
              SELECT NEW.id,accepted.task_id FROM schedule_drafts AS inserted JOIN schedule_drafts AS accepted USING (machine,thread_id,draft_id)
              WHERE inserted.task_id=NEW.id AND accepted.task_id<>NEW.id
                AND NOT EXISTS (SELECT 1 FROM schedule_duplicates WHERE id=accepted.task_id)
              ORDER BY accepted.task_id LIMIT 1;
          END;`);
      }
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  close() { this.db.close(); }
  getRunner(machine) {
    scope(machine, 'server-runner');
    return this.db.prepare('SELECT owner FROM server_schedule_runners WHERE machine=?').get(machine)?.owner ?? null;
  }
  registerRunner(machine, owner) {
    scope(machine, 'server-runner');
    if (!validId(owner)) throw new Error('Invalid schedule runner identity.');
    this.db.prepare('INSERT OR IGNORE INTO server_schedule_runners VALUES(?,?)').run(machine, owner);
    if (this.getRunner(machine) !== owner) throw new Error('This profile already has a different server schedule runner.');
  }
  unregisterRunner(machine, owner) {
    scope(machine, 'server-runner');
    if (!validId(owner)) throw new Error('Invalid schedule runner identity.');
    this.db.prepare('DELETE FROM server_schedule_runners WHERE machine=? AND owner=?').run(machine, owner);
  }
  get(id) {
    const row = this.db.prepare(`SELECT saved.payload, draft.draft_id, draft.request_hash FROM (
      SELECT payload FROM tasks WHERE id=? UNION ALL SELECT payload FROM tombstones WHERE id=? LIMIT 1
    ) AS saved LEFT JOIN schedule_drafts AS draft ON draft.task_id=?`).get(id, id, id);
    if (!row) return null;
    const task = JSON.parse(row.payload);
    if (row.draft_id) task.sourceId ??= scheduleDraftSource({ machine: task.machine, draftId: row.draft_id });
    if (row.request_hash) task.requestHash ??= row.request_hash;
    return task;
  }
  findDraftSchedule(machine, threadId, draftId) {
    const row = this.db.prepare(`SELECT draft.task_id FROM schedule_drafts AS draft LEFT JOIN tasks ON tasks.id=draft.task_id
      WHERE draft.machine=? AND draft.thread_id=? AND draft.draft_id=? AND NOT EXISTS (SELECT 1 FROM schedule_duplicates WHERE id=draft.task_id)
      ORDER BY tasks.id IS NULL,tasks.run_at,draft.task_id LIMIT 1`).get(machine, threadId, draftId);
    return row ? this.get(row.task_id) : null;
  }
  put(task, now) {
    const { message, ...summary } = task;
    this.db.prepare(`INSERT INTO tasks VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,run_at=excluded.run_at,updated_at=excluded.updated_at,summary=excluded.summary,payload=excluded.payload`)
      .run(task.id, task.machine, task.threadId, task.status, Date.parse(task.runAt), now, JSON.stringify(summary), JSON.stringify(task));
    return task;
  }
  sweep(now) {
    for (const lease of this.db.prepare('SELECT * FROM leases WHERE expires_at<=?').all(now)) {
      const task = lease.task_id && this.get(lease.task_id);
      if (task?.delivery?.token === lease.token && ['claimed', 'sending'].includes(task.status)) {
        task.status = task.status === 'claimed' ? 'pending' : 'unconfirmed';
        task.error = task.status === 'unconfirmed' ? 'Delivery was not confirmed before the sending computer disconnected; check chat history before scheduling again.' : null;
        this.put(task, now);
      }
      if (task?.delivery?.token === lease.token && task.status === 'sent' && task.active) this.put({ ...task, needsReview: true, error: 'The sending computer disconnected before confirming this run finished. Check its history before dismissing.' }, now);
    }
    this.db.prepare('DELETE FROM leases WHERE expires_at<=?').run(now);
    const expired = this.db.prepare("SELECT payload FROM tasks WHERE status IN ('sent','cancelled') AND json_extract(payload,'$.active') IS NOT 1 AND updated_at<?").all(now - 7 * 86400000);
    for (const row of expired) {
      const { id, machine, threadId, status, turnId, delivery, runAt, dismissed, requestHash, sourceId } = retainScheduleIdentity(JSON.parse(row.payload));
      this.db.prepare('INSERT OR IGNORE INTO tombstones VALUES(?,?)').run(id, JSON.stringify({ id, machine, threadId, status, turnId, delivery, runAt, dismissed, requestHash, sourceId, active: false, retired: true }));
      this.db.prepare('DELETE FROM tasks WHERE id=?').run(id);
    }
  }
  lease(task, token, owner, kind, now) {
    const lease = this.db.prepare('SELECT * FROM leases WHERE resource=?').get(scope(task.machine, task.threadId));
    if (!lease || lease.kind !== kind || lease.token !== token || lease.owner !== owner || lease.expires_at <= now) throw new Error('This schedule lock expired. Reopen the editor or refresh schedules.');
    return lease;
  }
  request(method, args = {}, owner, now = Date.now()) {
    if (!validId(owner) || !args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Invalid shared schedule request.');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.sweep(now);
      const result = this.perform(method, args, owner, now);
      this.db.exec('COMMIT');
      return { result, serverNow: now };
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  perform(method, args, owner, now) {
    if (method === 'hello') return { protocol: 1, leaseMs };
    if (method.startsWith('state-') || method.startsWith('blob-') || method.startsWith('history-')) return this.state.request(method, args, owner, now);
    if (method === 'storage-info') {
      const directory = path.dirname(this.file);
      let bytes = 0, remaining = 10000, complete = true;
      const folders = [directory];
      while (folders.length && complete) {
        const folder = folders.pop();
        const entries = fs.opendirSync(folder);
        try {
          let entry;
          while ((entry = entries.readSync())) {
            if (--remaining < 0) { complete = false; break; }
            const file = path.join(folder, entry.name);
            let stat;
            try { stat = fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
            if (stat.isFile()) bytes += stat.size;
            else if (stat.isDirectory()) folders.push(file);
          }
        } finally { entries.closeSync(); }
      }
      return { directory, bytes, complete, measuredAt: new Date(now).toISOString() };
    }
    if (method === 'list') {
      return this.list(args, now);
    }
    if (method === 'find-draft-schedule') {
      scope(args.machine, args.threadId);
      if (!validId(args.draftId)) throw new Error('Invalid schedule draft identity.');
      const { machine, threadId, draftId, legacyIds } = args;
      const task = this.findDraftSchedule(machine, threadId, draftId);
      if (legacyIds === undefined) return task;
      if (!Array.isArray(legacyIds) || !legacyIds.every(validId)) throw new Error('Invalid legacy schedule identities.');
      const unidentifiedLegacy = !task && Boolean(this.db.prepare(`SELECT 1 FROM json_each(?) AS legacy
        LEFT JOIN schedule_drafts AS draft ON draft.task_id=legacy.value AND draft.machine=? AND draft.thread_id=?
        WHERE draft.task_id IS NULL LIMIT 1`).get(JSON.stringify(legacyIds), machine, threadId));
      return { task, unidentifiedLegacy };
    }
    if (method === 'create' || method === 'import') {
      const memory = new ScheduleStore(null);
      let task;
      if (method === 'create') task = memory.enqueue(args.message, args.hours, now);
      else {
        const source = args.task;
        if (!source || source.status !== 'pending' || !validId(source.id) || !Number.isFinite(Date.parse(source.runAt))) throw new Error('Only pending schedules can be shared.');
        const thread = source.message?.thread || { id: source.threadId, cwd: source.cwd, name: source.title };
        task = source.message ? memory.enqueue(source.message, 1, now) : memory.add(thread, { prompt: source.prompt, delay_seconds: 1 }, null, now);
        Object.assign(task, { id: source.id, machine: source.machine || 'access:local', runAt: source.runAt, createdAt: source.createdAt || task.createdAt });
        if (typeof source.requestHash === 'string' && /^[a-f0-9]{64}$/.test(source.requestHash)) task.requestHash = source.requestHash;
        if (task.threadId !== source.threadId || task.message && task.machine !== task.message.machine) throw new Error('Schedule conversation does not match its message.');
      }
      if (args.id !== undefined) { if (!validId(args.id)) throw new Error('Invalid schedule identity.'); task.id = args.id; }
      scope(task.machine, task.threadId);
      const duplicate = this.db.prepare('SELECT original_id FROM schedule_duplicates WHERE id=?').get(task.id);
      const existing = this.get(duplicate?.original_id ?? task.id) ?? (task.sourceId && this.findDraftSchedule(task.machine, task.threadId, task.message.draftId));
      if (existing) {
        if (existing.machine !== task.machine || existing.threadId !== task.threadId) throw new Error('This schedule identity belongs to another conversation.');
        if (method === 'create' || existing.id !== task.id) checkScheduleRetry(existing, task.message, task.requestHash);
        return existing;
      }
      if (this.db.prepare("SELECT count(*) AS total FROM tasks WHERE status IN ('pending','claimed','sending')").get().total >= 1000) throw new Error('Cancel pending tasks before scheduling more.');
      task.originDevice = owner;
      return this.put(task, now);
    }
    if (method === 'edit-lock') {
      const resource = scope(args.machine, args.threadId);
      if (args.recoverOwn !== undefined && typeof args.recoverOwn !== 'boolean') throw new Error('Invalid editing lock recovery.');
      const previous = this.db.prepare('SELECT * FROM leases WHERE resource=?').get(resource);
      if (previous && !(args.recoverOwn === true && previous.owner === owner && previous.kind === 'edit')) throw new Error('Another computer is editing or sending to this conversation.');
      if (previous) this.db.prepare('DELETE FROM leases WHERE resource=? AND token=?').run(resource, previous.token);
      const token = randomUUID();
      this.db.prepare('INSERT INTO leases VALUES(?,?,?,?,?,?)').run(resource, token, owner, 'edit', null, now + leaseMs);
      return { token, expiresAt: now + leaseMs };
    }
    if (method === 'unlock') {
      if (!validId(args.token)) throw new Error('Invalid lock.');
      this.db.prepare("DELETE FROM leases WHERE token=? AND owner=? AND kind='edit'").run(args.token, owner);
      return {};
    }
    if (method === 'renew') {
      if (!Array.isArray(args.tokens) || args.tokens.length > 1000 || !args.tokens.every(validId)) throw new Error('Invalid locks.');
      return args.tokens.filter(token => this.db.prepare('UPDATE leases SET expires_at=? WHERE token=? AND owner=? AND expires_at>?').run(now + leaseMs, token, owner, now).changes > 0);
    }
    if (!validId(args.id)) throw new Error('Invalid schedule identity.');
    const task = this.get(args.id);
    if (!task) throw new Error('Scheduled task not found.');
    const resource = scope(task.machine, task.threadId);
    if (method === 'get' || method === 'edit') {
      this.lease(task, args.token, owner, 'edit', now);
      if (task.status !== 'pending') throw new Error('This scheduled message is no longer pending.');
      if (method === 'get') return task;
      const memory = new ScheduleStore(null); memory.tasks = [task];
      return this.put(memory.edit(task.id, args.patch, now), now);
    }
    if (method === 'cancel') {
      if (task.status === 'cancelled') return task;
      if (task.status !== 'pending') throw new Error('This task is being sent or has already been attempted; check chat history.');
      if (this.db.prepare("SELECT 1 FROM leases WHERE resource=? AND kind='edit'").get(resource)) throw new Error('Close the scheduled editor before cancelling this task.');
      return this.put({ ...retainScheduleIdentity(task), status: 'cancelled', message: null }, now);
    }
    if (method === 'run-now') {
      if (task.machine !== args.machine) throw new Error('Open this scheduled message on its original machine.');
      if (this.db.prepare("SELECT 1 FROM leases WHERE resource=? AND kind='edit'").get(resource)) throw new Error('Close the scheduled editor before sending this message.');
      const memory = new ScheduleStore(null); memory.tasks = [task];
      this.put(memory.runNow(task.id, now), now);
      return {};
    }
    if (method === 'claim') {
      const runner = this.getRunner(task.machine);
      if (runner && runner !== owner) return null;
      if (task.status !== 'pending' || Date.parse(task.runAt) > now || this.db.prepare('SELECT 1 FROM leases WHERE resource=?').get(resource)) return null;
      if (this.db.prepare("SELECT 1 FROM tasks WHERE machine=? AND thread_id=? AND (status='unconfirmed' OR json_extract(payload,'$.active')=1)").get(task.machine, task.threadId)) return null;
      const earliest = this.db.prepare("SELECT id FROM tasks WHERE machine=? AND thread_id=? AND status='pending' AND run_at<=? ORDER BY run_at,id LIMIT 1").get(task.machine, task.threadId, now);
      if (earliest?.id !== task.id) return null;
      const token = randomUUID();
      this.db.prepare('INSERT INTO leases VALUES(?,?,?,?,?,?)').run(resource, token, owner, 'delivery', task.id, now + leaseMs);
      task.status = 'claimed'; task.delivery = { token, owner };
      this.put(task, now);
      return { task, token, expiresAt: now + leaseMs };
    }
    if (method === 'begin' || method === 'release') {
      this.lease(task, args.token, owner, 'delivery', now);
      if (task.status !== 'claimed' || task.delivery?.token !== args.token) throw new Error('This delivery is no longer claimed by this computer.');
      task.status = method === 'begin' ? 'sending' : 'pending';
      this.put(task, now);
      if (method === 'release') this.db.prepare('DELETE FROM leases WHERE token=? AND owner=?').run(args.token, owner);
      return task;
    }
    if (method === 'finish') {
      if (task.status === 'cancelled' && task.dismissed && task.delivery?.owner === owner && task.delivery.token === args.token) return task;
      if (!['sent', 'unconfirmed'].includes(args.status) || task.delivery?.owner !== owner || task.delivery.token !== args.token || !['sending', 'unconfirmed', 'sent'].includes(task.status)) throw new Error('This computer does not own the delivery receipt.');
      if (task.status === 'sent') {
        if (args.status !== 'sent' || task.turnId !== args.turnId) throw new Error('Receipt does not match the confirmed delivery.');
        return task;
      }
      if (args.status === 'sent' && !validId(args.turnId)) throw new Error('Missing confirmed turn.');
      Object.assign(task, { status: args.status, error: args.status === 'sent' ? null : 'Delivery was not confirmed; check chat history before scheduling again.' });
      if (args.status === 'sent') {
        retainScheduleIdentity(task);
        Object.assign(task, { message: null, turnId: args.turnId, active: true, needsReview: false, sentAt: new Date(now).toISOString() });
      }
      this.put(task, now);
      if (args.status !== 'sent') this.db.prepare('DELETE FROM leases WHERE token=? AND owner=?').run(args.token, owner);
      return task;
    }
    if (method === 'complete') {
      if (task.status !== 'sent' || task.turnId !== args.turnId || task.delivery?.token !== args.token || task.delivery?.owner !== owner) throw new Error('This run does not match its delivery receipt.');
      if (!task.active) return task;
      this.db.prepare('DELETE FROM leases WHERE token=? AND owner=?').run(args.token, owner);
      return this.put({ ...task, active: false, needsReview: false, error: null }, now);
    }
    if (method === 'dismiss') {
      if (task.status === 'cancelled' && task.dismissed) return task;
      if (task.status !== 'duplicate' && task.status !== 'unconfirmed' && !(task.status === 'sent' && task.needsReview)) throw new Error('Only uncertain deliveries can be dismissed after checking history.');
      if (this.db.prepare('SELECT 1 FROM leases WHERE resource=?').get(resource)) throw new Error('A computer is still sending or editing this conversation.');
      return this.put({ ...retainScheduleIdentity(task), status: 'cancelled', active: false, needsReview: false, dismissed: true, message: null }, now);
    }
    throw new Error('Unsupported shared schedule operation.');
  }

  list({ machine, after, due, revision }, now) {
    if (machine !== undefined || due) scope(machine, 'schedule-list');
    const paged = after !== undefined;
    if ((paged && after !== '' && !validId(after)) || (due !== undefined && (due !== true || !paged))) throw new Error('Invalid schedule page.');
    let listRevision;
    if (paged && !due) {
      listRevision = machine === undefined
        ? this.db.prepare('SELECT value FROM schedule_list_revision WHERE id=1').get().value
        : this.db.prepare("SELECT value FROM schedule_profile_revision WHERE machine IN (?, '') ORDER BY machine DESC LIMIT 1").get(machine).value;
    }
    if (listRevision !== undefined && after === '' && revision === listRevision) return { unchanged: true, revision: listRevision };
    const filter = machine === undefined ? '' : ' AND machine=?';
    const scopeArgs = machine === undefined ? [] : [machine];
    const rows = paged
      ? this.db.prepare(`SELECT id, machine, thread_id, run_at, status, summary FROM tasks WHERE id>? ${filter}
          ${due ? "AND status='pending' AND run_at<=?" : ''} ORDER BY id LIMIT ?`)
        .iterate(after, ...scopeArgs, ...(due ? [now] : []), schedulePageSize + 1)
      : this.db.prepare(`SELECT id, machine, thread_id, run_at, status, summary FROM tasks WHERE 1=1 ${filter}
          ORDER BY CASE WHEN status='pending' THEN 0
            WHEN status IN ('claimed','sending','unconfirmed') OR (status='sent' AND json_extract(summary,'$.active')=1) THEN 1
            WHEN status='duplicate' THEN 2 ELSE 3 END,run_at,id LIMIT 2000`).iterate(...scopeArgs);
    const tasks = [];
    let cursor = null, bytes = 0;
    for (const row of rows) {
      if (paged && tasks.length === schedulePageSize) return { tasks, next: cursor, revision: listRevision };
      let task = JSON.parse(row.summary);
      if (task.prompt.length > 1024) task.prompt = task.prompt.slice(0, 1024) + '…';
      if (task.title?.length > 1024) task.title = task.title.slice(0, 1024) + '…';
      let size = Buffer.byteLength(JSON.stringify(task)) + 1;
      if (size > schedulePageBytes) {
        // A legacy import can contain large metadata. Keep its row available for review.
        task = {
          id: row.id, machine: row.machine, threadId: row.thread_id, status: row.status,
          runAt: new Date(row.run_at).toISOString(), prompt: task.prompt, title: task.title,
          cwd: task.cwd?.length <= 32768 ? task.cwd : null, originDevice: task.originDevice,
          active: task.active === true, needsReview: task.needsReview === true
        };
        size = Buffer.byteLength(JSON.stringify(task)) + 1;
      }
      if (bytes + size > schedulePageBytes) {
        if (!paged) break;
        return { tasks, next: cursor, revision: listRevision };
      }
      bytes += size;
      tasks.push(task);
      cursor = row.id;
    }
    return paged ? { tasks, next: null, revision: listRevision } : tasks;
  }
}

function run() {
  process.umask(0o077);
  const requested = process.argv[2] || path.join(os.homedir(), '.local/share/remote-codex/schedule-sync/schedules.sqlite');
  const file = requested.startsWith('~/') ? path.join(os.homedir(), requested.slice(2)) : requested;
  if (!path.isAbsolute(file) || /[\x00-\x1f\x7f]/.test(file)) throw new Error('Use an absolute server database path.');
  const store = new SharedScheduleDatabase(file);
  const decoder = new (require('node:string_decoder').StringDecoder)('utf8');
  let buffer = '', lastProgress = 0;
  process.stdin.on('data', chunk => {
    buffer += decoder.write(chunk);
    if (Buffer.byteLength(buffer) > 64 * 1024 * 1024) { process.stderr.write('Shared schedule request exceeds 64 MB.\n'); process.exit(1); }
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
      let request;
      try {
        request = JSON.parse(line);
        const response = store.request(request.method, request.params, request.owner);
        process.stdout.write(JSON.stringify({ id: request.id, ...response }) + '\n');
      } catch (error) {
        const code = error.code === scheduleDraftConflict ? scheduleDraftConflict : undefined;
        process.stdout.write(JSON.stringify({ id: request?.id ?? null, error: error.message, code }) + '\n');
      }
    }
    // A flushed client pipe can still contain megabytes queued inside SSH.
    // Report bytes arriving here so slow uploads retain an inactivity deadline.
    if (buffer.length && Date.now() - lastProgress >= 1000) {
      lastProgress = Date.now(); process.stdout.write('{"progress":true}\n');
    }
  });
  process.stdin.on('end', () => { store.close(); });
}
if (require.main === module) run();
module.exports = { SharedScheduleDatabase, leaseMs };
