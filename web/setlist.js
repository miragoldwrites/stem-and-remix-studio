// Set lists + Auto-DJ: build an ordered list of tracks for an event, smart-order it for smooth key/tempo
// transitions, and let Stem & Remix Studio mix through it automatically on the two decks.
window.Setlists = (() => {
  const L = { lists: [], cur: null, auto: { on: false, idx: 0, transition: false, loading: false } };
  const api = (url, method = 'GET', body) => fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }).then(r => r.json());

  async function load(selectId) {
    L.lists = await api('/api/setlists');
    const want = selectId || (() => { try { return localStorage.getItem('stemstudio-setlist'); } catch { return null; } })();
    L.cur = L.lists.find(s => s.id === want) || L.lists[0] || null;
    render();
  }
  let _saveT;
  function save() {
    if (!L.cur) return;
    clearTimeout(_saveT);
    _saveT = setTimeout(() => api(`/api/setlists/${L.cur.id}`, 'PUT', { name: L.cur.name, tracks: L.cur.tracks, notes: L.cur.notes || '' }), 300);
  }
  async function create(name) {
    const s = await api('/api/setlists', 'POST', { name: name || 'New set' });
    L.lists.unshift(s); L.cur = s; remember(); render(); return s;
  }
  function remember() { try { localStorage.setItem('stemstudio-setlist', L.cur?.id || ''); } catch {} }

  async function add(trackId) {
    if (!L.cur) await create(prompt('Name the new set list:', 'Wedding set') || 'New set');
    if (L.cur.tracks.includes(trackId)) return toast('Already in the set list');
    L.cur.tracks.push(trackId); save(); render();
    toast(`Added to “${L.cur.name}” (${L.cur.tracks.length} tracks)`);
  }

  // ---- smart order: keep the first track, then always pick the easiest next mix (key first, then tempo)
  function cost(a, b) {
    const A = trackById(a)?.analysis, B = trackById(b)?.analysis;
    if (!A || !B) return 99;
    const k = { perfect: 0, good: 1, clash: 3 }[camelotCompatible(A.camelot, B.camelot)] ?? 2;
    const tempo = Math.abs(tempoRate(B.bpm, A.bpm) - 1) * 100;
    return k * 2 + tempo / 2 + (B.bpm < A.bpm - 8 ? 1 : 0);   // small nudge to keep energy rising
  }
  function smartOrder() {
    const t = L.cur?.tracks || []; if (t.length < 3) return toast('Add a few more tracks first');
    const rest = t.slice(1), out = [t[0]];
    while (rest.length) {
      let best = 0;
      rest.forEach((id, i) => { if (cost(out[out.length - 1], id) < cost(out[out.length - 1], rest[best])) best = i; });
      out.push(rest.splice(best, 1)[0]);
    }
    L.cur.tracks = out; save(); render(); toast('Reordered for smooth key and tempo changes');
  }

  // ---- UI
  function render() {
    const sel = $('#slPick');
    sel.innerHTML = L.lists.length ? L.lists.map(s => `<option value="${s.id}" ${s.id === L.cur?.id ? 'selected' : ''}>${esc(s.name)} (${s.tracks.length})</option>`).join('') : '<option value="">No set lists yet</option>';
    fillTrackSelect($('#slAddTrack'), 'Add a track…');
    const ids = L.cur?.tracks || [];
    let total = 0;
    $('#slList').innerHTML = ids.length ? ids.map((id, i) => {
      const t = trackById(id), a = t?.analysis || {};
      total += a.duration || 0;
      const prev = i ? trackById(ids[i - 1])?.analysis : null;
      const c = prev ? camelotCompatible(prev.camelot, a.camelot) : null;
      const tempo = prev && a.bpm ? (tempoRate(a.bpm, prev.bpm) - 1) * 100 : 0;
      const playing = L.auto.on && i === L.auto.idx, next = L.auto.on && i === L.auto.idx + 1;
      return `<div class="sl-row ${playing ? 'now' : ''} ${next ? 'next' : ''}" data-i="${i}">
        <span class="sl-n mono">${i + 1}</span>
        <span class="sl-t"><b>${esc(t?.title || '(missing track)')}</b> ${playing ? '<span class="chip">playing</span>' : next ? '<span class="chip">next</span>' : ''}</span>
        <span class="mono small">${a.bpm ? a.bpm.toFixed(0) : '--'} BPM</span>
        <span class="badge cam">${esc(a.camelot || '?')}</span>
        <span class="sl-fit ${prev ? (c === 'clash' || Math.abs(tempo) > 10 ? 'clash' : Math.abs(tempo) > 6 ? 'warnish' : c) : ''}" title="${prev ? `From the previous track: key ${c === 'clash' ? 'clashes' : c === 'perfect' ? 'is the same' : 'is compatible'}, tempo ${tempo >= 0 ? '+' : ''}${tempo.toFixed(1)}%` : 'First track'}">${prev ? (c === 'clash' ? '●' : '●') + ` ${tempo >= 0 ? '+' : ''}${tempo.toFixed(0)}%` : ''}</span>
        <span class="mono small dim">${fmtTime(a.duration || 0)}</span>
        <span class="sl-btns"><button class="btn xs" data-a="up">↑</button><button class="btn xs" data-a="down">↓</button>
        <button class="btn xs" data-a="load" title="Load on the idle deck">▸ Deck</button><button class="btn xs ghost" data-a="rm">✕</button></span>
      </div>`;
    }).join('') : '<div class="empty small">Add tracks here, or press <b>+ Set</b> on any track in the Library.</div>';
    $('#slTotal').textContent = ids.length ? `${ids.length} tracks · ${fmtTime(total)}` : '';
    $('#slAuto').textContent = L.auto.on ? '■ Stop Auto-DJ' : '▶ Start Auto-DJ';
    $('#slAuto').classList.toggle('on', L.auto.on);
  }
  $('#slPick').onchange = e => { L.cur = L.lists.find(s => s.id === e.target.value) || null; remember(); render(); };
  $('#slNew').onclick = async () => { const n = prompt('Name the new set list:', 'Wedding set'); if (n) create(n); };
  $('#slRename').onclick = () => { if (!L.cur) return; const n = prompt('Rename set list:', L.cur.name); if (n) { L.cur.name = n; save(); render(); } };
  $('#slDelete').onclick = async () => {
    if (!L.cur || !confirm(`Delete set list “${L.cur.name}”? (The songs stay in your library.)`)) return;
    await api(`/api/setlists/${L.cur.id}`, 'DELETE'); L.cur = null; load();
  };
  $('#slAdd').onclick = () => $('#slAddTrack').value ? add($('#slAddTrack').value) : toast('Pick a track');
  $('#slSmart').onclick = smartOrder;
  $('#slList').addEventListener('click', e => {
    const a = e.target.dataset.a; if (!a) return;
    const i = +e.target.closest('.sl-row').dataset.i, t = L.cur.tracks;
    if (a === 'up' && i > 0) [t[i - 1], t[i]] = [t[i], t[i - 1]];
    if (a === 'down' && i < t.length - 1) [t[i + 1], t[i]] = [t[i], t[i + 1]];
    if (a === 'rm') t.splice(i, 1);
    if (a === 'load') { const m = DJ.master(), idle = m ? 1 - DJ.decks().indexOf(m) : 0; DJ.load(idle, t[i]); toast(`Loaded on deck ${'AB'[idle]}`); return; }
    save(); render();
  });
  onTracks(render);

  // ---- Auto-DJ
  const A = L.auto;
  function status(s) { $('#slStatus').textContent = s; }
  async function startAuto() {
    const ids = (L.cur?.tracks || []).filter(id => trackById(id)?.status === 'done');
    if (ids.length < 2) return toast('Auto-DJ needs a set list with at least 2 ready tracks');
    AC.resume();
    A.on = true; A.transition = false;
    const decks = DJ.decks(), m = DJ.master();
    if (m && L.cur.tracks[A.idx] === m.track?.id) {
      // already playing the current set track — just continue from here
    } else {
      const startAt = Math.max(0, L.cur.tracks.indexOf(m?.track?.id));
      A.idx = m && startAt >= 0 && L.cur.tracks.includes(m?.track?.id) ? startAt : 0;
      if (!m || !L.cur.tracks.includes(m.track?.id)) {
        decks.forEach(d => d.pause());
        await DJ.load(0, L.cur.tracks[A.idx]);
        decks[0].anchorPos = decks[0].cue; DJ.xfader01(0); decks[0].setFader01(1); decks[1].setFader01(1);
        decks[0].play();
      }
    }
    render(); status('Auto-DJ is mixing your set list');
  }
  function stopAuto() { A.on = false; A.transition = false; render(); status('Auto-DJ stopped — you have the decks'); }
  $('#slAuto').onclick = () => A.on ? stopAuto() : startAuto();

  setInterval(async () => {
    if (!A.on || !L.cur) return;
    const decks = DJ.decks(), ids = L.cur.tracks;
    const cur = decks.find(d => d.track?.id === ids[A.idx] && d.playing) || DJ.master();
    if (!cur) return;
    const other = decks[1 - decks.indexOf(cur)];
    const nextId = ids[A.idx + 1];
    if (A.transition) {
      if (!DJ.isMixing()) {        // crossfade finished
        cur.pause(); A.idx++; A.transition = false; render();
      }
      return;
    }
    const remaining = (cur.duration - cur.pos()) / cur.rate;
    if (!nextId) {
      status(`Last track — ${fmtTime(remaining)} left`);
      if (!cur.playing || remaining < 0.3) stopAuto();
      return;
    }
    if (other.track?.id !== nextId && !A.loading) {
      A.loading = true; other.pause();
      try { await DJ.load(other.idx, nextId); other.anchorPos = other.cue; } finally { A.loading = false; }
      return;
    }
    const bars = +$('#slBars').value, mixSecs = bars * 4 * 60 / (cur.effBpm || 120);
    status(`Next: ${trackById(nextId)?.title} — mixing in ${fmtTime(Math.max(0, remaining - mixSecs))}`);
    if (remaining <= mixSecs + 0.4 && other.track?.id === nextId && !A.loading) {
      A.transition = true;
      if ($('#slKey').checked) other.matchKey(cur);
      other.anchorPos = other.cue;
      other.play();
      setTimeout(() => { other.sync(cur); }, 80);
      DJ.mixTo(other.idx, bars);
      status(`Mixing into ${trackById(nextId)?.title}…`);
    }
  }, 250);

  load();
  return { add, current: () => L.cur, lists: () => L.lists, reload: load };
})();
