/*
 * TAS+BF v1.2.0 — mod PML compacto p/ mobile (PolyTrack 0.6.3)
 * Extrair WR (seed) · editar toggles (TAS) · BF TOTAL (avalia candidatos
 * num simulation worker próprio, protocolo Init/CreateCar/StartCar do jogo,
 * payload Init capturado do worker do jogo) · speed do jogo (relógio
 * virtual no sim worker, msg 999).
 * NUNCA envia nada ao leaderboard (uploads bloqueados abaixo).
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

// 1 candidato BF: 1–3 mutações (shift gaussiano / pulso 1ms / remover)
// seed assume-se limpa/ordenada (cleanToggles na entrada); mantém ordenado
// com insert binário, sem Set/sort por candidato.
function insertSorted(a, v) {
  let lo = 0, hi = a.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid] < v) lo = mid + 1; else hi = mid; }
  if (a[lo] !== v) a.splice(lo, 0, v);
}
function mutate(seed, sigma, rng) {
  rng = rng || Math.random;
  const t = seed.map((a) => a.slice());
  const flat = [];
  t.forEach((a, c) => a.forEach((f) => flat.push([c, f])));
  const ops = 1 + Math.floor(rng() * 3), desc = [];
  for (let k = 0; k < ops; k++) {
    const kind = rng();
    if (kind < 0.55 && flat.length) { // shift
      const [c, f] = flat[Math.floor(rng() * flat.length)];
      const d = Math.round(gauss(rng) * sigma) || (rng() < 0.5 ? -1 : 1);
      const nf = Math.max(0, f + d);
      const idx = t[c].indexOf(f);
      if (idx >= 0 && nf !== f && !t[c].includes(nf)) {
        t[c].splice(idx, 1); insertSorted(t[c], nf);
        desc.push(`${CH_PT[c]} ${f}→${nf}`);
      }
    } else if (kind < 0.8) { // pulso 1ms
      const c = Math.floor(rng() * 4);
      const base = flat.length ? flat[Math.floor(rng() * flat.length)][1] : 0;
      const f = Math.max(0, base + Math.round(gauss(rng) * sigma * 4));
      if (!t[c].includes(f) && !t[c].includes(f + 1)) {
        insertSorted(t[c], f); insertSorted(t[c], f + 1);
        desc.push(`pulso ${CH_PT[c]} @${f}`);
      }
    } else if (flat.length) { // remover toggle (ou par pulso)
      const [c, f] = flat[Math.floor(rng() * flat.length)];
      t[c] = t[c].filter((x) => x !== f && x !== f + 1);
      desc.push(`remove ${CH_PT[c]} @${f}`);
    }
  }
  return { toggles: t, desc: desc.join("; ") || "sem mudança" };
}

const fmtMs = (f) => (f / 1000).toFixed(3) + "s";

// inverso do decodeBase62 (grupos 5/6 bits LSB-first)
function encodeBase62(bytes) {
  let out = "", bitPos = 0;
  const total = bytes.length * 8;
  const bit = (p) => (bytes[p >> 3] >> (p & 7)) & 1;
  while (bitPos < total) {
    let v = 0;
    for (let k = 0; k < 6; k++) if (bitPos + k < total) v |= bit(bitPos + k) << k;
    if ((v & 30) === 30) { out += ALPHA[v & 31]; bitPos += 5; }
    else { out += ALPHA[v]; bitPos += 6; }
  }
  return out;
}

// buffer de estado do carro (227B): carId u32, frames u24, speed f32,
// flags, [finishFrames u24], nextCheckpoint u16, posição 3×f32, ...
function parseCarStateBuf(buf) {
  const u = new Uint8Array(buf);
  const dv = new DataView(buf);
  const finished = !!(u[11] & 2);
  const base = 14 + (finished ? 3 : 0);
  return {
    carId: u[0] | (u[1] << 8) | (u[2] << 16) | (u[3] << 24),
    frames: u[4] | (u[5] << 8) | (u[6] << 16),
    speed: dv.getFloat32(7, true),
    finished,
    finishFrames: finished ? (u[12] | (u[13] << 8) | (u[14] << 16)) : null,
    pos: [dv.getFloat32(base, true), dv.getFloat32(base + 4, true), dv.getFloat32(base + 8, true)],
  };
}

// replay code síncrono p/ BF: zlib com blocos "stored" (sem compressão).
// Evita CompressionStream async por candidato; o Inflate do jogo aceita.
// (Export p/ copiar continua deflate, código mais curto.)
function encodeReplayCodeStored(toggles) {
  const raw = encodeReplayBytes(toggles);
  const out = [0x78, 0x01];
  let off = 0;
  do {
    const n = Math.min(65535, raw.length - off);
    out.push(off + n >= raw.length ? 1 : 0, n & 255, (n >> 8) & 255, ~n & 255, (~n >> 8) & 255);
    for (let i = 0; i < n; i++) out.push(raw[off + i]);
    off += n;
  } while (off < raw.length);
  let a = 1, b = 0;
  for (const x of raw) { a = (a + x) % 65521; b = (b + a) % 65521; }
  const ad = ((b << 16) | a) >>> 0;
  out.push((ad >>> 24) & 255, (ad >>> 16) & 255, (ad >>> 8) & 255, ad & 255);
  let bin = "";
  for (let i = 0; i < out.length; i += 8192)
    bin += String.fromCharCode(...out.slice(i, i + 8192));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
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

// track code exportado -> save string que o simulation worker aceita
// (sem metadados, sem prefixo PolyTrack2; deflate duplo + base62)
async function trackDataToSaveString(trackData) {
  const inner = encodeBase62(await deflate(trackData));
  return encodeBase62(await deflate(new TextEncoder().encode(inner)));
}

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
#tasbf-fab{position:fixed;top:6px;right:6px;z-index:99999;width:40px;height:40px;border-radius:50%;
 border:1.5px solid #fff;background:#111c;color:#fff;font:700 11px system-ui;touch-action:manipulation}
#tasbf{position:fixed;left:0;right:0;bottom:0;z-index:99999;max-height:54vh;overflow:auto;
 background:#14161add;color:#f2f2f2;font:13px system-ui;border-radius:12px 12px 0 0;
 padding:6px 8px calc(8px + env(safe-area-inset-bottom));box-sizing:border-box}
#tasbf *{box-sizing:border-box}
#tasbf h2{font-size:14px;margin:4px 0 4px}
#tasbf button{min-height:34px;min-width:34px;padding:4px 8px;border-radius:8px;border:1px solid #555;
 background:#262a33;color:#fff;font-size:13px;touch-action:manipulation}
#tasbf button.on{background:#2b6cb0}
#tasbf button:active{background:#3a4152}
#tasbf textarea,#tasbf input,#tasbf select{width:100%;min-height:34px;font-size:13px;border-radius:8px;
 border:1px solid #555;background:#0e1013;color:#fff;padding:6px}
#tasbf .row{display:flex;gap:4px;align-items:center;margin:4px 0}
#tasbf .row>*{flex:1}
#tasbf .tog{display:flex;gap:3px;align-items:center;padding:2px 0;border-bottom:1px solid #333}
#tasbf .tog b{flex:1;font-size:12px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#tasbf .tog button{min-width:36px;padding:3px 3px;font-size:12px}
#tasbf .warn{background:#4a3410;border:1px solid #a97b1e;border-radius:8px;padding:6px;margin:4px 0}
#tasbf .err{color:#ff9c9c;white-space:pre-wrap}
#tasbf .muted{color:#aaa;font-size:11px}
#tasbf .entry{display:flex;gap:4px;align-items:center;padding:3px 0;border-bottom:1px solid #333}
#tasbf .entry span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`;

// ---- captura do simulation worker do jogo + speed ----
// O jogo cria o worker e manda Init{trackParts,carMassOffset,carCollisionShapeVertices}
// e CreateCar{trackData(save string),mountainVertices,mountainOffset}.
// Capturamos (clone) p/ dirigir workers próprios de BF com a mesma física.
const captured = { init: null, trackSave: null, mountainVertices: null, mountainOffset: null, gameWorkers: [] };
const ownWorkers = new WeakSet();
let gameSpeed = 1;

// Speed SEM mixin do PML: o token minificado do bundle sim difere entre
// web e Android e registerSimWorkerMixin fazia o getSimURL() do PML lançar
// exceção ao criar o worker do jogo (derrubava tudo). Em vez disso,
// reescrevemos o blob do sim worker aqui no hook: prepend do relógio
// virtual, sem depender de nenhum token. Se algo falhar, usa a URL
// original (jogo/BF seguem, só o speed fica sem efeito).
const SPEED_SNIPPET = "(()=>{let scale=1,br=performance.now(),bv=br;" +
  "const real=performance.now.bind(performance);" +
  "performance.now=()=>bv+(real()-br)*scale;" +
  "const lis=(e)=>{const d=e&&e.data;" +
  "if(d&&d.messageType===999&&typeof d.tasbfSpeed==='number')" +
  "{bv=performance.now();br=real();scale=d.tasbfSpeed;}};" +
  "if(typeof addEventListener==='function')addEventListener('message',lis);})();";
const patchedUrlCache = new Map();
function patchedSimUrl(url) {
  try {
    if (typeof url !== "string") return url;
    if (!url.startsWith("blob:") && !url.includes("simulation_worker")) return url;
    if (patchedUrlCache.has(url)) return patchedUrlCache.get(url);
    const xhr = new XMLHttpRequest();
    xhr.open("GET", url, false);
    xhr.send();
    const src = xhr.responseText;
    // só mexe se parece o bundle do sim (qualquer minificação/plataforma)
    const looksSim = src && src.length > 10000 &&
      (/onmessage\s*=/.test(src) || src.includes("PolyTrackPhysics"));
    if (!looksSim || src.startsWith("/*tasbf-speed*/")) return url;
    const patched = URL.createObjectURL(new Blob(
      ["/*tasbf-speed*/" + SPEED_SNIPPET + "\n" + src],
      { type: "text/javascript" }));
    patchedUrlCache.set(url, patched);
    return patched;
  } catch (e) {
    console.warn("TAS+BF: speed indisponível neste bundle, seguindo sem", e);
    return url;
  }
}

