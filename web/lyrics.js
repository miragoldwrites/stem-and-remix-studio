// Lyrics: AI transcript of the vocal with word timings. Follow along, jump by clicking words, select words to
// mark them for the clean edit or turn them into a sampler pad, fix misheard words, download .txt / synced .lrc.
(() => {
  const Y = { tid: null, lyrics: null, sel: null, nowKey: null, open: false, busy: false };
  const box = $('#lyText');
  const flat = () => (Y.lyrics?.lines || []).flatMap((ln, li) => ln.words.map((w, wi) => ({ ...w, li, wi })));

  async function loadFor(t) {
    Y.tid = t?.id || null; Y.lyrics = null; Y.sel = null; renderSel();
    if (!t) { render(); return; }
    if (!t.stems?.vocals) { status('This track has no vocal stem.'); render(); return; }
    try {
      const r = await fetch(`/api/tracks/${t.id}/lyrics`);
      const d = r.ok ? await r.json() : null;
      Y.lyrics = d?.lines ? d : null;
    } catch { Y.lyrics = null; }
    status(Y.lyrics ? (Y.lyrics.edited ? 'Lyrics (with your corrections).' : 'AI transcript — double-click any word to fix it.') : '');
    render();
  }
  function status(s, err) { $('#lyStatus').innerHTML = err ? `<span class="err">${esc(s)}</span>` : esc(s); }

  function render() {
    $('#lyMake').textContent = Y.lyrics ? 'Re-transcribe' : 'Transcribe lyrics (AI)';
    if (!Y.lyrics) {
      box.innerHTML = Y.tid ? '<div class="dim">No lyrics yet. Press <b>Transcribe lyrics (AI)</b> — a free speech AI listens to the vocal on this computer (first time: one ~500 MB download, then a minute or two per song).</div>' : '';
      return;
    }
    const cleaned = window.Stems?.cleanRegions?.() || [];
    box.innerHTML = Y.lyrics.lines.map((ln, li) => `<div class="ly-line" data-li="${li}">${ln.words.map((w, wi) => {
      const c = cleaned.some(r => w.s < r.end && w.e > r.start);
      return `<span class="ly-w ${w.x ? 'x' : ''} ${c ? 'cleaned' : ''}" data-li="${li}" data-wi="${wi}" title="${fmtTime(w.s)}">${esc(w.w)}</span>`;
    }).join(' ')}</div>`).join('') || '<div class="dim">No words were heard in the vocal.</div>';
    paintSel();
  }

  // ---- selection (drag across words, or shift-click)
  const wordAt = el => el?.classList?.contains('ly-w') ? { li: +el.dataset.li, wi: +el.dataset.wi } : null;
  const key = p => p.li * 10000 + p.wi;
  let down = null, moved = false;
  box.addEventListener('pointerdown', e => {
    const p = wordAt(e.target); if (!p) return;
    if (e.shiftKey && Y.sel) { Y.sel.b = p; moved = true; paintSel(); renderSel(); return; }
    down = p; moved = false; Y.sel = { a: p, b: p }; paintSel();
  });
  box.addEventListener('pointerover', e => {
    if (!down) return; const p = wordAt(e.target); if (!p) return;
    if (key(p) !== key(down)) moved = true;
    Y.sel.b = p; paintSel();
  });
  window.addEventListener('pointerup', () => {
    if (!down) return;
    const p = down; down = null;
    if (!moved) { Y.sel = null; paintSel(); renderSel(); const w = Y.lyrics.lines[p.li].words[p.wi]; window.Stems.playFrom(Math.max(0, w.s - 0.25)); return; }
    renderSel();
  });
  function range() {
    if (!Y.sel) return null;
    const [a, b] = [Y.sel.a, Y.sel.b].sort((x, y) => key(x) - key(y));
    const ws = flat().filter(w => key(w) >= key(a) && key(w) <= key(b));
    return ws.length ? { ws, s: ws[0].s, e: ws[ws.length - 1].e, text: ws.map(w => w.w).join(' ') } : null;
  }
  function paintSel() {
    const r = range(), ks = new Set(r ? r.ws.map(key) : []);
    $$('.ly-w', box).forEach(el => el.classList.toggle('sel', ks.has(key(wordAt(el)))));
  }
  function renderSel() {
    const r = range();
    $('#lySel').style.display = r && (r.ws.length > 1 || moved) ? 'flex' : 'none';
    if (r) $('#lySelText').textContent = r.text;
  }
  $('#lySel').addEventListener('click', async e => {
    const a = e.target.dataset.ly, r = range(); if (!a) return;
    if (a === 'clear' || !r) { Y.sel = null; paintSel(); renderSel(); return; }
    if (a === 'play') window.Stems.playFrom(Math.max(0, r.s - 0.1), r.e + 0.15);
    if (a === 'clean') {
      window.Stems.addCleanRegions(r.ws.map(w => ({ start: +(w.s - 0.05).toFixed(3), end: +(w.e + 0.05).toFixed(3), mode: window.Stems.cleanMode(), word: w.w })));
      toast(`Marked ${r.ws.length} word${r.ws.length > 1 ? 's' : ''} for the clean edit`); Y.sel = null; render(); renderSel();
    }
    if (a === 'pad') {
      const st = window.Sampler?.settings(), pads = st?.pads || [];
      let pad = pads.findIndex(x => !x); if (pad < 0) pad = 15;
      const name = r.text.length > 28 ? r.text.slice(0, 27) + '…' : r.text;
      const res = await fetch(`/api/tracks/${Y.tid}/clip-to-sample`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ start: Math.max(0, r.s - 0.05), end: r.e + 0.12, stem: 'vocals', name, pad }) });
      const d = await res.json();
      if (!res.ok) return toast(d.detail || 'Could not make the pad', 5000);
      await window.Sampler?.reload();
      toast(`“${name}” is on pad ${pad + 1} (key ${'QWERTYUIASDFGHJK'[pad]})`, 4000);
    }
  });

  // ---- fix a misheard word
  box.addEventListener('dblclick', async e => {
    const p = wordAt(e.target); if (!p) return;
    const w = Y.lyrics.lines[p.li].words[p.wi];
    const v = prompt('Correct this word (leave empty to delete it):', w.w);
    if (v == null) return;
    if (v.trim()) w.w = v.trim(); else Y.lyrics.lines[p.li].words.splice(p.wi, 1);
    const r = await fetch(`/api/tracks/${Y.tid}/lyrics`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Y.lyrics) });
    if (r.ok) { Y.lyrics = await r.json(); render(); status('Saved your correction.'); }
  });

  // ---- transcribe
  $('#lyMake').onclick = async () => {
    if (!Y.tid || Y.busy) return;
    if (Y.lyrics?.edited && !confirm('Re-transcribing replaces your corrections. Continue?')) return;
    Y.busy = true; $('#lyMake').disabled = true;
    status('Listening to the vocal and writing down the words… (first time also downloads the free speech model, ~500 MB)');
    try {
      const r = await fetch(`/api/tracks/${Y.tid}/lyrics`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok) throw new Error(d.detail || r.status);
      Y.lyrics = d; render();
      const n = d.lines.reduce((a, l) => a + l.words.length, 0), x = d.lines.reduce((a, l) => a + l.words.filter(w => w.x).length, 0);
      status(`${n} words transcribed${x ? ` — ${x} explicit word${x > 1 ? 's' : ''} shown in red` : ''}. Double-click any word the AI got wrong.`);
    } catch (e) { status(`Couldn't transcribe: ${e.message}`, true); }
    Y.busy = false; $('#lyMake').disabled = false;
  };

  // ---- downloads
  function dl(text, ext) {
    const t = window.Stems.current();
    downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), `${t?.title || 'lyrics'}.${ext}`);
  }
  $('#lyTxt').onclick = () => Y.lyrics ? dl(Y.lyrics.lines.map(l => l.words.map(w => w.w).join(' ')).join('\n'), 'txt') : toast('Transcribe first');
  $('#lyLrc').onclick = () => {
    if (!Y.lyrics) return toast('Transcribe first');
    const t = window.Stems.current();
    const stamp = s => `[${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(2).padStart(5, '0')}]`;
    dl([`[ti:${t?.title || ''}]`, ...Y.lyrics.lines.map(l => stamp(l.s) + l.words.map(w => w.w).join(' '))].join('\n'), 'lrc');
  };

  // ---- open/close + follow along
  $('#lyricsToggle').onclick = () => {
    Y.open = !Y.open; $('#lyricsToggle').classList.toggle('on', Y.open); $('#lyricsPanel').style.display = Y.open ? '' : 'none';
    if (Y.open) loadFor(window.Stems.current());
  };
  (function tick() {
    const t = window.Stems?.current();
    if (Y.open && (t?.id || null) !== Y.tid) loadFor(t);
    if (Y.open && Y.lyrics && window.Stems.playing()) {
      const p = window.Stems.pos(), w = flat().find(x => p >= x.s - 0.03 && p < x.e + 0.08);
      const k = w ? key(w) : null;
      if (k !== Y.nowKey) {
        Y.nowKey = k;
        $$('.ly-w.now', box).forEach(el => el.classList.remove('now'));
        $$('.ly-line.cur', box).forEach(el => el.classList.remove('cur'));
        if (w) {
          const el = box.querySelector(`.ly-w[data-li="${w.li}"][data-wi="${w.wi}"]`);
          el?.classList.add('now'); el?.parentElement.classList.add('cur');
          const line = el?.parentElement; if (line) { const top = line.offsetTop - box.offsetTop - box.clientHeight / 3; if (Math.abs(box.scrollTop - top) > 40) box.scrollTo({ top, behavior: 'smooth' }); }
        }
      }
    }
    requestAnimationFrame(tick);
  })();
  window.addEventListener('samples-changed', () => {});
})();
