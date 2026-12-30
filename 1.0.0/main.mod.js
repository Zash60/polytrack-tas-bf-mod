/*
 * TAS+BF — mod PML compacto p/ mobile (PolyTrack 0.6.3)
 * Extrair WR (seed) · editar toggles (TAS manual) · gerar candidatos BF.
 * NUNCA envia nada ao leaderboard (uploads bloqueados abaixo).
 * v1: BF gera candidatos exportáveis, SEM avaliação automática in-game
 * (protocolo do simulation worker exige trackParts etc. — ver README).
 */
import { PolyMod } from "https://cdn.polymodloader.com/pml/PolyModLoader/0.6.3/PolyTypes.js";

// ==PURE START== (lógica pura, testável em node)
const CH = ["up", "right", "down", "left", "reset"];
const CH_PT = ["cima", "direita", "baixo", "esquerda", "reset"];
const ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

function decodeBase62(s) {
  const out = [];
  let bitPos = 0;
  for (let i = 0; i < s.length; i++) {
    const v = ALPHA.indexOf(s[i]);
    if (v < 0) throw new Error("caractere inválido no track code: " + s[i]);
    const nbits = (v & 30) === 30 ? 5 : 6;
    const bi = Math.floor(bitPos / 8), shift = bitPos - 8 * bi;
    while (bi >= out.length) out.push(0);
    out[bi] |= (v << shift) & 0xff;
    if (shift > 8 - nbits && i !== s.length - 1) {
      while (bi + 1 >= out.length) out.push(0);
      out[bi + 1] |= v >> (8 - shift);
    }
    bitPos += nbits;
  }
  return new Uint8Array(out);
}

// payload já inflado (2ª camada) -> metadados + dados da pista (p/ trackId)
function parseTrackPayload(p) {
  let pos = 0;
  const take = (n) => {
    if (pos + n > p.length) throw new Error("track code truncado");
    const c = p.subarray(pos, pos + n); pos += n; return c;
  };
  const dec = new TextDecoder();
  const name = dec.decode(take(take(1)[0]));
  const alen = take(1)[0];
  const author = alen ? dec.decode(take(alen)) : null;
  const flag = take(1)[0];
  let lastModified = null;
  if (flag === 1) {
    const b = take(4);
    const ts = (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) | 0;
    lastModified = new Date(ts * 1000).toISOString();
  } else if (flag !== 0) throw new Error("flag lastModified desconhecida: " + flag);
  return { name, author, lastModified, trackData: p.subarray(pos) };
}

// replay inflado: 5 canais, count 3B LE + toggles delta 3B LE (1 frame = 1ms)
function decodeReplayBytes(raw) {
  let pos = 0;
  const u24 = () => {
    if (pos + 3 > raw.length) throw new Error("replay truncado");
    const v = raw[pos] | (raw[pos + 1] << 8) | (raw[pos + 2] << 16);
    pos += 3; return v;
  };
  const toggles = [];
  for (let c = 0; c < 5; c++) {
    const n = u24(), arr = [];
    let t = 0;
    for (let i = 0; i < n; i++) { t += u24(); arr.push(t); }
    toggles.push(arr);
  }
  return toggles;
}

function cleanToggles(toggles) {
  return toggles.map((a) => [...new Set(a.map((t) => Math.max(0, Math.round(t))))].sort((x, y) => x - y));
}

function encodeReplayBytes(toggles) {
  const out = [];
  const p24 = (v) => { out.push(v & 255, (v >> 8) & 255, (v >> 16) & 255); };
  for (const arr of cleanToggles(toggles)) {
    p24(arr.length);
    let prev = 0;
    for (const t of arr) { p24(t - prev); prev = t; }
  }
  return new Uint8Array(out);
}