function hookWorkers() {
  if (window.__tasbfWorkerHook) return;
  window.__tasbfWorkerHook = true;
  const OrigWorker = window.Worker;
  window.Worker = function (url, opts) {
    const w = new OrigWorker(patchedSimUrl(url), opts);
    const origPost = w.postMessage.bind(w);
    w.postMessage = (msg, ...rest) => {
      try {
        if (!ownWorkers.has(w) && msg && typeof msg === "object") {
          if (msg.messageType === 0 && msg.trackParts) {
            captured.init = structuredClone(msg);
            if (!captured.gameWorkers.includes(w)) captured.gameWorkers.push(w);
            if (gameSpeed !== 1) origPost({ messageType: 999, tasbfSpeed: gameSpeed });
          } else if ((msg.messageType === 3 || msg.messageType === 1) && msg.trackData) {
            captured.trackSave = msg.trackData;
            if (msg.mountainVertices) captured.mountainVertices = structuredClone(msg.mountainVertices);
            if (msg.mountainOffset) captured.mountainOffset = { ...msg.mountainOffset };
          }
        }
      } catch (e) { /* captura é best-effort */ }
      return origPost(msg, ...rest);
    };
    return w;
  };
  window.Worker.prototype = OrigWorker.prototype;
}

function setGameSpeed(x) {
  gameSpeed = x;
  for (const w of captured.gameWorkers) {
    try { w.postMessage({ messageType: 999, tasbfSpeed: x }); } catch (e) {}
  }
}

