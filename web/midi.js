// DJ controller support (Web MIDI): Pioneer DDJ-1000SRT preset, MIDI Learn, monitor, LED feedback, audio output routing.
window.MIDI = (() => {
  const ROLLS = [0.25, 0.5, 1, 2, 4, 8, 16, 32];
  const M = { access: null, mapping: [], lookup: new Map(), learn: null, shift: [false, false], msb: {}, log: [], cfg: { mode: 'stereo', jog: 1, output: '', invertTempo: false }, leds: {} };
  const dj = () => window.DJ;
  const deck = i => dj()?.deck(i);
  const hwMode = () => OUTPUT.mode === 'hardware';

  // ------------------------------------------------------------------ actions
  // kind: btn (press/release), abs (0..1, 7 or 14 bit), rel64 (center 64), rel2c (1..63 up, 65..127 down)
  const A = {};
  const def = (id, label, kind, fn, opt = {}) => { A[id] = { id, label, kind, fn, ...opt }; };
  def('play', 'Play / pause', 'btn', (d, on) => on && deck(d)?.toggle());
  def('cue', 'Cue', 'btn', (d, on) => on && deck(d)?.cuePress());
  def('sync', 'Sync', 'btn', (d, on) => on && deck(d)?.sync(deck(1 - d)));
  def('keylock', 'Keylock (master tempo)', 'btn', (d, on) => on && deck(d)?.toggleKeylock());
  def('shift', 'Shift', 'btn', (d, on) => { M.shift[d] = on; });
  def('jog_touch', 'Jog top touch (scratch)', 'btn', (d, on) => deck(d)?.jogTouch(on));
  def('jog', 'Jog wheel turn', 'rel64', (d, v) => deck(d)?.jog(v, M.cfg.jog));
  def('tempo', 'Tempo slider', 'abs', (d, v) => deck(d)?.setTempo01(M.cfg.invertTempo ? 1 - v : v));
  for (let i = 0; i < 8; i++) {
    def(`hot${i + 1}`, `Hot cue ${i + 1}`, 'btn', (d, on) => on && deck(d)?.hotCue(i, M.shift[d], false), { group: 'pads' });
    def(`hotclr${i + 1}`, `Delete hot cue ${i + 1} (shift)`, 'btn', (d, on) => on && deck(d)?.hotCue(i, true, false), { group: 'pads' });
    def(`roll${i + 1}`, `Roll ${ROLLS[i] < 1 ? '1/' + 1 / ROLLS[i] : ROLLS[i]} beat`, 'btn', (d, on) => { const k = deck(d); if (!k?.track) return; if (on) k.setLoop(ROLLS[i]); else if (k.loop?.beats === ROLLS[i]) k.setLoop(null); }, { group: 'pads' });
    def(`samp${i + 1}`, `Sampler pad ${i + 1}`, 'btn', (d, on) => window.Sampler?.trigger(d * 8 + i, !on), { group: 'pads' });
  }
  def('loop_auto', 'Auto loop (4 beats)', 'btn', (d, on) => on && deck(d)?.track && deck(d).setLoop(4));
  def('loop_half', 'Loop ½', 'btn', (d, on) => on && deck(d)?.track && deck(d).loopScale(0.5));
  def('loop_double', 'Loop ×2', 'btn', (d, on) => on && deck(d)?.track && deck(d).loopScale(2));
  def('loop_exit', 'Loop exit', 'btn', (d, on) => on && deck(d)?.setLoop(null));
  def('fx_on', 'FX on/off', 'btn', (d, on) => on && deck(d)?.toggleFx());
  def('fx_wet', 'FX amount', 'abs', (d, v) => deck(d)?.setFxWet01(v));
  def('load', 'Load browsed track', 'btn', (d, on) => on && dj()?.loadBrowsed(d));
  def('trim', 'Trim', 'abs', (d, v) => deck(d)?.setTrim01(v), { mixer: true });
  def('eq_hi', 'EQ high', 'abs', (d, v) => deck(d)?.setEQ01('high', v), { mixer: true });
  def('eq_mid', 'EQ mid', 'abs', (d, v) => deck(d)?.setEQ01('mid', v), { mixer: true });
  def('eq_low', 'EQ low', 'abs', (d, v) => deck(d)?.setEQ01('low', v), { mixer: true });
  def('filter', 'Filter (Color FX)', 'abs', (d, v) => deck(d)?.setFilter01(v), { mixer: true });
  def('fader', 'Channel fader', 'abs', (d, v) => deck(d)?.setFader01(v), { mixer: true });
  def('pfl', 'Headphone cue', 'btn', (d, on) => on && deck(d)?.toggleCueOut(), { mixer: true });
  def('xfader', 'Crossfader', 'abs', (_, v) => dj()?.xfader01(v), { global: true, mixer: true });
  def('browse', 'Browse knob', 'rel2c', (_, v) => dj()?.browse(v), { global: true });

  // ------------------------------------------------------------------ Pioneer DDJ-1000SRT preset (standard Pioneer DDJ layout)
  function preset() {
    const m = [];
    const add = (a, d, t, ch, num) => m.push({ a, d, t, ch, num });
    for (let n = 0; n < 4; n++) {         // decks 1-4 → A/B (3 → A, 4 → B)
      const d = n % 2;
      [['play', 0x0B], ['cue', 0x0C], ['sync', 0x58], ['keylock', 0x1A], ['shift', 0x3F], ['jog_touch', 0x36], ['pfl', 0x54],
        ['loop_auto', 0x14], ['loop_half', 0x12], ['loop_double', 0x13], ['loop_exit', 0x4D]].forEach(([a, num]) => add(a, d, 'n', n, num));
      [['jog', 0x22], ['jog', 0x21], ['jog', 0x23], ['tempo', 0x00], ['trim', 0x04], ['eq_hi', 0x07], ['eq_mid', 0x0B], ['eq_low', 0x0F], ['fader', 0x13]]
        .forEach(([a, num]) => add(a, d, 'c', n, num));
      const pad = 7 + 2 * n;               // performance pads: ch 8/10/12/14, with SHIFT on the next channel
      for (let i = 0; i < 8; i++) {
        add(`hot${i + 1}`, d, 'n', pad, 0x00 + i);
        add(`roll${i + 1}`, d, 'n', pad, 0x10 + i);
        add(`samp${i + 1}`, d, 'n', pad, 0x30 + i);
        add(`roll${i + 1}`, d, 'n', pad, 0x60 + i);
        add(`hotclr${i + 1}`, d, 'n', pad + 1, 0x00 + i);
      }
      add('filter', d, 'c', 6, 0x17 + n);
      add('load', d, 'n', 6, 0x46 + n);
    }
    add('xfader', null, 'c', 6, 0x1F);
    add('browse', null, 'c', 6, 0x40);
    return m;
  }
  const key = (t, ch, num) => `${t}:${ch}:${num}`;
  function rebuild() {
    M.lookup.clear();
    for (const e of M.mapping) {
      const k = key(e.t, e.ch, e.num);
      if (!M.lookup.has(k)) M.lookup.set(k, []);
      M.lookup.get(k).push(e);
    }
  }

  // ------------------------------------------------------------------ input
  const hex = n => '0x' + n.toString(16).toUpperCase().padStart(2, '0');
  function onMessage(ev) {
    const [st, d1, d2 = 0] = ev.data, type = st & 0xF0, ch = st & 0x0F;
    if (type !== 0x90 && type !== 0x80 && type !== 0xB0) return;
    const t = type === 0xB0 ? 'c' : 'n';
    let num = d1, val = type === 0x80 ? 0 : d2, fine = false;
    if (t === 'c') {
      // 14-bit pairs: MSB on cc, LSB on cc+32
      if (d1 >= 0x20 && d1 < 0x40 && M.lookup.has(key('c', ch, d1 - 0x20)) && A[M.lookup.get(key('c', ch, d1 - 0x20))[0].a]?.kind === 'abs') {
        num = d1 - 0x20; const msb = M.msb[key('c', ch, num)] ?? 0; val = (msb << 7) | d2; fine = true;
      } else if (A[M.lookup.get(key('c', ch, d1))?.[0]?.a]?.kind === 'abs') {
        M.msb[key('c', ch, d1)] = d2; val = d2 << 7;
      }
    }
    if (M.learn) { learned(t, ch, num); return; }
    const hits = M.lookup.get(key(t, ch, num)) || [];
    logMsg(t, ch, d1, d2, hits);
    for (const e of hits) {
      const act = A[e.a]; if (!act) continue;
      if (act.mixer && hwMode()) continue;           // the controller's own mixer handles these
      const d = e.d ?? 0;
      try {
        if (act.kind === 'btn') act.fn(d, val > 0);
        else if (act.kind === 'abs') act.fn(d, fine || t === 'c' ? Math.min(1, val / 16383) : val / 127);
        else if (act.kind === 'rel64') act.fn(d, val - 64);
        else if (act.kind === 'rel2c') act.fn(d, val < 64 ? val : val - 128);
      } catch (err) { console.warn('midi action', e, err); }
    }
  }
  function logMsg(t, ch, d1, d2, hits) {
    if (!$('#midiLog')) return;
    M.log.unshift(`ch${ch + 1} ${t === 'n' ? 'note' : 'cc'} ${hex(d1)} = ${d2}${hits.length ? '  → ' + hits.map(h => `${A[h.a]?.label}${h.d != null ? ' (' + 'AB'[h.d] + ')' : ''}`).join(', ') : ''}`);
    M.log.length = Math.min(M.log.length, 14);
    $('#midiLog').textContent = M.log.join('\n');
  }

  // ------------------------------------------------------------------ learn
  function startLearn(a, d) {
    M.learn = { a, d };
    $$('.mrow').forEach(r => r.classList.toggle('learning', r.dataset.a === a && String(r.dataset.d) === String(d)));
    toast(`Move or press the control for "${A[a].label}${d != null ? ' (deck ' + 'AB'[d] + ')' : ''}" — Esc to cancel`, 4000);
  }
  function learned(t, ch, num) {
    const { a, d } = M.learn; M.learn = null;
    M.mapping = M.mapping.filter(e => !(e.a === a && (e.d ?? null) === (d ?? null)));
    M.mapping = M.mapping.filter(e => key(e.t, e.ch, e.num) !== key(t, ch, num) || A[e.a]?.group === 'pads');
    M.mapping.push({ a, d, t, ch, num });
    rebuild(); save(); renderTable();
    toast(`Mapped ${A[a].label} → ch${ch + 1} ${t === 'n' ? 'note' : 'cc'} ${hex(num)}`);
  }
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && M.learn) { M.learn = null; renderTable(); } });

  // ------------------------------------------------------------------ LEDs
  function led(out, st, num, on) {
    const k = `${st}:${num}`; if (M.leds[k] === on) return;
    M.leds[k] = on; try { out.send([st, num, on ? 0x7F : 0x00]); } catch {}
  }
  setInterval(() => {
    if (!M.access || !dj()) return;
    const outs = [...M.access.outputs.values()].filter(o => /DDJ|Pioneer|AlphaTheta/i.test(o.name || '') || M.access.outputs.size === 1);
    for (const out of outs) for (let i = 0; i < 2; i++) {
      const k = deck(i); if (!k) continue;
      const st = 0x90 + i, pad = 0x90 + 7 + 2 * i;
      led(out, st, 0x0B, k.playing);
      led(out, st, 0x0C, !!k.track && !k.playing);
      led(out, st, 0x1A, k.keylock);
      led(out, st, 0x54, k.cueOn);
      led(out, st, 0x14, !!k.loop);
      for (let p = 0; p < 8; p++) led(out, pad, p, k.hot[p] != null);
    }
  }, 120);

  // ------------------------------------------------------------------ setup + UI
  async function save() {
    await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ midi: { mapping: M.mapping, mode: M.cfg.mode, jog: M.cfg.jog, output: M.cfg.output, invertTempo: M.cfg.invertTempo } }) });
  }
  function status() {
    const ins = M.access ? [...M.access.inputs.values()].map(i => i.name) : [];
    $('#midiStatus').textContent = !navigator.requestMIDIAccess ? 'This browser can\'t use controllers — open Stem & Remix Studio in Chrome or Edge'
      : !M.access ? 'Controller access not allowed — click Allow when Chrome asks about MIDI devices, then reload the page'
      : ins.length ? `Connected: ${ins.join(', ')} · output ${OUTPUT.mode === 'stereo' ? 'stereo' : OUTPUT.mode === 'cue34' ? 'master 1-2 + headphones 3-4' : 'controller mixer'}`
      : 'No controller connected (plug it in — it appears here automatically)';
  }
  async function connect() {
    if (!navigator.requestMIDIAccess) { status(); return; }
    try {
      M.access = await navigator.requestMIDIAccess({ sysex: false });
      const hook = () => { for (const i of M.access.inputs.values()) i.onmidimessage = onMessage; M.leds = {}; status(); };
      M.access.onstatechange = hook; hook();
    } catch (e) { console.warn('MIDI', e); status(); }
  }
  async function outputs() {
    try { return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audiooutput'); } catch { return []; }
  }
  async function renderPanel() {
    const outs = await outputs(), ch = OUTPUT.channels();
    $('#ctlBody').innerHTML = `
      <div class="ctl-grid">
        <div>
          <h4>Audio output</h4>
          <label class="full">Play through <select id="ctlOut"><option value="">System default</option>${outs.filter(o => o.deviceId !== 'default').map(o => `<option value="${o.deviceId}" ${o.deviceId === M.cfg.output ? 'selected' : ''}>${esc(o.label || 'Output')}</option>`).join('')}</select></label>
          <label class="full">Mixing <select id="ctlMode">
            <option value="stereo">Stem & Remix Studio mixes — master on outputs 1-2</option>
            <option value="cue34">Stem & Remix Studio mixes — master 1-2, headphones (🎧 cue) 3-4</option>
            <option value="hardware">Controller mixes — deck A → 1-2, deck B → 3-4 (DDJ-1000SRT hardware mixer)</option></select></label>
          <div class="small dim">This output has <b>${ch}</b> channel${ch === 1 ? '' : 's'}. Headphone cue and controller mixing need 4 or more — choose the DDJ-1000SRT above.
            In "Controller mixes" the DDJ's own faders, EQs, Color FX, Beat FX and headphone cue do the mixing; record your set from the controller's master out.</div>
          <h4>Feel</h4>
          <label>Jog sensitivity <input id="ctlJog" type="range" min="0.25" max="3" step="0.05" value="${M.cfg.jog}"></label>
          <label><input type="checkbox" id="ctlInv" ${M.cfg.invertTempo ? 'checked' : ''}> Reverse tempo slider direction</label>
          <div class="row-gap"><button id="ctlPreset" class="btn xs">Reset to Pioneer DDJ-1000SRT preset</button><button id="ctlClear" class="btn xs ghost">Clear all</button></div>
          <h4>MIDI monitor</h4>
          <pre id="midiLog" class="midilog">Press something on the controller…</pre>
        </div>
        <div>
          <h4>Mapping <span class="dim small">— click <b>Learn</b>, then move/press the control</span></h4>
          <div id="ctlTable" class="mtable"></div>
        </div>
      </div>`;
    $('#ctlMode').value = M.cfg.mode;
    $('#ctlOut').onchange = async e => { M.cfg.output = e.target.value; await OUTPUT.setDevice(M.cfg.output); applyMode(); save(); renderPanel(); };
    $('#ctlMode').onchange = e => { M.cfg.mode = e.target.value; applyMode(true); save(); };
    $('#ctlJog').oninput = e => { M.cfg.jog = +e.target.value; };
    $('#ctlJog').onchange = save;
    $('#ctlInv').onchange = e => { M.cfg.invertTempo = e.target.checked; save(); };
    $('#ctlPreset').onclick = () => { M.mapping = preset(); rebuild(); save(); renderTable(); toast('DDJ-1000SRT preset loaded'); };
    $('#ctlClear').onclick = () => { if (confirm('Remove every mapping?')) { M.mapping = []; rebuild(); save(); renderTable(); } };
    renderTable();
  }
  function applyMode(announce) {
    const r = OUTPUT.apply(M.cfg.mode);
    if (announce && r.mode !== M.cfg.mode) toast(`This output only has ${r.channels} channels — pick the DDJ-1000SRT under "Play through" for ${M.cfg.mode === 'hardware' ? 'controller mixing' : 'headphone cue'}.`, 6000);
    status();
  }
  function renderTable() {
    if (!$('#ctlTable')) return;
    const rows = [];
    const deckActs = Object.values(A).filter(a => !a.global), glob = Object.values(A).filter(a => a.global);
    const fmt = es => es.map(e => `ch${e.ch + 1} ${e.t === 'n' ? 'note' : 'cc'} ${hex(e.num)}`).join(', ') || '<span class="dim">—</span>';
    for (const a of glob) rows.push({ a, d: null });
    for (const d of [0, 1]) for (const a of deckActs) rows.push({ a, d });
    $('#ctlTable').innerHTML = rows.map(({ a, d }) => {
      const es = M.mapping.filter(e => e.a === a.id && (e.d ?? null) === d);
      return `<div class="mrow ${M.learn?.a === a.id && M.learn?.d === d ? 'learning' : ''}" data-a="${a.id}" data-d="${d}">
        <span class="ma">${d != null ? `<b class="dk">${'AB'[d]}</b>` : '<b class="dk">⋯</b>'} ${esc(a.label)}${a.mixer ? ' <span class="dim small">mixer</span>' : ''}</span>
        <span class="mm mono small">${fmt(es)}</span>
        <button class="btn xs" data-l="1">Learn</button><button class="btn xs ghost" data-x="1">✕</button></div>`;
    }).join('');
  }
  $('#ctlBody').addEventListener('click', e => {
    const row = e.target.closest('.mrow'); if (!row) return;
    const a = row.dataset.a, d = row.dataset.d === 'null' ? null : +row.dataset.d;
    if (e.target.dataset.l) startLearn(a, d);
    if (e.target.dataset.x) { M.mapping = M.mapping.filter(x => !(x.a === a && (x.d ?? null) === d)); rebuild(); save(); renderTable(); }
  });
  $('#ctlToggle').onclick = () => {
    const b = $('#ctlBody'), open = b.style.display === 'none';
    b.style.display = open ? '' : 'none'; $('#ctlToggle').textContent = open ? 'Hide' : 'Show';
    if (open) renderPanel();
  };

  (async () => {
    try {
      const st = await (await fetch('/api/settings')).json();
      const m = st.midi || {};
      M.cfg = { mode: ['stereo', 'cue34', 'hardware'].includes(m.mode) ? m.mode : 'stereo', jog: m.jog || 1, output: m.output || '', invertTempo: !!m.invertTempo };
      M.mapping = Array.isArray(m.mapping) ? m.mapping : preset();
    } catch { M.mapping = preset(); }
    rebuild();
    if (M.cfg.output) await OUTPUT.setDevice(M.cfg.output);
    applyMode(false);
    connect();
  })();

  return { preset, actions: A, _M: M, _onMessage: onMessage };
})();
