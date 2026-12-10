'use strict';
// Pyramids module UI: install the trainer (BepInEx + Hexhub plugin), switch treadmill / weights automation, live view.
(() => {
  const A = '/api/pyramids';
  const P = { st: null, timer: 0 };
  const visible = () => { const v = document.getElementById('view-game-pyramids'); return v && v.classList.contains('active'); };

  async function refresh() {
    try { P.st = await api(`${A}/status`); } catch (e) { P.st = { error: e.message }; }
    render();
  }
  function schedule() {
    clearTimeout(P.timer);
    const fast = visible() && P.st && (P.st.running || P.st.busy);
    P.timer = setTimeout(async () => { if (visible()) await refresh(); schedule(); }, fast ? 700 : 3000);
  }

  function render() {
    if (!$('#pySetup')) return;
    const s = P.st || {};
    const ok = !!(s.bepinex && s.plugin);
    $('#pySetup').classList.toggle('ok', ok && s.pluginCurrent);
    $('#pySetupTitle').textContent = !s.found ? 'Spiel nicht gefunden' : ok ? (s.pluginCurrent ? 'Trainer installiert' : 'Trainer-Update verfügbar') : 'Trainer nicht installiert';
    let msg;
    if (s.error) msg = s.error;
    else if (!s.found) msg = 'How They Built the Pyramids wurde in keiner Steam-Bibliothek gefunden. Ordner in den Einstellungen wählen.';
    else if (s.busy === 'download') msg = 'Lade BepInEx herunter …';
    else if (s.busy === 'install') msg = 'Installiere …';
    else if (!ok) msg = 'Hexhub lädt den Mod-Loader BepInEx 5 von GitHub und legt den Trainer in den Spielordner. Spieldateien werden nicht verändert.';
    else if (!s.pluginCurrent) msg = s.running ? 'Neue Trainer-Version – wird beim nächsten Spielstart über Hexhub eingespielt.' : 'Neue Trainer-Version – „Aktualisieren“ klicken.';
    else msg = s.running ? (s.live ? 'Trainer aktiv im Spiel.' : (s.loaded === false ? 'Spiel läuft, Trainer noch nicht geladen – das Spiel einmal neu starten.' : 'Spiel läuft – wartet auf den Trainer …')) : 'Bereit. Spiel starten und ab ins Fitnessstudio.';
    $('#pySetupMsg').textContent = msg;
    $('#pyInstall').hidden = !s.found || (ok && s.pluginCurrent);
    $('#pyInstall').disabled = !!s.busy || !!s.running;
    $('#pyInstall span').textContent = s.busy ? 'Bitte warten …' : ok ? 'Aktualisieren' : 'Trainer installieren';
    $('#pyRemove').hidden = !ok;
    $('#pyRemove').disabled = !!s.running;
    $('#pyLog').hidden = !ok;

    const c = s.config || {};
    $('#pyTread').checked = !!c.treadmill;
    $('#pyWeights').checked = !!c.weights;
    $('#pyTread').disabled = $('#pyWeights').disabled = !s.found;
    $('#pyFeatTread').classList.toggle('on', !!c.treadmill && ok);
    $('#pyFeatWeights').classList.toggle('on', !!c.weights && ok);
    $('#pyFeatTread').classList.toggle('off', !ok);
    $('#pyFeatWeights').classList.toggle('off', !ok);

    const l = s.live;
    $('#pyLiveTread').hidden = !(l && l.mode === 'treadmill');
    $('#pyLiveWeights').hidden = !(l && (l.mode === 'weights' || l.perfects));
    if (l) {
      const max = l.beltMax || 1;
      $('#pyBelt').style.width = `${Math.min(100, (l.belt / max) * 100)}%`;
      $('#pyRunner').style.left = `${Math.min(99, (l.runner / max) * 100)}%`;
      $('#pyBeltV').textContent = l.belt.toFixed(1);
      $('#pyRunnerV').textContent = l.runner.toFixed(1);
      $('#pyBeltMaxV').textContent = l.beltMax ? l.beltMax.toFixed(1) : '–';
      $('#pyCombo').textContent = l.combo;
      $('#pyReps').textContent = l.reps;
      $('#pyPerf').textContent = l.perfects;
    }
    const where = l ? (l.mode === 'treadmill' ? 'Gerade auf dem Laufband.' : l.mode === 'weights' ? 'Gerade an der Hantelbank.' : 'Gerade an keinem Trainingsgerät.') : '';
    $('#pyState').textContent = s.logError ? `BepInEx-Log: ${s.logError}` : where;
    $('#pyState').classList.toggle('err', !!s.logError);
  }

  async function act(p, body = {}) {
    try { P.st = await api(`${A}/${p}`, body); render(); return true; } catch (e) { toast(e.message, true); refresh(); return false; }
  }

  async function renderSettings(el) {
    let s = {};
    try { s = await api(`${A}/status`); } catch {}
    el.innerHTML = `<div class="card set-row"><div class="sr-text" style="min-width:0"><b class="set-path">${esc(s.dir || '–')}</b><span>Spielordner (Pyramid.exe) · ${s.found ? 'gefunden' : 'nicht gefunden'}</span></div>
      <div class="acts"><button class="btn ghost" data-pyset="open" ${s.found ? '' : 'disabled'}><svg><use href="#i-folder"/></svg>Öffnen</button><button class="btn ghost" data-pyset="pick"><svg><use href="#i-folder"/></svg>Ordner wählen …</button></div></div>`;
    el.onclick = async (e) => {
      const b = e.target.closest('[data-pyset]'); if (!b) return;
      try {
        if (b.dataset.pyset === 'open') return void (await api(`${A}/open-folder`, {}));
        await api(`${A}/dir`, { pick: true });
        toast('Gespeichert'); renderSettings(el); Hexhub.refresh(); refresh();
      } catch (er) { toast(er.message, true); }
    };
  }

  Hexhub.register('pyramids', {
    init() {
      $('#pyInstall').addEventListener('click', async () => {
        const upd = P.st && P.st.bepinex && P.st.plugin;
        P.st = { ...(P.st || {}), busy: upd ? 'install' : 'download' }; render(); schedule();
        if (await act('install')) { toast(upd ? 'Trainer aktualisiert' : 'Trainer installiert'); Hexhub.refresh(); }
      });
      $('#pyRemove').addEventListener('click', async () => {
        if (!confirm('Trainer (und BepInEx, falls Hexhub ihn installiert hat) aus dem Spielordner entfernen?')) return;
        if (await act('uninstall')) { toast('Trainer entfernt'); Hexhub.refresh(); }
      });
      $('#pyLog').addEventListener('click', () => act('open-log'));
      $('#pyTread').addEventListener('change', (e) => act('set', { treadmill: e.target.checked }));
      $('#pyWeights').addEventListener('change', (e) => act('set', { weights: e.target.checked }));
      refresh(); schedule();
    },
    open() { refresh(); schedule(); },
    status() { if (visible()) refresh(); },
    homeStats() {
      const s = P.st || {}, c = s.config || {};
      if (!(s.bepinex && s.plugin)) return [['–', 'Trainer']];
      return [[c.treadmill ? 'an' : 'aus', 'Laufband'], [c.weights ? 'an' : 'aus', 'Gewichte']];
    },
    settings(el) { renderSettings(el); },
  });
})();
