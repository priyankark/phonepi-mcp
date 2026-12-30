import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { WebSocket } from 'ws';
import { isPrivateAddress, isTrustedOrigin, refusal } from '../dist/access.js';

const request = (remoteAddress, headers = {}) => ({ socket: { remoteAddress }, headers: { host: '192.168.1.4:11041', ...headers } });
const freePort = async () => {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
};

test('only private, loopback and Tailscale peers are accepted', () => {
  for (const ip of ['127.0.0.1', '::1', '::ffff:192.168.1.9', '10.0.0.2', '172.16.0.1', '100.100.1.1', 'fd7a:115c:a1e0::1', 'fe80::1%en0']) assert.ok(isPrivateAddress(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1', '', undefined]) assert.ok(!isPrivateAddress(ip), String(ip));
});

test('native clients pass while websites and DNS rebinding are refused', () => {
  assert.ok(isTrustedOrigin(undefined, '192.168.1.4:11041'));
  assert.ok(isTrustedOrigin('http://192.168.1.4:11041', '192.168.1.4:11041'));
  assert.ok(isTrustedOrigin('http://mac.tail1.ts.net:11041', 'mac.tail1.ts.net:11041'));
  assert.ok(!isTrustedOrigin('https://evil.example', '127.0.0.1:11041'));
  assert.ok(!isTrustedOrigin('http://evil.example:11041', 'evil.example:11041'));
  assert.ok(!isTrustedOrigin('null', '127.0.0.1:11041'));
  assert.ok(!isTrustedOrigin(undefined, undefined));
});

test('a second device cannot displace the phone, but the phone can reconnect', () => {
  assert.equal(refusal(request('192.168.1.9'), null), null);
  assert.equal(refusal(request('::ffff:192.168.1.9'), '192.168.1.9'), null);
  assert.match(refusal(request('192.168.1.66'), '192.168.1.9'), /another phone/);
  assert.match(refusal(request('192.168.1.66'), null, '192.168.1.9, 100.100.1.1'), /ALLOWED_IPS/);
});

test('a running server refuses a browser page', { timeout: 15000 }, async () => {
  const port = await freePort();
  const server = spawn(process.execPath, ['dist/index.js', '--stdio', '--port', String(port)], { stdio: ['pipe', 'ignore', 'pipe'] });
  try {
    let log = '';
    await new Promise(resolve => server.stderr.on('data', data => { log += data; if (log.includes('is listening')) resolve(); }));
    const page = new WebSocket(`ws://127.0.0.1:${port}`, { origin: 'https://evil.example' });
    const [error] = await once(page, 'error');
    assert.match(error.message, /401/);
    const phone = new WebSocket(`ws://127.0.0.1:${port}`, { origin: `http://127.0.0.1:${port}` });
    await once(phone, 'open');
    phone.terminate();
  } finally { server.kill(); }
});

test('stop leaves an unrelated program on the port alone', { timeout: 15000 }, async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'phonepi-'));
  const port = await freePort();
  const other = spawn(process.execPath, ['-e', `require('net').createServer().listen(${port}, () => console.log('up'))`], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await once(other.stdout, 'data');
    await mkdir(path.join(home, '.phonepi-mcp'));
    await writeFile(path.join(home, '.phonepi-mcp', 'server.pid'), String(other.pid));
    await writeFile(path.join(home, '.phonepi-mcp', 'server.port'), String(port));
    const stop = spawn(process.execPath, ['dist/cli.js', 'stop'], { env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: 'ignore' });
    await once(stop, 'exit');
    assert.equal(other.exitCode, null);
    assert.equal(other.signalCode, null);
  } finally { other.kill(); }
});
