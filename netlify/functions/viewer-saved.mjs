// /api/viewer-saved (DP-15, V6): the viewer's saved links. Public, like /api/viewer: a visitor of "See Your WayTuGo in
// Action" saves their design and gets a link (waytugo.com/v/CODE, which waytugo.com's _redirects sends to its viewer
// page with ?saved=CODE); whoever opens the link sees the same design, and can change it from there.
//   POST {visit, config, logo?, photo?, source?}  {code, url}: saved for 12 months (57-viewer-saved.sql viewer_save).
//        logo, photo: the visitor's own pictures as their browser shrank them (data: URLs, PNG or JPEG, up to about
//        1.5 MB each); Scot (2026-11-23): saved with the design, deleted with it. source: the visit's page and utm_
//        words (the campaign), kept with it. The same design saved again by the same visit gets its code back.
//   GET ?code=CODE  {code, config, logo, photo, created_at, expires_at}, counted as an open; 404 {missing} when the
//        code was never saved, was deleted, or is past its 12 months.
// Limits (viewer_save): a visit kept in the last day, 10 saves a visit, 500 a day. Crawlers aren't answered.
import { rpc } from "../lib/sb.mjs";
import { configProblem, savedCode, savedLink } from "../../public/viewer-sample.mjs";
import { cleanSource } from "./viewer.mjs";
import { isRobot } from "../lib/viewer-device.mjs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PIC_RE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/;
const say = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
const WHY = {
  visit: [400, "This preview has expired. Reload the page and try again."],
  "visit-limit": [429, "That's the most links for one visit (10). Your earlier links still work."],
  "daily-limit": [429, "We can't save more links today. Please use Download Image instead."],
  picture: [400, "Your logo or photo couldn't be saved. Try a smaller picture."],
  busy: [503, "Couldn't save just now. Please try again in a minute."],
  bad: [400, "Couldn't save that."],
};

export default async (req) => {
  if (isRobot(req.headers.get("user-agent"))) return say(404, { missing: true });
  if (req.method === "GET") {
    const code = savedCode(new URL(req.url).searchParams.get("code"));
    if (!code) return say(404, { missing: true });
    try {
      const r = await rpc("viewer_saved_open", { p_code: code });
      if (!r || r.missing) return say(404, { missing: true });
      return say(200, r);
    } catch { return say(503, { error: "The saved preview is unavailable right now." }); }
  }
  if (req.method !== "POST") return say(405, { error: "GET or POST." });
  const text = await req.text();
  if (text.length > 4_200_000) return say(413, { error: "Your logo or photo is too large to save. Try a smaller picture." });
  let b; try { b = JSON.parse(text); } catch { return say(400, { error: "Not JSON." }); }
  if (!b || !UUID_RE.test(String(b.visit || ""))) return say(400, { error: "This preview has expired. Reload the page and try again." });
  const problem = configProblem(b.config);
  if (problem) return say(400, { error: problem });
  const pic = (v) => (typeof v === "string" && v.length <= 2_000_000 && PIC_RE.test(v) ? v : null);
  // a picture is kept only when the choices use it (their own logo or photo)
  const logo = b.config.logo === "own" ? pic(b.logo) : null, photo = b.config.photo === "own" ? pic(b.photo) : null;
  try {
    const r = await rpc("viewer_save", { p_visit: b.visit, p_config: b.config, p_logo: logo, p_photo: photo, p_source: cleanSource(b.source) });
    if (r?.error) { const [status, error] = WHY[r.error] || WHY.bad; return say(status, { error }); }
    return say(200, { code: r.code, url: savedLink(r.code), again: !!r.again });
  } catch (e) {
    return say(e.status === 400 ? 400 : 503, { error: "Couldn't save just now. Please try again in a minute." });
  }
};

export const config = { path: "/api/viewer-saved" };
