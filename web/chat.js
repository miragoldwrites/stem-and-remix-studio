// Assistant chat panel + Settings window.
(() => {
  // ------------------------------------------------------------------ chat
  let msgs = [];
  try { msgs = JSON.parse(localStorage.getItem('stemstudio-chat') || '[]'); } catch { msgs = []; }
  const save = () => { try { localStorage.setItem('stemstudio-chat', JSON.stringify(msgs.slice(-40))); } catch {} };
  const log = $('#chatLog');

  function md(s) {
    let h = esc(s);
    h = h.replace(/```([\s\S]*?)```/g, (_, c) => `<pre>${c.trim()}</pre>`);
    h = h.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    h = h.replace(/^(\d+)\. (.*)$/gm, '<div class="li"><span>$1.</span> $2</div>').replace(/^[-•] (.*)$/gm, '<div class="li"><span>•</span> $1</div>');
    return h.replace(/\n/g, '<br>').replace(/<\/div><br>/g, '</div>');
  }
  function render() {
    log.innerHTML = msgs.length ? msgs.map(m => `<div class="msg ${m.role}">${m.role === 'assistant' ? md(m.content) : esc(m.content)}
      ${m.steps?.length ? `<div class="steps">${m.steps.map(s => `<span class="chip">⚙ ${esc(s)}</span>`).join('')}</div>` : ''}</div>`).join('')
      : `<div class="msg assistant">Hi! I know Stem & Remix Studio inside out. Ask me how to do something, or tell me what you want — for example:<br>
         <div class="li"><span>•</span> "Which of my tracks mix well with the first-dance song?"</div>
         <div class="li"><span>•</span> "Put the vocals of song A over song B"</div>
         <div class="li"><span>•</span> "How do I record a shout-out and fire it on the drop?"</div>
         <div class="li"><span>•</span> "Get the Johnson wedding mix ready to deliver"</div></div>`;
    log.scrollTop = log.scrollHeight;
  }
  async function send(text) {
    msgs.push({ role: 'user', content: text }); render(); save();
    const thinking = document.createElement('div'); thinking.className = 'msg assistant dim'; thinking.textContent = 'Thinking…'; log.appendChild(thinking); log.scrollTop = 1e9;
    const context = { tab: $$('.tabs button').find(b => b.classList.contains('active'))?.dataset.view, remix: window.Remix?.state(), decks: window.DJ?.state() };
    try {
      const r = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: msgs.map(m => ({ role: m.role, content: m.content })), context }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.detail || r.status);
      $('#chatModel').textContent = d.model || '';
      msgs.push({ role: 'assistant', content: d.reply, steps: d.steps });
      for (const a of d.ui_actions || []) await perform(a);
    } catch (e) {
      msgs.push({ role: 'assistant', content: `⚠ ${e.message}\n\nOpen ⚙ Settings → Assistant to choose or fix the AI.` });
    }
    render(); save();
  }
  async function perform(a) {
    try {
      if (a.action === 'open_tab') showView(a.tab);
      else if (a.action === 'open_in_stems') { showView('stems'); await window.Stems.open(a.track_id); }
      else if (a.action === 'load_deck') { showView('dj'); await window.DJ.load(a.deck === 'B' ? 1 : 0, a.track_id); }
      else if (a.action === 'mashup') { showView('remix'); await window.Remix.mash(a.vocals_track_id, a.beat_track_id, false); }
      else if (a.action === 'add_to_remix') { showView('remix'); a.stem ? window.Remix.addStem(a.track_id, a.stem) : window.Remix.addTrack(a.track_id); }
      else if (a.action === 'set_remix') {
        showView('remix');
        if (a.bpm) { $('#rxBpm').value = a.bpm; $('#rxBpm').dispatchEvent(new Event('change')); }
        if (a.key) {
          const m = /^([A-G][#b]?)(m|min|minor)?$/i.exec(a.key.trim());
          if (m) {
            const map = { 'C#': 'C#', Db: 'C#', 'D#': 'Eb', Gb: 'F#', 'G#': 'Ab', 'A#': 'Bb' };
            const n = NOTE_NAMES.indexOf(map[m[1]] || m[1][0].toUpperCase() + (m[1][1] || ''));
            if (n >= 0) { $('#rxKey').value = `${n}:${m[2] ? 'minor' : 'major'}`; $('#rxKey').dispatchEvent(new Event('change')); }
          }
        }
      } else if (a.action === 'prepare_delivery') { showView('deliver'); await window.Deliver.prepare(a); }
    } catch (e) { console.warn('assistant action failed', a, e); }
  }
  $('#chatForm').addEventListener('submit', e => { e.preventDefault(); const t = $('#chatInput').value.trim(); if (!t) return; $('#chatInput').value = ''; send(t); });
  $('#chatInput').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#chatForm').requestSubmit(); } });
  $('#chatToggle').onclick = () => { $('#chat').classList.toggle('open'); document.body.classList.toggle('chat-open'); if ($('#chat').classList.contains('open')) { render(); $('#chatInput').focus(); } };
  $('#chatClose').onclick = () => { $('#chat').classList.remove('open'); document.body.classList.remove('chat-open'); };
  $('#chatClear').onclick = () => { msgs = []; save(); render(); };

  // ------------------------------------------------------------------ settings
  let S = null;
  const LINKS = {
    ollama: ['Get Ollama (free)', 'https://ollama.com/download', 'Then in Terminal: <code>ollama pull hermes3</code> (or any model). Leave it running.'],
    lmstudio: ['Get LM Studio (free)', 'https://lmstudio.ai', 'Download a model, then Developer tab → Start Server.'],
    openrouter: ['Get a free OpenRouter key', 'https://openrouter.ai/keys', 'Models ending in <code>:free</code> cost nothing.'],
    nvidia: ['Get a free NVIDIA key', 'https://build.nvidia.com', 'Sign in → any model → "Get API Key".'],
    anthropic: ['Get a Claude API key', 'https://console.anthropic.com', 'Paid per use.'],
    openai: ['Get an OpenAI key', 'https://platform.openai.com/api-keys', 'Paid per use.'],
    custom: ['', '', 'Any server that speaks the OpenAI chat API (vLLM, Jan, KoboldCpp…).'],
  };
  async function open() {
    S = await (await fetch('/api/settings')).json();
    const mcp = await (await fetch('/api/mcp-info')).json().catch(() => ({}));
    const c = S.chat, p = c.provider, info = S.providers[p];
    $('#settingsBody').innerHTML = `
      <h3>You</h3>
      <label class="full">"Mixed by" name (used on covers and file tags) <input id="stArtist" value="${esc(S.artist || '')}"></label>
      <label><input type="checkbox" id="stLevel" ${S.level_match !== false ? 'checked' : ''}> Level-match tracks (play every song at about the same loudness)</label>
      <label class="full">Extra words to clean (comma-separated; the AI word finder also flags these) <input id="stWords" value="${esc(S.clean_words || '')}" placeholder="e.g. a name, a brand, slang"></label>

      <h3>💬 Assistant</h3>
      <label class="full">AI service <select id="stProv">${Object.entries(S.providers).map(([k, v]) => `<option value="${k}" ${k === p ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></label>
      <div class="small dim">${LINKS[p][1] ? `<a href="${LINKS[p][1]}" target="_blank">${LINKS[p][0]}</a> — ` : ''}${LINKS[p][2]}</div>
      <label class="full">Server address <input id="stUrl" value="${esc(c.urls[p] || info.url)}"></label>
      <label class="full">Model <span class="row-gap"><input id="stModel" list="stModels" value="${esc(c.models[p] || '')}" class="grow"><button class="btn xs" id="stLoadModels">List models</button></span></label>
      <datalist id="stModels"></datalist>
      <label class="full">API key ${info.needs_key ? '' : '<span class="dim">(optional)</span>'} <input id="stKey" type="password" placeholder="${info.needs_key ? 'paste your key' : 'not needed'}" value="${esc(c.keys[p] || '')}"></label>
      <label><input type="checkbox" id="stActions" ${c.actions ? 'checked' : ''}> Let the assistant do things in the app (load decks, make mashups, prepare deliveries…)</label>
      <div class="small dim">Keys are saved only on this computer (in the Stem & Remix Studio data folder) and sent only to the service you pick.</div>

      <h3>🎨 Cover art AI (free)</h3>
      <label class="full">Engine <select id="stCover">
        <option value="a1111" ${S.cover_ai.engine === 'a1111' ? 'selected' : ''}>Draw Things (Mac) / Stable Diffusion WebUI (Windows) — on this computer</option>
        <option value="nvidia" ${S.cover_ai.engine === 'nvidia' ? 'selected' : ''}>NVIDIA FLUX.1 schnell — free developer key</option></select></label>
      <label class="full">Local image app address <input id="stA1111" value="${esc(S.cover_ai.a1111_url)}"></label>
      <label class="full">NVIDIA key <input id="stNv" type="password" value="${esc(S.cover_ai.nvidia_key || '')}" placeholder="nvapi-…"></label>
      <div class="small dim">Draw Things: free from the Mac App Store → Settings → API Server → on (HTTP, port 7860).
        Windows: Stable Diffusion WebUI Forge started with <code>--api</code>.</div>

      <h3>🔌 Use Stem & Remix Studio from Claude, Cursor or Hermes</h3>
      ${mcp.packaged ? `<div class="small">This connector works when you run Stem & Remix Studio from its source code (see "Run it from the source code" in the README on GitHub). The downloadable app doesn't include it.</div>` : `<div class="small">Add this to the app's MCP settings (Stem & Remix Studio must be running):</div>
      <pre class="mcp">${esc(JSON.stringify({ mcpServers: { "stem-studio": { command: mcp.python || 'python', args: [mcp.script || 'mcp_server.py'] } } }, null, 2))}</pre>`}
      <div class="small dim">Claude Desktop: Settings → Developer → Edit Config. Cursor: Settings → MCP → Add new server. Hermes Agent: add it under <code>mcp_servers</code> in ~/.hermes/config.yaml. Full steps are in the guide.</div>
      <div class="row-gap"><span class="spacer"></span><button class="btn primary" id="stSave">Save</button></div>`;
    $('#settings').classList.add('open');
    $('#stProv').onchange = async e => { await persist(); S.chat.provider = e.target.value; await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat: { provider: e.target.value } }) }); open(); };
    $('#stLoadModels').onclick = async () => {
      await persist();
      const d = await (await fetch('/api/chat/models')).json();
      $('#stModels').innerHTML = (d.models || []).map(m => `<option value="${esc(m)}">`).join('');
      toast(d.models?.length ? `${d.models.length} models — click the Model box to pick` : `Couldn't list models: ${d.error || 'none found'}`, 4000);
      $('#stModel').focus();
    };
    $('#stSave').onclick = async () => { await persist(); $('#settings').classList.remove('open'); toast('Settings saved'); window.Sampler?.reload(); };
  }
  async function persist() {
    const p = $('#stProv').value;
    const body = {
      artist: $('#stArtist').value.trim(), level_match: $('#stLevel').checked, clean_words: $('#stWords').value.trim(),
      chat: { provider: p, urls: { [p]: $('#stUrl').value.trim() }, models: { [p]: $('#stModel').value.trim() }, keys: { [p]: $('#stKey').value.trim() }, actions: $('#stActions').checked },
      cover_ai: { engine: $('#stCover').value, a1111_url: $('#stA1111').value.trim(), nvidia_key: $('#stNv').value.trim() },
    };
    S = await (await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
    setLevelMatch(body.level_match);
    if (body.artist && !$('#dlArtist').value) $('#dlArtist').value = body.artist;
  }
  $('#settingsBtn').onclick = open;
  $('#settingsClose').onclick = () => $('#settings').classList.remove('open');
  $('#settings').addEventListener('click', e => { if (e.target.id === 'settings') $('#settings').classList.remove('open'); });
})();