// ---- BF total: pool de workers próprios avaliando candidatos ----
// v1.2 velocidade:
// - pipeline: DEPTH carros enfileirados por worker (worker nunca espera a
//   main thread mutar/codificar entre candidatos);
// - relógio virtual 0.25 => lote do sim ~40ms reais, buffers chegam em
//   fluxo e dá p/ cortar candidato ruim cedo (posição longe da seed);
// - corte por ritmo: >CUT_DIST m ATRÁS da posição da seed no mesmo frame
//   (após 300 frames; à frente nunca corta) => DeleteCar, libera o slot;
// - parse só do último buffer de cada carro por lote;
// - replay do candidato em zlib "stored" síncrono (sem CompressionStream).
const BF_DEPTH = 3;
const BF_CUT_DIST = 10;
const BF_BATCH_SCALE = 0.25;

class BfPool {
  constructor(simUrl, nWorkers, trackSave) {
    this.simUrl = simUrl;
    this.n = nWorkers;
    this.trackSave = trackSave;
    this.slots = []; // {w, active:Map carId->{cand,target}}
    this.nextCarId = 100000;
    this.stopped = false;
    this.traj = null; // posição da seed a cada 50 frames
    this.onDone = null; // (cand, frames|null, cut)
    this.makeCand = null; // () -> {toggles, desc, target}
  }
  start() {
    for (let i = 0; i < this.n; i++) {
      const w = new Worker(this.simUrl);
      ownWorkers.add(w);
      const init = structuredClone(captured.init);
      init.isRealtime = false;
      w.postMessage(init);
      w.postMessage({ messageType: 999, tasbfSpeed: BF_BATCH_SCALE });
      const slot = { w, active: new Map() };
      w.addEventListener("message", (e) => this.onMsg(slot, e.data));
      this.slots.push(slot);
    }
  }
  fill(slot) {
    while (!this.stopped && slot.active.size < BF_DEPTH) {
      const cand = this.makeCand();
      if (!cand) return;
      const carId = this.nextCarId++;
      slot.active.set(carId, cand);
      slot.w.postMessage({
        messageType: 3, carId, trackData: this.trackSave,
        carRecording: encodeReplayCodeStored(cand.toggles),
        mountainVertices: captured.mountainVertices || new Float32Array(0),
        mountainOffset: captured.mountainOffset || { x: 0, y: 0, z: 0 },
      });
      slot.w.postMessage({ messageType: 5, carId, targetSimulationTimeFrames: cand.target });
    }
  }
  fillAll() { for (const slot of this.slots) this.fill(slot); }
  onMsg(slot, m) {
    if (!m || m.messageType !== 10 || !m.carStateBuffers) return;
    const last = new Map();
    for (const buf of m.carStateBuffers) {
      const u = new Uint8Array(buf);
      const carId = u[0] | (u[1] << 8) | (u[2] << 16) | (u[3] << 24);
      if (slot.active.has(carId)) last.set(carId, buf);
    }
    for (const [carId, buf] of last) {
      const cand = slot.active.get(carId);
      if (!cand) continue;
      const st = parseCarStateBuf(buf);
      if (cand.onSeed) { cand.onSeed(st, m.carStateBuffers); continue; }
      let done = false, frames = null, cut = false;
      if (st.finished) { done = true; frames = st.finishFrames; }
      else if (st.frames >= cand.target) done = true;
      else if (this.traj && st.frames > 300) {
        const ti = Math.min(this.traj.length - 1, (st.frames / 50) | 0);
        const sp = this.traj[ti];
        if (sp) {
          const dx = st.pos[0] - sp[0], dy = st.pos[1] - sp[1], dz = st.pos[2] - sp[2];
          const nx = this.traj[Math.min(this.traj.length - 1, ti + 1)] || sp;
          const behind = dx * (nx[0] - sp[0]) + dy * (nx[1] - sp[1]) +
            dz * (nx[2] - sp[2]) < 0;
          if (behind && dx * dx + dy * dy + dz * dz > BF_CUT_DIST * BF_CUT_DIST) {
            done = true; cut = true;
          }
        }
      }
      if (done) {
        slot.active.delete(carId);
        try { slot.w.postMessage({ messageType: 4, carId }); } catch (e) {}
        if (this.onDone) this.onDone(cand, frames, cut);
      }
    }
    this.fill(slot);
  }
  // confirma a seed num worker e captura a trajetória (p/ corte por ritmo)
  evalSeed(toggles, cap) {
    const slot = this.slots[0];
    return new Promise((resolve) => {
      const carId = this.nextCarId++;
      const traj = [];
      let settled = false;
      const finish = (v) => {
        if (settled) return;
        settled = true;
        slot.active.delete(carId);
        try { slot.w.postMessage({ messageType: 4, carId }); } catch (e) {}
        resolve(v);
      };
      slot.active.set(carId, { seed: true, target: cap, onSeed: (st, bufs) => {
        for (const buf of bufs) {
          const s2 = parseCarStateBuf(buf);
          if (s2.carId === carId && s2.frames % 50 === 0) traj[s2.frames / 50] = s2.pos;
        }
        if (st.finished) { this.traj = traj; finish(st.finishFrames); }
        else if (st.frames >= cap) finish(null);
      } });
      slot.w.postMessage({
        messageType: 3, carId, trackData: this.trackSave,
        carRecording: encodeReplayCodeStored(toggles),
        mountainVertices: captured.mountainVertices || new Float32Array(0),
        mountainOffset: captured.mountainOffset || { x: 0, y: 0, z: 0 },
      });
      slot.w.postMessage({ messageType: 5, carId, targetSimulationTimeFrames: cap });
      setTimeout(() => finish(null), 180000);
    });
  }
  stop() {
    this.stopped = true;
    for (const slot of this.slots) { try { slot.w.terminate(); } catch (e) {} }
    this.slots = [];
  }
}

