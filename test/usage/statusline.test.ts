import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { execSync, spawnSync } from 'node:child_process';
import { StatuslineInstaller, statuslineText, STATUSLINE_SCRIPT } from '../../src/usage/statusline';

describe('statuslineText', () => {
  it('prints what the payload has', () => {
    expect(statuslineText({
      rate_limits: { five_hour: { used_percentage: 82.4 }, seven_day: { used_percentage: 61 } },
      context_window: { used_percentage: 64 },
    })).toBe('5h 82% · wk 61% · ctx 64%');
    expect(statuslineText({ context_window: { used_percentage: 5 } })).toBe('ctx 5%');
    expect(statuslineText({})).toBe('');
  });
});

describe('StatuslineInstaller', () => {
  let dir: string;
  let cfg: string;
  let settings: string;
  const read = () => JSON.parse(fs.readFileSync(settings, 'utf8')) as Record<string, any>;
  const make = () => new StatuslineInstaller(cfg, settings);

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'statusline-')));
    cfg = path.join(dir, 'cfg');
    settings = path.join(dir, 'home', 'settings.json');
    fs.mkdirSync(path.dirname(settings), { recursive: true });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('sets itself when there is no statusLine (and creates the file)', () => {
    const i = make();
    expect(i.install()).toBe('installed');
    expect(read().statusLine).toEqual({ type: 'command', command: `"${i.scriptPath}"` });
    expect(fs.statSync(i.scriptPath).mode & 0o111).not.toBe(0);
    expect(i.status().state).toBe('installed');
  });

  it('is idempotent and leaves other settings alone', () => {
    fs.writeFileSync(settings, JSON.stringify({ model: 'opus', hooks: { Stop: [] } }));
    const i = make();
    i.install();
    const once = fs.readFileSync(settings, 'utf8');
    i.install();
    expect(fs.readFileSync(settings, 'utf8')).toBe(once);
    expect(read()).toMatchObject({ model: 'opus', hooks: { Stop: [] } });
  });

  it('wraps the user\'s own statusLine, keeping its command and other fields', () => {
    fs.writeFileSync(settings, JSON.stringify({ statusLine: { type: 'command', command: 'echo mine', padding: 2 } }));
    const i = make();
    expect(i.install()).toBe('wrapped');
    expect(read().statusLine).toEqual({ type: 'command', command: `"${i.scriptPath}"`, padding: 2 });
    expect(fs.readFileSync(path.join(cfg, 'statusline-prev.cmd'), 'utf8')).toBe('echo mine');
    expect(i.status()).toMatchObject({ state: 'wrapped', wrapped: 'echo mine' });
    // installing again does not wrap ourselves
    expect(i.install()).toBe('wrapped');
    expect(fs.readFileSync(path.join(cfg, 'statusline-prev.cmd'), 'utf8')).toBe('echo mine');
  });

  it('uninstall puts the wrapped statusLine back, or removes ours', () => {
    fs.writeFileSync(settings, JSON.stringify({ statusLine: { type: 'command', command: 'echo mine', padding: 2 } }));
    const i = make();
    i.install();
    i.uninstall();
    expect(read().statusLine).toEqual({ type: 'command', command: 'echo mine', padding: 2 });
    expect(fs.existsSync(path.join(cfg, 'statusline-prev.cmd'))).toBe(false);

    fs.writeFileSync(settings, '{}');
    i.install();
    i.uninstall();
    expect(read().statusLine).toBeUndefined();
  });

  it('leaves a statusLine it cannot wrap, and a broken settings file, untouched', () => {
    fs.writeFileSync(settings, JSON.stringify({ statusLine: { type: 'static', text: 'hi' } }));
    const i = make();
    expect(i.install()).toBe('foreign');
    expect(read().statusLine).toEqual({ type: 'static', text: 'hi' });
    expect(i.status().state).toBe('foreign');

    fs.writeFileSync(settings, '{ "a": ');
    expect(() => i.install()).toThrow(/syntax error/);
    expect(fs.readFileSync(settings, 'utf8')).toBe('{ "a": ');
    expect(i.status().state).toBe('error');
  });

  it('reports missing before install', () => {
    expect(make().status().state).toBe('missing');
  });

  it('forgets a stale wrap when the user removed their statusLine', () => {
    fs.writeFileSync(settings, JSON.stringify({ statusLine: { type: 'command', command: 'echo mine' } }));
    const i = make();
    i.install();
    fs.writeFileSync(settings, '{}');
    expect(i.install()).toBe('installed');
    expect(fs.existsSync(path.join(cfg, 'statusline-prev.cmd'))).toBe(false);
  });
});

let canRun = true;
try { execSync('command -v bash && command -v curl', { stdio: 'ignore' }); } catch { canRun = false; }

describe.runIf(canRun)('statusline.sh (executed)', () => {
  let dir: string;
  let server: http.Server;
  let url: string;
  let seen: Array<{ url?: string; ws?: string | string[]; body: string }>;
  let reply: string;

  beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'statusline-exec-')));
    new StatuslineInstaller(dir, path.join(dir, 'settings.json')).install();
    seen = [];
    reply = 'stack-reply:5h 82%';
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        seen.push({ url: req.url, ws: req.headers['x-stack-workspace'], body: Buffer.concat(chunks).toString() });
        res.end(reply);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    fs.writeFileSync(path.join(dir, 'hook-url'), url);
  });
  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const run = (input: string, env: Record<string, string> = {}) => {
    // spawnSync would block this process's event loop and with it the test's own server.
    return new Promise<string>((resolve) => {
      const child = require('node:child_process').spawn('bash', [path.join(dir, 'statusline.sh')], { env: { PATH: process.env.PATH, ...env } });
      let out = '';
      child.stdout.on('data', (d: Buffer) => { out += d; });
      child.on('close', () => resolve(out));
      child.stdin.end(input);
    });
  };

  it('posts the payload untouched and prints the daemon\'s line', async () => {
    const out = await run('{"session_id":"s"}', { STACK_WORKSPACE_ID: 'wt-1' });
    expect(out).toBe('5h 82%\n');
    expect(seen).toEqual([{ url: '/statusline', ws: 'wt-1', body: '{"session_id":"s"}' }]);
  });

  it('prints the wrapped statusline\'s output instead, with the same stdin', async () => {
    fs.writeFileSync(path.join(dir, 'statusline-prev.cmd'), 'tr a-z A-Z');
    expect(await run('hello')).toBe('HELLO');
    expect(seen).toHaveLength(1); // still reported
  });

  it('prints nothing and exits 0 when stackd is not there', async () => {
    await new Promise<void>((r) => server.close(() => r()));
    server = http.createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    expect(await run('{}')).toBe('');
    const r = spawnSync('bash', [path.join(dir, 'statusline.sh')], { input: '{}', env: { PATH: process.env.PATH } });
    expect(r.status).toBe(0);
  });

  it('is the same script on every install', () => {
    expect(fs.readFileSync(path.join(dir, 'statusline.sh'), 'utf8')).toBe(STATUSLINE_SCRIPT);
  });
});
