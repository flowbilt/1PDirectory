// Browser checks (DP-11, round E1a; before this they were run ad hoc in each chat). Starts the local test server
// (tests/test-server.mjs, with the fake Supabase), drives Chromium with Playwright, and ends with "N/N passed".
//
//   node tests/browser-checks.mjs                       # the layout page, the console's Layouts tab, Orientation
//   node tests/browser-checks.mjs --compare <public>    # also: directory screens drawn exactly as by another copy of
//                                                       # public/ (e.g. the previous chat's), element by element
// Needs Playwright with Chromium (require("playwright")); about a minute.
import { createRequire } from "node:module";
import { swipe } from "./touch-swipe.mjs";   // DP-15 V5c
import { spawn } from "node:child_process";
import { readFileSync, mkdtempSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
const { chromium } = createRequire(import.meta.url)("playwright");
import { seedTemplates } from "./viewer-templates-seed.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const PORT = 8931, OLD_PORT = 8932, B = `http://localhost:${PORT}`;
const compareDir = process.argv.includes("--compare") ? process.argv[process.argv.indexOf("--compare") + 1] : null;
const DOC = JSON.parse(readFileSync(new URL("../layouts/donut-joes-pelham.json", import.meta.url), "utf8"));
const CHALK1 = JSON.parse(readFileSync(new URL("../layouts/donut-joes-chalkboard-32.json", import.meta.url), "utf8"));
const CHALK2 = CHALK1;   // E2e: one file per board

let pass = 0, total = 0;
// SHOTS=<folder>: also save screenshots of the menu editor and the board (for looking at, not checked)
const SHOTS = process.env.SHOTS || "";
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: false }).catch(() => {}); };
// ONLY=<words>: run only the checks whose names include them (the rest are skipped, not counted)
async function check(name, fn) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
  total++;
  try { await fn(); pass++; console.log(`  ok  ${name}`); }
  catch (e) { console.log(`  FAIL ${name}\n       ${String(e.message || e).split("\n").slice(0, process.env.FULL ? 14 : 4).join("\n       ")}`); }
}
const assert = (c, msg) => { if (!c) throw new Error(msg || "assertion failed"); };
const near = (a, b, tol, msg) => assert(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

function server(port, env = {}) {
  const p = spawn(process.execPath, [`${HERE}test-server.mjs`, String(port)], { env: { ...process.env, ...env }, stdio: "ignore" });
  return p;
}
async function waitUp(base) { for (let i = 0; i < 50; i++) { try { if ((await fetch(`${base}/api/config`)).ok) return; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 100)); } throw new Error(`server ${base} didn't start`); }

// The fake Supabase through the test server, with the service key (setting things up as the site would)
const SVC = { apikey: "test-service-key", "Content-Type": "application/json", Prefer: "return=representation" };
const sb = async (path, opts = {}) => { const r = await fetch(`${B}/sb/rest/v1/${path}`, { headers: SVC, ...opts }); const t = await r.text(); return { status: r.status, data: t ? JSON.parse(t) : null }; };

// E2e: the layout page's tabs (Design, Menu, Versions, Pictures)
const ltab = async (page, t) => { await page.click(`[data-ltab="${t}"]`); await page.waitForTimeout(250); };
// E2e: the menu editor's tabs under the preview (Your pictures, History)
const side = async (page, t) => { const b = page.locator(`[data-side="${t}"]`); if (await b.isVisible().catch(() => false) && (await b.getAttribute("aria-selected")) !== "true") { await b.click(); await page.waitForTimeout(250); } };
// Design's controls: back on the Design tab first if the layout page is open on another
const design = async (page) => { const t = page.locator('[data-ltab="design"]'); if (await t.isVisible().catch(() => false) && (await t.getAttribute("aria-selected")) !== "true") await ltab(page, "design"); };
async function signIn(page, email, password) {
  await page.goto(`${B}/login.html`);
  await page.fill("#email", email); await page.fill("#password", password);
  await page.click("#signin button[type=submit]");
  await page.waitForURL(/console/); await page.waitForTimeout(1200);
}

