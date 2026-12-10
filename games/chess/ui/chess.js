'use strict';
// Chess module UI: controls the chess helper (screen recognition + Stockfish). The arrow over the real board comes
// from the helper itself (transparent window); here: steps, options, recognised position with arrow, eval, line, FEN.
(() => {
  const A = '/api/chess';
  const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
  const C = { st: null, timer: 0, page: null };
  const visible = () => { const v = document.getElementById('view-game-chess'); return v && v.classList.contains('active'); };

  async function refresh() {
    try { C.st = await api(`${A}/status`); } catch (e) { C.st = { error: e.message }; }
    render();
  }
  function schedule() {
    clearTimeout(C.timer);
    const fast = visible() && C.st && C.st.running;
    C.timer = setTimeout(async () => { if (visible()) await refresh(); schedule(); }, fast ? 400 : 3000);
  }
  async function cmd(c, extra = {}) {
    try { C.st = await api(`${A}/cmd`, { cmd: c, ...extra }); render(); } catch (e) { toast(e.message, true); }
  }

  /* ---------- rendering ---------- */
  function render() {
    if (!$('#chBoard')) return;
    const s = C.st || {}, h = s.helper || {};
    const on = !!s.running;
    $('#chSetup').hidden = !s.dir || !!(s.found && s.venv);
    $('#chSetupMsg').innerHTML = !s.found
      ? `Im Ordner <b>${esc(s.dir || '–')}</b> liegt kein <code>schachhelfer.py</code>. Wähle den Ordner „Schach Bot“.`
      : 'Die Python-Umgebung fehlt. Einmal <code>start.bat</code> im Schach-Bot-Ordner ausführen, danach oben „Helfer starten“.';

    const step = (id, done, enabled) => { const el = $(id); el.classList.toggle('done', !!done); el.querySelector('button').disabled = !enabled; };
    step('#chStep1', h.region, on && !h.busy);
    step('#chStep2', h.calibrated, on && h.region && !h.busy);
    step('#chStep3', h.running, on && h.region && h.calibrated && !h.busy);
    $('#chRun').innerHTML = h.running ? '<svg><use href="#i-stop"/></svg>Analyse stoppen' : '<svg><use href="#i-play"/></svg>Analyse starten';
    $('#chRun').className = `btn sm ${h.running ? 'ghost' : 'primary'}`;
    $('#chSel').textContent = h.busy === 'select' ? 'Rechteck ziehen …' : h.region ? 'Neu auswählen' : 'Brett auswählen';
    $('#chCal').textContent = h.busy === 'calibrate' ? 'Lese Brett …' : h.calibrated ? 'Neu kalibrieren' : 'Kalibrieren';
    for (const b of document.querySelectorAll('[data-chcmd]')) b.disabled = !on || !h.calibrated || !!h.busy;
    if (document.activeElement !== $('#chThink')) $('#chThink').value = h.think || 1;
    $('#chThinkV').textContent = `${Number($('#chThink').value).toFixed(1)} s`;
    $('#chOnly').checked = h.onlyMine !== false;
    $('#chThink').disabled = $('#chOnly').disabled = !on;

    const b = h.best;
    $('#chBest').textContent = !on ? '–' : h.over ? 'Partie beendet' : !h.running ? '–' : !h.valid && h.fen ? 'Stellung ungültig' : b ? (b.show ? b.san : 'Gegner am Zug') : h.fen ? '…' : '–';
    $('#chBest').classList.toggle('muted', !(b && b.show));
    $('#chEval').textContent = b ? b.eval : '';
    $('#chLine').textContent = b && b.line ? b.line : '';
    $('#chMsg').textContent = s.lastExit ? `Helfer beendet: ${s.lastExit}` : !on ? 'Der Helfer ist aus – oben „Helfer starten“.' : h.message || '';
    $('#chErr').textContent = h.error || '';
    $('#chErr').hidden = !h.error;
    // calibration failed: show what the helper captured
    const cap = !!(h.error && h.capture);
    $('#chCap').hidden = !cap;
    if (cap && $('#chCapImg').dataset.t !== String(h.capture)) { $('#chCapImg').dataset.t = h.capture; $('#chCapImg').src = `${A}/capture?t=${h.capture}`; }
    // analysis: something lies over the board
    if (on && h.running && h.coveredBy) $('#chMsg').textContent = `Das Brett ist verdeckt von „${h.coveredBy}“ – Fenster zur Seite schieben.`;
    $('#chFen').value = h.fen || '';
    $('#chTurn').textContent = h.turn ? (h.turn === 'w' ? 'Weiß am Zug' : 'Schwarz am Zug') : '';
    $('#chSide').textContent = h.calibrated ? `Du spielst unten: ${h.flipped ? 'Schwarz' : 'Weiß'}` : '';
    drawBoard(h.fen, !!h.flipped, b && b.show ? b.uci : null);
    drawEval(b, !!h.flipped);
  }

  function drawBoard(fen, flipped, uci) {
    const rows = fen ? fen.split(' ')[0].split('/') : Array(8).fill('8');
    const grid = rows.map((r) => { const out = []; for (const ch of r) { if (/\d/.test(ch)) for (let i = 0; i < +ch; i++) out.push(null); else out.push(ch); } return out; });
    const sq = [];
    for (let sr = 0; sr < 8; sr++) for (let sc = 0; sc < 8; sc++) {
      const r = flipped ? 7 - sr : sr, c = flipped ? 7 - sc : sc; // r 0 = rank 8
      const p = grid[r][c], light = (r + c) % 2 === 0;
      const file = 'abcdefgh'[c], rank = 8 - r, name = `${file}${rank}`;
      const mark = uci && (uci.slice(0, 2) === name || uci.slice(2, 4) === name);
      sq.push(`<div class="ch-sq ${light ? 'l' : 'd'} ${mark ? 'mark' : ''}">${p ? `<span class="pc ${p === p.toUpperCase() ? 'w' : 'b'}">${GLYPH[p.toLowerCase()]}</span>` : ''}${sc === 0 ? `<i class="rk">${rank}</i>` : ''}${sr === 7 ? `<i class="fl">${file}</i>` : ''}</div>`);
    }
    $('#chBoard').innerHTML = sq.join('') + (uci ? arrow(uci, flipped) : '');
    $('#chBoard').classList.toggle('empty', !fen);
  }
  function arrow(uci, flipped) {
    const pos = (n) => { let c = 'abcdefgh'.indexOf(n[0]), r = 8 - Number(n[1]); if (flipped) { c = 7 - c; r = 7 - r; } return [c * 100 + 50, r * 100 + 50]; };
    const [x1, y1] = pos(uci.slice(0, 2)), [x2, y2] = pos(uci.slice(2, 4));
    const L = Math.hypot(x2 - x1, y2 - y1) || 1, ux = (x2 - x1) / L, uy = (y2 - y1) / L;
    const ex = x2 - ux * 30, ey = y2 - uy * 30;
    const head = `${x2},${y2} ${ex - uy * 26},${ey + ux * 26} ${ex + uy * 26},${ey - ux * 26}`;
    return `<svg class="ch-arrow" viewBox="0 0 800 800"><line x1="${x1}" y1="${y1}" x2="${ex}" y2="${ey}" stroke-width="18" stroke-linecap="round"/><polygon points="${head}"/></svg>`;
  }
  function drawEval(b, flipped) {
    let w = 0.5, txt = '';
    if (b) {
      if (b.mate != null) { w = b.mate > 0 ? 1 : 0; txt = `M${Math.abs(b.mate)}`; }
      else if (b.cp != null) { w = 1 / (1 + Math.exp(-b.cp / 250)); txt = `${b.cp > 0 ? '+' : ''}${(b.cp / 100).toFixed(1)}`; }
    }
    $('#chBar').style.setProperty('--w', `${Math.round(w * 100)}%`);
    $('#chBar').classList.toggle('flip', flipped);
    $('#chBarTxt').textContent = txt;
  }

  async function renderSettings(el) {
    let s = {};
    try { s = await api(`${A}/status`); } catch {}
    el.innerHTML = `<div class="card set-row"><div class="sr-text" style="min-width:0"><b class="set-path">${esc(s.dir || '–')}</b><span>Ordner „Schach Bot“ (schachhelfer.py, .venv, Stockfish) · ${s.found ? (s.venv ? 'gefunden' : 'Python-Umgebung fehlt') : 'nicht gefunden'}</span></div>
      <div class="acts"><button class="btn ghost" data-chset="open"><svg><use href="#i-folder"/></svg>Öffnen</button><button class="btn ghost" data-chset="pick"><svg><use href="#i-folder"/></svg>Ordner wählen …</button></div></div>`;
    el.onclick = async (e) => {
      const b = e.target.closest('[data-chset]'); if (!b) return;
      try {
        if (b.dataset.chset === 'open') return void (await api(`${A}/open-folder`, {}));
        await api(`${A}/dir`, { pick: true });
        toast('Gespeichert'); renderSettings(el); Hexhub.refresh(); refresh();
      } catch (er) { toast(er.message, true); }
    };
  }

  Hexhub.register('chess', {
    init(body) {
      body.addEventListener('click', (e) => {
        const c = e.target.closest('[data-chcmd]'); if (c) return cmd(c.dataset.chcmd);
      });
      $('#chSel').addEventListener('click', () => cmd('select'));
      $('#chCal').addEventListener('click', () => cmd('calibrate'));
      $('#chRun').addEventListener('click', () => cmd(C.st && C.st.helper && C.st.helper.running ? 'stop' : 'start'));
      $('#chOnly').addEventListener('change', (e) => cmd('set', { onlyMine: e.target.checked }));
      $('#chThink').addEventListener('input', (e) => { $('#chThinkV').textContent = `${Number(e.target.value).toFixed(1)} s`; });
      $('#chThink').addEventListener('change', (e) => cmd('set', { think: Number(e.target.value) }));
      $('#chCopy').addEventListener('click', async () => { const v = $('#chFen').value; if (!v) return; try { await navigator.clipboard.writeText(v); toast('FEN kopiert'); } catch { $('#chFen').select(); } });
      $('#chPick').addEventListener('click', async () => { try { await api(`${A}/dir`, { pick: true }); Hexhub.refresh(); refresh(); } catch (er) { toast(er.message, true); } });
      drawBoard(null, false, null);
      refresh(); schedule();
    },
    open() { refresh(); schedule(); },
    // header button "Helfer starten/beenden" changes the helper's state -> follow it quickly
    status() { if (visible()) refresh(); },
    homeStats() {
      const h = C.st && C.st.helper;
      return [[h ? (h.running ? 'läuft' : 'bereit') : 'aus', 'Analyse']];
    },
    settings(el) { renderSettings(el); },
  });
})();