class TasBf extends PolyMod {
  init = (pml) => {
    this.pml = pml;
    this.touchingPhysics = true; // speed altera o relógio do sim
    try { blockLeaderboardUploads(); } catch (e) { console.warn("TAS+BF block uploads", e); }
    try { hookWorkers(); } catch (e) { console.warn("TAS+BF worker hook", e); }
    this.bf = null; // {pool, running, evals, best, bestToggles, log, t0}
    this.seedFrames = null;
    this.trackSave = null;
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
      <div class="row"><span class="muted" style="flex:0">Speed</span>
        ${[0.1, 0.25, 0.5, 1, 2, 3].map((x) =>
          `<button data-speed="${x}" class="${gameSpeed === x ? "on" : ""}">${x}x</button>`).join("")}
      </div>
      <div class="muted">Seed: ${this.esc(this.seedInfo || "nenhuma")} · ${total} toggles${captured.init ? " · sim ✓" : " · sim: abra uma pista"}</div>
      ${msg ? `<div class="err">${this.esc(msg)}</div>` : ""}
      <div id="tb-body"></div>`;
    this.sheet.querySelector("#tb-close").onclick = () => this.toggleSheet();
    this.sheet.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => { this.tab = b.dataset.tab; this.render(); }));
    this.sheet.querySelectorAll("[data-speed]").forEach((b) => (b.onclick = () => { setGameSpeed(+b.dataset.speed); this.render(); }));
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
        if (meta.trackData) this.trackSave = await trackDataToSaveString(meta.trackData);
        const lb = await apiGet("leaderboard", { version: "0.6.3", trackId: meta.trackId, skip: 0, amount: 5, onlyVerified: false });
        const entries = lb.entries || [];
        out.innerHTML = `<p>${this.esc(meta.name || "(trackId direto)")}${meta.author ? " — " + this.esc(meta.author) : ""}<br>
          <span class="muted">${meta.trackId.slice(0, 16)}… · ${lb.total ?? entries.length} run(s)</span></p>` +
          (entries.length ? entries.map((en, i) => `
            <div class="entry"><span>#${i + 1} ${fmtMs(en.frames)} · ${this.esc(en.nickname)}${en.verifiedState === 1 ? " ✓" : ""}</span>
            <button data-seed="${en.id}" data-frames="${en.frames}" data-info="#${i + 1} ${fmtMs(en.frames)} ${this.esc(en.nickname)}">Usar seed</button></div>`).join("")
            : "<p>Nenhuma run nessa pista ainda.</p>");
        out.querySelectorAll("[data-seed]").forEach((btn) => (btn.onclick = async () => {
          btn.disabled = true;
          try {
            const recs = await apiGet("recordings", { version: "0.6.3", ids: btn.dataset.seed });
            const rec = recs?.[0]?.recording;
            if (!rec) throw new Error("recording não encontrada");
            this.seed = await decodeReplay(rec);
            this.seedFrames = +btn.dataset.frames || null;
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
    const bf = this.bf;
    const b = this.body(`
      <div class="row">
        <label style="flex:1">Sigma<input id="tb-sigma" type="number" inputmode="numeric" value="8"></label>
        <label style="flex:1">Workers<select id="tb-nw">
          ${[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `<option ${n === this.defaultWorkers() ? "selected" : ""}>${n}</option>`).join("")}</select></label>
        ${bf?.running
          ? `<button id="tb-stop" style="flex:1">■ Parar</button>`
          : `<button id="tb-run" style="flex:1">▶ BF total</button>`}
      </div>
      <div id="tb-bfstat">${this.bfStatHtml()}</div>
      <div class="row">
        <button id="tb-best-tas">Best → TAS</button>
        <button id="tb-best-copy">Copiar best</button>
      </div>
      <p class="muted">Avalia mutações da seed na física real (workers próprios,
      pipeline + corte de candidato longe da seed). Precisa: seed (aba WR) +
      ter aberto uma pista no jogo (captura o sim). Nada vai ao leaderboard.</p>`);
    const runBtn = b.querySelector("#tb-run");
    if (runBtn) runBtn.onclick = () => this.startBf(
      Math.max(1, parseInt(b.querySelector("#tb-sigma").value, 10) || 8),
      parseInt(b.querySelector("#tb-nw").value, 10) || this.defaultWorkers());
    const stopBtn = b.querySelector("#tb-stop");
    if (stopBtn) stopBtn.onclick = () => this.stopBf();
    b.querySelector("#tb-best-tas").onclick = () => {
      if (!this.bf?.bestToggles) return this.render("sem best ainda");
      this.seed = cleanToggles(this.bf.bestToggles);
      this.seedFrames = this.bf.best;
      this.seedInfo = "BF best " + fmtMs(this.bf.best);
      this.tab = "tas"; this.render();
    };
    b.querySelector("#tb-best-copy").onclick = async (e) => {
      if (!this.bf?.bestToggles) return this.render("sem best ainda");
      this.copy(await encodeReplay(this.bf.bestToggles), e.target);
    };
  }

  defaultWorkers() {
    const hc = navigator.hardwareConcurrency || 4;
    return Math.max(2, Math.min(6, hc - 1));
  }

  bfStatHtml() {
    const bf = this.bf;
    if (!bf) return `<p class="muted">BF parado. Best: —</p>`;
    const secs = Math.max(0.1, (Date.now() - bf.t0) / 1000);
    return `<p>Best <b>${bf.best != null ? fmtMs(bf.best) : "—"}</b> ·
      ${bf.evals} evals · <b>${(bf.evals / secs).toFixed(2)}/s</b> ·
      ${bf.nWorkers} workers · ${bf.cuts} cortes ·
      sigma ${bf.sigma}${bf.running ? " · rodando…" : " · parado"}</p>
      ${bf.log ? `<p class="muted">${this.esc(bf.log)}</p>` : ""}`;
  }

  bfRefresh() {
    const el = this.sheet?.querySelector("#tb-bfstat");
    if (el && this.tab === "bf") el.innerHTML = this.bfStatHtml();
  }

  async startBf(sigma, nWorkers) {
    if (!this.seed.some((a) => a.length)) return this.render("sem seed — busque o WR primeiro");
    if (!captured.init) return this.render("sim não capturado — abra uma pista no jogo e tente de novo");
    const trackSave = this.trackSave || captured.trackSave;
    if (!trackSave) return this.render("sem pista — cole o track code na aba WR ou abra a pista no jogo");
    let simUrl = null;
    try { simUrl = this.pml?.getSimURL?.(); }
    catch (e) { return this.render("BF indisponível: getSimURL falhou (" + (e.message || e) + ") — UI/TAS/speed seguem"); }
    if (!simUrl) return this.render("getSimURL indisponível nesta versão do PML");
    this.stopBf(true);
    const pool = new BfPool(simUrl, nWorkers, trackSave);
    const bf = this.bf = {
      pool, running: true, evals: 0, cuts: 0, sigma, nWorkers, t0: Date.now(),
      best: this.seedFrames, bestToggles: cleanToggles(this.seed),
      log: "iniciando workers…", sinceGain: 0, lastRefresh: 0,
    };
    this.render();
    try {
      pool.start();
      const cap = bf.best != null ? bf.best
        : Math.min(180000, Math.max(...bf.bestToggles.flat(), 0) + 10000);
      const seedFrames = await pool.evalSeed(bf.bestToggles, cap);
      if (!bf.running) return;
      if (seedFrames == null) {
        bf.log = "seed não terminou na física (pista errada?)";
        bf.running = false; pool.stop(); return this.render();
      }
      bf.best = seedFrames;
      bf.t0 = Date.now(); // evals/s conta só candidatos
      bf.log = "seed confirmada " + fmtMs(seedFrames);
      pool.makeCand = () => {
        if (!bf.running) return null;
        const cand = mutate(bf.bestToggles, bf.sigma);
        cand.target = bf.best;
        return cand;
      };
      pool.onDone = (cand, frames, cut) => {
        if (!bf.running) return;
        bf.evals++; bf.sinceGain++;
        if (cut) bf.cuts++;
        if (frames != null && frames < bf.best) {
          bf.best = frames;
          bf.bestToggles = cand.toggles;
          bf.sinceGain = 0;
          bf.log = "PB " + fmtMs(frames) + " (" + cand.desc + ")";
        } else if (bf.sinceGain >= 150) {
          bf.sinceGain = 0;
          bf.sigma = bf.sigma > 2 ? Math.max(2, Math.floor(bf.sigma / 2)) : 16;
          bf.log = "sigma → " + bf.sigma;
        }
        const now = Date.now();
        if (now - bf.lastRefresh > 500) { bf.lastRefresh = now; this.bfRefresh(); }
      };
      this.bfRefresh();
      pool.fillAll();
    } catch (err) {
      bf.log = "erro: " + (err.message || err);
      bf.running = false;
      this.render();
    }
  }

  stopBf(silent) {
    if (this.bf) { this.bf.running = false; this.bf.pool.stop(); }
    if (!silent) this.render();
  }
}

export const polyMod = new TasBf();
