// V7 (DP-15): the TV page (tv.html, waytugo.com/tv). Gets a 4-digit code (/api/viewer-tv), shows it large, and checks
// every couple of seconds: once a phone enters it in the viewer (Show on a TV), it draws the phone's design here with
// the same sample content as the viewer (viewer-sample.mjs), on the real screen pages (index.html or board.html, in
// preview), scaled to fill the TV. A newer design or new pictures are fetched only when they change. When the phone
// stops (or 2 hours pass without a change) it shows a new code. A code nobody uses is renewed for about an hour, then
// it waits for "Show a new code" (so a TV left on doesn't keep calling the site all day). The screen is kept awake
// where the browser allows it.
import { sampleDirectory, menuDraft, normalizeConfig } from "/viewer-sample.mjs";

const $ = (id) => document.getElementById(id);
const frame = $("scr"), box = $("screen");
const T = { code: "", tv: "", v: 0, pv: 0, config: null, logo: "", photo: "", state: "", timer: 0, codes: 0, failures: 0, boards: new Map() };
const MAX_CODES = 6;   // unused codes in a row (10 minutes each) before waiting for a press

async function api(body) {
  const r = await fetch("/api/viewer-tv", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || String(r.status));
  return d;
}
function schedule(ms) { clearTimeout(T.timer); T.timer = setTimeout(poll, ms); }

async function newCode() {
  clearTimeout(T.timer);
  Object.assign(T, { code: "", tv: "", v: 0, pv: 0, config: null, logo: "", photo: "", state: "waiting" });
  showWait();
  if (T.codes >= MAX_CODES) { $("code").textContent = "····"; $("note").textContent = "Press Show a new code when you're ready."; $("again").hidden = false; $("again").focus(); return; }
  $("again").hidden = true; $("note").textContent = "Getting a code…";
  try {
    const d = await api({ action: "new" });
    Object.assign(T, { code: d.code, tv: d.tv }); T.codes += 1; T.failures = 0;
    $("code").textContent = d.code; $("note").textContent = "This code works for 10 minutes.";
    schedule(2500);
  } catch {
    $("code").textContent = "····"; $("note").textContent = "Couldn't get a code. Trying again…";
    T.timer = setTimeout(newCode, 8000);
  }
}

async function poll() {
  if (!T.code) return;
  let d;
  try {
    const r = await fetch(`/api/viewer-tv?code=${T.code}&tv=${T.tv}&v=${T.v}&pv=${T.pv}`, { cache: "no-store" });
    d = await r.json();
    T.failures = 0;
  } catch {
    T.failures += 1; schedule(Math.min(15000, 3000 * T.failures)); return;   // offline for a moment: keep what's shown
  }
  if (d.state === "gone") { if (T.state === "paired") T.codes = 0; newCode(); return; }   // stopped, or the code ran out
  if (d.state === "waiting") { schedule(2500); return; }
  if (d.state === "paired") {
    if (T.state !== "paired") { T.state = "paired"; T.codes = 0; $("note").textContent = "Connected. Waiting for the design…"; }
    let changed = false;
    if (d.pics) { T.logo = d.logo || ""; T.photo = d.photo || ""; T.pv = d.pics_version; changed = true; }
    if (d.config) { T.config = normalizeConfig(d.config); T.v = d.version; changed = true; }
    if (changed && T.config) draw();
    schedule(1500);
  }
}

function showWait() { $("show").hidden = true; $("wait").hidden = false; frame.removeAttribute("src"); PV.want = ""; }
// ── the screen page, loaded once per kind; it says when it's ready for its draft (as in the viewer)
const PV = { want: "", ready: false };
const isWanted = () => { try { const l = frame.contentWindow.location; return !!PV.want && `${l.pathname}${l.search}` === PV.want; } catch { return false; } };
frame.addEventListener("load", () => { if (isWanted()) { PV.ready = true; send(); } });
window.addEventListener("message", (e) => {
  if (e.origin === location.origin && e.source === frame.contentWindow && (e.data?.type === "preview-ready" || e.data?.type === "layout-ready") && isWanted()) { PV.ready = true; send(); }
});
function draw() {
  const c = T.config, want = c.kind === "menu" ? "/board.html?preview=1" : "/index.html?preview=1";
  $("wait").hidden = true; $("show").hidden = false;
  fit();
  if (PV.want !== want) { PV.want = want; PV.ready = false; frame.setAttribute("src", want); return; }
  send();
}
async function send() {
  const c = T.config; if (!c || !PV.ready) return;
  if (c.kind === "menu") {
    if (!T.boards.has(c.board)) {
      try { const r = await fetch(`/api/viewer-boards?board=${encodeURIComponent(c.board)}`); if (!r.ok) throw new Error(String(r.status)); T.boards.set(c.board, await r.json()); }
      catch { return; }
    }
    if (T.config !== c) return;   // a newer design arrived meanwhile
    frame.contentWindow?.postMessage({ type: "layout-draft", data: menuDraft(T.boards.get(c.board), c, { ownLogo: T.logo }) }, location.origin);
  } else {
    frame.contentWindow?.postMessage({ type: "draft", data: sampleDirectory(c, { ownLogo: T.logo, ownPhoto: T.photo }) }, location.origin);
  }
}
// the screen at its real size (1920 × 1080 or 1080 × 1920), scaled to fill the TV, centred on black
function fit() {
  if (!T.config) return;
  const land = T.config.shape === "landscape", W = land ? 1920 : 1080, H = land ? 1080 : 1920;
  const s = Math.min(window.innerWidth / W, window.innerHeight / H);
  Object.assign(box.style, { width: `${Math.round(W * s)}px`, height: `${Math.round(H * s)}px` });
  Object.assign(frame.style, { width: `${W}px`, height: `${H}px`, transform: `scale(${s})` });
}
window.addEventListener("resize", fit);

// ── full screen (a press is needed in most browsers), and the screen kept awake
$("full").addEventListener("click", () => { document.documentElement.requestFullscreen?.().catch(() => {}); awake(); });
document.addEventListener("fullscreenchange", () => { $("full").hidden = !!document.fullscreenElement; });
$("again").addEventListener("click", () => { T.codes = 0; newCode(); awake(); });
let lock = null;
async function awake() { try { if (!lock && navigator.wakeLock) { lock = await navigator.wakeLock.request("screen"); lock.addEventListener?.("release", () => { lock = null; }); } } catch { /* not here */ } }
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") awake(); });
// leaving the page gives the code up (and ends a pairing): the phone sees the TV has gone
window.addEventListener("pagehide", () => { if (T.code && T.tv) navigator.sendBeacon?.("/api/viewer-tv", new Blob([JSON.stringify({ action: "stop", code: T.code, tv: T.tv })], { type: "application/json" })); });

awake();
newCode();
window.TV = T;   // for the browser checks