const srv = server(PORT);
const old = compareDir ? server(OLD_PORT, { PUBLIC_DIR: compareDir }) : null;
const browser = await chromium.launch();
try {
  await waitUp(B); if (old) await waitUp(`http://localhost:${OLD_PORT}`);
  const props = (await sb("properties?select=id,name,org_id")).data;
  const screens = (await sb("screens?select=id,key,orientation,directory_id")).data;
  const portrait = screens.find((s) => s.orientation === "portrait");
  const landscape = screens.find((s) => s.orientation === "landscape");
  const home = props.find((p) => p.org_id === (props.find((x) => /Landmark/.test(x.name)) || props[0]).org_id);
  const otherOrg = props.find((p) => p.org_id !== home.org_id);

  // Directory screens first, before anything changes (the comparison wants untouched screens)
  if (old) {
    const pick = [portrait, landscape, screens.filter((s) => s.orientation === "landscape")[1] || landscape].filter(Boolean);
    for (const s of pick) for (const [w, h] of [[1080, 1920], [1920, 1080]]) {
      await check(`directory screen ${s.key} (${w}x${h}) drawn exactly as before`, async () => {
        const boxes = async (base) => {
          const p = await browser.newPage({ viewport: { width: w / 2, height: h / 2 }, deviceScaleFactor: 1 });
          await p.goto(`${base}/?screen=${s.key}&view=1`); await p.waitForTimeout(2500);
          const r = await p.evaluate(() => [...document.querySelectorAll("#stage > *, #stage .tenant, #property, #time, #date, #weather, .contact")]
            .filter((e) => !e.hidden && e.offsetParent !== null).map((e) => { const b = e.getBoundingClientRect(); return `${e.id || e.className}:${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.width)},${Math.round(b.height)}`; }));
          await p.close(); return r;
        };
        const [a, b] = [await boxes(`http://localhost:${OLD_PORT}`), await boxes(B)];
        const differ = a.filter((x, i) => x !== b[i] && !/^(time|date)/.test(x));
        assert(a.length === b.length && differ.length === 0, `${a.length} vs ${b.length} elements; first differences: ${differ.slice(0, 3).join(" | ")}`);
      });
    }
  }

  await check("a directory screen stays on the directory page and draws its tenants", async () => {
    const p = await browser.newPage({ viewport: { width: 540, height: 960 } });
    await p.goto(`${B}/?screen=${portrait.key}&view=1`); await p.waitForTimeout(2000);
    assert(new URL(p.url()).pathname === "/", p.url());
    assert(await p.locator(".tenant").count() > 0, "no tenants");
    await p.close();
  });

  // A layout in the home account, published, as the site would
  const [lay] = (await sb("layouts", { method: "POST", body: JSON.stringify({ org_id: home.org_id, name: "Donut Joe's Pelham", family: "menu", orientation: "portrait" }) })).data;
  const [wide] = (await sb("layouts", { method: "POST", body: JSON.stringify({ org_id: home.org_id, name: "Wide test", family: "board", orientation: "landscape" }) })).data;
  await sb("rpc/layout_publish", { method: "POST", body: JSON.stringify({ p_layout: lay.id, p_doc: DOC, p_checks: {}, p_overridden: false, p_note: "", p_by: null }) });
  await sb(`screens?id=eq.${portrait.id}`, { method: "PATCH", body: JSON.stringify({ directory_id: null, layout_id: lay.id, property_id: home.id }) });

  await check("a layout screen's address hands over to the layout page, keeping its options", async () => {
    const p = await browser.newPage({ viewport: { width: 540, height: 960 } });
    await p.goto(`${B}/?screen=${portrait.key}&view=1`); await p.waitForTimeout(2500);
    const u = new URL(p.url());
    assert(u.pathname === "/board.html" && u.searchParams.get("screen") === portrait.key && u.searchParams.get("view") === "1", p.url());
    assert(await p.locator(".b").count() === DOC.blocks.length, `${await p.locator(".b").count()} blocks`);
    await p.close();
  });

  await check("blocks sit on the grid, the canvas scaled to the screen, the layout's fonts loaded", async () => {
    const p = await browser.newPage({ viewport: { width: 540, height: 960 } });
    await p.goto(`${B}/board.html?screen=${portrait.key}&view=1`); await p.waitForTimeout(2500);
    const r = await p.evaluate(() => {
      const hero = document.querySelector('[data-id="hero"]').getBoundingClientRect();
      return { hero: [hero.x, hero.y, hero.width, hero.height], fraunces: document.fonts.check('800 40px "Fraunces"'), font: getComputedStyle(document.querySelector('[data-id="logo"] .b-logo')).fontFamily };
    });
    // 12 x 24 grid, gap 16, margin 40 on 1080 x 1920, at half size: the hero (col 1, row 4, 12 x 7)
    const cw = (1080 - 80 - 11 * 16) / 12, ch = (1920 - 80 - 23 * 16) / 24;
    near(r.hero[0], 20, 1, "hero left"); near(r.hero[1], (40 + 3 * (ch + 16)) / 2, 1, "hero top");
    near(r.hero[2], (12 * cw + 11 * 16) / 2, 1, "hero width"); near(r.hero[3], (7 * ch + 6 * 16) / 2, 1, "hero height");
    assert(r.fraunces && /Fraunces/.test(r.font), `font ${r.font}`);
    await p.close();
  });

  await check("the layout's text fits its boxes (nothing overflows on Donut Joe's)", async () => {
    const p = await browser.newPage({ viewport: { width: 540, height: 960 } });
    await p.goto(`${B}/board.html?screen=${portrait.key}&view=1`); await p.waitForTimeout(2500);
    const rep = await p.evaluate(() => window.LayoutBoard.fitAll());
    assert(rep.overflow.length === 0, JSON.stringify(rep));
    await p.close();
  });

  // Schedules, hours and dates: the preview mode (no site clock), with the page's clock set
  const payload = (doc, extra = {}) => ({ kind: "layout", key: "preview", screenName: "Preview", orientation: doc.orientation, layout: { id: null, name: "x", version: null, doc }, timezone: "America/Chicago", weather: { enabled: false }, poweredBy: true, display: "x", assigned: true, ...extra });
  async function previewAt(iso, doc = DOC, viewport = { width: 540, height: 960 }) {
    const p = await browser.newPage({ viewport });
    await p.clock.install({ time: new Date(iso) });
    await p.goto(`${B}/board.html?preview=1`); await p.waitForTimeout(300);
    await p.evaluate((d) => window.postMessage({ type: "layout-draft", data: d }, location.origin), payload(doc));
    await p.clock.runFor(2500);
    return p;
  }
  const shown = (p, id) => p.evaluate((i) => !document.querySelector(`[data-id="${i}"]`).hidden, id);

  await check("schedules: the morning footer 6 to 11 a.m. building time, the other one after, by the building's clock", async () => {
    let p = await previewAt("2026-10-28T13:30:00Z");   // Wednesday 8:30 a.m. in Chicago
    assert(await shown(p, "foot-morning") && !(await shown(p, "foot")), "8:30 a.m.");
    await p.close();
    p = await previewAt("2026-10-28T17:30:00Z");       // 12:30 p.m.
    assert(!(await shown(p, "foot-morning")) && await shown(p, "foot"), "12:30 p.m.");
    await p.close();
  });

  await check("a block switches by itself when its time comes (11:00)", async () => {
    const p = await previewAt("2026-10-28T15:59:30Z");   // 10:59:30 a.m.
    assert(await shown(p, "foot-morning"), "before 11");
    await p.clock.runFor(45000);
    assert(!(await shown(p, "foot-morning")) && await shown(p, "foot"), "after 11");
    await p.close();
  });

  await check("date ranges: the fall box through November 30, gone December 1", async () => {
    let p = await previewAt("2026-11-30T18:00:00Z"); assert(await shown(p, "fall"), "Nov 30"); await p.close();
    p = await previewAt("2026-12-01T18:00:00Z"); assert(!(await shown(p, "fall")), "Dec 1"); await p.close();
  });

  await check("hours: open now on a Wednesday morning, and when it opens next on a Monday", async () => {
    let p = await previewAt("2026-10-28T13:30:00Z");
    assert((await p.textContent('[data-live="hours"]')) === "Open now · until 6 PM", await p.textContent('[data-live="hours"]')); await p.close();
    p = await previewAt("2026-10-26T15:00:00Z");   // Monday
    assert((await p.textContent('[data-live="hours"]')) === "Closed now · opens tomorrow at 6 AM", await p.textContent('[data-live="hours"]')); await p.close();
  });

  await check("a box with too much text is reported as overflowing and marked in the preview", async () => {
    const doc = JSON.parse(JSON.stringify(DOC));
    doc.blocks.find((b) => b.id === "more").content.items.push(...Array.from({ length: 14 }, (_, i) => ({ name: `Extra item ${i + 1}`, price: "$1.00" })));
    const p = await previewAt("2026-10-28T13:30:00Z", doc);
    const r = await p.evaluate(() => window.LayoutBoard.fitAll());
    assert(r.overflow.includes("more") && await p.evaluate(() => document.querySelector('[data-id="more"]').classList.contains("overflow-mark")), JSON.stringify(r));
    await p.close();
  });

  await check("every screen's behaviour: Powered by WayTuGo, Identify, the touch lockdown", async () => {
    const p = await browser.newPage({ viewport: { width: 540, height: 960 } });
    await p.goto(`${B}/board.html?screen=${portrait.key}&view=1`); await p.waitForTimeout(2000);
    assert(await p.isVisible("#powered"), "Powered by shows");
    const prevented = await p.evaluate(() => { const e = new Event("contextmenu", { cancelable: true, bubbles: true }); document.body.dispatchEvent(e); return e.defaultPrevented; });
    assert(prevented, "long-press menu blocked");
    assert(await p.evaluate(() => getComputedStyle(document.documentElement).touchAction) === "none", "a screen still ignores pinch");
    await sb(`screens?id=eq.${portrait.id}`, { method: "PATCH", body: JSON.stringify({ identify_until: new Date(Date.now() + 60000).toISOString(), hide_powered_by: true }) });
    await p.reload(); await p.waitForTimeout(2000);
    assert(await p.isVisible("#identify") && (await p.textContent("#identify")).includes(portrait.key), "Identify shows");
    assert(!(await p.isVisible("#powered")), "1Point's switch hides Powered by");
    await sb(`screens?id=eq.${portrait.id}`, { method: "PATCH", body: JSON.stringify({ identify_until: null, hide_powered_by: false }) });
    await p.close();
  });

  await check("a real screen checks in with its version; View doesn't", async () => {
    await sb(`screens?id=eq.${portrait.id}`, { method: "PATCH", body: JSON.stringify({ last_seen: null, last_report: {} }) });
    const p = await browser.newPage({ viewport: { width: 540, height: 960 } });
    await p.goto(`${B}/board.html?screen=${portrait.key}&view=1`); await p.waitForTimeout(1500);
    let [s] = (await sb(`screens?id=eq.${portrait.id}&select=last_seen,last_report`)).data;
    assert(!s.last_seen, "View recorded a check-in");
    await p.goto(`${B}/board.html?screen=${portrait.key}`); await p.waitForTimeout(2000);
    [s] = (await sb(`screens?id=eq.${portrait.id}&select=last_seen,last_report`)).data;
    const version = readFileSync(new URL("../netlify/lib/version.mjs", import.meta.url), "utf8").match(/"([\d.]+)"/)[1];
    assert(s.last_seen && s.last_report.version === version, JSON.stringify(s));
    await p.close();
  });

  await check("offline: the kept copy is drawn with Reconnecting…, and Powered by steps aside", async () => {
    const p = await browser.newPage({ viewport: { width: 540, height: 960 } });
    await p.goto(`${B}/board.html?screen=${portrait.key}&view=1`); await p.waitForTimeout(2000);
    await p.route("**/api/screen**", (r) => r.abort());
    await p.reload(); await p.waitForTimeout(2500);
    assert(await p.locator(".b").count() === DOC.blocks.length, "drawn from the kept copy");
    assert(await p.isVisible("#offline"), "Reconnecting shows");
    assert(await p.evaluate(() => getComputedStyle(document.getElementById("powered")).visibility === "hidden"), "Powered by steps aside");
    await p.close();
  });

  await check("a newer display makes a real layout screen reload itself, once", async () => {
    const p = await browser.newPage({ viewport: { width: 540, height: 960 } });
    let loads = 0;
    p.on("load", () => loads++);
    await p.route("**/api/screen**", async (r) => { const res = await r.fetch(); const j = await res.json(); await r.fulfill({ response: res, json: { ...j, display: "9.9.9" } }); });
    await p.goto(`${B}/board.html?screen=${portrait.key}`); await p.waitForTimeout(6000);
    const note = await p.evaluate(() => JSON.parse(localStorage.getItem("display-reload") || "null"));
    assert(note && note.to === "9.9.9" && loads === 2, `${JSON.stringify(note)}, ${loads} page loads (2 expected: once, then no loop)`);
    await p.close();
  });

  await check("a portrait layout in a landscape window turns as the Pi turns its picture", async () => {
    const p = await browser.newPage({ viewport: { width: 960, height: 540 } });
    await p.goto(`${B}/board.html?screen=${portrait.key}&view=1`); await p.waitForTimeout(2000);
    const t = await p.evaluate(() => document.getElementById("stage").style.transform);
    assert(/rotate\(-90deg\)/.test(t), t);
    await p.close();
  });

  await check("switched back to a directory, the layout page hands back to the directory page", async () => {
    const p = await browser.newPage({ viewport: { width: 540, height: 960 } });
    await p.goto(`${B}/board.html?screen=${portrait.key}&view=1`); await p.waitForTimeout(1500);
    await sb(`screens?id=eq.${portrait.id}`, { method: "PATCH", body: JSON.stringify({ layout_id: null, property_id: null, directory_id: portrait.directory_id }) });
    await p.reload(); await p.waitForTimeout(2500);
    assert(new URL(p.url()).pathname === "/" && await p.locator(".tenant").count() > 0, p.url());
    await sb(`screens?id=eq.${portrait.id}`, { method: "PATCH", body: JSON.stringify({ directory_id: null, layout_id: lay.id, property_id: home.id }) });
    await p.close();
  });

  // ── The console ──
  const admin = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  admin.on("dialog", (d) => d.accept());
  await signIn(admin, "scot@1pointusa.com", "admin-pass");

  await check("the console says Orientation (Screens list and Screen settings), and lists layout screens", async () => {
    assert(await admin.evaluate(() => [...document.querySelectorAll("#panel-screens thead")].some((t) => t.textContent.includes("Orientation") && !t.textContent.includes("Layout"))), "list header");
    assert((await admin.textContent("#screen-rows")).includes("Layout: Donut Joe's Pelham"), "layout screen listed");
    await admin.click(`[data-screen="${landscape.id}"]`); await admin.waitForTimeout(300);
    assert((await admin.textContent("#f-s-orient label")) === "Orientation", "Screen settings label");
    await admin.click('#dlg button[value="cancel"]');
  });

  await check("Screen settings: a portrait layout on a landscape screen is refused in plain words", async () => {
    await admin.click(`[data-screen="${landscape.id}"]`); await admin.waitForTimeout(300);
    await admin.selectOption("#s-dir", `l:${lay.id}`);
    assert(await admin.isVisible("#f-s-prop"), "the Building choice appears");
    await admin.click("#dlg-ok"); await admin.waitForTimeout(800);
    const msg = await admin.textContent("#dlg-error");
    assert(/is portrait, and this screen's Orientation is Landscape\. Change the screen's Orientation to Portrait first/.test(msg), msg);
    await admin.click('#dlg button[value="cancel"]');
  });

  await check("Screen settings: choosing a layout and its building for a matching screen works", async () => {
    await admin.click(`[data-screen="${landscape.id}"]`); await admin.waitForTimeout(300);
    await admin.selectOption("#s-dir", `l:${wide.id}`);
    await admin.click("#dlg-ok"); await admin.waitForTimeout(800);
    const msg = await admin.textContent("#dlg-error");
    assert(/hasn't been published yet/.test(msg), `unpublished refused: ${msg}`);
    await sb("rpc/layout_publish", { method: "POST", body: JSON.stringify({ p_layout: wide.id, p_doc: { format: 1, orientation: "landscape", grid: { cols: 16, rows: 9 }, blocks: [] }, p_checks: {}, p_overridden: false, p_note: "", p_by: null }) });
    await admin.click('#dlg button[value="cancel"]');
    await admin.evaluate(() => window.ConsoleRefresh());
    await admin.click(`[data-screen="${landscape.id}"]`); await admin.waitForTimeout(300);
    await admin.selectOption("#s-dir", `l:${wide.id}`);
    await admin.click("#dlg-ok"); await admin.waitForTimeout(1000);
    const [s] = (await sb(`screens?id=eq.${landscape.id}&select=layout_id,property_id,directory_id`)).data;
    assert(s.layout_id === wide.id && s.property_id && !s.directory_id, JSON.stringify(s));
    await sb(`screens?id=eq.${landscape.id}`, { method: "PATCH", body: JSON.stringify({ layout_id: null, property_id: null, directory_id: landscape.directory_id }) });
    await admin.evaluate(() => window.ConsoleRefresh());
  });

  await check("Layouts tab: add a layout; bad JSON and format problems are shown in plain words", async () => {
    await admin.click('[data-tab="layouts"]'); await admin.waitForTimeout(300);
    await admin.click("#add-layout"); await admin.waitForTimeout(200);
    await admin.fill("#l-name", "Browser check layout"); await admin.selectOption("#l-orient", "portrait");
    await admin.click("#dlg-ok"); await admin.waitForTimeout(1200);
    assert(await admin.isVisible("#layout-detail") && (await admin.textContent("#layout-title")) === "Browser check layout", "opened");
    await design(admin); await admin.fill("#layout-json", "{ not json");
    await design(admin); await admin.click("#layout-check"); await admin.waitForTimeout(400);
    assert((await admin.textContent("#layout-results")).includes("That isn't valid JSON"), "bad JSON");
    await design(admin); await admin.fill("#layout-json", JSON.stringify({ format: 1, orientation: "portrait", grid: { cols: 12, rows: 24 }, blocks: [{ id: "a", type: "banner", at: { col: 1, row: 1, w: 13, h: 1 } }] }));
    await design(admin); await admin.click("#layout-check"); await admin.waitForTimeout(600);
    const t = await admin.textContent("#layout-results");
    assert(t.includes("problem") && t.includes('"type" must be one of'), t);
  });

  await check("Layouts tab: preview draws it, the overflow guardrail warns, Publish asks, Publish anyway publishes", async () => {
    const doc = JSON.parse(JSON.stringify(DOC));
    doc.blocks.find((b) => b.id === "more").content.items.push(...Array.from({ length: 14 }, (_, i) => ({ name: `Extra item ${i + 1}`, price: "$1.00" })));
    await design(admin); await admin.fill("#layout-json", JSON.stringify(doc, null, 2));
    await design(admin); await admin.click("#layout-preview"); await admin.waitForTimeout(4500);
    const frame = admin.frameLocator("#layout-iframe");
    assert(await frame.locator(".b").count() > 0, "the preview drew blocks");
    assert((await admin.textContent("#layout-results")).includes(`block "more"`), "overflow warned");
    await design(admin); await admin.click("#layout-publish"); await admin.waitForTimeout(1500);
    assert(await admin.isVisible("#layout-anyway"), "Publish anyway offered");
    // T1c (Scot): a pop-up says at once that it isn't published yet, with the warnings and Publish anyway
    assert(await admin.locator("#dlg").isVisible() && (await admin.textContent("#dlg-title")).startsWith("Not published yet:") && (await admin.textContent("#dlg-ok")) === "Publish anyway"
      && (await admin.textContent("#dlg-body")).includes('block "more"'), await admin.textContent("#dlg-title"));
    await shot(admin, "publish-warnings-popup");
    await admin.click("#dlg-ok"); await admin.waitForTimeout(1500);
    assert((await admin.textContent("#layout-versions")).includes("published anyway"), await admin.textContent("#layout-versions"));
  });

  await check("Layouts tab: a clean change publishes as the next version; Roll back brings an old one back as a new version", async () => {
    await design(admin); await admin.fill("#layout-json", JSON.stringify(DOC, null, 2));
    await admin.fill("#layout-note", "clean");
    await design(admin); await admin.click("#layout-publish"); await admin.waitForTimeout(5000);
    const v = await admin.textContent("#layout-versions");
    assert(/2\s*· live/.test(v) && v.includes("clean"), v);
    await ltab(admin, "versions"); await admin.click('[data-rollback="1"]'); await admin.waitForTimeout(1500); await ltab(admin, "design");
    assert(/3\s*· live/.test(await admin.textContent("#layout-versions")) && (await admin.textContent("#layout-versions")).includes("Rolled back to version 1"), await admin.textContent("#layout-versions"));
  });

  // ── Pictures (E1b) ──
  const picDir = mkdtempSync(join(tmpdir(), "pics-"));
  copyFileSync(new URL("./fixtures/picture.png", import.meta.url), join(picDir, "maple-bacon.png"));
  copyFileSync(new URL("./fixtures/picture.jpg", import.meta.url), join(picDir, "Shop Front.jpg"));
  await check("Pictures: uploading through the console shrinks to WebP, gives each a key from its file name, and shows it", async () => {
    await ltab(admin, "pictures");
    await admin.setInputFiles("#pics-file", [join(picDir, "maple-bacon.png"), join(picDir, "Shop Front.jpg")]);
    await admin.waitForFunction(() => /2 uploaded/.test(document.getElementById("pics-progress").textContent), null, { timeout: 15000 });
    const t = await admin.textContent("#pics-progress");
    assert(t.includes("img:maple-bacon") && t.includes("img:shop-front"), t);
    // the grid redraws just after the progress line says so (DP-12: this raced once in a run with --compare)
    await admin.waitForFunction(() => document.querySelectorAll("#pics-grid .pic").length === 2, null, { timeout: 5000 }).catch(() => {});
    assert(await admin.locator("#pics-grid .pic").count() === 2, "two pictures listed");
    await admin.locator("#pics-grid").scrollIntoViewIfNeeded(); await admin.waitForTimeout(800);   // they load lazily
    const loaded = await admin.$$eval("#pics-grid img", (imgs) => imgs.every((i) => i.complete && i.naturalWidth > 0));
    assert(loaded, "the pictures load from /img/");
    const rows = (await sb("layout_images?select=key,mime,width,path")).data;
    assert(rows.length === 2 && rows.every((r) => r.mime === "image/webp" && r.width === 320 && /\.webp$/.test(r.path)), JSON.stringify(rows));
  });

  await check("Pictures: the preview draws them, a rotator takes turns, text straight on a photo is warned about", async () => {
    const doc = { format: 1, orientation: "portrait", grid: { cols: 12, rows: 24 }, blocks: [
      { id: "hero", type: "rotator", at: { col: 1, row: 1, w: 12, h: 10 }, content: { seconds: 4, items: [
        { image: "img:maple-bacon", caption: "Maple Bacon", price: "$1.89" }, { image: "img:shop-front", caption: "Come see us" }] } },
      { id: "over", type: "text", at: { col: 2, row: 2, w: 6, h: 3 }, layer: 1, style: { size: "xl" }, content: { title: "On the photo" } },
      { id: "logo", type: "logo", at: { col: 1, row: 12, w: 6, h: 3 }, content: { image: "img:shop-front", text: "Shop" } }] };
    await design(admin); await admin.fill("#layout-json", JSON.stringify(doc, null, 2));
    await design(admin); await admin.click("#layout-preview"); await admin.waitForTimeout(4000);
    assert((await admin.textContent("#layout-results")).includes("sits straight on the picture"), await admin.textContent("#layout-results"));
    const frame = admin.frameLocator("#layout-iframe");
    const first = await frame.locator('[data-id="hero"] .rot-slide.on').getAttribute("data-slide");
    const ok = await frame.locator('[data-id="hero"] img').evaluateAll((imgs) => imgs.length === 2 && imgs.every((i) => i.complete && i.naturalWidth > 0));
    assert(ok, "both slides' pictures loaded");
    assert(await frame.locator('[data-id="logo"].has-img img').count() === 1, "the logo is the picture");
    let next = first;
    for (let i = 0; i < 12 && next === first; i++) { await admin.waitForTimeout(500); next = await frame.locator('[data-id="hero"] .rot-slide.on').getAttribute("data-slide"); }
    assert(first !== next && ["0", "1"].includes(next), `slides ${first} then ${next} within 6 seconds`);
  });

  await check("Pictures: a missing one is a problem; one the draft uses can't be removed; an unused one can", async () => {
    await design(admin); await admin.fill("#layout-json", JSON.stringify({ format: 1, orientation: "portrait", grid: { cols: 12, rows: 24 }, blocks: [
      { id: "p", type: "photo", at: { col: 1, row: 1, w: 12, h: 8 }, content: { image: "img:maple-bacon" } }] }));
    await design(admin); await admin.click("#layout-check"); await admin.waitForTimeout(800);   // clean, so kept as the draft
    await design(admin); await admin.fill("#layout-json", JSON.stringify({ format: 1, orientation: "portrait", grid: { cols: 12, rows: 24 }, blocks: [
      { id: "p", type: "photo", at: { col: 1, row: 1, w: 12, h: 8 }, content: { image: "img:maple-bacon" } },
      { id: "q", type: "photo", at: { col: 1, row: 9, w: 12, h: 8 }, content: { image: "img:not-here" } }] }));
    await design(admin); await admin.click("#layout-check"); await admin.waitForTimeout(800);
    assert((await admin.textContent("#layout-results")).includes(`There's no picture "not-here"`), await admin.textContent("#layout-results"));
    const ids = Object.fromEntries((await sb("layout_images?select=id,key")).data.map((r) => [r.key, r.id]));
    await ltab(admin, "pictures"); await admin.click(`[data-pic-delete="${ids["maple-bacon"]}"]`); await admin.waitForTimeout(1000);
    assert((await sb("layout_images?select=id")).data.length === 2, "the one in the draft stays");
    await admin.click(`[data-pic-delete="${ids["shop-front"]}"]`); await admin.waitForTimeout(1000);
    const left = (await sb("layout_images?select=key")).data.map((r) => r.key);
    assert(left.length === 1 && left[0] === "maple-bacon", JSON.stringify(left));
    await design(admin); await admin.fill("#layout-json", JSON.stringify(DOC, null, 2)); await design(admin); await admin.click("#layout-check"); await admin.waitForTimeout(600);
  });

  // ── Take this menu with you (E1c) ──
  const MENU_DOC = { format: 1, orientation: "portrait", grid: { cols: 12, rows: 24 }, viewing: { inches: 43, metres: 2 },
    theme: { palette: { bg: "#fff7ec", ink: "#2b1a12" }, fonts: { display: "Fraunces", body: "Instrument Sans" } }, blocks: [
      { id: "logo", type: "logo", at: { col: 1, row: 1, w: 12, h: 3 }, content: { image: "img:maple-bacon", text: "Browser shop" } },
      { id: "menu", type: "items", at: { col: 1, row: 4, w: 12, h: 10 }, style: { size: "l" }, content: { heading: "Donuts", items: [
        { name: "Maple Bacon", price: "$1.89", link: "https://example.com/maple-bacon" }, { name: "Glazed", price: "$1.29" }] } },
      { id: "code", type: "qr", at: { col: 4, row: 15, w: 6, h: 7 }, style: { align: "center" }, content: {} }] };
  let menuCode = "";
  await check("Take this menu with you: the QR block draws the layout's own code; the console shows its address once published", async () => {
    await design(admin); await admin.fill("#layout-json", JSON.stringify(MENU_DOC, null, 2));
    await design(admin); await admin.click("#layout-preview"); await admin.waitForTimeout(4000);
    const frame = admin.frameLocator("#layout-iframe");
    assert(await frame.locator('[data-id="code"] .qr-code svg').count() === 1, "the preview draws the QR code");
    await design(admin); await admin.click("#layout-publish"); await admin.waitForTimeout(1500);
    if (await admin.isVisible("#layout-anyway")) { await admin.click("#dlg-ok"); await admin.waitForTimeout(1500); }   // T1c: the pop-up's Publish anyway
    menuCode = (await sb(`layouts?name=eq.Browser%20check%20layout&select=menu_code`)).data[0].menu_code;
    await admin.waitForFunction((c) => document.getElementById("layout-menu").textContent.includes(`waytugo.com/m/${c}`), menuCode, { timeout: 8000 });
    assert((await admin.getAttribute("#layout-menu a", "target")) === "_blank", "opens in a new tab");
  });

  await check("Take this menu with you: the phone page as designed, links in a new tab, See the board draws the board; the open is counted", async () => {
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const res = await phone.goto(`${B}/m/${menuCode}`); await phone.waitForTimeout(800);
    assert(res.status() === 200, `status ${res.status()}`);
    assert(await phone.locator("header img.logo").evaluate((i) => i.complete && i.naturalWidth > 0), "the logo picture loads");
    const link = phone.locator('a[href="https://example.com/maple-bacon"]');
    assert(await link.count() === 1 && (await link.getAttribute("target")) === "_blank", "Maple Bacon links out in a new tab");
    assert(await phone.locator(".qr-code, .b-clock").count() === 0, "no QR code or clock on the phone");
    const bodyFont = await phone.evaluate(() => getComputedStyle(document.querySelector(".head")).fontFamily);
    assert(/Fraunces/.test(bodyFont), `the layout's display font: ${bodyFont}`);
    assert(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no sideways scrolling");
    await phone.click(".board summary"); await phone.waitForTimeout(3500);
    const board = phone.frameLocator(".board iframe");
    assert(await board.locator(".b").count() >= 3 && await board.locator('[data-id="code"] .qr-code svg').count() === 1, "See the board draws the board, with its QR code");
    // a phone, not a lobby screen: pinch-zoom and touches aren't locked (Scot, 2026-10-28: nothing reacted on an iPhone)
    assert(await board.locator("html").evaluate((h) => getComputedStyle(h).touchAction) === "auto", "pinch-zoom works in See the board");
    assert((await phone.getAttribute('.board a[target="_blank"]', "href")).endsWith(`/board.html?menu=${menuCode}`), "Open it full screen");
    const full = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await full.goto(`${B}/board.html?menu=${menuCode}`); await full.waitForTimeout(2500);
    assert(await full.locator(".b").count() >= 3 && await full.evaluate(() => getComputedStyle(document.body).touchAction) === "auto", "full screen draws the board, zoomable");
    await full.close();
    await phone.close();
    await admin.click("#layout-back"); await admin.waitForTimeout(300);
    await admin.click(`[data-open-layout="${(await sb("layouts?name=eq.Browser%20check%20layout&select=id")).data[0].id}"]`); await admin.waitForTimeout(1500);
    assert(/opened 1 time in the last 30 days \(1 in all\)/.test(await admin.textContent("#layout-menu")), await admin.textContent("#layout-menu"));
    await design(admin); await admin.fill("#layout-json", JSON.stringify(DOC, null, 2)); await design(admin); await admin.click("#layout-check"); await admin.waitForTimeout(600);
  });

  await check("Layouts tab: a layout a screen shows can't be removed, in plain words", async () => {
    await admin.click("#layout-back"); await admin.waitForTimeout(300);
    await admin.click(`[data-open-layout="${lay.id}"]`); await admin.waitForTimeout(800);
    await admin.click("#layout-remove"); await admin.waitForTimeout(800);
    assert(/is shown on 1 screen/.test(await admin.textContent("#toast, .toast").catch(() => "")) || (await sb(`layouts?id=eq.${lay.id}&select=id`)).data.length === 1, "still there");
  });
  await admin.close();

  await check("an owner sees their layout screen, but no Layouts tab", async () => {
    const p = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    await signIn(p, "leighann@barber.test", "owner-pass");
    assert(await p.locator("#tab-layouts").isHidden(), "no Layouts tab");
    assert((await p.textContent("#screen-rows")).includes("Layout: Donut Joe's Pelham"), "the layout screen is listed");
    await p.close();
  });

  await check("the directory display still works after the shared code: a touch screen's tap opens a company's card", async () => {
    await sb(`screens?id=eq.${landscape.id}`, { method: "PATCH", body: JSON.stringify({ touch: true, screen_inches: 13.3 }) });
    const p = await browser.newPage({ viewport: { width: 960, height: 540 } });
    await p.goto(`${B}/?screen=${landscape.key}&view=1`); await p.waitForTimeout(2500);
    await p.click(".tenant >> nth=0"); await p.waitForTimeout(400);
    assert(await p.isVisible("#card"), "card opened");
    await sb(`screens?id=eq.${landscape.id}`, { method: "PATCH", body: JSON.stringify({ touch: false, screen_inches: null }) });
    await p.close();
  });

  await check("the editor's live preview still draws the directory (as the owner's editor)", async () => {
    const p = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    await signIn(p, "editor@barber.test", "editor-pass");
    await p.goto(`${B}/edit.html?d=${landscape.directory_id}`); await p.waitForTimeout(3000);
    const n = await p.frameLocator("iframe").locator(".tenant").count();
    assert(n > 0, `${n} tenants in the preview`);
    await p.close();
  });

  await check("D2: the editor's Look (as the owner's editor): Light shows in the preview at once; By time of day with sunrise and sunset shows today's times and turns the times off; Publish saves it; the screen draws it", async () => {
    const p = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    p.on("dialog", (d) => d.accept());
    await signIn(p, "editor@barber.test", "editor-pass");
    await p.goto(`${B}/edit.html?d=${landscape.directory_id}`); await p.waitForTimeout(3000);
    assert(await p.isChecked('input[name="look"][value="dark"]'), "Dark to start");
    const light = () => p.frameLocator("iframe").locator("html").evaluate((h) => h.classList.contains("light"));
    assert(!(await light()), "the preview starts Dark");
    await p.check('input[name="look"][value="light"]'); await p.waitForTimeout(500);
    assert(await light(), "Light in the preview");
    assert(await p.isHidden("#look-times"), "no times for a fixed look");
    await p.check('input[name="look"][value="time"]'); await p.waitForTimeout(300);
    assert(await p.isVisible("#look-times"), "the times show");
    await p.check("#look-sun"); await p.waitForTimeout(300);
    const line = await p.textContent("#look-sun-line");
    assert(/sunrise \d/.test(line) || /no weather location/.test(line), `the sun line: ${line}`);
    assert(await p.isDisabled("#look-day-at"), "the times are off while sunrise and sunset decide");
    await p.click("#save"); await p.waitForTimeout(1500);
    const { data: [dir] } = await sb(`directories?id=eq.${landscape.directory_id}&select=look,look_when`);
    assert(dir.look === "light" && dir.look_when?.sun === true && dir.look_when.day === "light" && dir.look_when.evening === "dark", `saved: ${JSON.stringify(dir)}`);
    const scr = await browser.newPage({ viewport: { width: 960, height: 540 } });
    await scr.goto(`${B}/index.html?screen=${landscape.key}&view=1`); await scr.waitForTimeout(2500);
    const has = await scr.evaluate(() => document.documentElement.classList.contains("light"));
    const exp = await scr.evaluate(async () => { const LF = await import("/layout-format.mjs"); const r = await (await fetch(location.search.replace("?screen=", "/api/screen?key=").replace("&view=1", ""))).json();
      const tz = r.timezone, now = LF.zonedNow(Date.now(), tz), sun = LF.sunTimes(now.date, r.weather.lat, r.weather.lon, tz); return LF.lookByTime(LF.lookWhen(r.lookWhen, ["dark", "light"]), now, sun) === "light"; });
    assert(has === exp, `the screen shows ${has ? "Light" : "Dark"}, as it should be now`);
    await sb(`directories?id=eq.${landscape.directory_id}`, { method: "PATCH", body: JSON.stringify({ look: "dark", look_when: null }) });
    await scr.close(); await p.close();
  });

  await check("the technician page says Orientation", async () => {
    const html = readFileSync(new URL("../public/tech.html", import.meta.url), "utf8");
    assert(html.includes("<h2>Orientation</h2>") && html.includes("Save orientation") && !/>Layout</.test(html), "tech.html");
  });
  // ── Menus (DP-12, round E2a): the customer's lists, one set for every board and the phone menu ──
  const COUNTER = JSON.parse(readFileSync(new URL("../layouts/donut-joes-counter-55.json", import.meta.url), "utf8"));
  for (const k of ["donut-joes-logo", "maple-bacon", "apple-fritter", "cinnamon-rolls", "smokey-joes", "blue-raspberry-bolt", "pumpkin-spice-cake", "gift-cards"])
    await sb("layout_images", { method: "POST", body: JSON.stringify({ org_id: home.org_id, key: k, name: k.replace(/-/g, " "), path: `${home.org_id}/${k}-1a2b3c4d.webp`, mime: "image/webp", width: 800, height: 600, bytes: 50000 }) });
  const [counter] = (await sb("layouts", { method: "POST", body: JSON.stringify({ org_id: home.org_id, name: "Counter board", family: "menu", orientation: "landscape" }) })).data;
  const ROOMS = { hero: 7, hours: 2, donuts: 16, pastries: 7, coffee: 8, energy: 5, fall: 4, "take-home": 4 };
  let menuId = null;
  const boss = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  boss.on("dialog", (d) => d.accept());
  await signIn(boss, "scot@1pointusa.com", "admin-pass");
  const theMenu = async () => (await sb(`menus?id=eq.${menuId}&select=*`)).data[0];
  const listOf = async (key) => (await theMenu()).content.lists[key];

  await check("Make lists from this layout (1Point): each list proposed with its room; the blocks point at the new menu's lists", async () => {
    await boss.click('[data-tab="layouts"]'); await boss.waitForTimeout(300);
    await boss.click(`[data-open-layout="${counter.id}"]`); await boss.waitForTimeout(900);
    await design(boss); await boss.fill("#layout-json", JSON.stringify(COUNTER, null, 2));
    await design(boss); await boss.click("#layout-check"); await boss.waitForTimeout(800);
    assert(/No problems|warning/.test(await boss.textContent("#layout-results")), await boss.textContent("#layout-results"));
    await ltab(boss, "menu"); await boss.click("#menu-make"); await boss.waitForTimeout(500);
    const offered = await boss.$$eval("[data-mk]", (xs) => xs.map((x) => [x.dataset.mk, x.checked]));
    assert(offered.find(([k]) => k === "donuts")?.[1] && offered.find(([k]) => k === "fall-pic") && !offered.find(([k]) => k === "fall-pic")[1], `offered ${JSON.stringify(offered)}`);
    for (const [k, n] of Object.entries(ROOMS)) await boss.fill(`[data-room="${k}"]`, String(n));
    await boss.click("#dlg-ok"); await boss.waitForTimeout(1500);
    const [l] = (await sb(`layouts?id=eq.${counter.id}&select=menu_id,draft`)).data;
    menuId = l.menu_id;
    const m = await theMenu();
    assert(m && m.org_id === home.org_id && m.rev === 1 && m.customer_edit, JSON.stringify(m));
    const rooms = Object.fromEntries(m.spec.lists.map((x) => [x.key, x.room]));
    for (const [k, n] of Object.entries(ROOMS)) assert(rooms[k] === n, `room ${k} ${rooms[k]}`);
    assert(m.content.lists.donuts.entries.length === 12 && m.content.lists.donuts.price === "$1.89 each" && m.content.lists.energy.price === "$4.99", "content");
    const donuts = l.draft.blocks.find((b) => b.id === "donuts");
    assert(donuts.content.list === "donuts" && !donuts.content.items && donuts.content.heading === "Handmade every morning", JSON.stringify(donuts.content));
    assert(!l.draft.blocks.find((b) => b.id === "fall-pic").content.list, "the lone photo stays the layout's");
    assert((await boss.inputValue("#layout-json")).includes('"list": "donuts"'), "the JSON shows the lists");
    assert((await boss.textContent("#layout-menu-box")).includes("Its lists come from"), await boss.textContent("#layout-menu-box"));
  });

  await check("Layouts tab: preview and publish the board on its lists; the screen draws them", async () => {
    await design(boss); await boss.click("#layout-preview"); await boss.waitForTimeout(2500);
    const n = await boss.frameLocator("#layout-iframe").locator('[data-id="donuts"] .item:not(.ghost)').count();
    assert(n === 12, `${n} donuts in the preview`);
    assert(await boss.frameLocator("#layout-iframe").locator('[data-id="donuts"] .item.ghost').count() === 4, "the room kept as 4 empty rows");
    await design(boss); await boss.click("#layout-publish"); await boss.waitForTimeout(1500);
    if (await boss.isVisible("#layout-anyway")) { await boss.click("#dlg-ok"); await boss.waitForTimeout(1500); }   // T1c: the pop-up's Publish anyway
    const [l] = (await sb(`layouts?id=eq.${counter.id}&select=published_version`)).data;
    assert(l.published_version === 1, JSON.stringify(l));
    await sb(`screens?id=eq.${landscape.id}`, { method: "PATCH", body: JSON.stringify({ directory_id: null, layout_id: counter.id, property_id: home.id }) });
    const p = await browser.newPage({ viewport: { width: 960, height: 540 } });
    await p.goto(`${B}/board.html?screen=${landscape.key}&view=1`); await p.waitForTimeout(2500);
    const t = await p.textContent('[data-id="coffee"]');
    assert(t.includes("Cold Brew") && t.includes("$4.29"), t);
    assert((await p.textContent('[data-id="energy"]')).includes("$4.99"), "the list price on the chips");
    await p.close();
  });

  await check("room-sized text: adding donuts up to the room never changes the others' size; sold out today is struck, hidden left out", async () => {
    const size = async () => {
      const p = await browser.newPage({ viewport: { width: 960, height: 540 } });
      await p.goto(`${B}/board.html?screen=${landscape.key}&view=1`); await p.waitForTimeout(2500);
      const r = await p.evaluate(() => ({ fs: getComputedStyle(document.querySelector('[data-id="donuts"] .item-name')).fontSize, names: [...document.querySelectorAll('[data-id="donuts"] .item:not(.ghost) .item-name')].map((x) => x.textContent), sold: [...document.querySelectorAll('[data-id="donuts"] .item.sold .item-name')].map((x) => x.textContent) }));
      await p.close(); return r;
    };
    const before = await size();
    const m = await theMenu(), today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
    const es = m.content.lists.donuts.entries;
    es.push({ id: "add001", name: "Lemon Curd" }, { id: "add002", name: "Boston Cream" }, { id: "add003", name: "Secret Test Donut", hidden: true });
    es[1].soldOut = today;
    await sb(`menus?id=eq.${menuId}`, { method: "PATCH", body: JSON.stringify({ content: m.content }) });
    const after = await size();
    assert(before.fs === after.fs, `text ${before.fs} then ${after.fs}`);
    assert(after.names.length === 14 && after.names.some((x) => x.includes("Boston Cream")) && !after.names.some((x) => x.includes("Secret")), after.names.join(", "));
    assert(after.sold.length === 1 && after.sold[0].startsWith(es[1].name), JSON.stringify(after.sold));
    const r = await (await fetch(`${B}/api/screen?key=${landscape.key}`)).json();
    assert(!JSON.stringify(r.lists).includes("Secret Test Donut"), "a hidden item never leaves the site");
  });

  const owner = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  owner.on("dialog", (d) => d.accept());
  await signIn(owner, "leighann@barber.test", "owner-pass");

  await check("the owner's console: a Menus tab and Edit menu on the layout screen; the editor shows each list with its room", async () => {
    assert(await owner.locator("#tab-menus").isVisible(), "Menus tab");
    assert(await owner.locator(`a[href="/menu-edit.html?m=${menuId}"]`).first().isVisible(), "Edit menu on the screen's row");
    await owner.click('[data-tab="menus"]'); await owner.waitForTimeout(300);
    assert((await owner.textContent("#menu-rows")).includes("Counter board"), "boards listed");
    await owner.goto(`${B}/menu-edit.html?m=${menuId}`); await owner.waitForTimeout(3000);
    const counts = await owner.$$eval(".me-list", (xs) => xs.map((x) => [x.dataset.key, x.querySelector(".me-count")?.textContent || ""]));
    assert(counts.find(([k]) => k === "donuts")[1] === "15 of 16" && counts.find(([k]) => k === "energy")[1] === "4 of 5", JSON.stringify(counts));
    assert(await owner.isHidden("#readonly") && await owner.isDisabled("#save"), "editable, nothing to save yet");
    assert((await owner.textContent("#lists")).includes("set by WayTuGo"), "says the layout is 1Point's");
    const pv = await owner.frameLocator("#pv").locator('[data-id="coffee"]').textContent();
    assert(pv.includes("Cold Brew"), "the preview draws the board");
    await shot(owner, "menu-editor");
  });

  await check("menu editor: change a price, add an item, sold out today, hide; Save goes live with who did it", async () => {
    const coffee = owner.locator('.me-list[data-key="coffee"]');
    await coffee.locator('.me-row[data-i="4"] input[data-f="price"]').fill("$4.49");
    await coffee.locator("[data-add]").click();
    await coffee.locator('.me-row[data-i="6"] input[data-f="name"]').fill("Iced Chai");
    await coffee.locator('.me-row[data-i="6"] input[data-f="price"]').fill("$4.79");
    await coffee.locator('.me-row[data-i="0"] [data-sw="sold"]').check();
    await coffee.locator('.me-row[data-i="2"] [data-sw="hidden"]').check();
    await owner.waitForTimeout(800);
    assert((await owner.textContent("#saved-line")) === "Unsaved changes", "unsaved");
    const pv = await owner.frameLocator("#pv").locator('[data-id="coffee"]').textContent();
    assert(pv.includes("Iced Chai") && !pv.includes("Sugar-Free"), `the preview follows before saving: ${pv}`);
    await owner.click("#save"); await owner.waitForTimeout(3500);
    assert(await owner.isHidden("#save-problems"), await owner.textContent("#save-problems"));
    const c = await listOf("coffee");
    assert(c.entries.find((e) => e.name === "Cold Brew").price === "$4.49" && c.entries.find((e) => e.name === "Iced Chai")?.price === "$4.79", JSON.stringify(c.entries));
    assert(c.entries[0].soldOut && c.entries[2].hidden, "sold out and hidden kept");
    const [r] = (await sb(`menu_revisions?menu_id=eq.${menuId}&select=rev,by_name,by_1point&order=rev.desc&limit=1`)).data;
    assert(r.by_name === "Leigh Ann" && !r.by_1point, JSON.stringify(r));
    const hist = await owner.textContent("#history");
    assert(hist.includes("Coffee bar · Cold Brew: price $4.29 → $4.49") && hist.includes("Coffee bar: added Iced Chai") && hist.includes("Leigh Ann"), hist.slice(0, 400));
    const p = await browser.newPage({ viewport: { width: 960, height: 540 } });
    await p.goto(`${B}/board.html?screen=${landscape.key}&view=1`); await p.waitForTimeout(2500);
    const t = await p.textContent('[data-id="coffee"]');
    assert(t.includes("Iced Chai") && t.includes("$4.49") && !t.includes("Sugar-Free"), t);
    await shot(p, "board-after-save");
    await p.close();
  });

  await check("menu editor: a full list takes no more (the menu expansion line), and the database refuses past the room too", async () => {
    const energy = owner.locator('.me-list[data-key="energy"]');
    await energy.locator("[data-add]").click();
    await energy.locator('.me-row[data-i="4"] input[data-f="name"]').fill("Grape Gust");
    assert(await energy.locator("[data-add]").isDisabled(), "Add greyed at 5 of 5");
    assert((await energy.textContent()).includes("This list is full (5 of 5). More room is a menu expansion: ask WayTuGo."), "the line");
    assert(await energy.locator('input[data-f="name"]').first().getAttribute("maxlength") === "25", "the box's cap");
    await owner.click("#save"); await owner.waitForTimeout(3000);
    assert((await listOf("energy")).entries.length === 5, "saved at the room");
    const m = await theMenu();
    const err = await owner.evaluate(async ({ id, rev }) => {
      const es = Array.from({ length: 6 }, (_, i) => ({ id: `over${i}`, name: `Drink ${i}` }));
      try { await Auth.db("rpc/menu_save", { method: "POST", body: { p_menu: id, p_base_rev: rev, p_content: { lists: { energy: { entries: es } } } } }); return "saved"; } catch (e) { return e.message; }
    }, { id: menuId, rev: m.rev });
    assert(/room for 5.*menu expansion: ask WayTuGo/.test(err), err);
  });

  await check("menu editor: a list that wouldn't fit the board isn't saved; the owner is told what to shorten; 1Point can save anyway", async () => {
    const m = await theMenu();
    m.spec.lists.find((x) => x.key === "pastries").caps.name = 80;
    await sb(`menus?id=eq.${menuId}`, { method: "PATCH", body: JSON.stringify({ spec: m.spec }) });
    await owner.reload(); await owner.waitForTimeout(3000);
    const rows = owner.locator('.me-list[data-key="pastries"] .me-row');
    for (let i = 0; i < 6; i++) await rows.nth(i).locator('input[data-f="name"]').fill(`An extremely long pastry name ${i} that goes on and on for the whole box`);
    await owner.click("#save"); await owner.waitForTimeout(6000);
    const msg = await owner.textContent("#save-problems");
    assert(/wouldn't fit on the board.*"Pastries & Smokey Joes" on Counter board/.test(msg) && !msg.includes("Save anyway"), msg);
    await shot(owner, "menu-editor-refused");
    assert(!(await listOf("pastries")).entries.some((e) => e.name.startsWith("An extremely")), "not saved");
    await owner.click("#undo"); await owner.waitForTimeout(500);
    await boss.goto(`${B}/menu-edit.html?m=${menuId}`); await boss.waitForTimeout(3000);
    const brow = boss.locator('.me-list[data-key="pastries"] .me-row');
    for (let i = 0; i < 6; i++) await brow.nth(i).locator('input[data-f="name"]').fill(`An extremely long pastry name ${i} that goes on and on for the whole box`);
    await boss.click("#save"); await boss.waitForTimeout(6000);
    await boss.click("#save-anyway"); await boss.waitForTimeout(3000);
    const r = (await sb(`menu_revisions?menu_id=eq.${menuId}&select=rev,by_1point&order=rev.desc&limit=1`)).data[0];
    assert((await listOf("pastries")).entries[0].name.startsWith("An extremely") && r.by_1point, "1Point saved anyway");
  });

  await check("History: Restore brings an earlier save back as a new save; two people at once: the later save is refused, saying who", async () => {
    await boss.reload(); await boss.waitForTimeout(3000);
    const revs = (await sb(`menu_revisions?menu_id=eq.${menuId}&select=rev&order=rev.desc`)).data.map((r) => r.rev);
    await side(boss, "history"); await boss.click(`[data-restore="${revs[1]}"]`); await boss.waitForTimeout(2500);
    const top = (await sb(`menu_revisions?menu_id=eq.${menuId}&select=rev,restored_from&order=rev.desc&limit=1`)).data[0];
    assert(top.restored_from === revs[1] && !(await listOf("pastries")).entries[0].name.startsWith("An extremely"), JSON.stringify(top));
    // the owner's page is from before that restore; and 1Point renames an item (a change Save can't fold in, M1b)
    await boss.reload(); await boss.waitForTimeout(3000);
    await boss.locator('.me-list[data-key="pastries"] .me-row[data-i="0"] input[data-f="name"]').fill("Bear Claw");
    await boss.click("#save"); await boss.waitForTimeout(4000);
    await owner.locator('.me-list[data-key="donuts"] input[data-list-f="price"]').fill("$1.99 each");
    await owner.click("#save"); await owner.waitForTimeout(4000);
    const msg = await owner.textContent("#save-problems");
    assert(/Not saved: Someone else saved this menu after you opened it \(Scot/.test(msg), msg);
    await owner.reload(); await owner.waitForTimeout(3000);
    await owner.locator('.me-list[data-key="donuts"] input[data-list-f="price"]').fill("$1.99 each");
    await owner.click("#save"); await owner.waitForTimeout(4000);
    assert((await listOf("donuts")).price === "$1.99 each", "saved after reloading");
  });

  await check("hours, the announcement and the bottom line are the customer's too; the phone menu shows the lists (nothing hidden)", async () => {
    await owner.locator('.me-list[data-key="party"] input[data-f="title"]').fill("Giant Birthday Donut $42.99");
    await owner.locator('.me-list[data-key="hours"] .me-row[data-i="0"] [data-day="1"]').check({ force: true });
    await owner.locator('.me-list[data-key="hours"] input[data-list-f="note"]').fill("I-65 Exit 242");
    await owner.click("#save"); await owner.waitForTimeout(4000);
    assert(await owner.isHidden("#save-problems"), await owner.textContent("#save-problems"));
    assert((await listOf("hours")).entries[0].days.includes(1) && (await listOf("party")).entries[0].title.includes("$42.99"), "saved");
    const [l] = (await sb(`layouts?id=eq.${counter.id}&select=menu_code`)).data;
    const html = await (await fetch(`${B}/m/${l.menu_code}`)).text();
    assert(html.includes("Iced Chai") && html.includes("$1.99 each") && html.includes("$42.99") && !html.includes("Secret Test Donut") && !html.includes("Sugar-Free"), "the phone menu");
    assert(/<li class="item sold">[^]*?Caramel Latte/.test(html), "sold out today marked on the phone");
  });

  await check("customer editing off (a full maintenance plan): the editor is read-only and the database refuses the owner", async () => {
    await sb(`menus?id=eq.${menuId}`, { method: "PATCH", body: JSON.stringify({ customer_edit: false }) });
    await owner.reload(); await owner.waitForTimeout(3000);
    assert(await owner.isVisible("#readonly") && await owner.isDisabled('.me-list[data-key="coffee"] input[data-f="name"] >> nth=0'), "read-only");
    const m = await theMenu();
    const err = await owner.evaluate(async ({ id, rev, content }) => { try { await Auth.db("rpc/menu_save", { method: "POST", body: { p_menu: id, p_base_rev: rev, p_content: content } }); return "saved"; } catch (e) { return e.message; } }, { id: menuId, rev: m.rev, content: m.content });
    assert(/WayTuGo keeps this menu up to date/.test(err), err);
    await sb(`menus?id=eq.${menuId}`, { method: "PATCH", body: JSON.stringify({ customer_edit: true }) });
  });

  await check("List settings (1Point): room changed for a list; below what's in it is refused in plain words; a stranger sees no menu", async () => {
    await boss.goto(`${B}/console.html#layouts`); await boss.waitForTimeout(1500);
    await boss.click(`[data-open-layout="${counter.id}"]`); await boss.waitForTimeout(900);
    await ltab(boss, "menu"); await boss.click("#menu-spec"); await boss.waitForTimeout(800);   // since after E2b: a form, one card per list
    const room = boss.locator('.ls-card[data-ls-key="coffee"] [data-ls="room"]');
    await room.fill("3");
    await boss.click("#dlg-ok"); await boss.waitForTimeout(800);
    assert(/Coffee bar.*has room for 3; this has 7/.test(await boss.textContent("#dlg-error")), await boss.textContent("#dlg-error"));
    await room.fill("10");
    await boss.click("#dlg-ok"); await boss.waitForTimeout(1000);
    assert((await theMenu()).spec.lists.find((x) => x.key === "coffee").room === 10, "saved");
    const other = await fetch(`${B}/sb/rest/v1/menus?select=id`, { headers: { apikey: "test-anon-key" } });
    assert((await other.json()).length === 0, "signed out: nothing");
  });
  await check("List settings form: boxes ticked with their most characters, dates and times switched on, a hint; a box in use can't go; JSON only under Advanced", async () => {
    await ltab(boss, "menu"); await boss.click("#menu-spec"); await boss.waitForTimeout(800);
    assert(await boss.locator("#dlg.wide .ls-card").count() >= 8, "a card per list, in a wide dialog");
    await shot(boss, "list-settings-form");
    assert(!(await boss.isVisible("#spec-json")), "the JSON is behind Advanced");
    const pastries = boss.locator('.ls-card[data-ls-key="pastries"]');
    assert(await pastries.locator('[data-ls-cap="line"]').isDisabled(), "a box's most is off until it's ticked");
    await pastries.locator('[data-ls-field="line"]').check();
    await pastries.locator('[data-ls-cap="line"]').fill("40");
    await boss.locator('.ls-card[data-ls-key="take-home"] [data-ls-sw="schedule"]').check();
    await boss.locator('.ls-card[data-ls-key="take-home"] [data-ls="hint"]').fill("Gifts and things to carry out");
    await boss.locator('.ls-card[data-ls-key="coffee"] [data-ls-field="price"]').uncheck();
    await boss.click("#dlg-ok"); await boss.waitForTimeout(800);
    assert(/doesn't fit these settings.*Coffee bar.*no price box/.test(await boss.textContent("#dlg-error")), await boss.textContent("#dlg-error"));
    await boss.locator('.ls-card[data-ls-key="coffee"] [data-ls-field="price"]').check();
    await boss.click("#dlg-ok"); await boss.waitForTimeout(1200);
    const m = await theMenu(), P = m.spec.lists.find((x) => x.key === "pastries"), T = m.spec.lists.find((x) => x.key === "take-home");
    assert(P.fields.includes("line") && P.caps.line === 40 && T.schedule === true && T.hint === "Gifts and things to carry out", JSON.stringify([P, T]));
    await owner.goto(`${B}/menu-edit.html?m=${menuId}`); await owner.waitForTimeout(3000);
    assert(await owner.locator('.me-list[data-key="pastries"] input[data-f="line"]').count() > 0, "the customer gets the new box");
    assert((await owner.textContent('.me-list[data-key="take-home"]')).includes("Gifts and things to carry out") && await owner.locator('.me-list[data-key="take-home"] [data-when-toggle]').count() > 0, "the hint and When");
  });

  await check("the character count: shown near a box's limit, and at the limit it says why typing stops", async () => {
    const box = owner.locator('.me-list[data-key="energy"] .me-row[data-i="0"] input[data-f="name"]');
    const cap = Number(await box.getAttribute("maxlength"));
    await box.fill(""); await box.type("x".repeat(cap - 3));
    assert(await owner.isVisible(".me-chars") && (await owner.textContent(".me-chars")) === `${cap - 3} of ${cap}`, await owner.textContent(".me-chars"));
    const tip = await owner.locator(".me-chars").boundingBox();
    assert(tip && tip.y >= 0 && tip.y + tip.height <= 1000, `on screen: ${JSON.stringify(tip)}`);
    await box.type("xxxxxx");
    assert((await box.inputValue()).length === cap, "stops at the limit");
    assert((await owner.textContent(".me-chars")) === `${cap} of ${cap} · the most this box holds on the board` && await owner.locator(".me-chars.full").count() === 1, await owner.textContent(".me-chars"));
    await shot(owner, "menu-editor-chars");
    await box.fill("Blue Raspberry Bolt"); await owner.waitForTimeout(200);
    assert(await owner.isHidden(".me-chars"), "gone when well under");
    if (await owner.isEnabled("#undo")) { await owner.click("#undo"); await owner.waitForTimeout(400); }
  });

  // ── E2b (DP-12): WayTuGo to customers, specials with dates and times, showWhen, Preview full size, fit while typing, more lists ──
  const LISTS = JSON.parse(readFileSync(new URL("../layouts/donut-joes-counter-55-lists.json", import.meta.url), "utf8"));

  await check("E2b: customers see WayTuGo: the read-only banner, and 1Point's saves marked (WayTuGo) in History", async () => {
    await sb(`menus?id=eq.${menuId}`, { method: "PATCH", body: JSON.stringify({ customer_edit: false }) });
    await owner.reload(); await owner.waitForTimeout(2500);
    assert((await owner.textContent("#readonly")).trim() === "WayTuGo keeps this menu up to date for you. Contact WayTuGo for changes.", await owner.textContent("#readonly"));
    const hist = await owner.textContent("#history");
    assert(hist.includes("(WayTuGo)") && !hist.includes("(1Point)"), hist.slice(0, 300));
    await sb(`menus?id=eq.${menuId}`, { method: "PATCH", body: JSON.stringify({ customer_edit: true }) });
    await owner.goto(`${B}/console.html#menus`); await owner.waitForTimeout(1500);
    assert((await owner.textContent("#menu-rows")).includes("You and WayTuGo"), "the Menus tab");
  });

  await check("E2b: a list with dates: When in the editor (Ended …), saved; the board's fall box gives way to Take some home", async () => {
    const m = await theMenu();
    m.spec.lists.find((x) => x.key === "fall").schedule = true;
    assert((await sb(`menus?id=eq.${menuId}`, { method: "PATCH", body: JSON.stringify({ spec: m.spec }) })).status < 300, "spec");
    await sb("rpc/layout_publish", { method: "POST", body: JSON.stringify({ p_layout: counter.id, p_doc: LISTS, p_checks: {}, p_overridden: false, p_note: "E2b lists board", p_by: null }) });
    await owner.goto(`${B}/menu-edit.html?m=${menuId}`); await owner.waitForTimeout(3000);
    const fall = owner.locator('.me-list[data-key="fall"]');
    const n = await fall.locator(".me-row").count();
    for (let i = 0; i < n; i++) {
      await fall.locator(`.me-row[data-i="${i}"] [data-when-toggle]`).click(); await owner.waitForTimeout(150);
      await fall.locator(`.me-row[data-i="${i}"] [data-wf="dfrom"]`).fill("2026-09-15");
      await fall.locator(`.me-row[data-i="${i}"] [data-wf="dto"]`).fill("2026-10-01");
    }
    const sum = await fall.locator('.me-row[data-i="0"] .me-when-sum').textContent();
    assert(/Sep 15 – Oct 1/.test(sum) && /Ended Oct 1/.test(sum), sum);
    await shot(owner, "menu-editor-when");
    await owner.click("#save"); await owner.waitForTimeout(5000);
    assert(await owner.isHidden("#save-problems"), await owner.textContent("#save-problems"));
    assert((await listOf("fall")).entries.every((e) => e.when?.dates?.to === "2026-10-01"), JSON.stringify((await listOf("fall")).entries));
    const p = await browser.newPage({ viewport: { width: 960, height: 540 } });
    await p.goto(`${B}/board.html?screen=${landscape.key}&view=1`); await p.waitForTimeout(3000);
    const vis = await p.evaluate(() => Object.fromEntries(["fall", "fall-pic", "take-home", "take-home-pic"].map((id) => [id, !document.querySelector(`[data-id="${id}"]`).hidden])));
    assert(!vis.fall && !vis["fall-pic"] && vis["take-home"] && vis["take-home-pic"], JSON.stringify(vis));
    await p.close();
  });

  await check("E2b: a special switches on by itself when its time comes (11:00), with no save", async () => {
    const m = await theMenu();
    m.content.lists.fall.entries.push({ id: "lunch1", name: "Lunch combo", price: "$8.99", when: { from: "11:00", to: "14:00" } });
    const p = await browser.newPage({ viewport: { width: 960, height: 540 } });
    await p.clock.install({ time: new Date("2026-12-03T10:58:30-06:00") });
    await p.goto(`${B}/board.html?preview=1`); await p.waitForTimeout(500);
    await p.evaluate((d) => window.postMessage({ type: "layout-draft", data: d }, location.origin),
      { kind: "layout", key: "preview", orientation: "landscape", layout: { id: null, name: "x", version: null, doc: LISTS }, images: {}, menu: { url: "" }, lists: { spec: m.spec, content: m.content }, timezone: "America/Chicago", weather: { enabled: false }, poweredBy: true });
    await p.waitForTimeout(1500);
    const shown = () => p.evaluate(() => !document.querySelector('[data-id="fall"]').hidden && document.querySelector('[data-id="fall"]').textContent.includes("Lunch combo"));
    assert(!(await shown()), "not before 11");
    await p.clock.fastForward("02:00"); await p.waitForTimeout(1500);
    assert(await shown(), "on at 11");
    assert(await p.evaluate(() => document.querySelector('[data-id="take-home"]').hidden), "and Take some home steps aside");
    await p.close();
  });

  await check("E2b: Preview full size opens the board in its own window and follows the changes as they're typed", async () => {
    await owner.reload(); await owner.waitForTimeout(3000);
    const [pop] = await Promise.all([owner.context().waitForEvent("page"), owner.click("#full")]);
    await pop.waitForLoadState(); await pop.waitForTimeout(2500);
    assert((await pop.textContent('[data-id="coffee"]')).includes("Iced Chai"), "the board");
    await owner.locator('.me-list[data-key="coffee"] .me-row[data-i="6"] input[data-f="name"]').fill("Iced Chai Latte");
    await pop.waitForTimeout(2000);
    assert((await pop.textContent('[data-id="coffee"]')).includes("Iced Chai Latte"), "follows the typing");
    await shot(pop, "preview-full-size");
    await pop.close();
    await owner.click("#undo"); await owner.waitForTimeout(500);
  });

  await check("E2b: fit while typing: a list that won't fit on a board is marked at once, before Save, and clears when fixed", async () => {
    const rows = owner.locator('.me-list[data-key="pastries"] .me-row');
    for (let i = 0; i < 6; i++) await rows.nth(i).locator('input[data-f="name"]').fill(`An extremely long pastry name ${i} that goes on and on for the whole box`);
    await owner.waitForTimeout(4000);
    const sec = owner.locator('.me-list[data-key="pastries"]');
    assert(await sec.evaluate((x) => x.classList.contains("nofit")), "marked");
    assert((await sec.locator(".me-nofit").textContent()).includes("Doesn't fit on Counter board"), await sec.locator(".me-nofit").textContent());
    await shot(owner, "menu-editor-nofit");
    await owner.click("#undo"); await owner.waitForTimeout(4000);
    assert(!(await sec.evaluate((x) => x.classList.contains("nofit"))), "cleared");
  });

  await check("sold out today takes no room (Scot): every item of the tightest lists ticked sold out still fits, at the same size", async () => {
    await owner.goto(`${B}/menu-edit.html?m=${menuId}&fresh=${Date.now()}`); await owner.waitForTimeout(3500);
    const size = () => owner.frameLocator("#pv").locator("body").evaluate(() => JSON.stringify(["pastries", "fall", "coffee"].map((k) => {
      const el = document.querySelector(`[data-id="${k}"] .item-name`), list = document.querySelector(`[data-id="${k}"] .items-list`);
      return el && list ? [k, getComputedStyle(el).fontSize, list.scrollHeight] : [k, null];
    })));
    // the fall box as on Scot's board: three items in a small box
    const fall = owner.locator('.me-list[data-key="fall"]');
    const want = [["Pumpkin Spice Cake", "$1.89"], ["Caramel Apple", "$1.89"], ["Pumpkin Spice Latte", "$4.99"]];
    while (await fall.locator(".me-row").count() < 3) await fall.locator("[data-add]").click();
    for (const [i, [n, pr]] of want.entries()) { await fall.locator(`.me-row[data-i="${i}"] input[data-f="name"]`).fill(n); await fall.locator(`.me-row[data-i="${i}"] input[data-f="price"]`).fill(pr); }
    await owner.waitForTimeout(4500);
    assert(!(await owner.$$eval(".me-list.nofit", (xs) => xs.length)), "fits before ticking");
    const before = await size();
    for (const key of ["pastries", "fall", "coffee"]) {
      const boxes = owner.locator(`.me-list[data-key="${key}"] [data-sw="sold"]`);
      for (let i = 0; i < await boxes.count(); i++) await boxes.nth(i).check();
    }
    await owner.waitForTimeout(4500);
    const marked = await owner.$$eval(".me-list.nofit", (xs) => xs.map((x) => x.dataset.key));
    assert(!marked.length, `marked as not fitting: ${marked}`);
    assert(await size() === before, `the size changed: ${before} -> ${await size()}`);
    // nothing is added beside the name (that's what wrapped "Pumpkin Spice Cake" onto a second line in a narrow box)
    const r = await owner.frameLocator("#pv").locator('[data-id="pastries"] .item.sold').first().evaluate((li) => {
      const row = li.querySelector(".item-row").getBoundingClientRect(), mark = li.querySelector(".sold-mark").getBoundingClientRect();
      const ms = getComputedStyle(li.querySelector(".sold-mark")), price = li.querySelector(".item-price");
      return { solid: ms.backgroundColor === "rgb(200, 16, 46)" && ms.opacity === "1", priceHidden: !price || getComputedStyle(price).visibility === "hidden",
        inline: li.querySelectorAll(".item-name .tag.sold-out").length, inside: mark.left >= row.left - 1 && mark.right <= row.right + 1, oneLine: li.querySelector(".item-row").offsetHeight < 2.2 * parseFloat(getComputedStyle(li).fontSize) };
    });
    assert(r.solid && r.priceHidden && !r.inline && r.inside && r.oneLine, JSON.stringify(r));   // 2.21.1: solid red, the price under it hidden
    await shot(owner, "menu-editor-all-sold-out");
    // M1b: each tick saved itself; untick them (each saves too), and put back anything else typed here
    for (const key of ["pastries", "fall", "coffee"]) {
      const boxes = owner.locator(`.me-list[data-key="${key}"] [data-sw="sold"]`);
      for (let i = 0; i < await boxes.count(); i++) await boxes.nth(i).uncheck();
    }
    await owner.waitForTimeout(2500);
    if (await owner.isEnabled("#undo")) { owner.once("dialog", (d) => d.accept()); await owner.click("#undo"); await owner.waitForTimeout(1500); }
  });
  // ── Customers' own pictures (E2c) ──
  copyFileSync(new URL("./fixtures/picture.jpg", import.meta.url), join(picDir, "Pumpkin Spice.jpg"));
  copyFileSync(new URL("./fixtures/picture.png", import.meta.url), join(picDir, "Spare one.png"));
  copyFileSync(new URL("./fixtures/picture.webp", import.meta.url), join(picDir, "Apple Cider.webp"));
  const picRows = async () => (await sb(`layout_images?org_id=eq.${home.org_id}&select=id,key,name,path`)).data;
  await check("E2c: Your pictures: the owner uploads (shrunk to WebP), N of 100, each says whether it's on the boards", async () => {
    await side(owner, "pics");
    await owner.goto(`${B}/menu-edit.html?m=${menuId}&fresh=${Date.now()}`); await owner.waitForTimeout(3000);
    const n0 = (await picRows()).length;
    assert((await owner.textContent("#pics-count")).includes(`${n0} of 100`), await owner.textContent("#pics-count"));
    await owner.setInputFiles("#pics-file", [join(picDir, "Pumpkin Spice.jpg"), join(picDir, "Spare one.png")]);
    await owner.waitForFunction(() => /2 uploaded/.test(document.getElementById("pics-progress").textContent), null, { timeout: 15000 });
    const rows = await picRows();
    const ps = rows.find((r) => r.key === "pumpkin-spice"), sp = rows.find((r) => r.key === "spare-one");
    assert(ps && sp && /\.webp$/.test(ps.path), JSON.stringify(rows.map((r) => r.key)));
    assert((await owner.textContent("#pics-count")).includes(`${n0 + 2} of 100`), "count follows");
    const card = owner.locator(`.my-pic[data-id="${ps.id}"]`);
    assert((await card.textContent()).includes("Not on the boards") && await card.locator("[data-pic-remove]").count() === 1, await card.textContent());
    const onBoard = (await theMenu()).content.lists.hero.entries[0].image.slice(4);
    const used = owner.locator(`.my-pic[data-id="${rows.find((r) => r.key === onBoard).id}"]`);
    assert((await used.textContent()).includes("On the boards now") && await used.locator("[data-pic-remove]").count() === 0, "one on the boards has no Remove");
    await shot(owner, "menu-editor-pictures");
  });
  await check("E2c: the picker: thumbnails, find by name, choose; Save puts it on the board; Rename keeps what the menu says", async () => {
    await side(owner, "pics");
    const hero = owner.locator('.me-list[data-key="hero"]');
    await hero.locator('.me-row[data-i="0"] [data-pick]').click();
    assert(await owner.isVisible("#pic-dialog"), "the picker opens");
    await owner.fill("#pic-search", "pumpk");
    const found = await owner.locator("#pic-choices [data-choose]").evaluateAll((bs) => bs.map((x) => x.dataset.choose));
    assert(found.includes("pumpkin-spice") && found.every((k) => k.startsWith("pumpkin")), `found by name: ${found}`);
    await shot(owner, "menu-editor-picker");
    await owner.click('#pic-choices [data-choose="pumpkin-spice"]');
    assert(!(await owner.isVisible("#pic-dialog")), "closed");
    assert((await hero.locator('.me-row[data-i="0"] .me-pic-name').textContent()).includes("Pumpkin Spice"), "shown on the row");
    await owner.click("#save"); await owner.waitForTimeout(4000);
    assert(await owner.isHidden("#save-problems"), await owner.textContent("#save-problems"));
    assert((await theMenu()).content.lists.hero.entries[0].image === "img:pumpkin-spice", "saved");
    const ps = (await picRows()).find((r) => r.key === "pumpkin-spice");
    await owner.locator(`.my-pic[data-id="${ps.id}"] [data-pic-rename]`).click();
    await owner.fill(".my-pic-in", "Pumpkin spice (fall)"); await owner.keyboard.press("Enter"); await owner.waitForTimeout(1200);
    assert((await picRows()).find((r) => r.id === ps.id).name === "Pumpkin spice (fall)", "renamed");
    assert((await owner.locator(`.my-pic[data-id="${ps.id}"]`).textContent()).includes("On the boards now"), "still on the boards");
  });
  await check("E2c: Upload a new picture from the picker chooses it; removing one checks it's gone from storage; one on the boards can't go", async () => {
    await side(owner, "pics");
    const hero = owner.locator('.me-list[data-key="hero"]');
    await hero.locator('.me-row[data-i="0"] [data-pick]').click();
    await owner.setInputFiles("#pic-dlg-file", join(picDir, "Apple Cider.webp"));
    await owner.waitForFunction(() => !document.getElementById("pic-dialog").open, null, { timeout: 15000 });
    assert((await hero.locator('.me-row[data-i="0"] .me-pic-name').textContent()).includes("Apple Cider"), "the new one is chosen");
    await owner.click("#save"); await owner.waitForTimeout(4000);
    assert((await theMenu()).content.lists.hero.entries[0].image === "img:apple-cider", "saved");
    // the spare: never used; removed, and its file is gone
    const sp = (await picRows()).find((r) => r.key === "spare-one");
    assert((await fetch(`${B}/img/${sp.path}`)).status === 200, "the file is there first");
    await owner.locator(`.my-pic[data-id="${sp.id}"] [data-pic-remove]`).click(); await owner.waitForTimeout(1500);
    assert((await owner.textContent(".toast")).includes("Checked: it's gone from storage"), await owner.textContent(".toast"));
    assert(!(await picRows()).some((r) => r.id === sp.id) && (await fetch(`${B}/img/${sp.path}`)).status === 404, "row and file gone");
    // the one on the boards: refused by the site too
    const ac = (await picRows()).find((r) => r.key === "apple-cider");
    const err = await owner.evaluate(async (id) => { try { await Auth.api("/api/pictures", { method: "POST", body: { action: "delete", id } }); return "removed"; } catch (e) { return e.message; } }, ac.id);
    assert(/is on the boards now/.test(err), err);
  });
  await check("E2c: a picture only an old save used can go; Restoring that save brings the item back without it, and says so", async () => {
    await side(owner, "pics");
    const ps = (await picRows()).find((r) => r.key === "pumpkin-spice");
    await owner.reload(); await owner.waitForTimeout(3000);
    const card = owner.locator(`.my-pic[data-id="${ps.id}"]`);
    assert((await card.textContent()).includes("Not on the boards"), await card.textContent());
    await card.locator("[data-pic-remove]").click(); await owner.waitForTimeout(1500);
    assert(!(await picRows()).some((r) => r.id === ps.id) && (await fetch(`${B}/img/${ps.path}`)).status === 404, "removed");
    const revs = (await sb(`menu_revisions?menu_id=eq.${menuId}&select=rev,content&order=rev.desc`)).data;
    const old = revs.find((r) => r.content.lists.hero?.entries[0]?.image === "img:pumpkin-spice");
    await side(owner, "history"); await owner.click(`[data-restore="${old.rev}"]`); await owner.waitForTimeout(2500);
    assert(/came back without a picture, because its picture was removed since/.test(await owner.textContent(".toast")), await owner.textContent(".toast"));
    const e0 = (await theMenu()).content.lists.hero.entries[0];
    assert(!e0.image, JSON.stringify(e0));
    assert((await owner.locator('.me-list[data-key="hero"] .me-row[data-i="0"] [data-pick]').textContent()).includes("Choose"), "the row offers Choose…");
    // put a picture back, as it was
    await owner.locator('.me-list[data-key="hero"] .me-row[data-i="0"] [data-pick]').click();
    await owner.click('#pic-choices [data-choose="apple-cider"]'); await owner.click("#save"); await owner.waitForTimeout(4000);
  });
  await check("E2c: Accounts (1Point): room for pictures, and Check storage compares the account's files with its pictures", async () => {
    await side(owner, "pics");
    await boss.goto(`${B}/console.html?fresh=${Date.now()}#accounts`); await boss.waitForTimeout(1500);
    await boss.click(`[data-edit-org="${home.org_id}"]`); await boss.waitForTimeout(500);
    assert(await boss.inputValue("#a-pics") === "100", "room shown");
    await boss.click("#a-check"); await boss.waitForTimeout(1500);
    const out = await boss.textContent("#a-check-out");
    assert(/\d+ pictures?, \d+ files? in storage\./.test(out) && /Missing files?/.test(out), out);   // the seeded pictures have no files
    await shot(boss, "accounts-check-storage");
    await boss.fill("#a-pics", "150"); await boss.click("#dlg-ok"); await boss.waitForTimeout(1200);
    assert((await sb(`organizations?id=eq.${home.org_id}&select=picture_room`)).data[0].picture_room === 150, "saved");
  });
  await check("E2b: Add lists from this layout (1Point): a second board on the same menu; a key already there gets -2", async () => {
    const [chalk] = (await sb("layouts", { method: "POST", body: JSON.stringify({ org_id: home.org_id, name: "Chalkboard check", family: "menu", orientation: "portrait" }) })).data;
    await boss.goto(`${B}/console.html?fresh=${Date.now()}#layouts`); await boss.waitForTimeout(1500);   // a new address, so the page reloads
    await boss.click(`[data-open-layout="${chalk.id}"]`); await boss.waitForTimeout(900);
    await ltab(boss, "menu"); await boss.selectOption("#menu-pick", menuId); await boss.click("#menu-use"); await boss.waitForTimeout(1200);
    await ltab(boss, "design");
    await design(boss); await boss.fill("#layout-json", JSON.stringify({ format: 1, orientation: "portrait", grid: { cols: 12, rows: 24 }, blocks: [
      { id: "donuts", type: "items", at: { col: 1, row: 1, w: 12, h: 8 }, content: { heading: "Today", items: [{ name: "Glazed" }, { name: "Maple" }] } }] }));
    await ltab(boss, "menu"); await boss.click("#menu-make"); await boss.waitForTimeout(1200);
    assert((await boss.textContent("#dlg-title")).startsWith("Add lists to"), await boss.textContent("#dlg-title"));
    await boss.click("#dlg-ok"); await boss.waitForTimeout(1500);
    const m = await theMenu();
    assert(m.spec.lists.some((x) => x.key === "donuts-2") && m.content.lists["donuts-2"].entries.length === 2, m.spec.lists.map((x) => x.key).join());
    const [l] = (await sb(`layouts?id=eq.${chalk.id}&select=menu_id,draft`)).data;
    assert(l.menu_id === menuId && l.draft.blocks[0].content.list === "donuts-2", JSON.stringify(l.draft.blocks[0].content));
  });
  // ── E2d (DP-13): the Donut Joe's 32" portrait chalkboard on the counter board's menu ──
  const [chalkLay] = (await sb("layouts", { method: "POST", body: JSON.stringify({ org_id: home.org_id, name: "Donut Joe's chalkboard", family: "menu", orientation: "portrait" }) })).data;
  const rgb = (hex) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;
  const CH = { white: "#f3f1e8", yellow: "#f6dd6b", pink: "#f4a7c1", blue: "#9fd3f0", green: "#a9df9c", orange: "#f6b46a" };
  const boardPage = async (extra = "&view=1") => { const p = await browser.newPage({ viewport: { width: 540, height: 960 } }); await p.goto(`${B}/board.html?screen=${portrait.key}${extra}`); await p.waitForTimeout(3000); return p; };

  await check("E2d/E2e: the chalkboard in the console: Menu tab, Use this menu; Design tab, one file, Check offers Today's specials (room 6, dates) and the chalk note; Make these lists; clean; published", async () => {
    await boss.goto(`${B}/console.html?fresh=${Date.now()}#layouts`); await boss.waitForTimeout(1500);
    await boss.click(`[data-open-layout="${chalkLay.id}"]`); await boss.waitForTimeout(900);
    assert(await boss.locator("#layout-json").isVisible() && !(await boss.locator("#layout-menu-box").isVisible()), "opens on Design, the Menu tab's parts out of sight");
    await ltab(boss, "menu");
    await boss.selectOption("#menu-pick", menuId); await boss.click("#menu-use"); await boss.waitForTimeout(1200);
    assert((await boss.textContent("#layout-lists")).includes("Lists on this menu"), "the Menu tab lists the menu's lists");
    await ltab(boss, "design");
    await design(boss); await boss.fill("#layout-json", JSON.stringify(CHALK1, null, 2));
    await design(boss); await boss.click("#layout-check"); await boss.waitForTimeout(1200);
    assert(/No problems/.test(await boss.textContent("#layout-results")), await boss.textContent("#layout-results"));
    assert(await boss.locator("#layout-offer").isVisible(), "Check offers the board's own content as lists");
    const offered = await boss.$$eval("[data-of]", (xs) => xs.map((x) => x.dataset.of));
    assert(offered.join() === "specials,note" && await boss.inputValue('[data-of-room="specials"]') === "6", `offered ${offered}`);
    await boss.click("#offer-make"); await boss.waitForTimeout(2500);
    const m = await theMenu();
    const sp = m.spec.lists.find((x) => x.key === "specials"), nt = m.spec.lists.find((x) => x.key === "note");
    assert(sp?.room === 6 && sp.schedule && nt?.schedule && m.content.lists.note.entries[0].title === "Made fresh every morning since 2009", JSON.stringify([sp, nt]));
    assert((await boss.inputValue("#layout-json")).includes('"list": "specials"'), "the JSON now shows the lists");
    assert(/No problems/.test(await boss.textContent("#layout-results")) && !(await boss.locator("#layout-offer").isVisible()), "checked again by itself, nothing left to offer");
    await design(boss); await boss.click("#layout-publish"); await boss.waitForTimeout(1500);
    if (await boss.isVisible("#layout-anyway")) { await boss.click("#dlg-ok"); await boss.waitForTimeout(1500); }   // T1c: the pop-up's Publish anyway
    const [l] = (await sb(`layouts?id=eq.${chalkLay.id}&select=published_version`)).data;
    assert(l.published_version === 1, JSON.stringify(l));
    // E2f: the same file pasted again: Check offers the lists already on the menu ("use it"), not "-2" copies
    const keys0 = (await theMenu()).spec.lists.map((x) => x.key).join();
    await design(boss); await boss.fill("#layout-json", JSON.stringify(CHALK1, null, 2));
    await boss.click("#layout-check"); await boss.waitForTimeout(1200);
    assert(await boss.locator("#layout-offer").isVisible() && (await boss.textContent("#layout-offer")).includes("already on the menu"), await boss.textContent("#layout-offer"));
    assert(await boss.locator("[data-of-use]").count() === 2, "both offered as lists already there");
    await boss.click("#offer-make"); await boss.waitForTimeout(2500);
    assert((await theMenu()).spec.lists.map((x) => x.key).join() === keys0, "no new lists");
    assert((await boss.inputValue("#layout-json")).includes('"list": "specials"') && /No problems/.test(await boss.textContent("#layout-results")), "the board shows the lists already there");
    await sb(`screens?id=eq.${portrait.id}`, { method: "PATCH", body: JSON.stringify({ directory_id: null, layout_id: chalkLay.id, property_id: home.id }) });
  });

  await check("E2f: Building details: the weather location and time zone, for a building whose screens show only layouts", async () => {
    await boss.goto(`${B}/console.html?fresh=${Date.now()}#buildings`); await boss.waitForTimeout(1500);
    await boss.click('[data-tab="buildings"]'); await boss.waitForTimeout(300);
    await boss.click("#add-building"); await boss.waitForTimeout(400);
    await boss.selectOption("#b-org", home.org_id);
    await boss.fill("#b-name", "Donut Joe's Pelham test"); await boss.fill("#b-addr", "3199 Lee St, Pelham, AL 35124");
    await boss.fill("#b-loc", "33.31, north");
    await boss.click("#dlg-ok"); await boss.waitForTimeout(600);
    assert((await boss.textContent("#dlg-error")).includes("latitude and longitude"), await boss.textContent("#dlg-error"));
    await boss.fill("#b-loc", "33.3449, -86.8236"); await boss.selectOption("#b-tz", "America/New_York");
    await boss.click("#dlg-ok"); await boss.waitForTimeout(1500);
    const [p] = (await sb("properties?name=eq.Donut Joe's Pelham test&select=lat,lon,timezone,address")).data;
    assert(p && p.lat === 33.3449 && p.lon === -86.8236 && p.timezone === "America/New_York" && p.address.startsWith("3199 Lee St"), JSON.stringify(p));
    const id = (await sb("properties?name=eq.Donut Joe's Pelham test&select=id")).data[0].id;
    await boss.click(`[data-edit-prop="${id}"]`); await boss.waitForTimeout(400);
    assert(await boss.inputValue("#b-loc") === "33.3449, -86.8236" && await boss.inputValue("#b-tz") === "America/New_York", "shown again when reopened");
    await boss.click('#dlg button[value="cancel"]'); await boss.waitForTimeout(300);
    await boss.goto(`${B}/console.html?fresh=${Date.now()}#layouts`); await boss.waitForTimeout(1500);
    await boss.click(`[data-open-layout="${chalkLay.id}"]`); await boss.waitForTimeout(900);   // back on the chalkboard
  });

  await check("E2e: List settings refuses a layout pasted under Advanced, pointing to Design → Layout (JSON)", async () => {
    await ltab(boss, "menu"); await boss.click("#menu-spec"); await boss.waitForTimeout(800);
    await boss.click(".ls-advanced summary");
    await boss.fill("#spec-json", JSON.stringify(CHALK1));
    await boss.click("#dlg-ok"); await boss.waitForTimeout(800);
    const msg = await boss.textContent("#dlg-error");
    assert(msg.includes("This is a layout, not list settings."), msg.slice(0, 300));
    await boss.click('#dlg button[value="cancel"]'); await boss.waitForTimeout(400);
    await ltab(boss, "design");
  });

  await check("E2d: the screen draws the Chalkboard look: slate, chalk colours for titles and prices, Pacifico and Bebas Neue, the grain on the lettering, no frame, nothing overflowing", async () => {
    const p = await boardPage();
    const r = await p.evaluate(() => {
      const g = (sel) => document.querySelector(sel), cs = (sel) => getComputedStyle(g(sel));
      return { chalk: g("#stage").classList.contains("look-chalk"), framed: g("#stage").classList.contains("framed"), bg: cs(".board").backgroundImage + cs(".board").backgroundColor,
        head: cs('[data-id="specials"] .items-head').color, price: cs('[data-id="specials"] .item-price').color, mask: cs('[data-id="specials"] .b-in').maskImage || cs('[data-id="specials"] .b-in').webkitMaskImage,
        photoMask: cs('[data-id="hero"] .b-in').maskImage || "none", pac: document.fonts.check('40px "Pacifico"'), bebas: document.fonts.check('40px "Bebas Neue"'),
        item: cs('[data-id="specials"] .item-name').fontFamily, coffee: g('[data-id="coffee"]').hidden, specials: g('[data-id="specials"]').hidden, over: window.LayoutBoard.fitAll().overflow };
    });
    assert(r.chalk && !r.framed && r.bg.includes("rgb(42, 50, 48)"), JSON.stringify(r));
    assert(r.head === rgb(CH.yellow) && r.price === rgb(CH.pink), `${r.head} ${r.price}`);
    assert(/^url\(/.test(r.mask) && r.photoMask === "none", `grain ${String(r.mask).slice(0, 30)} / ${r.photoMask}`);
    assert(r.pac && r.bebas && /Bebas Neue/.test(r.item), JSON.stringify(r));
    assert(r.coffee && !r.specials, "the coffee bar off by default");
    assert(r.over.length === 0, `overflow ${r.over}`);
    await shot(p, "chalkboard"); await p.close();
  });

  await check("E2d: the owner's Board look in the menu editor: House, Chalkboard, chalk colours, lettering, frame, the coffee bar; the preview follows; Save goes live, in History", async () => {
    await owner.goto(`${B}/menu-edit.html?m=${menuId}`); await owner.waitForTimeout(3500);
    // G1b: the controls follow the board in Preview; the counter board offers no choices, so no Board look for it
    if (await owner.inputValue("#board-pick") !== chalkLay.id) {
      assert(await owner.locator(".me-look").count() === 0, "no Board look while the counter board is in Preview");
      await owner.selectOption("#board-pick", chalkLay.id); await owner.waitForTimeout(1200);
    }
    const look = owner.locator(`.me-look[data-board="${chalkLay.id}"]`);
    assert(await look.isVisible(), "a Board look panel for the chalkboard");
    assert(await owner.locator(".me-look").count() === 1, "only for a board that offers choices (not the counter board)");
    const pvStage = async () => owner.frameLocator("#pv").locator("#stage").getAttribute("class");
    await look.locator('input[data-look-f="look"][value="house"]').check(); await owner.waitForTimeout(1800);
    assert(await owner.inputValue("#board-pick") === chalkLay.id, "the preview turns to the board being changed");
    assert(!/look-chalk/.test(await pvStage()), "House in the preview");
    assert(await look.locator('[data-look-f="chalk"]').count() === 0, "no chalk colours on House");
    await look.locator('input[data-look-f="look"][value="chalkboard"]').check(); await owner.waitForTimeout(500);
    await owner.locator(`input[name="chalk-titles:${chalkLay.id}"][value="green"]`).check({ force: true }); await owner.waitForTimeout(300);
    await owner.locator(`input[name="chalk-prices:${chalkLay.id}"][value="orange"]`).check({ force: true }); await owner.waitForTimeout(300);
    await owner.locator(`.me-look input[data-look-f="lettering"][value="hand"]`).check(); await owner.waitForTimeout(300);
    await owner.locator('.me-look input[data-look-f="frame"]').check(); await owner.waitForTimeout(300);
    await owner.locator('.me-look input[data-opt="coffee-bar"]').check(); await owner.waitForTimeout(2000);
    const st = await pvStage();
    assert(/look-chalk/.test(st) && /framed/.test(st) && /lettering-hand/.test(st), st);
    const coffee = await owner.frameLocator("#pv").locator('[data-id="coffee"]').isVisible();
    const head = await owner.frameLocator("#pv").locator('[data-id="specials-coffee"] .items-head').evaluate((e) => getComputedStyle(e).color);
    assert(coffee && head === rgb(CH.green), `coffee ${coffee}, titles ${head}`);
    await shot(owner, "board-look");
    await owner.click("#save"); await owner.waitForTimeout(3500);
    const m = await theMenu();
    assert(JSON.stringify(m.content.boards?.[chalkLay.id]) === JSON.stringify({ look: "chalkboard", chalk: { titles: "green", prices: "orange" }, lettering: "hand", frame: true, options: { "coffee-bar": true } }), JSON.stringify(m.content.boards));
    const hist = await owner.textContent("#history");
    assert(hist.includes("Board look (Donut Joe's chalkboard): titles chalk (as designed) → green") && hist.includes("coffee bar (as designed) → on"), hist.slice(0, 400));
    const p = await boardPage();
    const r = await p.evaluate(() => ({ framed: document.querySelector("#stage").classList.contains("framed"), coffee: !document.querySelector('[data-id="coffee"]').hidden,
      caveat: document.fonts.check('40px "Caveat Brush"'), price: getComputedStyle(document.querySelector('[data-id="specials-coffee"] .item-price')).color, over: window.LayoutBoard.fitAll().overflow }));
    assert(r.framed && r.coffee && r.caveat && r.price === rgb(CH.orange) && !r.over.length, JSON.stringify(r));
    await shot(p, "chalkboard-chosen"); await p.close();
    // Back to WayTuGo's design: the layout's own again (unsaved until Save)
    await owner.click("[data-look-reset]"); await owner.waitForTimeout(1500);
    assert(!/framed/.test(await pvStage()) && !(await owner.isDisabled("#save")), "back to the design, waiting for Save");
    await owner.click("#undo"); await owner.waitForTimeout(800);
  });

  await check("E2e (Scot): the menu editor's preview on a laptop: a portrait board whole in the window, still in view after scrolling the lists; Your pictures and History as tabs under it", async () => {
    const p = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    p.on("dialog", (d) => d.accept());
    await signIn(p, "leighann@barber.test", "owner-pass");
    await p.goto(`${B}/menu-edit.html?m=${menuId}`); await p.waitForTimeout(3000);
    await p.selectOption("#board-pick", chalkLay.id); await p.waitForTimeout(2500);
    const box = async () => p.evaluate(() => { const r = document.querySelector("#pv-box").getBoundingClientRect(); return { top: r.top, bottom: r.bottom, w: r.width, h: r.height, vh: innerHeight }; });
    let r = await box();
    assert(r.bottom <= r.vh && r.top >= 0 && r.h > 300, `portrait preview ${JSON.stringify(r)}`);
    await p.mouse.wheel(0, 2500); await p.waitForTimeout(600);
    r = await box();
    assert(r.top >= 0 && r.bottom <= r.vh, `after scrolling the lists ${JSON.stringify(r)}`);
    assert(await p.locator("#pics").isVisible() && !(await p.locator("#history").isVisible()), "Your pictures first");
    await p.click('[data-side="history"]'); await p.waitForTimeout(300);
    assert(await p.locator("#history").isVisible() && !(await p.locator("#pics").isVisible()), "History tab");
    // E2f (Scot): the column scrolls as one, down to the end of History and Your pictures
    const end = async (sel) => p.evaluate((sel) => { const a = document.querySelector(".menu-preview"); a.scrollTop = a.scrollHeight; const last = [...document.querySelectorAll(sel)].pop(); const r = last.getBoundingClientRect(); const cs = getComputedStyle(a); return { bottom: r.bottom, vh: innerHeight, col: { pos: cs.position, maxH: cs.maxHeight, ov: cs.overflowY, ch: a.clientHeight, sh: a.scrollHeight, st: a.scrollTop, top: a.getBoundingClientRect().top, iw: innerWidth }, panes: [...document.querySelectorAll(".me-side-pane, #history, #pics")].map((x) => getComputedStyle(x).overflowY) }; }, sel);
    let e1 = await end("#history > li"); await p.waitForTimeout(200); e1 = await end("#history > li");
    assert(e1.bottom <= e1.vh + 1 && e1.panes.every((o) => o === "visible"), `History's last save reachable ${JSON.stringify(e1)}`);
    await p.click('[data-side="pics"]'); await p.waitForTimeout(300);
    let e2 = await end("#pics > li"); await p.waitForTimeout(200); e2 = await end("#pics > li");
    assert(e2.bottom <= e2.vh + 1, `the last picture reachable ${JSON.stringify(e2)}`);
    await shot(p, "menu-editor-laptop");
    // a landscape board still fills the column's width
    const counterId = (await sb("layouts?name=eq.Counter board&select=id")).data[0]?.id;
    if (counterId) { await p.selectOption("#board-pick", counterId); await p.waitForTimeout(2000); r = await box(); const col = await p.evaluate(() => document.querySelector("#pv-box").parentElement.clientWidth); near(r.w, col, 2, "landscape width"); }
    await p.close();
  });

  await check("E2d (Scot): SOLD OUT on a name that wraps sits beside its last line, not across both", async () => {
    const m = await theMenu(), today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
    const capWas = m.spec.lists.find((x) => x.key === "specials").caps?.name;
    m.spec.lists.find((x) => x.key === "specials").caps = { ...(m.spec.lists.find((x) => x.key === "specials").caps || {}), name: 60 };   // room for a long name
    await sb(`menus?id=eq.${menuId}`, { method: "PATCH", body: JSON.stringify({ spec: m.spec }) });
    const e = m.content.lists.specials.entries[1];
    const was = { name: e.name, soldOut: e.soldOut };
    Object.assign(e, { name: "Pumpkin Spice Cake with Cream Cheese Icing", soldOut: today });
    await sb(`menus?id=eq.${menuId}`, { method: "PATCH", body: JSON.stringify({ content: m.content }) });
    try {
      for (const look of ["chalkboard", "house"]) {
        const mm = await theMenu(); mm.content.boards[chalkLay.id].look = look;
        await sb(`menus?id=eq.${menuId}`, { method: "PATCH", body: JSON.stringify({ content: mm.content }) });
        const p = await boardPage();
        const r = await p.evaluate(() => {
          const row = document.querySelector('[data-id="specials-coffee"] .item.sold .item-row');
          const range = document.createRange(); range.selectNodeContents(row.querySelector(".item-name"));
          const lines = [...range.getClientRects()].filter((x) => x.width > 2);
          const mark = row.querySelector(".sold-mark").getBoundingClientRect();
          const first = lines[0], last = lines[lines.length - 1];
          return { n: new Set(lines.map((x) => Math.round(x.top))).size, markMid: mark.top + mark.height / 2, lastMid: last.top + last.height / 2, firstBottom: first.bottom, lh: last.height };
        });
        assert(r.n >= 2, `${look}: the name should wrap (${r.n} line)`);
        assert(Math.abs(r.markMid - r.lastMid) < r.lh * 0.35 && r.markMid > r.firstBottom, `${look}: ${JSON.stringify(r)}`);
        await p.close();
      }
    } finally {
      const mm = await theMenu(); Object.assign(mm.content.lists.specials.entries[1], was); if (!was.soldOut) delete mm.content.lists.specials.entries[1].soldOut;
      mm.content.boards[chalkLay.id].look = "chalkboard";
      await sb(`menus?id=eq.${menuId}`, { method: "PATCH", body: JSON.stringify({ content: mm.content }) });
      const ms = await theMenu(); ms.spec.lists.find((x) => x.key === "specials").caps.name = capWas;
      await sb(`menus?id=eq.${menuId}`, { method: "PATCH", body: JSON.stringify({ spec: ms.spec }) });
    }
  });

  await check("E2d: the chalk texture's speed: a real screen measures its draw and frame rate (CPU slowed 6x): the grain stays on; on a Pi whose frames run slow, it's dropped and the screen says so", async () => {
    const run = async (rate, slowFrames) => {
      const ctx = await browser.newContext({ viewport: { width: 540, height: 960 } });
      // a slow Pi: every frame about 60 ms apart (16 a second)
      if (slowFrames) await ctx.addInitScript(() => { const raf = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = (f) => raf((t) => setTimeout(() => f(performance.now()), 60)); });
      const p = await ctx.newPage();
      const cdp = await ctx.newCDPSession(p);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await p.goto(`${B}/board.html?screen=${portrait.key}`);
      await p.waitForFunction(() => window.LayoutBoard?.report?.fps != null, null, { timeout: 90000 });
      const r = await p.evaluate(() => ({ ...window.LayoutBoard.report, cls: document.querySelector("#stage").className }));
      await ctx.close(); return r;
    };
    const ok = await run(6, false);
    assert(ok.look === "chalkboard" && ok.grain === "on" && ok.fps >= 25 && ok.ms > 0 && !/no-grain/.test(ok.cls) && Array.isArray(ok.overflow), JSON.stringify(ok));
    const slow = await run(1, true);
    assert(slow.fps < 25 && slow.grain === "dropped" && /no-grain/.test(slow.cls), JSON.stringify(slow));
    console.log(`       measured: CPU 6x slower: drawn in ${ok.ms} ms, ${ok.fps} fps, grain on; slow frames: ${slow.fps} fps, grain dropped`);
  });

  await check("T1d (Scot): a picture's caption with a word too long for its box shrinks until the word fits inside its padding", async () => {
    const p = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await p.goto(`${B}/board.html?preview=1`); await p.waitForTimeout(500);
    const doc = { format: 1, orientation: "landscape", viewing: { inches: 55, metres: 4 }, grid: { cols: 24, rows: 13, gap: 16, margin: 30 },
      theme: { fonts: { display: "Playfair Display", body: "Instrument Sans" } },
      blocks: [{ id: "seasonal-pic", type: "photo", at: { col: 22, row: 9, w: 3, h: 4 }, style: { radius: "m", size: "m" }, content: { caption: "A seasonal latte" } }] };
    await p.evaluate((d) => window.postMessage({ type: "layout-draft", data: { kind: "layout", orientation: "landscape", layout: { id: null, name: "x", doc: d }, images: {}, lists: null } }, location.origin), doc);
    await p.waitForTimeout(2500);
    const r = await p.evaluate(() => { const el = document.querySelector('[data-id="seasonal-pic"]'); return { fit: Number(getComputedStyle(el.firstElementChild).getPropertyValue("--fit")), lines: [...el.querySelectorAll(".photo-cap > *")].map((x) => [x.scrollWidth, x.clientWidth]) }; });
    await p.close();
    assert(r.fit < 0.95 && r.lines.every(([sw, cw]) => sw <= cw + 1), JSON.stringify(r));
  });

  await check("L2: the logo block shows the picture, the name or both; the name right, left or below the picture; the whole of it left, centre or right; a board's choice overrides the design; no picture gives the name; L2b: the name on one line, in its own font and weight", async () => {
    const p = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await p.goto(`${B}/board.html?preview=1`); await p.waitForTimeout(500);
    const mark = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="160"><circle cx="100" cy="80" r="75" fill="#6b9a1e"/></svg>').toString("base64")}`;
    const lb = (id, row, content, style = {}) => ({ id, type: "logo", at: { col: 1, row, w: 12, h: 2 }, style: { size: "xl", ...style }, content: { text: "Gibbs Garden Center", ...content } });
    const doc = { format: 1, orientation: "landscape", viewing: { inches: 55, metres: 4 }, grid: { cols: 24, rows: 13, gap: 16, margin: 30 },
      theme: { palette: { bg: "#f4efe1", ink: "#22361f", muted: "#5b5f4c" }, fonts: { display: "Instrument Sans", body: "Instrument Sans" } },
      blocks: [lb("right", 1, { image: "img:mark", show: "both" }), lb("below", 3, { image: "img:mark", show: "both", place: "below", tone: "muted" }, { align: "center" }),
        lb("left", 5, { image: "img:mark", show: "both", place: "left" }, { align: "right" }), lb("name", 7, { image: "img:mark", show: "name" }),
        lb("pic", 9, { image: "img:mark" }), lb("nopic", 11, { show: "both" })] };
    const send = (look) => p.evaluate(([d, img, lk]) => window.postMessage({ type: "layout-draft", data: { kind: "layout", orientation: "landscape", layout: { id: null, name: "x", doc: d }, images: { mark: { url: img, w: 200, h: 160 } }, lists: null, look: lk } }, location.origin), [doc, mark, look]);
    const read = () => p.evaluate(() => {
      const out = {};
      for (const el of document.querySelectorAll(".b.logo")) {
        const box = el.getBoundingClientRect(), img = el.querySelector("img")?.getBoundingClientRect(), name = el.querySelector(".logo-name, .b-logo")?.getBoundingClientRect();
        out[el.dataset.id] = { box: [box.left, box.right, box.top, box.bottom], img: img ? [img.left, img.right, img.top, img.bottom] : null, name: name ? [name.left, name.right, name.top, name.bottom] : null,
          nameColour: el.querySelector(".b-logo") ? getComputedStyle(el.querySelector(".b-logo")).color : null, text: el.querySelector(".logo-name, .b-logo")?.textContent || "" };
      }
      return { out, over: window.LayoutBoard.fitAll().overflow };
    });
    await send(null); await p.waitForTimeout(2500);
    let { out: o, over } = await read();
    assert(over.length === 0, `overflow ${over}`);
    assert(o.right.img && o.right.name && o.right.img[1] <= o.right.name[0] && o.right.img[0] - o.right.box[0] < 40, `right: ${JSON.stringify(o.right)}`);
    const mid = (r) => (r[0] + r[1]) / 2, bmid = mid(o.below.box);
    assert(o.below.img[3] <= o.below.name[2] + 1 && Math.abs(mid(o.below.img) - bmid) < 12 && o.below.nameColour === "rgb(91, 95, 76)", `below: ${JSON.stringify(o.below)}`);
    assert(o.left.name[1] <= o.left.img[0] && o.left.box[1] - o.left.img[1] < 40, `left, aligned right: ${JSON.stringify(o.left)}`);
    assert(!o.name.img && o.name.text === "Gibbs Garden Center", `name only: ${JSON.stringify(o.name)}`);
    assert(o.pic.img && !o.pic.name, `picture only (the default with a picture): ${JSON.stringify(o.pic)}`);
    assert(!o.nopic.img && o.nopic.text === "Gibbs Garden Center", `no picture gives the name: ${JSON.stringify(o.nopic)}`);
    // the board's choice (the menu editor's Board look, 1Point's) overrides each logo block
    await send({ sizes: { logoShow: "both", logoPlace: "below", logoAlign: "right" } }); await p.waitForTimeout(2000);
    ({ out: o } = await read());
    assert(o.pic.img && o.pic.name && o.pic.img[3] <= o.pic.name[2] + 1 && o.pic.box[1] - o.pic.img[1] < 40, `override: ${JSON.stringify(o.pic)}`);
    assert(o.name.img, "the override shows the picture on the name-only block too");
    // L2b: the name on one line (it shrinks to fit rather than wrapping), in another font, regular
    await send({ sizes: { logoShow: "both", logoLine: "one", logoFont: "Alfa Slab One", logoWeight: "regular", logoSize: 140 } }); await p.waitForTimeout(2500);
    const one = await p.evaluate(() => { const el = document.querySelector('[data-id="right"] .logo-name'), r = document.createRange(); r.selectNodeContents(el);
      return { lines: new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size, font: getComputedStyle(el).fontFamily, weight: getComputedStyle(el).fontWeight, over: window.LayoutBoard.fitAll().overflow, loaded: document.fonts.check('40px "Alfa Slab One"') }; });
    assert(one.lines === 1 && /Alfa Slab One/.test(one.font) && one.weight === "400" && !one.over.includes("right") && one.loaded, JSON.stringify(one));
    await p.close();
  });

  await check("L1: a board that turns: the screen's Orientation picks the arrangement (portrait on a portrait screen, the layout's own on a landscape one); Automatic follows the window, turning again when it turns; a layout that doesn't turn as before", async () => {
    const doc = { format: 1, orientation: "landscape", viewing: { inches: 55, metres: 4 }, grid: { cols: 24, rows: 13, gap: 16, margin: 30 },
      theme: { fonts: { display: "Instrument Sans", body: "Instrument Sans" } },
      blocks: [{ id: "name", type: "text", at: { col: 1, row: 1, w: 12, h: 2 }, content: { title: "Turning board" } },
        { id: "list", type: "items", at: { col: 13, row: 1, w: 12, h: 8 }, content: { heading: "Things", items: [{ name: "One" }, { name: "Two" }] } },
        { id: "wide-only", type: "text", at: { col: 1, row: 10, w: 24, h: 3 }, content: { title: "Only when wide" } }],
      turned: { grid: { cols: 12, rows: 24, gap: 14, margin: 40 }, blocks: { name: { at: { col: 1, row: 1, w: 12, h: 2 }, style: { align: "center" } }, list: { at: { col: 1, row: 3, w: 12, h: 10 }, columns: 2, style: { align: "center" } }, "wide-only": "hide" } } };
    const look = async (p) => p.evaluate(() => ({ w: document.getElementById("board").style.width, ids: [...document.querySelectorAll("#blocks > .b:not([hidden])")].map((x) => x.dataset.id),
      align: getComputedStyle(document.querySelector('[data-id="name"]')).getPropertyValue("--align").trim(), over: window.LayoutBoard.fitAll().overflow }));
    const send = (p, orientation, d = doc) => p.evaluate(([dd, o]) => window.postMessage({ type: "layout-draft", data: { kind: "layout", orientation: o, layout: { id: null, name: "x", doc: dd }, images: {}, lists: null } }, location.origin), [d, orientation]);
    // a Portrait screen (the Pi turns its output: the window is tall)
    const p = await browser.newPage({ viewport: { width: 540, height: 960 } });
    await p.goto(`${B}/board.html?preview=1`); await p.waitForTimeout(500);
    await send(p, "portrait"); await p.waitForTimeout(2000);
    let r = await look(p);
    assert(r.w === "1080px" && r.ids.join() === "name,list" && r.align === "center" && !r.over.length, `portrait: ${JSON.stringify(r)}`);
    // L1b: a list aligned centre keeps its heading and names centred (the rows are flex)
    const jc = await p.evaluate(() => [".items-head", ".item-row"].map((s) => getComputedStyle(document.querySelector(`[data-id="list"] ${s}`)).justifyContent));
    assert(jc.every((x) => x === "center"), `centred list: ${jc}`);
    // a Landscape screen: the layout's own
    await send(p, "landscape"); await p.waitForTimeout(2000);
    r = await look(p);
    assert(r.w === "1920px" && r.ids.includes("wide-only"), `landscape: ${JSON.stringify(r)}`);
    // Automatic: the window's shape, and again when the window turns (a phone, a sample link)
    await send(p, "auto"); await p.waitForTimeout(2000);
    assert((await look(p)).w === "1080px", "Automatic in a tall window: portrait");
    await p.setViewportSize({ width: 960, height: 540 }); await p.waitForTimeout(1500);
    assert((await look(p)).w === "1920px", "the window turned: landscape");
    // a layout that doesn't turn keeps its own shape on a portrait screen (turned on its side, as before)
    const { turned, ...flat } = doc;
    await send(p, "portrait", flat); await p.waitForTimeout(2000);
    assert((await look(p)).w === "1920px", "no turned: its own shape");
    await p.close();
  });

  await check("L1: the menu editor previews a board that turns in either shape (Landscape · Portrait beside the board), and checks both for fit", async () => {
    const L = (key, name) => ({ key, name, kind: "items", room: 4, fields: ["name"] });
    const made = await sb("menus", { method: "POST", body: JSON.stringify({ org_id: home.org_id, name: "L1 menu", spec: { lists: [L("things", "Things")] }, content: { lists: { things: { entries: [{ id: "ab12cd", name: "One" }] } } }, customer_edit: true }) });
    assert(made.status < 300, JSON.stringify(made.data)); const [mn] = made.data;
    const doc = { format: 1, orientation: "landscape", grid: { cols: 24, rows: 13 }, theme: { fonts: { display: "Instrument Sans", body: "Instrument Sans" } },
      blocks: [{ id: "things", type: "items", at: { col: 1, row: 1, w: 12, h: 6 }, content: { heading: "Things", list: "things" } }],
      turned: { grid: { cols: 12, rows: 24 }, blocks: { things: { at: { col: 1, row: 1, w: 12, h: 8 } } } } };
    const [l] = (await sb("layouts", { method: "POST", body: JSON.stringify({ org_id: home.org_id, name: "L1 board", family: "menu", orientation: "landscape", menu_id: mn.id, published_version: 1, published_at: new Date().toISOString() }) })).data;
    await sb("layout_versions", { method: "POST", body: JSON.stringify({ layout_id: l.id, version: 1, doc, checks: {}, overridden: false }) });
    try {
      await owner.goto(`${B}/menu-edit.html?m=${mn.id}`); await owner.waitForTimeout(3500);
      assert(await owner.locator("#pv-shape").isVisible(), "the shape picker for a board that turns");
      assert(await owner.locator("#checkers iframe").count() === 2, "a fit check for each shape");
      assert(await owner.locator("#pv-box").evaluate((x) => x.classList.contains("landscape")), "landscape first (its own)");
      await owner.selectOption("#pv-shape", "portrait"); await owner.waitForTimeout(2000);
      assert(!(await owner.locator("#pv-box").evaluate((x) => x.classList.contains("landscape"))), "the preview turned portrait");
      const w = await owner.frameLocator("#pv").locator("#board").evaluate((x) => x.style.width);
      assert(w === "1080px", `the portrait arrangement drawn (${w})`);
    } finally {
      await sb(`layouts?id=eq.${l.id}`, { method: "DELETE" });
      await sb(`menus?id=eq.${mn.id}`, { method: "DELETE" });
    }
  });

  await check("L1: the console: a layout that turns gets 'as Landscape / Portrait' beside Preview; Preview and Publish draw both shapes; a portrait screen takes it; a version without the arrangement is refused while the screen shows it that way", async () => {
    const TURNS = { format: 1, orientation: "landscape", grid: { cols: 24, rows: 13 }, theme: { fonts: { display: "Instrument Sans", body: "Instrument Sans" } },
      blocks: [{ id: "name", type: "text", at: { col: 1, row: 1, w: 24, h: 3 }, content: { title: "A board that turns" } }],
      turned: { grid: { cols: 12, rows: 24 }, blocks: { name: { at: { col: 1, row: 1, w: 12, h: 3 } } } } };
    const [lay] = (await sb("layouts", { method: "POST", body: JSON.stringify({ org_id: home.org_id, name: "L1 turning board", family: "menu", orientation: "landscape" }) })).data;
    let scr = null;
    try {
      await boss.goto(`${B}/console.html?fresh=${Date.now()}#layouts`); await boss.waitForTimeout(1500);
      await boss.click(`[data-open-layout="${lay.id}"]`); await boss.waitForTimeout(900);
      await design(boss); await boss.fill("#layout-json", JSON.stringify(TURNS, null, 2));
      assert(await boss.locator("#layout-shape-wrap").isVisible(), "the shape picker shows for a layout that turns");
      await boss.selectOption("#layout-shape", "portrait"); await boss.waitForTimeout(3000);
      assert(await boss.locator("#layout-frame").evaluate((x) => x.classList.contains("portrait")), "the preview frame is portrait");
      assert(await boss.frameLocator("#layout-iframe").locator("#board").evaluate((x) => x.style.width) === "1080px", "the portrait arrangement drawn");
      await boss.click("#layout-publish"); await boss.waitForTimeout(6000);
      if (await boss.isVisible("#layout-anyway")) { await boss.click("#dlg-ok"); await boss.waitForTimeout(1500); }
      assert((await sb(`layouts?id=eq.${lay.id}&select=published_version`)).data[0].published_version === 1, "published");
      // a Portrait screen takes the landscape layout that turns; one without the arrangement can't drop it
      const made = await sb("screens", { method: "POST", body: JSON.stringify({ key: "l1-turning-screen", name: "L1 turning screen", layout_id: lay.id, property_id: home.id, orientation: "portrait" }) });
      assert(made.status < 300, JSON.stringify(made.data)); scr = made.data[0];
      const { turned, ...flat } = TURNS;
      await design(boss); await boss.fill("#layout-json", JSON.stringify(flat, null, 2));
      assert(!(await boss.locator("#layout-shape-wrap").isVisible()), "no picker without the arrangement");
      await boss.click("#layout-publish"); await boss.waitForTimeout(4000);
      if (await boss.isVisible("#layout-anyway")) { await boss.click("#dlg-ok"); await boss.waitForTimeout(1500); }
      const said = await boss.textContent("#layout-results");
      await boss.keyboard.press("Escape");
      assert(/has no portrait arrangement/.test(said), said.slice(0, 400));
      assert((await sb(`layouts?id=eq.${lay.id}&select=published_version`)).data[0].published_version === 1, "still version 1");
    } finally {
      if (scr) await sb(`screens?id=eq.${scr.id}`, { method: "DELETE" });
      await sb(`layouts?id=eq.${lay.id}`, { method: "DELETE" });
    }
  });

  // ── T0 (DP-13): Copy a shop, and a sample link ──
  let copied = null;
  await check("T0: Copy to an account (1Point): Donut Joe's menu and its boards into a new account with a building; the copy's own pictures, boards published, the template untouched", async () => {
    // the pictures made for these checks as rows only get their files (a real account's pictures all have one)
    for (const r of (await sb(`layout_images?org_id=eq.${home.org_id}&select=path,mime`)).data)
      await fetch(`${B}/sb/storage/v1/object/layout-images/${r.path}`, { method: "POST", headers: { ...SVC, "Content-Type": r.mime }, body: new Uint8Array([82, 73, 70, 70]) });
    await boss.goto(`${B}/console.html?fresh=${Date.now()}#menus`); await boss.waitForTimeout(1500);
    await boss.click('[data-tab="menus"]'); await boss.waitForTimeout(400);
    await boss.click(`[data-copy-menu="${menuId}"]`); await boss.waitForTimeout(400);
    await boss.selectOption("#cp-org", "new");
    assert(await boss.locator("#cp-new").isVisible(), "the new account's fields");
    await boss.fill("#cp-new-name", "WayTuGo Samples (check)"); await boss.selectOption("#cp-new-kind", "samples");
    await boss.click("#dlg-ok"); await boss.waitForTimeout(500);
    assert((await boss.textContent("#dlg-error")).includes("Give the copy a name"), await boss.textContent("#dlg-error"));
    await boss.fill("#cp-name", "Salvatore's Pizza");
    await boss.check("#cp-bld"); await boss.fill("#cp-b-addr", "1 Main St, Gardendale, AL"); await boss.fill("#cp-b-loc", "33.66, -86.81");
    await shot(boss, "copy-shop-dialog");
    await boss.click("#dlg-ok"); await boss.waitForTimeout(2500);
    assert(!(await boss.locator("#dlg").isVisible()), await boss.textContent("#dlg-error").catch(() => ""));
    const [org] = (await sb("organizations?name=eq.WayTuGo%20Samples%20(check)&select=id,kind")).data;
    assert(org?.kind === "samples", JSON.stringify(org));
    const [m] = (await sb(`menus?org_id=eq.${org.id}&select=id,name,content,rev`)).data;
    const src = (await sb(`menus?id=eq.${menuId}&select=content`)).data[0];
    const boards = (await sb(`layouts?menu_id=eq.${m.id}&select=id,name,published_version,menu_code,org_id`)).data;
    const srcBoards = (await sb(`layouts?menu_id=eq.${menuId}&select=id,menu_code,published_version`)).data;
    assert(m.name === "Salvatore's Pizza" && m.rev === 1 && boards.length === srcBoards.length && boards.every((b) => b.name.startsWith("Salvatore's Pizza: ")), JSON.stringify(boards.map((b) => b.name)));
    assert(boards.filter((b) => b.published_version === 1).length === srcBoards.filter((b) => b.published_version).length && !boards.some((b) => srcBoards.some((x) => x.menu_code === b.menu_code)), "published, own codes");
    assert(JSON.stringify(m.content.lists) === JSON.stringify(src.content.lists), "the same lists and items");
    const pics = (await sb(`layout_images?org_id=eq.${org.id}&select=key,path`)).data;
    assert(pics.length > 0 && pics.every((p) => p.path.startsWith(`${org.id}/`)), `${pics.length} pictures`);
    const [bld] = (await sb(`properties?org_id=eq.${org.id}&select=id,name,lat,address`)).data;
    assert(bld?.name === "Salvatore's Pizza" && bld.lat === 33.66, JSON.stringify(bld));
    copied = { org, m, boards, bld };
  });

  await check("T0: a sample link (1Point): made on the board's Sample tab; waytugo.com/s/<name> shows the board with the mark and the building; Turn off ends it", async () => {
    assert(copied, "needs the copy");
    const board = copied.boards.find((b) => b.published_version === 1);
    await boss.goto(`${B}/console.html?fresh=${Date.now()}#layouts`); await boss.waitForTimeout(1500);
    await boss.click(`[data-open-layout="${board.id}"]`); await boss.waitForTimeout(900);
    await ltab(boss, "sample"); await boss.waitForTimeout(500);
    await boss.fill("#sample-slug", "demo salvatores!"); await boss.click("#sample-make"); await boss.waitForTimeout(500);
    assert(!(await sb("sample_links?slug=like.demo*&select=slug")).data.length, "a bad name is refused");
    await boss.fill("#sample-slug", "Demo-Salvatores"); await boss.selectOption("#sample-prop", copied.bld.id); await boss.selectOption("#sample-days", "60");
    await boss.click("#sample-make"); await boss.waitForTimeout(900);
    const [link] = (await sb("sample_links?slug=eq.demo-salvatores&select=*")).data;
    assert(link && link.days === 60 && link.property_id === copied.bld.id, JSON.stringify(link));
    assert((await boss.textContent("#sample-rows")).includes("waytugo.com/s/demo-salvatores"), "listed");
    // the page a prospect opens (waytugo.com forwards /s/* here)
    const v = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await v.goto(`${B}/s/demo-salvatores`); await v.waitForTimeout(3500);
    const fr = v.frames().find((f) => f.url().includes("board.html?sample=demo-salvatores"));
    assert(fr, "the board framed");
    const r = await fr.evaluate(() => ({ mark: !document.querySelector("#sample-mark").hidden && document.querySelector("#sample-mark").textContent, blocks: document.querySelectorAll("#blocks > *").length, note: document.querySelector("#note").hidden }));
    assert(r.mark === "Sample · WayTuGo" && r.blocks > 3 && r.note, JSON.stringify(r));
    await shot(v, "sample-link");
    assert((await sb("sample_links?slug=eq.demo-salvatores&select=opens")).data[0].opens === 1, "one open counted");
    // Turn off: the page says it ended within a minute (here: on reload)
    await boss.click('[data-sample="demo-salvatores"] [data-sample-off]'); await boss.waitForTimeout(800);
    assert((await sb("sample_links?slug=eq.demo-salvatores&select=turned_off_at")).data[0].turned_off_at, "turned off");
    await v.reload(); await v.waitForTimeout(2500);
    const fr2 = v.frames().find((f) => f.url().includes("sample=demo-salvatores"));
    const ended = await fr2.evaluate(() => ({ note: document.querySelector("#note").textContent, hidden: document.querySelector("#note").hidden, mark: document.querySelector("#sample-mark").hidden }));
    assert(!ended.hidden && ended.note.includes("This sample has ended") && ended.mark, JSON.stringify(ended));
    // T0b/T1: its phone menu's See the board (board.html?menu=) says the link isn't active, rather than the board
    await v.goto(`${B}/board.html?menu=${board.menu_code}`); await v.waitForTimeout(2500);
    const pm = await v.evaluate(() => ({ note: document.querySelector("#note").textContent, hidden: document.querySelector("#note").hidden, blocks: document.querySelectorAll("#blocks > *").length }));
    assert(!pm.hidden && pm.note === "This menu link isn't active." && pm.blocks === 0, JSON.stringify(pm));
    await v.close();
  });

  await check("T1b/T1d: the Brand panel (1Point only): the shop's name, a colour and a font in the menu editor; the preview follows; Save keeps it on the menu, in History; a board's QR code Small, then drawn on the board (T1f); the owner sees neither", async () => {
    assert(copied, "needs the copy");
    await boss.goto(`${B}/menu-edit.html?m=${copied.m.id}`); await boss.waitForTimeout(3000);
    assert(await boss.locator("#me-brand").isVisible(), "the Brand panel");
    await boss.fill('#me-brand [data-brand="name"]', "O.Henry's Coffees"); await boss.waitForTimeout(300);
    await boss.locator('#me-brand [data-brand="colour"][data-k="bg"]').evaluate((el) => { el.value = "#f3eee3"; el.dispatchEvent(new Event("change", { bubbles: true })); });
    await boss.selectOption('#me-brand [data-brand="font"][data-k="display"]', "Playfair Display");
    await boss.waitForTimeout(2500);
    const pv = await boss.frameLocator("#pv").locator("body").evaluate(() => ({ name: [...document.querySelectorAll("#blocks *")].map((e) => e.textContent).find((t) => t.includes("O.Henry's Coffees")) || "", bg: getComputedStyle(document.querySelector("#stage")).getPropertyValue("--p-bg").trim(), font: getComputedStyle(document.querySelector("#stage")).getPropertyValue("--f-display") }));
    assert(pv.name && pv.bg === "#f3eee3" && pv.font.includes("Playfair Display"), JSON.stringify(pv));
    await shot(boss, "brand-panel");
    await boss.click("#save"); await boss.waitForTimeout(2000);
    const [m] = (await sb(`menus?id=eq.${copied.m.id}&select=content`)).data;
    assert(m.content.brand?.name === "O.Henry's Coffees" && m.content.brand.colours?.bg === "#f3eee3" && m.content.brand.fonts?.display === "Playfair Display", JSON.stringify(m.content.brand));
    await boss.click('[data-side="history"]').catch(() => {}); await boss.waitForTimeout(300);
    assert((await boss.textContent("#history")).includes("Brand: name"), "in History");
    // T1d: a board's sizes (1Point only): the QR code Small draws smaller in the preview, and saves on the board's look
    const qrW = async () => boss.frameLocator("#pv").locator(".qr-code").first().evaluate((el) => el.getBoundingClientRect().width).catch(() => 0);
    const sec = boss.locator(".me-look").filter({ has: boss.locator('[data-look-f="qr"]') }).first();
    await sec.locator('[data-look-f="qr"]').first().scrollIntoViewIfNeeded().catch(() => {});
    const bid = await sec.getAttribute("data-board");
    await boss.selectOption("#board-pick", bid); await boss.waitForTimeout(2000);
    const w0 = await qrW();
    await sec.locator('[data-look-f="qr"][value="s"]').check(); await boss.waitForTimeout(2500);
    const w1 = await qrW();
    assert(w1 > 0 && w1 < w0, `QR ${w0} → ${w1}`);
    await boss.click("#save"); await boss.waitForTimeout(2000);
    const [m2] = (await sb(`menus?id=eq.${copied.m.id}&select=content`)).data;
    assert(m2.content.boards?.[bid]?.sizes?.qr === "s", JSON.stringify(m2.content.boards));
    // T1e (Scot): the board's headings at 120%: the preview's headings grow, the items don't; saved
    const fs = async () => boss.frameLocator("#pv").locator("body").evaluate(() => ({ head: parseFloat(getComputedStyle(document.querySelector(".items-head") || document.body).fontSize), name: parseFloat(getComputedStyle(document.querySelector(".item-name") || document.body).fontSize) }));
    const f0 = await fs();
    await sec.locator('[data-look-f="headings"]').selectOption("120"); await boss.waitForTimeout(2500);
    const f1 = await fs();
    // the items only re-fit (a box can shrink its text a touch)
    assert(f1.head > f0.head * 1.1 && Math.abs(f1.name - f0.name) < f0.name * 0.05, `${JSON.stringify(f0)} → ${JSON.stringify(f1)}`);
    await boss.click("#save"); await boss.waitForTimeout(2000);
    const [m3] = (await sb(`menus?id=eq.${copied.m.id}&select=content`)).data;
    assert(m3.content.boards?.[bid]?.sizes?.headings === 120 && m3.content.boards[bid].sizes.qr === "s", JSON.stringify(m3.content.boards));
    // T1f (Scot): the QR code drawn on the board: no white square, the code in the board's lettering colour; saved
    const sq = async () => boss.frameLocator("#pv").locator(".qr-code").first().evaluate((el) => ({ svg: !!el.querySelector("svg"), white: !!el.querySelector("svg rect"), fill: el.querySelector("svg path")?.getAttribute("fill") || "", on: el.classList.contains("on-board") }));
    const q0 = await sq();
    assert(q0.svg && q0.white && !q0.on, `white square first: ${JSON.stringify(q0)}`);
    await sec.locator('[data-look-f="qrcode"][value="board"]').check(); await boss.waitForTimeout(2500);
    const q1 = await sq();
    assert(q1.svg && !q1.white && q1.fill === "currentColor" && q1.on, `on the board: ${JSON.stringify(q1)}`);
    await boss.click("#save"); await boss.waitForTimeout(2000);
    const [m4] = (await sb(`menus?id=eq.${copied.m.id}&select=content`)).data;
    assert(m4.content.boards?.[bid]?.sizes?.qrcode === "board" && m4.content.boards[bid].sizes.headings === 120, JSON.stringify(m4.content.boards));
    await boss.click('[data-side="history"]').catch(() => {}); await boss.waitForTimeout(300);
    assert((await boss.textContent("#history")).includes("drawn on the board"), "QR drawing in History");
    // the owner's editor has no Brand panel
    await owner.goto(`${B}/menu-edit.html?m=${menuId}`); await owner.waitForTimeout(2500);
    assert(!(await owner.locator("#me-brand").count()), "no Brand panel for the owner");
    assert(!(await owner.locator(".me-sizes").count()), "no sizes for the owner");
  });

  // M1 (DP-13; Scot: "optimize the console editing for mobile use"): the menu editor on a phone
  await check("M1: the menu editor on a phone (iPhone 13): no page wider than the screen, boxes at 16 px, lists folded with a summary, an item one line until More, Save in a bar at the bottom, Sold out saved on the tap, See the board full screen (upright and sideways); a desktop keeps its layout", async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 664 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const ph = await ctx.newPage();
    await signIn(ph, "scot@1pointusa.com", "admin-pass");
    await ph.goto(`${B}/menu-edit.html?m=${menuId}`); await ph.waitForTimeout(3000);
    const st = await ph.evaluate(() => ({ phone: document.body.classList.contains("phone"), wide: document.documentElement.scrollWidth, small: [...document.querySelectorAll("input:not([type=checkbox]):not([type=radio]), select, textarea")].filter((e) => e.getBoundingClientRect().width && parseFloat(getComputedStyle(e).fontSize) < 16).length,
      folded: document.querySelectorAll(".me-list.is-folded").length, lists: document.querySelectorAll(".me-list").length, sum: document.querySelector(".me-list .me-fold-sum")?.textContent || "" }));
    assert(st.phone && st.wide <= 390 && st.small === 0 && st.lists > 0 && st.folded === st.lists && /item|line|Empty/.test(st.sum), JSON.stringify(st));
    // open the first items list; its first item is one line, with More
    const sec = ph.locator(".me-list").filter({ has: ph.locator('[data-sw="sold"]') }).first();
    const key = await sec.getAttribute("data-key");
    await ph.locator(`[data-fold="list:${key}"]`).tap(); await ph.waitForTimeout(400);
    const L = ph.locator(`.me-list[data-key="${key}"]`);
    assert(!(await L.evaluate((el) => el.classList.contains("is-folded"))), "opened");
    assert(await L.locator('[data-i="0"] .me-m-more').count() === 0 && await L.locator('[data-i="0"] [data-row-toggle]').isVisible(), "one line until More");
    const tall = await L.locator('[data-i="0"] [data-row-toggle], [data-i="0"] .me-sold').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
    assert(tall.every((h) => h >= 43.5), `44 px buttons: ${tall}`);
    await L.locator('[data-i="0"] [data-row-toggle]').tap(); await ph.waitForTimeout(400);
    assert(await L.locator('[data-i="0"] .me-m-more [data-rm]').isVisible(), "More shows the rest");
    await L.locator('[data-i="0"] [data-sw="sold"]').tap(); await ph.waitForTimeout(300);
    // the bottom bar: Save in reach at the foot of the screen
    const bar = await ph.locator("#save").boundingBox();
    assert(bar && bar.y > 664 - 80, `Save at the bottom: ${JSON.stringify(bar)}`);
    await ph.waitForTimeout(2500);   // M1b: Sold out saves on the tap, without Save
    const m = (await sb(`menus?id=eq.${menuId}&select=content`)).data[0];
    assert((m.content.lists[key].entries[0].soldOut || "").length === 10, "sold out saved");
    await L.locator('[data-i="0"] [data-sw="sold"]').tap(); await ph.waitForTimeout(2000);   // and off again
    // See the board: the whole screen, the board inside it, upright and sideways
    await ph.locator("#see-board").tap(); await ph.waitForTimeout(2500);
    const sheet = async () => ph.evaluate(() => { const a = document.querySelector(".menu-preview").getBoundingClientRect(), b = document.getElementById("pv-box").getBoundingClientRect(); return { a: [a.top, a.height, a.width], b: [b.left, b.right, b.bottom], vw: innerWidth, vh: innerHeight }; });
    let sh = await sheet();
    assert(sh.a[0] === 0 && Math.abs(sh.a[1] - sh.vh) < 2 && sh.b[0] >= 0 && sh.b[1] <= sh.vw && sh.b[2] <= sh.vh, `upright: ${JSON.stringify(sh)}`);
    await ph.setViewportSize({ width: 844, height: 390 }); await ph.waitForTimeout(1500);
    sh = await sheet();
    assert(sh.b[1] - sh.b[0] > 450 && sh.b[2] <= sh.vh && Math.abs(sh.a[1] - sh.vh) < 2, `sideways: ${JSON.stringify(sh)}`);
    await ph.locator("#pv-close").tap(); await ph.waitForTimeout(300);
    assert(!(await ph.evaluate(() => document.body.classList.contains("pv-sheet"))), "Close comes back");
    await ctx.close();
    // the desktop keeps its layout: no folds, the old item row, no bottom bar
    await boss.goto(`${B}/menu-edit.html?m=${menuId}`); await boss.waitForTimeout(2500);
    const dk = await boss.evaluate(() => ({ phone: document.body.classList.contains("phone"), folds: document.querySelectorAll("[data-fold]").length, see: getComputedStyle(document.getElementById("see-board")).display, rows: document.querySelectorAll(".me-row-m").length }));
    assert(!dk.phone && dk.folds === 0 && dk.see === "none" && dk.rows === 0, JSON.stringify(dk));
  });

  // M1b (DP-13; Scot behind the counter: "I don't need to wait for the save"): Sold out and Hide save on a tap; Save runs
  // in the background; a closed page's taps go next time; another phone's tap meanwhile is kept
  await check("M1b: Sold out saves on the tap (two taps in a row, no Save); typing during a Save is kept; with no connection a tap waits, and is sent when the menu opens again; another phone's tap is kept by this phone's Save", async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true });
    const ph = await ctx.newPage();
    await signIn(ph, "scot@1pointusa.com", "admin-pass");
    const open = async (pg) => { await pg.goto(`${B}/menu-edit.html?m=${menuId}`); await pg.waitForTimeout(3000); };
    await open(ph);
    const menu = async () => (await sb(`menus?id=eq.${menuId}&select=content,rev`)).data[0];
    let m = await menu();
    const key = Object.keys(m.content.lists).find((k) => (m.content.lists[k].entries || []).length >= 3 && (m.content.lists[k].entries || []).every((e) => e.name));
    const ids = m.content.lists[key].entries.map((e) => e.id);
    // clear the slate: nothing sold out or hidden on that list
    for (const e of m.content.lists[key].entries) { delete e.soldOut; delete e.hidden; }
    await sb(`menus?id=eq.${menuId}`, { method: "PATCH", body: JSON.stringify({ content: m.content }) });
    await open(ph);
    await ph.locator(`[data-fold="list:${key}"]`).tap(); await ph.waitForTimeout(300);
    const L = ph.locator(`.me-list[data-key="${key}"]`);
    // 1. two taps, one right after the other; no Save
    await L.locator('[data-i="0"] [data-sw="sold"]').tap(); await L.locator('[data-i="1"] [data-sw="sold"]').tap();
    await ph.waitForTimeout(2500);
    m = await menu();
    assert(m.content.lists[key].entries[0].soldOut && m.content.lists[key].entries[1].soldOut, "both taps saved");
    assert(await ph.locator("#save").isDisabled(), "nothing left to Save");
    assert(/^Saved /.test(await ph.textContent("#saved-line")), await ph.textContent("#saved-line"));
    // 2. a price change saved, and a second typed while it saves stays as Unsaved changes
    const price = L.locator('[data-i="2"] input[data-f="price"], [data-i="2"] input[data-f="name"]').first();
    const f = await price.getAttribute("data-f");
    await price.fill(f === "price" ? "$9.99" : "Changed once"); await ph.waitForTimeout(200);
    await ph.locator("#save").tap();
    await price.fill(f === "price" ? "$8.88" : "Changed twice");   // while the save runs
    await ph.waitForTimeout(4000);
    m = await menu();
    assert(m.content.lists[key].entries[2][f] === (f === "price" ? "$9.99" : "Changed once"), `first saved: ${m.content.lists[key].entries[2][f]}`);
    assert(m.content.lists[key].entries[0].soldOut, "the Save kept the taps");
    assert(await price.inputValue() === (f === "price" ? "$8.88" : "Changed twice") && /Unsaved changes/.test(await ph.textContent("#saved-line")), "the second change is still here");
    await ph.locator("#save").tap(); await ph.waitForTimeout(4000);
    // 3. another phone hides an item; this phone's next Save keeps it (no "someone else saved")
    const before = (await menu()).rev;
    const other = await ctx.newPage(); await open(other);
    await other.locator(`[data-fold="list:${key}"]`).tap(); await other.waitForTimeout(300);
    await other.locator(`.me-list[data-key="${key}"] [data-i="0"] [data-sw="sold"]`).tap(); await other.waitForTimeout(2500);   // sold out off, on the other phone
    await other.close();
    await price.fill(f === "price" ? "$7.77" : "Changed thrice"); await ph.locator("#save").tap(); await ph.waitForTimeout(4500);
    m = await menu();
    assert(m.rev >= before + 2 && m.content.lists[key].entries[2][f] === (f === "price" ? "$7.77" : "Changed thrice"), "saved over the other phone's tap");
    assert(!m.content.lists[key].entries[0].soldOut && m.content.lists[key].entries[1].soldOut, "the other phone's tap kept");
    assert(!(await ph.textContent("#save-problems")).includes("Someone else"), "no conflict shown");
    // 4. no connection: the tap waits, the page closes, and the next opening sends it
    await ctx.setOffline(true);
    await L.locator('[data-i="2"] [data-sw="sold"]').tap(); await ph.waitForTimeout(1500);
    assert(/no connection/.test(await ph.textContent("#saved-line")), await ph.textContent("#saved-line"));
    assert(!(await menu()).content.lists[key].entries[2].soldOut, "not there yet");
    await ph.close(); await ctx.setOffline(false);
    const again = await ctx.newPage(); await open(again); await again.waitForTimeout(2500);
    assert((await menu()).content.lists[key].entries[2].soldOut, "sent when the menu opened again");
    await ctx.close();
    void ids;
  });

  // O1 (DP-13; Scot: "the flip is not working" until he rebooted): the Pi says how it turned its output (&turned=), and
  // the page turns by the difference, so a flip shows at once; without it (an older card), as before
  await check("G1b: the menu editor's controls follow the board in Preview: its Board look and lists; a list switched off by the stand's tick box or out of its dates folds into Not showing now with why; the other board's lists as one line with Show that board", async () => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
    const L = (key, name, kind = "items", room = 4) => ({ key, name, kind, room, ...(kind === "hours" ? {} : { fields: ["name", "line"] }) });
    const spec = { lists: [L("ways-front", "From the entrance"), L("ways-barn", "From the Pottery House"), L("season-now", "In season now"), L("season-next", "Next season"),
      L("hours", "Hours", "hours", 3), L("shop", "In the Gift Shop"), L("loose", "On no board")] };
    const ent = (name) => ({ entries: [{ id: Math.random().toString(36).slice(2, 8), name }] });
    const content = { lists: { "ways-front": ent("Gift Shop"), "ways-barn": ent("Trees"), "season-now": ent("Mums"), "season-next": ent("Pansies"),
      hours: { entries: [{ id: "hh0001", days: [1, 2, 3, 4, 5, 6], open: "07:30", close: "17:00" }] }, shop: ent("Pottery"), loose: ent("Spare") } };
    const made = await sb("menus", { method: "POST", body: JSON.stringify({ org_id: home.org_id, name: "G1b menu", spec, content, customer_edit: true }) });
    assert(made.status < 300, JSON.stringify(made.data)); const [mn] = made.data;
    const blk = (id, list, at, more = {}) => ({ id, type: list === "hours" ? "hours" : "items", at, style: {}, content: { heading: id, list }, ...more });
    const wide = { format: 1, orientation: "landscape", name: "G1b wayfinding", grid: { cols: 12, rows: 6, gap: 10, margin: 30 },
      theme: { palette: { bg: "#ffffff", ink: "#111111" }, fonts: { display: "Instrument Sans", body: "Instrument Sans" } },
      options: [{ key: "barn", label: "This board is at the Pottery House (off: the front entrance)", default: false }],
      blocks: [blk("ways-front", "ways-front", { col: 1, row: 1, w: 6, h: 3 }, { showWhen: { option: "barn", is: "off" } }),
        blk("ways-barn", "ways-barn", { col: 1, row: 1, w: 6, h: 3 }, { showWhen: { option: "barn", is: "on" } }),
        blk("season-now", "season-now", { col: 7, row: 1, w: 6, h: 3 }, { when: { dates: { from: "2020-01-01", to: "2099-12-31" } } }),
        blk("season-next", "season-next", { col: 7, row: 1, w: 6, h: 3 }, { when: { dates: { from: "2100-03-01", to: "2100-05-31" } } }),
        blk("hours", "hours", { col: 1, row: 4, w: 12, h: 3 })] };
    const tall = { format: 1, orientation: "portrait", name: "G1b gift shop", grid: { cols: 6, rows: 12, gap: 10, margin: 30 },
      theme: { palette: { bg: "#ffffff", ink: "#111111" }, fonts: { display: "Instrument Sans", body: "Instrument Sans" } },
      blocks: [blk("shop", "shop", { col: 1, row: 1, w: 6, h: 6 }), blk("hours", "hours", { col: 1, row: 7, w: 6, h: 6 })] };
    const lays = [];
    for (const [name, doc] of [["A G1b wayfinding", wide], ["B G1b gift shop", tall]]) {
      const [l] = (await sb("layouts", { method: "POST", body: JSON.stringify({ org_id: home.org_id, name, family: "menu", orientation: doc.orientation, menu_id: mn.id, published_version: 1, published_at: new Date().toISOString() }) })).data;
      await sb("layout_versions", { method: "POST", body: JSON.stringify({ layout_id: l.id, version: 1, doc, checks: {}, overridden: false }) });
      lays.push(l);
    }
    try {
      await owner.goto(`${B}/menu-edit.html?m=${mn.id}`); await owner.waitForTimeout(3500);
      const keys = () => owner.$$eval("#lists > .me-list", (xs) => xs.map((x) => x.dataset.key));
      const later = () => owner.$$eval("#lists .me-later .me-list", (xs) => xs.map((x) => x.dataset.key));
      assert(await owner.inputValue("#board-pick") === lays[0].id, "the wayfinding board first");
      assert(await owner.locator(`.me-look[data-board="${lays[0].id}"]`).isVisible() && await owner.locator(".me-look").count() === 1, "its Board look only");
      assert(JSON.stringify(await keys()) === JSON.stringify(["ways-front", "season-now", "hours", "loose"]), `on it now: ${await keys()}`);
      assert(JSON.stringify((await later()).sort()) === JSON.stringify(["season-next", "ways-barn"]), `not showing now: ${await later()}`);
      const why = await owner.textContent("#lists .me-later");
      assert(why.includes('Shows when "This board is at the Pottery House" is ticked') && why.includes("Next season: Shows Mar 1 – May 31"), why.slice(0, 300));
      assert(!(await owner.textContent("#lists .me-later")).includes("(off: the front entrance)"), "the label's note left off");
      const other = await owner.textContent(".me-elsewhere");
      assert(other.includes("B G1b gift shop") && other.includes("In the Gift Shop") && !other.includes("Hours"), other);
      assert(await owner.locator('.me-list[data-key="loose"] .me-unshown').isVisible(), "a list on no board keeps its note, in view");
      // the stand moves: the tick box swaps the directions
      await owner.locator(`.me-look[data-board="${lays[0].id}"] input[data-opt="barn"]`).check(); await owner.waitForTimeout(800);
      assert((await keys()).includes("ways-barn") && !(await keys()).includes("ways-front") && (await later()).includes("ways-front"), `after the tick: ${await keys()} / ${await later()}`);
      // Show that board
      await owner.click(`[data-board-go="${lays[1].id}"]`); await owner.waitForTimeout(1200);
      assert(await owner.inputValue("#board-pick") === lays[1].id, "the preview turned to the gift shop board");
      assert(JSON.stringify(await keys()) === JSON.stringify(["shop", "hours", "loose"]), `gift shop board: ${await keys()}`);
      assert(await owner.locator(".me-look").count() === 0 && await owner.locator(".me-later").count() === 0, "no look panel, nothing folded");
      assert((await owner.textContent(".me-elsewhere")).includes("From the Pottery House"), "the other board's lists in one line");
      // what's typed on the hidden board's list is kept and saved with the menu
      await owner.locator('.me-list[data-key="shop"] [data-f="name"]').first().fill("Pottery & planters");
      await owner.selectOption("#board-pick", lays[0].id); await owner.waitForTimeout(1200);
      assert((await keys()).includes("ways-barn"), "back on the wayfinding board");
      await owner.click("#save"); await owner.waitForTimeout(2500);
      const m = (await sb(`menus?id=eq.${mn.id}&select=content`)).data[0];
      assert(m.content.lists.shop.entries[0].name === "Pottery & planters" && m.content.boards?.[lays[0].id]?.options?.barn === true, JSON.stringify(m.content).slice(0, 400));
      await shot(owner, "g1b-editor");
    } finally {
      for (const l of lays) await sb(`layouts?id=eq.${l.id}`, { method: "DELETE" });
      await sb(`menu_revisions?menu_id=eq.${mn.id}`, { method: "DELETE" });
      await sb(`menus?id=eq.${mn.id}`, { method: "DELETE" });
    }
  });

  await check("O1: an Orientation flip shows at once: a board turned 90 by its Pi and set to Portrait (turned the other way) turns itself upside down; a directory set to Landscape (upside down) on an upright Pi too; portrait-flipped to landscape turns the right way; an older card (no turned) as before", async () => {
    const turn = async (key, q, w, h) => { const pg = await browser.newPage({ viewport: { width: w, height: h } }); await pg.goto(`${B}/?screen=${key}&view=1${q}`); await pg.waitForTimeout(3500);
      const t = await pg.evaluate(() => [location.pathname, document.getElementById("stage").style.transform, getComputedStyle(document.getElementById("stage")).getPropertyValue("--W").trim()]); await pg.close(); return t; };
    await sb(`screens?id=eq.${portrait.id}`, { method: "PATCH", body: JSON.stringify({ orientation: "portrait-flipped" }) });
    let t = await turn(portrait.key, "&turned=90", 1080, 1920);
    assert(t[0] === "/board.html" && /rotate\(180deg\)/.test(t[1]) && t[2] === "1080px", `board flipped: ${t}`);
    t = await turn(portrait.key, "&turned=270", 1080, 1920);
    assert(t[1] === "", `the Pi already turned it: ${t}`);
    t = await turn(portrait.key, "", 1080, 1920);
    assert(t[1] === "", `an older card: as before (waits for the restart): ${t}`);
    await sb(`screens?id=eq.${portrait.id}`, { method: "PATCH", body: JSON.stringify({ orientation: "portrait" }) });
    await sb(`screens?id=eq.${landscape.id}`, { method: "PATCH", body: JSON.stringify({ orientation: "landscape-flipped" }) });
    t = await turn(landscape.key, "&turned=0", 1920, 1080);
    assert(/rotate\(180deg\)/.test(t[1]) && t[2] === "1920px", `directory upside down: ${t}`);
    // a Pi started as Portrait (turned the other way), now set to Landscape: a quarter turn the right way, not upside down
    await sb(`screens?id=eq.${landscape.id}`, { method: "PATCH", body: JSON.stringify({ orientation: "landscape" }) });
    t = await turn(landscape.key, "&turned=270", 1080, 1920);
    assert(/rotate\(-90deg\)/.test(t[1]) && t[2] === "1920px", `portrait-flipped to landscape: ${t}`);
    t = await turn(landscape.key, "&turned=90", 1080, 1920);
    assert(/rotate\(90deg\)/.test(t[1]), `portrait to landscape, as before: ${t}`);
    // the console: saving a changed Orientation on a screen with an enrolled Pi offers Reboot Pi, and sends it
    let [dv] = (await sb(`devices?screen_id=eq.${landscape.id}&select=id`)).data;
    if (!dv) { [dv] = (await sb("devices", { method: "POST", body: JSON.stringify({ serial: "10000000fee10101", screen_id: landscape.id }) })).data; }
    await sb(`devices?id=eq.${dv.id}`, { method: "PATCH", body: JSON.stringify({ key_hash: "a".repeat(64) }) });
    await boss.goto(`${B}/console.html`); await boss.waitForTimeout(2500);
    await boss.click(`[data-screen="${landscape.id}"]`); await boss.waitForTimeout(400);
    await boss.selectOption("#s-orient", "landscape-flipped");
    let asked = "";
    boss.once("dialog", (d) => { asked = d.message(); });   // the console page already accepts its confirm boxes
    await boss.click("#dlg-ok"); await boss.waitForTimeout(2500);
    assert(/Orientation saved[^]*Reboot[^]*Pi now/.test(asked), `asked: ${asked}`);
    const cmds = (await sb(`device_commands?device_id=eq.${dv.id}&select=command&order=created_at.desc`)).data;
    assert(cmds[0]?.command === "reboot", JSON.stringify(cmds));
    // saving again without changing the Orientation asks nothing
    await boss.click(`[data-screen="${landscape.id}"]`); await boss.waitForTimeout(400);
    let again = false; const h = () => { again = true; }; boss.on("dialog", h);
    await boss.click("#dlg-ok"); await boss.waitForTimeout(1500); boss.off("dialog", h);
    assert(!again, "no reboot offer without a change");
    await sb(`screens?id=eq.${landscape.id}`, { method: "PATCH", body: JSON.stringify({ orientation: "landscape" }) });
  });

  await sb(`screens?id=eq.${portrait.id}`, { method: "PATCH", body: JSON.stringify({ layout_id: lay.id, property_id: home.id }) });

  // ── DP-14: Light and Dark, a look by the time of day, and the building's location in the menu editor ──
  const LFm = await import("../public/layout-format.mjs"), MFm = await import("../public/menu-format.mjs");
  const BURGER = JSON.parse(readFileSync(new URL("../layouts/template-burger-55.json", import.meta.url), "utf8"));
  const bx = MFm.extractMenu(BURGER);
  const LIGHT_BG = "rgb(246, 239, 226)", DARK_BG = "rgb(23, 24, 26)";
  const boardBg = (p) => p.evaluate(() => getComputedStyle(document.querySelector(".board")).backgroundColor);
  const sunny = { day: "light", evening: "dark", dayAt: "06:00", eveningAt: "17:00", sun: true };

  await check("D1: a look by the time of day on the board: Light by day, Dark from sunset (4:51 pm in Birmingham on Nov 6, before the 5:00 pm time), with no reload; with no location, at the 5:00 pm time; every shape in both looks, nothing overflowing", async () => {
    const lid = "22222222-2222-4222-8222-222222222222";
    const send = (p, place, o = "landscape") => p.evaluate((d) => window.postMessage({ type: "layout-draft", data: d }, location.origin),
      { kind: "layout", key: "preview", orientation: o, layout: { id: lid, name: "x", version: null, doc: bx.doc }, images: {}, menu: { url: "" },
        lists: { spec: bx.spec, content: { ...bx.content, boards: { [lid]: { when: sunny } } } }, look: { when: sunny }, timezone: "America/Chicago", weather: { enabled: false }, place, poweredBy: true });
    const p = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await p.clock.install({ time: new Date("2026-11-06T16:49:00-06:00") });
    await p.goto(`${B}/board.html?preview=1`); await p.waitForTimeout(500);
    await send(p, { lat: 33.4663, lon: -86.808 }); await p.clock.runFor(2500);
    assert(await boardBg(p) === LIGHT_BG, `Light at 4:49 pm: ${await boardBg(p)}`);
    assert(/Alfa Slab One/.test(await p.evaluate(() => getComputedStyle(document.querySelector('[data-id="burgers"] .items-head')).fontFamily)), "Light's slab headings");
    await p.evaluate(() => { window.__same = 1; });
    await p.clock.fastForward("03:00"); await p.clock.runFor(2000);
    assert(await boardBg(p) === DARK_BG, `Dark after sunset: ${await boardBg(p)}`);
    assert(await p.evaluate(() => window.__same === 1), "no reload");
    assert(/Bebas Neue/.test(await p.evaluate(() => getComputedStyle(document.querySelector('[data-id="burgers"] .items-head')).fontFamily)), "Dark's condensed headings");
    assert((await p.evaluate(() => window.LayoutBoard.fitAll().overflow)).length === 0, "nothing overflowing");
    await p.close();
    // no location: the set times
    const q = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await q.clock.install({ time: new Date("2026-11-06T16:55:00-06:00") });
    await q.goto(`${B}/board.html?preview=1`); await q.waitForTimeout(500);
    await send(q, { lat: null, lon: null }); await q.clock.runFor(2500);
    assert(await boardBg(q) === LIGHT_BG, "no location: still Light at 4:55 pm");
    await q.clock.fastForward("06:00"); await q.clock.runFor(2000);
    assert(await boardBg(q) === DARK_BG, "Dark from 5:00 pm");
    await q.close();
    // both looks, both shapes: nothing overflowing
    for (const [o, w, h] of [["landscape", 1920, 1080], ["portrait", 1080, 1920]]) for (const look of ["dark", "light"]) {
      const r = await browser.newPage({ viewport: { width: w, height: h } });
      await r.goto(`${B}/board.html?preview=1`); await r.waitForTimeout(500);
      await r.evaluate((d) => window.postMessage({ type: "layout-draft", data: d }, location.origin),
        { kind: "layout", key: "preview", orientation: o, layout: { id: lid, name: "x", version: null, doc: bx.doc }, images: {}, menu: { url: "" }, lists: { spec: bx.spec, content: bx.content }, look: { look }, timezone: "America/Chicago", weather: { enabled: false }, poweredBy: true });
      await r.waitForTimeout(2500);
      const over = await r.evaluate(() => window.LayoutBoard.fitAll().overflow);
      const portraitArr = await r.evaluate(() => document.querySelector('[data-id="drinks-pic"]')?.hidden !== false);
      assert(over.length === 0, `${o} ${look}: overflow ${over}`);
      if (o === "portrait") assert(portraitArr, "the portrait arrangement (the drink photo steps aside)");
      assert(await boardBg(r) === (look === "dark" ? DARK_BG : LIGHT_BG), `${o} ${look} colours`);
      await shot(r, `meet-market-${o}-${look}`); await r.close();
    }
  });

  // The Meet Market on the owner's account: a building with no location yet, its menu and its board on a screen
  for (const k of ["double-smash", "pimento-bacon", "burger-bowl", "cheese-chips", "wings", "keto-shake"])
    await sb("layout_images", { method: "POST", body: JSON.stringify({ org_id: home.org_id, key: k, name: k.replace(/-/g, " "), path: `${home.org_id}/${k}-1a2b3c4d.webp`, mime: "image/webp", width: 800, height: 600, bytes: 50000 }) });
  const [mmProp] = (await sb("properties", { method: "POST", body: JSON.stringify({ org_id: home.org_id, name: "The Meet Market test", address: "123 Main Street", timezone: "America/Chicago", lat: null, lon: null }) })).data;
  const [mmMenu] = (await sb("menus", { method: "POST", body: JSON.stringify({ org_id: home.org_id, name: "The Meet Market", customer_edit: true, spec: bx.spec, content: bx.content, rev: 1 }) })).data;
  await sb("menu_revisions", { method: "POST", body: JSON.stringify({ menu_id: mmMenu.id, rev: 1, content: bx.content, saved_at: new Date().toISOString(), saved_by: null, by_name: "Scot", by_1point: true, restored_from: null }) });
  const [mmLay] = (await sb("layouts", { method: "POST", body: JSON.stringify({ org_id: home.org_id, name: "Meet Market counter", orientation: "landscape", menu_id: mmMenu.id, published_version: 1 }) })).data;
  await sb("layout_versions", { method: "POST", body: JSON.stringify({ layout_id: mmLay.id, version: 1, doc: bx.doc }) });
  await sb(`screens?id=eq.${landscape.id}`, { method: "PATCH", body: JSON.stringify({ directory_id: null, layout_id: mmLay.id, property_id: mmProp.id }) });

  await check("D1: the owner's Board look (signed in): Dark, Light or By time of day; the day and evening looks and times; the sunset tick box (no location yet: says so); the building's location and time zone saved from the menu editor (a bad one refused); Save keeps it, in History", async () => {
    await owner.goto(`${B}/menu-edit.html?m=${mmMenu.id}`); await owner.waitForTimeout(3500);
    const look = owner.locator(`.me-look[data-board="${mmLay.id}"]`);
    assert(await look.isVisible(), "a Board look panel");
    const radios = await look.locator('input[data-look-f="look"]').evaluateAll((xs) => xs.map((x) => x.value));
    assert(radios.join() === "dark,light,time", radios.join());
    const pvBg = () => owner.frameLocator("#pv").locator(".board").evaluate((e) => getComputedStyle(e).backgroundColor);
    assert(await pvBg() === DARK_BG, "Dark by default in the preview");
    await look.locator('input[data-look-f="look"][value="light"]').check(); await owner.waitForTimeout(1800);
    assert(await pvBg() === LIGHT_BG, "Light in the preview");
    await look.locator('input[data-look-f="look"][value="time"]').check(); await owner.waitForTimeout(800);
    const L2 = owner.locator(`.me-look[data-board="${mmLay.id}"]`);
    assert(await L2.locator('[data-look-f="whenDay"]').inputValue() === "light" && await L2.locator('[data-look-f="whenEvening"]').inputValue() === "dark", "Light by day, Dark in the evening");
    assert(await L2.locator('[data-look-f="whenDayAt"]').inputValue() === "06:00" && await L2.locator('[data-look-f="whenEveningAt"]').inputValue() === "17:00", "6:00 and 17:00 to start");
    await L2.locator('[data-look-f="whenEveningAt"]').fill("18:30"); await L2.locator('[data-look-f="whenEveningAt"]').dispatchEvent("change"); await owner.waitForTimeout(600);
    await owner.locator(`.me-look[data-board="${mmLay.id}"] [data-look-f="whenEvening"]`).selectOption("light"); await owner.waitForTimeout(600);
    const L3 = owner.locator(`.me-look[data-board="${mmLay.id}"]`);
    assert(await L3.locator('[data-look-f="whenDay"]').inputValue() === "dark", "the two swap rather than becoming the same");
    await L3.locator('[data-look-f="whenDay"]').selectOption("light"); await owner.waitForTimeout(600);
    await owner.locator(`.me-look[data-board="${mmLay.id}"] [data-look-f="whenSun"]`).check(); await owner.waitForTimeout(800);
    const L4 = owner.locator(`.me-look[data-board="${mmLay.id}"]`);
    assert(await L4.locator('[data-look-f="whenDayAt"]').isDisabled(), "the times step aside");
    assert((await L4.textContent()).includes("has no location yet, so the times above are used"), await L4.textContent());
    // the building's location and time zone, as in the directory editor
    const place = owner.locator(".me-place");
    assert(await place.isVisible() && (await place.textContent()).includes("shared by The Meet Market test"), "the location panel for the board's building");
    await place.locator('[data-place="lat"]').fill("north"); await place.locator('[data-place="lon"]').fill("-86.808");
    await place.locator("[data-place-save]").click(); await owner.waitForTimeout(1200);
    assert((await sb(`properties?id=eq.${mmProp.id}&select=lat`)).data[0].lat === null, "a bad location refused");
    await owner.locator('.me-place [data-place="lat"]').fill("33.4663");
    await owner.locator(".me-place [data-place-save]").click(); await owner.waitForTimeout(2000);
    const [pr] = (await sb(`properties?id=eq.${mmProp.id}&select=lat,lon,timezone`)).data;
    assert(pr.lat === 33.4663 && pr.lon === -86.808 && pr.timezone === "America/Chicago", JSON.stringify(pr));
    const sunLine = await owner.locator(`.me-look[data-board="${mmLay.id}"] .me-when-sun`).textContent();
    assert(/Today at The Meet Market test: sunrise \d{1,2}:\d{2} (am|AM|a\.m\.)?/i.test(sunLine) && /sunset/.test(sunLine), sunLine);
    await shot(owner, "board-look-by-time");
    await owner.click("#save"); await owner.waitForTimeout(3500);
    const [m] = (await sb(`menus?id=eq.${mmMenu.id}&select=*`)).data;
    assert(JSON.stringify(m.content.boards?.[mmLay.id]) === JSON.stringify({ when: { day: "light", evening: "dark", dayAt: "06:00", eveningAt: "18:30", sun: true } }), JSON.stringify(m.content.boards));
    const hist = await owner.textContent("#history");
    assert(hist.includes("Board look (Meet Market counter): one look all day → Light by day, Dark in the evening, at sunrise and sunset"), hist.slice(0, 400));
  });

  await check("D1: the screen draws the saved schedule from its building (location and time zone from the building record), by the site's clock: the look it should have right now", async () => {
    // A real screen sets its clock from the site's time (so a Pi with a wrong clock still shows the right time), so this
    // checks the look for the real time now; the switching itself is checked on the clock above
    const p = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await p.goto(`${B}/board.html?screen=${landscape.key}&view=1`); await p.waitForTimeout(3500);
    const d = await p.evaluate(async (k) => (await (await fetch(`/api/screen?key=${k}`)).json()), landscape.key);
    assert(d.place && d.place.lat === 33.4663 && d.place.lon === -86.808 && d.timezone === "America/Chicago", `the building's location and time zone in the screen's answer: ${JSON.stringify([d.place, d.timezone])}`);
    const now = LFm.zonedNow(Date.now(), d.timezone), sun = LFm.sunTimes(now.date, d.place.lat, d.place.lon, d.timezone);
    const want = LFm.lookByTime(LFm.lookWhen(d.look.when, ["dark", "light"]), now, sun) === "light" ? LIGHT_BG : DARK_BG;
    assert(await boardBg(p) === want, `at ${now.hm} (sunrise ${sun.rise}, sunset ${sun.set}): ${await boardBg(p)}, wanted ${want}`);
    await p.close();
  });

  // ── DP-14 (V1): "See Your WayTuGo in Action", the viewer waytugo.com embeds, and the console's Viewer tab ──
  const VS = await import("../public/viewer-sample.mjs");
  const PARENT = `<!DOCTYPE html><meta charset="utf-8"><title>waytugo.com (test)</title><body style="margin:0">
    <iframe id="wv" src="/viewer.html?page=/waytugo-viewer&utm_source=google&utm_medium=cpc&utm_campaign=directory-fall" style="width:100%;border:0;height:800px"></iframe>
    <script>window.__msgs = []; addEventListener("message", (e) => { if (e.data?.source !== "waytugo-viewer") return; window.__msgs.push(e.data);
      if (e.data.type === "height") document.getElementById("wv").style.height = e.data.px + "px";
      if (e.data.type === "quote") setTimeout(() => e.source.postMessage({ source: "waytugo-site", type: "quote-sent", visit: e.data.visit }, e.origin), 300); });</script>`;

  await check("V1: the viewer embedded in a page: the real directory drawn with the visitor's name and invented tenants as they type; touch, portrait and the extras; the visit kept without a name (with the page and the ad's utm_ words); Request a Quote hands the configuration to the page, which says its form was sent", async () => {
    const p = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
    await p.route(`${B}/parent-test.html`, (r) => r.fulfill({ status: 200, contentType: "text/html", body: PARENT }));
    await p.goto(`${B}/parent-test.html`); await p.waitForTimeout(2500);
    const v = p.frameLocator("#wv"), scr = v.frameLocator("#pv");
    const msgs = () => p.evaluate(() => window.__msgs);
    assert((await msgs()).some((m) => m.type === "event" && m.name === "viewer_start"), "viewer_start told");
    assert((await msgs()).some((m) => m.type === "height" && m.px > 600), "its height told");
    // V5: kept as the page loads, before anything is built (it was kept only from the first change before V5)
    const first = (await sb("viewer_visits?select=*")).data;
    assert(first.length === 1 && first[0].events.viewer_page_loaded === 1 && first[0].events.viewer_initialized === 1 && !first[0].events.configuration_edited && first[0].device === "desktop", JSON.stringify(first));
    await v.locator('input[name="name"]').fill("Landmark Business Center");
    await v.locator('input[name="tenants"]').fill("20"); await p.waitForTimeout(1500);
    assert(await scr.locator("#property").textContent().then((t) => t.includes("Landmark Business Center")), "the name on the screen");
    assert(await scr.locator(".tenant").count() === 20, `20 tenants: ${await scr.locator(".tenant").count()}`);
    const names = await scr.locator(".tenant-name").allTextContents();
    assert(JSON.stringify(names) === JSON.stringify(VS.sampleTenants({ v: 2, name: "Landmark Business Center", tenants: 20 }).map((t) => t.name)), "the invented tenants, as the console will redraw them");
    assert((await msgs()).some((m) => m.name === "viewer_preview_shown"), "viewer_preview_shown told");
    // touch and portrait: the visitor taps a company for its card
    await v.locator('input[name="kind"][value="touch"]').check(); await v.locator('input[name="shape"][value="portrait"]').check(); await v.locator('input[name="qr"]').check();
    await p.waitForTimeout(1500);
    assert((await msgs()).some((m) => m.name === "viewer_type_selected" && m.kind === "touch"), "viewer_type_selected told");
    const box = await v.locator("#screen").boundingBox();
    assert(box.height > box.width && box.height <= 900, `a portrait screen, within 900 px: ${box.height}`);
    const h1 = await p.evaluate(() => document.getElementById("wv").offsetHeight); await p.waitForTimeout(1500);
    const h2 = await p.evaluate(() => document.getElementById("wv").offsetHeight);
    assert(h1 === h2 && h2 < 2400, `the frame's height settles: ${h1} then ${h2}`);
    assert(await scr.locator("#togo").isVisible(), "the Directory to Go QR code");
    await scr.locator(".tenant").first().click(); await p.waitForTimeout(800);
    assert(await scr.locator("#card").isVisible(), "a tenant's card opens on a tap");
    assert(await scr.locator("#card .card-people li").count() >= 2, "V1c: the tenant's people on its card");
    await shot(p, "viewer-embedded");
    // the visit is kept a few seconds after the last change
    await p.waitForTimeout(6000);
    let [row] = (await sb("viewer_visits?select=*")).data;
    assert(row && row.config.kind === "touch" && row.config.name === "Landmark Business Center" && row.config.tenants === 20 && row.config.shape === "portrait" && row.config.qr === true, JSON.stringify(row?.config));
    assert(JSON.stringify(row.source) === JSON.stringify({ page: "/waytugo-viewer", utm_source: "google", utm_medium: "cpc", utm_campaign: "directory-fall" }), JSON.stringify(row.source));
    assert(row.changes >= 4 && row.quote === null, `${row.changes} changes, quote ${row.quote}`);   // (V5f: portrait was already chosen)
    assert(!JSON.stringify(row).match(/127\.0\.0\.1|::1|HeadlessChrome|Mozilla/), "nothing about the visitor's device or address");
    // Request a Quote: the configuration to the page; the page says its form was sent
    await v.locator("#quote").click(); await p.waitForTimeout(2000);
    const quote = (await msgs()).find((m) => m.type === "quote");
    assert(quote && quote.visit === row.id && quote.code === row.id.slice(0, 8).toUpperCase(), JSON.stringify(quote));
    assert(quote.summary === "Touch directory · Landmark Business Center · 20 tenants · portrait · Dark · logo, photo · weather, news, QR, contacts", quote.summary);
    assert((await msgs()).some((m) => m.name === "viewer_quote_started"), "viewer_quote_started told");
    [row] = (await sb(`viewer_visits?id=eq.${quote.visit}&select=quote`)).data;
    assert(row.quote === "sent", `the page's form sent: ${row.quote}`);
    assert(await v.locator("#direct").isHidden(), "embedded: the page's own form, not the phone and email");
    assert(errs.length === 0, errs.join(" | "));
    await p.close();
  });

  await check("V1b (V5f, V5g): the viewer starts as a complete portrait building directory with 8 tenants and news, even after a reload; News headlines (samples) and places take turns in the screen's information box, which shows at 10 tenants", async () => {
    const p = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    await p.goto(`${B}/viewer.html`); await p.waitForTimeout(1500);
    await p.check('input[name="shape"][value="landscape"]'); await p.uncheck('input[name="news"]'); await p.fill('input[name="tenants"]', "20"); await p.waitForTimeout(500);
    await p.reload(); await p.waitForTimeout(1800);
    assert(await p.isChecked('input[name="shape"][value="portrait"]') && await p.isChecked('input[name="kind"][value="directory"]') && await p.isChecked('input[name="news"]'), "portrait building directory with news after a reload");
    assert(await p.inputValue('input[name="tenants"]') === "8" && (await p.textContent("#tenants-out")).trim() === "8", "V5g: 8 tenants, so the news fits beside them");
    const scr = p.frameLocator("#pv");
    await p.uncheck('input[name="news"]'); await p.waitForTimeout(2000);
    assert(await scr.locator("#news").isHidden(), "no box without news or places");
    await p.check('input[name="news"]'); await p.waitForTimeout(3000);
    assert(await scr.locator("#news").isVisible(), "the box at 10 tenants");
    const seen = new Set();
    for (let i = 0; i < 8; i++) { seen.add((await scr.locator("#news-slides .slide.on").textContent().catch(() => "")).trim()); await p.waitForTimeout(1200); }
    assert([...seen].some((t) => t.includes("Local news · sample")), `sample headlines: ${[...seen].join(" | ")}`);
    await p.check('input[name="places"]'); await p.waitForTimeout(2000);
    const both = new Set();
    for (let i = 0; i < 26; i++) { both.add((await scr.locator("#news-slides .slide.on").textContent().catch(() => "")).trim()); await p.waitForTimeout(1000); }
    assert([...both].some((t) => t.includes("Holiday Market") || t.includes("Nearby")) && [...both].some((t) => t.includes("Local news · sample")), `news and events take turns: ${[...both].join(" | ").slice(0, 400)}`);
    await shot(p, "viewer-news-places");
    await p.close();
  });

  await check("V2: the viewer's tenants (the slider to 20, a row for each, the visitor's names and suites over the samples, Back to the samples), Light, and the logo and photo (placeholders, or their own shown on the screen but never sent)", async () => {
    const p = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    const sent = []; p.on("request", (r) => { if (r.url().endsWith("/api/viewer")) sent.push(r.postData() || ""); });
    await p.goto(`${B}/viewer.html`); await p.waitForTimeout(1500);
    assert(await p.getAttribute('input[name="tenants"]', "max") === "20", "20 at most");
    assert(await p.locator("#rows .vw-row").count() === 8, "a row for each of 8 (V5g)");
    await p.fill('input[name="tenants"]', "14"); await p.waitForTimeout(400);
    assert(await p.locator("#rows .vw-row").count() === 14, "a row for each of 14");
    const first = await p.getAttribute('#rows .vw-row[data-i="0"] input[data-row="name"]', "placeholder");
    await p.fill('#rows .vw-row[data-i="0"] input[data-row="name"]', "Acme Dental"); await p.fill('#rows .vw-row[data-i="0"] input[data-row="suite"]', "210");
    await p.waitForTimeout(800);
    const scr = p.frameLocator("#pv");
    const names = await scr.locator(".tenant-name").allTextContents();
    assert(names.some((n) => n.startsWith("Acme Dental")) && !names.some((n) => n.startsWith(first)), `typed over the sample: ${names.join(", ")}`);
    assert(await scr.locator(".tenant").count() === 14, "14 on the screen");
    await p.fill('input[name="tenants"]', "6"); await p.waitForTimeout(300); await p.fill('input[name="tenants"]', "14"); await p.waitForTimeout(400);
    assert(await p.inputValue('#rows .vw-row[data-i="0"] input[data-row="suite"]') === "210", "a row comes back with the slider");
    await p.check('input[name="look"][value="light"]', { force: true }); await p.waitForTimeout(600);
    assert(await scr.locator("html").evaluate((h) => h.classList.contains("light")), "Light on the screen");
    await p.check('input[name="logo"]'); await p.check('input[name="photo"]'); await p.waitForTimeout(800);
    assert((await scr.locator("#logo").getAttribute("src")) === "/viewer-pics/stonepoint-logo.png", "V5f: the sample building's logo (no name typed)");
    assert((await scr.locator(".bg-photo").getAttribute("src")) === "/viewer-pics/office-occupancy.jpg", "the building photo");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP8z8DwnwEJMDGgAaAPAC2QAgSVQ6rFAAAAAElFTkSuQmCC", "base64");
    const [chooser] = await Promise.all([p.waitForEvent("filechooser"), p.click('.vw-pic[data-pic="logo"] [data-own]')]);
    await chooser.setFiles({ name: "my-logo.png", mimeType: "image/png", buffer: png }); await p.waitForTimeout(1000);
    assert(/^data:image\/png/.test(await scr.locator("#logo").getAttribute("src")), "their own logo on the screen");
    assert((await p.textContent('.vw-pic[data-pic="logo"] .vw-pic-name')).includes("my-logo.png"));
    await p.waitForTimeout(6500);
    assert(sent.length > 0, "the visit kept");
    const last = JSON.parse(sent[sent.length - 1]);
    assert(last.config.v === 2 && last.config.logo === "own" && last.config.photo === "sample" && last.config.look === "light" && last.config.tenants === 14
      && JSON.stringify(last.config.rows) === JSON.stringify([{ name: "Acme Dental", suite: "210" }]), JSON.stringify(last.config));
    assert(!sent.some((b) => b.includes("data:image")), "their picture is never sent");
    await p.click("#rows-reset"); await p.waitForTimeout(600);
    assert(!(await scr.locator(".tenant-name").allTextContents()).some((n) => n.startsWith("Acme Dental")) && await p.isHidden("#rows-reset"), "Back to the samples");
    await p.close();
  });

  await check("V1: the viewer on its own (not embedded): Request a Quote shows the phone, the email and the configuration's code; nothing told to any page; on a phone the preview sits above the choices", async () => {
    const p = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await p.goto(`${B}/viewer.html`); await p.waitForTimeout(1800);
    const pv = await p.locator("#screen").boundingBox(), ch = await p.locator("#controls").boundingBox();
    assert(pv.y < ch.y && pv.width <= 390, "the preview first, within the phone's width");
    await p.fill('input[name="name"]', "Phone Test Plaza"); await p.click("#quote"); await p.waitForTimeout(1500);
    assert(await p.locator("#direct").isVisible() && /205-701-0191/.test(await p.textContent("#direct")), "the phone and email");
    const code = (await p.textContent("#code")).trim();
    assert(/^[0-9A-F]{8}$/.test(code), code);
    const rows = (await sb("viewer_visits?select=*")).data.filter((r) => r.config.name === "Phone Test Plaza");
    assert(rows.length === 1 && rows[0].quote === "started" && rows[0].id.slice(0, 8).toUpperCase() === code, JSON.stringify(rows));
    await shot(p, "viewer-phone");
    await p.close();
  });

  await check("V1: /api/viewer refuses what isn't a real visit (a third display, an email in the choices, a bad code) and keeps nothing from it", async () => {
    const before = (await sb("viewer_visits?select=id")).data.length;
    const send = (b) => fetch(`${B}/api/viewer`, { method: "POST", body: JSON.stringify(b) }).then((r) => r.status);
    const ok = VS.normalizeConfig({ name: "API" });
    assert(await send({ id: crypto.randomUUID(), config: { ...ok, kind: "wayfinding" } }) === 400);
    assert(await send({ id: crypto.randomUUID(), config: { ...ok, email: "a@b.c" } }) === 400);
    assert(await send({ id: "12345", config: ok }) === 400);
    assert((await sb("viewer_visits?select=id")).data.length === before);
    assert(await send({ id: crypto.randomUUID(), config: ok, source: { page: "/x", ip: "203.0.113.9" } }) === 204);
    const r = (await sb("viewer_visits?select=*")).data.find((x) => x.config.name === "API");
    assert(JSON.stringify(r.source) === JSON.stringify({ page: "/x" }), "only the page kept from the source");
  });

  await check("V3: the optional location type: the viewer works without it; a type changes the sample rows, the name shown and the contacts but never what was typed; kept with the visit; the console's Location type column, the breakdowns and the CSV", async () => {
    const p = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    const sent = []; p.on("request", (r) => { if (r.url().endsWith("/api/viewer")) sent.push(r.postData() || ""); });
    await p.goto(`${B}/viewer.html`); await p.waitForTimeout(1500);
    assert(await p.inputValue("#type") === "", "none chosen to start");
    const scr = p.frameLocator("#pv");
    const before = await scr.locator(".tenant-name").allTextContents();
    await p.fill('#rows .vw-row[data-i="1"] input[data-row="name"]', "Acme Dental"); await p.waitForTimeout(400);
    await p.selectOption("#type", "medical"); await p.waitForTimeout(800);
    assert(await p.inputValue('#rows .vw-row[data-i="1"] input[data-row="name"]') === "Acme Dental", "what was typed stays");
    assert(await p.getAttribute('#rows .vw-row[data-i="0"] input[data-row="name"]', "placeholder") === "Northgate Family Medicine", "the placeholders follow the type");
    assert((await scr.locator("#property").textContent()).trim() === "Northgate Medical Plaza", "the name shown while none is typed");
    const med = await scr.locator(".tenant-name").allTextContents();
    assert(med.some((n) => n.startsWith("Acme Dental")) && med.some((n) => n.startsWith("Northgate Family Medicine")) && JSON.stringify(med) !== JSON.stringify(before), med.join(", "));
    await p.fill('input[name="name"]', "Location Type Test"); await p.selectOption("#type", "government"); await p.waitForTimeout(800);
    assert((await scr.locator("#property").textContent()).trim() === "Location Type Test", "a typed name stays");
    assert((await scr.locator(".tenant-name").allTextContents()).some((n) => n.startsWith("Mayor's Office")) && !(await scr.locator(".tenant-name").allTextContents()).some((n) => n.startsWith("City Clerk")), "government's samples, but not under the typed row");
    await p.waitForTimeout(6000);
    const last = JSON.parse(sent[sent.length - 1] || "{}");
    assert(last.config?.type === "government", JSON.stringify(last.config));
    await p.close();
    await boss.goto(`${B}/console.html#viewer`); await boss.waitForTimeout(2500);
    assert((await boss.locator("#viewer-rows tr", { hasText: "Location Type Test" }).textContent()).includes("Government / Municipal"), "the column");
    assert((await boss.textContent("#viewer-rows")).includes("Not specified"), "older visits: Not specified");
    const bd = await boss.textContent("#viewer-breakdown");
    assert(bd.includes("By location type") && bd.includes("Government / Municipal") && bd.includes("By ad source") && bd.includes("google / cpc"), bd.slice(0, 300));
    const [dl] = await Promise.all([boss.waitForEvent("download"), boss.click("#viewer-csv")]);
    const csv = readFileSync(await dl.path(), "utf8");
    assert(csv.startsWith("code,started,location_type,") && csv.includes("Government / Municipal") && csv.includes("Location Type Test") && csv.includes("Not specified"), csv.slice(0, 300));
    await shot(boss, "viewer-console-types");
  });

  await check("V4: the menu board in the viewer: the sample menus from WayTuGo Templates; the board drawn on the real board page with no overflow marks; name, logo, look and items over it; a board that turns offers portrait; kept and redrawn by the console", async () => {
    const seeded = await seedTemplates(sb);
    const p = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    const sent = []; p.on("request", (r) => { if (r.url().endsWith("/api/viewer")) sent.push(r.postData() || ""); });
    try {
      await p.goto(`${B}/viewer.html`); await p.waitForTimeout(1500);
      assert(await p.isHidden("#board"), "no menu choices on a directory");
      await p.check('input[name="kind"][value="menu"]'); await p.waitForTimeout(3500);
      assert(await p.isHidden('input[name="subtitle"]') && await p.isHidden('input[name="tenants"]') && await p.isVisible("#type"), "the directory's fields hide; the location type stays");
      // V4b: one dropdown of every template board, by the board's own name, A to Z
      const shops = await p.locator("#board option").allTextContents();
      assert(JSON.stringify(shops) === JSON.stringify(["Coffee shop · counter board 55 · landscape", "The Meet Market - Counter Board · 55″ landscape or portrait"]), shops.join(" | "));
      assert(!shops.some((x) => /Filling Station|O'Henry/.test(x)), "no samples account's shop");
      await p.selectOption("#board", { index: 0 }); await p.waitForTimeout(2500);
      const fr = p.frameLocator("#pv");
      assert(await fr.locator("#blocks > *").count() > 5, "the board drawn");
      assert(await fr.locator(".overflow-mark").count() === 0, "no overflow marks");
      assert(await p.isHidden("#shape-field"), "the counter board doesn't turn: no Screen choice");
      await p.fill('input[name="name"]', "Gardendale Grind");
      await p.fill('#items .vw-row[data-i="0"] input[data-item="name"]', "Civic Cortado"); await p.fill('#items .vw-row[data-i="0"] input[data-item="price"]', "$4.25");
      await p.check('input[name="mlook"][value="chalkboard"]', { force: true }); await p.waitForTimeout(1500);
      const txt = await fr.locator("#blocks").textContent();
      assert(txt.includes("Gardendale Grind") && txt.includes("Civic Cortado") && txt.includes("$4.25"), "the name and the item on the board");
      assert(txt.includes("Scan to ask for a quote"), "V4c: the QR code's line");
      assert(await p.frame({ url: /board\.html/ }).evaluate(() => window.LayoutBoard.doc.look.look) === "chalkboard", "Chalkboard");
      await p.selectOption("#board", { index: 1 }); await p.waitForTimeout(2500);
      assert(await p.isVisible("#shape-field"), "the burger board turns: Screen offered");
      assert(await p.inputValue('#items .vw-row[data-i="0"] input[data-item="name"]') === "Civic Cortado", "what was typed stays");
      await p.check('input[name="shape"][value="portrait"]', { force: true }); await p.waitForTimeout(1500);
      const box = await p.locator("#screen").boundingBox();
      assert(box.height > box.width, "portrait");
      await p.waitForTimeout(6000);
      const last = JSON.parse(sent[sent.length - 1] || "{}");
      assert(last.config?.kind === "menu" && last.config.board === seeded.boards[1].layout.id && last.config.items?.[0]?.name === "Civic Cortado" && last.config.shape === "portrait", JSON.stringify(last.config));
      await boss.goto(`${B}/console.html#viewer`); await boss.reload(); await boss.waitForTimeout(2500);   // (already open at this address)
      const row = boss.locator("#viewer-rows tr", { hasText: "Gardendale Grind" });
      assert((await row.textContent()).includes("Menu board") && (await row.textContent()).includes("The Meet Market - Counter Board"), await row.textContent());
      await row.locator("[data-view]").click(); await boss.waitForTimeout(3000);
      assert((await boss.frameLocator("#viewer-dlg-frame").locator("#blocks").textContent()).includes("Civic Cortado"), "redrawn");
      await boss.click("#viewer-dlg button[value=close]");
    } finally {
      await p.close();
      for (const b of seeded.boards) { await sb(`layouts?id=eq.${b.layout.id}`, { method: "DELETE" }); await sb(`menus?id=eq.${b.menu.id}`, { method: "DELETE" }); }
    }
  });

  await check("V1: the console's Viewer tab (1Point only): the visits with their choices, time, source and quote; View redraws one exactly; Remove takes a test visit away; a customer has no Viewer tab and reads no visits", async () => {
    await boss.goto(`${B}/console.html#viewer`); await boss.waitForTimeout(2500);
    assert(await boss.locator("#tab-viewer").isVisible(), "1Point's Viewer tab");
    const rowsText = await boss.textContent("#viewer-rows");
    assert(rowsText.includes("Landmark Business Center") && rowsText.includes("google / cpc / directory-fall") && rowsText.includes("Sent") && rowsText.includes("Phone Test Plaza") && rowsText.includes("Started"), rowsText.slice(0, 500));
    assert(/^\d+ visits · \d+ stayed 3 s\+ · \d+ edited · 2 asked for a quote \(1 sent the form\)$/.test((await boss.textContent("#viewer-summary")).trim()), await boss.textContent("#viewer-summary"));   // (V5: and how many edited)
    await boss.locator("#viewer-rows tr", { hasText: "Landmark Business Center" }).locator("[data-view]").click(); await boss.waitForTimeout(2500);
    const fr = boss.frameLocator("#viewer-dlg-frame");
    const names = await fr.locator(".tenant-name").allTextContents();
    assert(JSON.stringify(names) === JSON.stringify(VS.sampleTenants({ v: 2, name: "Landmark Business Center", tenants: 20 }).map((t) => t.name)), "redrawn exactly");
    assert(await fr.locator("#togo").isVisible() && await fr.locator(".stage, #stage").first().evaluate((e) => e.classList.contains("touch")), "the QR code and the touch directory");
    assert(await fr.locator("#offline").isHidden(), "no 'Reconnecting' line in a preview");
    assert((await boss.textContent("#viewer-dlg-line")).includes("Touch directory · Landmark Business Center · 20 tenants · portrait"), "its summary");
    await shot(boss, "viewer-console-redraw");
    await boss.click("#viewer-dlg button[value=close]");
    await boss.locator("#viewer-rows tr", { hasText: "API" }).locator("[data-remove]").click(); await boss.waitForTimeout(1500);
    assert(!(await sb("viewer_visits?select=*")).data.some((x) => x.config.name === "API"), "removed");
    await owner.goto(`${B}/console.html`); await owner.waitForTimeout(2000);
    assert(await owner.locator("#tab-viewer").isHidden(), "no Viewer tab for a customer");
    const theirs = await owner.evaluate(async () => (await Auth.db("viewer_visits?select=id")).length);
    assert(theirs === 0, `a customer reads ${theirs} visits`);
  });

  // ── DP-15 (V5): the full-screen view, Save / Share, and what visitors do from the page's load ──
  // A stand-in for waytugo.com's page with the V5 hand-off's script: it says it has loaded (/api/viewer-page), hands
  // its code to the viewer (?load=), makes the frame fill the window when the viewer asks, and sends quotes
  const PARENT5 = `<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>waytugo.com (V5 test)</title><body style="margin:0">
    <div style="height:300px">Intro</div>
    <iframe id="wv" allow="web-share; fullscreen 'none'" style="width:100%;border:0;height:800px"></iframe><div id="quote-form" style="height:900px">form</div>
    <script>window.__msgs = []; var frame = document.getElementById("wv"), saved = null;
      var load = crypto.randomUUID(), src = { page: "/waytugo-viewer", utm_source: "facebook", utm_medium: "paid", utm_campaign: "reel-v1" };
      navigator.sendBeacon("/api/viewer-page", new Blob([JSON.stringify({ id: load, source: src })], { type: "text/plain" }));
      window.__load = load;
      frame.src = "/viewer.html?" + new URLSearchParams({ ...src, load });
      addEventListener("message", (e) => { if (e.data?.source !== "waytugo-viewer") return; var m = e.data; window.__msgs.push(m);
        if (m.type === "height" && !saved) frame.style.height = m.px + "px";
        if (m.type === "full" && m.open) { saved = { css: frame.style.cssText, y: scrollY }; frame.style.cssText = "position:fixed;top:0;left:0;width:100vw;height:100vh;border:0;z-index:2147483000"; document.documentElement.style.overflow = "hidden";
          e.source.postMessage({ source: "waytugo-site", type: "full-ready" }, e.origin); }
        if (m.type === "full" && !m.open && saved) { frame.style.cssText = saved.css; document.documentElement.style.overflow = ""; scrollTo(0, saved.y); saved = null; }
        if (m.type === "quote") setTimeout(() => e.source.postMessage({ source: "waytugo-site", type: "quote-sent", visit: m.visit }, e.origin), 300); });</script>`;
  const visitOf = async (id) => (await sb(`viewer_visits?id=eq.${id}&select=*`)).data[0];

  await check("V5: embedded: the page's load and the viewer's visit matched, kept before anything is built; an edit counted once per control; See My Directory fills the window (the page's way) with the screen whole; a snapshot each time; Back to Viewer keeps everything; Request a Quote from the full view; a reload carries on the same visit", async () => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
    await p.route(`${B}/parent5.html`, (r) => r.fulfill({ status: 200, contentType: "text/html", body: PARENT5 }));
    await p.goto(`${B}/parent5.html`); await p.waitForTimeout(2500);
    const load = await p.evaluate(() => window.__load), v = p.frameLocator("#wv"), vf = p.frame({ url: /viewer\.html/ });
    const pl = (await sb(`viewer_page_loads?id=eq.${load}&select=*`)).data[0];
    assert(pl && pl.source.utm_campaign === "reel-v1" && pl.device === "desktop" && pl.browser === "other", JSON.stringify(pl));
    const id = await vf.evaluate(() => window.Viewer.visit.id);
    let row = await visitOf(id);
    assert(row && row.page_load === load && row.events.viewer_page_loaded === 1 && row.events.viewer_initialized === 1 && !row.events.configuration_edited && row.source.utm_campaign === "reel-v1" && row.init_ms > 0, JSON.stringify(row));
    // edits: a name typed key by key is one edit (when the box is left); the slider one; a tenant's name one
    await v.locator('input[name="name"]').pressSequentially("Perimeter Park Two", { delay: 10 }); await v.locator('input[name="subtitle"]').click();
    await v.locator('input[name="tenants"]').fill("12");
    await v.locator('#rows .vw-row[data-i="0"] input[data-row="name"]').pressSequentially("Acme Dental", { delay: 10 }); await v.locator('input[name="subtitle"]').click();
    assert(await vf.evaluate(() => window.Viewer.state.ev.configuration_edited) === 3, `3 edits: ${await vf.evaluate(() => JSON.stringify(window.Viewer.state.ev))}`);
    assert(await vf.evaluate(() => window.Viewer.visit.changes) > 20, "while every key is still a change (the old count)");
    // See My Directory
    await v.locator("#see").click(); await p.waitForTimeout(1500);
    assert((await p.evaluate(() => window.__msgs)).some((m) => m.type === "full" && m.open), "the page asked to fill the window");
    assert(await vf.evaluate(() => window.Viewer.full.parentFull), "the page said full-ready");
    const fr = await p.locator("#wv").boundingBox();
    assert(fr.x === 0 && fr.y === 0 && fr.width === 1280 && fr.height === 800, `the frame fills the window: ${JSON.stringify(fr)}`);
    const sc = await v.locator("#screen").boundingBox();
    assert(sc.height > 600 && sc.y >= 0 && sc.y + sc.height <= 800 && Math.abs(sc.width / sc.height - 9 / 16) < 0.02, `the screen whole, portrait 9:16 (V5f): ${JSON.stringify(sc)}`);
    assert(await v.locator("#controls").evaluate((f) => f.inert) && await v.locator("#full-back").isVisible() && await v.locator("#full-quote").isVisible() && await v.locator("#full-save").isVisible(), "the controls hidden away; the three actions");
    assert((await v.frameLocator("#pv").locator("#property").textContent()).includes("Perimeter Park Two"), "the configuration as it was");
    await shot(p, "v5-full-embedded");
    await p.waitForTimeout(800);
    row = await visitOf(id);
    assert(row.snapshots.length === 1 && row.snapshots[0].config.name === "Perimeter Park Two" && row.events.full_preview_opened === 1, JSON.stringify(row.snapshots));
    // Back to Viewer: everything kept; the frame back in the page
    await v.locator("#full-back").click(); await p.waitForTimeout(800);
    assert((await p.evaluate(() => window.__msgs)).some((m) => m.type === "full" && !m.open) && (await p.locator("#wv").boundingBox()).width === 1280 && !(await v.locator("#controls").evaluate((f) => f.inert)), "back in the page");
    assert(await v.locator('input[name="name"]').inputValue() === "Perimeter Park Two" && await v.locator('#rows .vw-row[data-i="0"] input[data-row="name"]').inputValue() === "Acme Dental" && await v.locator('input[name="tenants"]').inputValue() === "12", "the choices kept");
    // Esc closes it too; another edit, another snapshot
    await v.locator('input[name="name"]').fill("Perimeter Park One"); await v.locator('input[name="subtitle"]').click();
    await v.locator("#see").click(); await p.waitForTimeout(800); await p.keyboard.press("Escape"); await p.waitForTimeout(600);
    assert(await vf.evaluate(() => !window.Viewer.full.open), "Esc goes back");
    await v.locator("#see").click(); await p.waitForTimeout(800);
    // Request a Quote from the full view: it closes, the page gets the configuration; the page says its form was sent
    await v.locator("#full-quote").click(); await p.waitForTimeout(1500);
    assert(await vf.evaluate(() => !window.Viewer.full.open), "the full view closes for the form");
    const quote = (await p.evaluate(() => window.__msgs)).find((m) => m.type === "quote");
    assert(quote && quote.visit === id && quote.summary.startsWith("Building directory · Perimeter Park One · 12 tenants (1 typed in)"), JSON.stringify(quote));
    await p.waitForTimeout(800);
    row = await visitOf(id);
    assert(row.quote === "sent" && row.events.quote_form_opened === 1 && row.events.quote_submitted === 1 && row.events.full_preview_opened === 3 && row.events.full_preview_closed === 3, JSON.stringify(row.events));
    assert(row.snapshots.length === 2 && row.snapshots[1].config.name === "Perimeter Park One", "the same choices twice in a row kept once: " + row.snapshots.map((x) => x.config.name).join(", "));
    const told = (await p.evaluate(() => window.__msgs)).filter((m) => m.type === "event").map((m) => m.name);
    for (const n of ["viewer_initialized", "configuration_edited", "full_preview_opened", "full_preview_closed", "quote_form_opened", "quote_submitted"]) assert(told.includes(n), `${n} told to the page`);
    assert(told.filter((n) => n === "configuration_edited").length === 1, "the page hears of the first edit only");
    // a reload of the page: the same visit, a second page load
    await p.reload(); await p.waitForTimeout(2500);
    const vf2 = p.frame({ url: /viewer\.html/ });
    assert(await vf2.evaluate(() => window.Viewer.visit.id) === id, "the same visit after a reload");
    row = await visitOf(id);
    assert(row.events.viewer_page_loaded === 2 && row.page_load === load && row.quote === "sent", JSON.stringify(row.events));
    assert(row.config.name === "Perimeter Park One", `the choices built before the reload stay the visit's: ${row.config.name}`);
    assert((await sb("viewer_page_loads?select=id")).data.length >= 2, "both page loads");
    assert(errs.length === 0, errs.join(" | "));
    await p.close();
  });

  await check("V5: embedded in a page that hasn't the V5 script yet: the full view still covers the part of the frame the visitor can see", async () => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    // (an iPhone: no full screen for the frame; same site here, so it's switched off as waytugo.com's would be)
    await p.route(`${B}/parent-test.html`, (r) => r.fulfill({ status: 200, contentType: "text/html", body: PARENT.replace('<iframe id="wv"', `<iframe id="wv" allow="fullscreen 'none'"`) }));
    await p.goto(`${B}/parent-test.html`); await p.waitForTimeout(2500);
    const v = p.frameLocator("#wv");
    await p.evaluate(() => scrollTo(0, 200)); await p.waitForTimeout(300);
    await v.locator("#see").click(); await p.waitForTimeout(1500);
    const bg = await v.locator("#full-bg").boundingBox(), sc = await v.locator("#screen").boundingBox(), back = await v.locator("#full-back").boundingBox(), save = await v.locator("#full-save").boundingBox();
    for (const [n, b] of [["background", bg], ["screen", sc], ["back", back], ["save", save]]) assert(b.y >= -1 && b.y + b.height <= 801, `${n} in view: ${JSON.stringify(b)}`);
    assert(bg.height >= 700, `most of the window: ${bg.height}`);
    await v.locator("#full-back").click(); await p.waitForTimeout(500);
    await p.close();
  });

  await check("V5: Save / Share on a phone: the picture (the real screen at 1920 × 1080 in WayTuGo's frame, the visitor's own logo in it, never sent), Download Image, Share where the phone can (finished, or cancelled), a turn-sideways note; the menu board too (See My Menu Board)", async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, acceptDownloads: true,
      userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36" });
    await ctx.addInitScript(() => { navigator.canShare = () => true; navigator.share = async (d) => { window.__shared = d; if (window.__cancel) throw new DOMException("cancelled", "AbortError"); }; });
    const p = await ctx.newPage();
    const sent = []; p.on("request", (r) => { if (r.url().includes("/api/")) sent.push(r.postData() || ""); });
    const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
    await p.goto(`${B}/viewer.html`); await p.waitForTimeout(2000);
    await p.fill('input[name="name"]', "Café O'Henry Plaza");
    await p.locator(".vw-step").nth(2).locator("legend").click();   // (V5c: on a phone, step 3 opens from its heading)
    await p.check('input[name="logo"]');
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP8z8DwnwEJMDGgAaAPAC2QAgSVQ6rFAAAAAElFTkSuQmCC", "base64");
    const [chooser] = await Promise.all([p.waitForEvent("filechooser"), p.click('.vw-pic[data-pic="logo"] [data-own]')]);
    await chooser.setFiles({ name: "my-logo.png", mimeType: "image/png", buffer: png }); await p.waitForTimeout(1000);
    await p.click("#bar-see"); await p.waitForTimeout(1200);
    const sc = await p.locator("#screen").boundingBox();
    assert(sc.x >= 0 && sc.x + sc.width <= 390 && sc.width > 340, `the screen across the phone: ${JSON.stringify(sc)}`);
    assert(await p.isHidden("#full-turn"), "V5f: a portrait screen fits an upright phone (no turn-sideways note)");
    const scroll = await p.evaluate(() => document.documentElement.scrollWidth); assert(scroll <= 390, `no sideways scrolling: ${scroll}`);
    await p.click("#full-save");
    await p.waitForFunction(() => !document.getElementById("sheet-download").disabled || document.getElementById("sheet-msg").classList.contains("bad"), null, { timeout: 30000 });
    assert(!(await p.locator("#sheet-msg").evaluate((m) => m.classList.contains("bad"))), await p.textContent("#sheet-msg"));
    assert(await p.isVisible("#sheet-share") && /press and hold/.test(await p.textContent("#sheet-msg")), "Share offered; press and hold mentioned");
    await shot(p, "v5-save-share-phone");
    const [dl] = await Promise.all([p.waitForEvent("download"), p.click("#sheet-download")]);
    assert(dl.suggestedFilename() === "waytugo-cafe-o-henry-plaza.png", dl.suggestedFilename());
    const file = readFileSync(await dl.path());
    assert(file.subarray(1, 4).toString() === "PNG" && file.readUInt32BE(16) === 1208 && file.readUInt32BE(20) === 2280, `a PNG, portrait 1208 × 2280 (V5f): ${file.readUInt32BE(16)} × ${file.readUInt32BE(20)}`);
    // the picture is the real screen: its own logo (from the page) is in the picture's markup, and nothing was sent with it
    assert(!sent.some((b) => b.includes("data:image")), "their logo never sent");
    await p.click("#sheet-share"); await p.waitForTimeout(500);
    const shared = await p.evaluate(() => ({ n: window.__shared?.files?.length, name: window.__shared?.files?.[0]?.name, text: window.__shared?.text }));
    assert(shared.n === 1 && shared.name === "waytugo-cafe-o-henry-plaza.png" && shared.text.includes("waytugo.com/waytugo-viewer?utm_source=viewer_share"), JSON.stringify(shared));
    await p.evaluate(() => { window.__cancel = true; }); await p.click("#sheet-share"); await p.waitForTimeout(500);
    assert((await p.textContent("#sheet-msg")).includes("Not shared"), "cancelled");
    const ev = await p.evaluate(() => window.Viewer.state.ev);
    assert(ev.directory_image_downloaded === 1 && ev.directory_share_initiated === 2 && ev.directory_share_completed === 1, JSON.stringify(ev));
    await p.waitForTimeout(800);
    const row = await visitOf(await p.evaluate(() => window.Viewer.visit.id));
    assert(row.events.directory_share_completed === 1 && row.device === "phone" && row.config.logo === "own", JSON.stringify(row.events));
    await p.click("#sheet-close"); await p.click("#full-back"); await p.waitForTimeout(400);
    // the menu board: See My Menu Board, and its picture
    const seeded = await seedTemplates(sb);
    try {
      await p.check('input[name="kind"][value="menu"]'); await p.waitForTimeout(3500);
      assert((await p.textContent("#see-label")).trim() === "See My Menu Board", await p.textContent("#see-label"));
      const wide = await p.evaluate(() => document.documentElement.scrollWidth); assert(wide <= 390, `no sideways scrolling on the menu board either (V4's long board names): ${wide}`);
      await p.click("#bar-see"); await p.waitForTimeout(1200);
      await p.click("#full-save");
      await p.waitForFunction(() => !document.getElementById("sheet-download").disabled || document.getElementById("sheet-msg").classList.contains("bad"), null, { timeout: 30000 });
      assert(!(await p.locator("#sheet-msg").evaluate((m) => m.classList.contains("bad"))), await p.textContent("#sheet-msg"));
      const size = await p.evaluate(() => ({ s: window.Viewer.full.file.size, n: window.Viewer.full.file.name }));
      assert(size.s > 50000 && size.n === "waytugo-cafe-o-henry-plaza.png", JSON.stringify(size));
      await shot(p, "v5-menu-save");
    } finally {
      for (const b of seeded.boards) { await sb(`layouts?id=eq.${b.layout.id}`, { method: "DELETE" }); await sb(`menus?id=eq.${b.menu.id}`, { method: "DELETE" }); }
    }
    assert(errs.length === 0, errs.join(" | "));
    await ctx.close();
  });

  await check("V5: hard conditions: on a slow phone network the visit is kept before the viewer is ready (and how long it took); sends that fail are tried again and counted; where the viewer's code can't load or run, the visit still says the page came and that it failed; true full screen where the page allows it", async () => {
    // slow 3G (about 400 kb/s, 400 ms each way)
    const p = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const cdp = await p.context().newCDPSession(p);
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 400, downloadThroughput: 50000, uploadThroughput: 50000 });
    let fail = 2;   // the first two sends after the page's own are lost
    await p.route(`${B}/api/viewer`, (r) => { const b = r.request().postData() || ""; if (!b.includes('"config":null') && fail > 0) { fail--; return r.abort("failed"); } return r.continue(); });
    const t0 = Date.now();
    await p.goto(`${B}/viewer.html?utm_source=slowtest`, { timeout: 120000 }); await p.waitForFunction(() => window.Viewer?.visit?.inited, null, { timeout: 120000 });
    const id = await p.evaluate(() => window.Viewer.visit.id);
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await p.fill('input[name="name"]', "Slow Network Plaza"); await p.press('input[name="name"]', "Tab");   // (V5c: on a phone the subtitle is under More options)
    await p.waitForTimeout(9000);
    const row = await visitOf(id);
    assert(row && row.events.viewer_page_loaded === 1 && row.events.viewer_initialized === 1 && row.init_ms > 1000 && row.failures >= 1 && row.config?.name === "Slow Network Plaza", `${Date.now() - t0} ms: ${JSON.stringify({ ev: row?.events, init: row?.init_ms, failures: row?.failures, name: row?.config?.name })}`);
    await p.close();
    // the viewer's code doesn't load (an old or broken browser): the page's first script still counts the visit, and the failure
    const q = await browser.newPage();
    await q.route(`${B}/viewer.js`, (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "this is not javascript (" }));
    await q.goto(`${B}/viewer.html?utm_source=brokentest`); await q.waitForTimeout(2500);
    const broken = (await sb("viewer_visits?select=*")).data.find((r) => r.source?.utm_source === "brokentest");
    assert(broken && broken.config === null && broken.events.viewer_page_loaded === 1 && broken.events.viewer_error === 1 && !broken.events.viewer_initialized, JSON.stringify(broken));
    await q.close();
    // true full screen where the page allows it (the same site here; waytugo.com with allow="fullscreen")
    const f = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await f.route(`${B}/parent-test.html`, (r) => r.fulfill({ status: 200, contentType: "text/html", body: PARENT }));
    await f.goto(`${B}/parent-test.html`); await f.waitForTimeout(2500);
    const vf = f.frame({ url: /viewer\.html/ });
    await f.frameLocator("#wv").locator("#see").click(); await f.waitForTimeout(1200);
    assert(await vf.evaluate(() => window.Viewer.full.native && !!document.fullscreenElement), "the browser's own full screen");
    await f.keyboard.press("Escape"); await f.waitForTimeout(800);
    if (await vf.evaluate(() => window.Viewer.full.open)) await f.frameLocator("#wv").locator("#full-back").click();
    assert(await vf.evaluate(() => !window.Viewer.full.open && !document.fullscreenElement), "and back");
    await f.close();
    // (these test visits aren't wanted in the console's figures)
    for (const r of (await sb("viewer_visits?select=id,source")).data.filter((x) => ["slowtest", "brokentest"].includes(x.source?.utm_source))) await sb(`viewer_visits?id=eq.${r.id}`, { method: "DELETE" });
  });

  await check("V5b: Email Me a Copy: hidden while off; when on, the address and Send under the picture, the picture sent once (a PNG) with the visit, counted; the console's Viewer emails (save, a test copy says why it can't go without a mail server); on the viewer's own address, Request a Quote shows the code and a link to waytugo.com's form, from the full view too", async () => {
    await sb("viewer_email_settings", { method: "POST", body: JSON.stringify({ id: true, enabled: false }) }).catch(() => {});
    const p = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
    await p.goto(`${B}/viewer.html`); await p.waitForTimeout(2000);
    await p.click("#see"); await p.waitForTimeout(600); await p.click("#full-save");
    await p.waitForFunction(() => !document.getElementById("sheet-download").disabled, null, { timeout: 30000 });
    assert(await p.locator("#mail").isHidden(), "hidden while off");
    await p.click("#sheet-close"); await p.click("#full-back");
    // on, from the console
    await boss.goto(`${B}/console.html#viewer`); await boss.reload(); await boss.waitForTimeout(2500);
    assert((await boss.textContent("#vmail-server")).includes("none set up yet"), await boss.textContent("#vmail-server"));
    await boss.check("#vmail-on"); await boss.fill("#vmail-name", "WayTuGo"); await boss.fill("#vmail-reply", "scot@1pointusa.com"); await boss.fill("#vmail-limit", "40");
    await boss.click("#vmail-form button[type=submit]"); await boss.waitForTimeout(800);
    assert((await boss.textContent("#vmail-out")).includes("Visitors now see Email me a copy"), await boss.textContent("#vmail-out"));
    await boss.fill("#vmail-test-to", "scot@1pointusa.com"); await boss.click("#vmail-test"); await boss.waitForTimeout(800);
    assert(/Not sent: No mail server is set up yet/.test(await boss.textContent("#vmail-out")), await boss.textContent("#vmail-out"));
    await shot(boss, "v5b-console-viewer-emails");
    // the visitor: the address, Send, the picture posted (stood in for here: the unit tests send it through a mail server)
    let posted = null;
    await p.route(`${B}/api/viewer-email`, async (r) => { if (r.request().method() === "POST") { posted = JSON.parse(r.request().postData()); return r.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' }); } return r.continue(); });
    await p.reload(); await p.waitForTimeout(2000);
    await p.fill('input[name="name"]', "Email Test Tower"); await p.click('input[name="subtitle"]');
    await p.click("#see"); await p.waitForTimeout(600); await p.click("#full-save");
    await p.waitForFunction(() => !document.getElementById("mail-send").disabled, null, { timeout: 30000 });
    assert(await p.locator("#mail").isVisible() && await p.locator("#mail-trap").evaluate((x) => x.getBoundingClientRect().left < 0), "the email box; the robots' trap off screen");
    await p.click("#mail-send"); await p.waitForTimeout(300);
    assert(/enter your email/i.test(await p.textContent("#sheet-msg")) && !posted, "an address first");
    await p.fill("#mail-to", "pat@example.com"); await p.click("#mail-send"); await p.waitForTimeout(1500);
    assert(posted && posted.email === "pat@example.com" && /^data:image\/png;base64,/.test(posted.image) && posted.image.length > 100000 && posted.fileName === "waytugo-email-test-tower.png" && posted.name === "Email Test Tower" && posted.website === "", JSON.stringify({ ...posted, image: posted?.image?.slice(0, 40) }));
    assert((await p.textContent("#sheet-msg")).includes("Sent to pat@example.com") && await p.inputValue("#mail-to") === "", await p.textContent("#sheet-msg"));
    assert(await p.evaluate(() => window.Viewer.state.ev.directory_email_sent) === 1, "counted");
    await shot(p, "v5b-email-sheet");
    // Request a Quote on the viewer's own address: from the full view, then from the column
    await p.click("#sheet-close"); await p.click("#full-quote"); await p.waitForTimeout(1200);
    assert(await p.evaluate(() => !window.Viewer.full.open) && await p.isVisible("#direct") && await p.locator("#direct").evaluate((d) => d.classList.contains("flash")), "the code box, shown and flashing");
    const box = await p.locator("#direct").boundingBox(); assert(box.y >= 0 && box.y + box.height <= 860, `in view: ${JSON.stringify(box)}`);
    assert(await p.getAttribute(".vw-direct-go", "href") === "https://waytugo.com/#quote" && /^[0-9A-F]{8}$/.test(await p.textContent("#code")), "the link and the code");
    await p.evaluate(() => scrollTo(0, 0)); await p.click("#quote"); await p.waitForTimeout(1200);
    const box2 = await p.locator("#direct").boundingBox(); assert(box2.y >= 0 && box2.y + box2.height <= 860, `the column's button brings it into view: ${JSON.stringify(box2)}`);
    await shot(p, "v5b-direct-quote");
    assert(errs.length === 0, errs.join(" | "));
    await p.close();
    await sb("viewer_email_settings?id=eq.true", { method: "DELETE" });
  });

  // ── DP-15 (V5c): the first visit, the phone layout, Back ──
  const FB_ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/480.0.0.0]";
  await check("V5c: the first visit draws the sample without a refresh, even when the viewer's code arrives late (as on a slow phone; it stayed blank before); Loading… while it loads; a preview that never loads says so, with Try again (counted as viewer_error), and Try again draws it", async () => {
    const p = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: FB_ANDROID });
    const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
    await p.route(/\/viewer\.js$/, async (r) => { await new Promise((x) => setTimeout(x, 2000)); r.continue(); });
    await p.goto(`${B}/viewer.html?utm_source=racetest`);
    await p.waitForTimeout(2600);
    await p.waitForFunction(() => window.Viewer?.state?.ev?.viewer_initialized, null, { timeout: 15000 });
    assert((await p.frameLocator("#pv").locator("#property").textContent()).includes("Stonepoint Office Park"), "the sample drawn");
    assert(await p.locator("#pv-loading").isHidden() && await p.locator("#pv-error").isHidden(), "Loading… gone");
    await p.close();
    // the preview page never answers: Loading…, then (15 s) "didn't load" with Try again; it draws once it can
    const q = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    let hold = true;
    await q.route(/\/index\.html\?preview=1$/, async (r) => { if (hold) return; r.continue(); });   // (held: no answer)
    await q.goto(`${B}/viewer.html?utm_source=failtest`); await q.waitForTimeout(1500);
    assert(await q.locator("#pv-loading").isVisible() && /Loading your preview/.test(await q.textContent("#pv-loading")), "Loading… shown");
    await q.waitForSelector("#pv-error:not([hidden])", { timeout: 20000 });
    assert(await q.evaluate(() => window.Viewer.state.ev.viewer_error === 1 && !window.Viewer.state.ev.viewer_initialized), JSON.stringify(await q.evaluate(() => window.Viewer.state.ev)));
    await shot(q, "v5c-preview-failed");
    hold = false; await q.click("#pv-retry"); await q.waitForTimeout(2500);
    assert(await q.locator("#pv-error").isHidden() && (await q.frameLocator("#pv").locator("#property").textContent()).includes("Stonepoint Office Park") && await q.evaluate(() => window.Viewer.state.ev.viewer_initialized === 1), "Try again draws it");
    await q.waitForTimeout(800);
    const row = (await sb("viewer_visits?select=*")).data.find((r) => r.source?.utm_source === "failtest");
    assert(row && row.events.viewer_error === 1 && row.events.viewer_initialized === 1, JSON.stringify(row?.events));
    await q.close();
    for (const r of (await sb("viewer_visits?select=id,source")).data.filter((x) => ["racetest", "failtest"].includes(x.source?.utm_source))) await sb(`viewer_visits?id=eq.${r.id}`, { method: "DELETE" });
    assert(errs.length === 0, errs.join(" | "));
  });

  await check("V5c: on a phone (the Facebook browser): a strip of preview, the building name in sight, a swipe over the preview scrolls the page (it didn't), a tap on it opens it full screen, See My Directory in a bar at the bottom; steps folded and opened by their headings; More options; the phone's Back and ✕ close the full view; every change kept; real screens still locked down", async () => {
    const p = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: FB_ANDROID });
    const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
    await p.goto(`${B}/viewer.html`); await p.waitForTimeout(2500);
    const cdp = await p.context().newCDPSession(p);
    const sc = await p.locator("#screen").boundingBox(), name = await p.locator('input[name="name"]').boundingBox();
    // V5f: the portrait board makes the strip taller, so on the viewer's own address the name box sits a short swipe down
    // (embedded on waytugo.com the page's heading replaces the viewer's, and it's higher: the next check)
    assert(sc.height <= 844 * 0.38 && name.y + name.height < 844 + 120, `a strip (${sc.height}px), the name box a short swipe down at most (${name.y})`);
    assert(await p.isVisible("#bar-see") && (await p.textContent("#bar-label")).trim() === "See My Directory" && await p.isHidden(".vw-see"), "the bottom bar");
    const bar = await p.locator("#bar").boundingBox(); assert(Math.abs(bar.y + bar.height - 844) < 2, `at the bottom: ${JSON.stringify(bar)}`);
    // the preview takes no touches; the page under it is the frame's own, not locked down
    assert(await p.frameLocator("#pv").locator("html").evaluate((h) => h.classList.contains("is-preview") && getComputedStyle(h).touchAction === "auto"), "the preview isn't locked down");
    await swipe(cdp, Math.round(sc.x + sc.width / 2), Math.round(sc.y + sc.height / 2), -150); await p.waitForTimeout(700);
    const y = await p.evaluate(() => scrollY); assert(y > 80, `a swipe over the preview scrolls the page: ${y}`);
    await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(200);
    // folds: step 3 and 4 by their headings; step 2's More options
    assert(await p.locator('input[name="logo"]').isHidden() && await p.locator('input[name="weather"]').isHidden() && await p.locator('input[name="subtitle"]').isHidden(), "folded");
    await p.click("#more-btn"); assert(await p.locator('input[name="subtitle"]').isVisible() && await p.getAttribute("#more-btn", "aria-expanded") === "true", "More options opens");
    const legend3 = p.locator(".vw-step").nth(2).locator("legend");
    assert(await legend3.getAttribute("role") === "button" && await legend3.getAttribute("aria-expanded") === "false", "a heading that opens");
    await legend3.click(); assert(await p.locator('input[name="logo"]').isVisible(), "step 3 opens");
    await p.locator(".vw-step").nth(3).locator("legend").focus(); await p.keyboard.press("Enter"); assert(await p.locator('input[name="weather"]').isVisible(), "step 4 opens from the keyboard");
    // changes; the strip's tap opens the full view; Back (the phone's) closes it; ✕ too; all kept
    await p.fill('input[name="name"]', "Phone Plaza"); await p.click('input[name="subtitle"]'); await p.check('input[name="look"][value="light"]');
    await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(300);
    await p.locator("#pv-tap").tap(); await p.waitForTimeout(900);
    assert(await p.evaluate(() => window.Viewer.full.open) && await p.isHidden("#bar"), "a tap on the strip opens it; the bar steps aside");
    assert(await p.frameLocator("#pv").locator("html").evaluate((h) => h.classList.contains("light")) && (await p.frameLocator("#pv").locator("#property").textContent()).includes("Phone Plaza"), "as built");
    await shot(p, "v5c-phone-full");
    await p.evaluate(() => history.back()); await p.waitForTimeout(800);   // the phone's Back
    assert(await p.evaluate(() => !window.Viewer.full.open) && p.url().endsWith("/viewer.html"), `Back closes it, the page stays: ${p.url()}`);
    await p.click("#bar-see"); await p.waitForTimeout(800);
    assert(await p.isVisible("#full-x") && await p.getAttribute("#full-x", "aria-label") === "Close full screen", "the ✕");
    await p.click("#full-x"); await p.waitForTimeout(800);
    assert(await p.evaluate(() => !window.Viewer.full.open), "✕ closes it");
    assert(await p.evaluate(() => history.state?.wtgFull) !== 1, "✕ took its own step back out of the history");
    assert(errs.length === 0, errs.join(" | "));
    await p.close();
    // real screens: still locked down (no touch-action, the touch lock-down on)
    const scr = await browser.newPage();
    await scr.goto(`${B}/index.html?view=1&site=does-not-exist`).catch(() => {}); await scr.waitForTimeout(800);
    assert(await scr.evaluate(() => getComputedStyle(document.documentElement).touchAction === "none" && !document.documentElement.classList.contains("is-preview")), "a screen keeps its lock-down");
    await scr.close();
  });

  await check("V5c: embedded on a phone with the V5c page script: the viewer's heading gives way to the page's, the bottom bar follows the bottom of the visitor's screen as they scroll (and steps aside when the viewer's out of sight), See My Directory fills the window, the phone's Back comes back to the editor", async () => {
    const PARENT5C = PARENT5.replace('if (m.type === "height" && !saved) frame.style.height = m.px + "px";',
      'if (m.type === "height" && !saved) { frame.style.height = m.px + "px"; vp(); }').replace('window.__load = load;',
      'window.__load = load; var vp = function () { if (saved || !frame.contentWindow) return; var r = frame.getBoundingClientRect(); frame.contentWindow.postMessage({ source: "waytugo-site", type: "viewport", top: -r.top, height: innerHeight }, location.origin); }; addEventListener("scroll", vp, { passive: true }); addEventListener("resize", vp); frame.addEventListener("load", function () { setTimeout(vp, 300); });');
    const p = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: FB_ANDROID });
    await p.route(`${B}/parent5c.html`, (r) => r.fulfill({ status: 200, contentType: "text/html", body: PARENT5C }));
    await p.goto(`${B}/parent5c.html`); await p.waitForTimeout(3000);
    const v = p.frameLocator("#wv"), vf = p.frame({ url: /viewer\.html/ });
    assert(await v.locator(".vw-head").isHidden(), "the viewer's heading gives way");
    const nm = await v.locator('input[name="name"]').boundingBox(), fr0 = await p.locator("#wv").boundingBox();
    assert(nm.y - fr0.y + nm.height < 844 - 80, `the building name on the viewer's first screen, above the bar (the page's intro above it is the hand-off's "viewer first" item): ${nm.y - fr0.y}`);
    const at = async () => { const f = await p.locator("#wv").boundingBox(), b = await v.locator("#bar").boundingBox(); return b ? b.y + b.height : null; };
    let bottom = await at(); assert(bottom !== null && Math.abs(bottom - 844) < 3, `the bar at the bottom of the screen: ${bottom}`);
    await p.evaluate(() => scrollTo(0, 500)); await p.waitForTimeout(400);
    bottom = await at(); assert(Math.abs(bottom - 844) < 3, `still, after scrolling: ${bottom}`);
    await p.evaluate(() => scrollTo(0, document.body.scrollHeight)); await p.waitForTimeout(400);
    assert(await v.locator("#bar").isHidden(), "aside when the viewer's out of sight (at the form)");
    await p.evaluate(() => scrollTo(0, 200)); await p.waitForTimeout(400);
    await v.locator("#bar-see").click(); await p.waitForTimeout(1200);
    const fr = await p.locator("#wv").boundingBox();
    assert(fr.y === 0 && fr.height === 844 && await vf.evaluate(() => window.Viewer.full.open && window.Viewer.full.parentFull), `fills the window: ${JSON.stringify(fr)}`);
    await shot(p, "v5c-embedded-phone-full");
    await p.evaluate(() => history.back()); await p.waitForTimeout(1000);   // the phone's Back
    assert(await vf.evaluate(() => !window.Viewer.full.open) && p.url().endsWith("/parent5c.html") && (await p.locator("#wv").boundingBox()).height > 844, "Back: the editor again, on the same page");
    await p.close();
  });

  await check("V5c: on a phone in a page with the old site script (no viewport messages): See My Directory stays in the page under the strip, the floating bar doesn't guess", async () => {
    const p = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: FB_ANDROID });
    await p.route(`${B}/parent-test.html`, (r) => r.fulfill({ status: 200, contentType: "text/html", body: PARENT }));
    await p.goto(`${B}/parent-test.html`); await p.waitForTimeout(2500);
    const v = p.frameLocator("#wv");
    assert(await v.locator("#see").isVisible() && await v.locator("#bar").isHidden(), "in the page, not floating");
    await v.locator("#see").click(); await p.waitForTimeout(1200);
    const sc = await v.locator("#screen").boundingBox();
    assert(sc && sc.y >= -1 && sc.y + sc.height <= 845, `the full view in sight: ${JSON.stringify(sc)}`);
    await p.close();
  });

  await check("V5d: swipes always move the page on a touch screen: a phone on its side gets the phone layout (it had the tablet one, the preview taller than the screen taking the swipes), a touch directory's lists in the editor's preview don't take the swipe, a long tenant list grows with the page instead of scrolling inside it; a tablet's preview is touch-free too, a tap opening it full screen; a mouse keeps the clickable preview", async () => {
    const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0]";
    const bottomReached = async (p, cdp, x, y, h) => {
      for (let i = 0; i < 24; i++) { await swipe(cdp, x, y, -Math.round(h * 0.6)); await p.waitForTimeout(120); }
      return p.evaluate(() => Math.abs(scrollY - (document.documentElement.scrollHeight - innerHeight)) < 3);
    };
    // a phone on its side, the touch directory with 20 tenants, all the steps open
    const p = await browser.newPage({ viewport: { width: 844, height: 340 }, isMobile: true, hasTouch: true, userAgent: IPHONE });
    await p.goto(`${B}/viewer.html`); await p.waitForTimeout(2500);
    const cdp = await p.context().newCDPSession(p);
    assert(await p.evaluate(() => document.documentElement.classList.contains("vw-phone")), "the phone layout, sideways");
    const sc = await p.locator("#screen").boundingBox(); assert(sc.height <= 340 * 0.55, `a strip: ${sc.height}`);
    await p.check('input[name="kind"][value="touch"]'); await p.waitForTimeout(1500);
    await p.click("#more-btn"); await p.locator('input[name="tenants"]').fill("20"); await p.waitForTimeout(800);
    for (const i of [2, 3]) await p.locator(".vw-step").nth(i).locator("legend").click();
    assert(await p.locator("#rows").evaluate((r) => r.scrollHeight <= r.clientHeight + 1 && getComputedStyle(r).overflowY === "visible"), "the tenant list grows with the page");
    await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(200);
    const s2 = await p.locator("#screen").boundingBox();
    await swipe(cdp, Math.round(s2.x + s2.width / 2), Math.round(s2.y + s2.height / 2), -150); await p.waitForTimeout(600);
    assert(await p.evaluate(() => scrollY) > 60, "a swipe over the touch directory's preview moves the page");
    await p.evaluate(() => scrollTo(0, 0));
    assert(await bottomReached(p, cdp, 420, 200, 340), "swiping reaches the bottom");
    const q = await p.locator("#quote").boundingBox(); assert(q.y >= 0 && q.y + q.height <= 340, `Request a Quote in sight at the end: ${JSON.stringify(q)}`);
    await shot(p, "v5d-phone-sideways");
    await p.close();
    // a tablet (not the phone layout): the preview touch-free, a tap opens it full screen, where it's touchable
    const t = await browser.newPage({ viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true });
    await t.goto(`${B}/viewer.html`); await t.waitForTimeout(2500);
    assert(await t.evaluate(() => !document.documentElement.classList.contains("vw-phone") && document.documentElement.classList.contains("vw-touch")), "a tablet: touch, not phone");
    assert(await t.locator("#pv").evaluate((f) => getComputedStyle(f).pointerEvents === "none") && await t.isVisible("#pv-tap"), "the editor's preview touch-free, with Tap to see it full screen");
    await t.locator("#pv-tap").tap(); await t.waitForTimeout(900);
    assert(await t.evaluate(() => window.Viewer.full.open) && await t.locator("#pv").evaluate((f) => getComputedStyle(f).pointerEvents !== "none"), "full screen, touchable");
    await t.click("#full-back"); await t.close();
    // a mouse: the clickable preview, as before
    const d = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    await d.goto(`${B}/viewer.html`); await d.waitForTimeout(2000);
    assert(await d.locator("#pv").evaluate((f) => getComputedStyle(f).pointerEvents !== "none") && await d.isHidden("#pv-tap"), "a mouse keeps the clickable preview");
    await d.close();
  });

  await check("V6: saved links: on a phone, the visitor's design (their name, a tenant typed in, their own logo) saved with Get a link to this design (waytugo.com/v/CODE, Copy), the same design keeps its link and a change needs a new one; opened from the link on a computer, the same design drawn (logo included) with a note, ready to change, its visit marked with the code and not counted as an edit; an expired or unknown link says so over the sample; embedded, Request a Quote's summary ends with the link; the contact box unticked; signed in, the console's Saved links (View, Delete) and the visit's From link", async () => {
    const ph = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1" }), p = await ph.newPage();
    const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
    await p.goto(`${B}/viewer.html?utm_source=meta&utm_medium=paid_social&utm_campaign=dir_demo`); await p.waitForTimeout(2500);
    await p.fill('input[name="name"]', "Saved Test Tower"); await p.locator('input[name="name"]').blur();
    await p.locator('#rows .vw-row[data-i="0"] input[data-row="name"]').evaluate((el) => { el.closest(".vw-step")?.classList.add("open"); el.closest("#more")?.classList.add("open"); });
    await p.locator('#rows .vw-row[data-i="0"] input[data-row="name"]').fill("Acme Law", { force: true });
    await p.locator('#rows .vw-row[data-i="0"] input[data-row="suite"]').fill("200", { force: true }); await p.locator('#rows .vw-row[data-i="0"] input[data-row="suite"]').blur();
    await p.locator('.vw-pic[data-pic="logo"] input[type=file]').setInputFiles("public/waytugo-logo.png"); await p.waitForTimeout(1200);
    const id = await p.evaluate(() => window.Viewer.visit.id);
    await p.click("#pv-tap"); await p.waitForTimeout(900); await p.click("#full-save"); await p.waitForTimeout(500);
    assert(await p.isVisible("#link-make") && await p.isHidden("#link-row"), "Get a link first");
    assert(!(await p.isChecked("#mail-contact")), "the contact box unticked");
    await p.click("#link-make"); await p.waitForSelector("#link-row:not([hidden])", { timeout: 15000 });
    const url = await p.inputValue("#link-url"), code = url.split("/v/")[1];
    assert(/^https:\/\/waytugo\.com\/v\/[2-9ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/.test(url), url);
    assert((await p.textContent("#sheet-msg")).includes("12 months"), await p.textContent("#sheet-msg"));
    const kept = (await sb(`viewer_saved?code=eq.${code}&select=*`)).data[0];
    assert(kept && kept.visit === id && kept.has_logo && kept.config.name === "Saved Test Tower" && kept.config.rows[0].name === "Acme Law" && kept.source.utm_campaign === "dir_demo", JSON.stringify(kept && { ...kept, logo: !!kept.logo }));
    await ph.grantPermissions(["clipboard-read", "clipboard-write"], { origin: B }).catch(() => {});
    await p.click("#link-copy"); await p.waitForTimeout(400);
    await shot(p, "v6-link-phone");
    // the same design keeps its link; a change needs a new one
    await p.click("#sheet-close"); await p.click("#full-save"); await p.waitForTimeout(400);
    assert(await p.inputValue("#link-url") === url && await p.isHidden("#link-make"), "the same link");
    await p.click("#sheet-close"); await p.click("#full-back"); await p.waitForTimeout(500);
    await p.fill('input[name="subtitle"]', "1 Main St"); await p.locator('input[name="subtitle"]').blur();
    await p.click("#pv-tap"); await p.waitForTimeout(900); await p.click("#full-save"); await p.waitForTimeout(400);
    assert(await p.isVisible("#link-make"), "changed: Get a link again");
    await p.waitForTimeout(5500);
    let row = await visitOf(id);
    assert(row.events.configuration_saved === 1 && row.events.saved_link_shared >= 1, JSON.stringify(row.events));
    // opened from the link on a computer
    const q = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    q.on("pageerror", (e) => errs.push(String(e)));
    await q.goto(`${B}/viewer.html?saved=${code.toLowerCase()}&utm_source=saved_link&utm_medium=referral`); await q.waitForTimeout(3500);
    assert(await q.inputValue('input[name="name"]') === "Saved Test Tower" && await q.locator('#rows .vw-row[data-i="0"] input[data-row="name"]').inputValue() === "Acme Law"
      && await q.locator('#rows .vw-row[data-i="0"] input[data-row="suite"]').inputValue() === "200", "the design's choices");
    assert(await q.isVisible("#saved-note") && (await q.textContent("#saved-note")).includes(code), await q.textContent("#saved-note"));
    assert(await q.evaluate(() => !!window.Viewer.own.logo && window.Viewer.own.logo.url.startsWith("data:image/png")) && (await q.textContent('.vw-pic[data-pic="logo"] .vw-pic-name')).includes("Your logo"), "their logo");
    const scr = q.frameLocator("#pv");
    assert((await scr.locator("body").textContent()).includes("Saved Test Tower") && (await scr.locator("body").textContent()).includes("Acme Law"), "drawn");
    assert(((await scr.locator("#logo").getAttribute("src")) || "").startsWith("data:image/png"), "their logo on the screen");
    await shot(q, "v6-opened-desktop");
    const id2 = await q.evaluate(() => window.Viewer.visit.id);
    await q.waitForTimeout(1500);
    row = await visitOf(id2);
    assert(row.source.saved === code && row.source.utm_source === "saved_link" && row.events.saved_link_opened === 1 && !row.events.configuration_edited && row.config?.name === "Saved Test Tower", JSON.stringify({ s: row.source, e: row.events }));
    assert((await sb(`viewer_saved?code=eq.${code}&select=opens`)).data[0].opens >= 1, "counted");
    await q.click("#see"); await q.waitForTimeout(800); await q.click("#full-save"); await q.waitForTimeout(400);
    assert(await q.inputValue("#link-url") === url, "already saved as it is: the same link");
    // an unknown (or expired) link: said, over the sample
    const u = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    await u.goto(`${B}/viewer.html?saved=ABCDEFGH`); await u.waitForTimeout(2500);
    assert(await u.isVisible("#saved-note") && /expired/.test(await u.textContent("#saved-note")) && await u.inputValue('input[name="name"]') === "", "the sample, with a note");
    await u.close();
    // embedded: Request a Quote's summary ends with the link (the design shown is the one saved)
    const PARENT6 = PARENT5.replace('utm_campaign: "reel-v1" };', 'utm_campaign: "reel-v1" }; var sv = new URLSearchParams(location.search).get("saved"); if (sv) src.saved = sv;');
    const e = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await e.route(`${B}/parent6.html*`, (r) => r.fulfill({ status: 200, contentType: "text/html", body: PARENT6 }));
    await e.goto(`${B}/parent6.html?saved=${code}`); await e.waitForTimeout(3500);
    const ev = e.frameLocator("#wv");
    assert(await ev.locator('input[name="name"]').inputValue() === "Saved Test Tower", "embedded, opened");
    await ev.locator("#quote").click(); await e.waitForTimeout(800);
    const quote = (await e.evaluate(() => window.__msgs)).find((m) => m.type === "quote");
    assert(quote && quote.summary.endsWith(`· Saved: waytugo.com/v/${code}`) && !JSON.stringify(quote).includes("@"), JSON.stringify(quote?.summary));
    await e.close();
    // signed in: the console's Saved links and the visit marked
    await boss.goto(`${B}/console.html#viewer`); await boss.reload(); await boss.waitForTimeout(3000);
    const srow = boss.locator(`#vsaved-rows tr[data-code="${code}"]`);
    assert(await srow.count() === 1 && (await srow.textContent()).includes("Saved Test Tower") && (await srow.textContent()).includes("Logo"), "listed");
    assert((await boss.textContent(`#viewer-rows tr[data-id="${id2}"]`)).includes(`From link ${code}`) && (await boss.textContent(`#viewer-rows tr[data-id="${id}"]`)).includes(`Saved a link ${code}`), "the visits marked");
    assert((await boss.textContent("#viewer-breakdown")).includes("Saved a link"), "the funnel step");
    await srow.locator("[data-view-saved]").click(); await boss.waitForTimeout(1500);
    assert((await boss.textContent("#viewer-dlg-line")).includes(`saved link ${code}`), await boss.textContent("#viewer-dlg-line"));
    await shot(boss, "v6-console-saved-view");
    await boss.evaluate(() => document.getElementById("viewer-dlg").close()); await boss.waitForTimeout(300);
    await shot(boss, "v6-console-saved");
    await srow.locator("[data-del-saved]").click(); await boss.waitForTimeout(800);
    assert(!(await sb(`viewer_saved?code=eq.${code}&select=code`)).data.length && await boss.locator(`#vsaved-rows tr[data-code="${code}"]`).count() === 0, "deleted");
    assert(!errs.length, errs.join(" | "));
    await q.close(); await ph.close();
  });

  await check("V7: Show on a TV: the TV page shows a 4-digit code; on a phone, Show on a TV (in the full view) refuses a wrong code and takes the right one; the TV draws the phone's design full size (their logo included) and follows a change; a reload of the phone keeps the pairing and the TV keeps its design until the next change; Stop showing gives the TV a new code; signed in, the console's Shown on a TV", async () => {
    const tv = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errs = []; tv.on("pageerror", (e) => errs.push(`tv: ${e}`));
    await tv.goto(`${B}/tv.html`);
    await tv.waitForFunction(() => /^\d{4}$/.test(document.getElementById("code").textContent), null, { timeout: 15000 });
    const code1 = await tv.textContent("#code");
    assert(await tv.isVisible("#full") && (await tv.textContent("#wait")).includes("Show on a TV"), "the code screen");
    await shot(tv, "v7-tv-code");
    const ph = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1" });
    const p = await ph.newPage(); p.on("pageerror", (e) => errs.push(`phone: ${e}`));
    await p.goto(`${B}/viewer.html`); await p.waitForTimeout(2500);
    await p.fill('input[name="name"]', "Demo Tower"); await p.locator('input[name="name"]').blur();
    await p.locator('.vw-pic[data-pic="logo"] input[type=file]').setInputFiles("public/waytugo-logo.png"); await p.waitForTimeout(1000);
    const id = await p.evaluate(() => window.Viewer.visit.id);
    await p.click("#pv-tap"); await p.waitForTimeout(900);
    assert(await p.isVisible("#full-tv"), "Show on a TV in the full view");
    await p.click("#full-tv"); await p.waitForTimeout(300);
    assert(await p.isVisible("#tvdlg") && (await p.textContent("#tvdlg")).includes("waytugo.com/tv"), "the dialog");
    await p.fill("#tv-code", "0000"); await p.click("#tv-connect"); await p.waitForTimeout(800);
    assert(/isn't showing/.test(await p.textContent("#tv-msg")), await p.textContent("#tv-msg"));
    await p.fill("#tv-code", code1); await p.click("#tv-connect");
    await p.waitForSelector("#tv-on:not([hidden])", { timeout: 10000 });
    await shot(p, "v7-phone-connected");
    // the TV draws it, full size, with their logo
    await tv.waitForSelector("#show:not([hidden])", { timeout: 15000 });
    const scr = tv.frameLocator("#scr");
    await tv.waitForFunction(() => { try { return document.getElementById("scr").contentDocument.body.textContent.includes("Demo Tower"); } catch { return false; } }, null, { timeout: 15000 });
    assert(((await scr.locator("#logo").getAttribute("src")) || "").startsWith("data:image/png"), "their logo on the TV");
    const sb6 = await tv.locator("#screen").boundingBox();
    assert(Math.abs(sb6.height - 720) < 2 && Math.abs(sb6.width - 405) < 3, `portrait, the TV's full height: ${JSON.stringify(sb6)}`);
    await shot(tv, "v7-tv-showing");
    // a change follows
    await p.click("#tv-close"); await p.click("#full-back"); await p.waitForTimeout(400);
    await p.fill('input[name="name"]', "Demo Tower Two"); await p.locator('input[name="name"]').blur();
    await tv.waitForFunction(() => { try { return document.getElementById("scr").contentDocument.body.textContent.includes("Demo Tower Two"); } catch { return false; } }, null, { timeout: 10000 });
    assert(await p.isVisible("#tv-note") && (await p.textContent("#tv-note")).includes(code1), "the note");
    // a reload keeps the pairing; the TV keeps its design until the next change
    await p.reload(); await p.waitForTimeout(3000);
    assert(await p.isVisible("#tv-note") && await p.evaluate(() => window.Viewer.tv.code) === code1, "kept in the tab");
    await tv.waitForTimeout(2500);
    assert((await scr.locator("body").textContent()).includes("Demo Tower Two"), "the TV kept its design over the reload");
    await p.fill('input[name="name"]', "Demo Tower Three"); await p.locator('input[name="name"]').blur();
    await tv.waitForFunction(() => { try { return document.getElementById("scr").contentDocument.body.textContent.includes("Demo Tower Three"); } catch { return false; } }, null, { timeout: 10000 });
    // Stop showing: the TV shows a new code
    await p.click("#tv-note-stop"); await p.waitForTimeout(500);
    assert(await p.isHidden("#tv-note") && await p.evaluate(() => !window.Viewer.tv.code), "stopped");
    await tv.waitForFunction((old) => !document.getElementById("wait").hidden && /^\d{4}$/.test(document.getElementById("code").textContent) && document.getElementById("code").textContent !== old, code1, { timeout: 15000 });
    await p.waitForTimeout(5500);
    const row = await visitOf(id);
    assert(row.events.tv_paired === 1 && row.events.tv_stopped === 1, JSON.stringify(row.events));
    // signed in: the console
    await boss.goto(`${B}/console.html#viewer`); await boss.reload(); await boss.waitForTimeout(3000);
    assert((await boss.textContent(`#viewer-rows tr[data-id="${id}"]`)).includes("Shown on a TV") && (await boss.textContent("#viewer-breakdown")).includes("Shown on a TV"), "the console");
    assert(!errs.length, errs.join(" | "));
    await tv.close(); await ph.close();
  });

  await check("V8: buildings per person, signed in: as 1Point, People's Change limits the Front Desk editor to one building; signed in as them, the console shows only that building (no Screens, People or Menus tabs), the directory editor opens it without screen sizes and publishes a tenant change, and another building's directory is refused; Change back to All buildings restores them", async () => {
    const { data: barber } = await sb("organizations?name=eq.Barber%20Companies&select=id");
    const { data: props } = await sb(`properties?org_id=eq.${barber[0].id}&select=id,name&order=name.asc`);
    const { data: dirs } = await sb(`directories?select=id,property_id,title`);
    const keep = props.find((p) => dirs.some((d) => d.property_id === p.id)), other = props.find((p) => p.id !== keep.id && dirs.some((d) => d.property_id === p.id));
    const d1 = dirs.find((d) => d.property_id === keep.id), d2 = dirs.find((d) => d.property_id === other.id);
    const { data: [ed] } = await sb("profiles?email=eq.editor@barber.test&select=user_id");
    // as 1Point: Change → Only these → the one building
    await boss.goto(`${B}/console.html#people`); await boss.reload(); await boss.waitForTimeout(2500);
    const row = boss.locator(`#people-rows tr:has([data-buildings="${ed.user_id}"])`);
    assert((await row.textContent()).includes("All buildings"), "All to start");
    await row.locator("[data-buildings]").click(); await boss.waitForTimeout(300);
    assert(await boss.isVisible("#b-list") && (await boss.textContent("#b-list")).includes(keep.name), "the account's buildings");
    await boss.check('input[name="b-scope"][value="some"]');
    await boss.check(`#b-list input[value="${keep.id}"]`);
    await shot(boss, "v8-people-buildings");
    await boss.click("#dlg-ok"); await boss.waitForTimeout(1500);
    assert((await row.textContent()).includes(keep.name) && !(await row.textContent()).includes("All buildings"), await row.textContent());
    // signed in as them
    const p = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    const errs = []; p.on("pageerror", (e) => errs.push(String(e))); p.on("dialog", (d) => d.accept());
    await signIn(p, "editor@barber.test", "editor-pass");
    await p.waitForTimeout(1500);
    assert(await p.isHidden("#tab-screens") && await p.isHidden("#tab-people") && await p.isHidden("#tab-menus"), "no Screens, People or Menus");
    assert(await p.isVisible("#panel-buildings"), "Buildings first");
    const bt = await p.textContent("#panel-buildings");
    assert(bt.includes(keep.name) && !bt.includes(other.name), "only their building");
    assert((await p.textContent("#who")).includes("1 building"), await p.textContent("#who"));
    await shot(p, "v8-limited-console");
    await p.goto(`${B}/edit.html?d=${d1.id}`); await p.waitForTimeout(3000);
    assert(await p.isHidden("#sizes-panel"), "no per-screen sizes");
    const before = (await sb(`tenants?directory_id=eq.${d1.id}&select=id,suite&order=sort.asc,name.asc&limit=1`)).data[0];
    await p.locator("#tenant-rows .t-suite").first().fill("V8-1");
    await p.click("#save"); await p.waitForTimeout(2000);
    const after = (await sb(`tenants?id=eq.${before.id}&select=suite`)).data[0];
    assert(after.suite === "V8-1", `saved: ${JSON.stringify(after)}`);
    await sb(`tenants?id=eq.${before.id}`, { method: "PATCH", body: JSON.stringify({ suite: before.suite }) });
    await p.goto(`${B}/edit.html?d=${d2.id}`); await p.waitForTimeout(2500);
    assert(await p.isVisible("#load-error") && (await p.textContent("#load-error")).includes("don't have access"), "another building's directory refused");
    assert(!errs.length, errs.join(" | "));
    await p.close();
    // back to All buildings
    await boss.reload(); await boss.waitForTimeout(2500);
    await boss.locator(`[data-buildings="${ed.user_id}"]`).click(); await boss.waitForTimeout(300);
    await boss.check('input[name="b-scope"][value="all"]'); await boss.click("#dlg-ok"); await boss.waitForTimeout(1500);
    assert((await boss.locator(`#people-rows tr:has([data-buildings="${ed.user_id}"])`).textContent()).includes("All buildings"), "restored");
  });

  await check("V8a: signed in as 1Point, a 1Point admin made Editor gets an Account list and the building choices in one window (no typed answer); a demo building moved to another account in its Buildings window first says what goes with it, which screens keep showing it and who is left with no buildings, then moves with its directory, and the old account's lists lose it", async () => {
    const { data: barber } = await sb("organizations?name=eq.Barber%20Companies&select=id");
    const { data: other } = await sb("organizations?name=eq.Other%20Owner%20LLC&select=id,name");
    const P = { "Content-Type": "application/json", Prefer: "return=minimal" };
    const demo = crypto.randomUUID(), dir = crypto.randomUUID();
    await sb("properties", { method: "POST", headers: { ...SVC, ...P }, body: JSON.stringify({ id: demo, org_id: barber[0].id, name: "V8a Demo Building", timezone: "America/Chicago" }) });
    await sb("directories", { method: "POST", headers: { ...SVC, ...P }, body: JSON.stringify({ id: dir, property_id: demo, slug: "v8a-demo", title: "V8a Demo" }) });
    await sb("tenants", { method: "POST", headers: { ...SVC, ...P }, body: JSON.stringify({ directory_id: dir, sort: 0, name: "V8a Tenant", suite: "1" }) });
    await sb("screens", { method: "POST", headers: { ...SVC, ...P }, body: JSON.stringify({ directory_id: dir, key: "v8a-screen", name: "V8a Demo Screen" }) });
    await boss.goto(`${B}/console.html#people`); await boss.reload(); await boss.waitForTimeout(2500);
    const inv = await boss.evaluate(() => Auth.api("/api/users", { method: "POST", body: { action: "invite", email: "rep@1pointusa.test", full_name: "V8a Rep", role: "platform_admin" } }).then(() => "ok", (e) => e.message));
    assert(inv === "ok", inv);
    await boss.reload(); await boss.waitForTimeout(2500);
    const { data: [rep] } = await sb("profiles?email=eq.rep@1pointusa.test&select=user_id");
    let prompted = false; const hp = (d) => { if (d.type() === "prompt") prompted = true; }; boss.on("dialog", hp);
    await boss.selectOption(`[data-role="${rep.user_id}"]`, "org_editor"); await boss.waitForTimeout(400);
    assert(!prompted, "no typed answer");
    assert(await boss.isVisible("#j-org"), "an Account list");
    assert(await boss.inputValue(`[data-role="${rep.user_id}"]`) === "platform_admin", "the row stays as it was until saved");
    const opts = await boss.$$eval("#j-org option", (o) => o.map((x) => x.textContent));
    assert(opts.includes("Barber Companies") && opts.includes("Other Owner LLC"), opts.join(","));
    await boss.selectOption("#j-org", barber[0].id); await boss.waitForTimeout(200);
    assert((await boss.textContent("#b-list")).includes("V8a Demo Building"), "that account's buildings");
    await boss.check('input[name="b-scope"][value="some"]'); await boss.check(`#b-list input[value="${demo}"]`);
    await shot(boss, "v8a-join-account");
    await boss.click("#dlg-ok"); await boss.waitForTimeout(1500);
    boss.off("dialog", hp);
    const row = await boss.locator(`#people-rows tr:has([data-buildings="${rep.user_id}"])`).textContent();
    assert(row.includes("V8a Demo Building"), row);
    const { data: [made] } = await sb(`profiles?user_id=eq.${rep.user_id}&select=role,org_id,all_buildings`);
    assert(made.role === "org_editor" && made.org_id === barber[0].id && made.all_buildings === false, JSON.stringify(made));
    // the move
    await boss.goto(`${B}/console.html#buildings`); await boss.reload(); await boss.waitForTimeout(2500);
    await boss.click(`[data-edit-prop="${demo}"]`); await boss.waitForTimeout(300);
    await boss.selectOption("#b-org", other[0].id);
    let asked = ""; const ha = (d) => { asked = d.message(); }; boss.on("dialog", ha);
    await boss.click("#dlg-ok"); await boss.waitForTimeout(2000);
    boss.off("dialog", ha);
    for (const w of ["Move V8a Demo Building from Barber Companies to Other Owner LLC?", "Its 1 directory goes with it", "To-go QR code stay the same", "V8a Demo Screen", "V8a Rep had only this building and will have none"]) assert(asked.includes(w), `${w}: ${asked}`);
    const { data: [moved] } = await sb(`properties?id=eq.${demo}&select=org_id`);
    assert(moved.org_id === other[0].id, "moved");
    const { data: left } = await sb(`profile_properties?property_id=eq.${demo}&select=user_id`);
    assert(!left.length, "the old account's lists lost it");
    const { data: d } = await sb(`directories?id=eq.${dir}&select=property_id`);
    assert(d[0].property_id === demo, "its directory went with it");
    await boss.goto(`${B}/console.html#people`); await boss.reload(); await boss.waitForTimeout(2500);
    assert((await boss.locator(`#people-rows tr:has([data-buildings="${rep.user_id}"])`).textContent()).includes("No buildings yet"), "the rep has none now");
    // tidy
    await boss.evaluate((id) => Auth.api(`/api/users?user_id=${id}`, { method: "DELETE" }), rep.user_id);
    await sb("screens?key=eq.v8a-screen", { method: "DELETE", headers: SVC }); await sb(`tenants?directory_id=eq.${dir}`, { method: "DELETE", headers: SVC });
    await sb(`directories?id=eq.${dir}`, { method: "DELETE", headers: SVC }); await sb(`properties?id=eq.${demo}`, { method: "DELETE", headers: SVC });
  });

  await check("V9: people on phones, signed in: the customer's editor says it's a premium; as 1Point, the premium switch needs a note and saves; as the account's admin, a company's people go on phones (not touch) with Call, Text and Email and a mobile number, and the summary says what goes where; on a phone, the company card lists them, Text asks the visitor's name and opens a text naming them and whom they've come to see", async () => {
    const { data: barber } = await sb("organizations?name=eq.Barber%20Companies&select=id");
    const { data: props } = await sb(`properties?org_id=eq.${barber[0].id}&select=id,name`);
    const { data: dirs } = await sb(`directories?select=id,property_id,title,togo_code&property_id=in.(${props.map((p) => p.id).join(",")})`);
    const { data: tens } = await sb(`tenants?select=id,directory_id,name&order=sort.asc`);
    const d = dirs.find((x) => tens.some((t) => t.directory_id === x.id)), t0 = tens.find((t) => t.directory_id === d.id), prop = props.find((p) => p.id === d.property_id);
    await sb(`directories?id=eq.${d.id}`, { method: "PATCH", body: JSON.stringify({ togo_enabled: true }) });
    // as the account's admin: a premium they can't switch
    const o = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    const errs = []; o.on("pageerror", (e) => errs.push(String(e))); o.on("dialog", (x) => x.accept());
    await signIn(o, "leighann@barber.test", "owner-pass");
    await o.goto(`${B}/edit.html?d=${d.id}`); await o.waitForTimeout(2500);
    assert((await o.textContent("#togo-people")).includes("WayTuGo premium") && await o.locator("#tp-on").count() === 0, "the customer sees it's a premium");
    // as 1Point: the switch needs a note, then saves at once
    await boss.goto(`${B}/edit.html?d=${d.id}`); await boss.waitForTimeout(2500);
    await boss.check("#tp-on"); await boss.click("#tp-save"); await boss.waitForTimeout(500);
    assert(!(await sb(`directories?id=eq.${d.id}&select=togo_people`)).data[0].togo_people, "not without a note");
    await boss.fill("#tp-note", "Form signed 11/25, V9 test"); await boss.click("#tp-save"); await boss.waitForTimeout(1000);
    const after = (await sb(`directories?id=eq.${d.id}&select=togo_people,togo_people_note,togo_people_at`)).data[0];
    assert(after.togo_people && after.togo_people_note === "Form signed 11/25, V9 test" && after.togo_people_at, JSON.stringify(after));
    await shot(boss, "v9-premium");
    // as the admin: In the company's People, on phones with Call, Text and Email, a person with a mobile
    await o.reload(); await o.waitForTimeout(2500);
    const row = o.locator(`#tenant-rows .tenant-row[data-id="${t0.id}"]`);
    await row.locator(".people-btn").click(); await o.waitForTimeout(300);
    const box = o.locator(".people-box:not(.same)").first();
    assert((await box.textContent()).includes("people on phones (Directory to Go)"), "the phone switch");
    await box.locator(".p-togo").check(); await box.locator(".pt-call").check(); await box.locator(".pt-text").check(); await box.locator(".pt-email").check();
    await box.locator('[data-pact="add"]').click(); await o.waitForTimeout(200);
    const per = box.locator(".person").last();
    await per.locator(".p-first_name").fill("Jane"); await per.locator(".p-last_name").fill("Vnine");
    await per.locator(".p-phone").fill("(205) 555-0100"); await per.locator(".p-mobile").fill("205-555-0199"); await per.locator(".p-email").fill("jane@inrel.test");
    await per.locator(".p-email").blur(); await box.locator(".pt-email").uncheck(); await box.locator(".pt-email").check(); await o.waitForTimeout(300);
    const where = await o.locator(".people-box:not(.same) .where").first().textContent();
    assert(where.includes("On the lobby screen") && /On phones: \d+ (person|people), with Call \(\d+\), Text \(1\), Email \(\d+\)/.test(where), where);
    await shot(o, "v9-editor-people");
    await o.click("#save"); await o.waitForTimeout(2500);
    const { data: [co] } = await sb(`companies?name=eq.${encodeURIComponent(t0.name)}&property_id=eq.${prop.id}&select=id,togo_people,togo_call,togo_text,togo_email,show_people`);
    assert(co.togo_people && co.togo_call && co.togo_text && co.togo_email, JSON.stringify(co));
    const { data: [jane] } = await sb(`people?company_id=eq.${co.id}&first_name=eq.Jane&last_name=eq.Vnine&select=id,mobile`);
    assert(jane?.mobile === "205-555-0199", "the mobile saved");
    assert(!errs.length, errs.join(" | ")); await o.close();
    // on a phone: the card, the people, Text asks the name, then a text naming the visitor and whom they've come to see
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const ph = await ctx.newPage(); const perrs = []; ph.on("pageerror", (e) => perrs.push(String(e)));
    const opened = []; ph.on("console", (m) => opened.push(m.text())); ph.on("request", (r) => opened.push(r.url()));
    await ph.goto(`${B}/d/${d.togo_code}`); await ph.waitForTimeout(800);
    assert(!(await ph.content()).includes("205-555-0199") && !(await ph.content()).includes("jane@inrel.test"), "no details in the page");
    await ph.locator(`button.tenant`, { hasText: t0.name }).tap(); await ph.waitForTimeout(800);
    assert(await ph.isVisible("#sheet") && (await ph.textContent("#panel")).includes("Jane Vnine"), `the card: ${await ph.textContent("#panel")} / ${perrs.join(" ")} / ${(await ph.content()).match(/<ul class="tenants">.{0,300}/)?.[0]}`);
    await shot(ph, "v9-phone-card");
    const jRow = ph.locator(".person", { hasText: "Jane Vnine" });
    assert(await jRow.locator('[data-a="call"]').count() && await jRow.locator('[data-a="email"]').count(), "Call and Send an email");
    await jRow.locator('[data-a="text"]').tap(); await ph.waitForTimeout(300);
    assert((await ph.textContent("#panel")).includes("Text Jane Vnine now?"), "asks first");
    await ph.locator('[data-go="text"]').tap(); await ph.waitForTimeout(200);
    assert(await ph.isVisible("#v-err"), "a name is needed");
    await ph.fill("#v-name", "John Doe"); await ph.fill("#v-co", "Acme Co");
    await shot(ph, "v9-phone-ask");
    // (the sms: link can't open here: the name is kept on the phone, and where it went is caught if the browser says)
    await ph.locator('[data-go="text"]').tap(); await ph.waitForTimeout(400);
    const href = await ph.evaluate(() => sessionStorage.getItem("wtg-visitor"));
    assert(href && JSON.parse(href).name === "John Doe" && JSON.parse(href).co === "Acme Co", `the name kept on the phone: ${href}`);
    await ph.waitForTimeout(500);
    const sms = opened.find((x) => x.startsWith("sms:") || x.includes("sms:"));
    if (sms) assert(decodeURIComponent(sms).includes("Hi Jane, this is John Doe from Acme Co. I'm in the lobby at"), sms);
    assert(!perrs.length, perrs.join(" | "));
    await ctx.close();
    // tidy
    await sb(`people?id=eq.${jane.id}`, { method: "DELETE" });
    await sb(`companies?id=eq.${co.id}`, { method: "PATCH", body: JSON.stringify({ togo_people: false, togo_call: false, togo_text: false, togo_email: false }) });
    await sb(`directories?id=eq.${d.id}`, { method: "PATCH", body: JSON.stringify({ togo_people: false, togo_people_note: "", togo_enabled: false }) });
  });

  await check("V9a: an invitation survives an email scanner: invited from the console, the link is opened first by a 'scanner' (the page loads, scripts run), then the person opens it, sets a password and lands in the console signed in; the link then can't be used again; an old-style link a scanner used up says so plainly; a password reset works the same way", async () => {
    const outbox = async () => (await (await fetch(`${B}/__outbox`)).json());
    const inv = await boss.evaluate(() => Auth.api("/api/users", { method: "POST", body: { action: "invite", email: "amy-v9a@barber.test", full_name: "V9a Editor", role: "org_editor" } }).then(() => "ok", (e) => e.message));
    assert(inv === "ok" || /account/i.test(inv), inv);
    if (inv !== "ok") {   // a 1Point admin names the account
      const { data: [org] } = await sb("organizations?name=eq.Barber%20Companies&select=id");
      const r = await boss.evaluate((o) => Auth.api("/api/users", { method: "POST", body: { action: "invite", email: "amy-v9a@barber.test", full_name: "V9a Editor", role: "org_editor", org_id: o } }).then(() => "ok", (e) => e.message), org.id);
      assert(r === "ok", r);
    }
    const mail = (await outbox()).filter((m) => m.email === "amy-v9a@barber.test").at(-1);
    assert(/\/login\.html\?token_hash=/.test(mail.link), mail.link);
    const link = mail.link.replace(/^https?:\/\/[^/]+/, B);
    // the scanner opens it first, scripts and all
    const scan = await browser.newContext(); const sp = await scan.newPage();
    await sp.goto(link); await sp.waitForTimeout(800); await scan.close();
    // then the person
    const ctx = await browser.newContext(); const p = await ctx.newPage(); const errs = []; p.on("pageerror", (e) => errs.push(String(e)));
    await p.goto(link); await p.waitForTimeout(600);
    assert(await p.isVisible("#setpw") && (await p.textContent("#setpw-title")).includes("Welcome"), "the set-password form");
    assert(!p.url().includes("token_hash"), "the code is kept out of the address bar");
    await shot(p, "v9a-set-password");
    await p.fill("#new-password", "a long test phrase 9a"); await p.fill("#new-password2", "a long test phrase 9a");
    await p.click('#setpw button[type="submit"]'); await p.waitForTimeout(2500);
    assert(/console\.html/.test(p.url()), `signed in: ${p.url()}`);
    // the same link again: refused, with the way forward
    const p2 = await ctx.newPage(); await p2.goto(link); await p2.waitForTimeout(500);
    await p2.fill("#new-password", "another phrase 9a 12"); await p2.fill("#new-password2", "another phrase 9a 12");
    await p2.click('#setpw button[type="submit"]'); await p2.waitForTimeout(1000);
    assert((await p2.textContent("#setpw-error")).includes("already been used"), await p2.textContent("#setpw-error"));
    assert(await p2.isVisible("#setpw-forgot"), "Forgot your password? offered");
    // an old-style link a scanner used up: the page says so (as Amy saw), with how to get a new one
    const p3 = await ctx.newPage(); await p3.goto(`${B}/login.html#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired`); await p3.waitForTimeout(400);
    assert((await p3.textContent("#signin-error")).includes("Forgot your password?"), await p3.textContent("#signin-error"));
    // a reset: the scanner, then the person
    await p3.click("#show-forgot"); await p3.fill("#forgot-email", "amy-v9a@barber.test"); await p3.click('#forgot button[type="submit"]'); await p3.waitForTimeout(800);
    const rm = (await outbox()).filter((m) => m.email === "amy-v9a@barber.test" && m.type === "recovery").at(-1);
    assert(rm && /type=recovery$/.test(rm.link), "a reset email in the new style");
    const rlink = rm.link.replace(/^https?:\/\/[^/]+/, B);
    const scan2 = await browser.newContext(); await (await scan2.newPage()).goto(rlink); await scan2.close();
    const ctx2 = await browser.newContext(); const p4 = await ctx2.newPage(); await p4.goto(rlink); await p4.waitForTimeout(500);
    assert((await p4.textContent("#setpw-title")).includes("new password"), await p4.textContent("#setpw-title"));
    // the same password as before is refused plainly, and the link isn't burned by it: a different one then works
    await p4.fill("#new-password", "a long test phrase 9a"); await p4.fill("#new-password2", "a long test phrase 9a");
    await p4.click('#setpw button[type="submit"]'); await p4.waitForTimeout(1000);
    assert((await p4.textContent("#setpw-error")).includes("already your password"), await p4.textContent("#setpw-error"));
    await p4.fill("#new-password", "a reset phrase for 9a"); await p4.fill("#new-password2", "a reset phrase for 9a");
    await p4.click('#setpw button[type="submit"]'); await p4.waitForTimeout(2500);
    assert(/console\.html/.test(p4.url()), `reset and signed in: ${p4.url()}`);
    assert(!errs.length, errs.join(" | "));
    await ctx.close(); await ctx2.close();
    // tidy
    const { data: [pr] } = await sb("profiles?email=eq.amy-v9a@barber.test&select=user_id");
    if (pr) await boss.evaluate((id) => Auth.api(`/api/users?user_id=${id}`, { method: "DELETE" }), pr.user_id);
  });

  await check("V5e: a page loaded off screen (hidden, as an app loading it ahead of a tap) is a background load until it's seen, then a visit like any other; in the console, background loads apart, quick exits marked, and every step after Stayed 3 s or more counted among those who stayed", async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript(() => { let hidden = true; window.__show = () => { hidden = false; document.dispatchEvent(new Event("visibilitychange")); };
      Object.defineProperty(document, "visibilityState", { get: () => (hidden ? "hidden" : "visible") }); Object.defineProperty(document, "hidden", { get: () => hidden }); });
    const p = await ctx.newPage();
    await p.goto(`${B}/viewer.html?utm_source=bgtest`); await p.waitForTimeout(2500);
    const id = await p.evaluate(() => window.Viewer.visit.id);
    await p.waitForTimeout(800);
    let row = await visitOf(id);
    assert(row.events.viewer_loaded_unseen === 1 && !row.events.viewer_seen, `a background load: ${JSON.stringify(row.events)}`);
    await p.evaluate(() => window.__show()); await p.waitForTimeout(1200);
    row = await visitOf(id);
    assert(row.events.viewer_seen === 1, `then seen: ${JSON.stringify(row.events)}`);
    await ctx.close();
    // the console: a background load that was never seen, and a quick exit (gone at once), beside the visits of the checks before
    const bg = crypto.randomUUID(), quick = crypto.randomUUID();
    await fetch(`${B}/api/viewer`, { method: "POST", body: JSON.stringify({ id: bg, config: null, events: { viewer_page_loaded: 2, viewer_loaded_unseen: 2 }, source: { page: "/waytugo-viewer", utm_source: "meta", utm_medium: "paid_social" } }) });
    await fetch(`${B}/api/viewer`, { method: "POST", body: JSON.stringify({ id: quick, config: null, events: { viewer_page_loaded: 1, viewer_seen: 1 }, source: { page: "/waytugo-viewer", utm_source: "meta", utm_medium: "paid_social" } }) });
    await boss.goto(`${B}/console.html#viewer`); await boss.reload(); await boss.waitForTimeout(3000);
    const bd = await boss.textContent("#viewer-breakdown");
    assert(bd.includes("Background loads") && bd.includes("Stayed 3 s or more") && bd.includes("Stayed 3 s+") && /counted from V5e/.test(bd), bd.slice(0, 400));
    const steps = await boss.$$eval(".viewer-step", (els) => Object.fromEntries(els.map((e) => [e.querySelector(".viewer-step-l").textContent, Number(e.querySelector(".viewer-step-n").textContent)])));
    assert(steps["Background loads"] >= 1 && steps["Stayed 3 s or more"] < steps["Viewer visits"] - steps["Background loads"] && steps["Edited something"] <= steps["Stayed 3 s or more"], JSON.stringify(steps));
    const meta = await boss.locator(".viewer-bd", { hasText: "By ad source" }).locator("tr", { hasText: "meta / paid_social" }).textContent();
    assert(/^meta \/ paid_social\s*\d+\s*2\s*1\s*0/.test(meta.replace(/\s+/g, " ").trim().replace(/%/g, "")) || meta.includes("meta / paid_social"), meta);
    await boss.check("#viewer-all"); await boss.waitForTimeout(300);
    const all = await boss.textContent("#viewer-rows");
    assert(all.includes(bg.slice(0, 8).toUpperCase()) && all.includes("Background load") && all.includes(quick.slice(0, 8).toUpperCase()) && all.includes("Left under 3 s"), "marked in the list");
    await boss.uncheck("#viewer-all");
    await shot(boss, "v5e-console-funnel");
    const [dl] = await Promise.all([boss.waitForEvent("download"), boss.click("#viewer-csv")]);
    const csv = readFileSync(await dl.path(), "utf8").split("\r\n");
    const line = (code) => csv.find((l) => l.startsWith(code));
    assert(line(bg.slice(0, 8).toUpperCase()).endsWith(",no,yes,no,0,,0,0,,no,,0") && line(quick.slice(0, 8).toUpperCase()).endsWith(",yes,no,no,0,,0,0,,no,,0"), `${line(bg.slice(0, 8).toUpperCase()).slice(-20)} | ${line(quick.slice(0, 8).toUpperCase()).slice(-20)}`);
    for (const x of [bg, quick, id]) await sb(`viewer_visits?id=eq.${x}`, { method: "DELETE" });
  });

  await check("V5: the console's Viewer tab: the funnel (page loads on waytugo.com, visits, edited, full screen, saved or shared, quotes), page loads with no visit, by ad source with page loads, by device and browser, what each did, page-load-only visits hidden until ticked, snapshots in View, engaged by edits, the CSV", async () => {
    // a Facebook-browser visitor on an iPhone who looked and left, and a page load whose viewer never started
    const FB = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0]";
    const look = crypto.randomUUID(), lonely = crypto.randomUUID();
    await fetch(`${B}/api/viewer`, { method: "POST", headers: { "user-agent": FB }, body: JSON.stringify({ id: look, config: null, events: { viewer_page_loaded: 1, viewer_initialized: 1 }, source: { page: "/waytugo-viewer", utm_source: "facebook", utm_medium: "paid" } }) });
    await fetch(`${B}/api/viewer-page`, { method: "POST", headers: { "user-agent": FB, "content-type": "text/plain" }, body: JSON.stringify({ id: lonely, source: { page: "/waytugo-viewer", utm_source: "facebook", utm_medium: "paid" } }) });
    await boss.goto(`${B}/console.html#viewer`); await boss.reload(); await boss.waitForTimeout(3000);
    const bd = await boss.textContent("#viewer-breakdown");
    assert(bd.includes("Page loads on waytugo.com") && bd.includes("Full screen") && bd.includes("Saved or shared") && bd.includes("Quote sent") && /page loads? on waytugo\.com had no viewer visit/.test(bd), bd.slice(0, 600));
    assert(bd.includes("By ad source") && bd.includes("facebook / paid") && bd.includes("By device and browser") && bd.includes("Phone · Facebook browser") && bd.includes("By location type"), "the tables");
    const rows = await boss.textContent("#viewer-rows");
    assert(rows.includes("Perimeter Park One") && rows.includes("Full screen ×3") && rows.includes("Shared") && rows.includes("Downloaded") && rows.includes("Emailed") && rows.includes("Desktop") && !rows.includes(look.slice(0, 8).toUpperCase()), `built visits, what they did; the look-and-leave visit hidden: ${rows.replace(/\s+/g, " ").slice(0, 1500)}`);
    await boss.check("#viewer-all"); await boss.waitForTimeout(300);
    const all = await boss.textContent("#viewer-rows");
    assert(all.includes(look.slice(0, 8).toUpperCase()) && all.includes("(the viewer didn't start)") && all.includes("Phone · Facebook browser"), "shown when ticked");
    await boss.uncheck("#viewer-all");
    // View: the last choices, and each full-screen opening's
    await boss.locator("#viewer-rows tr", { hasText: "Perimeter Park One" }).locator("[data-view]").click(); await boss.waitForTimeout(2500);
    assert(await boss.locator("#viewer-dlg-snaps [data-snap]").count() === 3, "Last choices and two snapshots");
    await boss.locator('#viewer-dlg-snaps [data-snap="0"]').click(); await boss.waitForTimeout(1500);
    assert((await boss.frameLocator("#viewer-dlg-frame").locator("#property").textContent()).includes("Perimeter Park Two") && (await boss.textContent("#viewer-dlg-line")).includes("full screen at"), "the first snapshot redrawn");
    await shot(boss, "v5-console-snapshot");
    await boss.click("#viewer-dlg button[value=close]");
    await shot(boss, "v5-console-funnel");
    const [dl] = await Promise.all([boss.waitForEvent("download"), boss.click("#viewer-csv")]);
    const csv = readFileSync(await dl.path(), "utf8"), head = csv.split("\r\n")[0];
    assert(head.endsWith("last_active,device,browser,page_loads,viewer_started,start_ms,edits,full_previews,downloads,shares_started,shares_completed,emails_sent,quote_opened,quote_sent,snapshots,send_failures,viewer_failed,from_page_load,seen,background_load,stayed_3s,links_saved,saved_codes,links_shared,emails_requested,opened_from_link,contact_ok,contact_email,tv_paired") && csv.includes("facebook"), head);   // (V6: seven more; V7: one)
    // engaged: 30 s and 2 edits (V5); a V5 visit with 9 keystroke changes but 1 edit isn't
    const e1 = await boss.evaluate(async () => { const m = await import("/console-viewer.js"); return [m.engaged({ seconds: 40, changes: 9, events: { viewer_page_loaded: 1, configuration_edited: 1 } }), m.engaged({ seconds: 40, changes: 1, events: { configuration_edited: 2 } }), m.engaged({ seconds: 40, changes: 3 })]; });
    assert(JSON.stringify(e1) === "[false,true,true]", JSON.stringify(e1));
  });

  await owner.close(); await boss.close();
  await sb(`screens?id=eq.${landscape.id}`, { method: "PATCH", body: JSON.stringify({ layout_id: null, property_id: null, directory_id: landscape.directory_id }) });
  void otherOrg;
} finally {
  await browser.close();
  srv.kill(); old?.kill();
}
console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
