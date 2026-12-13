// Notes: a scrolling piano roll of the notes Stem & Remix Studio transcribed for each part, with note names and the playhead.
(() => {
  const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
  const DRUMS = { 36: 'Kick', 38: 'Snare', 42: 'Hi-hat' };
  const N = { open: false, tid: null, stem: null, data: null, window: 10, viewStart: 0 };
  const cv = $('#nrCanvas');
  const noteName = p => NAMES[p % 12] + (Math.floor(p / 12) - 1);

  async function load() {
    const t = window.Stems?.current(); N.tid = t?.id || null; N.data = null;
    const parts = Object.keys(t?.midi || {}).filter(k => k !== 'all');
    $('#nrStem').innerHTML = parts.map(p => `<option value="${p}">${p}</option>`).join('') || '<option value="">no notes</option>';
    if (!parts.length) return;
    if (!parts.includes(N.stem)) N.stem = parts.includes('vocals') ? 'vocals' : parts[0];
    $('#nrStem').value = N.stem;
    const r = await fetch(`/api/tracks/${t.id}/notes?stem=${N.stem}`);
    N.data = r.ok ? await r.json() : null;
  }
  $('#nrStem').onchange = e => { N.stem = e.target.value; load(); if (N.view === 'sheet') sheet(); };

  // ---- sheet music (OpenSheetMusicDisplay renders the MusicXML Stem & Remix Studio makes)
  N.view = 'roll'; let osmd = null, osmdLoading = null, sheetKey = '';
  function loadOSMD() {
    if (window.opensheetmusicdisplay) return Promise.resolve();
    return osmdLoading ||= new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'vendor/opensheetmusicdisplay.min.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }
  async function sheet(force) {
    const t = window.Stems?.current(), el = $('#nrSheet');
    if (!t || !N.stem) { el.innerHTML = '<div class="msg">Open a track first.</div>'; return; }
    const k = `${t.id}:${N.stem}`; if (k === sheetKey && !force) return; sheetKey = k;
    const url = `/api/tracks/${t.id}/score?stem=${N.stem}`;
    $('#nrXml').href = url; $('#nrXml').download = `${t.title} - ${N.stem}.musicxml`;
    el.innerHTML = '<div class="msg">Writing the sheet music…</div>';
    try {
      const r = await fetch(url); if (!r.ok) throw new Error((await r.json()).detail || r.status);
      const xml = await r.text();
      await loadOSMD();
      el.innerHTML = '';
      osmd = new opensheetmusicdisplay.OpenSheetMusicDisplay(el, { autoResize: true, backend: 'svg', drawTitle: true, drawComposer: true, drawPartNames: false });
      await osmd.load(xml);
      osmd.zoom = +$('#nrZoom').value; osmd.render();
    } catch (e) { el.innerHTML = `<div class="msg">Couldn't show sheet music: ${esc(e.message || String(e))}</div>`; sheetKey = ''; }
  }
  $('#nrView').addEventListener('click', e => {
    const v = e.target.dataset.v; if (!v) return;
    N.view = v; $$('#nrView button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
    const sheetOn = v === 'sheet';
    $('#nrCanvas').style.display = sheetOn ? 'none' : ''; $('#nrSheet').style.display = sheetOn ? '' : 'none';
    $('#nrSheetBar').style.display = sheetOn ? 'flex' : 'none'; $('#nrHint').style.display = sheetOn ? 'none' : '';
    if (sheetOn) sheet();
  });
  $('#nrZoom').oninput = e => { if (osmd) { osmd.zoom = +e.target.value; osmd.render(); } };
  $('#nrPrint').onclick = () => {
    const svg = $('#nrSheet').innerHTML; if (!svg.includes('<svg')) return toast('Show the sheet music first');
    const w = window.open('', '_blank'); if (!w) return toast('Allow pop-ups to print');
    w.document.write(`<html><head><title>${esc(window.Stems.current()?.title || 'Sheet music')} – ${N.stem}</title><style>body{margin:0}svg{width:100%;height:auto;page-break-inside:avoid}</style></head><body>${svg}</body></html>`);
    w.document.close(); setTimeout(() => w.print(), 300);
  };
  $('#notesToggle').onclick = () => {
    N.open = !N.open; $('#notesToggle').classList.toggle('on', N.open); $('#notesPanel').style.display = N.open ? '' : 'none';
    if (N.open) load();
  };
  cv.addEventListener('wheel', e => { e.preventDefault(); N.window = Math.max(3, Math.min(60, N.window * (e.deltaY > 0 ? 1.15 : 1 / 1.15))); }, { passive: false });
  cv.addEventListener('click', e => {
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left - 48;
    if (x < 0) return;
    window.Stems.playFrom(Math.max(0, N.viewStart + x / (r.width - 48) * N.window));
  });

  function draw() {
    if (N.open) {
      const t = window.Stems?.current();
      if ((t?.id || null) !== N.tid) { load().then(() => { if (N.view === 'sheet') sheet(); }); }
      const dpr = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
      if (cv.width !== w * dpr || cv.height !== h * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
      const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
      const notes = N.data?.notes || [], drums = N.data?.drums, p = window.Stems.pos();
      if (!notes.length) { g.fillStyle = '#8a8fa3'; g.font = '13px sans-serif'; g.fillText(N.data ? 'No notes were found in this part.' : 'Open a track — the notes come from its MIDI transcription.', 60, h / 2); }
      else {
        if ($('#nrFollow').checked) N.viewStart = Math.max(0, p - N.window * 0.25);
        const v0 = N.viewStart, v1 = v0 + N.window, KEYW = 48, X = s => KEYW + (s - v0) / N.window * (w - KEYW);
        const pitches = drums ? [36, 38, 42] : notes.map(n => n[2]);
        let lo = Math.min(...pitches), hi = Math.max(...pitches);
        if (!drums) { lo = Math.max(0, lo - 2); hi = Math.min(127, hi + 2); }
        const rows = drums ? 3 : hi - lo + 1, rh = h / rows;
        const Y = pp => drums ? [36, 38, 42].indexOf(pp) * rh : (hi - pp) * rh;
        // keyboard + row shading
        for (let pp = lo; pp <= hi; pp++) {
          if (drums && !DRUMS[pp]) continue;
          const y = Y(pp), black = !drums && [1, 3, 6, 8, 10].includes(pp % 12);
          g.fillStyle = black ? '#121419' : '#171920'; g.fillRect(KEYW, y, w - KEYW, rh);
          g.fillStyle = black ? '#2a2e3a' : '#d8dbe6'; g.fillRect(0, y + 0.5, KEYW - 2, rh - 1);
          if (drums || pp % 12 === 0 || rh >= 11) { g.fillStyle = black ? '#ccc' : '#222'; g.font = `${Math.min(11, rh - 1)}px ui-monospace, monospace`; g.fillText(drums ? DRUMS[pp] : noteName(pp), 3, y + rh / 2 + 4); }
        }
        // beat grid
        const a = t?.analysis;
        if (a?.bpm) { const bl = 60 / a.bpm; for (let k = Math.ceil((v0 - a.first_beat) / bl); a.first_beat + k * bl < v1; k++) { g.fillStyle = k % 4 === 0 ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.04)'; g.fillRect(X(a.first_beat + k * bl), 0, 1, h); } }
        // notes
        const col = STEM_COLORS[N.stem] || '#4cc9f0', sounding = [];
        for (const [s, e, pp, vel] of notes) {
          if (e < v0 || s > v1) continue;
          const on = p >= s && p < e;
          if (on) sounding.push(pp);
          g.fillStyle = on ? '#fff' : hexA(col, 0.45 + 0.55 * vel / 127);
          const x0 = X(s), x1 = Math.max(x0 + 3, X(e));
          g.fillRect(x0, Y(pp) + 1, x1 - x0, Math.max(2, rh - 2));
          if (!drums && x1 - x0 > 26 && rh >= 10) { g.fillStyle = '#000'; g.font = `${Math.min(10, rh - 2)}px sans-serif`; g.fillText(noteName(pp), x0 + 3, Y(pp) + rh / 2 + 3); }
        }
        g.fillStyle = '#ff3b3b'; g.fillRect(X(p), 0, 2, h);
        const uniq = [...new Set(sounding)].sort((x, y) => x - y);
        $('#nrNow').textContent = uniq.length ? uniq.map(pp => drums ? DRUMS[pp] : noteName(pp)).join(' · ') : '';
      }
    }
    requestAnimationFrame(draw);
  }
  draw();
})();
