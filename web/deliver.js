// Deliver: package a mix for a client — trim/fade/loudness, details, cover art (templates, photo, free AI), video, export.
window.Deliver = (() => {
  const D = { src: null, cover: { mode: 'template', design: 'elegant', palette: 0, bg: null, text: true, custom: null }, playing: null, job: null };
  const cv = $('#coverCanvas'), fcv = $('#frameCanvas'), wcv = $('#dlWave');
  const PALETTES = [
    { name: 'Gold & Navy', bg: '#0f1a33', bg2: '#1d2b52', ink: '#f3e3b5', accent: '#d4af37' },
    { name: 'Rose & Blush', bg: '#f6e4e1', bg2: '#e9c6c1', ink: '#5b2a35', accent: '#b76e79' },
    { name: 'Sage & Cream', bg: '#eef0e5', bg2: '#d5dcc4', ink: '#2f3b2a', accent: '#7d8f69' },
    { name: 'Black & Neon', bg: '#07070b', bg2: '#16102a', ink: '#ffffff', accent: '#00f5d4' },
    { name: 'Purple Haze', bg: '#2a1145', bg2: '#5a2a8a', ink: '#fbeaff', accent: '#ff7ce5' },
    { name: 'Sunset', bg: '#ff7e5f', bg2: '#5b2a86', ink: '#fff8ef', accent: '#ffd166' },
    { name: 'Classic Black', bg: '#111111', bg2: '#2a2a2a', ink: '#f5f5f5', accent: '#c9c9c9' },
  ];
  const DESIGNS = { elegant: 'Elegant (wedding)', modern: 'Modern bold', neon: 'Neon party', minimal: 'Minimal', photo: 'Photo + caption' };

  // ------------------------------------------------------------------ audio source
  onTracks(() => fillTrackSelect($('#dlTrack'), 'Pick a library track…'));
  async function setSource(blob, filename, name) {
    stopPreview();
    $('#dlSourceName').textContent = `Loading ${name}…`;
    let buffer = null;
    try { buffer = await AC.decodeAudioData(await blob.arrayBuffer()); } catch { /* server can still read it */ }
    D.src = { blob, filename, name, buffer };
    const dur = buffer?.duration || 0;
    $('#dlStart').value = 0; $('#dlEnd').value = dur ? dur.toFixed(1) : 0;
    if (!$('#dlTitle').value) $('#dlTitle').value = name;
    $('#dlSourceName').innerHTML = `<b>${esc(name)}</b> <span class="dim">${dur ? fmtTime(dur) : ''}</span>`;
    drawWaveSel(); renderCover();
  }
  $('#dlUseTrack').onclick = async () => {
    const t = trackById($('#dlTrack').value); if (!t) return toast('Pick a track');
    const blob = await (await fetch(fileUrl(t, 'mix.wav'))).blob();
    setSource(blob, 'mix.wav', t.title);
  };
  $('#dlUpload').addEventListener('change', e => {
    const f = e.target.files[0]; e.target.value = ''; if (f) setSource(f, f.name, f.name.replace(/\.[^.]+$/, ''));
  });
  function fromBuffer(buf, name) { setSource(encodeWav(buf), 'mix.wav', name); }
  function fromBlob(blob, filename, name) { setSource(blob, filename, name); }

  // ------------------------------------------------------------------ trim waveform
  const trim = () => ({ a: +$('#dlStart').value || 0, b: +$('#dlEnd').value || (D.src?.buffer?.duration || 0) });
  function drawWaveSel() {
    const b = D.src?.buffer;
    drawWave(wcv, b, '#4cc9f0', null);
    if (!b) return;
    const g = wcv.getContext('2d'), w = wcv.clientWidth, h = wcv.clientHeight, { a, b: e } = trim(), d = b.duration;
    g.fillStyle = 'rgba(0,0,0,0.6)';
    g.fillRect(0, 0, a / d * w, h); g.fillRect(e / d * w, 0, w - e / d * w, h);
    g.fillStyle = '#00f5a0'; g.fillRect(a / d * w - 1, 0, 3, h); g.fillRect(e / d * w - 2, 0, 3, h);
    if ($('#vRange').value === 'clip') {
      const vf = a + (+$('#vFrom').value || 0), vl = +$('#vLen').value || 30;
      g.fillStyle = 'rgba(255,124,229,0.5)'; g.fillRect(vf / d * w, h - 6, vl / d * w, 6);
    }
    if (D.playing) { const p = D.playing.from + (AC.currentTime - D.playing.t0); g.fillStyle = '#fff'; g.fillRect(p / d * w, 0, 2, h); }
  }
  let wdrag = null;
  wcv.addEventListener('pointerdown', e => {
    const b = D.src?.buffer; if (!b) return;
    const r = wcv.getBoundingClientRect(), t = (e.clientX - r.left) / r.width * b.duration, { a, b: en } = trim();
    wdrag = Math.abs(t - a) < Math.abs(t - en) ? 'a' : 'b'; wcv.setPointerCapture(e.pointerId); move(e);
  });
  function move(e) {
    if (!wdrag) return; const b = D.src.buffer, r = wcv.getBoundingClientRect();
    const t = Math.max(0, Math.min(b.duration, (e.clientX - r.left) / r.width * b.duration));
    $(wdrag === 'a' ? '#dlStart' : '#dlEnd').value = t.toFixed(1); drawWaveSel();
  }
  wcv.addEventListener('pointermove', move);
  wcv.addEventListener('pointerup', () => { wdrag = null; });
  ['#dlStart', '#dlEnd', '#vFrom', '#vLen', '#vRange'].forEach(s => $(s).addEventListener('input', () => { drawWaveSel(); $$('.vclip').forEach(el => el.style.display = $('#vRange').value === 'clip' ? '' : 'none'); }));
  $$('.vclip').forEach(el => el.style.display = 'none');

  function stopPreview() { if (D.playing) { try { D.playing.src.stop(); } catch {} D.playing = null; $('#dlPlay').textContent = '▶ Preview'; } }
  $('#dlPlay').onclick = () => {
    if (D.playing) return stopPreview();
    const b = D.src?.buffer; if (!b) return toast('Load some audio first');
    const { a, b: e } = trim(), fi = +$('#dlFadeIn').value || 0, fo = +$('#dlFadeOut').value || 0;
    const s = AC.createBufferSource(), g = AC.createGain(); s.buffer = b; s.connect(g); g.connect(MASTER);
    const t0 = AC.currentTime + 0.05, dur = e - a;
    g.gain.setValueAtTime(fi ? 0 : 1, t0); if (fi) g.gain.linearRampToValueAtTime(1, t0 + fi);
    if (fo) { g.gain.setValueAtTime(1, t0 + Math.max(fi, dur - fo)); g.gain.linearRampToValueAtTime(0, t0 + dur); }
    s.start(t0, a, dur); D.playing = { src: s, t0, from: a }; s.onended = () => stopPreview();
    $('#dlPlay').textContent = '■ Stop';
  };
  (function tick() { if (D.playing && $('#view-deliver').classList.contains('active')) drawWaveSel(); requestAnimationFrame(tick); })();

  // ------------------------------------------------------------------ details
  async function loadArtist() {
    const s = window.Sampler?.settings() || await (await fetch('/api/settings')).json();
    if (s?.artist && !$('#dlArtist').value) $('#dlArtist').value = s.artist;
  }
  $('#dlArtist').addEventListener('change', () => fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ artist: $('#dlArtist').value }) }));
  ['#dlTitle', '#dlClient', '#dlEvent', '#dlArtist', '#dlDate', '#vShape', '#vText'].forEach(s => $(s).addEventListener('input', renderCover));
  $('#dlDate').valueAsDate = new Date();
  function details() {
    return { title: $('#dlTitle').value.trim(), client: $('#dlClient').value.trim(), event: $('#dlEvent').value.trim(),
      artist: $('#dlArtist').value.trim(), date: $('#dlDate').value, note: $('#dlNote').value.trim() };
  }
  function prettyDate(iso) {
    if (!iso) return '';
    const d = new Date(iso + 'T12:00:00');
    return d.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
  }

  // ------------------------------------------------------------------ cover controls
  function renderControls() {
    const m = D.cover.mode, c = D.cover;
    const pal = PALETTES.map((p, i) => `<button class="swatch ${i === c.palette && !c.custom ? 'on' : ''}" data-pal="${i}" title="${p.name}" style="background:linear-gradient(135deg,${p.bg},${p.bg2});border-color:${p.accent}"></button>`).join('');
    const colors = `<div class="row-gap">${pal}
      <label>Custom <input type="color" id="cvBg" value="${(c.custom || PALETTES[c.palette]).bg}"> <input type="color" id="cvAccent" value="${(c.custom || PALETTES[c.palette]).accent}"> <input type="color" id="cvInk" value="${(c.custom || PALETTES[c.palette]).ink}"></label></div>`;
    let html = '';
    if (m === 'template') {
      html = `<div class="row-gap"><label>Design <select id="cvDesign">${Object.entries(DESIGNS).map(([k, v]) => `<option value="${k}" ${k === c.design ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        ${c.bg ? '<button class="btn xs" id="cvNoBg">Remove background picture</button>' : '<span class="dim small">Add a photo or AI picture as the background from the other tabs.</span>'}</div>${colors}`;
    } else if (m === 'photo') {
      html = `<div class="row-gap"><label class="btn xs">⤒ Choose a photo<input type="file" id="cvPhoto" accept="image/*" hidden></label>
        <label><input type="checkbox" id="cvText" ${c.text ? 'checked' : ''}> Add names &amp; title</label>
        <label>Design <select id="cvDesign">${Object.entries(DESIGNS).map(([k, v]) => `<option value="${k}" ${k === c.design ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
        <div class="small dim">Engagement photo, venue, your logo… it's cropped to a square automatically.</div>${colors}`;
    } else {
      html = `<div class="row-gap"><input id="cvPrompt" class="grow" placeholder="e.g. elegant gold florals on champagne silk, soft light">
        <button class="btn xs primary" id="cvGen">Generate</button></div>
        <div class="row-gap small">
          ${['elegant white roses and gold leaf, soft bokeh', 'neon city lights at night, vibrant party mood', 'rustic barn wedding, string lights, warm sunset', 'abstract marble and gold, luxury', 'beach at golden hour, palm silhouettes'].map(p => `<button class="btn xs ghost" data-idea="${p}">${p.split(',')[0]}</button>`).join('')}
        </div>
        <div class="row-gap"><label><input type="checkbox" id="cvText" ${c.text ? 'checked' : ''}> Put names &amp; title on it</label>
        <label>Design <select id="cvDesign">${Object.entries(DESIGNS).map(([k, v]) => `<option value="${k}" ${k === c.design ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
        <div class="small dim" id="cvAiNote">Free: Draw Things (Mac) or Stable Diffusion WebUI (Windows) running on this computer, or a free NVIDIA key — set it in ⚙ Settings.</div>${colors}`;
    }
    $('#coverControls').innerHTML = html;
  }
  $('#coverModes').addEventListener('click', e => {
    const m = e.target.dataset.m; if (!m) return;
    D.cover.mode = m; $$('#coverModes button').forEach(b => b.classList.toggle('on', b.dataset.m === m));
    if (m === 'photo' && D.cover.design !== 'photo' && !D.cover.bg) D.cover.design = 'photo';
    renderControls(); renderCover();
  });
  $('#coverControls').addEventListener('click', async e => {
    const t = e.target;
    if (t.dataset.pal) { D.cover.palette = +t.dataset.pal; D.cover.custom = null; renderControls(); renderCover(); }
    if (t.id === 'cvNoBg') { D.cover.bg = null; renderControls(); renderCover(); }
    if (t.dataset.idea) { $('#cvPrompt').value = t.dataset.idea; }
    if (t.id === 'cvGen') {
      const prompt = $('#cvPrompt').value.trim(); if (!prompt) return toast('Describe the picture first');
      t.disabled = true; t.textContent = 'Making it…'; $('#cvAiNote').textContent = 'Generating — this can take 10 seconds to 2 minutes…';
      try {
        const r = await fetch('/api/cover/ai', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt }) });
        if (!r.ok) throw new Error((await r.json()).detail || r.status);
        D.cover.bg = await blobToImage(await r.blob());
        $('#cvAiNote').textContent = 'Done. Generate again for a different one.';
        renderCover();
      } catch (err) { $('#cvAiNote').textContent = String(err.message || err); }
      t.disabled = false; t.textContent = 'Generate';
    }
  });
  $('#coverControls').addEventListener('change', async e => {
    const t = e.target;
    if (t.id === 'cvDesign') D.cover.design = t.value;
    if (t.id === 'cvText') D.cover.text = t.checked;
    if (t.id === 'cvPhoto' && t.files[0]) { D.cover.bg = await blobToImage(t.files[0]); renderControls(); }
    renderCover();
  });
  $('#coverControls').addEventListener('input', e => {
    if (['cvBg', 'cvAccent', 'cvInk'].includes(e.target.id)) {
      const base = PALETTES[D.cover.palette];
      D.cover.custom = { ...base, bg: $('#cvBg').value, bg2: shade($('#cvBg').value, 0.25), accent: $('#cvAccent').value, ink: $('#cvInk').value };
      renderCover();
    }
  });
  function blobToImage(blob) {
    return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(blob); });
  }
  function shade(hex, k) {
    const n = parseInt(hex.slice(1), 16), f = c => Math.max(0, Math.min(255, Math.round(c + (k > 0 ? (255 - c) * k : c * k))));
    return '#' + [n >> 16 & 255, n >> 8 & 255, n & 255].map(f).map(v => v.toString(16).padStart(2, '0')).join('');
  }

  // ------------------------------------------------------------------ cover drawing
  function fitText(g, text, maxW, size, font) {
    let s = size; g.font = font(s);
    while (g.measureText(text).width > maxW && s > 18) { s -= 4; g.font = font(s); }
    return s;
  }
  function drawImageCover(g, img, x, y, w, h) {
    const r = Math.max(w / img.width, h / img.height), iw = img.width * r, ih = img.height * r;
    g.drawImage(img, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
  }
  function renderCover() {
    const g = cv.getContext('2d'), S = cv.width, c = D.cover, p = c.custom || PALETTES[c.palette], d = details();
    const names = d.client || d.title || 'Your Mix', sub = d.client ? (d.title || d.event) : d.event, date = prettyDate(d.date);
    const showText = c.mode === 'template' || c.text;
    const serif = s => `italic ${s}px Georgia, "Times New Roman", serif`, sans = (s, w = 800) => `${w} ${s}px -apple-system, "Segoe UI", Helvetica, Arial, sans-serif`;
    g.save(); g.clearRect(0, 0, S, S); g.textAlign = 'center'; g.textBaseline = 'middle';
    const grad = g.createLinearGradient(0, 0, S, S); grad.addColorStop(0, p.bg); grad.addColorStop(1, p.bg2);
    g.fillStyle = grad; g.fillRect(0, 0, S, S);
    if (c.bg) { drawImageCover(g, c.bg, 0, 0, S, S); if (showText && c.design !== 'photo') { g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(0, 0, S, S); } }
    const design = c.design;
    if (!showText) { g.restore(); renderFrame(); return; }
    if (design === 'elegant') {
      g.strokeStyle = p.accent; g.lineWidth = 6; g.strokeRect(70, 70, S - 140, S - 140); g.lineWidth = 2; g.strokeRect(95, 95, S - 190, S - 190);
      g.fillStyle = p.accent; g.font = sans(34, 600); g.fillText((d.event || 'A Special Mix').toUpperCase().split('').join(' '), S / 2, S * 0.3);
      g.fillStyle = p.ink; fitText(g, names, S - 300, 150, serif); g.fillText(names, S / 2, S * 0.47);
      g.strokeStyle = p.accent; g.lineWidth = 3; g.beginPath(); g.moveTo(S / 2 - 160, S * 0.57); g.lineTo(S / 2 + 160, S * 0.57); g.stroke();
      g.beginPath(); g.arc(S / 2, S * 0.57, 9, 0, Math.PI * 2); g.fillStyle = p.accent; g.fill();
      if (sub && sub !== d.event) { g.fillStyle = p.ink; fitText(g, sub, S - 320, 64, s => `${s}px Georgia, serif`); g.fillText(sub, S / 2, S * 0.65); }
      if (date) { g.fillStyle = p.accent; g.font = sans(40, 500); g.fillText(date, S / 2, S * 0.76); }
      if (d.artist) { g.fillStyle = p.ink; g.globalAlpha = 0.8; g.font = sans(30, 500); g.fillText(`mixed by ${d.artist}`, S / 2, S * 0.85); g.globalAlpha = 1; }
    } else if (design === 'modern') {
      g.textAlign = 'left'; g.fillStyle = p.accent; g.fillRect(90, S - 520, 22, 340);
      g.fillStyle = p.ink; const s1 = fitText(g, names.toUpperCase(), S - 260, 170, s => sans(s, 900)); g.fillText(names.toUpperCase(), 150, S - 420);
      if (sub) { g.font = sans(Math.min(80, s1 * 0.5), 700); g.fillStyle = p.accent; g.fillText(sub, 150, S - 300); }
      g.font = sans(40, 500); g.fillStyle = p.ink; g.globalAlpha = 0.85; g.fillText([date, d.artist && `mixed by ${d.artist}`].filter(Boolean).join('  ·  '), 150, S - 210); g.globalAlpha = 1;
      g.font = sans(36, 800); g.fillStyle = p.ink; g.fillText((d.event || '').toUpperCase(), 150, 150);
    } else if (design === 'neon') {
      if (!c.bg) { g.strokeStyle = hexA(p.accent, 0.18); g.lineWidth = 2; for (let k = 0; k <= 20; k++) { g.beginPath(); g.moveTo(k * S / 20, S * 0.6); g.lineTo(S / 2 + (k * S / 20 - S / 2) * 3, S); g.stroke(); } for (let k = 0; k < 8; k++) { const y = S * 0.6 + Math.pow(k / 8, 2) * S * 0.4; g.beginPath(); g.moveTo(0, y); g.lineTo(S, y); g.stroke(); } }
      g.shadowColor = p.accent; g.shadowBlur = 40; g.fillStyle = '#fff';
      fitText(g, names, S - 220, 170, s => sans(s, 900)); g.fillText(names, S / 2, S * 0.4);
      g.shadowBlur = 25; g.fillStyle = p.accent; if (sub) { fitText(g, sub.toUpperCase(), S - 260, 80, s => sans(s, 800)); g.fillText(sub.toUpperCase(), S / 2, S * 0.53); }
      g.shadowBlur = 0; g.fillStyle = p.ink; g.font = sans(40, 600); g.fillText([d.event, date].filter(Boolean).join('  ·  '), S / 2, S * 0.63);
      if (d.artist) { g.font = sans(34, 600); g.fillStyle = p.accent; g.fillText(`MIXED BY ${d.artist.toUpperCase()}`, S / 2, S * 0.9); }
    } else if (design === 'minimal') {
      if (!c.bg) { g.fillStyle = '#f7f5f0'; g.fillRect(0, 0, S, S); }
      const ink = c.bg ? '#fff' : '#1b1b1b';
      g.fillStyle = ink; fitText(g, names, S - 300, 110, s => sans(s, 300)); g.fillText(names, S / 2, S * 0.47);
      g.fillStyle = c.bg ? '#fff' : p.accent; g.fillRect(S / 2 - 60, S * 0.53, 120, 3);
      g.fillStyle = ink; g.font = sans(38, 400); if (sub) g.fillText(sub, S / 2, S * 0.59);
      g.font = sans(30, 400); g.globalAlpha = 0.7; g.fillText([date, d.artist && `mixed by ${d.artist}`].filter(Boolean).join('   ·   '), S / 2, S * 0.88); g.globalAlpha = 1;
    } else { // photo + caption
      const gr = g.createLinearGradient(0, S * 0.5, 0, S); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,0.8)');
      g.fillStyle = gr; g.fillRect(0, S * 0.5, S, S * 0.5);
      g.fillStyle = '#fff'; fitText(g, names, S - 200, 130, serif); g.fillText(names, S / 2, S * 0.78);
      g.font = sans(40, 500); g.fillStyle = p.accent; g.fillText([sub, date].filter(Boolean).join('  ·  '), S / 2, S * 0.87);
      if (d.artist) { g.font = sans(28, 500); g.fillStyle = 'rgba(255,255,255,0.8)'; g.fillText(`mixed by ${d.artist}`, S / 2, S * 0.93); }
    }
    g.restore();
    renderFrame();
  }

  // ------------------------------------------------------------------ video frame
  const SHAPES = { square: [1080, 1080], vertical: [1080, 1920], wide: [1920, 1080] };
  function renderFrame() {
    const [W, H] = SHAPES[$('#vShape').value];
    fcv.width = W; fcv.height = H;
    const g = fcv.getContext('2d'), d = details(), p = D.cover.custom || PALETTES[D.cover.palette];
    g.save(); g.filter = 'blur(50px) brightness(0.55)'; drawImageCover(g, cv, -80, -80, W + 160, H + 160); g.restore();
    g.fillStyle = 'rgba(0,0,0,0.15)'; g.fillRect(0, 0, W, H);
    let side, x, y;
    if ($('#vShape').value === 'wide') { side = H * 0.7; x = W * 0.08; y = (H - side) / 2 - H * 0.04; }
    else if ($('#vShape').value === 'vertical') { side = W * 0.82; x = (W - side) / 2; y = H * 0.16; }
    else { side = W * 0.62; x = (W - side) / 2; y = H * 0.07; }
    g.save(); g.shadowColor = 'rgba(0,0,0,0.6)'; g.shadowBlur = 50; g.shadowOffsetY = 20; g.drawImage(cv, x, y, side, side); g.restore();
    if ($('#vText').checked) {
      const title = d.title || d.client || '', line2 = [d.client && d.title ? d.client : '', d.artist && `mixed by ${d.artist}`].filter(Boolean).join('  ·  ');
      g.fillStyle = '#fff'; g.textBaseline = 'middle';
      const sans = (s, w = 800) => `${w} ${s}px -apple-system, "Segoe UI", Helvetica, Arial, sans-serif`;
      if ($('#vShape').value === 'wide') {
        g.textAlign = 'left'; const tx = x + side + W * 0.05, maxW = W - tx - W * 0.06;
        fitText(g, title, maxW, 84, s => sans(s)); g.fillText(title, tx, H * 0.4);
        g.font = sans(40, 500); g.fillStyle = p.accent; g.fillText(line2, tx, H * 0.5, maxW);
      } else {
        g.textAlign = 'center'; const ty = y + side + ($('#vShape').value === 'vertical' ? H * 0.06 : H * 0.07);
        fitText(g, title, W * 0.86, $('#vShape').value === 'vertical' ? 78 : 60, s => sans(s)); g.fillText(title, W / 2, ty);
        g.font = sans($('#vShape').value === 'vertical' ? 40 : 32, 500); g.fillStyle = p.accent; g.fillText(line2, W / 2, ty + ($('#vShape').value === 'vertical' ? 70 : 52), W * 0.9);
      }
    }
    // preview of where the visualizer goes (not part of the frame sent to the server)
    const pctx = fcv.getContext('2d');
    D.frameBlobPending = true;
    D.frameClean = pctx.getImageData(0, 0, W, H);
    if ($('#vViz').value !== 'none') {
      const vh = H * (H > W ? 0.16 : 0.2), vy = H - vh - H * (H > W ? 0.07 : 0.05);
      pctx.fillStyle = hexA($('#vVizColor').value, 0.35);
      for (let i = 0; i < 60; i++) { const bh = vh * (0.2 + 0.8 * Math.abs(Math.sin(i * 0.7) * Math.cos(i * 0.23))); pctx.fillRect(i * W / 60 + 2, vy + vh - bh, W / 60 - 4, bh); }
    }
  }
  ['#vShape', '#vViz', '#vVizColor', '#vText'].forEach(s => $(s).addEventListener('input', renderFrame));
  function cleanFrameBlob() {
    const t = document.createElement('canvas'); t.width = fcv.width; t.height = fcv.height;
    t.getContext('2d').putImageData(D.frameClean, 0, 0);
    return new Promise(r => t.toBlob(r, 'image/png'));
  }

  // ------------------------------------------------------------------ create delivery
  $('#dlGo').onclick = async () => {
    if (!D.src) return toast('Pick the audio first (step 1)');
    const d = details(); if (!d.title && !d.client) return toast('Give it a title or client name (step 2)');
    const { a, b } = trim();
    const opts = {
      ...d, start: a, end: b, fadeIn: +$('#dlFadeIn').value || 0, fadeOut: +$('#dlFadeOut').value || 0,
      loud: $('#dlLoud').value, tag: $('#dlTag').checked,
      outputs: { mp3: $('#outMp3').checked, m4a: $('#outM4a').checked, wav: $('#outWav').checked, mp4: $('#outMp4').checked, cover: $('#outCover').checked },
      video: { shape: $('#vShape').value, motion: $('#vMotion').value, viz: $('#vViz').value, color: $('#vVizColor').value,
        range: $('#vRange').value, from: +$('#vFrom').value || 0, len: +$('#vLen').value || 30, fade: $('#vFade').checked },
    };
    const fd = new FormData();
    fd.append('audio', D.src.blob, D.src.filename);
    fd.append('opts', JSON.stringify(opts));
    fd.append('cover', await new Promise(r => cv.toBlob(r, 'image/png')), 'cover.png');
    fd.append('frame', await cleanFrameBlob(), 'frame.png');
    $('#dlGo').disabled = true; $('#dlJob').innerHTML = '<div class="dim">Uploading…</div>';
    const r = await fetch('/api/deliveries', { method: 'POST', body: fd });
    $('#dlGo').disabled = false;
    if (!r.ok) { $('#dlJob').innerHTML = `<div class="err">Couldn't start: ${esc((await r.json()).detail || r.status)}</div>`; return; }
    poll((await r.json()).id);
  };
  async function poll(id) {
    const j = await (await fetch(`/api/deliveries/${id}`)).json();
    if (j.status === 'done') { $('#dlJob').innerHTML = jobHtml(j, true); history(); return; }
    if (j.status === 'error') { $('#dlJob').innerHTML = `<div class="err">Something went wrong: ${esc(j.error)}</div>`; history(); return; }
    $('#dlJob').innerHTML = `<div>${esc(j.step || 'Working')}… ${Math.round(j.progress || 0)}%</div><div class="bar"><div style="width:${j.progress || 0}%"></div></div>`;
    setTimeout(() => poll(id), 1500);
  }
  const furl = (j, f) => `/api/deliveries/${j.id}/file/${encodeURIComponent(f)}`;
  function jobHtml(j, big) {
    const vid = j.files.find(f => f.endsWith('.mp4')), mp3 = j.files.find(f => f.endsWith('.mp3'));
    return `${big ? '<div class="ok">✓ Ready to send</div>' : ''}
      ${j.zip ? `<a class="btn sm primary" href="${furl(j, j.zip)}" download>⤓ Download everything (.zip)</a>` : ''}
      <div class="row-gap">${j.files.map(f => `<a class="btn xs" href="${furl(j, f)}" download>${esc(f.split('.').pop().toUpperCase())}${f.includes('cover') ? ' cover' : ''}</a>`).join('')}</div>
      ${big && vid ? `<video src="${furl(j, vid)}" controls class="dl-video"></video>` : ''}
      ${big && mp3 && !vid ? `<audio src="${furl(j, mp3)}" controls></audio>` : ''}
      ${big && j.notes?.length ? `<div class="small dim">${esc(j.notes.join(' · '))}</div>` : ''}`;
  }
  async function history() {
    const list = await (await fetch('/api/deliveries')).json();
    $('#dlHistory').innerHTML = list.map(j => `
      <div class="hrow" data-id="${j.id}">
        <div><b>${esc(j.title || 'Untitled')}</b> <span class="dim">${esc(j.client || '')}</span>
          <span class="small dim">${new Date(j.created * 1000).toLocaleDateString()}</span>
          ${j.status === 'error' ? '<span class="err small">failed</span>' : j.status !== 'done' ? `<span class="small">${esc(j.step)}</span>` : ''}</div>
        ${j.status === 'done' ? jobHtml(j, false) : ''}
        <button class="btn xs ghost" data-del="${j.id}">✕</button>
      </div>`).join('') || '<div class="dim">Nothing delivered yet.</div>';
  }
  $('#dlHistory').addEventListener('click', async e => {
    const id = e.target.dataset.del; if (!id || !confirm('Delete this delivery and its files?')) return;
    await fetch(`/api/deliveries/${id}`, { method: 'DELETE' }); history();
  });

  // used by the assistant
  async function prepare({ track_id, title, client, event }) {
    const t = trackById(track_id); if (!t) return;
    if (title) $('#dlTitle').value = title; if (client) $('#dlClient').value = client; if (event) $('#dlEvent').value = event;
    const blob = await (await fetch(fileUrl(t, 'mix.wav'))).blob();
    await setSource(blob, 'mix.wav', t.title);
  }

  renderControls(); renderCover(); history(); loadArtist();
  window.addEventListener('resize', () => drawWaveSel());
  return { fromBuffer, fromBlob, prepare };
})();
