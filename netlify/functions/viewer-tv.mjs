// /api/viewer-tv (DP-15, V7): the viewer's Show on a TV. Public, like /api/viewer. A TV (tv.html, at waytugo.com/tv)
// gets a 4-digit code and a secret; the visitor's phone enters the code in the viewer and sends its design; the TV
// checks every couple of seconds and draws what's newer. Only fingerprints of the secrets are kept (58-viewer-tv.sql).
//   POST {action: "new"}                               the TV: {code, tv, expires_at}
//   GET  ?code=&tv=&v=&pv=                             the TV: {state: waiting|paired|gone, version, pics_version,
//                                                      config? (newer than v), pics?, logo?, photo? (newer than pv)}
//   POST {action: "pair", code, visit}                 the phone: {phone} (the code works once)
//   POST {action: "show", code, phone, config, pics, logo, photo}
//                                                      the phone: the design shown; the pictures only when they change
//                                                      (pics: true), and only the ones the design uses: {version}
//   POST {action: "stop", code, phone | tv}            Stop showing (or the TV giving up its code): deleted, pictures and all
// Scot (2026-11-23): the visitor's own logo and photo go to the TV only once paired, and are deleted with the pairing;
// anyone in the public viewer, with limits (a code unused after 10 minutes, one phone per code, 5 wrong codes a visit,
// 300 TVs at once); a pairing ends with Stop showing or 2 hours without a change. Crawlers get nothing.
import { createHash, randomBytes } from "node:crypto";
import { rpc } from "../lib/sb.mjs";
import { configProblem } from "../../public/viewer-sample.mjs";
import { isRobot } from "../lib/viewer-device.mjs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CODE_RE = /^[0-9]{4}$/, SECRET_RE = /^[0-9a-f]{48}$/;
const PIC_RE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/;
const say = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
const hash = (secret) => createHash("sha256").update(`viewer-tv|${secret}`).digest("hex");
const code = (v) => String(v ?? "").replace(/\D/g, "");
const PAIR = {
  unknown: [404, "That code isn't showing on a TV. Check the number on the TV screen."],
  used: [409, "That code is already in use. If it's your TV, press Show a new code on it."],
  tries: [429, "Too many wrong codes. Please wait a few minutes and try again."],
  visit: [400, "This preview has expired. Reload the page and try again."],
  bad: [400, "Couldn't connect to the TV."],
};

export default async (req) => {
  if (isRobot(req.headers.get("user-agent"))) return say(404, { state: "gone" });
  try {
    if (req.method === "GET") {
      const u = new URL(req.url).searchParams, c = code(u.get("code")), tv = u.get("tv") || "";
      if (!CODE_RE.test(c) || !SECRET_RE.test(tv)) return say(200, { state: "gone" });
      const r = await rpc("viewer_tv_poll", { p_code: c, p_tv_hash: hash(tv), p_version: Math.max(0, Number(u.get("v")) | 0), p_pics_version: Math.max(0, Number(u.get("pv")) | 0) });
      return say(200, r || { state: "gone" });
    }
    if (req.method !== "POST") return say(405, { error: "GET or POST." });
    const text = await req.text();
    if (text.length > 4_200_000) return say(413, { error: "Your logo or photo is too large to show on the TV. Try a smaller picture." });
    let b; try { b = JSON.parse(text); } catch { return say(400, { error: "Not JSON." }); }
    const c = code(b?.code);
    if (b?.action === "new") {
      const tv = randomBytes(24).toString("hex");
      const r = await rpc("viewer_tv_new", { p_tv_hash: hash(tv) });
      if (!r?.code) return say(503, { error: "The TV page is busy right now. Please try again in a minute." });
      return say(200, { code: r.code, tv, expires_at: r.expires_at });
    }
    if (b?.action === "pair") {
      if (!UUID_RE.test(String(b.visit || ""))) return say(400, { error: PAIR.visit[1] });
      if (!CODE_RE.test(c)) return say(400, { error: "The code is the 4 digits on the TV screen." });
      const phone = randomBytes(24).toString("hex");
      const why = await rpc("viewer_tv_pair", { p_code: c, p_visit: b.visit, p_phone_hash: hash(phone) });
      if (why) { const [status, error] = PAIR[why] || PAIR.bad; return say(status, { error }); }
      return say(200, { code: c, phone });
    }
    if (b?.action === "show") {
      if (!CODE_RE.test(c) || !SECRET_RE.test(String(b.phone || ""))) return say(410, { error: "gone" });
      const problem = configProblem(b.config);
      if (problem) return say(400, { error: problem });
      const pic = (v, used) => (used && typeof v === "string" && v.length <= 2_000_000 && PIC_RE.test(v) ? v : null);
      const pics = b.pics === true;
      const r = await rpc("viewer_tv_show", { p_code: c, p_phone_hash: hash(b.phone), p_config: b.config, p_pics: pics,
        p_logo: pics ? pic(b.logo, b.config.logo === "own") : null, p_photo: pics ? pic(b.photo, b.config.photo === "own") : null });
      if (r?.error === "gone") return say(410, { error: "gone" });
      if (r?.error) return say(400, { error: "Your logo or photo couldn't be shown on the TV. Try a smaller picture." });
      return say(200, { version: r.version });
    }
    if (b?.action === "stop") {
      const secret = String(b.phone || b.tv || "");
      if (CODE_RE.test(c) && SECRET_RE.test(secret)) await rpc("viewer_tv_stop", { p_code: c, p_hash: hash(secret) });
      return say(200, { ok: true });
    }
    return say(400, { error: "Unknown action." });
  } catch (e) {
    return say(e.status === 400 ? 400 : 503, { error: "Couldn't reach the TV just now. Please try again in a minute." });
  }
};

export const config = { path: "/api/viewer-tv" };
