const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { spawnSync } = require('node:child_process');

const unitName = 'remote-codex-android.service';
const installedUnitHeader = '# Installed by Remote Codex\n';
const home = os.homedir();
const app = path.join(home, '.local/share/remote-codex-android/app');
const config = path.join(home, '.config/remote-codex-android/config.json');
const unit = path.join(home, '.config/systemd/user', unitName);
const runtime = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.()}`;
const socketPath = path.join(runtime, 'remote-codex-android/control.sock');

function run(command, args, { allowFailure = false } = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 20000, env: { ...process.env, XDG_RUNTIME_DIR: runtime } });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) throw new Error(result.stderr.trim() || `${command} exited with status ${result.status}.`);
  return result;
}

const systemctl = (args, options) => run('systemctl', ['--user', ...args], options);

function codexExecutable() {
  for (const directory of (process.env.PATH || '').split(path.delimiter).filter(path.isAbsolute)) {
    const file = path.join(directory, 'codex');
    try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return file; } catch {}
  }
  throw new Error('Install and sign in to Codex on the shared server first.');
}

function writeBundle(files) {
  const stage = fs.mkdtempSync(path.join(path.dirname(app), 'install-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      if (typeof content !== 'string' || name.split('/').some(part => !/^[\w.-]+$/.test(part) || part === '.' || part === '..')) throw new Error('Invalid Android companion file.');
      const file = path.join(stage, name);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, content, { flag: 'wx', mode: 0o600 });
    }
    require.resolve('ws', { paths: [stage] });
    for (const name of ['server.cjs', 'relay.cjs', unitName]) fs.accessSync(path.join(stage, 'android/companion', name));
    fs.renameSync(stage, app);
  } finally {
    if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true });
  }
}

function createPrivateFile(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const staged = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(staged, contents, { flag: 'wx', mode: 0o600 });
    fs.linkSync(staged, file);
  } finally { fs.rmSync(staged, { force: true }); }
}

function matchesDatabase(actual, expected) {
  if (typeof actual !== 'string' || !path.isAbsolute(actual)) return false;
  if (path.normalize(actual) === expected) return true;
  try { return fs.realpathSync(actual) === fs.realpathSync(expected); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function liveDatabaseMatches(database, livePid, service) {
  const pid = Number(livePid ?? systemctl(['show', '--property=MainPID', '--value', '--', service]).stdout.trim());
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Could not identify the running Android companion to verify its database.');
  let expected;
  try { expected = fs.realpathSync(database); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  const descriptors = `/proc/${pid}/fd`;
  return fs.readdirSync(descriptors).some(name => {
    const descriptor = path.join(descriptors, name);
    try {
      if (fs.readlinkSync(descriptor) !== expected) return false;
      const opened = fs.statSync(descriptor, { bigint: true });
      const current = fs.statSync(database, { bigint: true });
      return opened.dev === current.dev && opened.ino === current.ino;
    } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  });
}

async function verify({ host, port, database, service }) {
  for (let attempt = 0; !fs.existsSync(socketPath) && attempt < 50; attempt++) await delay(100);
  const live = await new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    let response = '';
    const finish = (error, result) => {
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error); else resolve(result);
    };
    const timer = setTimeout(() => finish(new Error('Android companion did not answer its startup check.')), 18000);
    socket.setEncoding('utf8');
    socket.once('error', finish);
    socket.once('end', () => finish(new Error('Android companion closed before initialization.')));
    socket.once('connect', () => socket.write('{"id":1,"method":"initialize","params":{"protocol":1,"setupCheck":true}}\n'));
    socket.on('data', chunk => {
      response += chunk;
      if (response.length > 65536) return finish(new Error('Android companion returned an oversized startup response.'));
      let end;
      while ((end = response.indexOf('\n')) >= 0) {
        const line = response.slice(0, end);
        response = response.slice(end + 1);
        try {
          const reply = JSON.parse(line);
          if (reply.id === 1) return finish(reply.result?.protocol === 1 ? null : new Error(reply.error || 'Invalid Android companion startup response.'), reply.result);
        } catch (error) { return finish(error); }
      }
    });
  });
  if (live.host !== host || live.port !== port) {
    throw new Error(`The running Android companion uses a different SSH profile. Check desktopHost and desktopPort in ${config}, then restart its service.`);
  }
  if (database && !liveDatabaseMatches(database, live.pid, service)) {
    throw new Error(`The running Android companion is using a different database than ${database}. Check ${config} and restart its service.`);
  }
}

function ensureLinger(allowEnable) {
  const uid = String(process.getuid());
  const hasLinger = run('loginctl', ['show-user', uid, '--property=Linger', '--value'], { allowFailure: true }).stdout.trim() === 'yes';
  return hasLinger || (allowEnable && run('loginctl', ['--no-ask-password', 'enable-linger', uid], { allowFailure: true }).status === 0);
}

function serviceState() {
  const state = systemctl(['show', unitName, '--property=Id,LoadState,UnitFileState'], { allowFailure: true });
  const { Id, LoadState: loadState, UnitFileState: enablement } = Object.fromEntries(state.stdout.split('\n')
    .filter(line => line.includes('=')).map(line => line.split('=', 2)));
  if (!loadState || state.status && loadState !== 'not-found') throw new Error(state.stderr.trim() || 'The SSH account needs a systemd user service manager.');
  if (loadState === 'masked') throw new Error('The Android companion service is masked on the shared server.');
  const service = Id || unitName;
  if (!/^[\w.:@\\-]+\.service$/.test(service)) throw new Error('The Android companion systemd unit name is invalid.');
  return { service, loadState, enablement: loadState === 'not-found' ? 'not-found' : enablement };
}

function hasPersistentBootLink(service) {
  const result = systemctl(['is-enabled', '--full', '--no-pager', '--', service], { allowFailure: true });
  if (result.status !== 0) return false;
  const targets = result.stdout.split('\n').map(line => line.trim()).filter(path.isAbsolute)
    .map(link => /^(.*\.target)\.(?:wants|requires|upholds)$/.exec(path.basename(path.dirname(link)))?.[1])
    .filter(Boolean);
  if (targets.includes('default.target')) return true;
  if (!targets.length) return false;
  const bootTarget = systemctl(['get-default'], { allowFailure: true });
  return bootTarget.status === 0 && targets.includes(bootTarget.stdout.trim());
}

function serviceExecutable(file) {
  return JSON.stringify(file.replaceAll('%', '%%').replaceAll('$', '$$'));
}

async function setup({ host, port, cwd, folder, checkDatabase, files }) {
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Android companion setup requires Node.js 24 on the shared server.');
  const { service, loadState, enablement } = serviceState();
  const relay = path.join(app, 'android/companion/relay.cjs');
  const missing = !fs.existsSync(relay);
  if (missing && !files) return { status: 'missing' };
  if (missing && fs.existsSync(app)) throw new Error('The existing Android companion installation is incomplete.');

  const syncFolder = folder.startsWith('~/') ? path.join(home, folder.slice(2)) : folder;
  const database = path.join(syncFolder, 'schedules.sqlite');
  const hasConfig = fs.existsSync(config);
  if (checkDatabase && hasConfig) {
    const savedDatabase = JSON.parse(fs.readFileSync(config, 'utf8')).database;
    if (!matchesDatabase(savedDatabase, database)) throw new Error(`The companion's database in ${config} does not match the desktop sync database ${database}. Update the companion configuration and restart its service.`);
  }

  const hasUnit = fs.existsSync(unit);
  const managed = hasUnit && fs.readFileSync(unit, 'utf8').startsWith(installedUnitHeader);
  const needsUnit = loadState === 'not-found' && !hasUnit;
  const enable = needsUnit || (managed && ['not-found', 'disabled', 'enabled-runtime'].includes(enablement));
  const active = systemctl(['is-active', '--quiet', '--', service], { allowFailure: true }).status === 0;
  if (missing) writeBundle(files);
  const profile = { host, port, database: checkDatabase ? database : null, service };
  if (active && !enable) {
    await verify(profile);
    return { status: missing ? 'installed' : 'ready', service, bootEnabled: enablement === 'enabled' && hasPersistentBootLink(service), linger: ensureLinger(managed) };
  }

  const codexPath = !hasConfig || needsUnit ? codexExecutable() : null;
  if (!hasConfig) {
    const workspace = fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory() ? cwd : home;
    createPrivateFile(config, JSON.stringify({ desktopHost: host, desktopPort: port, workspace,
      database, codexPath, dispatchSchedules: false }, null, 2) + '\n');
  }
  if (needsUnit) {
    const source = fs.readFileSync(path.join(app, 'android/companion', unitName), 'utf8');
    const directories = new Set([path.dirname(process.execPath), path.dirname(codexPath), '/usr/local/bin', '/usr/bin', '/bin']);
    const searchPath = JSON.stringify(`PATH=${[...directories].join(':').replaceAll('%', '%%')}`);
    const service = source.replace(/^Environment=PATH=.*$/m, () => `Environment=${searchPath}`)
      .replace('ExecStartPre=/usr/local/bin/codex', () => `ExecStartPre=${serviceExecutable(codexPath)}`)
      .replace('ExecStart=/usr/local/bin/node', () => `ExecStart=${serviceExecutable(process.execPath)}`);
    createPrivateFile(unit, installedUnitHeader + service);
  }
  if (loadState === 'not-found') systemctl(['daemon-reload']);
  systemctl(enable ? ['enable', '--now', '--', service] : ['start', '--', service]);
  await verify(profile);
  return { status: missing ? 'installed' : 'started', service, bootEnabled: hasPersistentBootLink(service), linger: ensureLinger(true) };
}

async function main(request) {
  process.umask(0o077);
  if (typeof request.host !== 'string' || !Number.isInteger(request.port) || !path.isAbsolute(request.cwd) ||
      typeof request.folder !== 'string' || !request.folder.startsWith('~/') && !path.isAbsolute(request.folder)) throw new Error('Invalid Android companion setup profile.');
  process.stdout.write(JSON.stringify(await setup(request)) + '\n');
}
