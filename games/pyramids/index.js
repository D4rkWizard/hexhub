// "How They Built the Pyramids" module: training automation (treadmill + weights) through a small BepInEx plugin.
// Hexhub installs BepInEx 5 (downloaded once from GitHub, SHA-256 pinned) and plugin/HexhubPyramids.dll into the
// game folder. Hexhub and the plugin talk through two text files in <game>\BepInEx\config\:
//   hexhub-pyramids.ini        Hexhub -> plugin (treadmill=1, weights=1; the plugin writes it back on F6 / F7)
//   hexhub-pyramids-state.ini  plugin -> Hexhub (current station, belt speed, combo, reps … every 0.5 s)
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const APP_ID = '5458210';
const GAME_FOLDER = 'How They Built the Pyramids';
const BEPINEX = {
  version: '5.4.23.6',
  url: 'https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.6/BepInEx_win_x64_5.4.23.6.zip',
  sha256: '6c57a714a892efb4e9e1fef63d608a3391f30ec984031c465404e4ee381a0755',
};
const PLUGIN_REL = path.join('BepInEx', 'plugins', 'Hexhub', 'HexhubPyramids.dll');
const CFG_REL = path.join('BepInEx', 'config', 'hexhub-pyramids.ini');
const STATE_REL = path.join('BepInEx', 'config', 'hexhub-pyramids-state.ini');
// files of BepInEx itself (removed again on uninstall if Hexhub put them there)
const LOADER_FILES = ['winhttp.dll', 'doorstop_config.ini', '.doorstop_version', 'changelog.txt'];

