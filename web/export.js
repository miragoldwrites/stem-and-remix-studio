// Export window: send tracks (full song, acapella, instrumental, stems) with BPM, key, beat grid and hot cues
// to Rekordbox (rekordbox.xml) and Serato (crate + cue tags).
(() => {
  const box = $('#exBody');
  function open(preset) {
    const ready = readyTracks(), sets = window.Setlists?.lists() || [], cur = window.Setlists?.current();
    box.innerHTML = `
      <h3>Which songs</h3>
      <div class="row-gap">
        <label><input type="radio" name="exWhich" value="set" ${cur ? 'checked' : ''} ${sets.length ? '' : 'disabled'}> Set list
          <select id="exSet">${sets.map(s => `<option value="${s.id}" ${s.id === cur?.id ? 'selected' : ''}>${esc(s.name)} (${s.tracks.length})</option>`).join('')}</select></label>
        <label><input type="radio" name="exWhich" value="all" ${cur ? '' : 'checked'}> Whole library (${ready.length})</label>
        <label><input type="radio" name="exWhich" value="pick"> Choose…</label>
      </div>
      <div id="exPick" class="ex-tracks" style="display:none">${ready.map(t => `<label><input type="checkbox" value="${t.id}" ${preset?.includes(t.id) ? 'checked' : ''}> ${esc(t.title)}</label>`).join('')}</div>
      <h3>What to include for each song</h3>
      <div class="row-gap">
        <label><input type="checkbox" id="exMix" checked> Full song</label>
        <label><input type="checkbox" id="exAca"> Acapella (vocals only)</label>
        <label><input type="checkbox" id="exInst"> Instrumental</label>
        <label><input type="checkbox" id="exStems"> Each stem separately</label>
      </div>
      <h3>For</h3>
      <div class="row-gap">
        <label><input type="checkbox" id="exRb" checked> Rekordbox</label>
        <label><input type="checkbox" id="exSer" checked> Serato</label>
      </div>
      <label class="full">Export name (becomes the playlist / crate name) <input id="exName" value="${esc(cur?.name || 'Stem Studio ' + new Date().toLocaleDateString())}"></label>
      <div class="small dim">Files are saved as AIFF (full quality, with BPM, key and your hot cues) in <b>Music › Stem Studio Export › <span id="exNameShow"></span></b>. Leave them there — Rekordbox and Serato play them from that folder.</div>
      <div class="row-gap"><span class="spacer"></span><button id="exGo" class="btn primary">Export</button></div>
      <div id="exJob"></div>`;
    const showName = () => { $('#exNameShow').textContent = $('#exName').value; };
    $('#exName').oninput = showName; showName();
    $$('input[name=exWhich]', box).forEach(r => r.onchange = () => { $('#exPick').style.display = r.value === 'pick' && r.checked ? '' : 'none'; });
    if (preset) { box.querySelector('input[value=pick]').checked = true; $('#exPick').style.display = ''; }
    $('#exSet')?.addEventListener('change', e => { const s = sets.find(x => x.id === e.target.value); if (s) { $('#exName').value = s.name; showName(); } box.querySelector('input[value=set]').checked = true; });
    $('#exGo').onclick = go;
    $('#exportModal').classList.add('open');
  }
  async function go() {
    const which = box.querySelector('input[name=exWhich]:checked')?.value;
    let tracks = [];
    if (which === 'set') tracks = (window.Setlists.lists().find(s => s.id === $('#exSet').value)?.tracks || []).filter(id => trackById(id)?.status === 'done');
    else if (which === 'all') tracks = readyTracks().map(t => t.id);
    else tracks = $$('#exPick input:checked').map(i => i.value);
    if (!tracks.length) return toast('Pick at least one song');
    const include = { mix: $('#exMix').checked, acapella: $('#exAca').checked, instrumental: $('#exInst').checked, stems: $('#exStems').checked };
    if (!Object.values(include).some(Boolean)) return toast('Choose at least one version to include');
    const formats = { rekordbox: $('#exRb').checked, serato: $('#exSer').checked };
    const r = await fetch('/api/export', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tracks, include, formats, name: $('#exName').value, playlist: $('#exName').value }) });
    const j = await r.json();
    if (!r.ok) { $('#exJob').innerHTML = `<div class="err">${esc(j.detail || 'Export failed')}</div>`; return; }
    $('#exGo').disabled = true;
    poll(j.id, formats);
  }
  async function poll(id, formats) {
    const j = await (await fetch(`/api/export/${id}`)).json();
    if (j.status === 'working') {
      $('#exJob').innerHTML = `<div>${esc(j.step)}… ${j.progress}%</div><div class="bar"><div style="width:${j.progress}%"></div></div>`;
      return setTimeout(() => poll(id, formats), 1000);
    }
    $('#exGo').disabled = false;
    if (j.status === 'error') { $('#exJob').innerHTML = `<div class="err">Export failed: ${esc(j.error)}</div>`; return; }
    $('#exJob').innerHTML = `
      <div class="ok">✓ Exported ${j.files} file${j.files === 1 ? '' : 's'}</div>
      <div class="small mono">${esc(j.folder)}</div>
      <div class="row-gap"><button class="btn xs" id="exOpen">Show in Finder / Explorer</button></div>
      <div class="ex-help">
        ${formats.rekordbox ? `<b>Rekordbox</b> (one-time setup): Preferences → View → Layout: tick <b>rekordbox xml</b>. Then Preferences → Advanced → Database → <b>rekordbox xml</b> → Imported Library: choose <b>rekordbox.xml</b> in the folder above.
          In the side bar open <b>rekordbox xml › Stem Studio</b>, right-click the playlist → <b>Import Playlist</b>. BPM, key, beat grid and hot cues come with it.<br>` : ''}
        ${formats.serato ? `<b>Serato</b>: ${esc((j.notes || []).find(n => n.startsWith('Serato')) || '')}. Hot cues are written into the files; Serato reads them when it analyzes the tracks.` : ''}
      </div>`;
    $('#exOpen').onclick = () => fetch(`/api/export/${id}/open`, { method: 'POST' });
  }
  $('#exportBtn').onclick = () => open();
  $('#exClose').onclick = () => $('#exportModal').classList.remove('open');
  $('#exportModal').addEventListener('click', e => { if (e.target.id === 'exportModal') $('#exportModal').classList.remove('open'); });
  window.Exporter = { open };
})();
