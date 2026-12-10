// Chess module: controls the user's chess helper ("Schach Bot" folder: schachhelfer.py + .venv + Stockfish).
// tools/schachhelfer_hub.py runs the helper's logic without its Tk window and talks to Hexhub over 127.0.0.1;
// the arrow over the real board stays the helper's own transparent window. schachhelfer.py itself is not changed.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const PORT = Number(process.env.HEXHUB_CHESS_PORT || 47814);

module.exports = {
  id: 'chess',
  name: 'Schach',
  short: 'Schach',
  tagline: 'Schach-Helfer mit Stockfish',
  color: '#e0b95c',
  exe: [], // nothing to watch – "running" means the helper is running (see isRunning)
  playLabel: 'Helfer starten',
  stopLabel: 'Helfer beenden',
  tabs: [{ id: 'helper', label: 'Schach-Helfer', icon: 'chess' }],
  ui: { css: ['chess.css'], html: 'view.html', js: ['i18n-en.js', 'chess.js'] },

  create(ctx) {
    const SCRIPT = path.join(ctx.APP, 'games', 'chess', 'tools', 'schachhelfer_hub.py');
    const set = () => ctx.settings.game('chess');
    const CAPTURE = path.join(ctx.dataDir('chess'), 'last-capture.png'); // what the helper saw when calibrating failed
    let child = null, since = null, lastExit = null, alive = false;

    const defaultDir = () => path.join(process.env.USERPROFILE || '', 'Desktop', 'Schach Bot');
    const dir = () => set().dir || defaultDir();
    function check(d = dir()) {
      const py = path.join(d, '.venv', 'Scripts', 'pythonw.exe');
      return { dir: d, found: fs.existsSync(path.join(d, 'schachhelfer.py')), venv: fs.existsSync(py), py };
    }

    function call(method, p, body) {
      return new Promise((ok, fail) => {
        const data = body ? Buffer.from(JSON.stringify(body)) : null;
        const req = http.request({ host: '127.0.0.1', port: PORT, method, path: p, timeout: 1500,
          headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {} }, (res) => {
          let s = ''; res.on('data', (c) => { s += c; });
          res.on('end', () => { try { ok(JSON.parse(s)); } catch (e) { fail(e); } });
        });
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', fail);
        if (data) req.write(data);
        req.end();
      });
    }

    async function status() {
      const c = check();
      let helper = null;
      try { helper = await call('GET', '/state'); } catch {}
      alive = !!helper;
      if (alive && !since) since = Date.now();
      if (!alive) since = null;
      return { ...c, running: alive, helper, lastExit };
    }

    async function start() {
      const c = check();
      if (!c.found) throw new Error(`schachhelfer.py nicht gefunden in „${c.dir}“ – Ordner in den Einstellungen wählen`);
      if (!c.venv) throw new Error('Die Python-Umgebung fehlt – einmal start.bat im Schach-Bot-Ordner ausführen.');
      try { await call('GET', '/state'); return status(); } catch {}
      lastExit = null;
      child = spawn(c.py, [SCRIPT, '--dir', c.dir, '--port', String(PORT), '--parent', String(process.pid), '--color', module.exports.color, '--capture', CAPTURE], // arrow over the board in the chess page colour
        { cwd: c.dir, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
      let err = '';
      child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
      child.on('exit', (code) => { lastExit = code ? (err.trim().split('\n').pop() || `Code ${code}`) : null; child = null; alive = false; since = null; });
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 150));
        try { await call('GET', '/state'); return status(); } catch {}
        if (!child) break;
      }
      throw new Error(lastExit ? `Schach-Helfer startet nicht: ${lastExit}` : 'Schach-Helfer antwortet nicht.');
    }

    async function stop() {
      try { await call('POST', '/cmd', { cmd: 'quit' }); } catch {}
      if (child) { try { child.kill(); } catch {} }
      for (let i = 0; i < 10; i++) { await new Promise((r) => setTimeout(r, 150)); try { await call('GET', '/state'); } catch { break; } }
      return status();
    }

    const CMDS = new Set(['select', 'calibrate', 'start', 'stop', 'toggle_turn', 'flip', 'reread', 'set']);
    const routes = {
      'GET /status': async () => status(),
      'POST /start': async () => start(),
      'POST /stop': async () => stop(),
      'POST /cmd': async (b) => {
        if (!CMDS.has(b.cmd)) throw new Error('Unbekannter Befehl');
        const clean = { cmd: b.cmd };
        if (b.cmd === 'set') { if ('onlyMine' in b) clean.onlyMine = !!b.onlyMine; if ('think' in b) clean.think = Number(b.think) || 1; }
        try { await call('POST', '/cmd', clean); } catch { throw new Error('Der Schach-Helfer läuft nicht.'); }
        await new Promise((r) => setTimeout(r, 120));
        return status();
      },
      'POST /dir': async (b) => {
        let d = b.dir;
        if (b.pick) { d = await ctx.pickFolder('Ordner „Schach Bot“ wählen (mit schachhelfer.py)'); if (!d) return status(); }
        const c = check(String(d || ''));
        if (!c.found) throw new Error('In diesem Ordner liegt kein schachhelfer.py');
        ctx.settings.saveGame('chess', { dir: c.dir });
        return status();
      },
      'POST /open-folder': async () => ctx.openPath(dir()),
    };

    // binary: the captured board image
    async function raw(req, res, url) {
      if (req.method !== 'GET' || url.pathname !== '/capture') return false;
      if (!fs.existsSync(CAPTURE)) { ctx.send(res, 404, { error: 'not found' }); return true; }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      res.end(fs.readFileSync(CAPTURE));
      return true;
    }

    process.on('exit', () => { if (child) try { child.kill(); } catch {} });
    // keep "running" fresh for the watcher (it asks synchronously)
    setInterval(() => { status().catch(() => {}); }, 3000).unref();

    return {
      routes, raw,
      async info() {
        const c = check();
        return { installed: c.found && c.venv, dir: c.found ? c.dir : null, version: c.found ? 'Stockfish' : null };
      },
      async launch() { await start(); return { ok: true, note: 'Schach-Helfer gestartet' }; },
      isRunning: () => alive,
      async close() { await stop(); return { ok: !alive }; },
    };
  },
};
