const net = require('node:net');
const path = require('node:path');

const socket = process.argv[2];
if (!path.isAbsolute(socket || '')) throw new Error('Configure the mobile companion socket path.');
const connection = net.createConnection(socket);
connection.on('error', () => {
  process.stderr.write('The Remote Codex Android companion is unavailable.\n');
  process.exit(1);
});
connection.on('close', () => process.stdin.pause());
process.stdin.pipe(connection);
connection.pipe(process.stdout);