function gauss(rng) { // Box-Muller
  let u = 0, v = 0;
  while (!u) u = rng();
  while (!v) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// 1 candidato BF: 1–3 mutações (shift gaussiano / pulso 1ms / remover / adicionar)
function mutate(seed, sigma, rng) {
  rng = rng || Math.random;
  const t = cleanToggles(seed).map((a) => a.slice());
  const flat = [];
  t.forEach((a, c) => a.forEach((f, i) => flat.push([c, i, f])));
  const ops = 1 + Math.floor(rng() * 3), desc = [];
  for (let k = 0; k < ops; k++) {
    const kind = rng();
    if (kind < 0.55 && flat.length) { // shift
      const [c, i, f] = flat[Math.floor(rng() * flat.length)];
      const d = Math.round(gauss(rng) * sigma) || (rng() < 0.5 ? -1 : 1);
      const nf = Math.max(0, f + d);
      const idx = t[c].indexOf(f);
      if (idx >= 0 && !t[c].includes(nf)) { t[c][idx] = nf; desc.push(`${CH_PT[c]} ${f}→${nf}`); }
    } else if (kind < 0.8) { // pulso 1ms
      const c = Math.floor(rng() * 4);
      const base = flat.length ? flat[Math.floor(rng() * flat.length)][2] : 0;
      const f = Math.max(0, base + Math.round(gauss(rng) * sigma * 4));
      if (!t[c].includes(f) && !t[c].includes(f + 1)) {
        t[c].push(f, f + 1); desc.push(`pulso ${CH_PT[c]} @${f}`);
      }
    } else if (flat.length) { // remover toggle (ou par pulso)
      const [c, , f] = flat[Math.floor(rng() * flat.length)];
      t[c] = t[c].filter((x) => x !== f && x !== f + 1);
      desc.push(`remove ${CH_PT[c]} @${f}`);
    }
  }
  return { toggles: cleanToggles(t), desc: desc.join("; ") || "sem mudança" };
}

const fmtMs = (f) => (f / 1000).toFixed(3) + "s";
// ==PURE END==

// ---- browser: zlib / base64url / sha256 ----
async function streamBytes(bytes, stream) {
  const buf = await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer();
  return new Uint8Array(buf);
}
const inflate = (b) => streamBytes(b, new DecompressionStream("deflate"));
const deflate = (b) => streamBytes(b, new CompressionStream("deflate"));

const b64urlToBytes = (s) => {
  s = s.trim().replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const bytesToB64url = (b) => {
  let bin = "";
  for (let i = 0; i < b.length; i += 8192) bin += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

async function parseTrackCode(code) {
  code = code.replace(/\s+/g, "");
  if (/^[0-9a-f]{64}$/i.test(code)) return { trackId: code.toLowerCase(), name: null, author: null };
  if (!code.startsWith("PolyTrack2")) throw new Error("cole um track code PolyTrack2… ou um trackId (sha256)");
  const inner = new TextDecoder().decode(await inflate(decodeBase62(code.slice(10))));
  const meta = parseTrackPayload(await inflate(decodeBase62(inner.trim())));
  const hash = await crypto.subtle.digest("SHA-256", meta.trackData);
  meta.trackId = [...new Uint8Array(hash)].map((x) => x.toString(16).padStart(2, "0")).join("");
  return meta;
}

const decodeReplay = async (code) => decodeReplayBytes(await inflate(b64urlToBytes(code)));
const encodeReplay = async (toggles) => bytesToB64url(await deflate(encodeReplayBytes(toggles)));

const API = "https://vps.kodub.com/v6";
async function apiGet(path, params) {
  const r = await fetch(`${API}/${path}?${new URLSearchParams(params)}`);
  if (!r.ok) throw new Error(`API ${path}: HTTP ${r.status}`);
  return r.json();
}

// Segurança: nada deste mod vai ao leaderboard (bloqueia upload do jogo).
function blockLeaderboardUploads() {
  if (window.__tasbfBlocked) return;
  window.__tasbfBlocked = true;
  const blocked = (m, u) => String(m || "GET").toUpperCase() !== "GET" &&
    /kodub\.com\/.*(leaderboard|verifyRecordings)/i.test(String(u));
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u, ...rest) {
    if (blocked(m, u)) u = "data:text/plain,blocked-by-tasbf";
    return open.call(this, m, u, ...rest);
  };
  const of = window.fetch;
  window.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input?.url;
    const method = init?.method || (typeof input !== "string" ? input?.method : "GET");
    if (blocked(method, url)) return Promise.reject(new Error("upload bloqueado pelo TAS+BF"));
    return of(input, init);
  };
}

// ---- UI mobile: botão flutuante + bottom-sheet ----
const CSS = `
#tasbf-fab{position:fixed;top:8px;right:8px;z-index:99999;width:52px;height:52px;border-radius:50%;
 border:2px solid #fff;background:#111c;color:#fff;font:700 14px system-ui;touch-action:manipulation}
#tasbf{position:fixed;left:0;right:0;bottom:0;z-index:99999;max-height:74vh;overflow:auto;
 background:#14161add;color:#f2f2f2;font:16px system-ui;border-radius:16px 16px 0 0;
 padding:10px 12px calc(12px + env(safe-area-inset-bottom));box-sizing:border-box}
#tasbf *{box-sizing:border-box}
#tasbf h2{font-size:18px;margin:2px 0 8px}
#tasbf button{min-height:48px;min-width:48px;padding:8px 12px;border-radius:10px;border:1px solid #555;
 background:#262a33;color:#fff;font-size:16px;touch-action:manipulation}
#tasbf button.on{background:#2b6cb0}
#tasbf button:active{background:#3a4152}
#tasbf textarea,#tasbf input,#tasbf select{width:100%;min-height:48px;font-size:16px;border-radius:10px;
 border:1px solid #555;background:#0e1013;color:#fff;padding:10px}
#tasbf .row{display:flex;gap:6px;align-items:center;margin:6px 0}
#tasbf .row>*{flex:1}
#tasbf .tog{display:flex;gap:4px;align-items:center;padding:4px 0;border-bottom:1px solid #333}
#tasbf .tog b{flex:1;font-size:15px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#tasbf .tog button{min-width:48px;padding:6px 4px;font-size:15px}
#tasbf .warn{background:#4a3410;border:1px solid #a97b1e;border-radius:10px;padding:10px;margin:8px 0}
#tasbf .err{color:#ff9c9c;white-space:pre-wrap}
#tasbf .muted{color:#aaa;font-size:14px}
#tasbf .entry{display:flex;gap:6px;align-items:center;padding:6px 0;border-bottom:1px solid #333}
#tasbf .entry span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`;

class TasBf extends PolyMod {
  init = (pml) => {
    blockLeaderboardUploads();
    this.seed = [[], [], [], [], []];
    this.seedInfo = "";
    this.candidates = [];
    this.tab = "wr";
    this.chanFilter = -1;
    const style = document.createElement("style");
    style.textContent = CSS;
    document.head.appendChild(style);
    const fab = document.createElement("button");
    fab.id = "tasbf-fab";
    fab.textContent = "TAS";
    fab.title = "TAS+BF";
    fab.onclick = () => this.toggleSheet();
    document.body.appendChild(fab);
  };

  toggleSheet() {
    if (this.sheet) { this.sheet.remove(); this.sheet = null; return; }
    const s = document.createElement("div");
    s.id = "tasbf";
    document.body.appendChild(s);
    this.sheet = s;
    this.render();
  }

  esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

  async copy(text, btn) {
    try { await navigator.clipboard.writeText(text); }
    catch { const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove(); }
    if (btn) { const o = btn.textContent; btn.textContent = "Copiado ✓"; setTimeout(() => (btn.textContent = o), 1200); }
  }

  render(msg) {
    if (!this.sheet) return;
    const total = this.seed.reduce((n, a) => n + a.length, 0);
    this.sheet.innerHTML = `
      <div class="row"><h2 style="flex:1">TAS+BF</h2><button id="tb-close" style="flex:0">✕ Fechar</button></div>
      <div class="row">
        ${[["wr", "1·WR"], ["tas", "2·TAS"], ["bf", "3·BF"]].map(([k, l]) =>
          `<button data-tab="${k}" class="${this.tab === k ? "on" : ""}">${l}</button>`).join("")}
      </div>
      <div class="muted">Seed: ${this.esc(this.seedInfo || "nenhuma")} · ${total} toggles</div>
      ${msg ? `<div class="err">${this.esc(msg)}</div>` : ""}
      <div id="tb-body"></div>`;
    this.sheet.querySelector("#tb-close").onclick = () => this.toggleSheet();
    this.sheet.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => { this.tab = b.dataset.tab; this.render(); }));
    ({ wr: () => this.viewWr(), tas: () => this.viewTas(), bf: () => this.viewBf() })[this.tab]();
  }

  body(html) { const b = this.sheet.querySelector("#tb-body"); b.innerHTML = html; return b; }

  viewWr() {
    const b = this.body(`
      <p class="muted">Cole o track code (PolyTrack2…) ou o trackId. O WR vira a seed.</p>
      <textarea id="tb-code" rows="3" placeholder="PolyTrack2…"></textarea>
      <div class="row"><button id="tb-fetch">Buscar WR (top 5)</button></div>
      <div id="tb-out"></div>`);
    b.querySelector("#tb-fetch").onclick = async (e) => {
      const out = b.querySelector("#tb-out");
      e.target.disabled = true; out.textContent = "Buscando…";
      try {
        const meta = await parseTrackCode(b.querySelector("#tb-code").value);
        const lb = await apiGet("leaderboard", { version: "0.6.3", trackId: meta.trackId, skip: 0, amount: 5, onlyVerified: false });
        const entries = lb.entries || [];
        out.innerHTML = `<p>${this.esc(meta.name || "(trackId direto)")}${meta.author ? " — " + this.esc(meta.author) : ""}<br>
          <span class="muted">${meta.trackId.slice(0, 16)}… · ${lb.total ?? entries.length} run(s)</span></p>` +
          (entries.length ? entries.map((en, i) => `
            <div class="entry"><span>#${i + 1} ${fmtMs(en.frames)} · ${this.esc(en.nickname)}${en.verifiedState === 1 ? " ✓" : ""}</span>
            <button data-seed="${en.id}" data-info="#${i + 1} ${fmtMs(en.frames)} ${this.esc(en.nickname)}">Usar seed</button></div>`).join("")
            : "<p>Nenhuma run nessa pista ainda.</p>");
        out.querySelectorAll("[data-seed]").forEach((btn) => (btn.onclick = async () => {
          btn.disabled = true;
          try {
            const recs = await apiGet("recordings", { version: "0.6.3", ids: btn.dataset.seed });
            const rec = recs?.[0]?.recording;
            if (!rec) throw new Error("recording não encontrada");
            this.seed = await decodeReplay(rec);
            this.seedInfo = btn.dataset.info;
            this.tab = "tas"; this.render();
          } catch (err) { this.render(String(err.message || err)); }
        }));
        // WR automaticamente vira seed
        if (entries.length) out.querySelector("[data-seed]")?.click();
      } catch (err) { out.innerHTML = `<div class="err">${this.esc(err.message || err)}</div>`; }
      e.target.disabled = false;
    };
  }

  viewTas() {
    const rows = [];
    this.seed.forEach((a, c) => a.forEach((f) => rows.push([f, c])));
    rows.sort((x, y) => x[0] - y[0]);
    const shown = rows.filter(([, c]) => this.chanFilter < 0 || c === this.chanFilter).slice(0, 300);
    const b = this.body(`
      <div class="row">${[[-1, "Todos"], ...CH_PT.map((n, c) => [c, n])].map(([c, n]) =>
        `<button data-chan="${c}" class="${this.chanFilter === c ? "on" : ""}">${n}</button>`).join("")}</div>
      ${rows.length > shown.length ? `<p class="muted">Mostrando ${shown.length} de ${rows.length} — filtre por canal.</p>` : ""}
      <div id="tb-list">${shown.map(([f, c]) => `
        <div class="tog"><b>${CH_PT[c]} @ ${f}ms</b>
        ${[-10, -1, 1, 10].map((d) => `<button data-shift="${c}:${f}:${d}">${d > 0 ? "+" : ""}${d}</button>`).join("")}
        <button data-del="${c}:${f}">✕</button></div>`).join("") || "<p class='muted'>Sem toggles. Busque o WR ou cole um replay abaixo.</p>"}</div>
      <h2>Adicionar pulso 1ms</h2>
      <div class="row">
        <select id="tb-pchan">${CH_PT.slice(0, 4).map((n, c) => `<option value="${c}">${n}</option>`).join("")}</select>
        <input id="tb-pframe" type="number" inputmode="numeric" placeholder="frame (ms)">
        <button id="tb-pulse">+ Pulso</button>
      </div>
      <h2>Replay code</h2>
      <textarea id="tb-replay" rows="3" placeholder="cole um replay code p/ carregar, ou exporte o atual"></textarea>
      <div class="row"><button id="tb-load">Carregar colado</button><button id="tb-export">Exportar + copiar</button></div>`);
    b.querySelectorAll("[data-chan]").forEach((btn) => (btn.onclick = () => { this.chanFilter = +btn.dataset.chan; this.render(); }));
    b.querySelectorAll("[data-shift]").forEach((btn) => (btn.onclick = () => {
      const [c, f, d] = btn.dataset.shift.split(":").map(Number);
      const i = this.seed[c].indexOf(f), nf = Math.max(0, f + d);
      if (i >= 0 && !this.seed[c].includes(nf)) this.seed[c][i] = nf;
      this.seed = cleanToggles(this.seed); this.render();
    }));
    b.querySelectorAll("[data-del]").forEach((btn) => (btn.onclick = () => {
      const [c, f] = btn.dataset.del.split(":").map(Number);
      this.seed[c] = this.seed[c].filter((x) => x !== f); this.render();
    }));
    b.querySelector("#tb-pulse").onclick = () => {
      const c = +b.querySelector("#tb-pchan").value, f = parseInt(b.querySelector("#tb-pframe").value, 10);
      if (!Number.isFinite(f) || f < 0) return this.render("frame inválido p/ pulso");
      this.seed[c].push(f, f + 1);
      this.seed = cleanToggles(this.seed); this.render();
    };
    b.querySelector("#tb-load").onclick = async () => {
      try {
        this.seed = await decodeReplay(b.querySelector("#tb-replay").value);
        this.seedInfo = "replay colado"; this.render();
      } catch (err) { this.render("replay inválido: " + (err.message || err)); }
    };
    b.querySelector("#tb-export").onclick = async (e) => {
      const code = await encodeReplay(this.seed);
      b.querySelector("#tb-replay").value = code;
      this.copy(code, e.target);
    };
  }

  viewBf() {
    const b = this.body(`
      <div class="warn"><b>Limitação da v1:</b> o BF aqui só <b>gera candidatos</b> (mutações da seed).
      Ele <b>não avalia</b> os candidatos dentro do jogo — testar cada code manualmente
      (replayviewer / TAS) ou no BF do PC. Nada é enviado ao leaderboard.</div>
      <div class="row">
        <label style="flex:1">Sigma (ms)<input id="tb-sigma" type="number" inputmode="numeric" value="8"></label>
        <label style="flex:1">Candidatos<input id="tb-n" type="number" inputmode="numeric" value="10"></label>
      </div>
      <div class="row"><button id="tb-gen">Gerar candidatos</button></div>
      <div id="tb-cands">${this.candidates.map((cand, i) => `
        <div class="entry"><span>#${i + 1} ${this.esc(cand.desc)}</span>
        <button data-copy="${i}">Copiar code</button><button data-use="${i}">Usar no TAS</button></div>`).join("")}</div>`);
    b.querySelector("#tb-gen").onclick = () => {
      if (!this.seed.some((a) => a.length)) return this.render("sem seed — busque o WR primeiro");
      const sigma = Math.max(1, parseInt(b.querySelector("#tb-sigma").value, 10) || 8);
      const n = Math.min(100, Math.max(1, parseInt(b.querySelector("#tb-n").value, 10) || 10));
      this.candidates = Array.from({ length: n }, () => mutate(this.seed, sigma));
      this.render();
    };
    b.querySelectorAll("[data-copy]").forEach((btn) => (btn.onclick = async () =>
      this.copy(await encodeReplay(this.candidates[+btn.dataset.copy].toggles), btn)));
    b.querySelectorAll("[data-use]").forEach((btn) => (btn.onclick = () => {
      this.seed = cleanToggles(this.candidates[+btn.dataset.use].toggles);
      this.seedInfo = "candidato BF #" + (+btn.dataset.use + 1);
      this.tab = "tas"; this.render();
    }));
  }
}

export const polyMod = new TasBf();
