// Sampler: 16 pads, mic recording, looper, voice FX, live mic talkover with ducking, producer tag.
window.Sampler = (() => {
  const KEYS = 'qwertyuiasdfghjk';
  const P = { samples: [], pads: Array(16).fill(null), settings: null, sel: 0, voices: {}, held: {} };
  const PAD_OUT = AC.createGain(); PAD_OUT.connect(MASTER);
  const byId = id => P.samples.find(s => s.id === id);

  async function reload() {
    try {
      const [list, st] = await Promise.all([fetch('/api/samples').then(r => r.json()), fetch('/api/settings').then(r => r.json())]);
      P.samples = list; P.settings = st; P.pads = st.pads.slice(0, 16);
      render(); window.dispatchEvent(new Event('samples-changed'));
    } catch (e) { console.warn(e); }
  }
  async function saveSettings(patch) {
    const r = await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
    P.settings = await r.json(); P.pads = P.settings.pads.slice(0, 16);
  }
  const _patchT = {};
  function patchSample(s, change) {
    Object.assign(s, change);
    clearTimeout(_patchT[s.id]);
    _patchT[s.id] = setTimeout(() => fetch(`/api/samples/${s.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) }), 300);
    window.dispatchEvent(new Event('samples-changed'));
  }

  // ------------------------------------------------------------------ playback
  function clockNext(div) {
    // next beat/bar time from whatever is playing (DJ master deck, then remix), else now
    const t = window.DJ?.nextBeatTime?.(div) ?? null;
    return t ?? AC.currentTime + 0.005;
  }
  function currentBpm() { return window.DJ?.masterBpm?.() || +$('#loopBpm').value || 120; }
  async function trigger(i, release = false) {
    const id = P.pads[i], s = byId(id);
    if (!s) { if (!release) { P.sel = i; renderEditor(); highlight(); } return; }
    if (release) { P.held[i] = false; if (s.mode === 'hold') stopPad(i); return; }
    P.held[i] = true;
    if (s.mode === 'loop' && P.voices[i]) { stopPad(i); return; }
    AC.resume();
    let buf = await loadBuffer(s.url);
    if (s.reverse) buf = FX.reverseBuffer(AC, buf);
    const q = +$('#padQuant').value;
    const when = q ? clockNext(q) : AC.currentTime + 0.005;
    if (s.mode === 'hold' && !P.held[i]) return; // released before the sound loaded
    if (s.mode !== 'loop') stopPad(i);
    const src = AC.createBufferSource(); src.buffer = buf;
    src.playbackRate.value = Math.pow(2, (s.pitch || 0) / 12);
    if (s.mode === 'loop' || s.mode === 'hold') src.loop = true;
    if (s.mode === 'loop' && s.bpm) src.playbackRate.value *= currentBpm() / s.bpm; // keep recorded loops in time
    const g = AC.createGain(); g.gain.value = s.gain ?? 1;
    src.connect(g);
    let tail = g;
    if (s.fx && Object.values(s.fx).some(v => v > 0)) { const ch = FX.voiceChain(AC, s.fx, currentBpm()); g.connect(ch.input); tail = ch.output; }
    tail.connect(PAD_OUT);
    src.start(when);
    P.voices[i] = { src, g };
    src.onended = () => { if (P.voices[i]?.src === src) { delete P.voices[i]; highlight(); } };
    highlight();
  }
  function stopPad(i) {
    const v = P.voices[i]; if (!v) return;
    v.g.gain.setTargetAtTime(0, AC.currentTime, 0.01);
    try { v.src.stop(AC.currentTime + 0.05); } catch {}
    delete P.voices[i]; highlight();
  }
  function stopAll() { Object.keys(P.voices).forEach(k => stopPad(+k)); }
  $('#padsStop').onclick = stopAll;

  // ------------------------------------------------------------------ rendering
  function padHtml(i, compact) {
    const s = byId(P.pads[i]);
    const icon = s ? { oneshot: '▶', loop: '⟳', hold: '✋' }[s.mode] : '';
    return `<div class="pad ${s ? '' : 'empty'} ${P.sel === i && !compact ? 'sel' : ''}" data-i="${i}" style="--c:${s?.color || '#2a2e3a'}">
      <span class="pk">${KEYS[i].toUpperCase()}</span>
      ${compact ? '' : `<span class="pe" data-edit="${i}" title="Edit">✎</span>`}
      <span class="pn">${s ? esc(s.name) : (compact ? '' : 'empty — record or assign')}</span>
      <span class="pm">${icon}</span></div>`;
  }
  function render() {
    $('#padGrid').innerHTML = Array.from({ length: 16 }, (_, i) => padHtml(i, false)).join('');
    $('#djPads').innerHTML = '<span class="small dim">PADS</span>' + Array.from({ length: 16 }, (_, i) => padHtml(i, true)).join('');
    renderEditor(); renderLibrary(); renderTag(); highlight();
  }
  function highlight() {
    $$('.pad').forEach(el => el.classList.toggle('live', !!P.voices[+el.dataset.i]));
  }
  function bindPads(root) {
    root.addEventListener('pointerdown', e => {
      const ed = e.target.closest('[data-edit]');
      if (ed) { P.sel = +ed.dataset.edit; renderEditor(); $$('#padGrid .pad').forEach(p => p.classList.toggle('sel', +p.dataset.i === P.sel)); return; }
      const pad = e.target.closest('.pad'); if (!pad) return;
      const i = +pad.dataset.i;
      if (root.id === 'padGrid') { P.sel = i; $$('#padGrid .pad').forEach(p => p.classList.toggle('sel', +p.dataset.i === i)); renderEditor(); }
      trigger(i);
      const up = () => { trigger(i, true); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointerup', up);
    });
  }
  bindPads($('#padGrid')); bindPads($('#djPads'));

  function renderEditor() {
    const box = $('#padEditor'), s = byId(P.pads[P.sel]);
    if (!s) {
      box.innerHTML = `<h3>Pad ${P.sel + 1} (${KEYS[P.sel].toUpperCase()})</h3>
        <div class="dim">Empty. Press <b>● Record into selected pad</b>, upload a sound, or click <b>→ pad</b> on a sound in the library below.</div>`;
      return;
    }
    const fx = s.fx || {};
    box.innerHTML = `
      <h3>Pad ${P.sel + 1} (${KEYS[P.sel].toUpperCase()}) <span class="dim small">${s.duration.toFixed(1)} s</span></h3>
      <div class="form-grid">
        <label>Name <input data-k="name" value="${esc(s.name)}"></label>
        <label>Plays <select data-k="mode">
          <option value="oneshot" ${s.mode === 'oneshot' ? 'selected' : ''}>Once per tap</option>
          <option value="loop" ${s.mode === 'loop' ? 'selected' : ''}>Loop (tap again to stop)</option>
          <option value="hold" ${s.mode === 'hold' ? 'selected' : ''}>While held</option></select></label>
        <label>Volume <input type="range" data-k="gain" min="0" max="2" step="0.01" value="${s.gain ?? 1}"></label>
        <label>Pitch <input type="range" data-k="pitch" min="-12" max="12" step="1" value="${s.pitch || 0}"> <span class="mono">${s.pitch > 0 ? '+' : ''}${s.pitch || 0}</span></label>
        <label>Radio <input type="range" data-fx="radio" min="0" max="1" step="0.05" value="${fx.radio || 0}"></label>
        <label>Robot <input type="range" data-fx="robot" min="0" max="1" step="0.05" value="${fx.robot || 0}"></label>
        <label>Echo <input type="range" data-fx="echo" min="0" max="1" step="0.05" value="${fx.echo || 0}"></label>
        <label>Reverb <input type="range" data-fx="reverb" min="0" max="1" step="0.05" value="${fx.reverb || 0}"></label>
        <label><input type="checkbox" data-k="reverse" ${s.reverse ? 'checked' : ''}> Reverse</label>
        <label>Color <input type="color" data-k="color" value="${s.color || '#ff9f1c'}"></label>
      </div>
      <div class="row-gap">
        <button class="btn xs" data-a="play">▶ Preview</button>
        <button class="btn xs" data-a="remix">+ Remix at playhead</button>
        <button class="btn xs" data-a="tag">🏷 Use as producer tag</button>
        <a class="btn xs" href="/api/samples/${s.id}/audio" download>⤓ Download</a>
        <button class="btn xs ghost" data-a="clear">Remove from pad</button>
      </div>`;
  }
  $('#padEditor').addEventListener('input', e => {
    const s = byId(P.pads[P.sel]); if (!s) return;
    const k = e.target.dataset.k, f = e.target.dataset.fx;
    if (f) patchSample(s, { fx: { ...s.fx, [f]: +e.target.value } });
    else if (k === 'gain' || k === 'pitch') { patchSample(s, { [k]: +e.target.value }); if (k === 'pitch') e.target.nextElementSibling.textContent = (+e.target.value > 0 ? '+' : '') + e.target.value; }
  });
  $('#padEditor').addEventListener('change', e => {
    const s = byId(P.pads[P.sel]); if (!s) return;
    const k = e.target.dataset.k;
    if (k === 'name' || k === 'mode' || k === 'color') { patchSample(s, { [k]: e.target.value }); render(); }
    if (k === 'reverse') patchSample(s, { reverse: e.target.checked });
  });
  $('#padEditor').addEventListener('click', async e => {
    const a = e.target.dataset.a, s = byId(P.pads[P.sel]); if (!a || !s) return;
    if (a === 'play') trigger(P.sel);
    if (a === 'remix') { window.Remix?.addSample(s.id); toast(`Added "${s.name}" to the remix`); }
    if (a === 'tag') { await saveSettings({ tag: { ...P.settings.tag, sample: s.id } }); renderTag(); toast('Producer tag set — turn it on below'); }
    if (a === 'clear') { const pads = P.pads.slice(); pads[P.sel] = null; await saveSettings({ pads }); render(); }
  });

  function renderLibrary() {
    $('#sampleList').innerHTML = P.samples.map(s => `
      <div class="srow" data-id="${s.id}">
        <span class="dot" style="background:${s.color}"></span>
        <span class="sname">${esc(s.name)}</span><span class="dim small">${s.duration.toFixed(1)} s${s.kit ? ' · kit' : ''}</span>
        <span class="spacer"></span>
        <button class="btn xs" data-a="hear">▶</button>
        <button class="btn xs" data-a="assign" title="Put on the selected pad">→ pad ${P.sel + 1}</button>
        <button class="btn xs ghost" data-a="del">✕</button>
      </div>`).join('') || '<div class="dim">No sounds yet.</div>';
  }
  $('#sampleList').addEventListener('click', async e => {
    const a = e.target.dataset.a; if (!a) return;
    const id = e.target.closest('.srow').dataset.id, s = byId(id);
    if (a === 'hear') { const b = await loadBuffer(s.url); const src = AC.createBufferSource(); src.buffer = b; src.connect(PAD_OUT); src.start(); }
    if (a === 'assign') { const pads = P.pads.slice(); pads[P.sel] = id; await saveSettings({ pads }); render(); }
    if (a === 'del' && confirm(`Delete "${s.name}"?`)) { await fetch(`/api/samples/${id}`, { method: 'DELETE' }); reload(); }
  });

  // ------------------------------------------------------------------ producer tag
  function renderTag() {
    if (!P.settings) return;
    const t = P.settings.tag;
    $('#tagSample').innerHTML = '<option value="">— none —</option>' + P.samples.map(s => `<option value="${s.id}" ${s.id === t.sample ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
    $('#tagVol').value = t.vol; $('#tagOn').checked = !!t.on;
    $('#dlTag').checked = !!t.on;
  }
  const saveTag = () => saveSettings({ tag: { sample: $('#tagSample').value || null, vol: +$('#tagVol').value, on: $('#tagOn').checked } });
  ['#tagSample', '#tagVol', '#tagOn'].forEach(s => $(s).addEventListener('change', () => { saveTag(); $('#dlTag').checked = $('#tagOn').checked; }));
  async function addTagTo(ctx, dest) {
    const t = P.settings?.tag, s = byId(t?.sample);
    if (!t?.on || !s) return;
    const b = await loadBuffer(s.url);
    const src = ctx.createBufferSource(); src.buffer = b;
    const g = ctx.createGain(); g.gain.value = t.vol ?? 1;
    src.connect(g); g.connect(dest); src.start(0);
  }

  // ------------------------------------------------------------------ mic input
  let micStream = null, micDevice = '';
  async function listMics() {
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
      $('#micSelect').innerHTML = devs.map((d, i) => `<option value="${d.deviceId}">${esc(d.label || `Input ${i + 1}`)}</option>`).join('') || '<option value="">Default microphone</option>';
      if (micDevice) $('#micSelect').value = micDevice;
    } catch {}
  }
  async function getMic() {
    const want = $('#micSelect').value || '';
    if (micStream && want === micDevice) return micStream;
    micStream?.getTracks().forEach(t => t.stop());
    micStream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: want ? { exact: want } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    micDevice = want; listMics();
    return micStream;
  }
  $('#micSelect').addEventListener('change', () => { micStream?.getTracks().forEach(t => t.stop()); micStream = null; });

  // Capture helper: records from the mic through the recorder worklet
  async function capture() {
    await FX.loadWorklets();
    const stream = await getMic();
    const srcNode = AC.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(AC, 'stem-recorder', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2 });
    const an = AC.createAnalyser(); an.fftSize = 1024;
    srcNode.connect(node); srcNode.connect(an);
    const frames = [];
    node.port.onmessage = e => { if (e.data.l) frames.push(e.data); };
    return {
      an, frames,
      start() { node.port.postMessage('start'); },
      stop() { node.port.postMessage('stop'); setTimeout(() => { srcNode.disconnect(); }, 100); },
    };
  }
  function framesToBuffer(frames, from = null, len = null) {
    const sr = AC.sampleRate;
    let all = frames;
    if (from != null) {
      const total = Math.round(len * sr);
      const L = new Float32Array(total), Rr = new Float32Array(total);
      for (const f of frames) {
        const off = Math.round((f.t - from) * sr);
        for (let i = 0; i < f.l.length; i++) { const k = off + i; if (k >= 0 && k < total) { L[k] = f.l[i]; Rr[k] = f.r[i]; } }
      }
      const b = AC.createBuffer(2, total, sr); b.copyToChannel(L, 0); b.copyToChannel(Rr, 1); return b;
    }
    const n = all.reduce((a, f) => a + f.l.length, 0);
    const b = AC.createBuffer(2, Math.max(1, n), sr), L = b.getChannelData(0), Rr = b.getChannelData(1);
    let o = 0; for (const f of all) { L.set(f.l, o); Rr.set(f.r, o); o += f.l.length; }
    return b;
  }
  function meter(an, cv) {
    const data = new Float32Array(an.fftSize);
    let on = true;
    (function tick() {
      if (!on) return;
      an.getFloatTimeDomainData(data);
      let pk = 0; for (const v of data) pk = Math.max(pk, Math.abs(v));
      const g = cv.getContext('2d'), w = cv.width = cv.clientWidth, h = cv.height = cv.clientHeight;
      g.fillStyle = '#0b0c10'; g.fillRect(0, 0, w, h);
      g.fillStyle = pk > 0.95 ? '#ff5c5c' : pk > 0.6 ? '#ffd60a' : '#00f5a0'; g.fillRect(0, 0, w * Math.min(1, pk), h);
      requestAnimationFrame(tick);
    })();
    return () => { on = false; };
  }
  function click(time, accent) {
    const o = AC.createOscillator(), g = AC.createGain();
    o.frequency.value = accent ? 1600 : 1000; g.gain.setValueAtTime(0.25, time); g.gain.exponentialRampToValueAtTime(0.001, time + 0.06);
    o.connect(g); g.connect(MASTER); o.start(time); o.stop(time + 0.07);
  }

  // ------------------------------------------------------------------ record into pad
  let rec = null;
  $('#recPad').onclick = async () => {
    if (rec) { finishRec(); return; }
    try {
      AC.resume();
      const c = await capture();
      rec = { c, stopMeter: meter(c.an, $('#recMeter')) };
      if ($('#recCount').checked) {
        const beatLen = 60 / currentBpm(), t0 = AC.currentTime + 0.1;
        for (let k = 0; k < 4; k++) click(t0 + k * beatLen, k === 0);
        $('#recStatus').textContent = 'Count-in…';
        await new Promise(r => setTimeout(r, (t0 - AC.currentTime + 4 * beatLen) * 1000));
        if (!rec) return;
      }
      c.start();
      $('#recPad').textContent = '■ Stop recording'; $('#recPad').classList.add('on');
      $('#recStatus').textContent = `Recording into pad ${P.sel + 1}… press again to stop.`;
    } catch (e) {
      rec = null;
      toast('Microphone blocked — allow mic access in the browser (address bar) and try again', 6000);
      console.warn(e);
    }
  };
  async function finishRec() {
    const r = rec; rec = null;
    r.c.stop(); r.stopMeter();
    $('#recPad').textContent = '● Record into selected pad'; $('#recPad').classList.remove('on');
    await new Promise(res => setTimeout(res, 150));
    const buf = framesToBuffer(r.c.frames);
    if (buf.duration < 0.15) { $('#recStatus').textContent = 'Nothing recorded.'; return; }
    const name = prompt('Name this sound:', `Recording ${P.samples.filter(s => !s.kit).length + 1}`) || 'Recording';
    $('#recStatus').textContent = 'Saving…';
    await uploadBlob(encodeWav(buf), name + '.wav', { name, trim: $('#recTrim').checked ? '1' : '0', pad: String(P.sel) });
    $('#recStatus').textContent = `Saved "${name}" to pad ${P.sel + 1}.`;
  }
  async function uploadBlob(blob, filename, fields) {
    const fd = new FormData(); fd.append('file', blob, filename);
    for (const [k, v] of Object.entries(fields)) if (v != null) fd.append(k, v);
    const r = await fetch('/api/samples', { method: 'POST', body: fd });
    if (!r.ok) { toast('Could not save the sound'); return null; }
    const s = await r.json(); await reload(); return s;
  }
  $('#sampleUpload').addEventListener('change', async e => {
    const files = [...e.target.files]; e.target.value = '';
    for (const [n, f] of files.entries()) {
      const pad = files.length === 1 ? String(P.sel) : '';
      await uploadBlob(f, f.name, { name: f.name.replace(/\.[^.]+$/, ''), trim: '1', pad });
      void n;
    }
    toast(files.length === 1 ? `Added to pad ${P.sel + 1}` : `Added ${files.length} sounds to the library`);
  });

  // ------------------------------------------------------------------ looper
  const L = { layers: [], cap: null, state: 'idle', anchor: 0, len: 0, bpm: 120, sources: [], gain: AC.createGain(), clickT: null };
  L.gain.connect(PAD_OUT);
  function loopBpm() {
    const src = $('#loopTempoSrc').value;
    if (src === 'dj' && window.DJ?.masterBpm?.()) return window.DJ.masterBpm();
    if (src === 'remix' && window.Remix) return window.Remix.state().bpm;
    return +$('#loopBpm').value || 120;
  }
  function loopStatus(s) { $('#loopStatus').textContent = s; }
  function playLayers(at) {
    L.sources.forEach(s => { try { s.stop(); } catch {} });
    L.sources = L.layers.map(b => {
      const s = AC.createBufferSource(); s.buffer = b; s.loop = true; s.connect(L.gain);
      const offset = Math.max(0, (at - L.anchor) % L.len); s.start(at, offset); return s;
    });
  }
  function scheduleClicks(from, beats) {
    if (!$('#loopClick').checked) return;
    const bl = 60 / L.bpm;
    for (let k = 0; k < beats; k++) click(from + k * bl, k % 4 === 0);
  }
  async function loopRecord(overdub) {
    if (L.state === 'recording') return;
    try {
      AC.resume();
      if (!overdub) { L.layers = []; L.bpm = loopBpm(); $('#loopBpm').value = L.bpm.toFixed(1); L.len = +$('#loopBars').value * 4 * 60 / L.bpm; }
      if (overdub && !L.layers.length) return toast('Record a first layer, then overdub');
      const cap = await capture();
      let start;
      if (overdub) {
        start = L.anchor + Math.ceil((AC.currentTime + 0.05 - L.anchor) / L.len) * L.len;
      } else {
        const sync = window.DJ?.nextBeatTime?.(4);
        start = sync ?? AC.currentTime + 4 * 60 / L.bpm + 0.1; // one-bar count-in when nothing is playing
        if (!sync) scheduleClicks(start - 4 * 60 / L.bpm, 4);
        L.anchor = start;
      }
      scheduleClicks(start, Math.round(L.len / (60 / L.bpm)));
      cap.start();
      L.cap = cap; L.state = 'recording';
      $('#loopRec').classList.add('on');
      loopStatus(overdub ? 'Overdubbing the next pass…' : 'Get ready… recording starts on the next bar.');
      const latency = (AC.baseLatency || 0) + (AC.outputLatency || 0);
      setTimeout(() => {
        cap.stop();
        const b = framesToBuffer(cap.frames, start + latency, L.len);
        L.layers.push(b); L.state = 'playing'; L.cap = null;
        $('#loopRec').classList.remove('on');
        playLayers(AC.currentTime + 0.02);
        loopStatus(`${L.layers.length} layer${L.layers.length > 1 ? 's' : ''} · ${(+$('#loopBars').value)} bars @ ${L.bpm.toFixed(1)} BPM — looping`);
      }, (start + L.len + latency - AC.currentTime) * 1000 + 120);
    } catch (e) { toast('Microphone blocked — allow mic access and try again', 5000); console.warn(e); }
  }
  $('#loopRec').onclick = () => loopRecord(false);
  $('#loopDub').onclick = () => loopRecord(true);
  $('#loopPlay').onclick = () => {
    if (!L.layers.length) return toast('Nothing recorded yet');
    if (L.sources.length) { L.sources.forEach(s => { try { s.stop(); } catch {} }); L.sources = []; $('#loopPlay').textContent = '▶ Play'; }
    else { L.anchor = AC.currentTime + 0.05; playLayers(L.anchor); $('#loopPlay').textContent = '■ Stop'; }
  };
  $('#loopUndo').onclick = () => { L.layers.pop(); if (L.sources.length) playLayers(AC.currentTime + 0.02); loopStatus(`${L.layers.length} layers`); };
  $('#loopClear').onclick = () => { L.sources.forEach(s => { try { s.stop(); } catch {} }); L.sources = []; L.layers = []; L.state = 'idle'; loopStatus('Cleared'); };
  $('#loopSave').onclick = async () => {
    if (!L.layers.length) return toast('Record a loop first');
    const oc = new OfflineAudioContext(2, L.layers[0].length, L.layers[0].sampleRate);
    L.layers.forEach(b => { const s = oc.createBufferSource(); s.buffer = b; s.connect(oc.destination); s.start(0); });
    const out = await oc.startRendering();
    const name = prompt('Name this loop:', `Loop ${L.bpm.toFixed(0)} BPM`) || 'Loop';
    await uploadBlob(encodeWav(out), name + '.wav', { name, trim: '0', bpm: L.bpm.toFixed(2), mode: 'loop', pad: String(P.sel) });
    toast(`Saved to pad ${P.sel + 1} — it stays in time with the deck tempo`);
  };
  (function drawLoop() {
    if ($('#view-sampler').classList.contains('active')) {
      const cv = $('#loopCanvas'), w = cv.width = cv.clientWidth, h = cv.height = cv.clientHeight;
      const g = cv.getContext('2d'); g.fillStyle = '#0b0c10'; g.fillRect(0, 0, w, h);
      L.layers.forEach((b, i) => {
        const pk = peaks(b, w), lh = h / Math.max(1, L.layers.length);
        g.fillStyle = hexA(['#00f5a0', '#4cc9f0', '#ff5c8a', '#ffb020', '#9b5de5'][i % 5], 0.8);
        for (let x = 0; x < w; x++) { const v = pk[x] * lh * 0.9; g.fillRect(x, i * lh + lh / 2 - v / 2, 1, Math.max(1, v)); }
      });
      if (L.len && (L.sources.length || L.state === 'recording')) {
        const p = (((AC.currentTime - L.anchor) % L.len) + L.len) % L.len / L.len;
        g.fillStyle = L.state === 'recording' ? '#ff5c5c' : '#fff'; g.fillRect(p * w, 0, 2, h);
      }
    }
    requestAnimationFrame(drawLoop);
  })();

  // ------------------------------------------------------------------ talkover mic with auto-duck
  const T = { on: false, node: null, gain: null, an: null };
  async function toggleTalk() {
    if (T.on) {
      T.on = false; T.node?.disconnect(); T.gain?.disconnect();
      MUSIC.gain.setTargetAtTime(1, AC.currentTime, 0.2);
      $('#micTop').classList.remove('on'); return;
    }
    try {
      AC.resume();
      const stream = await getMic();
      T.node = AC.createMediaStreamSource(stream);
      T.gain = AC.createGain(); T.gain.gain.value = 1.2;
      T.an = AC.createAnalyser(); T.an.fftSize = 1024;
      T.node.connect(T.gain); T.gain.connect(MASTER); T.node.connect(T.an);
      T.on = true; $('#micTop').classList.add('on');
      toast('Mic is live over the music — use headphones to avoid feedback. Music ducks while you talk.', 5000);
      const data = new Float32Array(1024); let lastLoud = 0;
      (function duck() {
        if (!T.on) return;
        T.an.getFloatTimeDomainData(data);
        let rms = 0; for (const v of data) rms += v * v; rms = Math.sqrt(rms / data.length);
        if (rms > 0.02) lastLoud = AC.currentTime;
        const ducked = AC.currentTime - lastLoud < 0.6;
        MUSIC.gain.setTargetAtTime(ducked ? 0.3 : 1, AC.currentTime, ducked ? 0.05 : 0.35);
        requestAnimationFrame(duck);
      })();
    } catch (e) { toast('Microphone blocked — allow mic access in the browser and try again', 5000); console.warn(e); }
  }
  $('#micTop').onclick = toggleTalk;

  // ------------------------------------------------------------------ keyboard
  document.addEventListener('keydown', ev => {
    if (ev.repeat || ev.ctrlKey || ev.metaKey || ev.altKey || ev.target.matches('input,select,textarea')) return;
    if (!$('#view-sampler').classList.contains('active') && !$('#view-dj').classList.contains('active')) return;
    const i = KEYS.indexOf(ev.key.toLowerCase()); if (i < 0) return;
    ev.preventDefault(); trigger(i);
  });
  document.addEventListener('keyup', ev => {
    const i = KEYS.indexOf(ev.key.toLowerCase()); if (i < 0) return;
    if (!$('#view-sampler').classList.contains('active') && !$('#view-dj').classList.contains('active')) return;
    trigger(i, true);
  });

  listMics(); reload();
  return {
    get: byId, list: () => P.samples, trigger, stopAll, addTagTo, reload,
    padName: i => byId(P.pads[i])?.name,
    settings: () => P.settings, saveSettings,
  };
})();