module.exports = {
  id: 'pyramids',
  name: 'How They Built the Pyramids',
  short: 'Pyramids',
  tagline: 'Training-Automatik: Laufband & Gewichte',
  color: '#e8b04a',
  exe: ['Pyramid.exe'],
  tabs: [{ id: 'trainer', label: 'Training', icon: 'pyramid' }],
  ui: { css: ['pyramids.css'], html: 'view.html', js: ['i18n-en.js', 'pyramids.js'] },

  create(ctx) {
    const DATA = ctx.dataDir('pyramids');
    const PLUGIN_SRC = path.join(ctx.APP, 'games', 'pyramids', 'plugin', 'HexhubPyramids.dll');
    const set = () => ctx.settings.game('pyramids');
    let busy = null;

    /* ------------------------------------------------------------ game folder */
    function steamRoot() {
      const cands = [];
      try {
        const out = require('child_process').execFileSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { encoding: 'utf8', windowsHide: true });
        const m = /SteamPath\s+REG_SZ\s+(.+)/.exec(out); if (m) cands.push(m[1].trim().replace(/\//g, '\\'));
      } catch {}
      cands.push('C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam');
      return cands.find((d) => fs.existsSync(path.join(d, 'steamapps'))) || null;
    }
    function libraries() {
      const root = steamRoot(); if (!root) return [];
      const libs = [root];
      try {
        const vdf = fs.readFileSync(path.join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8');
        for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) libs.push(m[1].replace(/\\\\/g, '\\'));
      } catch {}
      return [...new Set(libs.map((l) => path.normalize(l)))];
    }
    const isGameDir = (d) => !!d && fs.existsSync(path.join(d, 'Pyramid.exe')) && fs.existsSync(path.join(d, 'Pyramid_Data', 'Managed', 'Assembly-CSharp.dll'));
    let dirCache = { at: 0, dir: null };
    function gameDir() {
      if (Date.now() - dirCache.at < 10000) return dirCache.dir;
      let d = set().dir;
      if (!isGameDir(d)) d = libraries().map((l) => path.join(l, 'steamapps', 'common', GAME_FOLDER)).find(isGameDir) || null;
      dirCache = { at: Date.now(), dir: d };
      return d;
    }

    /* ------------------------------------------------------------ files */
    const sha = (f) => { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { return null; } };
    function readIni(f) {
      const o = {};
      try { for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) { const m = /^\s*([^#=]+?)\s*=\s*(.*?)\s*$/.exec(line); if (m) o[m[1]] = m[2]; } } catch { return null; }
      return o;
    }
    function writeCfg(d, c) {
      const f = path.join(d, CFG_REL);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, `# Hexhub: training automation (F6 / F7 in game)\r\ntreadmill=${c.treadmill ? 1 : 0}\r\nweights=${c.weights ? 1 : 0}\r\n`);
    }
    function readCfg(d) {
      const c = d && readIni(path.join(d, CFG_REL));
      if (c) return { treadmill: c.treadmill === '1', weights: c.weights === '1' };
      const s = set();
      return { treadmill: s.treadmill !== false, weights: s.weights !== false };
    }
    const running = () => !!ctx.watcher().get('pyramids').running;

    function status() {
      const d = gameDir();
      const st = { dir: d, found: !!d, busy, bepinex: false, plugin: false, pluginCurrent: false, owned: !!set().bepinexOwned, running: running(), live: null };
      if (!d) return st;
      st.bepinex = fs.existsSync(path.join(d, 'winhttp.dll')) && fs.existsSync(path.join(d, 'BepInEx', 'core', 'BepInEx.dll'));
      const pf = path.join(d, PLUGIN_REL);
      st.plugin = fs.existsSync(pf);
      st.pluginCurrent = st.plugin && sha(pf) === sha(PLUGIN_SRC);
      st.installed = st.bepinex && st.plugin;
      st.config = readCfg(d);
      const live = readIni(path.join(d, STATE_REL));
      if (live && st.running) {
        const age = Date.now() - Date.parse(live.time || 0);
        if (age < 4000) st.live = { mode: live.mode || '', belt: +live.belt || 0, beltMax: +live.beltMax || 0, runner: +live.runner || 0, combo: +live.combo || 0, reps: +live.reps || 0, perfects: +live.perfects || 0, version: live.version };
      }
      // BepInEx writes its log here – first lines tell whether our plugin was loaded
      try {
        const log = fs.readFileSync(path.join(d, 'BepInEx', 'LogOutput.log'), 'utf8');
        st.loaded = /Hexhub Pyramids [\d.]+ loaded/.test(log);
        const err = log.split(/\r?\n/).filter((l) => /Hexhub/.test(l) && /Error|Warning/.test(l)).pop();
        if (err) st.logError = err.slice(0, 300);
      } catch {}
      return st;
    }

    /* ------------------------------------------------------------ install */
    function download(url, file, redirects = 5) {
      return new Promise((ok, fail) => {
        https.get(url, { headers: { 'User-Agent': 'Hexhub' } }, (res) => {
          if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) { res.resume(); return download(new URL(res.headers.location, url).href, file, redirects - 1).then(ok, fail); }
          if (res.statusCode !== 200) { res.resume(); return fail(new Error(`Download fehlgeschlagen (HTTP ${res.statusCode})`)); }
          const out = fs.createWriteStream(file);
          res.pipe(out);
          out.on('finish', () => out.close(() => ok(file)));
          out.on('error', fail);
        }).on('error', fail);
      });
    }
    async function bepinexZip() {
      const zip = path.join(DATA, `BepInEx_win_x64_${BEPINEX.version}.zip`);
      if (sha(zip) === BEPINEX.sha256) return zip;
      busy = 'download';
      const tmp = zip + '.part';
      await download(BEPINEX.url, tmp);
      if (sha(tmp) !== BEPINEX.sha256) { try { fs.unlinkSync(tmp); } catch {} throw new Error('BepInEx-Download beschädigt (Prüfsumme stimmt nicht).'); }
      fs.renameSync(tmp, zip);
      return zip;
    }
    const unzip = (zip, dest) => new Promise((ok, fail) => execFile('powershell', ['-NoProfile', '-Command',
      `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`],
    { windowsHide: true }, (err, out, serr) => (err ? fail(new Error(`Entpacken fehlgeschlagen: ${(serr || err.message).trim()}`)) : ok())));

    function copyPlugin(d) {
      const dst = path.join(d, PLUGIN_REL);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(PLUGIN_SRC, dst);
    }

    async function install() {
      const d = gameDir();
      if (!d) throw new Error('Spiel nicht gefunden – Ordner in den Einstellungen wählen.');
      if (running()) throw new Error('Bitte das Spiel zuerst schließen.');
      if (busy) throw new Error('Läuft gerade …');
      try {
        const st = status();
        if (!st.bepinex) {
          const zip = await bepinexZip();
          busy = 'install';
          const tmp = path.join(DATA, 'bepinex-unpacked');
          fs.rmSync(tmp, { recursive: true, force: true });
          await unzip(zip, tmp);
          fs.cpSync(tmp, d, { recursive: true, force: true });
          fs.rmSync(tmp, { recursive: true, force: true });
          ctx.settings.saveGame('pyramids', { bepinexOwned: true });
          // some Unity games destroy BepInEx's manager object – keep it hidden (BepInEx fills in the rest of the file)
          const cfg = path.join(d, 'BepInEx', 'config', 'BepInEx.cfg');
          if (!fs.existsSync(cfg)) { fs.mkdirSync(path.dirname(cfg), { recursive: true }); fs.writeFileSync(cfg, '[Chainloader]\r\n\r\nHideManagerGameObject = true\r\n'); }
        }
        busy = 'install';
        copyPlugin(d);
        if (!fs.existsSync(path.join(d, CFG_REL))) writeCfg(d, readCfg(null));
      } finally { busy = null; }
      return status();
    }

    async function uninstall() {
      const d = gameDir();
      if (!d) throw new Error('Spiel nicht gefunden.');
      if (running()) throw new Error('Bitte das Spiel zuerst schließen.');
      fs.rmSync(path.join(d, 'BepInEx', 'plugins', 'Hexhub'), { recursive: true, force: true });
      for (const f of [CFG_REL, STATE_REL]) fs.rmSync(path.join(d, f), { force: true });
      if (set().bepinexOwned) {
        // only remove BepInEx itself if no other mods were added in the meantime
        const plug = path.join(d, 'BepInEx', 'plugins');
        const others = fs.existsSync(plug) ? fs.readdirSync(plug).length : 0;
        if (!others) {
          fs.rmSync(path.join(d, 'BepInEx'), { recursive: true, force: true });
          for (const f of LOADER_FILES) fs.rmSync(path.join(d, f), { force: true });
        }
        ctx.settings.saveGame('pyramids', { bepinexOwned: false });
      }
      return status();
    }

    /* ------------------------------------------------------------ routes */
    const routes = {
      'GET /status': async () => status(),
      'POST /install': async () => install(),
      'POST /uninstall': async () => uninstall(),
      'POST /set': async (b) => {
        const d = gameDir();
        const c = { ...readCfg(d) };
        if ('treadmill' in b) c.treadmill = !!b.treadmill;
        if ('weights' in b) c.weights = !!b.weights;
        ctx.settings.saveGame('pyramids', c);
        if (d && fs.existsSync(path.join(d, 'BepInEx'))) writeCfg(d, c);
        return status();
      },
      'POST /dir': async (b) => {
        let d = b.dir;
        if (b.pick) { d = await ctx.pickFolder('Ordner „How They Built the Pyramids“ wählen (mit Pyramid.exe)'); if (!d) return status(); }
        if (!isGameDir(String(d || ''))) throw new Error('In diesem Ordner liegt kein Pyramid.exe');
        ctx.settings.saveGame('pyramids', { dir: String(d) });
        dirCache.at = 0;
        return status();
      },
      'POST /open-folder': async () => ctx.openPath(gameDir()),
      'POST /open-log': async () => ctx.openPath(path.join(gameDir() || '', 'BepInEx', 'LogOutput.log')),
    };

    return {
      routes,
      async info() {
        const d = gameDir();
        const st = d ? status() : {};
        return { installed: !!d, dir: d, version: st.installed ? `Trainer ${st.pluginCurrent ? 'bereit' : 'veraltet'}` : null };
      },
      async launch() {
        const d = gameDir();
        if (!d) throw new Error('How They Built the Pyramids wurde nicht gefunden.');
        // keep the plugin current: the DLL can only be replaced while the game is closed
        const st = status();
        if (st.bepinex && st.plugin && !st.pluginCurrent) { try { copyPlugin(d); } catch {} }
        spawn('rundll32', ['url.dll,FileProtocolHandler', `steam://rungameid/${APP_ID}`], { detached: true, stdio: 'ignore' }).unref();
        return { ok: true, note: 'Start über Steam …' };
      },
    };
  },
};
