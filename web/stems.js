// Stems view: multitrack player with mute/solo/volume, chords, downloads, mix export.
window.Stems = (() => {
  const C = { on: false, regions: [], drag: null, vocMuted: false };
  const S = { tg: (() => { const g = AC.createGain(); g.connect(MUSIC); return g; })(), track: null, buffers: {}, gains: {}, vol: {}, mute: {}, solo: {}, sources: [], playing: false, startAt: 0, offset: 0, duration: 0 };
  const sel = $('#stemsTrack');

  onTracks(() => fillTrackSelect(sel));
  sel.addEventListener('change', () => sel.value && open(sel.value));

  async function open(id) {
    stop();
    const t = trackById(id); if (!t) return;
    S.track = t; sel.value = id;
    C.regions = (t.clean_regions || []).map(r => ({ ...r }));
    $('#cleanStatus').textContent = t.clean_of ? 'This is a clean version.' : '';
    renderClean();
    S.buffers = {}; S.gains = {};
    const names = stemNames(t);
    names.forEach(n => { S.vol[n] ??= 1; S.mute[n] = false; S.solo[n] = false; });
    renderInfo();
    renderRows(names, true);
    await Promise.all(names.map(async n => {
      S.buffers[n] = await loadBuffer(stemUrl(t, n));
      const g = AC.createGain(); g.connect(S.tg); S.gains[n] = g;
    }));
    S.duration = Math.max(...Object.values(S.buffers).map(b => b.duration));
    S.tg.gain.value = trackGainLin(t);
    S.offset = 0;
    applyGains();
    renderRows(names, false);
    draw();
  }

  function renderInfo() {
    const t = S.track, a = t.analysis || {};
    $('#stemsInfo').innerHTML = `
      <span class="big">${esc(t.title)}</span>
      <span class="badge">${a.bpm?.toFixed(1)} BPM</span>
      <button class="btn xs" id="halfBpm" title="Fix half/double-time detection">½×</button>
      <button class="btn xs" id="dblBpm">2×</button>
      <span class="badge">${esc(a.key)}</span><span class="badge cam">${esc(a.camelot)}</span>
      <span class="badge dim">${fmtTime(a.duration)}</span>`;
    $('#halfBpm').onclick = () => setBpm(a.bpm / 2);
    $('#dblBpm').onclick = () => setBpm(a.bpm * 2);
    const dl = Object.entries(t.stems).map(([s, p]) =>
      `<a class="btn sm" href="${fileUrl(t, p)}" download style="border-color:${STEM_COLORS[s]}">⤓ ${s}.wav</a>`).join('');
    const md = Object.entries(t.midi || {}).map(([s, p]) =>
      `<a class="btn sm" href="${fileUrl(t, p)}" download>♪ ${s === 'all' ? 'all parts' : s}.mid</a>`).join('');
    $('#stemsDownloads').innerHTML = `<div><h3>Audio stems</h3>${dl}</div><div><h3>MIDI</h3>${md || '<span class="dim">No MIDI notes found</span>'}</div>`;
  }

  async function setBpm(bpm) {
    await fetch(`/api/tracks/${S.track.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bpm }) });
    S.track.analysis.bpm = bpm; renderInfo(); refresh(); toast(`Tempo set to ${bpm.toFixed(1)} BPM`);
  }

  function renderRows(names, loading) {
    $('#stemRows').innerHTML = names.map(n => `
      <div class="stem-row" data-stem="${n}">
        <div class="stem-ctl">
          <span class="stem-name" style="color:${STEM_COLORS[n]}">${n}</span>
          <button class="btn xs tog ${S.mute[n] ? 'on' : ''}" data-act="mute">M</button>
          <button class="btn xs tog solo ${S.solo[n] ? 'on' : ''}" data-act="solo">S</button>
          <input type="range" min="0" max="1.5" step="0.01" value="${S.vol[n]}" data-act="vol">
        </div>
        <canvas class="wave"></canvas>
        ${loading ? '<div class="loading">loading…</div>' : ''}
      </div>`).join('');
  }

  $('#stemRows').addEventListener('click', ev => {
    const row = ev.target.closest('.stem-row'); if (!row) return;
    const n = row.dataset.stem, act = ev.target.dataset.act;
    if (act === 'mute') { S.mute[n] = !S.mute[n]; ev.target.classList.toggle('on', S.mute[n]); applyGains(); }
    else if (act === 'solo') { S.solo[n] = !S.solo[n]; ev.target.classList.toggle('on', S.solo[n]); applyGains(); }
    else if (ev.target.tagName === 'CANVAS' && !(C.on && n === 'vocals')) {
      const r = ev.target.getBoundingClientRect();
      seek((ev.clientX - r.left) / r.width * S.duration);
    }
  });
  $('#stemRows').addEventListener('input', ev => {
    if (ev.target.dataset.act !== 'vol') return;
    S.vol[ev.target.closest('.stem-row').dataset.stem] = +ev.target.value; applyGains();
  });

  // ---- clean edit: drag on the vocals waveform to mark words
  const tAt = (cv, e) => { const r = cv.getBoundingClientRect(); return Math.max(0, Math.min(S.duration, (e.clientX - r.left) / r.width * S.duration)); };
  $('#stemRows').addEventListener('pointerdown', e => {
    if (!C.on || e.target.tagName !== 'CANVAS' || e.target.closest('.stem-row')?.dataset.stem !== 'vocals') return;
    e.target.setPointerCapture(e.pointerId); C.drag = { cv: e.target, a: tAt(e.target, e), b: tAt(e.target, e) };
  });
  $('#stemRows').addEventListener('pointermove', e => { if (C.drag) C.drag.b = tAt(C.drag.cv, e); });
  $('#stemRows').addEventListener('pointerup', e => {
    if (!C.drag) return;
    const a = Math.min(C.drag.a, C.drag.b), b = Math.max(C.drag.a, C.drag.b); C.drag = null;
    if (b - a < 0.08) { seek(a); return; }
    C.regions.push({ start: +a.toFixed(3), end: +b.toFixed(3), mode: $('#cleanMode').value }); saveRegions(); renderClean();
    void e;
  });
  function saveRegions() {
    C.regions.sort((x, y) => x.start - y.start);
    if (S.track) { S.track.clean_regions = C.regions; fetch(`/api/tracks/${S.track.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clean_regions: C.regions }) }); }
  }
  function renderClean() {
    $('#cleanList').innerHTML = C.regions.length ? C.regions.map((r, i) => `
      <span class="cmark" data-i="${i}">${r.word ? `<b>${esc(r.word)}</b>` : ''} <span class="mono">${fmtTime(r.start)}.${String(Math.floor((r.start % 1) * 10))}–${fmtTime(r.end)}.${String(Math.floor((r.end % 1) * 10))}</span>
        <select data-k="mode">${['mute', 'reverse', 'bleep'].map(m => `<option ${m === r.mode ? 'selected' : ''}>${m}</option>`).join('')}</select>
        <button class="btn xs" data-k="play" title="Play from just before">▶</button><button class="btn xs ghost" data-k="rm">✕</button></span>`).join('')
      : '<span class="dim small">No marks yet.</span>';
  }
  $('#cleanList').addEventListener('click', e => {
    const k = e.target.dataset.k, el = e.target.closest('.cmark'); if (!k || !el) return;
    const i = +el.dataset.i;
    if (k === 'rm') { C.regions.splice(i, 1); saveRegions(); renderClean(); }
    if (k === 'play') { pause(); S.offset = Math.max(0, C.regions[i].start - 1.5); play(); }
  });
  $('#cleanList').addEventListener('change', e => {
    const el = e.target.closest('.cmark'); if (!el) return;
    C.regions[+el.dataset.i].mode = e.target.value; saveRegions();
  });
  $('#cleanToggle').onclick = () => {
    C.on = !C.on; $('#cleanToggle').classList.toggle('on', C.on); $('#cleanPanel').style.display = C.on ? '' : 'none';
    if (C.on && S.track && !S.track.stems?.vocals) toast('This track has no vocal stem to clean');
  };
  $('#cleanFind').onclick = async () => {
    if (!S.track) return toast('Open a track first');
    const btn = $('#cleanFind'); btn.disabled = true;
    $('#cleanStatus').textContent = 'Listening to the vocals for explicit words… (the first time also downloads the free speech model, ~500 MB)';
    try {
      const r = await fetch(`/api/tracks/${S.track.id}/find-explicit`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok) throw new Error(d.detail || r.status);
      let added = 0;
      for (const h of d.hits) {
        if (C.regions.some(x => h.start < x.end && h.end > x.start)) continue;
        C.regions.push({ start: h.start, end: h.end, mode: $('#cleanMode').value, word: h.word }); added++;
      }
      saveRegions(); renderClean();
      $('#cleanStatus').textContent = d.hits.length ? `Found ${d.hits.length} explicit word${d.hits.length > 1 ? 's' : ''} (out of ${d.words} words) — ${added} new mark${added === 1 ? '' : 's'} added. Play each one to check; the AI can miss or mishear words.`
        : `No explicit words found in ${d.words} words. Listen through to be sure — fast or slurred words can slip past.`;
    } catch (e) { $('#cleanStatus').innerHTML = `<span class="err">Couldn't scan: ${esc(e.message)}</span>`; }
    btn.disabled = false;
  };
  $('#cleanMake').onclick = async () => {
    if (!S.track || !C.regions.length) return toast('Mark at least one spot first');
    const title = prompt('Name for the clean version:', `${S.track.title} (Clean)`); if (!title) return;
    $('#cleanStatus').textContent = 'Making the clean version…';
    const r = await fetch(`/api/tracks/${S.track.id}/clean`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ regions: C.regions, title }) });
    const d = await r.json();
    if (!r.ok) { $('#cleanStatus').innerHTML = `<span class="err">Couldn't make it: ${esc(d.detail)}</span>`; return; }
    $('#cleanStatus').textContent = `Saved “${d.title}” to your library — it works everywhere (DJ, Remix, Deliver, Export).`;
    await refresh();
  };
  function inMark(p) { return C.regions.some(r => p >= r.start && p <= r.end); }

  function audible(n) {
    const anySolo = Object.values(S.solo).some(Boolean);
    return anySolo ? S.solo[n] : !S.mute[n];
  }
  function applyGains() {
    for (const [n, g] of Object.entries(S.gains)) g.gain.setTargetAtTime(audible(n) ? S.vol[n] : 0, AC.currentTime, 0.015);
  }

  function pos() { return S.playing ? S.offset + (AC.currentTime - S.startAt) : S.offset; }

  function play() {
    if (!S.track || S.playing || !Object.keys(S.gains).length) return;
    AC.resume();
    if (S.offset >= S.duration) S.offset = 0;
    const when = AC.currentTime + 0.05;
    S.sources = Object.entries(S.buffers).map(([n, b]) => {
      const src = AC.createBufferSource(); src.buffer = b; src.connect(S.gains[n]);
      src.start(when, S.offset); return src;
    });
    S.startAt = when; S.playing = true;
    $('#stemsPlay').textContent = '❚❚ Pause';
  }
  function pause() {
    if (!S.playing) return;
    S.offset = pos(); S.sources.forEach(s => { try { s.stop(); } catch {} }); S.sources = [];
    S.playing = false; $('#stemsPlay').textContent = '▶ Play';
  }
  function stop() { pause(); S.offset = 0; }
  function seek(t) { const was = S.playing; pause(); S.offset = Math.max(0, Math.min(S.duration, t)); if (was) play(); }

  $('#stemsPlay').onclick = () => S.playing ? pause() : play();
  $('#stemsStop').onclick = stop;

  function draw() {
    if (S.track) {
      const p = pos();
      if (S.playing && p >= S.duration) stop();
      const prog = S.duration ? p / S.duration : 0;
      $$('#stemRows .stem-row').forEach(row => {
        const n = row.dataset.stem;
        const cvs = $('canvas', row);
        drawWave(cvs, S.buffers[n], STEM_COLORS[n], prog,
          { beats: S.track.analysis?.beats, dim: audible(n) ? undefined : 'rgba(255,255,255,0.08)' });
        if (n === 'vocals' && (C.on || C.regions.length) && S.duration) {
          const g = cvs.getContext('2d'), w = cvs.clientWidth, h = cvs.clientHeight;
          g.fillStyle = 'rgba(255,60,60,0.35)';
          for (const r of C.regions) g.fillRect(r.start / S.duration * w, 0, Math.max(2, (r.end - r.start) / S.duration * w), h);
          if (C.drag) { const a = Math.min(C.drag.a, C.drag.b), b = Math.max(C.drag.a, C.drag.b); g.fillStyle = 'rgba(255,214,10,0.45)'; g.fillRect(a / S.duration * w, 0, (b - a) / S.duration * w, h); }
        }
      });
      $('#stemsTime').textContent = `${fmtTime(p)} / ${fmtTime(S.duration)}`;
      const mute = C.on && $('#cleanPreview').checked && S.playing && inMark(p);
      if (mute !== C.vocMuted && S.gains.vocals) {
        C.vocMuted = mute;
        S.gains.vocals.gain.setTargetAtTime(mute ? 0 : (audible('vocals') ? S.vol.vocals : 0), AC.currentTime, 0.008);
      }
      const ch = (S.track.analysis?.chords || []);
      const i = ch.findIndex(c => p >= c.start && p < c.end);
      if (i !== S._chordIdx) {
        S._chordIdx = i;
        const view = ch.slice(Math.max(0, i - 1), Math.max(0, i - 1) + 8);
        $('#chordBar').innerHTML = view.map(c => `<span class="chord ${ch.indexOf(c) === i ? 'now' : ''}">${c.chord === 'N' ? '—' : c.chord}</span>`).join('');
      }
    }
    requestAnimationFrame(draw);
  }

  async function renderMix() {
    if (!S.track || !Object.keys(S.buffers).length) { toast('Open a track first'); return null; }
    toast('Rendering mix…');
    const sr = 44100, len = Math.ceil(S.duration * sr);
    const oc = new OfflineAudioContext(2, len, sr);
    const lim = oc.createDynamicsCompressor(); lim.threshold.value = -1; lim.ratio.value = 20; lim.attack.value = 0.002; lim.connect(oc.destination);
    for (const [n, b] of Object.entries(S.buffers)) {
      if (!audible(n)) continue;
      const g = oc.createGain(); g.gain.value = S.vol[n] * trackGainLin(S.track); g.connect(lim);
      const s = oc.createBufferSource(); s.buffer = b; s.connect(g); s.start(0);
    }
    const out = await oc.startRendering();
    const parts = Object.keys(S.buffers).filter(audible);
    const label = parts.length === 1 ? (parts[0] === 'vocals' ? 'acapella' : parts[0])
      : (!parts.includes('vocals') ? 'instrumental' : 'custom mix');
    return { out, label };
  }
  $('#stemsExport').onclick = async () => {
    const r = await renderMix(); if (r) downloadBlob(encodeWav(r.out), `${S.track.title} - ${r.label}.wav`);
  };
  $('#stemsDeliver').onclick = async () => {
    const r = await renderMix(); if (!r) return;
    showView('deliver'); window.Deliver?.fromBuffer(r.out, `${S.track.title}${r.label === 'custom mix' ? '' : ' (' + r.label + ')'}`);
  };

  document.addEventListener('keydown', ev => {
    if (!$('#view-stems').classList.contains('active') || ev.target.matches('input,select,textarea')) return;
    if (ev.code === 'Space') { ev.preventDefault(); S.playing ? pause() : play(); }
  });

  window.addEventListener('level-changed', () => { if (S.track) S.tg.gain.value = trackGainLin(S.track); });
  return {
    open,
    current: () => S.track, pos: () => pos(), duration: () => S.duration, playing: () => S.playing,
    playFrom(t, until) { pause(); S.offset = Math.max(0, t); play(); clearTimeout(S._stopT); if (until) S._stopT = setTimeout(() => pause(), (until - t) * 1000 + 60); },
    addCleanRegions(list) {
      if (!C.on) $('#cleanToggle').click();
      for (const r of list) if (!C.regions.some(x => r.start < x.end && r.end > x.start)) C.regions.push(r);
      saveRegions(); renderClean();
    },
    cleanMode: () => $("#cleanMode").value,
    cleanRegions: () => C.regions,
  };
})();
