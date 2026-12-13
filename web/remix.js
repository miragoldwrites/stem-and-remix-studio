// Remix: a beat-grid arranger. Lanes hold clips of stems or samples, all matched to one tempo and key.
// Clips can be moved, trimmed, split, duplicated, reversed, faded, given volume curves, and undone.
window.Remix = (() => {
  const RULER = 24, LANE_H = 60, EDGE = 7;
  const R = {
    name: 'Untitled remix', projectId: null,
    bpm: 120, key: { tonic: 9, mode: 'minor' }, bars: 0, snap: 1,
    lanes: [], clips: [], nextId: 1,
    sel: new Set(), range: null, volMode: false,
    playing: false, sources: [], startAt: 0, offset: 0, end: 0,
    view: { pps: 30, scroll: 0, fitted: false },
  };
  const undoStack = [], redoStack = [];
  const bufs = new Map(); // url -> AudioBuffer | 'loading' | 'error'
  const keySel = $('#rxKey');
  keySel.innerHTML = keyOptions().map(k => `<option value="${k.tonic}:${k.mode}">${k.label}</option>`).join('');
  keySel.value = '9:minor';
  const cv = $('#rxTimeline'), heads = $('#rxLaneHeads');

  // ------------------------------------------------------------------ model helpers
  const beat = () => 60 / R.bpm;
  const uid = () => R.nextId++;
  const laneIdx = id => R.lanes.findIndex(l => l.id === id);
  const clipById = id => R.clips.find(c => c.id === id);
  const sampleOf = id => window.Sampler?.get(id);

  function srcInfo(c) {
    if (c.src.kind === 'sample') {
      const s = sampleOf(c.src.sample); if (!s) return null;
      return { url: s.url, rate: 1, semis: 0, first: 0, srcBeat: beat(), dur: s.duration || 4, label: s.name, color: s.color || '#ff9f1c', play: Math.pow(2, (s.pitch || 0) / 12), sample: s };
    }
    const t = trackById(c.src.track), a = t?.analysis; if (!a) return null;
    const rate = c.autoTempo ? tempoRate(a.bpm, R.bpm) : 1, semis = c.autoKey ? keyShift(a, R.key) : 0;
    return {
      url: `/api/tracks/${t.id}/stretch?stem=${c.src.stem}&rate=${rate.toFixed(4)}&semitones=${semis}`,
      rate, semis, first: a.first_beat / rate, srcBeat: c.autoTempo ? beat() : 60 / a.bpm, dur: a.duration / rate,
      label: `${t.title} · ${c.src.stem === 'mix' ? 'full' : c.src.stem}`, color: STEM_COLORS[c.src.stem] || '#999', play: 1,
    };
  }
  function bufferFor(c) {
    const i = srcInfo(c); if (!i) return null;
    const b = bufs.get(i.url);
    if (!(b instanceof AudioBuffer)) return null;
    return c.reverse ? FX.reverseBuffer(AC, b) : b;
  }
  function geom(c) {
    const i = srcInfo(c); if (!i) return null;
    const seg = c.len * beat(), start = c.at * beat();
    const b = bufs.get(i.url), dur = b instanceof AudioBuffer ? b.duration : i.dur;
    let srcT = i.first + c.from * i.srcBeat;
    const span = seg * i.play;
    if (c.reverse) srcT = Math.max(0, dur - (srcT + span));
    return { info: i, seg, start, end: start + seg * c.repeat, srcT, span };
  }
  function clipEnd(c) { return (c.at + c.len * c.repeat) * beat(); }
  function arrangementEnd() {
    if (R.bars > 0) return R.bars * 4 * beat();
    return R.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
  }
  function defaultLen(c) {
    const i = srcInfo(c); if (!i) return 16;
    const usable = (i.dur / (i.play || 1)) - i.first - c.from * i.srcBeat;
    return Math.max(1, Math.floor(usable / beat()));
  }

  // ------------------------------------------------------------------ undo
  function snapshot() {
    return JSON.stringify({ bpm: R.bpm, key: R.key, bars: R.bars, lanes: R.lanes, clips: R.clips, nextId: R.nextId, name: R.name });
  }
  function restore(s) {
    const d = JSON.parse(s);
    Object.assign(R, { bpm: d.bpm, key: d.key, bars: d.bars, lanes: d.lanes, clips: d.clips, nextId: d.nextId, name: d.name || R.name });
    R.sel = new Set([...R.sel].filter(id => clipById(id)));
    syncInputs(); prepare(); renderAll(); restartIfPlaying();
  }
  function commit() { undoStack.push(snapshot()); if (undoStack.length > 150) undoStack.shift(); redoStack.length = 0; dirty(); }
  function undo() { if (!undoStack.length) return toast('Nothing to undo'); redoStack.push(snapshot()); restore(undoStack.pop()); }
  function redo() { if (!redoStack.length) return toast('Nothing to redo'); undoStack.push(snapshot()); restore(redoStack.pop()); }
  let _saveT;
  function dirty() { clearTimeout(_saveT); _saveT = setTimeout(autosave, 1500); }

  // ------------------------------------------------------------------ creating clips
  function newLane(name) { const l = { id: uid(), name, vol: 1, mute: false, solo: false }; R.lanes.push(l); return l; }
  function newClip(lane, src, extra = {}) {
    const c = { id: uid(), lane: lane.id, src, at: 0, from: 0, len: 0, repeat: 1, gain: 1, fadeIn: 0, fadeOut: 0, env: [], reverse: false, autoKey: true, autoTempo: true, ...extra };
    if (!c.len) c.len = defaultLen(c);
    R.clips.push(c); return c;
  }
  function setTargetFrom(t) {
    R.bpm = Math.round(t.analysis.bpm * 10) / 10;
    R.key = { tonic: t.analysis.tonic, mode: t.analysis.mode };
    syncInputs();
  }
  function playheadBeat() { return snapB(pos() / beat()); }
  function addStem(trackId, stem, at = null) {
    const t = trackById(trackId); if (!t) return;
    commit();
    const first = !R.clips.length;
    if (first) setTargetFrom(t);
    const lane = newLane(`${t.title} · ${stem === 'mix' ? 'full' : stem}`);
    const c = newClip(lane, { kind: 'stem', track: trackId, stem }, { at: at ?? (first ? 0 : playheadBeat()) });
    R.sel = new Set([c.id]);
    prepare(); renderAll(); fit();
  }
  function addWholeSong(id) {
    const t = trackById(id); if (!t) return;
    commit();
    if (!R.clips.length) setTargetFrom(t);
    stemNames(t).forEach(s => newClip(newLane(`${t.title} · ${s}`), { kind: 'stem', track: id, stem: s }));
    prepare(); renderAll(); fit(); toast(`Added ${stemNames(t).length} stems from ${t.title}`);
  }
  function addSample(sampleId, at = null) {
    const s = sampleOf(sampleId); if (!s) return;
    commit();
    const selLane = [...R.sel].map(clipById).find(Boolean)?.lane;
    const lane = R.lanes.find(l => l.id === selLane) || newLane(`Sample · ${s.name}`);
    const len = Math.max(0.25, Math.round((s.duration || 1) / Math.pow(2, (s.pitch || 0) / 12) / beat() * 4) / 4);
    const c = newClip(lane, { kind: 'sample', sample: sampleId }, { at: at ?? playheadBeat(), len, autoKey: false, autoTempo: false });
    R.sel = new Set([c.id]);
    prepare(); renderAll();
  }

  // ------------------------------------------------------------------ editing operations
  const clone = o => JSON.parse(JSON.stringify(o));
  function expandRepeats(c) {
    if (c.repeat <= 1) return [c];
    const out = [c], env = c.env, n = c.repeat, lastFade = c.fadeOut;
    for (let r = 1; r < n; r++) {
      const d = { ...clone(c), id: uid(), at: c.at + r * c.len, repeat: 1, fadeIn: 0, fadeOut: 0 };
      out.push(d); R.clips.push(d);
    }
    c.repeat = 1; c.fadeOut = 0; out[out.length - 1].fadeOut = lastFade;
    out.forEach((x, r) => {
      x.env = env.length ? [[0, envAt(env, r * c.len)], ...env.filter(([b]) => b > r * c.len && b < (r + 1) * c.len).map(([b, g]) => [b - r * c.len, g]), [c.len, envAt(env, (r + 1) * c.len)]] : [];
    });
    return out;
  }
  function envAt(env, b) {
    if (!env.length) return 1;
    if (b <= env[0][0]) return env[0][1];
    for (let i = 1; i < env.length; i++) if (b <= env[i][0]) {
      const [b0, g0] = env[i - 1], [b1, g1] = env[i];
      return g0 + (g1 - g0) * (b - b0) / (b1 - b0 || 1);
    }
    return env[env.length - 1][1];
  }
  // Split clip c at absolute beat b. Returns [left, right] (right may be null).
  function splitAt(c, b) {
    if (b <= c.at + 1e-6 || b >= c.at + c.len * c.repeat - 1e-6) return [c, null];
    const parts = expandRepeats(c);
    const target = parts.find(p => b > p.at + 1e-6 && b < p.at + p.len - 1e-6);
    if (!target) return [c, null];
    const cut = b - target.at;
    const right = clone(target);
    right.id = uid(); right.at = b; right.len = target.len - cut;
    if (target.reverse) { target.from = target.from + right.len; } else { right.from = target.from + cut; }
    right.fadeIn = 0; right.fadeOut = target.fadeOut; target.fadeOut = 0;
    target.len = cut;
    const env = target.env, gCut = envAt(env, cut);
    target.env = env.length ? [...env.filter(([x]) => x < cut), [cut, gCut]] : [];
    right.env = env.length ? [[0, gCut], ...env.filter(([x]) => x > cut).map(([x, g]) => [x - cut, g])] : [];
    target.fadeIn = Math.min(target.fadeIn, target.len);
    R.clips.push(right);
    return [target, right];
  }
  function splitSelectedAtPlayhead() {
    const b = pos() / beat();
    const hit = R.clips.filter(c => (R.sel.size ? R.sel.has(c.id) : true) && b > c.at && b < c.at + c.len * c.repeat);
    if (!hit.length) return toast('Put the playhead over a clip to split it');
    commit(); hit.forEach(c => splitAt(c, b)); renderAll(); restartIfPlaying();
  }
  let clipboard = null;
  function copySel() {
    const cs = R.clips.filter(c => R.sel.has(c.id)); if (!cs.length) return;
    const min = Math.min(...cs.map(c => c.at));
    clipboard = cs.map(c => ({ ...clone(c), at: c.at - min }));
    toast(`Copied ${cs.length} clip${cs.length > 1 ? 's' : ''}`);
  }
  function paste() {
    if (!clipboard) return toast('Copy something first (select a clip, Ctrl/Cmd+C)');
    commit();
    const at = playheadBeat(); R.sel.clear();
    clipboard.forEach(c => {
      const d = { ...clone(c), id: uid(), at: at + c.at };
      if (laneIdx(d.lane) < 0) d.lane = (R.lanes[0] || newLane('Lane')).id;
      R.clips.push(d); R.sel.add(d.id);
    });
    renderAll(); restartIfPlaying();
  }
  function duplicateSel() {
    if (R.range) return duplicateRange();
    const cs = R.clips.filter(c => R.sel.has(c.id)); if (!cs.length) return toast('Select a clip (or drag across the bar numbers to pick bars)');
    commit();
    const min = Math.min(...cs.map(c => c.at)), max = Math.max(...cs.map(c => c.at + c.len * c.repeat));
    R.sel.clear();
    cs.forEach(c => { const d = { ...clone(c), id: uid(), at: c.at + (max - min) }; R.clips.push(d); R.sel.add(d.id); });
    renderAll(); restartIfPlaying();
  }
  function deleteSel() {
    if (R.range && !R.sel.size) return deleteRange();
    if (!R.sel.size) return;
    commit(); R.clips = R.clips.filter(c => !R.sel.has(c.id)); R.sel.clear(); renderAll(); restartIfPlaying();
  }
  function reverseSel() {
    const cs = R.clips.filter(c => R.sel.has(c.id)); if (!cs.length) return;
    commit(); cs.forEach(c => { c.reverse = !c.reverse; }); renderAll(); restartIfPlaying();
  }
  function splitRange(a, b) {
    for (const c of [...R.clips]) splitAt(c, a);
    for (const c of [...R.clips]) splitAt(c, b);
  }
  function duplicateRange() {
    const [a, b] = R.range, w = b - a; commit();
    splitRange(a, b);
    const inside = R.clips.filter(c => c.at >= a - 1e-6 && c.at + c.len * c.repeat <= b + 1e-6);
    R.clips.forEach(c => { if (c.at >= b - 1e-6) c.at += w; });
    R.sel.clear();
    inside.forEach(c => { const d = { ...clone(c), id: uid(), at: c.at + w }; R.clips.push(d); R.sel.add(d.id); });
    R.range = [b, b + w];
    toast(`Duplicated ${fmtBars(w)} — everything after moved right`);
    renderAll(); restartIfPlaying();
  }
  function deleteRange() {
    const [a, b] = R.range, w = b - a; commit();
    splitRange(a, b);
    R.clips = R.clips.filter(c => !(c.at >= a - 1e-6 && c.at + c.len * c.repeat <= b + 1e-6));
    R.clips.forEach(c => { if (c.at >= b - 1e-6) c.at -= w; });
    R.range = null; R.sel.clear();
    toast(`Removed ${fmtBars(w)}`); renderAll(); restartIfPlaying();
  }
  const fmtBars = beats => beats % 4 === 0 ? `${beats / 4} bar${beats === 4 ? '' : 's'}` : `${beats} beats`;
  const snapB = b => R.snap ? Math.round(b / R.snap) * R.snap : b;
  const barLabel = b => `${Math.floor(b / 4) + 1}.${Math.floor(((b % 4) + 4) % 4) + 1}`;

  // ------------------------------------------------------------------ audio loading
  let _prep = 0;
  async function prepare() {
    const run = ++_prep;
    const urls = new Set(R.clips.map(srcInfo).filter(Boolean).map(i => i.url));
    const todo = [...urls].filter(u => !(bufs.get(u) instanceof AudioBuffer) && bufs.get(u) !== 'loading');
    if (!todo.length) { if (![...urls].some(u => bufs.get(u) === 'loading')) status(''); return; }
    let done = 0;
    status(`Matching key & tempo… 0/${todo.length}`);
    await Promise.all(todo.map(async u => {
      bufs.set(u, 'loading');
      try { bufs.set(u, await loadBuffer(u)); } catch (e) { bufs.set(u, 'error'); toast(`Couldn't load a clip: ${e.message}`, 5000); }
      if (run === _prep) status(`Matching key & tempo… ${++done}/${todo.length}`);
    }));
    if (run === _prep) status('');
    renderInspector();
  }
  function status(s) { $('#rxStatus').textContent = s; }

  // ------------------------------------------------------------------ scheduling
  function curve(param, pts, fromT) {
    const val = t => {
      if (t <= pts[0][0]) return pts[0][1];
      for (let i = 1; i < pts.length; i++) if (t <= pts[i][0]) {
        const [t0, v0] = pts[i - 1], [t1, v1] = pts[i]; return v0 + (v1 - v0) * (t - t0) / (t1 - t0 || 1);
      }
      return pts[pts.length - 1][1];
    };
    param.setValueAtTime(val(fromT), fromT);
    for (const [t, v] of pts) if (t > fromT) param.linearRampToValueAtTime(v, t);
  }
  function schedule(ctx, dest, when, offset, end) {
    const srcs = [];
    const anySolo = R.lanes.some(l => l.solo);
    const laneOut = {};
    for (const l of R.lanes) {
      if (l.mute || (anySolo && !l.solo)) continue;
      const g = ctx.createGain(); g.gain.value = l.vol; g.connect(dest); laneOut[l.id] = g;
    }
    for (const c of R.clips) {
      const out = laneOut[c.lane]; if (!out) continue;
      const g = geom(c), buf = bufferFor(c); if (!g || !buf) continue;
      if (g.end <= offset || g.start >= end) continue;
      const t0 = when + g.start - offset, tEnd = when + Math.min(g.end, end) - offset;
      const from = Math.max(when, t0);
      const clipGain = ctx.createGain(); clipGain.gain.value = c.gain * (g.info.sample?.gain ?? 1) * (c.src.kind === 'stem' ? trackGainLin(trackById(c.src.track)) : 1);
      let tail = clipGain;
      const s = g.info.sample;
      if (s && s.fx && Object.values(s.fx).some(v => v > 0)) { const ch = FX.voiceChain(ctx, s.fx, R.bpm); clipGain.connect(ch.input); tail = ch.output; }
      tail.connect(out);
      const fade = ctx.createGain(); fade.connect(clipGain);
      const fi = c.fadeIn * beat(), fo = c.fadeOut * beat();
      const fp = [[t0, fi > 0 ? 0 : 1]];
      if (fi > 0) fp.push([t0 + fi, 1]);
      if (fo > 0) fp.push([Math.max(t0 + fi, tEnd - fo), 1], [tEnd, 0]);
      curve(fade.gain, fp, from);
      const env = ctx.createGain(); env.connect(fade);
      if (c.env.length) curve(env.gain, c.env.map(([b, v]) => [t0 + b * beat(), v]), from);
      for (let r = 0; r < c.repeat; r++) {
        const outT = g.start + r * g.seg, len = Math.min(g.seg, end - outT);
        if (len <= 0 || outT + len <= offset) continue;
        const skip = Math.max(0, offset - outT), dur = len - skip;
        if (dur <= 0.002) continue;
        const st = when + Math.max(0, outT - offset);
        const src = ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = g.info.play;
        const mf = ctx.createGain(); src.connect(mf); mf.connect(env);
        mf.gain.setValueAtTime(0, st); mf.gain.linearRampToValueAtTime(1, st + 0.004);
        mf.gain.setValueAtTime(1, st + Math.max(0.005, dur - 0.006)); mf.gain.linearRampToValueAtTime(0, st + dur);
        src.start(st, g.srcT + skip * g.info.play, dur * g.info.play);
        srcs.push(src);
      }
    }
    return srcs;
  }

  // ------------------------------------------------------------------ transport
  function pos() { return R.playing ? R.offset + AC.currentTime - R.startAt : R.offset; }
  function play() {
    if (R.playing) return;
    const end = arrangementEnd(); if (!end) return toast('Add some clips first');
    if (R.clips.some(c => !bufferFor(c))) toast('Some clips are still preparing — they will be silent');
    AC.resume();
    if (R.offset >= end) R.offset = 0;
    const when = AC.currentTime + 0.06;
    R.sources = schedule(AC, MUSIC, when, R.offset, end);
    R.startAt = when; R.playing = true; R.end = end;
    $('#rxPlay').textContent = '❚❚ Pause';
  }
  function pause() {
    if (!R.playing) return;
    R.offset = pos(); R.sources.forEach(s => { try { s.stop(); } catch {} }); R.sources = []; R.playing = false;
    $('#rxPlay').textContent = '▶ Play';
  }
  function stop() { pause(); R.offset = R.range ? R.range[0] * beat() : 0; }
  function seek(t) { const was = R.playing; pause(); R.offset = Math.max(0, t); if (was) play(); }
  function restartIfPlaying() { if (R.playing) { pause(); play(); } }
  $('#rxPlay').onclick = () => R.playing ? pause() : play();
  $('#rxStop').onclick = stop;

  async function render(withTag = true) {
    const end = arrangementEnd(); if (!end) { toast('Nothing to export'); return null; }
    if (R.clips.some(c => !bufferFor(c))) { toast('Wait for clips to finish preparing'); return null; }
    toast('Rendering…');
    const oc = new OfflineAudioContext(2, Math.ceil((end + 0.5) * 44100), 44100);
    const lim = oc.createDynamicsCompressor(); lim.threshold.value = -1; lim.ratio.value = 20; lim.attack.value = 0.002; lim.connect(oc.destination);
    schedule(oc, lim, 0, 0, end);
    if (withTag && window.Sampler) await Sampler.addTagTo(oc, lim);
    return oc.startRendering();
  }
  $('#rxExport').onclick = async () => {
    const buf = await render(); if (buf) downloadBlob(encodeWav(buf), `${R.name} ${R.bpm} BPM.wav`);
  };
  $('#rxDeliver').onclick = async () => {
    const buf = await render(false); if (!buf) return;
    showView('deliver'); window.Deliver?.fromBuffer(buf, R.name);
  };

  // ------------------------------------------------------------------ project save/load
  async function autosave() {
    try {
      const r = await fetch(`/api/projects/${R.projectId || 'autosave'}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: snapshot() });
      if (r.ok) $('#rxSaved').textContent = R.projectId ? 'Saved ✓' : 'Autosaved ✓';
    } catch {}
  }
  $('#rxSave').onclick = async () => {
    const name = prompt('Name this remix:', R.name); if (!name) return;
    R.name = name;
    R.projectId = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'remix';
    await autosave(); toast(`Saved "${name}"`); $('#rxName').textContent = name;
  };
  $('#rxOpen').onclick = async () => {
    const list = await (await fetch('/api/projects')).json();
    if (!list.length) return toast('No saved remixes yet');
    const pick = prompt('Open which remix? Type its number:\n' + list.map((p, i) => `${i + 1}. ${p.name}`).join('\n'), '1');
    const p = list[(parseInt(pick) || 0) - 1]; if (!p) return;
    const d = await (await fetch(`/api/projects/${p.id}`)).json();
    stop(); undoStack.length = 0; redoStack.length = 0;
    R.projectId = p.id === 'autosave' ? null : p.id; R.sel.clear(); R.range = null;
    restore(JSON.stringify(d)); $('#rxName').textContent = R.name; fit();
  };
  $('#rxNew').onclick = () => {
    if (R.clips.length && !confirm('Start a new remix? (Save first if you want to keep this one.)')) return;
    stop(); commit(); R.lanes = []; R.clips = []; R.sel.clear(); R.range = null; R.projectId = null; R.name = 'Untitled remix';
    $('#rxName').textContent = R.name; renderAll();
  };
  async function loadAutosave() {
    try {
      const r = await fetch('/api/projects/autosave'); if (!r.ok) return;
      const d = await r.json(); if (!d.clips?.length) return;
      for (let i = 0; i < 40 && !State.tracks.length; i++) await new Promise(res => setTimeout(res, 250));
      restore(JSON.stringify(d)); $('#rxName').textContent = R.name; R.view.fitted = false;
    } catch {}
  }

  // ------------------------------------------------------------------ toolbar inputs
  function syncInputs() {
    $('#rxBpm').value = R.bpm; keySel.value = `${R.key.tonic}:${R.key.mode}`; $('#rxBars').value = R.bars;
  }
  let _deb;
  function targetChanged() {
    commit();
    R.bpm = Math.max(60, Math.min(200, +$('#rxBpm').value || 120));
    const [tn, md] = keySel.value.split(':'); R.key = { tonic: +tn, mode: md };
    R.bars = Math.max(0, parseInt($('#rxBars').value) || 0);
    clearTimeout(_deb); _deb = setTimeout(() => { pause(); prepare(); renderAll(); }, 300);
  }
  ['#rxBpm', '#rxBars'].forEach(s => $(s).addEventListener('change', targetChanged));
  keySel.addEventListener('change', targetChanged);
  $('#rxSnap').addEventListener('change', e => { R.snap = +e.target.value; });
  $('#rxUndo').onclick = undo; $('#rxRedo').onclick = redo;
  $('#rxVol').onclick = () => { R.volMode = !R.volMode; $('#rxVol').classList.toggle('on', R.volMode); };
  $('#rxFit').onclick = () => fit();
  $('#rxDupRange').onclick = duplicateSel;
  $('#rxDelRange').onclick = () => R.range && deleteRange();
  $('#rxClearRange').onclick = () => { R.range = null; renderAll(); };

  const addTrackSel = $('#rxAddTrack'), addStemSel = $('#rxAddStem');
  function fillStemSelect() {
    const t = trackById(addTrackSel.value);
    addStemSel.innerHTML = t ? ['mix', ...stemNames(t)].map(s => `<option value="${s}">${s === 'mix' ? 'full song' : s}</option>`).join('') : '';
  }
  addTrackSel.addEventListener('change', fillStemSelect);
  $('#rxAdd').onclick = () => addTrackSel.value ? addStem(addTrackSel.value, addStemSel.value) : toast('Pick a track');
  $('#rxAddAll').onclick = () => addTrackSel.value ? addWholeSong(addTrackSel.value) : toast('Pick a track');
  $('#rxAddSample').onclick = () => $('#rxSample').value ? addSample($('#rxSample').value) : toast('Pick a sample (record or add one on the Sampler tab)');
  onTracks(() => {
    fillTrackSelect(addTrackSel); fillTrackSelect($('#mashA'), 'Song A'); fillTrackSelect($('#mashB'), 'Song B');
    fillStemSelect(); renderAll();
  });
  function fillSamples() {
    const list = window.Sampler?.list() || [];
    const cur = $('#rxSample').value;
    $('#rxSample').innerHTML = '<option value="">Sample…</option>' + list.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
    $('#rxSample').value = cur;
  }
  window.addEventListener('level-changed', () => restartIfPlaying());
  window.addEventListener('samples-changed', () => { fillSamples(); prepare(); renderAll(); });

  $('#mashGo').onclick = () => mash($('#mashA').value, $('#mashB').value);
  async function mash(aId, bId, ask = true) {
    const A = trackById(aId), B = trackById(bId);
    if (!A || !B) return toast('Pick two songs first');
    if (!A.stems.vocals) return toast(`${A.title} has no vocal stem`);
    if (ask && R.clips.length && !confirm('Replace the current remix?')) return;
    stop(); commit(); R.lanes = []; R.clips = []; R.sel.clear(); R.range = null;
    setTargetFrom(B);
    const instLanes = [];
    stemNames(B).filter(s => s !== 'vocals').forEach(s => { const l = newLane(`${B.title} · ${s}`); instLanes.push(l.id); newClip(l, { kind: 'stem', track: B.id, stem: s }); });
    const vClip = newClip(newLane(`${A.title} · vocals`), { kind: 'stem', track: A.id, stem: 'vocals' });
    renderAll(); fit();
    status('Matching key & tempo, then lining up lengths…');
    await prepare();
    const msg = fitMashLength(instLanes, vClip);
    renderAll(); fit(); dirty();
    toast(`Vocals from ${A.title} over ${B.title} at ${R.bpm.toFixed(0)} BPM ${B.analysis.key}. ${msg}`, 6000);
  }

  // Make the instrumental exactly as long as the vocal: trim it, or repeat a phrase from its middle.
  function fitMashLength(instLanes, vClip) {
    const vb = bufferFor(vClip), gv = geom(vClip);
    if (!vb || !gv) return '';
    const bar = 4 * beat(), sr = vb.sampleRate, d0 = vb.getChannelData(0), d1 = vb.numberOfChannels > 1 ? vb.getChannelData(1) : d0;
    const nBars = Math.floor((vb.duration - gv.srcT) / bar);
    const rms = [];
    for (let k = 0; k < nBars; k++) {
      const s0 = Math.floor((gv.srcT + k * bar) * sr), s1 = Math.min(d0.length, Math.floor((gv.srcT + (k + 1) * bar) * sr));
      let acc = 0; for (let i = s0; i < s1; i += 8) acc += d0[i] * d0[i] + d1[i] * d1[i];
      rms.push(Math.sqrt(acc / Math.max(1, (s1 - s0) / 8)));
    }
    const peak = Math.max(...rms, 1e-9), on = rms.map(v => v > peak * 0.12);
    const a = on.indexOf(true), z = on.lastIndexOf(true);
    if (a < 0) return '';
    vClip.at = a * 4; vClip.from = a * 4; vClip.len = (z - a + 1) * 4; vClip.fadeOut = 2;
    const target = (z + 2) * 4;                    // song ends one bar after the last vocal bar
    const lanes = new Set(instLanes);
    const inst = () => R.clips.filter(c => lanes.has(c.lane));
    const instEnd = Math.max(...inst().map(c => c.at + c.len * c.repeat));
    let note;
    if (instEnd < target) {
      // repeat a phrase from the body, keeping the original outro (last 8 bars) at the end
      let w = instEnd >= 48 * 4 ? 64 : 32;
      let e = Math.floor((instEnd - 32) / 32) * 32;
      if (e - w < 4) { e = Math.floor(instEnd / 16) * 16; w = Math.min(w, e); }
      const s = Math.max(0, e - w); w = e - s;
      if (w < 4) return '';
      const times = Math.ceil((target - instEnd) / w);
      for (const c of [...inst()]) splitAt(c, s);
      for (const c of [...inst()]) splitAt(c, e);
      const body = inst().filter(c => c.at >= s - 1e-6 && c.at + c.len * c.repeat <= e + 1e-6);
      inst().forEach(c => { if (c.at >= e - 1e-6) c.at += w * times; });
      for (let k = 1; k <= times; k++) body.forEach(c => R.clips.push({ ...clone(c), id: uid(), at: c.at + k * w, fadeIn: 0, fadeOut: 0 }));
      note = `Instrumental extended: bars ${s / 4 + 1}–${e / 4} repeat ${times}× so it lasts as long as the vocal.`;
    } else {
      note = instEnd > target ? `Instrumental trimmed to match the vocal (${target / 4} bars).` : '';
    }
    // trim everything to the target and fade the instrumental out over the last 2 bars
    for (const c of [...inst()]) splitAt(c, target);
    R.clips = R.clips.filter(c => !(lanes.has(c.lane) && c.at >= target - 1e-6));
    inst().forEach(c => { if (Math.abs(c.at + c.len * c.repeat - target) < 1e-6) c.fadeOut = 8; });
    return note;
  }

  // ------------------------------------------------------------------ lane headers + inspector
  function renderAll() {
    renderHeads(); renderInspector();
    $('#rxRangeBox').style.display = R.range ? 'flex' : 'none';
    if (R.range) $('#rxRangeLabel').textContent = `Bars ${barLabel(R.range[0])} → ${barLabel(R.range[1])} (${fmtBars(R.range[1] - R.range[0])})`;
  }
  function renderHeads() {
    heads.innerHTML = `<div style="height:${RULER}px"></div>` + R.lanes.map(l => `
      <div class="lane-head" data-id="${l.id}" style="height:${LANE_H}px">
        <input class="ln-name" value="${esc(l.name)}" data-k="name">
        <div class="ln-ctl">
          <button class="btn xs tog ${l.mute ? 'on' : ''}" data-k="mute">M</button>
          <button class="btn xs tog solo ${l.solo ? 'on' : ''}" data-k="solo">S</button>
          <input type="range" min="0" max="1.5" step="0.01" value="${l.vol}" data-k="vol" title="Lane volume">
          <button class="btn xs ghost" data-k="del" title="Delete lane">✕</button>
        </div>
      </div>`).join('') + (R.lanes.length ? '' : '<div class="empty small">Add stems, a whole song or a sample above — or ⚡ Mash two songs.</div>');
  }
  const laneOf = el => R.lanes.find(l => l.id === +el.closest('.lane-head').dataset.id);
  heads.addEventListener('click', e => {
    const k = e.target.dataset.k; if (!k || !e.target.closest('.lane-head') || e.target.tagName !== 'BUTTON') return;
    const l = laneOf(e.target);
    if (k === 'mute' || k === 'solo') { l[k] = !l[k]; e.target.classList.toggle('on', l[k]); restartIfPlaying(); dirty(); }
    if (k === 'del' && confirm(`Delete lane "${l.name}" and its clips?`)) {
      commit(); R.lanes = R.lanes.filter(x => x !== l); R.clips = R.clips.filter(c => c.lane !== l.id); renderAll(); restartIfPlaying();
    }
  });
  heads.addEventListener('change', e => {
    const k = e.target.dataset.k; if (!e.target.closest('.lane-head')) return;
    const l = laneOf(e.target);
    if (k === 'name') { l.name = e.target.value; dirty(); }
    if (k === 'vol') { commit(); l.vol = +e.target.value; restartIfPlaying(); }
  });

  function renderInspector() {
    const box = $('#rxInspector');
    const cs = R.clips.filter(c => R.sel.has(c.id));
    if (cs.length !== 1) {
      box.innerHTML = cs.length ? `<b>${cs.length} clips selected</b> <span class="dim">— Ctrl/Cmd+D duplicate · Delete remove · R reverse · drag to move</span>`
        : '<span class="dim">Click a clip to edit it. Drag across the bar numbers to pick bars to duplicate or delete.</span>';
      return;
    }
    const c = cs[0], i = srcInfo(c), t = c.src.kind === 'stem' ? trackById(c.src.track) : null;
    const stems = t ? ['mix', ...stemNames(t)] : [];
    box.innerHTML = `
      <div class="insp-title" style="--c:${i?.color}"><b>${esc(i?.label || 'missing source')}</b>
        ${i && c.src.kind === 'stem' ? `<span class="dim small">${i.semis > 0 ? '+' : ''}${i.semis} st · ${i.rate.toFixed(3)}× ${bufferFor(c) ? '' : '· preparing…'}</span>` : ''}</div>
      ${stems.length ? `<label>Part <select data-k="stem">${stems.map(s => `<option ${s === c.src.stem ? 'selected' : ''} value="${s}">${s === 'mix' ? 'full song' : s}</option>`).join('')}</select></label>` : ''}
      <label>Starts at bar <input type="number" step="0.25" min="1" value="${c.at / 4 + 1}" data-k="at"></label>
      <label>Source from bar <input type="number" step="0.25" min="0" value="${c.from / 4}" data-k="from"></label>
      <label>Length (bars) <input type="number" step="0.25" min="0.25" value="${c.len / 4}" data-k="len"></label>
      <label>Repeat × <input type="number" step="1" min="1" max="64" value="${c.repeat}" data-k="repeat"></label>
      <label>Fade in (beats) <input type="number" step="0.5" min="0" value="${c.fadeIn}" data-k="fadeIn"></label>
      <label>Fade out (beats) <input type="number" step="0.5" min="0" value="${c.fadeOut}" data-k="fadeOut"></label>
      <label>Volume <input type="range" min="0" max="2" step="0.01" value="${c.gain}" data-k="gain"></label>
      <label><input type="checkbox" ${c.reverse ? 'checked' : ''} data-k="reverse"> Reverse</label>
      ${c.src.kind === 'stem' ? `<label><input type="checkbox" ${c.autoKey ? 'checked' : ''} data-k="autoKey"> Match key</label>
      <label><input type="checkbox" ${c.autoTempo ? 'checked' : ''} data-k="autoTempo"> Match tempo</label>` : ''}
      <span class="spacer"></span>
      ${c.env.length ? '<button class="btn xs" data-k="clearEnv">Clear volume curve</button>' : ''}
      <button class="btn xs" data-k="dup">Duplicate</button>
      <button class="btn xs" data-k="split">Split at playhead</button>
      <button class="btn xs ghost" data-k="delete">Delete</button>`;
  }
  $('#rxInspector').addEventListener('change', e => {
    const k = e.target.dataset.k; const c = clipById([...R.sel][0]); if (!k || !c) return;
    commit();
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    if (k === 'stem') c.src.stem = v;
    else if (k === 'at') c.at = Math.max(0, (+v - 1) * 4);
    else if (k === 'from') c.from = Math.max(0, +v * 4);
    else if (k === 'len') c.len = Math.max(0.25, +v * 4);
    else if (k === 'repeat') c.repeat = Math.max(1, Math.min(64, parseInt(v) || 1));
    else if (k === 'gain') c.gain = +v;
    else if (k === 'fadeIn' || k === 'fadeOut') c[k] = Math.max(0, +v);
    else c[k] = v;
    if (['stem', 'autoKey', 'autoTempo'].includes(k)) prepare();
    renderAll(); restartIfPlaying();
  });
  $('#rxInspector').addEventListener('click', e => {
    const k = e.target.dataset.k; const c = clipById([...R.sel][0]); if (!k || !c || e.target.tagName !== 'BUTTON') return;
    if (k === 'dup') duplicateSel();
    if (k === 'split') splitSelectedAtPlayhead();
    if (k === 'delete') deleteSel();
    if (k === 'clearEnv') { commit(); c.env = []; renderAll(); restartIfPlaying(); }
  });

  // ------------------------------------------------------------------ timeline view + mouse
  const X = t => (t - R.view.scroll) * R.view.pps;
  const T = x => x / R.view.pps + R.view.scroll;
  function fit() {
    if (!cv.clientWidth) { R.view.fitted = false; return; }
    const end = Math.max(arrangementEnd(), 16 * beat());
    R.view.pps = Math.max(2, (cv.clientWidth - 20) / (end + 2 * beat())); R.view.scroll = 0; R.view.fitted = true;
  }
  function clipRect(c) {
    const li = laneIdx(c.lane); if (li < 0) return null;
    const s = c.at * beat(), e = clipEnd(c);
    return { x: X(s), w: X(e) - X(s), y: RULER + li * LANE_H + 3, h: LANE_H - 6 };
  }
  const envY = (r, g) => r.y + r.h * (1 - g / 2);
  function hit(mx, my) {
    if (my < RULER) return { zone: 'ruler' };
    for (let i = R.clips.length - 1; i >= 0; i--) {
      const c = R.clips[i], r = clipRect(c); if (!r) continue;
      if (mx < r.x - 2 || mx > r.x + r.w + 2 || my < r.y || my > r.y + r.h) continue;
      if (R.volMode) return { zone: 'env', c, r };
      const fiX = r.x + c.fadeIn * beat() * R.view.pps, foX = r.x + r.w - c.fadeOut * beat() * R.view.pps;
      if (my < r.y + 12 && Math.abs(mx - fiX) < 7) return { zone: 'fadeIn', c, r };
      if (my < r.y + 12 && Math.abs(mx - foX) < 7) return { zone: 'fadeOut', c, r };
      if (mx > r.x + r.w - EDGE) return { zone: 'edge', c, r };
      return { zone: 'body', c, r };
    }
    return { zone: 'empty' };
  }
  function envPointAt(c, r, mx, my) {
    return c.env.findIndex(([pb, pg]) => Math.abs(X(c.at * beat() + pb * beat()) - mx) < 8 && Math.abs(envY(r, pg) - my) < 9);
  }
  let drag = null;
  cv.addEventListener('pointerdown', e => {
    const rc = cv.getBoundingClientRect(), mx = e.clientX - rc.left, my = e.clientY - rc.top;
    const h = hit(mx, my), b = T(mx) / beat();
    cv.setPointerCapture(e.pointerId);
    if (h.zone === 'ruler') { drag = { kind: 'ruler', b0: snapB(b), moved: false }; return; }
    if (h.zone === 'empty') { R.sel.clear(); R.range = null; seek(Math.max(0, snapB(b) * beat())); renderAll(); return; }
    const c = h.c;
    if (h.zone === 'env') {
      commit();
      const rel = Math.max(0, Math.min(c.len * c.repeat, b - c.at)), g = Math.max(0, Math.min(2, 2 * (1 - (my - h.r.y) / h.r.h)));
      if (!c.env.length) c.env = [[0, 1], [c.len * c.repeat, 1]];
      let idx = envPointAt(c, h.r, mx, my);
      if (idx < 0) { const p = [rel, Math.round(g * 100) / 100]; c.env.push(p); c.env.sort((a, b2) => a[0] - b2[0]); idx = c.env.indexOf(p); }
      drag = { kind: 'env', c, idx, r: h.r };
      R.sel = new Set([c.id]); renderInspector(); return;
    }
    if (e.shiftKey && R.sel.has(c.id)) { R.sel.delete(c.id); renderAll(); return; }
    if (!R.sel.has(c.id)) { if (!e.shiftKey) R.sel.clear(); R.sel.add(c.id); }
    R.range = null;
    commit();
    if (h.zone === 'edge') drag = { kind: 'edge', c, len0: c.len, rep0: c.repeat };
    else if (h.zone === 'fadeIn' || h.zone === 'fadeOut') drag = { kind: h.zone, c };
    else {
      if (e.altKey) { // Alt/Option-drag makes copies
        const copies = R.clips.filter(x => R.sel.has(x.id)).map(x => ({ ...clone(x), id: uid() }));
        R.clips.push(...copies); R.sel = new Set(copies.map(x => x.id));
      }
      drag = { kind: 'move', x0: mx, y0: my, copied: e.altKey, orig: R.clips.filter(x => R.sel.has(x.id)).map(x => ({ c: x, at: x.at, li: laneIdx(x.lane) })) };
    }
    renderAll();
  });
  cv.addEventListener('pointermove', e => {
    const rc = cv.getBoundingClientRect(), mx = e.clientX - rc.left, my = e.clientY - rc.top;
    if (!drag) {
      const h = hit(mx, my);
      cv.style.cursor = { edge: 'ew-resize', fadeIn: 'col-resize', fadeOut: 'col-resize', body: 'grab', env: 'crosshair', ruler: 'text' }[h.zone] || 'default';
      return;
    }
    const b = T(mx) / beat();
    if (drag.kind === 'ruler') {
      const b1 = snapB(b);
      if (Math.abs(b1 - drag.b0) >= (R.snap || 0.25)) { drag.moved = true; R.range = [Math.max(0, Math.min(drag.b0, b1)), Math.max(drag.b0, b1)]; renderAll(); }
    } else if (drag.kind === 'move') {
      const db = (mx - drag.x0) / R.view.pps / beat(), dl = Math.round((my - drag.y0) / LANE_H);
      for (const o of drag.orig) {
        o.c.at = Math.max(0, snapB(o.at + db));
        const li = Math.max(0, Math.min(R.lanes.length - 1, o.li + dl)); o.c.lane = R.lanes[li].id;
      }
    } else if (drag.kind === 'edge') {
      const total = Math.max(R.snap || 0.25, snapB(b - drag.c.at));
      if (drag.rep0 > 1) drag.c.repeat = Math.max(1, Math.round(total / drag.len0));
      else drag.c.len = total;
    } else if (drag.kind === 'fadeIn') {
      drag.c.fadeIn = Math.max(0, Math.min(drag.c.len * drag.c.repeat, Math.round((b - drag.c.at) * 2) / 2));
    } else if (drag.kind === 'fadeOut') {
      const endB = drag.c.at + drag.c.len * drag.c.repeat;
      drag.c.fadeOut = Math.max(0, Math.min(drag.c.len * drag.c.repeat, Math.round((endB - b) * 2) / 2));
    } else if (drag.kind === 'env') {
      const c = drag.c, rel = Math.max(0, Math.min(c.len * c.repeat, b - c.at));
      const g = Math.max(0, Math.min(2, 2 * (1 - (my - drag.r.y) / drag.r.h)));
      const p = [rel, Math.round(g * 100) / 100];
      c.env[drag.idx] = p; c.env.sort((a, b2) => a[0] - b2[0]); drag.idx = c.env.indexOf(p);
    }
  });
  cv.addEventListener('pointerup', () => {
    if (!drag) return;
    if (drag.kind === 'ruler' && !drag.moved) { R.range = null; seek(drag.b0 * beat()); }
    if (drag.kind === 'move' && !drag.copied && drag.orig.every(o => o.c.at === o.at && laneIdx(o.c.lane) === o.li)) undoStack.pop();
    drag = null; renderAll(); restartIfPlaying(); dirty();
  });
  cv.addEventListener('dblclick', e => {
    if (!R.volMode) return;
    const rc = cv.getBoundingClientRect(), mx = e.clientX - rc.left, my = e.clientY - rc.top;
    const h = hit(mx, my); if (h.zone !== 'env') return;
    const i = envPointAt(h.c, h.r, mx, my);
    if (i >= 0) { commit(); h.c.env.splice(i, 1); if (h.c.env.length < 2) h.c.env = []; restartIfPlaying(); }
  });
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const rc = cv.getBoundingClientRect(), mx = e.clientX - rc.left, t = T(mx);
      R.view.pps = Math.max(2, Math.min(600, R.view.pps * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      R.view.scroll = Math.max(0, t - mx / R.view.pps);
    } else {
      R.view.scroll = Math.max(0, R.view.scroll + (e.deltaX || e.deltaY) / R.view.pps);
    }
  }, { passive: false });

  // ------------------------------------------------------------------ drawing
  function draw() {
    if ($('#view-remix').classList.contains('active')) {
      if (!R.view.fitted) fit();
      const p = pos();
      if (R.playing && p >= R.end) { pause(); R.offset = 0; }
      const dpr = devicePixelRatio || 1, w = cv.clientWidth, h = RULER + Math.max(1, R.lanes.length) * LANE_H;
      cv.style.height = h + 'px';
      if (cv.width !== w * dpr || cv.height !== h * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
      const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
      R.lanes.forEach((l, i) => { g.fillStyle = i % 2 ? '#14161c' : '#171920'; g.fillRect(0, RULER + i * LANE_H, w, LANE_H); });
      const bl = beat(), first = Math.floor(R.view.scroll / bl), last = Math.ceil(T(w) / bl);
      const pxBeat = bl * R.view.pps, labelEvery = pxBeat * 4 < 26 ? 16 : pxBeat * 4 < 50 ? 8 : 4;
      g.font = '10px ui-monospace, monospace';
      for (let k = first; k <= last; k++) {
        const x = X(k * bl), bar = k % 4 === 0;
        if (!bar && pxBeat < 6) continue;
        g.fillStyle = bar ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.04)';
        g.fillRect(x, RULER, 1, h - RULER);
        if (k % labelEvery === 0) { g.fillStyle = '#8a8fa3'; g.fillText(String(k / 4 + 1), x + 3, 15); g.fillRect(x, 0, 1, RULER); }
      }
      if (R.bars > 0) { g.fillStyle = 'rgba(255,92,92,0.6)'; g.fillRect(X(R.bars * 4 * bl), 0, 2, h); }
      if (R.range) {
        const x0 = X(R.range[0] * bl), x1 = X(R.range[1] * bl);
        g.fillStyle = 'rgba(90,108,255,0.18)'; g.fillRect(x0, 0, x1 - x0, h);
        g.fillStyle = '#5a6cff'; g.fillRect(x0, 0, x1 - x0, 4);
      }
      for (const c of R.clips) {
        const r = clipRect(c); if (!r || r.x > w || r.x + r.w < 0) continue;
        const gm = geom(c), col = gm?.info.color || '#777', sel = R.sel.has(c.id), buf = bufferFor(c);
        g.fillStyle = hexA(col, sel ? 0.28 : 0.14); g.fillRect(r.x, r.y, r.w, r.h);
        g.strokeStyle = sel ? '#fff' : hexA(col, 0.7); g.lineWidth = sel ? 1.5 : 1; g.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
        if (buf && gm) {
          const pk = peaks(buf, Math.min(20000, Math.max(800, Math.floor(buf.duration * 40)))), d = buf.duration;
          g.fillStyle = hexA(col, 0.85);
          const x0 = Math.max(0, Math.floor(r.x)), x1 = Math.min(w, r.x + r.w);
          for (let x = x0; x < x1; x++) {
            const tOut = (x - r.x) / R.view.pps, within = tOut % gm.seg;
            const st = gm.srcT + within * gm.info.play;
            const v = pk[Math.min(pk.length - 1, Math.max(0, Math.floor(st / d * pk.length)))] || 0;
            const bh = Math.max(1, Math.min(r.h - 14, v * (r.h - 14) * envAt(c.env, tOut / bl) * c.gain));
            g.fillRect(x, r.y + 10 + (r.h - 10) / 2 - bh / 2, 1, bh);
          }
          g.fillStyle = 'rgba(255,255,255,0.35)';
          for (let k = 1; k < c.repeat; k++) g.fillRect(r.x + k * gm.seg * R.view.pps, r.y, 1, r.h);
        } else {
          g.fillStyle = '#8a8fa3'; g.fillText(gm && bufs.get(gm.info.url) === 'error' ? 'missing audio' : 'preparing…', r.x + 6, r.y + r.h / 2 + 8);
        }
        const fiW = c.fadeIn * bl * R.view.pps, foW = c.fadeOut * bl * R.view.pps;
        g.fillStyle = 'rgba(0,0,0,0.4)';
        if (fiW) { g.beginPath(); g.moveTo(r.x, r.y); g.lineTo(r.x + fiW, r.y); g.lineTo(r.x, r.y + r.h); g.fill(); }
        if (foW) { g.beginPath(); g.moveTo(r.x + r.w, r.y); g.lineTo(r.x + r.w - foW, r.y); g.lineTo(r.x + r.w, r.y + r.h); g.fill(); }
        if (sel && !R.volMode) { g.fillStyle = '#fff'; g.fillRect(r.x + fiW - 3, r.y, 6, 6); g.fillRect(r.x + r.w - foW - 3, r.y, 6, 6); }
        g.fillStyle = '#fff'; g.font = '10px -apple-system, sans-serif';
        g.fillText(`${c.reverse ? '⇆ ' : ''}${gm?.info.label || ''}${c.repeat > 1 ? `  ×${c.repeat}` : ''}`, r.x + 8, r.y + 10, Math.max(10, r.w - 12));
        if (c.env.length || (R.volMode && sel)) {
          const pts = c.env.length ? c.env : [[0, 1], [c.len * c.repeat, 1]];
          g.strokeStyle = '#ffd60a'; g.lineWidth = 1.5; g.beginPath();
          pts.forEach(([pb, pg], i) => { const x = r.x + pb * bl * R.view.pps, y = envY(r, pg); i ? g.lineTo(x, y) : g.moveTo(x, y); });
          g.stroke();
          if (c.env.length) { g.fillStyle = '#ffd60a'; pts.forEach(([pb, pg]) => g.fillRect(r.x + pb * bl * R.view.pps - 3, envY(r, pg) - 3, 6, 6)); }
        }
      }
      g.fillStyle = '#fff'; g.fillRect(X(p), 0, 2, h);
      $('#rxTime').textContent = `${fmtTime(p)} / ${fmtTime(arrangementEnd())} · bar ${barLabel(p / bl)}`;
    }
    requestAnimationFrame(draw);
  }
  draw(); renderAll();

  document.addEventListener('keydown', ev => {
    if (!$('#view-remix').classList.contains('active') || ev.target.matches('input,select,textarea')) return;
    const mod = ev.ctrlKey || ev.metaKey, k = ev.key.toLowerCase();
    if (ev.code === 'Space') { ev.preventDefault(); R.playing ? pause() : play(); }
    else if (mod && k === 'z' && !ev.shiftKey) { ev.preventDefault(); undo(); }
    else if (mod && (k === 'y' || (k === 'z' && ev.shiftKey))) { ev.preventDefault(); redo(); }
    else if (mod && k === 'c') { ev.preventDefault(); copySel(); }
    else if (mod && k === 'v') { ev.preventDefault(); paste(); }
    else if (mod && k === 'd') { ev.preventDefault(); duplicateSel(); }
    else if (mod && k === 'a') { ev.preventDefault(); R.sel = new Set(R.clips.map(c => c.id)); renderAll(); }
    else if (k === 'delete' || k === 'backspace') { ev.preventDefault(); deleteSel(); }
    else if (k === 's' && !mod) splitSelectedAtPlayhead();
    else if (k === 'r' && !mod) reverseSel();
    else if (k === 'v' && !mod) $('#rxVol').click();
    else if (k === 'escape') { R.sel.clear(); R.range = null; renderAll(); }
    else if (k === 'home') seek(0);
  });

  loadAutosave();
  return {
    addTrack: addWholeSong, addSample, addStem, render, mash,
    state: () => ({ name: R.name, bpm: R.bpm, key: R.key, lanes: R.lanes.map(l => l.name), clips: R.clips.length, seconds: arrangementEnd() }),
    _R: R,
  };
})();
