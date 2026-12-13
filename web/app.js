// App shell: tabs, library, uploads, polling, shared track state.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const State = { tracks: [], listeners: [] };

function onTracks(fn) { State.listeners.push(fn); }
function trackById(id) { return State.tracks.find(t => t.id === id); }
function readyTracks() { return State.tracks.filter(t => t.status === 'done'); }
function fileUrl(t, path) { return `/api/tracks/${t.id}/file/${path}`; }
function stemUrl(t, stem) { return stem === 'mix' ? fileUrl(t, 'mix.wav') : fileUrl(t, t.stems[stem]); }
function stemNames(t) { return Object.keys(t.stems || {}); }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

function toast(msg, ms = 2600) {
  const el = $('#toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('show'), ms);
}

// ---- tabs
function showView(name) {
  $$('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.view === name));
  $$('.view').forEach(v => v.classList.toggle('active', v.id === `view-${name}`));
  if (AC.state === 'suspended') AC.resume();
  window.dispatchEvent(new Event('resize'));
}
$$('.tabs button').forEach(b => b.addEventListener('click', () => showView(b.dataset.view)));

// ---- health
async function checkHealth() {
  try {
    const h = await (await fetch('/api/health')).json();
    const bits = [`<span class="chip">${h.device === 'cuda' ? 'GPU' : 'CPU'}</span>`];
    if (!h.ffmpeg) bits.push('<span class="chip warn">ffmpeg missing</span>');
    if (!h.rubberband) bits.push('<span class="chip dim" title="Install Rubber Band for cleaner tempo/key matching">basic stretch</span>');
    if (!h.basic_pitch) bits.push('<span class="chip dim">simple MIDI</span>');
    if (h.queue) bits.push(`<span class="chip">${h.queue} queued</span>`);
    $('#health').innerHTML = bits.join('');
  } catch { $('#health').innerHTML = '<span class="chip warn">server offline</span>'; }
}

// ---- uploads
async function uploadFiles(files) {
  const stemSet = $('#stemSet').value;
  for (const f of files) {
    const fd = new FormData();
    fd.append('file', f); fd.append('stem_set', stemSet);
    toast(`Uploading ${f.name}…`);
    const r = await fetch('/api/tracks', { method: 'POST', body: fd });
    if (!r.ok) { toast(`Upload failed: ${(await r.json()).detail || r.status}`, 5000); continue; }
  }
  refresh();
}
const dz = $('#dropzone');
['dragenter', 'dragover'].forEach(e => dz.addEventListener(e, ev => { ev.preventDefault(); dz.classList.add('over'); }));
['dragleave', 'drop'].forEach(e => dz.addEventListener(e, ev => { ev.preventDefault(); dz.classList.remove('over'); }));
dz.addEventListener('drop', ev => uploadFiles([...ev.dataTransfer.files]));
$('#fileInput').addEventListener('change', ev => { uploadFiles([...ev.target.files]); ev.target.value = ''; });

// ---- library list
const STATUS_TEXT = {
  queued: 'Waiting in line', converting: 'Preparing audio', separating: 'Splitting stems',
  analyzing: 'Finding key, tempo & chords', midi: 'Transcribing MIDI', done: 'Ready', error: 'Error',
};
function renderLibrary() {
  const q = $('#libSearch').value.toLowerCase();
  const sort = $('#libSort').value;
  const camN = t => { const c = t.analysis?.camelot || '99Z'; return parseInt(c) * 2 + (c.endsWith('B') ? 1 : 0); };
  const list = State.tracks.filter(t => !q || t.title.toLowerCase().includes(q)).slice().sort((a, b) =>
    sort === 'title' ? a.title.localeCompare(b.title) : sort === 'bpm' ? (a.analysis?.bpm || 999) - (b.analysis?.bpm || 999)
      : sort === 'key' ? camN(a) - camN(b) : 0);
  if (!list.length) {
    $('#trackList').innerHTML = `<div class="empty">${State.tracks.length ? 'No matches.' : 'No tracks yet — drop a song above to split it.'}</div>`;
    return;
  }
  $('#trackList').innerHTML = list.map(t => {
    const a = t.analysis || {};
    const busy = !['done', 'error'].includes(t.status);
    const stems = stemNames(t).map(s => `<span class="dot" style="background:${STEM_COLORS[s]}" title="${s}"></span>`).join('');
    return `<div class="track-card ${t.status}" data-id="${t.id}">
      <div class="tc-main">
        <input class="tc-title" value="${esc(t.title)}" data-act="rename">
        <div class="tc-meta">
          ${a.bpm ? `<span class="badge">${a.bpm.toFixed(1)} BPM</span>` : ''}
          ${a.key ? `<span class="badge">${esc(a.key)}</span><span class="badge cam">${esc(a.camelot)}</span>` : ''}
          ${a.duration ? `<span class="badge dim">${fmtTime(a.duration)}</span>` : ''}
          ${typeof a.gain_db === 'number' ? `<span class="badge dim" title="Measured ${a.lufs} LUFS — played ${a.gain_db > 0 ? 'louder' : 'quieter'} by ${Math.abs(a.gain_db)} dB to match other tracks">${a.gain_db > 0 ? '+' : ''}${a.gain_db} dB</span>` : ''}
          <span class="stem-dots">${stems}</span>
          <span class="status">${STATUS_TEXT[t.status] || t.status}${busy && t.status === 'separating' ? ` · ${Math.round(t.progress || 0)}%` : ''}</span>
        </div>
        ${busy ? `<div class="bar"><div style="width:${t.status === 'separating' ? t.progress || 0 : t.status === 'queued' ? 0 : 100}%" class="${t.status === 'separating' ? '' : 'indet'}"></div></div>` : ''}
        ${t.status === 'error' ? `<div class="err">${esc(t.error || '')}</div>` : ''}
      </div>
      <div class="tc-actions">
        ${t.status === 'done' ? `
          <button class="btn sm" data-act="stems">Stems</button>
          <button class="btn sm" data-act="remix">+ Remix</button>
          <button class="btn sm" data-act="deckA">Deck A</button>
          <button class="btn sm" data-act="deckB">Deck B</button>
          <button class="btn sm" data-act="deliver">Deliver</button>
          <button class="btn sm" data-act="set" title="Add to the current set list">+ Set</button>` : ''}
        ${t.status === 'error' ? `<button class="btn sm" data-act="retry">Retry</button>` : ''}
        <button class="btn sm ghost" data-act="delete" title="Delete">✕</button>
      </div>
    </div>`;
  }).join('');
}
$('#libSearch').addEventListener('input', renderLibrary);
$('#libSort').addEventListener('change', renderLibrary);
$('#trackList').addEventListener('click', async ev => {
  const btn = ev.target.closest('[data-act]'); if (!btn) return;
  const id = btn.closest('.track-card').dataset.id, t = trackById(id), act = btn.dataset.act;
  if (act === 'stems') { showView('stems'); window.Stems?.open(id); }
  if (act === 'remix') { showView('remix'); window.Remix?.addTrack(id); }
  if (act === 'set') window.Setlists?.add(id);
  if (act === 'deliver') { showView('deliver'); window.Deliver?.prepare({ track_id: id }); }
  if (act === 'deckA' || act === 'deckB') { showView('dj'); window.DJ?.load(act === 'deckA' ? 0 : 1, id); }
  if (act === 'retry') { await fetch(`/api/tracks/${id}/retry`, { method: 'POST' }); refresh(); }
  if (act === 'delete' && confirm(`Delete "${t.title}" and all its stems?`)) {
    await fetch(`/api/tracks/${id}`, { method: 'DELETE' }); refresh();
  }
});
$('#trackList').addEventListener('change', async ev => {
  if (ev.target.dataset.act !== 'rename') return;
  const id = ev.target.closest('.track-card').dataset.id;
  await fetch(`/api/tracks/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: ev.target.value }) });
  refresh();
});

// fill a <select> with ready tracks, keeping the current choice
function fillTrackSelect(sel, placeholder = 'Choose a track…') {
  const cur = sel.value;
  sel.innerHTML = `<option value="">${placeholder}</option>` +
    readyTracks().map(t => `<option value="${t.id}">${esc(t.title)}${t.analysis ? ` — ${t.analysis.bpm.toFixed(0)} BPM ${t.analysis.key}` : ''}</option>`).join('');
  if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
}

// ---- polling
let _sig = '';
async function refresh() {
  try {
    State.tracks = await (await fetch('/api/tracks')).json();
  } catch { return; }
  const sig = JSON.stringify(State.tracks.map(t => [t.id, t.status, t.progress, t.title, t.analysis?.bpm]));
  if (sig !== _sig) {
    _sig = sig;
    renderLibrary();
    State.listeners.forEach(fn => fn());
  }
}
function loop() {
  const busy = State.tracks.some(t => !['done', 'error'].includes(t.status));
  refresh(); checkHealth();
  setTimeout(loop, busy ? 1500 : 6000);
}
$('#master').addEventListener('input', e => { MASTER.gain.value = +e.target.value; });
fetch('/api/settings').then(r => r.json()).then(st => setLevelMatch(st.level_match !== false)).catch(() => {});
loop();
