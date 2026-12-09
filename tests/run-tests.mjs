// Run with: npm test
// Every server function, against a fake Supabase with the same access rules as the real one. No network needed.
import assert from "node:assert/strict";
import vm from "node:vm";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createFake, SERVICE_KEY, ANON_KEY, SIZE_RANGES } from "./fake-supabase.mjs";
import screen, { toPayload } from "../netlify/functions/screen.mjs";
import traffic, { toTimes } from "../netlify/functions/traffic.mjs";
import togo from "../netlify/functions/togo.mjs";
import { cleanPlaceLists, cleanPeople } from "../netlify/functions/screen.mjs";
import users from "../netlify/functions/users.mjs";
import config from "../netlify/functions/config.mjs";
import weather, { iconFor } from "../netlify/functions/weather.mjs";
import news from "../netlify/functions/news.mjs";
import agent from "../netlify/functions/agent.mjs";
import devices from "../netlify/functions/devices.mjs";
import networks, { normalCode } from "../netlify/functions/networks.mjs";
import alertSettings from "../netlify/functions/alert-settings.mjs";
import { sendMail } from "../netlify/lib/smtp.mjs";
import { fakeSmtp, CERT } from "./fake-smtp.mjs";
import alertsJob, { runAlerts, evaluate, sendEmail } from "../netlify/functions/alerts.mjs";
import { computeSummary, windowsFromDaily } from "../netlify/functions/devices.mjs";
import { centralDay } from "../netlify/functions/agent.mjs";
import { parseFeed, isBlocked } from "../netlify/lib/rss.mjs";
import { seal, open as unseal } from "../netlify/lib/secret.mjs";
import { DISPLAY_VERSION } from "../netlify/lib/version.mjs";

const SB = "http://fake.supabase.test";
Object.assign(process.env, { SUPABASE_URL: SB, SUPABASE_SERVICE_KEY: SERVICE_KEY, SUPABASE_ANON_KEY: ANON_KEY });
const fake = createFake();
const fx = (f) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");
const SITE = "https://1pdirectory.netlify.app";

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith(SB)) return fake.handle(new Request(u, init));
  const ok = (b) => new Response(b, { status: 200 });
  if (u.includes("api.weather.gov/points/")) return ok(fx("nws-points.json"));
  if (u.includes("/forecast/hourly")) return ok(fx("nws-hourly.json"));
  if (u.includes("bbci")) return ok(fx("bbc.xml"));
  if (u.includes("npr")) return ok(fx("npr.xml"));
  if (u.includes("broken")) return new Response("nope", { status: 500 });
  if (u.includes("desc-test")) return ok(`<rss><channel><title>Bham Now</title>
    <item><title>Police update on downtown incident</title><description>&lt;p&gt;Two people were &lt;b&gt;killed&lt;/b&gt; overnight.&lt;/p&gt;</description><pubDate>Mon, 05 Oct 2026 10:00:00 GMT</pubDate></item>
    <item><title>Neighborhood flooding closes roads</title><description>Crews are out.</description><pubDate>Mon, 05 Oct 2026 11:00:00 GMT</pubDate></item>
    <item><title>Convicted murderers appeal sentence</title><description>The court hears it today.</description><pubDate>Mon, 05 Oct 2026 12:00:00 GMT</pubDate></item>
    <item><title>New deadline set for the city's diet program</title><description>Downtown San Diego style.</description><pubDate>Mon, 05 Oct 2026 13:00:00 GMT</pubDate></item>
  </channel></rss>`);
  throw new Error("unexpected fetch " + u);
};

const req = (path, { method = "GET", body, token, headers = {} } = {}) =>
  new Request(SITE + path, { method, body: body ? JSON.stringify(body) : undefined, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers } });
async function login(email, password) {
  const r = await fake.handle(new Request(`${SB}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON_KEY }, body: JSON.stringify({ email, password }) }));
  return (await r.json()).access_token;
}

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ── Screens ──
test("a landscape Perimeter Park screen gets its title, subtitle, arrows, notes and footer", async () => {
  const r = await screen(req("/api/screen?key=ppi-1s"));
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.propertyName, "Perimeter Park One - One South");
  assert.equal(d.buildingLabel, "South Tower");
  assert.equal(d.orientation, "landscape");
  assert.equal(d.tenants.length, 5);
  assert.deepEqual(d.tenants[1], { name: "Common Bond Title, LLC", suite: "130 S", dir: "left", note: "A subsidiary of Affiliates Consolidated Services", people: [] });
  assert.match(d.welcome, /205-795-4732/);
});

test("the Landmark Center's existing address (?site=) still works", async () => {
  const d = await (await screen(req("/api/screen?site=landmark-center"))).json();
  assert.equal(d.propertyName, "The Landmark Center");
  assert.equal(d.tenants.length, 8);
  assert.equal(d.managedBy.name, "Leigh Ann Kornegay");
  assert.equal(d.buildingLabel, "2100 1st Avenue North, Birmingham", "no subtitle, so the address shows");
});

test("unknown screens are 404, bad addresses 400, unassigned screens say so", async () => {
  assert.equal((await screen(req("/api/screen?key=nope"))).status, 404);
  assert.equal((await screen(req("/api/screen?key=../x"))).status, 400);
  fake.T.screens.push({ id: "s-new", key: "spare-1", name: "Spare", directory_id: null, orientation: "auto", hardware: {}, last_report: {} });
  const d = await (await screen(req("/api/screen?key=spare-1"))).json();
  assert.equal(d.assigned, false);
  assert.equal(d.tenants.length, 0);
});

test("screens re-download only when something changed (304)", async () => {
  const r1 = await screen(req("/api/screen?key=ppi-2s"));
  const etag = r1.headers.get("ETag");
  assert.equal((await screen(req("/api/screen?key=ppi-2s", { headers: { "If-None-Match": etag } }))).status, 304);
  // Edit a tenant the way the editor does (through the database, which marks the directory changed)
  const d = fake.T.directories.find((x) => x.slug === "ppi-2s");
  const t = fake.T.tenants.find((x) => x.directory_id === d.id);
  await new Promise((r) => setTimeout(r, 5));
  await fake.handle(new Request(`${SB}/rest/v1/tenants?id=eq.${t.id}`, { method: "PATCH", headers: { apikey: SERVICE_KEY }, body: JSON.stringify({ name: "Evan Terry Associates, LLC (edited)" }) }));
  const r2 = await screen(req("/api/screen?key=ppi-2s", { headers: { "If-None-Match": etag } }));
  assert.equal(r2.status, 200);
  assert.equal((await r2.json()).tenants[0].name, "Evan Terry Associates, LLC (edited)");
  assert.equal((await screen(req("/api/screen?key=ppi-2s", { headers: { "If-None-Match": `W/${r2.headers.get("ETag")}` } }))).status, 304, "weak ETags from the CDN count too");
});

test("a screen's check costs one database call, and records its check-in at most every 4 minutes", async () => {
  const s = fake.T.screens.find((x) => x.key === "ppii-5e");
  s.last_seen = null;
  const rest = fake.restCalls.length, calls = fake.rpcCalls.length;
  const look = (etag) => screen(req("/api/screen?key=ppii-5e", { headers: { "X-Screen-Size": "1920x1080", "X-Display-Version": "2.1.0", ...(etag ? { "If-None-Match": etag } : {}) } }));
  const r1 = await look();
  assert.equal(r1.status, 200);
  assert.equal(fake.rpcCalls.length - calls, 1); assert.equal(fake.restCalls.length - rest, 0, "no other trips to the database");
  assert.ok(s.last_seen, "check-in recorded");
  assert.deepEqual([s.last_report.w, s.last_report.h, s.last_report.version], [1920, 1080, "2.1.0"]);
  const seen = s.last_seen;
  assert.equal((await look(r1.headers.get("ETag"))).status, 304);
  assert.equal(s.last_seen, seen, "not re-recorded within 4 minutes");
  s.last_seen = new Date(Date.now() - 5 * 60000).toISOString();
  await look(r1.headers.get("ETag"));
  assert.notEqual(s.last_seen, seen, "recorded again after 4 minutes");
  const before = s.last_seen;
  await screen(req("/api/screen?key=ppii-5e"));
  assert.equal(s.last_seen, before, "a request without the display's headers isn't a check-in");
});

test("Identify reaches a screen on its next check even if nothing else changed", async () => {
  const r1 = await screen(req("/api/screen?key=ppii-3w"));
  const etag = r1.headers.get("ETag");
  fake.T.screens.find((x) => x.key === "ppii-3w").identify_until = new Date(Date.now() + 90000).toISOString();
  const r2 = await screen(req("/api/screen?key=ppii-3w", { headers: { "If-None-Match": etag } }));
  assert.equal(r2.status, 200);
  assert.ok((await r2.json()).identifyUntil);
});

test("the editor preview and real screens use the same fields", () => {
  const p = toPayload({ key: "k", name: "n", orientation: "portrait" }, { title: "T", subtitle: "", footer_override: null, news_enabled: false, weather_enabled: true, rotate_seconds: 9 },
    { address: "A", logo: "", lat: 1, lon: 2, footer: "F", managed_by: {}, leased_by: {} }, [{ name: "X", suite: "1", arrow: "up", note: "" }]);
  assert.equal(p.buildingLabel, "A"); assert.equal(p.welcome, "F"); assert.equal(p.news.enabled, false); assert.equal(p.news.rotateSeconds, 9);
  assert.deepEqual(p.tenants[0], { name: "X", suite: "1", dir: "up", note: "", people: [] });
});

// ── Users and permissions ──
test("who sees which people", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const owner = await login("leighann@barber.test", "owner-pass");
  const editor = await login("editor@barber.test", "editor-pass");
  assert.equal((await users(req("/api/users"))).status, 401, "not signed in");
  assert.equal((await users(req("/api/users", { token: "bogus" }))).status, 401);
  assert.equal((await (await users(req("/api/users", { token: admin }))).json()).users.length, 3);
  const mine = (await (await users(req("/api/users", { token: owner }))).json()).users;
  assert.deepEqual(mine.map((u) => u.email).sort(), ["editor@barber.test", "leighann@barber.test"], "owner admin sees only their own people");
  assert.equal((await users(req("/api/users", { token: editor }))).status, 403, "editors can't manage people");
});

test("an owner admin can invite into their own account only, and never grant 1Point access", async () => {
  const owner = await login("leighann@barber.test", "owner-pass");
  const other = fake.T.organizations.find((o) => o.name === "Other Owner LLC").id;
  const invite = (b) => users(req("/api/users", { method: "POST", token: owner, body: { action: "invite", ...b } }));
  assert.equal((await invite({ email: "x@y.test", role: "platform_admin" })).status, 403);
  assert.equal((await invite({ email: "x@y.test", role: "org_editor", org_id: other })).status, 403);
  assert.equal((await invite({ email: "not-an-email", role: "org_editor" })).status, 400);
  const r = await invite({ email: "Frontdesk2@Barber.test", full_name: "Desk Two", role: "org_editor" });
  assert.equal(r.status, 201);
  const p = fake.T.profiles.find((x) => x.email === "frontdesk2@barber.test");
  assert.equal(p.role, "org_editor");
  assert.equal(p.org_id, fake.T.organizations.find((o) => o.name === "Barber Companies").id);
  const mail = fake.outbox.at(-1);
  assert.equal(mail.type, "invite");
  assert.match(mail.link, /^https:\/\/1pdirectory\.netlify\.app\/login\.html\?token_hash=th-[\w-]+&type=invite$/);
  assert.equal((await invite({ email: "frontdesk2@barber.test", role: "org_editor" })).status, 409, "no duplicates");
});

test("sign-in email: an invitation if they never signed in, a reset if they have", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const newbie = fake.T.profiles.find((x) => x.email === "frontdesk2@barber.test");
  const leigh = fake.T.profiles.find((x) => x.email === "leighann@barber.test");
  const send = async (id) => (await (await users(req("/api/users", { method: "POST", token: admin, body: { action: "email", user_id: id } }))).json()).sent;
  assert.equal(await send(newbie.user_id), "invitation");
  assert.equal(await send(leigh.user_id), "password reset");
  assert.equal(fake.outbox.at(-1).type, "recovery");
});

test("role changes and removals respect the rules", async () => {
  const owner = await login("leighann@barber.test", "owner-pass");
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const me = fake.T.profiles.find((x) => x.email === "leighann@barber.test");
  const ed = fake.T.profiles.find((x) => x.email === "frontdesk2@barber.test");
  const patch = (t, b) => users(req("/api/users", { method: "PATCH", token: t, body: b }));
  assert.equal((await patch(owner, { user_id: ed.user_id, role: "platform_admin" })).status, 403);
  assert.equal((await patch(owner, { user_id: me.user_id, role: "org_editor" })).status, 400, "can't demote yourself");
  assert.equal((await patch(owner, { user_id: ed.user_id, role: "org_admin" })).status, 200);
  assert.equal(fake.T.profiles.find((x) => x.user_id === ed.user_id).role, "org_admin");
  const scot = fake.T.profiles.find((x) => x.role === "platform_admin");
  assert.equal((await users(req(`/api/users?user_id=${scot.user_id}`, { method: "DELETE", token: owner }))).status, 403, "owners can't remove 1Point");
  assert.equal((await users(req(`/api/users?user_id=${me.user_id}`, { method: "DELETE", token: owner }))).status, 400, "can't remove yourself");
  assert.equal((await users(req(`/api/users?user_id=${ed.user_id}`, { method: "DELETE", token: admin }))).status, 200);
  assert.ok(!fake.T.profiles.some((x) => x.user_id === ed.user_id));
  assert.ok(fake.T.audit_log.length >= 3, "actions are logged");
});

// ── Agent and devices ──
const PPI2S_SERIAL = "100000008294ba46";
const KEY = "k".repeat(43);
const checkin = (body, key = KEY) => agent(new Request(SITE + "/api/agent", { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify({ serial: PPI2S_SERIAL, model: "Raspberry Pi 4 Model B Rev 1.5", hostname: "ppi-2s", version: "1.0.0", ...body }) }));
const devApi = (token, { method = "GET", body, qs = "" } = {}) => devices(req(`/api/devices${qs}`, { method, token, body }));

test("a pre-registered Pi is refused until 1Point opens its enrollment window", async () => {
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  const r = await checkin({ screenshot: "data:image/jpeg;base64,/9j/4AAQ" });
  assert.equal(r.status, 403);
  assert.match((await r.json()).error, /enrollment/i);
  assert.equal(dev.key_hash, null, "no key taken");
  assert.equal(dev.last_seen, null, "nothing recorded for a refused Pi");
  assert.equal(dev.screenshot, "", "no screenshot either");
  const owner = await login("leighann@barber.test", "owner-pass");
  assert.equal((await devApi(owner, { method: "POST", body: { action: "open_enrollment", device_id: dev.id } })).status, 403, "owners can't open it");
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const q = await devApi(admin, { method: "POST", body: { action: "command", device_id: dev.id, command: "reboot" } });
  assert.equal(q.status, 409, "no commands for a Pi that hasn't enrolled");
  assert.ok(!fake.T.device_commands.some((c) => c.device_id === dev.id), "nothing queued");
  dev.enroll_until = new Date(Date.now() - 60000).toISOString();
  assert.equal((await checkin({})).status, 403, "an expired window is closed");
});

test("with the window open, a Yodeck Pi enrolls and finds its own screen by serial", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  const o = await devApi(admin, { method: "POST", body: { action: "open_enrollment", device_id: dev.id } });
  assert.equal(o.status, 200);
  const hours = (Date.parse(dev.enroll_until) - Date.now()) / 3600_000;
  assert.ok(hours > 23.9 && hours <= 24, "open for 24 hours");
  const listed = (await (await devApi(admin)).json()).devices.find((x) => x.id === dev.id);
  assert.equal(listed.enrolled, false); assert.equal(listed.enroll_until, dev.enroll_until, "the console sees the window");
  const r = await checkin({ health: { temp_c: 51.2, under_voltage_now: false, ip: "192.168.44.21", bogus: "dropped" } });
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.screen, "ppi-2s", "matched by the serial from the Yodeck report");
  assert.ok(dev.key_hash && dev.key_hash !== KEY, "key stored hashed");
  assert.equal(dev.last_health.temp_c, 51.2);
  assert.equal(dev.last_health.bogus, undefined, "unknown fields dropped");
  assert.equal(dev.enroll_until, null, "the window closes once it's used");
  assert.equal((await devApi(admin, { method: "POST", body: { action: "open_enrollment", device_id: dev.id } })).status, 409, "an enrolled Pi can't be reopened; that's Reset device key");
  assert.equal((await checkin({}, "y".repeat(43))).status, 401, "a second key is refused");
});

test("a Pi's check-in is one database call", async () => {
  const rest = fake.restCalls.length, calls = fake.rpcCalls.length;
  assert.equal((await checkin({ health: { temp_c: 50 } })).status, 200);
  assert.deepEqual(fake.rpcCalls.slice(calls), ["agent_checkin"]);
  assert.equal(fake.restCalls.length - rest, 0);
});

test("a switched-off Pi is refused", async () => {
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  dev.status = "revoked";
  assert.equal((await checkin({})).status, 403);
  dev.status = "active";
  assert.equal((await checkin({ health: null })).status, 200, "a missing health report doesn't break the check-in");
});

test("a different key for an enrolled Pi is refused", async () => {
  assert.equal((await checkin({}, "x".repeat(43))).status, 401);
  assert.equal((await checkin({}, "short")).status, 401);
  const bad = await agent(new Request(SITE + "/api/agent", { method: "POST", headers: { Authorization: `Bearer ${KEY}` }, body: JSON.stringify({ serial: "not-a-serial" }) }));
  assert.equal(bad.status, 400);
});

test("a brand-new Pi appears as an unassigned device, keeps no screenshot, and its screen says so", async () => {
  const r = await agent(new Request(SITE + "/api/agent", { method: "POST", headers: { Authorization: `Bearer ${"n".repeat(43)}` }, body: JSON.stringify({ serial: "10000000ffff0001", screenshot: "data:image/jpeg;base64,/9j/4AAQ" }) }));
  assert.equal(r.status, 200, "an unregistered Pi enrolls on first contact");
  assert.equal((await r.json()).screen, null);
  const newbie = fake.T.devices.find((x) => x.serial === "10000000ffff0001");
  assert.ok(newbie.key_hash, "it has its key");
  assert.equal(newbie.screenshot, "", "no screenshot stored until it's assigned");
  assert.equal(newbie.screenshot_at, null);
  const shown = await (await screen(req("/api/screen?device=10000000ffff0001"))).json();
  assert.equal(shown.newDevice, true);
  const assigned = await (await screen(req(`/api/screen?device=${PPI2S_SERIAL}`))).json();
  assert.equal(assigned.propertyName, "Perimeter Park One - Two South", "an assigned Pi shows its screen");
});

test("screenshots are stored only if they're a sensible JPEG", async () => {
  await checkin({ screenshot: "data:image/jpeg;base64,/9j/4AAQ" });
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  assert.equal(dev.screenshot, "data:image/jpeg;base64,/9j/4AAQ");
  await checkin({ screenshot: "data:text/html;base64,PHNjcmlwdD4=" });
  assert.equal(dev.screenshot, "data:image/jpeg;base64,/9j/4AAQ", "non-JPEG ignored");
});

test("1Point queues a reboot; the Pi gets it once and reports back", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  const q = await devApi(admin, { method: "POST", body: { action: "command", device_id: dev.id, command: "reboot" } });
  assert.equal(q.status, 200);
  const first = await (await checkin({})).json();
  assert.deepEqual(first.commands.map((c) => c.command), ["reboot"]);
  assert.deepEqual((await (await checkin({})).json()).commands, [], "not delivered twice");
  await checkin({ results: [{ id: first.commands[0].id, status: "done", result: "Rebooting." }] });
  const cmd = fake.T.device_commands.find((c) => c.id === first.commands[0].id);
  assert.equal(cmd.status, "done"); assert.equal(cmd.result, "Rebooting.");
});

test("a refused Pi says why in the console, until its next good check-in", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  assert.equal((await checkin({}, "z".repeat(43))).status, 401, "a new card's key");
  let listed = (await (await devApi(admin)).json()).devices.find((x) => x.id === dev.id);
  assert.equal(listed.refused_why, "key"); assert.ok(listed.refused_at);
  assert.equal((await checkin({})).status, 200, "the right key again");
  listed = (await (await devApi(admin)).json()).devices.find((x) => x.id === dev.id);
  assert.equal(listed.refused_why, null, "cleared"); assert.equal(listed.refused_at, null);
  const sql = readFileSync(new URL("../supabase/10-refused.sql", import.meta.url), "utf8");
  for (const why of ["key", "enroll", "revoked"]) assert.ok(sql.includes(`refused_why = '${why}'`), `10 records ${why}`);
  assert.ok(sql.includes("refused_at    = null"), "10 clears it on a good check-in");
});

test("the TV's state is reported, only as a known value, and a TV that's off shows in Health", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  await checkin({ health: { tv: "<script>" } });
  assert.equal(dev.last_health.tv, null, "unknown values are dropped");
  await checkin({ health: { tv: "standby" } });
  assert.equal(dev.last_health.tv, "standby");
  const p = (await (await devApi(admin, { qs: "?summary=1" })).json()).devices.find((x) => x.serial === PPI2S_SERIAL);
  assert.ok(p.problems.includes("TV off"), p.problems.join(", ")); assert.equal(p.tv, "standby");
  await checkin({ health: { tv: "on" } });
  const q = (await (await devApi(admin, { qs: "?summary=1" })).json()).devices.find((x) => x.serial === PPI2S_SERIAL);
  assert.ok(!q.problems.some((x) => x.startsWith("TV")));
  const sql = readFileSync(new URL("../supabase/11-layouts.sql", import.meta.url), "utf8");
  for (const o of ["auto", "portrait", "landscape", "portrait-flipped", "landscape-flipped"]) assert.ok(sql.includes(`'${o}'`), `11 allows ${o}`);
});

test("Update Pi can be sent to an enrolled Pi, and reaches it", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  const q = await devApi(admin, { method: "POST", body: { action: "command", device_id: dev.id, command: "update_pi" } });
  assert.equal(q.status, 200);
  const got = await (await checkin({})).json();
  assert.ok(got.commands.some((c) => c.command === "update_pi"), "the Pi receives it");
  const sql = readFileSync(new URL("../supabase/09-update.sql", import.meta.url), "utf8");
  for (const c of ["reboot", "reload", "screenshot", "update_agent", "update_pi"]) assert.ok(sql.includes(`'${c}'`), `09 allows ${c}`);
});

test("Wi-Fi search and join: 1Point only, new agents only, and the password reaches the Pi once and is never kept or listed", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const owner = await login("leighann@barber.test", "owner-pass");
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  const send = (token, body) => devApi(token, { method: "POST", body: { action: "command", device_id: dev.id, ...body } });
  await checkin({ version: "1.5.0" });
  const old = await send(admin, { command: "wifi_scan" });
  assert.equal(old.status, 409, "an agent before 1.6.0 doesn't know the Wi-Fi commands");
  assert.match((await old.json()).error, /Update agent/);
  await checkin({ version: "1.6.0" });
  assert.equal((await send(owner, { command: "wifi_scan" })).status, 403, "owners can't");
  for (const [bad, why] of [[{ ssid: "" }, "no network"], [{ ssid: "x".repeat(33) }, "too long"], [{ ssid: "Net", psk: "short" }, "password too short"],
    [{ ssid: "Net\n", psk: "" }, "control character"], [{ ssid: "Net", psk: "p".repeat(64) }, "password too long"]])
    assert.equal((await send(admin, { command: "wifi_join", ...bad })).status, 400, why);
  assert.equal((await send(admin, { command: "wifi_join", ssid: "Café Wi-Fi", psk: "" })).status, 200, "an open network, and a name that isn't plain ASCII");
  await checkin({ version: "1.6.0" });   // hand that one over, so the next is the only one waiting

  const q = await send(admin, { command: "wifi_join", ssid: "PPI Lobby", psk: "correct horse", hidden: true });
  assert.equal(q.status, 200);
  const { id } = await q.json();
  assert.ok(id, "the page gets the command's id, to follow it");
  assert.equal(fake.T.device_commands.find((c) => c.id === id).payload.psk, "correct horse", "held only until the Pi's next check-in");
  const listed = JSON.stringify(await (await devApi(admin)).json());
  assert.ok(!listed.includes("correct horse") && !listed.includes("payload"), "never listed back, not even to 1Point");
  assert.ok(!JSON.stringify(fake.T.audit_log).includes("correct horse"), "the audit log names the network only");
  assert.ok(fake.T.audit_log.some((a) => a.action === "device wifi_join" && a.detail.ssid === "PPI Lobby"));

  const got = await (await checkin({ version: "1.6.0" })).json();
  assert.deepEqual(got.commands.find((c) => c.id === id), { id, command: "wifi_join", payload: { ssid: "PPI Lobby", psk: "correct horse", hidden: true } });
  assert.equal(fake.T.device_commands.find((c) => c.id === id).payload, null, "cleared as it's handed over");
  assert.deepEqual((await (await checkin({ version: "1.6.0" })).json()).commands, [], "delivered once");
  await checkin({ version: "1.6.0", results: [{ id, status: "failed", result: "Couldn't join PPI Lobby: wrong password. Still on Wired connection 1." }] });
  assert.equal(fake.T.device_commands.find((c) => c.id === id).status, "failed");

  const s = await (await send(admin, { command: "wifi_scan" })).json();
  const r = await (await checkin({ version: "1.6.0" })).json();
  assert.ok(r.commands.some((c) => c.id === s.id && c.command === "wifi_scan" && !("payload" in c)), "a scan carries no payload");
  const list = JSON.stringify({ networks: Array.from({ length: 40 }, (_, i) => ({ ssid: `Network number ${i}`, open: false, signal: 90 - i, current: false })), wired: true });
  assert.ok(list.length > 2000 && list.length < 4000);
  await checkin({ version: "1.6.0", results: [{ id: s.id, status: "done", result: list }] });
  assert.equal(fake.T.device_commands.find((c) => c.id === s.id).result, list, "a scan's list is kept whole, past the usual 500 characters");

  fake.T.device_commands.push({ id: 5998, device_id: dev.id, command: "wifi_join", payload: { ssid: "Old", psk: "old-password" }, status: "pending", result: "", created_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
  const late = await (await checkin({ version: "1.6.0" })).json();
  assert.ok(!late.commands.some((c) => c.id === 5998), "an hour-old join is never run");
  assert.deepEqual([fake.T.device_commands.find((c) => c.id === 5998).status, fake.T.device_commands.find((c) => c.id === 5998).payload], ["expired", null]);

  const sql = readFileSync(new URL("../supabase/13-tech.sql", import.meta.url), "utf8");
  for (const c of ["reboot", "reload", "screenshot", "update_agent", "update_pi", "wifi_scan", "wifi_join"]) assert.ok(sql.includes(`'${c}'`), `13 allows ${c}`);
  assert.ok(sql.includes("set status = 'sent', sent_at = v_now, payload = null"), "13 clears the payload as it hands it over");
  assert.ok(sql.includes("set status = 'expired', payload = null"), "13 clears it when a command expires");
});

test("layout: 1Point sets a screen's layout and restarts its Pi in one step; owners can't", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const owner = await login("leighann@barber.test", "owner-pass");
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  const sc = fake.T.screens.find((x) => x.key === "ppi-2s");
  const layout = (token, body) => devApi(token, { method: "POST", body: { action: "layout", screen_id: sc.id, ...body } });
  assert.equal((await layout(owner, { orientation: "portrait" })).status, 403);
  assert.equal((await layout(admin, { orientation: "sideways" })).status, 400);
  const before = fake.T.device_commands.filter((c) => c.device_id === dev.id && c.command === "reboot" && c.status === "pending").length;
  const r = await (await layout(admin, { orientation: "landscape-flipped", restart: true })).json();
  assert.deepEqual(r, { ok: true, restarted: true });
  assert.equal(sc.orientation, "landscape-flipped");
  assert.equal(fake.T.device_commands.filter((c) => c.device_id === dev.id && c.command === "reboot" && c.status === "pending").length, before + 1, "its Pi is told to restart");
  const cad = fake.T.screens.find((x) => x.key === "cadence-place");
  const n = await (await devApi(admin, { method: "POST", body: { action: "layout", screen_id: cad.id, orientation: "portrait-flipped", restart: true } })).json();
  assert.deepEqual(n, { ok: true, restarted: false }, "a Pi that hasn't enrolled can't be restarted; the layout is still saved");
  assert.equal(cad.orientation, "portrait-flipped");
  // put both back, and let the Pi collect its reboot, so later tests start clean
  Object.assign(sc, { orientation: "landscape" }); Object.assign(cad, { orientation: "portrait" });
  await checkin({ version: "1.6.0" });
});

test("Wi-Fi saved from the technician page: only after a Pi joined it, one tap for other Pis, never on cards", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const owner = await login("leighann@barber.test", "owner-pass");
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  const post = (token, body) => devApi(token, { method: "POST", body: { device_id: dev.id, ...body } });
  const net = { ssid: "Barber Lobby", psk: "lobby-pass-1", hidden: false };
  const joinAndReport = async (body, result) => {
    const { id } = await (await post(admin, { action: "command", command: "wifi_join", ...body })).json();
    const got = (await (await checkin({ version: "1.6.0" })).json()).commands.find((c) => c.id === id);
    await checkin({ version: "1.6.0", results: [{ id, status: result.startsWith("Joined") ? "done" : "failed", result }] });
    return got;
  };
  assert.equal((await post(admin, { action: "save_network", ...net })).status, 409, "nothing is saved before the Pi has joined it");
  await joinAndReport(net, "Couldn't join Barber Lobby: the password was refused. Still on OfficeNet.");
  assert.equal((await post(admin, { action: "save_network", ...net })).status, 409, "a failed join isn't enough");
  await joinAndReport(net, "Joined Barber Lobby; the directory site is reachable through it.");
  assert.equal((await post(owner, { action: "save_network", ...net })).status, 403, "owners can't");
  const saved = await post(admin, { action: "save_network", ...net });
  assert.equal(saved.status, 200); assert.deepEqual(await saved.json(), { ok: true, updated: false });
  const row = fake.T.wifi_networks.find((n) => n.ssid === "Barber Lobby");
  assert.deepEqual([row.label, row.psk, row.on_cards], ["Perimeter Park One", "lobby-pass-1", false], "labelled with the building, kept off cards");
  assert.ok(!JSON.stringify(fake.T.audit_log).includes("lobby-pass-1"), "the audit log names the network only");

  const listed = await (await networks(req("/api/networks", { token: admin }))).json();
  const l = listed.networks.find((n) => n.ssid === "Barber Lobby");
  assert.equal(l.on_cards, false); assert.equal(l.psk, undefined, "the list never carries passwords");

  const one = await joinAndReport({ ssid: "Barber Lobby", saved: true }, "Joined Barber Lobby; the directory site is reachable through it.");
  assert.deepEqual(one.payload, { ssid: "Barber Lobby", psk: "lobby-pass-1", hidden: false }, "a saved network joins with its stored password, which the phone never sent");
  assert.equal((await post(admin, { action: "command", command: "wifi_join", ssid: "Never Saved", saved: true })).status, 404);

  const prep = async () => {
    const { code } = await (await networks(req("/api/networks", { method: "POST", token: admin, body: { action: "code" } }))).json();
    return (await (await networks(req("/api/networks", { method: "POST", body: { action: "prepare", code } }))).json()).networks.map((n) => n.ssid);
  };
  assert.ok(!(await prep()).includes("Barber Lobby"), "a network saved from the field never goes on a card");
  await networks(req("/api/networks", { method: "POST", token: admin, body: { action: "save", id: row.id, label: row.label, ssid: row.ssid, hidden: false, on_cards: true } }));
  assert.ok((await prep()).includes("Barber Lobby"), "until the office puts it on cards in Pi setup");
  assert.equal(row.psk, "lobby-pass-1", "and moving it keeps its password");

  await joinAndReport({ ssid: "Barber Lobby", psk: "new-pass-2026" }, "Joined Barber Lobby; the directory site is reachable through it.");
  const upd = await (await post(admin, { action: "save_network", ssid: "Barber Lobby", psk: "new-pass-2026" })).json();
  assert.deepEqual(upd, { ok: true, updated: true });
  assert.equal(fake.T.wifi_networks.filter((n) => n.ssid === "Barber Lobby").length, 1, "one entry per network");
  assert.deepEqual([row.psk, row.on_cards], ["new-pass-2026", true], "a changed password is updated where it's saved, which stays as the office set it");
  const sql = readFileSync(new URL("../supabase/14-saved-wifi.sql", import.meta.url), "utf8");
  assert.ok(sql.includes("on_cards boolean not null default true"), "14: networks already saved stay on cards");
  fake.T.wifi_networks.splice(fake.T.wifi_networks.indexOf(row), 1);   // later tests count the saved networks
});

test("Save for other screens is done by the server when the Pi reports the join worked, so the phone can be closed", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  const post = (body) => devApi(admin, { method: "POST", body: { device_id: dev.id, ...body } });
  const queue = async (body) => (await (await post({ action: "command", command: "wifi_join", ...body })).json()).id;
  const hand = async (id) => (await (await checkin({ version: "1.8.1" })).json()).commands.find((c) => c.id === id);
  const report = (id, status, result) => checkin({ version: "1.8.1", results: [{ id, status, result }] });
  const cmd = (id) => fake.T.device_commands.find((c) => c.id === id);
  const consoleSees = async () => JSON.stringify(await (await devApi(admin)).json());
  const nets = fake.T.wifi_networks.length;

  // A wrong password, Save ticked: the Pi gets the network, never the save copy; nothing is saved; the result says so
  const bad = await queue({ ssid: "Lobby Six", psk: "wrong-pass-6", save: true });
  assert.deepEqual(cmd(bad).save, { ssid: "Lobby Six", psk: "wrong-pass-6", hidden: false }, "the save copy waits on the server");
  const got = await hand(bad);
  assert.ok(got.payload && !("save" in got), "the Pi receives the network to join, not the save copy");
  assert.equal(cmd(bad).payload, null, "the join's payload is still cleared at the handover");
  assert.ok(cmd(bad).save, "the save copy stays until the Pi's result");
  assert.ok(!(await consoleSees()).includes("wrong-pass-6"), "the console never sees the password while it waits");
  await report(bad, "failed", "Couldn't join Lobby Six: the password was refused. Still on OfficeNet.");
  assert.equal(cmd(bad).result, "Couldn't join Lobby Six: the password was refused. Still on OfficeNet. Nothing was saved.");
  assert.equal(cmd(bad).save, null);
  assert.equal(fake.T.wifi_networks.length, nets, "a failed join saves nothing");

  // The right password, Save ticked, and nobody calls save_network afterwards (the phone was locked): saved anyway
  const good = await queue({ ssid: "Lobby Six", psk: "right-pass-6", save: true });
  await hand(good);
  const rest = fake.restCalls.length, calls = fake.rpcCalls.length;
  await report(good, "done", "Joined Lobby Six; the directory site is reachable through it.");
  assert.deepEqual(fake.rpcCalls.slice(calls), ["agent_checkin"], "the save rides on the Pi's check-in");
  assert.equal(fake.restCalls.length - rest, 0, "still one trip to the database per check-in");
  const row = fake.T.wifi_networks.find((n) => n.ssid === "Lobby Six");
  assert.deepEqual([row.label, row.psk, row.on_cards], ["Perimeter Park One", "right-pass-6", false], "labelled with the building, kept off cards");
  assert.equal(cmd(good).result, "Joined Lobby Six; the directory site is reachable through it. Saved for other screens: other Pis can join Lobby Six with one tap.");
  assert.equal(cmd(good).save, null, "the save copy is gone once it's saved");
  const recent = await consoleSees();
  assert.ok(recent.includes("Saved for other screens: other Pis can join Lobby Six"), "Recent actions shows it was saved");
  assert.ok(!recent.includes("right-pass-6"), "and never the password");
  assert.ok(!JSON.stringify(fake.T.audit_log).includes("right-pass-6"), "the audit log names the network only");
  assert.ok(fake.T.audit_log.some((a) => a.action === "save wifi from field" && a.detail.ssid === "Lobby Six" && a.detail.serial === PPI2S_SERIAL));

  // Joined again with a new password after the office put it on cards: the one entry is updated and stays on cards
  row.on_cards = true;
  const again = await queue({ ssid: "Lobby Six", psk: "newer-pass-6", save: true });
  await hand(again);
  await report(again, "done", "Joined Lobby Six; the directory site is reachable through it.");
  assert.equal(fake.T.wifi_networks.filter((n) => n.ssid === "Lobby Six").length, 1, "one entry per network");
  assert.deepEqual([row.psk, row.on_cards], ["newer-pass-6", true]);
  assert.match(cmd(again).result, / The saved password is updated: other Pis can join Lobby Six with one tap\.$/);

  // A join with a saved network, or without Save ticked, carries no save copy and saves nothing
  const one = await queue({ ssid: "Lobby Six", saved: true, save: true });
  assert.equal(cmd(one).save, null, "a saved network is already saved");
  const plain = await queue({ ssid: "Lobby Plain", psk: "plain-pass-6" });
  assert.equal(cmd(plain).save, null);
  await hand(plain);
  await report(one, "done", "Joined Lobby Six; the directory site is reachable through it.");
  await report(plain, "done", "Joined Lobby Plain; the directory site is reachable through it.");
  assert.equal(cmd(plain).result, "Joined Lobby Plain; the directory site is reachable through it.", "no note without Save");
  assert.ok(!fake.T.wifi_networks.some((n) => n.ssid === "Lobby Plain"));

  // A join the Pi never picks up expires after an hour, and its save copy with it
  const lost = await queue({ ssid: "Lobby Lost", psk: "lost-pass-66", save: true });
  cmd(lost).created_at = new Date(Date.now() - 2 * 3600_000).toISOString();
  await checkin({ version: "1.8.1" });
  assert.deepEqual([cmd(lost).status, cmd(lost).save, cmd(lost).payload], ["expired", null, null]);
  assert.ok(!fake.T.wifi_networks.some((n) => n.ssid === "Lobby Lost"));

  // 20-save-wifi.sql says the same things the fake does
  const sql = readFileSync(new URL("../supabase/20-save-wifi.sql", import.meta.url), "utf8");
  for (const s of ["Saved for other screens: other Pis can join %s with one tap.", "The saved password is updated: other Pis can join %s with one tap.",
                   "' Nothing was saved.'", "save    = null", "payload = null, save = null", "'save wifi from field'", "'update wifi from field'"])
    assert.ok(sql.includes(s), `20: ${s}`);
  fake.T.wifi_networks.splice(fake.T.wifi_networks.indexOf(row), 1);   // later tests count the saved networks
});

test("the technician page sends Save with the join and no longer saves from the phone", async () => {
  const js = readFileSync(new URL("../public/tech.js", import.meta.url), "utf8");
  assert.ok(/command: "wifi_join", ssid, psk, hidden, \.\.\.\(keep \? \{ save: true \} : \{\}\)/.test(js), "Save ticked goes with the join");
  assert.ok(!js.includes('action: "save_network"'), "the page never saves after the result itself");
  assert.ok(!js.includes("Keep this page open"), "nor asks to be kept open");
});

test("remove: a Pi under New devices can be removed by 1Point; an assigned one can't, and a running one comes back", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const owner = await login("leighann@barber.test", "owner-pass");
  const serial = "100000005e3713aa", key = "stray-key-".padEnd(43, "x");
  await agent(req("/api/agent", { method: "POST", token: key, body: { serial, version: "1.6.0", health: {} } }));
  const stray = fake.T.devices.find((x) => x.serial === serial);
  assert.ok(stray && !stray.screen_id, "a Pi nobody registered waits under New devices");
  const rm = (token, id) => devApi(token, { method: "POST", body: { action: "remove", device_id: id } });
  assert.equal((await rm(owner, stray.id)).status, 403);
  const assigned = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  assert.equal((await rm(admin, assigned.id)).status, 409, "a Pi on a screen must be unassigned first");
  assert.equal((await rm(admin, stray.id)).status, 200);
  assert.ok(!fake.T.devices.some((x) => x.serial === serial), "gone from the list");
  assert.ok(fake.T.audit_log.some((a) => a.action === "remove device" && a.detail.serial === serial));
  await agent(req("/api/agent", { method: "POST", token: key, body: { serial, version: "1.6.0", health: {} } }));
  const back = fake.T.devices.find((x) => x.serial === serial);
  assert.ok(back && !back.screen_id, "still running: it enrolls again on its next check-in");
  fake.T.devices.splice(fake.T.devices.indexOf(back), 1);
});

test("a second logo: the owner's or manager's, at the bottom, or swapped to the top", async () => {
  const lm = fake.T.properties.find((x) => x.name === "The Landmark Center");
  const shape = async () => (await (await screen(req("/api/screen?screen=landmark-center&view=1"))).json());
  let d = await shape();
  assert.deepEqual([d.companyLogo, d.logoSwap], ["", false], "none until one is uploaded");
  Object.assign(lm, { logo: "data:image/png;base64,QkxE", company_logo: "data:image/png;base64,QkFS", logo_swap: true, updated_at: new Date().toISOString() });
  d = await shape();
  assert.deepEqual([d.logo, d.companyLogo, d.logoSwap], ["data:image/png;base64,QkxE", "data:image/png;base64,QkFS", true]);
  const sql = readFileSync(new URL("../supabase/15-logos.sql", import.meta.url), "utf8");
  assert.ok(sql.includes("company_logo text not null default ''") && sql.includes("logo_swap boolean not null default false"));
  Object.assign(lm, { logo: "", company_logo: "", logo_swap: false, updated_at: new Date().toISOString() });
});

test("remote support: 1Point only, agent 1.8.0 or newer, and in 16-remote.sql", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const owner = await login("leighann@barber.test", "owner-pass");
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  const send = (token, command) => devApi(token, { method: "POST", body: { action: "command", device_id: dev.id, command } });
  await checkin({ version: "1.7.0" });
  const old = await send(admin, "remote_on");
  assert.equal(old.status, 409, "an agent before 1.8.0 doesn't know it");
  assert.match((await old.json()).error, /Update agent/);
  await checkin({ version: "1.8.0" });
  assert.equal((await send(owner, "remote_on")).status, 403, "owners can't");
  for (const c of ["remote_on", "remote_off"]) assert.equal((await send(admin, c)).status, 200, c);
  const got = (await (await checkin({ version: "1.8.0" })).json()).commands.map((c) => c.command);
  assert.deepEqual(got.filter((c) => c.startsWith("remote_")), ["remote_on", "remote_off"]);
  const sql = readFileSync(new URL("../supabase/16-remote.sql", import.meta.url), "utf8");
  for (const c of ["reboot", "update_pi", "wifi_scan", "wifi_join", "remote_on", "remote_off"]) assert.ok(sql.includes(`'${c}'`), `16 allows ${c}`);
});

test("commands older than an hour are dropped, not run late", async () => {
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  fake.T.device_commands.push({ id: 999, device_id: dev.id, command: "reboot", status: "pending", result: "", created_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
  const r = await (await checkin({})).json();
  assert.ok(!r.commands.some((c) => c.id === 999));
  assert.equal(fake.T.device_commands.find((c) => c.id === 999).status, "expired");
});

test("Pi health is 1Point-only: owner users and editors are refused everything", async () => {
  const owner = await login("leighann@barber.test", "owner-pass");
  const editor = await login("editor@barber.test", "editor-pass");
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  for (const t of [owner, editor]) {
    assert.equal((await devApi(t)).status, 403);
    assert.equal((await devApi(t, { qs: "?summary=1" })).status, 403);
    assert.equal((await devApi(t, { qs: `?screenshot=${dev.id}` })).status, 403);
    assert.equal((await devApi(t, { method: "POST", body: { action: "command", device_id: dev.id, command: "reload" } })).status, 403);
    assert.equal((await devApi(t, { method: "POST", body: { action: "identify", screen_id: dev.screen_id } })).status, 403);
  }
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const list = (await (await devApi(admin)).json()).devices;
  assert.ok(list.length >= 16);
  assert.ok(!("key_hash" in list[0]), "keys never leave the server");
});

test("every check-in adds to the Pi's daily summary", async () => {
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  const before = fake.T.device_daily.find((r) => r.device_id === dev.id && r.day === centralDay())?.checkins || 0;
  await checkin({ health: { temp_c: 61.5, under_voltage_now: true, browser_running: false } });
  await checkin({ health: { temp_c: 58, under_voltage_now: false, browser_running: true } });
  const row = fake.T.device_daily.find((r) => r.device_id === dev.id && r.day === centralDay());
  assert.equal(row.checkins, before + 2);
  assert.ok(row.power_dips >= 1); assert.ok(row.browser_down >= 1);
  assert.ok(row.max_temp_c >= 61.5, "keeps the day's peak");
  assert.equal(fake.T.device_daily.filter((r) => r.device_id === dev.id && r.day === centralDay()).length, 1, "one row per day");
});

test("uptime math: full days, today so far, and new Pis aren't penalized for days before they existed", () => {
  // These rows have no online_s: history from before round 2, counted a minute per check-in
  const now = Date.parse("2026-09-24T17:00:00Z"); // noon Central -> 720 minutes into today
  const d = (day, checkins, extra = {}) => ({ device_id: "A", day, checkins, power_dips: 0, browser_down: 0, max_temp_c: 55, ...extra });
  const daily = [d("2026-09-22", 1440), d("2026-09-23", 720, { power_dips: 3, max_temp_c: 71 }), d("2026-09-24", 720)];
  const devices = [{ id: "A", serial: "10000000aaaaaaaa", screen_id: "S", status: "active", last_seen: new Date(now - 60000).toISOString(), last_health: { temp_c: 50 } },
                   { id: "B", serial: "10000000bbbbbbbb", screen_id: null, status: "active", last_seen: null, last_health: {} }];
  const r = computeSummary({ devices, daily, screens: [{ id: "S", name: "Lobby", key: "lobby", directory_id: "D" }], dirs: [{ id: "D", property_id: "P" }], props: [{ id: "P", name: "Tower", org_id: "O" }], orgs: [{ id: "O", name: "Barber Companies" }], now });
  const a = r.devices.find((x) => x.id === "A");
  assert.equal(a.uptime.d1, 100, "720 of 720 minutes today");
  assert.equal(a.uptime.d7, Math.round((1440 + 720 + 720) / (1440 + 1440 + 720) * 1000) / 10, "only counted from its first day");
  assert.equal(a.dips.d7, 3); assert.equal(a.max_temp_7d, 71);
  assert.deepEqual(a.problems, ["power dips this week"]);
  assert.equal(a.account, "Barber Companies"); assert.equal(a.building, "Tower");
  const b = r.devices.find((x) => x.id === "B");
  assert.equal(b.uptime.d30, null, "no history yet: no uptime rather than 0%");
  // A Pi installed at 11:50 Central today with 10 check-ins since: ~100%, not 10 out of 720 minutes
  const c = computeSummary({ devices: [{ id: "C", serial: "10000000cccccccc", screen_id: null, status: "active", last_seen: new Date(now).toISOString(), last_health: {} }],
    daily: [{ device_id: "C", day: "2026-09-24", checkins: 10, power_dips: 0, browser_down: 0, max_temp_c: 50, first_at: "2026-09-24T16:50:00Z" }], screens: [], dirs: [], props: [], orgs: [], now });
  assert.equal(c.devices[0].uptime.d1, 100, "counted from its first check-in");
  assert.equal(r.fleet.never, 1); assert.equal(r.fleet.online, 1);
  // Round 2 rows: credited seconds, not check-ins
  const e = computeSummary({ devices: [{ id: "E", serial: "10000000eeeeeeee", screen_id: null, status: "active", last_seen: new Date(now).toISOString(), last_health: {} }],
    daily: [{ device_id: "E", day: "2026-09-23", checkins: 1400, online_s: 1440 * 60, power_dips: 0, browser_down: 0, max_temp_c: 50, first_at: "2026-09-23T05:00:00Z" },
            { device_id: "E", day: "2026-09-24", checkins: 700, online_s: 360 * 60, power_dips: 0, browser_down: 0, max_temp_c: 50 }], screens: [], dirs: [], props: [], orgs: [], now });
  assert.equal(e.devices[0].uptime.d1, 50, "360 of 720 minutes today, whatever the check-in count");
  assert.equal(e.devices[0].uptime.d7, Math.round((1440 + 360) / (1440 + 720) * 1000) / 10);
});

test("the summary endpoint returns every Pi for 1Point", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const r = await (await devApi(admin, { qs: "?summary=1" })).json();
  assert.ok(r.devices.length >= 16);
  const p = r.devices.find((x) => x.serial === PPI2S_SERIAL);
  assert.equal(p.screen.key, "ppi-2s"); assert.equal(p.account, "Barber Companies");
  assert.ok("d1" in p.uptime && "d30" in p.uptime);
  const row = fake.T.device_daily.find((x) => x.device_id === p.id && x.day === centralDay());
  assert.ok(row && "online_s" in row, "the summary reads credited time");
});

// ── Uptime counting (round 2): time since the previous check-in, up to 3 minutes ──
const pi = (serial) => (at, key = "u".repeat(43)) => { fake.setClock(at); return agent(new Request(SITE + "/api/agent", { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify({ serial, health: {} }) })); };
const dailyOf = (serial) => { const d = fake.T.devices.find((x) => x.serial === serial); return fake.T.device_daily.filter((r) => r.device_id === d.id); };

test("each check-in credits the time since the previous one, up to 3 minutes", async () => {
  const at = pi("10000000c0ffee01"), t0 = Date.parse("2026-09-24T15:00:00Z");
  try {
    await at(t0);                                   // first contact: counted, nothing credited
    await at(t0 + 50_000);                          // 50 s later
    await at(t0 + 50_000 + 180_000);                // exactly 3 minutes: still up
    await at(t0 + 50_000 + 180_000 + 181_000);      // 3 min 1 s: an outage, nothing credited
    await at(t0 + 50_000 + 180_000 + 181_000 + 61_000);
  } finally { fake.setClock(null); }
  const [row] = dailyOf("10000000c0ffee01");
  assert.equal(row.checkins, 5);
  assert.equal(row.online_s, 50 + 180 + 0 + 61);
  assert.deepEqual(fake.deviceCredit(null, "2026-09-24T15:00:00Z"), [0, 0]);
  assert.deepEqual(fake.deviceCredit("2026-09-24T15:00:10Z", "2026-09-24T15:00:00Z"), [0, 0], "a clock that went backwards credits nothing");
});

test("a gap across midnight (Central) is split between the two days", async () => {
  const at = pi("10000000c0ffee02");
  try {
    await at("2026-09-25T04:58:30Z");               // 23:58:30 Central
    await at("2026-09-25T04:59:20Z");               // 23:59:20: 50 s to the 24th
    await at("2026-09-25T05:00:30Z");               // 00:00:30: 40 s to the 24th, 30 s to the 25th
  } finally { fake.setClock(null); }
  const rows = dailyOf("10000000c0ffee02");
  assert.equal(rows.find((r) => r.day === "2026-09-24").online_s, 90);
  assert.equal(rows.find((r) => r.day === "2026-09-25").online_s, 30);
  assert.deepEqual(fake.deviceCredit("2026-11-01T04:59:00Z", "2026-11-01T05:01:00Z"), [60, 60], "the night the clocks change");
});

test("a healthy Pi checking in every 61 seconds reads 100%; an outage costs its length plus at most a minute", async () => {
  const serial = "10000000c0ffee03", at = pi(serial), start = Date.parse("2026-09-23T05:00:00Z"); // midnight Central
  const sixAm = start + 6 * 3600_000;
  try {
    for (let t = start, i = 0; t <= sixAm; t += 61_000 + ((i++ % 5) - 2) * 700) await at(t);  // 59.6 to 62.4 s apart
  } finally { fake.setClock(null); }
  const summary = (daily, nowMs) => computeSummary({ devices: [{ ...fake.T.devices.find((x) => x.id === daily[0].device_id), last_seen: new Date(nowMs).toISOString() }], daily, screens: [], dirs: [], props: [], orgs: [], now: nowMs }).devices[0];
  const day = dailyOf(serial);
  assert.ok(day[0].checkins < 360, `drifting Pi made ${day[0].checkins} check-ins in 360 minutes`);
  assert.ok(day[0].checkins / 360 < 0.99, "the old count would have shown it under 99%");
  assert.ok(summary(day, sixAm).uptime.d1 >= 99.9, `uptime ${summary(day, sixAm).uptime.d1}%`);
  // The same six hours with a 10-minute gap from 02:00
  const serial2 = "10000000c0ffee04", at2 = pi(serial2);
  try {
    for (let t = start; t <= sixAm; t += 60_000) if (t < start + 2 * 3600_000 || t >= start + 2 * 3600_000 + 10 * 60_000) await at2(t);
  } finally { fake.setClock(null); }
  // Last check-in 01:59, next 02:10: the whole 11-minute gap is uncredited, so a 10-minute outage costs 11 minutes.
  // Outages are reported slightly long rather than hidden.
  const up = summary(dailyOf(serial2), sixAm).uptime.d1;
  assert.equal(up, Math.round((349 / 360) * 1000) / 10, `uptime ${up}%`);
});

test("identify flashes a screen; 1Point can assign a new Pi and reset keys", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const cad = fake.T.screens.find((x) => x.key === "cadence-place");
  await devApi(admin, { method: "POST", body: { action: "identify", screen_id: cad.id } });
  const shown = await (await screen(req("/api/screen?key=cadence-place"))).json();
  assert.ok(Date.parse(shown.identifyUntil) > Date.now());
  const newbie = fake.T.devices.find((x) => x.serial === "10000000ffff0001");
  const old = fake.T.devices.find((x) => x.screen_id === cad.id);
  assert.equal((await devApi(admin, { method: "POST", body: { action: "assign", device_id: newbie.id, screen_id: cad.id } })).status, 200);
  assert.equal(newbie.screen_id, cad.id);
  assert.equal(old.screen_id, null, "one Pi per screen: the old one is unassigned");
  const newKey = (s) => agent(new Request(SITE + "/api/agent", { method: "POST", headers: { Authorization: `Bearer ${s.repeat(43)}` }, body: JSON.stringify({ serial: "10000000ffff0001", screenshot: "data:image/jpeg;base64,/9j/4AAQ" }) }));
  assert.equal((await newKey("n")).status, 200);
  assert.equal(newbie.screenshot, "data:image/jpeg;base64,/9j/4AAQ", "screenshots are kept once it's assigned");
  await devApi(admin, { method: "POST", body: { action: "reset_key", device_id: newbie.id } });
  assert.equal(newbie.key_hash, null, "key cleared");
  assert.ok(Date.parse(newbie.enroll_until) > Date.now() + 23.9 * 3600_000, "reset opens a 24-hour window");
  await devApi(admin, { method: "POST", body: { action: "close_enrollment", device_id: newbie.id } });
  assert.equal((await newKey("m")).status, 403, "closed again: refused");
  await devApi(admin, { method: "POST", body: { action: "open_enrollment", device_id: newbie.id } });
  assert.equal((await newKey("m")).status, 200, "the reflashed Pi enrolls with its new key");
  assert.equal((await newKey("n")).status, 401, "and the old key no longer works");
  await devApi(admin, { method: "POST", body: { action: "assign", device_id: newbie.id, screen_id: null } });
  assert.equal(newbie.screenshot, "", "unassigning clears its screenshot");
  assert.equal(newbie.screenshot_at, null);
});

// ── Screen hardware (serials, MACs, IPs) is server-only ──
test("nobody reads screens.hardware from the database; 1Point gets it through the server", async () => {
  const owner = await login("leighann@barber.test", "owner-pass");
  const editor = await login("editor@barber.test", "editor-pass");
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const rest = (token, q) => fake.handle(new Request(`${SB}/rest/v1/screens?${q}`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${token}` } }));
  const cols = readFileSync(new URL("../public/console.js", import.meta.url), "utf8").match(/SCREEN_COLS = "([^"]+)"/)[1];
  for (const t of [owner, editor, admin]) {
    assert.equal((await rest(t, "select=*")).status, 403, "select=* is refused");
    assert.equal((await rest(t, "select=id,hardware")).status, 403, "hardware is refused");
    const r = await rest(t, `select=${cols}`);
    assert.equal(r.status, 200, "the console's column list works");
    const rows = await r.json();
    assert.ok(rows.length && rows.every((x) => !("hardware" in x)));
  }
  const ppi2s = fake.T.screens.find((x) => x.key === "ppi-2s");
  for (const t of [owner, editor]) assert.equal((await devApi(t, { qs: `?hardware=${ppi2s.id}` })).status, 403);
  const hw = await (await devApi(admin, { qs: `?hardware=${ppi2s.id}` })).json();
  assert.equal(hw.hardware.serial, PPI2S_SERIAL);
  assert.equal(hw.hardware.yodeck_id, "194292");
  assert.equal(ppi2s.name, "TBC - PPI - 2 S - 194292", "the name matches its Yodeck ID");
  const edit = readFileSync(new URL("../public/edit.js", import.meta.url), "utf8").match(/screens\?directory_id=eq\.\$\{dir\.id\}&select=([\w,]+)/)[1];
  const readable = [...cols.split(","), "sizes"];                           // sizes: granted in 18-sizes.sql, read by the editor
  assert.ok(edit.split(",").every((c) => readable.includes(c)), "the editor asks only for readable columns");
  // Every "grant select (...) on public.screens to authenticated" in the numbered SQL files, in order: 06, 18, 21...
  const dir = new URL("../supabase/", import.meta.url);
  const granted = readdirSync(dir).filter((f) => /^\d\d-.*\.sql$/.test(f)).sort()
    .flatMap((f) => [...readFileSync(new URL(f, dir), "utf8").matchAll(/grant select \(([^)]+)\)\s+on public\.screens to authenticated/g)])
    .flatMap((m) => m[1].split(",").map((c) => c.trim()));
  assert.deepEqual([...new Set(granted)].sort(), [...readable].sort(), "the SQL grants exactly the console's columns plus sizes");
  assert.ok(!granted.includes("hardware"));
});

test("a screen marked as having no HDMI-CEC isn't flagged for its TV; everything else still is", async () => {
  const owner = await login("leighann@barber.test", "owner-pass");
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const rest = (token, q, init = {}) => fake.handle(new Request(`${SB}/rest/v1/screens?${q}`, { ...init, headers: { apikey: ANON_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json", Prefer: "return=minimal" } }));
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  const sc = fake.T.screens.find((x) => x.id === dev.screen_id);
  const saved = { last_seen: dev.last_seen, last_health: dev.last_health };
  Object.assign(dev, { last_seen: new Date().toISOString(), last_health: { tv: "not-answering", temp_c: 50 } });
  const row = async () => (await (await devApi(admin, { qs: "?summary=1" })).json()).devices.find((d) => d.id === dev.id);

  const before = (await row()).problems;
  assert.ok(before.includes("TV not answering"), "a display that doesn't answer is flagged by default");
  assert.equal(sc.no_cec, false, "every screen starts as before");

  assert.equal((await rest(owner, `id=eq.${sc.id}`, { method: "PATCH", body: JSON.stringify({ no_cec: true }) })).status >= 400 || !sc.no_cec, true, "owners can't set it");
  assert.equal(sc.no_cec, false);
  const r = await rest(admin, `id=eq.${sc.id}`, { method: "PATCH", body: JSON.stringify({ no_cec: true }) });
  assert.ok(r.status < 300 && sc.no_cec === true, "1Point sets it in Screen settings");
  const read = await (await rest(owner, `select=id,no_cec&id=eq.${sc.id}`)).json();
  assert.deepEqual(read, [{ id: sc.id, no_cec: true }], "signed-in users can read it, like the other screen settings");

  let h = await row();
  assert.ok(!h.problems.some((p) => /^TV/.test(p)), "no TV problem for a display without HDMI-CEC");
  assert.deepEqual(h.problems, before.filter((p) => p !== "TV not answering"), "only the TV problem goes");
  assert.equal(h.no_cec, true); assert.equal(h.screen.no_cec, true);
  dev.last_health = { tv: "not-answering", under_voltage_now: true, temp_c: 85 };
  h = await row();
  assert.ok(h.problems.includes("power low now") && h.problems.includes("hot") && !h.problems.some((p) => /^TV/.test(p)), "every other check still counts");

  const js = (f) => readFileSync(new URL(`../public/${f}`, import.meta.url), "utf8");
  assert.ok(js("console.js").includes('no_cec: $("s-nocec").checked'), "the console's Screen settings save it");
  assert.ok(js("console-devices.js").includes("s?.no_cec ?"), "the Pi panel says so instead of a warning");
  assert.ok(/screens\?select=[\w,]*no_cec/.test(js("tech.js")) && js("tech.js").includes("!s.no_cec && h.tv"), "the technician page doesn't ask for the TV's CEC setting");
  const sql = readFileSync(new URL("../supabase/21-no-cec.sql", import.meta.url), "utf8");
  assert.ok(sql.includes("no_cec boolean not null default false") && sql.includes("grant select (no_cec) on public.screens to authenticated"));

  Object.assign(sc, { no_cec: false }); Object.assign(dev, saved);
});

test("alerts email once when a Pi goes offline, and once when it's back", async () => {
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  const sent = [];
  const send = async (lines) => { sent.push(...lines); return true; };
  dev.last_seen = new Date(Date.now() - 30 * 60000).toISOString();
  dev.last_health = { temp_c: 50, under_voltage_now: true };
  await runAlerts({ send });
  assert.ok(sent.some((l) => /went offline/.test(l.text) && l.problem));
  assert.ok(sent.some((l) => /under-voltage/.test(l.text)));
  sent.length = 0;
  await runAlerts({ send });
  assert.equal(sent.length, 0, "not repeated every 10 minutes");
  await checkin({ health: { temp_c: 50, under_voltage_now: false } });
  await runAlerts({ send });
  assert.ok(sent.some((l) => /back online/.test(l.text) && !l.problem));
  assert.ok(sent.some((l) => /power is normal/.test(l.text)));
  assert.deepEqual(evaluate({ last_seen: null, last_health: {} }), { offline: false, power: false, hot: false }, "never-seen Pis aren't 'offline'");
});

test("a failed alert email is retried on the next run, and state is saved only once it goes out", async () => {
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  const before = JSON.stringify(dev.alert_state);
  dev.last_health = { temp_c: 85 };
  const tries = [];
  let r = await runAlerts({ send: async (lines) => { tries.push(lines); return false; } });
  assert.equal(r.sent, false); assert.equal(JSON.stringify(dev.alert_state), before, "not saved after a failed send");
  const log = console.log; console.log = () => {};
  try { r = await runAlerts({ send: async () => { throw new Error("Resend is down"); } }); } finally { console.log = log; }
  assert.equal(r.sent, false); assert.equal(JSON.stringify(dev.alert_state), before, "not saved after an error either");
  const sent = [];
  r = await runAlerts({ send: async (lines) => { sent.push(...lines); return true; } });
  assert.ok(sent.some((l) => /running hot at 85/.test(l.text)), "retried and delivered");
  assert.equal(dev.alert_state.hot, true, "saved once delivered");
  sent.length = 0;
  await runAlerts({ send: async (lines) => { sent.push(...lines); return true; } });
  assert.equal(sent.length, 0, "and not sent again");
  dev.last_health = { temp_c: 50 };
  await runAlerts({ send: async () => true });
});

test("problems that already exist are emailed once when the email settings are first added", async () => {
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  dev.last_health = { temp_c: 50, under_voltage_now: true };
  const saved = { ...process.env };
  for (const k of ["RESEND_API_KEY", "ALERT_EMAIL_TO", "ALERT_EMAIL_FROM"]) delete process.env[k];
  const log = console.log; console.log = () => {};
  try {
    const r1 = await runAlerts(), r2 = await runAlerts();         // the real sender, with no settings: logs only
    assert.equal(r1.sent, false); assert.equal(r2.sent, false);
    assert.ok(r2.lines.some((l) => /under-voltage/.test(l.text)), "still pending, not forgotten");
    assert.ok(!dev.alert_state.power, "nothing saved while email isn't set up");
  } finally { console.log = log; Object.assign(process.env, saved); }
  // The settings are added: the real sender posts to Resend
  Object.assign(process.env, { RESEND_API_KEY: "re_test", ALERT_EMAIL_TO: "ops@1pointusa.com", ALERT_EMAIL_FROM: "Directory <alerts@1pointusa.com>" });
  const realFetch = globalThis.fetch, posted = [];
  globalThis.fetch = async (url, init) => (String(url).startsWith("https://api.resend.com") ? (posted.push(JSON.parse(init.body)), new Response("{}", { status: 200 })) : realFetch(url, init));
  try {
    await runAlerts(); await runAlerts();
  } finally {
    globalThis.fetch = realFetch;
    for (const k of ["RESEND_API_KEY", "ALERT_EMAIL_TO", "ALERT_EMAIL_FROM"]) delete process.env[k];
  }
  assert.equal(posted.length, 1, "one email, not one per run");
  assert.match(posted[0].html, /under-voltage/);
  assert.deepEqual(posted[0].to, ["ops@1pointusa.com"]);
  assert.equal(dev.alert_state.power, true);
});

// ── Wi-Fi networks and prepare codes (generic prepared cards) ──
const netApi = (token, { method = "GET", body } = {}) => networks(req("/api/networks", { method, token, body }));
test("saved Wi-Fi is 1Point-only, and passwords never come back to the console", async () => {
  const owner = await login("leighann@barber.test", "owner-pass");
  const editor = await login("editor@barber.test", "editor-pass");
  const admin = await login("scot@1pointusa.com", "admin-pass");
  for (const t of [owner, editor]) {
    assert.equal((await netApi(t)).status, 403);
    assert.equal((await netApi(t, { method: "POST", body: { action: "save", ssid: "X", psk: "password1" } })).status, 403);
    assert.equal((await netApi(t, { method: "POST", body: { action: "code" } })).status, 403);
  }
  assert.equal((await netApi(null)).status, 401);
  const save = (body) => netApi(admin, { method: "POST", body: { action: "save", ...body } });
  assert.equal((await save({ label: "Perimeter Park One", ssid: "PPI-Lobby", psk: "correct horse" })).status, 200);
  assert.equal((await save({ label: "1Point office", ssid: "1Point-Guest", psk: "" })).status, 200, "an open network");
  assert.equal((await save({ ssid: "Short", psk: "1234567" })).status, 400, "WPA passwords are at least 8 characters");
  assert.equal((await save({ ssid: "x".repeat(33), psk: "password1" })).status, 400, "network names are at most 32 bytes");
  const list = (await (await netApi(admin)).json()).networks;
  assert.equal(list.length, 2);
  assert.ok(list.every((n) => !("psk" in n)), "no passwords in the list");
  const ppi = list.find((n) => n.ssid === "PPI-Lobby");
  assert.equal(ppi.has_password, true); assert.equal(list.find((n) => n.ssid === "1Point-Guest").has_password, false);
  assert.equal((await save({ id: ppi.id, label: "Perimeter Park One", ssid: "PPI-Lobby", hidden: true })).status, 200);
  assert.equal(fake.T.wifi_networks.find((n) => n.id === ppi.id).psk, "correct horse", "editing without a password keeps the saved one");
});

test("a prepare code downloads the networks once, within the hour", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const r = await (await netApi(admin, { method: "POST", body: { action: "code" } })).json();
  assert.match(r.code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/, "reads cleanly off a screen");
  assert.ok(!fake.T.prepare_codes.some((c) => JSON.stringify(c).includes(normalCode(r.code))), "only a hash is stored");
  const prep = (code) => networks(req("/api/networks", { method: "POST", body: { action: "prepare", code } }));
  assert.equal((await prep("ZZZZ-ZZZZ")).status, 403, "a wrong code");
  const ok = await prep(r.code.toLowerCase().replace("-", " "));
  assert.equal(ok.status, 200, "case and spacing don't matter");
  const nets = (await ok.json()).networks;
  assert.deepEqual(nets.map((n) => [n.ssid, n.psk, n.hidden]), [["1Point-Guest", "", false], ["PPI-Lobby", "correct horse", true]]);
  assert.equal((await prep(r.code)).status, 403, "works once");
  const late = await (await netApi(admin, { method: "POST", body: { action: "code" } })).json();
  fake.T.prepare_codes.at(-1).expires_at = new Date(Date.now() - 1000).toISOString();
  assert.equal((await prep(late.code)).status, 403, "expired after an hour");
  const del = fake.T.wifi_networks.find((n) => n.ssid === "1Point-Guest");
  await netApi(admin, { method: "POST", body: { action: "delete", id: del.id } });
  assert.equal(fake.T.wifi_networks.length, 1);
});

// ── Alert email through the company mail server (SMTP) ──
const mail = (port, extra = {}) => ({ host: "localhost", port, user: "alerts@1pointusa.com", pass: "secret", from: "Lobby Directory <alerts@1pointusa.com>",
  to: ["ops@1pointusa.com", "tech@1pointusa.com"], subject: "Directory screens: 1 problem", html: "<p>⚠️ PPI 2 South is offline</p>", tlsOptions: { ca: CERT }, timeoutMs: 5000, ...extra });
const decoded = (m) => Buffer.from(m.data.split("\n\n").slice(1).join("").replace(/\s/g, ""), "base64").toString();

test("mail goes out through an encrypted-from-the-start server (port 465 style)", async () => {
  const srv = await fakeSmtp({ implicit: true });
  try {
    assert.equal(await sendMail(mail(srv.port, { secure: true })), true);
    const [m] = srv.got.messages;
    assert.equal(m.from, "alerts@1pointusa.com"); assert.deepEqual(m.to, ["ops@1pointusa.com", "tech@1pointusa.com"]);
    assert.match(m.data, /^From: Lobby Directory <alerts@1pointusa.com>$/m); assert.match(m.data, /^Subject: Directory screens: 1 problem$/m);
    assert.match(decoded(m), /PPI 2 South is offline/);
    assert.deepEqual(srv.got.auth, [{ user: "alerts@1pointusa.com", pass: "secret", secure: true }]);
  } finally { srv.close(); }
});

test("mail goes out through STARTTLS (port 587 style), signing in only once it's encrypted", async () => {
  const srv = await fakeSmtp({ starttls: true, plainAuth: false });
  try {
    assert.equal(await sendMail(mail(srv.port)), true);
    assert.equal(srv.got.messages.length, 1);
    assert.ok(srv.got.auth.length === 1 && srv.got.auth[0].secure, "the password went over the encrypted connection");
    assert.ok(!srv.got.commands.some((c) => /^AUTH/.test(c.line) && !c.secure), "never before encryption");
  } finally { srv.close(); }
});

test("a server that offers no encryption never gets the password", async () => {
  const srv = await fakeSmtp({ starttls: false });
  try {
    await assert.rejects(sendMail(mail(srv.port)), /doesn't offer encryption/);
    assert.equal(srv.got.auth.length, 0); assert.equal(srv.got.messages.length, 0);
  } finally { srv.close(); }
});

test("alerts use the mail server when it's set up; a wrong password means not sent (and retried next run)", async () => {
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  const srv = await fakeSmtp({ starttls: true, password: "right" });
  const saved = { ...process.env };
  Object.assign(process.env, { SMTP_HOST: "localhost", SMTP_PORT: String(srv.port), SMTP_USER: "alerts@1pointusa.com", SMTP_PASS: "wrong",
    ALERT_EMAIL_TO: "ops@1pointusa.com", ALERT_EMAIL_FROM: "Lobby Directory <alerts@1pointusa.com>" });
  delete process.env.RESEND_API_KEY;
  const log = console.log; console.log = () => {};
  try {
    dev.last_health = { temp_c: 88 };
    const bad = await runAlerts({ send: (lines) => sendEmail(lines, { tlsOptions: { ca: CERT } }) });
    assert.equal(bad.sent, false); assert.ok(!dev.alert_state.hot, "not saved after a refused sign-in");
    process.env.SMTP_PASS = "right";
    const good = await runAlerts({ send: (lines) => sendEmail(lines, { tlsOptions: { ca: CERT } }) });
    assert.equal(good.sent, true); assert.equal(dev.alert_state.hot, true);
    assert.match(decoded(srv.got.messages.at(-1)), /running hot at 88/);
  } finally {
    console.log = log; srv.close();
    for (const k of ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "ALERT_EMAIL_TO", "ALERT_EMAIL_FROM"]) delete process.env[k];
    Object.assign(process.env, saved);
    dev.last_health = { temp_c: 50 }; await runAlerts({ send: async () => true });
  }
});

// ── Alert emails set in the console ──
const alertApi = (token, { method = "GET", body } = {}, extra) => alertSettings(req("/api/alert-settings", { method, token, body }), {}, extra);

test("alert recipients are 1Point-only, checked, and one address appears once", async () => {
  const owner = await login("leighann@barber.test", "owner-pass");
  const admin = await login("scot@1pointusa.com", "admin-pass");
  assert.equal((await alertApi(owner)).status, 403);
  assert.equal((await alertApi(owner, { method: "POST", body: { action: "save", email: "x@y.com" } })).status, 403);
  const save = (b) => alertApi(admin, { method: "POST", body: { action: "save", ...b } });
  assert.equal((await save({ email: "not an email" })).status, 400);
  assert.equal((await save({ email: "Ops@1PointUSA.com", name: "Ops" })).status, 200);
  assert.equal((await save({ email: "tech@1pointusa.com", name: "Tech", power: false, hot: false })).status, 200);
  assert.equal((await save({ email: "ops@1pointusa.com" })).status, 409, "already on the list");
  const r = await (await alertApi(admin)).json();
  assert.deepEqual(r.recipients.map((x) => [x.email, x.offline, x.power, x.hot]), [["ops@1pointusa.com", true, true, true], ["tech@1pointusa.com", true, false, false]]);
  assert.ok("sender" in r && !JSON.stringify(r).includes("SMTP_PASS"), "how mail is sent, without secrets");
});

test("each recipient gets only the alerts they chose; any failed email means retry", async () => {
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  dev.last_health = { temp_c: 90 };
  dev.last_seen = new Date(Date.now() - 60 * 60_000).toISOString();          // offline and (last known) hot
  const calls = [];
  let r = await runAlerts({ send: async (lines, opts) => { calls.push({ to: opts.to, kinds: lines.map((l) => l.kind).sort() }); return !opts.to.includes("tech@1pointusa.com"); } });
  assert.deepEqual(calls.sort((a, b) => a.to.length - b.to.length || a.to[0].localeCompare(b.to[0])),
    [{ to: ["ops@1pointusa.com"], kinds: ["hot", "offline"] }, { to: ["tech@1pointusa.com"], kinds: ["offline"] }]);
  assert.equal(r.sent, false, "tech's email failed");
  assert.ok(!dev.alert_state.offline, "so nothing is saved and it's retried");
  r = await runAlerts({ send: async () => true });
  assert.equal(r.sent, true); assert.equal(dev.alert_state.offline, true);
  dev.last_health = { temp_c: 50 }; dev.last_seen = new Date().toISOString();
  await runAlerts({ send: async () => true });
});

test("Send test email: sent to every recipient now, or the mail server's exact reason", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const srv = await fakeSmtp({ starttls: true, password: "right" });
  const saved = { ...process.env };
  const test = async (body = {}) => (await alertApi(admin, { method: "POST", body: { action: "test", ...body } }, { tlsOptions: { ca: CERT } })).json();
  try {
    for (const k of ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "RESEND_API_KEY"]) delete process.env[k];
    const log = console.log; console.log = () => {};
    const none = await test(); console.log = log;
    assert.equal(none.ok, false); assert.match(none.error, /No mail server is set up/);
    Object.assign(process.env, { SMTP_HOST: "localhost", SMTP_PORT: String(srv.port), SMTP_USER: "directory@1pointusa.com", SMTP_PASS: "wrong",
      ALERT_EMAIL_FROM: "Lobby Directory <directory@1pointusa.com>" });
    const bad = await test();
    assert.equal(bad.ok, false); assert.match(bad.error, /^mail server: sign-in: 535/);
    process.env.SMTP_PASS = "right";
    const good = await test();
    assert.equal(good.ok, true); assert.deepEqual(good.to.sort(), ["ops@1pointusa.com", "tech@1pointusa.com"]);
    const m = srv.got.messages.at(-1);
    assert.deepEqual(m.to.sort(), ["ops@1pointusa.com", "tech@1pointusa.com"]);
    assert.match(m.data, /^Subject: Directory screens: test email$/m);
    assert.match(decoded(m), /test email from the Lobby Directory console, sent by Scot/);
    const one = await test({ email: "someone@example.com" });
    assert.equal(one.ok, true); assert.deepEqual(srv.got.messages.at(-1).to, ["someone@example.com"]);
    const info = await (await alertApi(admin)).json();
    assert.equal(info.sender.via, "mail server"); assert.equal(info.sender.source, "netlify");
    assert.equal(info.sender.server, `localhost:${srv.port}`); assert.equal(info.sender.from, "Lobby Directory <directory@1pointusa.com>");
    assert.ok(!/pass|enc/i.test(Object.keys(info.sender).join(",")) && !JSON.stringify(info).includes(process.env.SMTP_PASS), "never a password");
  } finally {
    srv.close();
    for (const k of ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "ALERT_EMAIL_FROM"]) delete process.env[k];
    Object.assign(process.env, saved);
    fake.T.alert_recipients.length = 0;
  }
});

// ── Config ──
test("config hands the pages only the public settings", async () => {
  const d = await (await config()).json();
  assert.deepEqual(d, { url: SB, anonKey: ANON_KEY, mapsKey: "", togoBase: "https://waytugo.com/d/", menuBase: "https://waytugo.com/m/" });
  assert.ok(!JSON.stringify(d).includes(SERVICE_KEY));
  // The Google Maps browser key is public by design (locked to the site's address); the Routes key never leaves the server
  Object.assign(process.env, { GOOGLE_MAPS_KEY: "browser-key-123", GOOGLE_ROUTES_KEY: "server-routes-key-456" });
  try {
    const e = await (await config()).json();
    assert.equal(e.mapsKey, "browser-key-123");
    assert.ok(!JSON.stringify(e).includes("server-routes-key-456"));
  } finally { delete process.env.GOOGLE_MAPS_KEY; delete process.env.GOOGLE_ROUTES_KEY; }
  const saved = process.env.SUPABASE_ANON_KEY; delete process.env.SUPABASE_ANON_KEY;
  assert.equal((await config()).status, 500);
  process.env.SUPABASE_ANON_KEY = saved;
});

// ── Weather and news (unchanged) ──
test("weather maps the NWS hourly forecast", async () => {
  const w = await (await weather(req("/api/weather?lat=33.5186&lon=-86.8104"))).json();
  assert.equal(w.tempF, 78); assert.equal(w.icon, "cloud");
  assert.equal((await weather(req("/api/weather"))).status, 400);
  assert.equal(iconFor("Chance Showers And Thunderstorms"), "storm");
});
test("RSS parsing and the blocklist", () => {
  assert.equal(parseFeed(fx("bbc.xml"))[0].image, "https://ichef.bbci.co.uk/ace/standard/976/cpsprodpb/abc/live/berries.jpg");
  assert.equal(parseFeed(fx("npr.xml"))[0].source, "NPR");
  assert.equal(isBlocked("Warm weather lingers", ["war"]), false);
  assert.equal(isBlocked("Three killed in crash", ["killed"]), true);
});
test("news merges feeds and drops blocked stories", async () => {
  process.env.NEWS_FEEDS = "https://feeds.bbci.co.uk/x.xml,https://feeds.npr.org/1001/rss.xml,https://broken.example/rss";
  const { items, errors } = await (await news(req("/api/news"))).json();
  delete process.env.NEWS_FEEDS;
  assert.ok(!items.some((i) => /killed/i.test(i.title)));
  assert.equal(errors.length, 1);
});

// ── Hardening (DP-04 round 2, 17-hardening.sql) ──
// Made-up Pis for these tests, removed afterwards so the alert and health tests elsewhere aren't affected
const scratchPis = (n, prefix) => Array.from({ length: n }, (_, i) => {
  const d = { id: `${prefix}-${i}`, serial: `${prefix.replace(/[^0-9a-f]/g, "").padEnd(8, "0").slice(0, 8)}${String(i).padStart(8, "0")}`, screen_id: null, status: "active",
    model: "", hostname: "", agent_version: "1.8.1", last_seen: new Date().toISOString(), last_health: {}, key_hash: "h", created_at: new Date().toISOString() };
  fake.T.devices.push(d); return d;
});
const dropPis = (ids) => {
  for (const t of ["device_commands", "device_daily", "devices"]) {
    const list = fake.T[t];
    for (let i = list.length - 1; i >= 0; i--) if (ids.has(t === "devices" ? list[i].id : list[i].device_id)) list.splice(i, 1);
  }
};
const shiftDay = (day, n) => new Date(Date.parse(day + "T12:00:00Z") + n * 86400_000).toISOString().slice(0, 10);

test("Health counts every Pi's whole month past 33 Pis (Supabase returns at most 1,000 rows)", async () => {
  const pis = scratchPis(40, "aaaa");
  const today = centralDay();
  for (const d of pis) for (let i = 0; i < 30; i++)
    fake.T.device_daily.push({ id: fake.T.device_daily.length + 100000, device_id: d.id, day: shiftDay(today, -i), checkins: 1440, online_s: 86400, power_dips: i < 7 ? 1 : 0, browser_down: 0, max_temp_c: 50, first_at: `${shiftDay(today, -29)}T05:00:00Z` });
  try {
    // The old way, 30 daily rows a Pi: 1,200 rows, of which only 1,000 come back
    const raw = await fake.handle(new Request(`${SB}/rest/v1/device_daily?day=gte.${shiftDay(today, -29)}&select=device_id`, { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } }));
    assert.ok((await raw.json()).length <= 1000, "the fake caps rows as Supabase does");
    const admin = await login("scot@1pointusa.com", "admin-pass");
    const before = fake.rpcCalls.length;
    const r = await (await devApi(admin, { qs: "?summary=1" })).json();
    assert.ok(fake.rpcCalls.slice(before).includes("health_window"), "totals come from the database, one row per Pi");
    for (const d of pis) {
      const row = r.devices.find((x) => x.id === d.id);
      assert.equal(row.uptime.d30, 100, `${d.serial} has its whole month counted`);
      assert.equal(row.dips.d7, 7); assert.equal(row.dips.d30, 7); assert.equal(row.max_temp_7d, 50);
      assert.equal(row.history_from, shiftDay(today, -29));
    }
  } finally { dropPis(new Set(pis.map((d) => d.id))); }
});

test("the site's 30-day totals match the database function's on the same history", async () => {
  const today = "2026-10-06", rows = [];
  for (const id of ["A", "B", "C"]) for (let i = 0; i < 40; i++) {
    if ((i * 7 + id.charCodeAt(0)) % 5 === 0) continue;                  // gaps: days a Pi was off
    rows.push({ device_id: id, day: shiftDay(today, -i), checkins: 30 + i, online_s: i % 9 === 0 ? null : 1000 * i + 17,
      power_dips: i % 3, browser_down: i % 4 === 0 ? 1 : 0, max_temp_c: i % 6 === 0 ? null : 40 + (i % 11), first_at: `${shiftDay(today, -i)}T1${i % 10}:00:00Z` });
  }
  const saved = fake.T.device_daily.splice(0);
  try {
    fake.T.device_daily.push(...rows);
    const db = await (await fake.handle(new Request(`${SB}/rest/v1/rpc/health_window`, { method: "POST", headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` }, body: JSON.stringify({ p_today: today }) }))).json();
    const site = windowsFromDaily(rows, today);
    const sort = (l) => [...l].sort((a, b) => a.device_id.localeCompare(b.device_id));
    assert.deepEqual(sort(site), sort(db));
    assert.equal(db.length, 3);
  } finally { fake.T.device_daily.splice(0, fake.T.device_daily.length, ...saved); }
});

test("the console reads only each Pi's latest five actions", async () => {
  const [d] = scratchPis(1, "bbbb");
  const sc = fake.T.screens.find((x) => !fake.T.devices.some((v) => v.screen_id === x.id));
  d.screen_id = sc.id;
  for (let i = 1; i <= 12; i++)
    fake.T.device_commands.push({ id: 900000 + i, device_id: d.id, command: "reload", status: "done", result: `r${i}`, payload: null, created_at: new Date(Date.now() - (13 - i) * 60000).toISOString(), sent_at: null, done_at: null });
  try {
    const admin = await login("scot@1pointusa.com", "admin-pass");
    const before = fake.restCalls.length, rpcBefore = fake.rpcCalls.length;
    const r = await (await devApi(admin)).json();
    const mine = r.devices.find((x) => x.id === d.id);
    assert.deepEqual(mine.commands.map((c) => c.result), ["r12", "r11", "r10", "r9", "r8"]);
    assert.ok(!("payload" in mine.commands[0]), "a join's password field never reaches the console");
    assert.ok(fake.rpcCalls.slice(rpcBefore).includes("recent_device_commands"));
    assert.ok(!fake.restCalls.slice(before).includes("GET device_commands"), "the whole action history isn't read");
  } finally { dropPis(new Set([d.id])); }
});

test("old actions and history are trimmed by the alert check; each Pi's latest five stay", async () => {
  const [d, e] = scratchPis(2, "cccc");
  const old = new Date(Date.now() - 100 * 86400_000).toISOString(), fresh = new Date().toISOString();
  for (let i = 1; i <= 8; i++)
    fake.T.device_commands.push({ id: 910000 + i, device_id: d.id, command: "reload", status: "done", result: "", payload: null, created_at: i <= 6 ? old : fresh, sent_at: null, done_at: null });
  fake.T.device_commands.push({ id: 910100, device_id: e.id, command: "reboot", status: "done", result: "", payload: null, created_at: old, sent_at: null, done_at: null });
  const today = centralDay();
  fake.T.device_daily.push({ device_id: d.id, day: shiftDay(today, -401), checkins: 1 }, { device_id: d.id, day: shiftDay(today, -399), checkins: 1 });
  const saved = { SMTP_HOST: process.env.SMTP_HOST, RESEND_API_KEY: process.env.RESEND_API_KEY };
  delete process.env.SMTP_HOST; delete process.env.RESEND_API_KEY;
  try {
    await alertsJob();
    const left = fake.T.device_commands.filter((c) => c.device_id === d.id).map((c) => c.id - 910000).sort((a, b) => a - b);
    assert.deepEqual(left, [4, 5, 6, 7, 8], "over 90 days old goes, unless it's one of the Pi's latest five");
    assert.ok(fake.T.device_commands.some((c) => c.device_id === e.id), "a Pi's only action stays however old");
    const days = fake.T.device_daily.filter((x) => x.device_id === d.id).map((x) => x.day);
    assert.deepEqual(days, [shiftDay(today, -399)], "daily history older than 400 days goes");
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
    dropPis(new Set([d.id, e.id]));
  }
});

// ── News blocklist (DP-04 round 3) ──
test("a blocked word catches its forms, not words that merely start the same way", () => {
  const L = ["murder", "dead", "die", "war", "body", "stab", "kill", "abuse", "mass shooting"];
  for (const t of ["Murders rise", "Murderer caught", "The murderer’s trial", "Murderous plot", "Murdered at home", "Warring factions",
    "Bodies found", "Stabbing downtown", "Killings continue", "Abusing power", "Dying patient", "Two dead", "Mass shootings rise", "MURDER TRIAL"])
    assert.equal(isBlocked(t, L), true, t);
  for (const t of ["Deadline extended", "Diet tips", "San Diego Padres", "Diesel prices", "Warm weather", "Warriors win", "Warning issued",
    "Killarney festival", "Massive shooting star display"])
    assert.equal(isBlocked(t, L), false, t);
  assert.equal(isBlocked("Terrorism hearing", ["terror"]), true);
  assert.equal(isBlocked("Bombshell report", ["bomb"]), false, "without * only the word's forms");
  assert.equal(isBlocked("Bombshell report", ["bomb*"]), true, "with * every word starting with it");
  assert.equal(isBlocked("Anything", []), false);
});

test("Netlify's blocklist adds to the built-in one, and descriptions are checked too", async () => {
  process.env.NEWS_FEEDS = "https://desc-test.example/rss";
  process.env.NEWS_BLOCKLIST = "flooding";
  try {
    const { items } = await (await news(req("/api/news"))).json();
    const titles = items.map((i) => i.title);
    assert.ok(!titles.includes("Police update on downtown incident"), "blocked by its description ('killed')");
    assert.ok(!titles.includes("Neighborhood flooding closes roads"), "blocked by Netlify's own word");
    assert.ok(!titles.includes("Convicted murderers appeal sentence"), "the built-in list still applies, with word forms");
    assert.deepEqual(titles, ["New deadline set for the city's diet program"]);
    assert.ok(!("summary" in items[0]), "descriptions aren't sent to the screens");
  } finally { delete process.env.NEWS_FEEDS; delete process.env.NEWS_BLOCKLIST; }
});

// ── Per-screen sizes (DP-04 round 4, 18-sizes.sql) ──
const setSizes = (token, screenId, sizes) => fake.handle(new Request(`${SB}/rest/v1/rpc/set_screen_sizes`, { method: "POST",
  headers: { apikey: ANON_KEY, ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" }, body: JSON.stringify({ p_screen: screenId, p_sizes: sizes }) }));

test("anyone with the screen's account can size it; the screen picks it up at once", async () => {
  const scr = fake.T.screens.find((x) => x.key === "ppi-1s");
  const first = await screen(req("/api/screen?key=ppi-1s"));
  const etag = first.headers.get("ETag");
  assert.deepEqual((await first.json()).sizes, {}, "standard until someone changes it");
  try {
    const editor = await login("editor@barber.test", "editor-pass");       // a front-desk editor, not only the owner
    const r = await setSizes(editor, scr.id, { title: 80, logo: 100, brand: 999, welcome: 40, ticker: 70, bogus: "x" });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { title: 80, brand: 250, welcome: 80 }, "100 isn't stored; out of range is clamped; unknown names ignored");
    const next = await screen(req("/api/screen?key=ppi-1s", { headers: { "If-None-Match": etag } }));
    assert.equal(next.status, 200, "a size change changes the screen's version");
    assert.deepEqual((await next.json()).sizes, { title: 80, brand: 250, welcome: 80 });
    const other = await screen(req("/api/screen?key=ppi-2s"));
    assert.deepEqual((await other.json()).sizes, {}, "per screen: another screen of the same owner is untouched");
  } finally { scr.sizes = {}; }
});

test("nobody outside the screen's account can size it", async () => {
  const scr = fake.T.screens.find((x) => x.key === "ppi-1s");
  const otherScreen = fake.T.screens.find((x) => x.key === "other-tower");
  const owner = await login("leighann@barber.test", "owner-pass");
  assert.equal((await setSizes(owner, otherScreen.id, { title: 60 })).status, 403, "another owner's screen");
  assert.equal((await setSizes(null, scr.id, { title: 60 })).status, 403, "not signed in");
  assert.deepEqual(otherScreen.sizes, {}); assert.deepEqual(scr.sizes, {});
  // and sizing is the only screen change an owner can make
  const patch = await fake.handle(new Request(`${SB}/rest/v1/screens?id=eq.${scr.id}`, { method: "PATCH",
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${owner}`, "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify({ sizes: { title: 60 }, name: "Renamed" }) }));
  assert.ok(patch.status >= 400 || (await patch.json()).length === 0, "screens stay 1Point-only to write directly");
  assert.notEqual(scr.name, "Renamed");
});

// ── Widget sizes (DP-08 round 10, 22-widget-sizes.sql) ──
test("news, clock, weather and contacts can be sized per screen, 70 to 150%", async () => {
  const scr = fake.T.screens.find((x) => x.key === "ppi-1s");
  const etag = (await screen(req("/api/screen?key=ppi-1s"))).headers.get("ETag");
  try {
    const editor = await login("editor@barber.test", "editor-pass");
    const r = await setSizes(editor, scr.id, { news: 130, clock: 10, weather: 400, contacts: 100, title: 80 });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { news: 130, clock: 70, weather: 150, title: 80 }, "clamped to 70-150; 100 not stored; the older names still work");
    const next = await screen(req("/api/screen?key=ppi-1s", { headers: { "If-None-Match": etag } }));
    assert.equal(next.status, 200, "a widget size change reaches the screen within a minute");
    assert.deepEqual((await next.json()).sizes, { news: 130, clock: 70, weather: 150, title: 80 });
    const other = await screen(req("/api/screen?key=ppi-2s"));
    assert.deepEqual((await other.json()).sizes, {}, "per screen");
  } finally { scr.sizes = {}; }
});

test("the size ranges agree: the latest SQL, the display, the editor's sliders and the test fake", () => {
  // The newest numbered SQL file that defines set_screen_sizes is what Supabase runs
  const files = readdirSync(new URL("../supabase/", import.meta.url)).filter((f) => /^\d\d-.*\.sql$/.test(f)).sort();
  const sqlFile = files.filter((f) => readFileSync(new URL(`../supabase/${f}`, import.meta.url), "utf8").includes("function public.set_screen_sizes")).pop();
  assert.equal(sqlFile, "24-directory-to-go.sql");
  const sql = readFileSync(new URL(`../supabase/${sqlFile}`, import.meta.url), "utf8");
  const fromSql = Object.fromEntries([...sql.matchAll(/\('(\w+)', (\d+), (\d+)\)/g)].map(([, n, lo, hi]) => [n, [+lo, +hi]]));
  assert.deepEqual(fromSql, SIZE_RANGES, "SQL = test fake");
  const js = readFileSync(new URL("../public/display.js", import.meta.url), "utf8");
  const block = js.match(/const SIZE_RANGES = \{([^}]+)\}/)[1];
  const fromDisplay = Object.fromEntries([...block.matchAll(/(\w+): \[(\d+), (\d+)\]/g)].map(([, n, lo, hi]) => [n, [+lo, +hi]]));
  assert.deepEqual(fromDisplay, SIZE_RANGES, "display = SQL");
  const html = readFileSync(new URL("../public/edit.html", import.meta.url), "utf8");
  const fromEditor = Object.fromEntries([...html.matchAll(/<input id="sz-(\w+)" type="range" min="(\d+)" max="(\d+)"/g)].map(([, n, lo, hi]) => [n, [+lo, +hi]]));
  assert.deepEqual(fromEditor, SIZE_RANGES, "editor sliders = SQL");
  const ejs = readFileSync(new URL("../public/edit.js", import.meta.url), "utf8");
  const listed = JSON.parse(ejs.match(/const SIZES = (\[[^\]]+\])/)[1]);
  assert.deepEqual([...listed].sort(), Object.keys(SIZE_RANGES).sort(), "the editor saves every size");
});

// ── The information panel: traffic map, travel times, amenities (DP-08 round 11, 23-info-panel.sql) ──
const infoFixture = () => {
  const scr = fake.T.screens.find((x) => x.key === "ppi-1s");
  const dir = fake.T.directories.find((x) => x.id === scr.directory_id);
  const prop = fake.T.properties.find((x) => x.id === dir.property_id);
  const saved = { dir: { ...dir }, prop: { ...prop }, scr: { ...scr } };
  const restore = () => { Object.assign(dir, saved.dir); Object.assign(prop, saved.prop); Object.assign(scr, saved.scr); fake.setClock(null);
    delete process.env.GOOGLE_MAPS_KEY; delete process.env.GOOGLE_ROUTES_KEY; };
  return { scr, dir, prop, restore };
};
const WEEKDAY_NOON = "2026-10-21T17:00:00Z";   // a Wednesday, noon in Birmingham
const GOOGLE_OK = [
  { originIndex: 0, destinationIndex: 0, status: {}, condition: "ROUTE_EXISTS", duration: "1260s", staticDuration: "1020s", distanceMeters: 25750 },
  { originIndex: 0, destinationIndex: 1, status: {}, condition: "ROUTE_EXISTS", duration: "1080s", staticDuration: "1080s", distanceMeters: 22530 },
];
async function withGoogle(answer, fn) {
  const real = globalThis.fetch, calls = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://routes.googleapis.com/")) { calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
      return typeof answer === "function" ? answer() : new Response(JSON.stringify(answer), { status: 200 }); }
    return real(url, init);
  };
  try { return await fn(calls); } finally { globalThis.fetch = real; }
}

test("the information panel is off until switched on: existing screens look exactly as before", async () => {
  const d = await (await screen(req("/api/screen?key=ppi-1s"))).json();
  assert.deepEqual(d.traffic, { map: false, times: false, lat: d.traffic.lat, lon: d.traffic.lon, mapsKey: "", destinations: [] });
  assert.deepEqual(d.amenities, []);
});

test("switched on per directory: the screen gets the map (with the browser key), its destinations and tidy amenities", async () => {
  const { dir, prop, restore } = infoFixture();
  try {
    process.env.GOOGLE_MAPS_KEY = "browser-key-123"; process.env.GOOGLE_ROUTES_KEY = "server-routes-key-456";
    Object.assign(dir, { map_enabled: true, times_enabled: true, amenities_enabled: true, updated_at: new Date().toISOString() });
    Object.assign(prop, { destinations: [{ label: "Birmingham Airport", address: "5900 Messer Airport Hwy, Birmingham, AL" }, { label: "BJCC", address: "2100 Richard Arrington Jr Blvd N, Birmingham, AL" }],
      amenities: [{ name: "  The Summit  ", distance: "1.2 mi", line: "Shops and restaurants", extra: "x" }, { name: "" }, ...Array.from({ length: 25 }, (_, i) => ({ name: `Place ${i}` }))] });
    const d = await (await screen(req("/api/screen?key=ppi-1s"))).json();
    assert.equal(d.traffic.map, true); assert.equal(d.traffic.times, true);
    assert.equal(d.traffic.mapsKey, "browser-key-123");
    assert.deepEqual(d.traffic.destinations, ["Birmingham Airport", "BJCC"], "labels only: addresses stay on the server");
    assert.ok(!JSON.stringify(d).includes("server-routes-key-456"), "the Routes key never reaches a screen");
    assert.deepEqual(d.amenities[0], { name: "The Summit", distance: "1.2 mi", line: "Shops and restaurants" });
    assert.ok(d.amenities.length <= 20 && d.amenities.every((a) => a.name), "at most 20, none blank");
    delete process.env.GOOGLE_MAPS_KEY;
    const e = await (await screen(req("/api/screen?key=ppi-1s"))).json();
    assert.equal(e.traffic.map, false, "no map without the Google Maps key in Netlify");
    assert.equal(e.traffic.mapsKey, "");
  } finally { restore(); }
});

test("travel times: one Google call per screen, traffic-aware, straight through, never stored or shared", async () => {
  const { dir, prop, scr, restore } = infoFixture();
  try {
    fake.setClock(WEEKDAY_NOON);
    process.env.GOOGLE_ROUTES_KEY = "server-routes-key-456";
    Object.assign(dir, { times_enabled: true });
    Object.assign(prop, { lat: 33.4285, lon: -86.7114, destinations: [{ label: "Birmingham Airport", address: "5900 Messer Airport Hwy" }, { label: "BJCC", address: "2100 Richard Arrington Jr Blvd N" }] });
    await withGoogle(GOOGLE_OK, async (calls) => {
      const r = await traffic(req("/api/traffic?key=ppi-1s"));
      assert.equal(r.status, 200);
      const d = await r.json();
      assert.deepEqual(d.times, [
        { label: "Birmingham Airport", minutes: 21, usualMinutes: 17, miles: 16 },
        { label: "BJCC", minutes: 18, usualMinutes: 18, miles: 14 },
      ]);
      assert.equal(d.source, "Google Maps");
      assert.equal(calls.length, 1);
      assert.equal(calls[0].headers["X-Goog-Api-Key"], "server-routes-key-456");
      assert.match(calls[0].headers["X-Goog-FieldMask"], /duration/);
      assert.equal(calls[0].body.routingPreference, "TRAFFIC_AWARE");
      assert.equal(calls[0].body.travelMode, "DRIVE");
      assert.deepEqual(calls[0].body.origins, [{ waypoint: { location: { latLng: { latitude: 33.4285, longitude: -86.7114 } } } }]);
      assert.deepEqual(calls[0].body.destinations.map((x) => x.waypoint.address), ["5900 Messer Airport Hwy", "2100 Richard Arrington Jr Blvd N"]);
      // Asking again within 25 minutes goes nowhere near Google
      const again = await (await traffic(req("/api/traffic?key=ppi-1s"))).json();
      assert.ok(again.wait > 0 && again.wait <= 1500, JSON.stringify(again));
      assert.equal(calls.length, 1);
      // Another screen of the same building asks for itself (no shared cache), and gets its own Google call
      const other = fake.T.screens.find((x) => x.key !== "ppi-1s" && x.directory_id && fake.T.directories.find((y) => y.id === x.directory_id)?.property_id === prop.id);
      const od = fake.T.directories.find((y) => y.id === other.directory_id); const odSaved = { ...od };
      try {
        od.times_enabled = true;
        const o = await (await traffic(req(`/api/traffic?key=${other.key}`))).json();
        assert.equal(o.times.length, 2); assert.equal(calls.length, 2);
      } finally { Object.assign(od, odSaved); other.traffic_at = null; }
      // After 25 minutes it may ask again
      fake.setClock(new Date(Date.parse(WEEKDAY_NOON) + 26 * 60000));
      assert.ok((await (await traffic(req("/api/traffic?key=ppi-1s"))).json()).times);
      assert.equal(calls.length, 3);
    });
    // Nothing from Google is kept anywhere in the database
    assert.ok(!JSON.stringify(fake.T).includes("1260s") && !JSON.stringify(fake.T).includes("ROUTE_EXISTS"));
  } finally { restore(); }
});

test("travel times stay quiet when they shouldn't run: no key, switched off, weekends and nights, Google errors", async () => {
  const { dir, prop, scr, restore } = infoFixture();
  try {
    Object.assign(dir, { times_enabled: true });
    Object.assign(prop, { destinations: [{ label: "BJCC", address: "2100 Richard Arrington Jr Blvd N" }] });
    fake.setClock(WEEKDAY_NOON);
    const before = fake.rpcCalls.length;
    assert.deepEqual(await (await traffic(req("/api/traffic?key=ppi-1s"))).json(), { off: "not set up" });
    assert.equal(fake.rpcCalls.length, before, "no Routes key: not even a database call");
    process.env.GOOGLE_ROUTES_KEY = "server-routes-key-456";
    await withGoogle(GOOGLE_OK, async (calls) => {
      dir.times_enabled = false;
      assert.deepEqual(await (await traffic(req("/api/traffic?key=ppi-1s"))).json(), { off: "switched off" });
      dir.times_enabled = true;
      fake.setClock("2026-10-25T17:00:00Z");                          // Sunday
      assert.deepEqual(await (await traffic(req("/api/traffic?key=ppi-1s"))).json(), { off: "hours" });
      fake.setClock("2026-10-22T03:00:00Z");                          // Wednesday 10 p.m. in Birmingham
      assert.deepEqual(await (await traffic(req("/api/traffic?key=ppi-1s"))).json(), { off: "hours" });
      fake.setClock("2026-10-21T11:30:00Z");                          // 6:30 a.m.: on
      assert.ok((await (await traffic(req("/api/traffic?key=ppi-1s"))).json()).times);
      assert.equal(calls.length, 1, "only the in-hours ask reached Google");
      assert.equal(scr.traffic_at !== null, true);
    });
    scr.traffic_at = null;
    await withGoogle(() => new Response(JSON.stringify({ error: { message: "API key not valid." } }), { status: 400 }), async () => {
      const r = await traffic(req("/api/traffic?key=ppi-1s"));
      assert.equal(r.status, 502);
      assert.match((await r.json()).error, /API key not valid/);
    });
    assert.equal((await traffic(req("/api/traffic?key=Bad Key"))).status, 400);
  } finally { restore(); }
});

test("Google's answer is read safely: missing routes show no time rather than a wrong one", () => {
  const t = toTimes([{ label: "A" }, { label: "B" }, { label: "C" }], [
    { destinationIndex: 0, duration: "600s", staticDuration: "540s", distanceMeters: 8000, condition: "ROUTE_EXISTS" },
    { destinationIndex: 1, condition: "ROUTE_NOT_FOUND" },
    { destinationIndex: 2, status: { code: 3, message: "bad" } },
  ]);
  assert.deepEqual(t.map((x) => x.minutes), [10, null, null]);
});

// ── Round 12: the WayTuGo mark, Directory to Go, place lists (24-directory-to-go.sql) ──
test("every screen shows Powered by WayTuGo unless 1Point hides it, and hiding it reaches the screen at once", async () => {
  const scr = fake.T.screens.find((x) => x.key === "ppi-1s");
  const first = await screen(req("/api/screen?key=ppi-1s"));
  assert.equal((await first.json()).poweredBy, true);
  try {
    scr.hide_powered_by = true;
    const next = await screen(req("/api/screen?key=ppi-1s", { headers: { "If-None-Match": first.headers.get("ETag") } }));
    assert.equal(next.status, 200, "the switch changes the screen's version");
    assert.equal((await next.json()).poweredBy, false);
  } finally { scr.hide_powered_by = false; }
  // Owners can read the switch (the console's column list) but only 1Point writes screens
  const owner = await login("leighann@barber.test", "owner-pass");
  const patch = await fake.handle(new Request(`${SB}/rest/v1/screens?id=eq.${scr.id}`, { method: "PATCH",
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${owner}`, "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify({ hide_powered_by: true }) }));
  assert.ok(patch.status >= 400 || (await patch.json()).length === 0);
  assert.equal(scr.hide_powered_by, false);
});

test("Directory to Go: off until switched on; then the screen gets its waytugo.com link and words", async () => {
  const { dir, restore } = infoFixture();
  try {
    let d = await (await screen(req("/api/screen?key=ppi-1s"))).json();
    assert.deepEqual(d.togo, { enabled: false, url: "", line: "Take this directory with you!" });
    assert.match(dir.togo_code, /^[A-HJKMNP-Z2-9]{6}$/, "every directory has a code");
    Object.assign(dir, { togo_enabled: true, updated_at: new Date().toISOString() });
    d = await (await screen(req("/api/screen?key=ppi-1s"))).json();
    assert.deepEqual(d.togo, { enabled: true, url: `https://waytugo.com/d/${dir.togo_code}`, line: "Take this directory with you!" });
    process.env.TOGO_BASE = "https://example.test/d";
    Object.assign(dir, { togo_line: "  Scan me  ", updated_at: new Date(Date.now() + 1000).toISOString() });
    d = await (await screen(req("/api/screen?key=ppi-1s"))).json();
    assert.equal(d.togo.url, `https://example.test/d/${dir.togo_code}`);
    assert.equal(d.togo.line, "Scan me");
  } finally { delete process.env.TOGO_BASE; restore(); }
});

test("the phone page: the directory to take away, counted, read-only, only when switched on", async () => {
  const { dir, prop, restore } = infoFixture();
  const page = (code) => togo(req(`/d/${code}`));
  try {
    assert.equal((await page(dir.togo_code)).status, 404, "off: no page");
    assert.equal((await page("bad!")).status, 404);
    assert.equal((await page("AAAAAA")).status, 404, "an unknown code");
    Object.assign(dir, { togo_enabled: true, amenities_enabled: false });
    Object.assign(prop, { address: "100 Test Way, Birmingham, AL", managed_by: { name: "Leigh Ann", phone: "(205) 555-0100" },
      place_lists: [{ heading: "While you're here!", items: [{ name: "Barber Motorsports Park", distance: "15 min", line: "Racing and the museum" }] }] });
    const tenant = fake.T.tenants.find((t) => t.directory_id === dir.id);
    const savedName = tenant.name; tenant.name = 'Acme <script>alert(1)</script> & Co';
    const before = fake.T.togo_scans.filter((x) => x.directory_id === dir.id).reduce((n, x) => n + x.scans, 0);
    const r = await page(dir.togo_code.toLowerCase());
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("Cache-Control"), "no-store");
    assert.match(r.headers.get("X-Robots-Tag"), /noindex/);
    const html = await r.text();
    tenant.name = savedName;
    assert.ok(html.includes(esc(dir.title)), "the directory's title");
    assert.ok(html.includes("Acme &lt;script&gt;alert(1)&lt;/script&gt; &amp; Co") && !html.includes("<script>alert(1)"), "names are escaped");
    assert.ok(html.includes('href="tel:2055550100"'), "phone numbers tap to call");
    assert.ok(html.includes("https://www.google.com/maps/search/?api=1&amp;query=100%20Test%20Way"), "the address opens in maps");
    assert.ok(!html.includes("Barber Motorsports Park"), "places only when the directory shows them");
    assert.ok(html.includes(`${SITE}/waytugo-logo.png`) && html.includes("Powered by <b>WayTuGo</b>"), "the WayTuGo mark");
    assert.equal(fake.T.togo_scans.filter((x) => x.directory_id === dir.id).reduce((n, x) => n + x.scans, 0), before + 1, "the open is counted");
    dir.amenities_enabled = true;
    const withPlaces = await (await page(dir.togo_code)).text();
    assert.ok(withPlaces.includes("While you&#39;re here!") && withPlaces.includes("Barber Motorsports Park"));
    // The count: the directory's own account, not a stranger
    const editor = await login("editor@barber.test", "editor-pass");
    const count = await fake.handle(new Request(`${SB}/rest/v1/rpc/togo_scan_count`, { method: "POST",
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${editor}`, "Content-Type": "application/json" }, body: JSON.stringify({ p_directory: dir.id }) }));
    assert.equal(count.status, 200);
    assert.ok((await count.json()).last30 >= 2);
    const other = fake.T.directories.find((x) => x.slug === "other-tower");
    const stray = await fake.handle(new Request(`${SB}/rest/v1/rpc/togo_scan_count`, { method: "POST",
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${editor}`, "Content-Type": "application/json" }, body: JSON.stringify({ p_directory: other.id }) }));
    assert.equal(stray.status, 403);
    // Replacing the code: the old link stops working, the new one works
    const old = dir.togo_code;
    const rep = await fake.handle(new Request(`${SB}/rest/v1/rpc/togo_replace_code`, { method: "POST",
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${editor}`, "Content-Type": "application/json" }, body: JSON.stringify({ p_directory: dir.id }) }));
    const code = await rep.json();
    assert.notEqual(code, old);
    assert.equal((await page(old)).status, 404);
    assert.equal((await page(code)).status, 200);
  } finally { restore(); }
});

test("place lists: headings, pictures only as small images, empty lists and entries dropped, at most 5 of 12", () => {
  const tiny = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
  const lists = cleanPlaceLists([
    { heading: "  While you're here!  ", items: [{ name: "Barber Motorsports", distance: "15 min", line: "x".repeat(200), image: tiny }, { name: "" }] },
    { heading: "", items: [{ name: "Cafe", image: "javascript:alert(1)" }, { name: "Big", image: "data:image/png;base64," + "A".repeat(170000) }] },
    { heading: "Empty", items: [{ name: " " }] },
    ...Array.from({ length: 6 }, (_, i) => ({ heading: `L${i}`, items: Array.from({ length: 20 }, (_, j) => ({ name: `P${j}` })) })),
  ]);
  assert.equal(lists[0].heading, "While you're here!");
  assert.equal(lists[0].items.length, 1, "an entry without a name is dropped");
  assert.equal(lists[0].items[0].image, tiny);
  assert.equal(lists[0].items[0].line.length, 120);
  assert.equal(lists[1].heading, "Nearby", "a blank heading reads Nearby");
  assert.deepEqual(lists[1].items.map((a) => a.image), ["", ""], "only small data images are kept");
  assert.ok(!lists.some((l) => l.heading === "Empty"), "an empty list never shows");
  assert.ok(lists.length <= 5 && lists.every((l) => l.items.length <= 12));
  assert.deepEqual(cleanPlaceLists([], [{ name: "Coffee" }]), [{ heading: "Nearby", items: [{ name: "Coffee", distance: "", line: "", link: "", qrline: "", image: "" }] }], "round 11's places become Nearby");
});

test("the QR encoder in the display is the bundled MIT library and makes a code for any link", () => {
  const src = readFileSync(new URL("../public/vendor/qrcode.js", import.meta.url), "utf8");
  assert.match(src, /Kazuhiko Arase/); assert.match(src, /MIT license/);
  const ctx = { window: {} }; vm.runInNewContext(src, ctx);
  for (const url of ["https://waytugo.com/d/K7M2Q9", "https://1pdirectory.netlify.app/d/ABCDEF"]) {
    const q = ctx.window.LobbyQR(url);
    assert.ok(q.size >= 21 && q.size <= 41, `a small code (${q.size} modules)`);
    // the three finder patterns are where a QR code has them
    for (const [r, c] of [[0, 0], [0, q.size - 7], [q.size - 7, 0]]) assert.ok(q.dark(r, c) && q.dark(r + 6, c + 6) && !q.dark(r + 1, c + 1) && q.dark(r + 3, c + 3));
  }
  const index = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.ok(index.indexOf("/vendor/qrcode.js") < index.indexOf("/display.js"), "loaded before the display");
  assert.ok(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8").includes('"/vendor/qrcode.js"'), "kept for offline");
});

test("the editor preview and the screen send sizes the same way", () => {
  const p = toPayload({ key: "k", name: "n", orientation: "portrait", sizes: { logo: 150 } }, { title: "T", updated_at: "x" }, { name: "B" }, []);
  assert.deepEqual(p.sizes, { logo: 150 });
  assert.deepEqual(toPayload({ key: "k", name: "n" }, null, null, []).sizes, {});
});

// ── Mail server sign-in in the console (DP-04 round 5, 19-mail.sql) ──
const SKEY = "test-settings-key-0123456789-abcdefghij";
test("sealed secrets: only the right SETTINGS_KEY opens them", () => {
  const a = seal("hunter2!", SKEY), b = seal("hunter2!", SKEY);
  assert.match(a, /^v1:/); assert.notEqual(a, b, "a fresh nonce each time");
  assert.ok(!a.includes("hunter2"));
  assert.equal(unseal(a, SKEY), "hunter2!");
  assert.throws(() => unseal(a, SKEY + "x"), /SETTINGS_KEY in Netlify has changed/);
  const raw = Buffer.from(a.slice(3), "base64"); raw[raw.length - 1] ^= 1;
  assert.throws(() => unseal("v1:" + raw.toString("base64"), SKEY), /changed|damaged/, "tampering is caught");
  assert.throws(() => seal("x", null), /SETTINGS_KEY isn't set/);
});

test("1Point sets the mail server in the console: sealed, write-only, and it wins over Netlify's", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const owner = await login("leighann@barber.test", "owner-pass");
  const good = await fakeSmtp({ starttls: true, password: "console-pass" });
  const saved = { ...process.env };
  const post = async (body, token = admin) => (await alertApi(token, { method: "POST", body }, { tlsOptions: { ca: CERT } }));
  const form = { action: "mail-save", host: "localhost", port: String(good.port), secure: false, user: "alerts@1pointusa.com", password: "console-pass", from_address: "directory@1pointusa.com", from_name: "1Point Directory" };
  try {
    // Netlify's settings point at a server that refuses everything
    Object.assign(process.env, { SMTP_HOST: "localhost", SMTP_PORT: "1", SMTP_USER: "old", SMTP_PASS: "netlify-pass", ALERT_EMAIL_FROM: "old@1pointusa.com" });
    delete process.env.SETTINGS_KEY;
    assert.equal((await post(form, owner)).status, 403, "1Point only");
    const nokey = await post(form);
    assert.equal(nokey.status, 409); assert.match((await nokey.json()).error, /SETTINGS_KEY isn't set/);
    assert.equal(fake.T.mail_settings.length, 0);
    process.env.SETTINGS_KEY = SKEY;
    assert.equal((await post({ ...form, host: "not a host" })).status, 400);
    assert.equal((await post({ ...form, password: "" })).status, 400, "a first save needs the password");
    assert.equal((await post(form)).status, 200);
    const row = fake.T.mail_settings[0];
    assert.match(row.password_enc, /^v1:/); assert.ok(!row.password_enc.includes("console-pass"), "never stored as typed");
    const info = await (await alertApi(admin)).json();
    assert.equal(info.sender.source, "console"); assert.equal(info.sender.user, "alerts@1pointusa.com");
    assert.ok(!JSON.stringify(info).includes("console-pass") && !JSON.stringify(info).includes(row.password_enc), "the password never comes back");
    assert.ok(!fake.T.audit_log.some((a) => JSON.stringify(a).includes("console-pass")), "nor into the audit log");
    // the test email goes through the console's server, signing in with the saved password, over STARTTLS
    const t1 = await (await post({ action: "test", email: "ops@1pointusa.com" })).json();
    assert.equal(t1.ok, true, t1.error);
    assert.deepEqual(good.got.auth.at(-1), { user: "alerts@1pointusa.com", pass: "console-pass", secure: true });
    assert.match(good.got.messages.at(-1).data, /From: 1Point Directory <directory@1pointusa\.com>/);
    // saving again with the password left empty keeps it
    assert.equal((await post({ ...form, password: "", from_name: "" })).status, 200);
    assert.equal(unseal(fake.T.mail_settings[0].password_enc, SKEY), "console-pass");
    // a changed SETTINGS_KEY: the test email says exactly what to do
    process.env.SETTINGS_KEY = SKEY + "-rotated";
    const t2 = await (await post({ action: "test", email: "ops@1pointusa.com" })).json();
    assert.equal(t2.ok, false); assert.match(t2.error, /SETTINGS_KEY in Netlify has changed.*Enter the password again/);
    process.env.SETTINGS_KEY = SKEY;
    // removing the console's settings goes back to Netlify's
    assert.equal((await post({ action: "mail-clear" })).status, 200);
    assert.equal(fake.T.mail_settings.length, 0);
    assert.equal((await (await alertApi(admin)).json()).sender.source, "netlify");
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fake.T.mail_settings.length = 0;
    good.close?.();
  }
});

// ── Screens reload themselves for a new display (DP-04 round 5) ──
test("the site and the display agree on the live display version", () => {
  const js = readFileSync(new URL("../public/display.js", import.meta.url), "utf8");
  assert.equal(js.match(/const VERSION = "([^"]+)"/)[1], DISPLAY_VERSION);
});
test("a display deploy gives every screen a fresh answer that names the live version", async () => {
  const first = await screen(req("/api/screen?key=ppi-1s"));
  const etag = first.headers.get("ETag");
  assert.ok(etag.includes(`-${DISPLAY_VERSION}-`), etag);
  assert.equal((await first.json()).display, DISPLAY_VERSION);
  assert.equal((await screen(req("/api/screen?key=ppi-1s", { headers: { "If-None-Match": etag } }))).status, 304);
  // a tag from before the deploy (another display version) is never "not modified"
  const old = etag.replace(`-${DISPLAY_VERSION}-`, "-2.7.0-");
  assert.equal((await screen(req("/api/screen?key=ppi-1s", { headers: { "If-None-Match": old } }))).status, 200);
});

// ── Round 13: touch screens, first step (25-touch.sql), agent 1.9.0 ──
test("agent 1.9.0's health: firmware, remote support and busy reach the console, only as known values", async () => {
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  await checkin({ health: { firmware: "not-responding", remote: "on", busy: { command: "remote_on", since: 1761235000.4 } } });
  assert.equal(dev.last_health.firmware, "not-responding");
  assert.equal(dev.last_health.remote, "on");
  assert.deepEqual(dev.last_health.busy, { command: "remote_on", since: 1761235000 });
  await checkin({ health: { firmware: "<b>", remote: "maybe", busy: { command: "rm -rf /", since: 1 } } });
  assert.equal(dev.last_health.firmware, null); assert.equal(dev.last_health.remote, null); assert.equal(dev.last_health.busy, null);
  await checkin({ health: { busy: { command: "remote_off", since: "soon" } } });
  assert.equal(dev.last_health.busy, null, "a busy report needs a real start time");
  await checkin({ health: {} });
  const agentPy = readFileSync(new URL("../public/pi/agent.py", import.meta.url), "utf8");
  assert.equal(agentPy.match(/VERSION = "([^"]+)"/)[1], "1.10.0", "the agent on the site is 1.10.0");
  for (const w of ['"not-responding"', 'h["remote"]', 'h["busy"]']) assert.ok(agentPy.includes(w), `the agent reports ${w}`);
  const consoleJs = readFileSync(new URL("../public/console-devices.js", import.meta.url), "utf8");
  for (const w of ["Firmware stuck", "Remote on", "Remote off", "Busy: "]) assert.ok(consoleJs.includes(w), `the Screens list can say ${w}`);
});

test("agent 1.10.0 (16b): the field Wi-Fi setup's last tries reach the Pi panel, tidied, never a password", async () => {
  const dev = fake.T.devices.find((x) => x.serial === PPI2S_SERIAL);
  const tries = Array.from({ length: 7 }, (_, i) => ({ at: 1761570000 + i, ssid: `Net${i}`, ok: i === 6, why: i === 6 ? "" : "Net refused that password." }));
  await checkin({ health: { wifi_setup: [...tries, { at: "soon", ssid: "x" }], password: "secret" } });
  assert.equal(dev.last_health.wifi_setup.length, 5, "the last five only");
  assert.deepEqual(dev.last_health.wifi_setup.at(-1), { at: 1761570006, ssid: "Net6", ok: true, why: "" });
  assert.ok(!JSON.stringify(dev.last_health).includes("secret"), "nothing outside the known fields is kept");
  await checkin({ health: { wifi_setup: [{ at: 1, ssid: "x".repeat(300), ok: "yes", why: "y".repeat(500) }] } });
  assert.deepEqual([dev.last_health.wifi_setup[0].ssid.length, dev.last_health.wifi_setup[0].ok, dev.last_health.wifi_setup[0].why.length], [64, false, 160]);
  await checkin({ health: { wifi_setup: "lots" } });
  assert.equal(dev.last_health.wifi_setup, null);
  await checkin({ health: {} });
  const consoleJs = readFileSync(new URL("../public/console-devices.js", import.meta.url), "utf8");
  assert.ok(consoleJs.includes('row("Field Wi-Fi setup", wifiSetupLine(h))'), "the Pi panel has a Field Wi-Fi setup line");
  const setup = readFileSync(new URL("../public/pi/setup-kiosk.sh", import.meta.url), "utf8");
  assert.ok(setup.includes('RECORD = os.environ.get("LOBBY_WIFI_SETUP_RECORD", "/var/lib/lobby-agent/wifi-setup.json")')
    && readFileSync(new URL("../public/pi/agent.py", import.meta.url), "utf8").includes('"/var/lib/lobby-agent/wifi-setup.json"'),
    "the setup tool writes where the agent reads");
  assert.ok(/rm -rf \/var\/lib\/lobby-agent\s/.test(setup), "--prepare clears the record with the rest of the agent's state");
});

test("round 17: the Screens list follows the Pi panel and a waiting command; a failed refresh keeps what's shown", () => {
  const dev = readFileSync(new URL("../public/console-devices.js", import.meta.url), "utf8");
  const con = readFileSync(new URL("../public/console.js", import.meta.url), "utf8");
  assert.ok(dev.includes("catch { if (!loaded) devices = []; }"), "a failed refresh keeps the last Pi list");
  assert.ok(dev.includes("changed();                                   // and the Screens list behind the panel"), "the panel's refresh redraws the list");
  assert.ok(dev.includes("dlg.onclose = changed"), "closing the panel redraws the list");
  assert.ok(dev.includes('if (!admin || document.hidden || $("dev-dlg")?.open || !(waiting() || Date.now() < fastUntil)) return;'),
    "the list watches only while a command waits, the tab is on screen and no panel is open");
  assert.ok(con.includes("Dev.onChange(() => { Dev.renderNew(S.screens); renderScreens(); });"), "the console hooks the list in");
});

test("round 17b: the Screens list shows each Pi's agent and marks an older one", async () => {
  const { CURRENT_AGENT } = await import("../netlify/functions/agent.mjs");
  const agentPy = readFileSync(new URL("../public/pi/agent.py", import.meta.url), "utf8");
  assert.equal(CURRENT_AGENT, agentPy.match(/VERSION = "([^"]+)"/)[1], "the console's idea of the current agent is the agent the site serves");
  const dev = readFileSync(new URL("../public/console-devices.js", import.meta.url), "utf8");
  assert.ok(dev.includes("Agent ${esc(d.agent_version)} · update") && dev.includes('`<span class="sub">Agent ${esc(d.agent_version)}</span>`'));
  const older = new Function(dev.match(/function agentOlder\(have, want\) \{[\s\S]*?\n  \}/)[0] + "; return agentOlder;")();
  assert.deepEqual([older("1.8.1", "1.10.0"), older("1.9.0", "1.10.0"), older("1.10.0", "1.10.0"), older("1.11.0", "1.10.0"), older("", "1.10.0")], [true, true, false, false, true]);
});

test("round 18: places and promotions on touch screens: a link per place, a QR on its card, the Places button", async () => {
  const { cleanPlaceLists } = await import("../netlify/functions/screen.mjs");
  const { placeUrl } = await import("../netlify/functions/togo.mjs");
  const [l] = cleanPlaceLists([{ heading: "Nearby", items: [{ name: "Park", link: "x".repeat(300) }, { name: "Cafe", link: "  barbermotorsports.com " }] }]);
  assert.equal(l.items[0].link.length, 200, "a link is capped");
  assert.equal(l.items[1].link, "barbermotorsports.com", "and tidied");
  assert.equal(placeUrl("https://example.com/a?b=1"), "https://example.com/a?b=1", "a web address as it is");
  assert.equal(placeUrl("www.barbermotorsports.com"), "https://www.barbermotorsports.com", "a bare domain becomes https");
  assert.equal(placeUrl("6040 Barber Motorsports Pkwy, Leeds, AL"), "https://www.google.com/maps/search/?api=1&query=6040%20Barber%20Motorsports%20Pkwy%2C%20Leeds%2C%20AL", "anything else is an address in maps");
  assert.equal(placeUrl("javascript:alert(1)"), "https://www.google.com/maps/search/?api=1&query=javascript%3Aalert(1)", "never a script link");
  assert.equal(placeUrl(""), "");
  const js = readFileSync(new URL("../public/display.js", import.meta.url), "utf8");
  const togo = readFileSync(new URL("../netlify/functions/togo.mjs", import.meta.url), "utf8");
  const body = (src) => src.match(/function placeUrl\(link\) \{[\s\S]*?\n {0,2}\}/)[0].replace(/\.slice\(0, 200\)/, "").replace(/^export /, "").replace(/\s+/g, " ");
  assert.equal(body(js), body(togo), "the screen and the phone page read a link the same way");
  assert.ok(js.includes('$("places-btn").hidden = !(on && placeLists().length);'), "the Places button only on touch screens with places");
  assert.ok(js.includes('data?.touch ? ` data-l="${it.li}" data-i="${it.start + k}"` : ""'), "the panel's places are tappable only on touch screens");
  assert.ok(js.includes('if (!$("place").hidden || !$("places").hidden) { news.timer = setTimeout(step, 1000); return; }'), "the panel holds its slide while a place is open");
  assert.ok(js.includes("closeCard(); closeKeyboard(); closePlace(); closePlaces();"), "the idle return closes them");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  for (const id of ['id="places-btn"', 'id="places"', 'id="place"']) assert.ok(html.includes(id), id);
});

test("round 18b: the line beside a place's QR is the place's own when given; the button reads Places and Events", async () => {
  const { cleanPlaceLists } = await import("../netlify/functions/screen.mjs");
  const [l] = cleanPlaceLists([{ heading: "Events", items: [{ name: "Vintage Festival", link: "barbermotorsports.com", qrline: "  Get tickets " }, { name: "Long", qrline: "y".repeat(200) }] }]);
  assert.deepEqual([l.items[0].qrline, l.items[1].qrline.length], ["Get tickets", 80]);
  const js = readFileSync(new URL("../public/display.js", import.meta.url), "utf8");
  assert.ok(js.includes("${esc(a.qrline || QR_LINE)}") && js.includes(`const QR_LINE = "Take it with you: scan with your phone's camera";`));
  assert.ok(readFileSync(new URL("../public/index.html", import.meta.url), "utf8").includes("<span>Places and Events</span>"));
  assert.ok(readFileSync(new URL("../public/edit.js", import.meta.url), "utf8").includes('qrline: r.querySelector(".x-qrline").value.trim()'));
});

test("touch settings: off and blank by default, then they reach the screen and change its version", async () => {
  const scr = fake.T.screens.find((x) => x.key === "ppi-1s");
  const first = await screen(req("/api/screen?key=ppi-1s"));
  const d0 = await first.json();
  assert.equal(d0.touch, false); assert.equal(d0.screenInches, null);
  try {
    Object.assign(scr, { touch: true, screen_inches: 13.3 });
    const next = await screen(req("/api/screen?key=ppi-1s", { headers: { "If-None-Match": first.headers.get("ETag") } }));
    assert.equal(next.status, 200, "the change gives the screen a new version");
    const d1 = await next.json();
    assert.equal(d1.touch, true); assert.equal(d1.screenInches, 13.3);
  } finally { Object.assign(scr, { touch: false, screen_inches: null }); }
  const sql = readFileSync(new URL("../supabase/25-touch.sql", import.meta.url), "utf8");
  assert.ok(sql.includes("between 7 and 100") && sql.includes("'touch', s.touch") && sql.includes("s.touch::text"), "25 checks the size and sends both");
  const con = readFileSync(new URL("../public/console.js", import.meta.url), "utf8");
  assert.ok(con.includes("touch,screen_inches") && con.includes('id="s-touch"') && con.includes('id="s-inches"'), "Screen settings has both");
});

test("the touch lockdown is on every screen: no zooming, selecting, dragging or long-press menus", () => {
  const css = readFileSync(new URL("../public/display.css", import.meta.url), "utf8");
  for (const w of ["touch-action: none", "user-select: none", "-webkit-touch-callout: none", "-webkit-user-drag: none", "overscroll-behavior: none"]) assert.ok(css.includes(w), w);
  // DP-11 E1a: the lockdown itself is in screen-core.js, shared by the directory and the layout page; both switch it on
  const core = readFileSync(new URL("../public/screen-core.js", import.meta.url), "utf8");
  for (const w of ['"contextmenu", "selectstart", "dragstart", "gesturestart"', "e.touches.length > 1", "e.ctrlKey"]) assert.ok(core.includes(w), w);
  for (const page of ["display.js", "board.js"]) assert.ok(readFileSync(new URL(`../public/${page}`, import.meta.url), "utf8").includes("C.lockdown();"), page);
  const bcss = readFileSync(new URL("../public/board.css", import.meta.url), "utf8");
  for (const w of ["touch-action: none", "user-select: none", "-webkit-touch-callout: none", "-webkit-user-drag: none", "overscroll-behavior: none"]) assert.ok(bcss.includes(w), `board.css ${w}`);
  assert.ok(DISPLAY_VERSION >= "2.12.0");
});

// ── People under tenants (DP-09 round 14; supabase/26-people.sql) ──
const rest = async (path, { method = "GET", token, body, prefer } = {}) => {
  const r = await fake.handle(new Request(`${SB}/rest/v1/${path}`, { method, body: body ? JSON.stringify(body) : undefined,
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(prefer ? { Prefer: prefer } : {}) } }));
  return { status: r.status, data: r.status === 204 ? null : await r.json().catch(() => null) };
};
/** A second directory in Perimeter Park One (an entrance screen) that also lists Common Bond, and a touch screen for it. */
function entranceFixture() {
  const ppi = fake.T.properties.find((p) => p.name === "Perimeter Park One");
  const did = crypto.randomUUID(), sid = crypto.randomUUID(), tid = crypto.randomUUID();
  fake.T.directories.push({ id: did, property_id: ppi.id, slug: "ppi-entrance-test", title: "Perimeter Park One", subtitle: "", footer_override: null, news_enabled: false, rotate_seconds: 12, weather_enabled: false, map_enabled: false, times_enabled: false, amenities_enabled: false, togo_enabled: true, togo_line: "", togo_code: "PPXTST", created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
  fake.T.screens.push({ id: sid, directory_id: did, key: "ppi-entrance-test", name: "PPI entrance (test)", location_note: "", orientation: "portrait", hardware: {}, last_seen: null, last_report: {}, sizes: {}, no_cec: false, traffic_at: null, hide_powered_by: false, touch: true, screen_inches: 32, created_at: new Date().toISOString() });
  return { ppi, did, sid, tid, cleanup() {
    fake.T.tenants = fake.T.tenants.filter((t) => t.directory_id !== did);
    fake.T.screens = fake.T.screens.filter((x) => x.id !== sid);
    fake.T.directories = fake.T.directories.filter((x) => x.id !== did);
  } };
}

test("people: every tenant has its building's company, the same name in two directories is one company, and people start hidden", async () => {
  const fxr = entranceFixture();
  const editor = await login("editor@barber.test", "editor-pass");
  try {
    const add = await rest("tenants", { method: "POST", token: editor, prefer: "return=representation", body: { id: fxr.tid, directory_id: fxr.did, sort: 0, name: "  common bond   TITLE, llc ", suite: "130 S" } });
    assert.equal(add.status, 201);
    const floor = fake.T.tenants.find((t) => t.name === "Common Bond Title, LLC");
    assert.ok(floor.company_id && add.data[0].company_id === floor.company_id, "one company for the building, whatever the case and spaces");
    assert.ok(fake.T.tenants.every((t) => t.company_id), "every tenant has a company");
    const other = fake.T.tenants.find((t) => t.name === "Secret Tenant Inc.");
    assert.notEqual(fake.T.companies.find((c) => c.id === other.company_id).property_id, fxr.ppi.id);
    const co = fake.T.companies.find((c) => c.id === floor.company_id);
    assert.deepEqual([co.show_people, co.show_title, co.show_phone, co.show_email], [false, true, false, false], "off until the owner turns it on");
    const sql = readFileSync(new URL("../supabase/26-people.sql", import.meta.url), "utf8");
    assert.ok(sql.includes("show_people  boolean not null default false") && sql.includes("show_title   boolean not null default true")
      && sql.includes("show_phone   boolean not null default false") && sql.includes("show_email   boolean not null default false")
      && sql.includes("show         boolean not null default true"), "the fake's defaults are the SQL's");
  } finally { fxr.cleanup(); }
});

test("people: only a touch screen gets them, only with the owner's switch on, only people ticked Show, only the details shown", async () => {
  const fxr = entranceFixture();
  const owner = await login("leighann@barber.test", "owner-pass");
  try {
    await rest("tenants", { method: "POST", token: owner, body: { id: fxr.tid, directory_id: fxr.did, sort: 0, name: "Common Bond Title, LLC", suite: "130 S" } });
    const cid = fake.T.tenants.find((t) => t.id === fxr.tid).company_id;
    const ins = await rest("people", { method: "POST", token: owner, body: [
      { company_id: cid, sort: 10, first_name: "Bea", last_name: "Zimmer", title: "Closer", phone: "x204", email: "bea@cb.example" },
      { company_id: cid, sort: 20, first_name: "Al", last_name: "Young", title: "Escrow", phone: "205-555-0101", email: "al@cb.example" },
      { company_id: cid, sort: 30, first_name: "Hidden", last_name: "Person", show: false }] });
    assert.equal(ins.status, 201);
    const people = async (key, etag) => { const r = await screen(req(`/api/screen?key=${key}`, { headers: etag ? { "If-None-Match": etag } : {} })); return { r, d: r.status === 200 ? await r.json() : null }; };
    const pick = (d) => d.tenants.find((t) => t.name === "Common Bond Title, LLC").people;
    // switch off: no one, anywhere
    let a = await people("ppi-entrance-test");
    assert.deepEqual(pick(a.d), [], "switch off");
    // switch on
    assert.equal((await rest(`companies?id=eq.${cid}`, { method: "PATCH", token: owner, body: { show_people: true } })).status, 204);
    const b = await people("ppi-entrance-test", a.r.headers.get("ETag"));
    assert.equal(b.r.status, 200, "turning the switch on gives the screen a new version");
    assert.deepEqual(pick(b.d), [
      { first: "Bea", last: "Zimmer", title: "Closer", phone: "", email: "", suite: "" },
      { first: "Al", last: "Young", title: "Escrow", phone: "", email: "", suite: "" }], "ticked Show, in order, title only");
    // the display-only directional listing the same company never gets them
    assert.deepEqual(pick((await people("ppi-1s")).d), [], "display-only screen");
    // details: the owner's choice
    await rest(`companies?id=eq.${cid}`, { method: "PATCH", token: owner, body: { show_title: false, show_email: true } });
    const c = await people("ppi-entrance-test", b.r.headers.get("ETag"));
    assert.equal(c.r.status, 200);
    assert.deepEqual(pick(c.d)[0], { first: "Bea", last: "Zimmer", title: "", phone: "", email: "bea@cb.example", suite: "" });
    // a person's edit reaches every screen listing the company: both directories change
    const before = fake.T.directories.filter((x) => ["ppi-entrance-test", "ppi-1s"].includes(x.slug)).map((x) => x.updated_at);
    await new Promise((res) => setTimeout(res, 5));
    const al = fake.T.people.find((x) => x.first_name === "Al");
    await rest(`people?id=eq.${al.id}`, { method: "PATCH", token: owner, body: { show: false } });
    const after = fake.T.directories.filter((x) => ["ppi-entrance-test", "ppi-1s"].includes(x.slug)).map((x) => x.updated_at);
    assert.ok(after.every((t, i) => t > before[i]), "both directories marked changed");
    const e = await people("ppi-entrance-test", c.r.headers.get("ETag"));
    assert.equal(e.r.status, 200); assert.deepEqual(pick(e.d).map((x) => x.first), ["Bea"]);
    // never on the Directory to Go phone page
    const page = await (await togo(req("/d/PPXTST"))).text();
    assert.ok(page.includes("Common Bond") && !page.includes("Zimmer") && !page.includes("bea@cb.example"), "the phone page lists the company, never its people");
    const sql = readFileSync(new URL("../supabase/26-people.sql", import.meta.url), "utf8");
    assert.ok(sql.includes("case when not s.touch then '[]'::jsonb") && sql.includes("co.show_people and pe.show")
      && sql.includes("case when co.show_email then pe.email else '' end"), "the SQL has the same rules");
  } finally { fake.T.people = []; fake.T.companies.forEach((c) => Object.assign(c, { show_people: false, show_title: true, show_phone: false, show_email: false })); fxr.cleanup(); }
});

test("people: the owner's users and 1Point edit them; strangers see nothing; companies come only from the tenant list", async () => {
  const editor = await login("editor@barber.test", "editor-pass");
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const other = fake.T.organizations.find((o) => o.name === "Other Owner LLC").id;
  if (!fake.T.profiles.some((p) => p.email === "stray@other.test")) fake.addUser("stray@other.test", "stray-pass", "org_admin", other, "Stray");
  const stray = await login("stray@other.test", "stray-pass");
  const t = fake.T.tenants.find((x) => x.name === "Common Bond Title, LLC");
  try {
    assert.equal((await rest("people", { method: "POST", token: editor, body: { company_id: t.company_id, first_name: "Front", last_name: "Desk" } })).status, 201, "an owner's editor adds a person");
    assert.equal((await rest("people", { method: "POST", token: editor, body: { company_id: t.company_id, first_name: " ", last_name: "" } })).status, 409, "a blank person is refused");
    assert.equal((await rest("people", { method: "POST", token: editor, body: { company_id: t.company_id, first_name: "X", suite: "12345678901234567" } })).status, 409, "a 17-character suite is refused");
    assert.equal((await rest(`companies?id=eq.${t.company_id}`, { method: "PATCH", token: admin, body: { show_people: true } })).status, 204, "1Point keeps control");
    assert.equal((await rest(`companies?id=eq.${t.company_id}`, { method: "PATCH", token: editor, body: { name: "Renamed by hand" } })).status, 400, "no renaming a company by hand");
    assert.equal((await rest("companies", { method: "POST", token: editor, body: { property_id: fake.T.properties[0].id, name: "Made by hand" } })).status, 403, "no making one by hand");
    const others = fake.T.companies.find((c) => c.property_id !== fake.T.properties.find((p) => p.name === "Perimeter Park One").id && companyOrgName(c) === "Other Owner LLC");
    await rest(`tenants?id=eq.${t.id}`, { method: "PATCH", token: editor, body: { company_id: others.id } });
    assert.notEqual(fake.T.tenants.find((x) => x.id === t.id).company_id, others.id, "a tenant's company comes from its name, not the editor");
    assert.deepEqual((await rest("people?select=*", { token: stray })).data, [], "a stranger sees no people");
    assert.deepEqual((await rest("companies?select=*", { token: stray })).data.filter((c) => c.id === t.company_id), [], "nor Barber's companies");
    assert.equal((await rest("people", { method: "POST", token: stray, body: { company_id: t.company_id, first_name: "Intruder" } })).status, 403);
    await rest(`companies?id=eq.${t.company_id}`, { method: "PATCH", token: stray, body: { show_people: false } });
    assert.equal(fake.T.companies.find((c) => c.id === t.company_id).show_people, true, "a stranger's change does nothing");
    assert.ok(readFileSync(new URL("../supabase/26-people.sql", import.meta.url), "utf8").includes("revoke insert on public.companies from authenticated"));
  } finally { fake.T.people = []; fake.T.companies.forEach((c) => (c.show_people = false)); }
  function companyOrgName(c) { const p = fake.T.properties.find((x) => x.id === c.property_id); return fake.T.organizations.find((o) => o.id === p.org_id)?.name; }
});

test("people: fixing a tenant's name keeps its people; a renamed tenant still listed elsewhere starts a new company", async () => {
  const fxr = entranceFixture();
  const owner = await login("leighann@barber.test", "owner-pass");
  try {
    await rest("tenants", { method: "POST", token: owner, body: { id: fxr.tid, directory_id: fxr.did, sort: 0, name: "Brand New Tenant Co", suite: "400" } });
    const cid = fake.T.tenants.find((t) => t.id === fxr.tid).company_id;
    await rest("people", { method: "POST", token: owner, body: { company_id: cid, first_name: "Kay", last_name: "Lee" } });
    // the editor saves by upsert: a typo fix on the only listing renames the company, people and all
    await rest("tenants", { method: "POST", token: owner, prefer: "resolution=merge-duplicates", body: [{ id: fxr.tid, directory_id: fxr.did, sort: 0, name: "Brand New Tenant Company", suite: "400" }] });
    const t = fake.T.tenants.find((x) => x.id === fxr.tid);
    assert.equal(t.company_id, cid); assert.equal(fake.T.companies.find((c) => c.id === cid).name, "Brand New Tenant Company");
    assert.equal(fake.T.people.filter((x) => x.company_id === cid).length, 1);
    // renaming a tenant that another directory still lists leaves the people with the company the other one lists
    const floor = fake.T.tenants.find((x) => x.name === "Common Bond Title, LLC");
    const shared = floor.company_id;
    await rest("tenants", { method: "POST", token: owner, body: { id: crypto.randomUUID(), directory_id: fxr.did, sort: 10, name: "Common Bond Title, LLC", suite: "130 S" } });
    await rest("people", { method: "POST", token: owner, body: { company_id: shared, first_name: "Stays", last_name: "Put" } });
    await rest(`tenants?id=eq.${floor.id}`, { method: "PATCH", token: owner, body: { name: "Common Bond Title Group" } });
    assert.notEqual(fake.T.tenants.find((x) => x.id === floor.id).company_id, shared);
    assert.equal(fake.T.people.filter((x) => x.company_id === shared).length, 1, "the people stay with the company still listed");
  } finally {
    const floor = fake.T.tenants.find((x) => x.name === "Common Bond Title Group"); if (floor) floor.name = "Common Bond Title, LLC";
    fake.T.people = []; fxr.cleanup();
    for (const t of fake.T.tenants) { const c = fake.T.companies.find((x) => x.id === t.company_id); if (c && c.name.toLowerCase() !== t.name.toLowerCase().trim()) Object.assign(t, { company_id: fake.T.companies.find((x) => x.property_id === c.property_id && x.name.toLowerCase() === t.name.toLowerCase())?.id ?? t.company_id }); }
  }
});

test("people: tidied and capped for the screen; the editor saves them after the tenants and never sets a tenant's company", () => {
  const list = cleanPeople([{ first: "  Ann ", last: "Bee", title: "x".repeat(200), phone: "1", email: "a@b", suite: "9".repeat(30), extra: "no" }, { first: "", last: " " }, null]);
  assert.deepEqual(list, [{ first: "Ann", last: "Bee", title: "x".repeat(80), phone: "1", email: "a@b", suite: "9".repeat(16) }]);
  assert.equal(cleanPeople(Array.from({ length: 300 }, (_, i) => ({ first: `P${i}` }))).length, 200);
  assert.deepEqual(cleanPeople(undefined), []);
  const ed = readFileSync(new URL("../public/edit.js", import.meta.url), "utf8");
  assert.ok(ed.indexOf("await savePeople(d.id)") > ed.indexOf('Auth.db("tenants", { method: "POST"'), "people after tenants");
  assert.ok(!/directory_id: d\.id, sort: i \* 10, name: t\.name[^)]*company_id/.test(ed), "the tenant rows sent carry no company");
  assert.ok(ed.includes("companies?property_id=eq.") && ed.includes('Auth.db("people"') && ed.includes("S.peopleOff = true"), "reads by building; works without 26 run");
});

test("a new directory gets its Directory to Go code from a trigger, not a default the signed-in user would have to run (27)", () => {
  const sql = readFileSync(new URL("../supabase/27-new-directory.sql", import.meta.url), "utf8");
  assert.ok(sql.includes("alter column togo_code drop default"), "no default left");
  assert.ok(/function public\.directories_togo_new\(\)[\s\S]*security definer/.test(sql), "the trigger runs with the database's rights");
  assert.ok(sql.includes("before insert on public.directories"), "on every new directory");
  assert.ok(sql.includes("revoke all on function public.directories_togo_new() from public, anon, authenticated"), "and stays private");
  const check = readFileSync(new URL("../supabase/check-new-directory.sql", import.meta.url), "utf8");
  assert.ok(check.includes("perform set_config('role', 'authenticated', true)"), "the check adds rows as a signed-in user, as the console does");
});

test("the touch directory's settings: idle time per screen (15–300, 45), the keyboard per directory, both reach the screen", async () => {
  const scr = fake.T.screens.find((x) => x.key === "ppi-1s");
  const dir = fake.T.directories.find((x) => x.id === scr.directory_id);
  const first = await screen(req("/api/screen?key=ppi-1s"));
  const d0 = await first.json();
  assert.equal(d0.touchIdle, 45); assert.equal(d0.keyboard, false);
  try {
    Object.assign(scr, { touch: true, touch_idle_s: 90 }); dir.touch_keyboard = true; dir.updated_at = new Date(Date.now() + 1000).toISOString();
    const next = await screen(req("/api/screen?key=ppi-1s", { headers: { "If-None-Match": first.headers.get("ETag") } }));
    assert.equal(next.status, 200);
    const d1 = await next.json();
    assert.equal(d1.touchIdle, 90); assert.equal(d1.keyboard, true); assert.equal(d1.touch, true);
    // only 1Point sets the idle time; the owner's users set the keyboard in the editor
    const admin = await login("scot@1pointusa.com", "admin-pass"), owner = await login("leighann@barber.test", "owner-pass");
    const r1 = await fake.handle(new Request(`${SB}/rest/v1/screens?id=eq.${scr.id}`, { method: "PATCH", headers: { apikey: ANON_KEY, Authorization: `Bearer ${owner}`, "Content-Type": "application/json" }, body: JSON.stringify({ touch_idle_s: 20 }) }));
    assert.notEqual(r1.status, 204, "an owner can't change Screen settings");
    const r2 = await fake.handle(new Request(`${SB}/rest/v1/screens?id=eq.${scr.id}`, { method: "PATCH", headers: { apikey: ANON_KEY, Authorization: `Bearer ${admin}`, "Content-Type": "application/json" }, body: JSON.stringify({ touch_idle_s: 14 }) }));
    assert.equal(r2.status, 409, "14 seconds is refused");
  } finally { Object.assign(scr, { touch: false, touch_idle_s: 45 }); dir.touch_keyboard = false; }
  assert.deepEqual([toPayload({ key: "k", touch_idle_s: 5 }, {}, {}, []).touchIdle, toPayload({ key: "k", touch_idle_s: 999 }, {}, {}, []).touchIdle, toPayload({ key: "k" }, null, null, []).touchIdle], [15, 300, 45]);
  const sql = readFileSync(new URL("../supabase/28-touch-directory.sql", import.meta.url), "utf8");
  assert.ok(sql.includes("touch_idle_s between 15 and 300") && sql.includes("default 45") && sql.includes("touch_keyboard boolean not null default false")
    && sql.includes("'touch_idle_s', s.touch_idle_s") && sql.includes("s.touch_idle_s::text") && sql.includes("'people', case when not s.touch"), "28 keeps round 14's people and adds the idle time");
  const con = readFileSync(new URL("../public/console.js", import.meta.url), "utf8");
  assert.ok(/SCREEN_COLS = "[^"]*,touch_idle_s[,"]/.test(con) && con.includes('id="s-idle"') && con.includes("from 15 to 300"), "Screen settings has the idle time");
  const ed = readFileSync(new URL("../public/edit.js", import.meta.url), "utf8");
  assert.ok(ed.includes("touch_keyboard: !!d.touch_keyboard") && ed.includes('$("kbd-on")'), "the editor saves the keyboard switch");
});

test("the touch directory is only on touch screens: cards, A to Z, the keyboard (company names only) and the idle return", () => {
  const js = readFileSync(new URL("../public/display.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  for (const id of ['id="touchbar"', 'id="kbd-btn"', 'id="az"', 'id="card"', 'id="kbd"']) assert.ok(html.includes(id), id);
  assert.ok(js.includes("if (data?.touch) return fitTouch(u);") && js.includes('if (!data?.touch) return;'), "display-only screens keep the old fit and ignore taps");
  assert.ok(js.includes("(data.tenants || [])[Number(r.dataset.i)]") && !/people[^\n]*includes\(q/.test(js), "the keyboard searches company names, never people");
  assert.ok(js.includes("Number(data.touchIdle) || 45") && js.includes("goIdle"), "back to the directory after the idle time");
  assert.ok(DISPLAY_VERSION >= "2.15.1");
  assert.ok(js.includes("new ResizeObserver") && js.includes("frameSize() !== fittedAt"), "the list refits when its space changes size (15b)");
});

test("the touch keyboard (round 16): keys about 12 mm in a compact block, matches always with room, Show, drag to scroll", () => {
  const js = readFileSync(new URL("../public/display.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/display.css", import.meta.url), "utf8");
  assert.ok(js.includes('data-key="enter">Show</button>') && js.includes('if (k === "enter")'), "an Enter key labelled Show");
  assert.ok(js.includes("if (hits.length === 1) { openCard(hits[0].t); return; }"), "Show with one match opens its card");
  assert.ok(/\.keys-away \.kbd-keys \{ display: none; \}/.test(css) && js.includes("data-kfield"), "Show puts the keys away; the field brings them back");
  assert.ok(css.includes("--key: clamp(calc(var(--u) * 4), calc(var(--finger, 60px) * 0.8), calc(var(--u) * 7))"), "keys about 12 mm, capped");
  assert.ok(css.includes(".kbd-results { list-style: none; flex: 1 1 auto; min-height: calc(var(--key) * 3);"), "the matches always keep room for three");
  assert.ok(js.includes('e.pointerType === "touch"') && js.includes("#stage.scrolling .list-frame, .card-people, .kbd-results"),
    "a finger that reaches the page as a mouse drags the lists; real touch scrolls natively");
  assert.ok(!/people[^\n]*includes\(q/.test(js), "still company names only");
});

test("drive times' status reaches the Pi panel, never Google's minutes or labels (15c)", async () => {
  const scr = fake.T.screens.find((x) => x.key === "ppi-1s");
  const keep = { last_seen: scr.last_seen, last_report: scr.last_report };
  try {
    scr.last_seen = null;
    const sent = JSON.stringify({ s: "ok", n: 3, of: 3, at: "2026-10-26T23:15:00Z", shown: true, times: [{ label: "Birmingham Airport", minutes: 16 }], label: "BJCC", minutes: 17 });
    const r = await screen(req("/api/screen?key=ppi-1s", { headers: { "X-Screen-Size": "1920x1080", "X-Display-Version": DISPLAY_VERSION, "X-Traffic": sent } }));
    assert.equal(r.status, 200);
    assert.deepEqual(scr.last_report.traffic, { s: "ok", n: 3, of: 3, at: "2026-10-26T23:15:00.000Z", shown: true });
    assert.ok(!JSON.stringify(scr.last_report).includes("Airport") && !JSON.stringify(scr.last_report.traffic).includes("16"), "nothing Google returned is kept");
  } finally { Object.assign(scr, keep); }
  const { trafficStatus } = await import("../netlify/functions/screen.mjs");
  assert.deepEqual(trafficStatus('{"s":"off","why":"hours"}'), { s: "off", why: "hours", shown: false });
  assert.deepEqual(trafficStatus('{"s":"off","why":"<script>"}'), { s: "off", why: "switched off", shown: false }, "unknown reasons become plain ones");
  assert.equal(trafficStatus('{"s":"error","why":"<b>x</b> quota"}').why, "bx/b quota");
  assert.equal(trafficStatus("not json"), null); assert.equal(trafficStatus('{"s":"dance"}'), null);
  assert.equal(trafficStatus('{"s":"ok","n":99,"of":-4}').n, 3);
  const js = readFileSync(new URL("../public/display.js", import.meta.url), "utf8");
  assert.ok(js.includes('"X-Traffic": JSON.stringify') && js.includes("traffic.status = null; return;"), "screens without drive times report nothing");
  const dev = readFileSync(new URL("../public/console-devices.js", import.meta.url), "utf8");
  assert.ok(dev.includes('row("Drive times", trafficLine(s))') && dev.includes("weekdays from 6 a.m. to 7 p.m."), "the Pi panel says what the screen reported");
});

// ── Layouts (DP-11, round E1a; supabase/29-layout-engine.sql, public/layout-format.mjs, netlify/functions/layouts.mjs) ──
const LF = await import("../public/layout-format.mjs");
const layoutsFn = (await import("../netlify/functions/layouts.mjs")).default;
const DJ = JSON.parse(readFileSync(new URL("../layouts/donut-joes-pelham.json", import.meta.url), "utf8"));
const lcall = (body, token) => layoutsFn(req("/api/layouts", { method: "POST", body, token }));

test("the layout format: Donut Joe's is clean; what the format doesn't allow is refused in plain words", () => {
  const ok = LF.checkLayout(DJ);
  assert.deepEqual([ok.errors, ok.warnings], [[], []]);
  assert.equal(ok.doc.blocks.length, DJ.blocks.length);
  const bad = LF.checkLayout({ format: 1, orientation: "portrait", grid: { cols: 12, rows: 24 }, theme: { palette: { bg: "red", glow: "#fff" }, fonts: { display: "Comic Sans" } }, script: "x",
    blocks: [{ id: "a", type: "banner", at: { col: 1, row: 1, w: 2, h: 1 } }, { id: "a", type: "text", at: { col: 11, row: 23, w: 3, h: 3 }, style: { color: "#f00" }, content: { html: "<b>" } },
             { id: "b", type: "text", at: { col: 1, row: 1, w: 1, h: 1 }, when: { days: [0, 8], from: "25:00" } }] });
  const msgs = bad.errors.map((e) => e.msg).join(" | ");
  for (const w of ["\"script\" isn't something a layout can say", "bg must be a colour", "\"glow\" isn't a palette colour", "\"Comic Sans\" isn't on the font list", "\"type\" must be one of",
                   "Two blocks share the id", "runs past the grid's 12 columns", "runs past the grid's 24 rows", "\"color\" isn't a style", "\"html\" isn't part of this block", "1 = Monday to 7 = Sunday", "24-hour time"])
    assert.ok(msgs.includes(w), `missing: ${w}\n${msgs}`);
  assert.equal(LF.checkLayout("nope").doc, null);
});

test("the guardrails warn: low contrast, text too small for the screen and distance, blocks overlapping (not ones that take turns)", () => {
  const base = { format: 1, orientation: "portrait", grid: { cols: 12, rows: 24 }, viewing: { inches: 32, metres: 4 }, theme: { palette: { bg: "#ffffff", ink: "#dddddd" } } };
  const r = LF.checkLayout({ ...base, blocks: [
    { id: "pale", type: "text", at: { col: 1, row: 1, w: 12, h: 2 }, style: { size: "m" }, content: { title: "Hard to read" } },
    { id: "tiny", type: "text", at: { col: 1, row: 3, w: 6, h: 2 }, style: { size: "xs", ink: "ink" }, content: { title: "Small", note: "smaller" } },
    { id: "over", type: "text", at: { col: 4, row: 3, w: 6, h: 2 }, style: { size: "xl" }, content: { title: "Over" } },
    { id: "am", type: "text", at: { col: 1, row: 10, w: 6, h: 2 }, when: { from: "06:00", to: "11:00" }, style: { size: "xl" }, content: { title: "Morning" } },
    { id: "pm", type: "text", at: { col: 1, row: 10, w: 6, h: 2 }, when: { from: "11:00", to: "23:00" }, style: { size: "xl" }, content: { title: "Later" } } ] });
  const kinds = (id) => r.warnings.filter((w) => w.where.includes(`"${id}"`)).map((w) => w.kind);
  assert.ok(kinds("pale").includes("contrast"), JSON.stringify(r.warnings));
  assert.ok(kinds("tiny").includes("small"));
  assert.ok(r.warnings.some((w) => w.kind === "overlap" && w.where.includes('"tiny"') && w.where.includes('"over"')));
  assert.ok(!r.warnings.some((w) => w.kind === "overlap" && w.where.includes('"am"')), "blocks that take turns by schedule don't overlap");
  assert.equal(r.errors.length, 0);
  assert.ok(LF.contrast("#000000", "#ffffff") > 20 && LF.contrast("#777777", "#888888") < 1.5);
});

test("when a block shows (days 1 = Monday, times in the building's zone, dates, overnight), today's hours and what's on now", () => {
  const b = (when, on) => ({ when: Array.isArray(when) ? when : when ? [when] : null, on });
  const wed830 = LF.zonedNow(Date.parse("2026-10-28T13:30:00Z"), "America/Chicago");
  assert.deepEqual(wed830, { dow: 3, hm: "08:30", date: "2026-10-28" });
  assert.equal(LF.zonedNow(Date.parse("2026-10-28T13:30:00Z"), "America/New_York").hm, "09:30");
  assert.ok(LF.blockShows(b({ days: [1, 2, 3, 4, 5], from: "06:00", to: "11:00" }), wed830));
  assert.ok(!LF.blockShows(b({ days: [6, 7] }), wed830));
  assert.ok(!LF.blockShows(b({ from: "11:00", to: "14:00" }), wed830));
  assert.ok(LF.blockShows(b({ from: "22:00", to: "09:00" }), wed830), "a schedule past midnight");
  assert.ok(!LF.blockShows(b({ dates: { to: "2026-10-27" } }), wed830) && LF.blockShows(b({ dates: { from: "2026-10-28" } }), wed830));
  assert.ok(!LF.blockShows(b(null, false), wed830), "switched off by hand");
  assert.ok(LF.blockShows(b([{ from: "00:00", to: "01:00" }, { days: [3] }]), wed830), "any of several schedules");
  const hours = [{ days: [2, 3, 4, 5, 6], open: "06:00", close: "18:00" }];
  assert.deepEqual(LF.hoursNow(hours, wed830), { open: true, line: "Open now · until 6 PM", week: ["Tue–Sat · 6 AM – 6 PM"] });
  assert.equal(LF.hoursNow(hours, { dow: 3, hm: "05:00" }).line, "Closed now · opens at 6 AM");
  assert.equal(LF.hoursNow(hours, { dow: 6, hm: "19:00" }).line, "Closed now · opens Tuesday at 6 AM");
  assert.equal(LF.niceDays([1, 3, 5]), "Mon, Wed, Fri"); assert.equal(LF.niceDays([6, 7]), "Sat, Sun"); assert.equal(LF.niceTime("12:00"), "Noon");
  const nn = LF.nowNext([{ days: [1, 2, 3, 4, 5], from: "05:30", to: "06:30", name: "Morning" }, { days: [1, 2, 3, 4, 5], from: "12:00", to: "13:00", name: "Noon" }], { dow: 3, hm: "12:15" });
  assert.equal(nn.now.name, "Noon"); assert.equal(nn.next.name, "Morning"); assert.equal(nn.next.day, "Tomorrow");
});

test("/api/layouts: 1Point only; check keeps the draft; publish refuses problems, asks about warnings, publishes; roll back", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass"), owner = await login("leighann@barber.test", "owner-pass");
  assert.equal((await lcall({ action: "check", doc: DJ })).status, 401);
  assert.equal((await lcall({ action: "check", doc: DJ }, owner)).status, 403);
  const org = fake.T.organizations.find((o) => /Barber/.test(o.name));
  const l = { id: crypto.randomUUID(), org_id: org.id, name: "DJ test", family: "menu", orientation: "portrait", draft: {}, published_version: null, published_at: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  fake.T.layouts.push(l);
  let r = await lcall({ action: "check", doc: JSON.stringify(DJ), layout_id: l.id }, admin);
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { errors: [], warnings: [], offer: [] });
  assert.deepEqual(l.draft, DJ, "kept as the draft");
  r = await lcall({ action: "check", doc: "{ nope", layout_id: l.id }, admin);
  assert.equal(r.status, 400); assert.match((await r.json()).error, /isn't valid JSON/);
  r = await lcall({ action: "publish", layout_id: l.id, doc: { ...DJ, orientation: "landscape" } }, admin);
  assert.equal(r.status, 400); assert.ok((await r.json()).errors.some((e) => /must be "portrait"/.test(e.msg)));
  r = await lcall({ action: "publish", layout_id: l.id, doc: DJ, overflow: ["more"] }, admin);
  assert.equal(r.status, 409, "a preview's overflow is a warning: 1Point is asked");
  assert.equal(l.published_version, null);
  r = await lcall({ action: "publish", layout_id: l.id, doc: DJ, overflow: ["more"], override: true, note: "anyway" }, admin);
  assert.equal(r.status, 200); assert.equal((await r.json()).version, 1);
  const v1 = fake.T.layout_versions.find((v) => v.layout_id === l.id && v.version === 1);
  assert.ok(v1.overridden && v1.checks.warnings.some((w) => w.kind === "overflow") && v1.note === "anyway");
  const changed = JSON.parse(JSON.stringify(DJ)); changed.blocks[0].content.text = "Donut Joe's!";
  r = await lcall({ action: "publish", layout_id: l.id, doc: changed }, admin);
  assert.equal((await r.json()).version, 2);
  r = await lcall({ action: "rollback", layout_id: l.id, version: 1 }, admin);
  assert.equal((await r.json()).version, 3);
  assert.deepEqual(l.draft, DJ); assert.equal(l.published_version, 3);
  assert.equal(fake.T.layout_versions.find((v) => v.layout_id === l.id && v.version === 3).rolled_back_from, 1);
  r = await lcall({ action: "preview", doc: DJ, property_id: fake.T.properties[0].id }, admin);
  const pv = await r.json();
  assert.equal(pv.payload.kind, "layout"); assert.deepEqual(pv.payload.layout.doc, DJ); assert.equal(pv.payload.timezone, fake.T.properties[0].timezone);
});

test("a layout screen's answer: the published version, the building's time zone and weather, no tenants; directory screens as before", async () => {
  const l = fake.T.layouts.find((x) => x.name === "DJ test");
  const scr = fake.T.screens.find((x) => x.orientation === "portrait");
  const keep = { directory_id: scr.directory_id, layout_id: scr.layout_id ?? null, property_id: scr.property_id ?? null };
  const prop = fake.T.properties.find((p) => p.org_id === l.org_id);
  try {
    Object.assign(scr, { directory_id: null, layout_id: l.id, property_id: prop.id });
    const r = await screen(req(`/api/screen?key=${scr.key}`));
    const d = await r.json();
    assert.equal(d.kind, "layout"); assert.equal(d.layout.version, 3); assert.deepEqual(d.layout.doc, DJ);
    assert.equal(d.timezone, prop.timezone); assert.equal(d.weather.enabled, prop.lat != null);
    assert.ok(!("tenants" in d) && !("togo" in d) && d.poweredBy === true && d.display === DISPLAY_VERSION);
    const etag = r.headers.get("etag");
    assert.equal((await screen(req(`/api/screen?key=${scr.key}`, { headers: { "If-None-Match": etag } }))).status, 304);
    const admin = await login("scot@1pointusa.com", "admin-pass");
    const ch = JSON.parse(JSON.stringify(DJ)); ch.blocks[0].content.text = "Changed";
    await lcall({ action: "publish", layout_id: l.id, doc: ch }, admin);
    const again = await screen(req(`/api/screen?key=${scr.key}`, { headers: { "If-None-Match": etag } }));
    assert.equal(again.status, 200, "a new version reaches the screen"); assert.equal((await again.json()).layout.doc.blocks[0].content.text, "Changed");
  } finally { Object.assign(scr, keep); }
  const dir = await (await screen(req("/api/screen?key=ppi-1s"))).json();
  assert.ok(!("kind" in dir) && dir.tenants.length === 5, "a directory screen's answer is unchanged");
});

test("choosing a layout for a screen: the database's rules, in its words, as the console gets them", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const rest = async (path, method, body) => { const r = await fake.handle(new Request(`${SB}/rest/v1/${path}`, { method, body: JSON.stringify(body), headers: { apikey: ANON_KEY, Authorization: `Bearer ${admin}`, "Content-Type": "application/json" } })); return { status: r.status, data: r.status === 204 ? null : await r.json() }; };
  const l = fake.T.layouts.find((x) => x.name === "DJ test");
  const land = fake.T.screens.find((x) => x.orientation === "landscape");
  const prop = fake.T.properties.find((p) => p.org_id === l.org_id);
  let r = await rest(`screens?id=eq.${land.id}`, "PATCH", { directory_id: null, layout_id: l.id, property_id: prop.id });
  assert.match(r.data.message, /is portrait, and this screen's Orientation is Landscape\. Change the screen's Orientation to Portrait first, choose a landscape layout, or give this one a landscape arrangement \("turned"\)\./);
  r = await rest(`screens?id=eq.${land.id}`, "PATCH", { directory_id: land.directory_id, layout_id: l.id, property_id: prop.id, orientation: "portrait" });
  assert.match(r.data.message, /screens_one_content/);
  const other = fake.T.properties.find((p) => p.org_id !== l.org_id);
  r = await rest(`screens?id=eq.${land.id}`, "PATCH", { directory_id: null, layout_id: l.id, property_id: other.id, orientation: "portrait" });
  assert.match(r.data.message, /different account/);
  const sql = readFileSync(new URL("../supabase/29-layout-engine.sql", import.meta.url), "utf8");
  for (const w of ["is %, and this screen''s Orientation is %. Change the screen''s Orientation to % first, or choose a % layout.", "hasn''t been published yet. Publish it on the Layouts tab first.", "belongs to a different account from the layout"])
    assert.ok(sql.includes(w), `29 says: ${w}`);
  // signed-in users can't write the draft or the published version, or call the publish functions
  r = await rest(`layouts?id=eq.${l.id}`, "PATCH", { draft: {} });
  assert.equal(r.status, 403);
  const rp = await fake.handle(new Request(`${SB}/rest/v1/rpc/layout_publish`, { method: "POST", body: "{}", headers: { apikey: ANON_KEY, Authorization: `Bearer ${admin}` } }));
  assert.equal(rp.status, 403);
});

// ── Pictures (DP-11, round E1b; supabase/30-layout-images.sql, netlify/lib/images.mjs, the upload and delete actions) ──
const IMG = await import("../netlify/lib/images.mjs");
const fxb = (f) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url));
const dataUrl = (f, mime) => `data:${mime};base64,${fxb(f).toString("base64")}`;
const COUNTER = JSON.parse(readFileSync(new URL("../layouts/donut-joes-counter-55.json", import.meta.url), "utf8"));

test("pictures are known by their own bytes: WebP (all three kinds), JPEG and PNG, a sensible size, a key from the name", () => {
  for (const [f, mime] of [["picture.webp", "image/webp"], ["picture-lossless.webp", "image/webp"], ["picture-alpha.webp", "image/webp"], ["picture.jpg", "image/jpeg"], ["picture.png", "image/png"]]) {
    const s = IMG.sniffImage(fxb(f));
    assert.deepEqual([s.mime, s.width, s.height], [mime, 320, 200], f);
    assert.equal(IMG.readPicture(dataUrl(f, mime)).width, 320, `${f} is accepted`);
  }
  assert.equal(IMG.sniffImage(Buffer.from("GIF89a" + "x".repeat(40))), null, "a GIF isn't one of them");
  assert.match(IMG.readPicture("data:image/gif;base64,R0lGODlh").error, /WebP, JPEG or PNG/);
  assert.match(IMG.readPicture(dataUrl("picture.png", "image/webp")).error, /don't match its type/, "a PNG called WebP");
  assert.match(IMG.readPicture(dataUrl("picture-tiny.png", "image/png")).error, /8 × 8; each side must be 16 to 4096/);
  assert.match(IMG.readPicture(`data:image/png;base64,${Buffer.alloc(IMG.MAX_BYTES + 10).toString("base64")}`).error, /at most 1024 KB/);
  assert.equal(IMG.pictureKey("Maple Bacon.webp"), "maple-bacon");
  assert.equal(IMG.pictureKey("Worms & Dirt.JPG".toLowerCase()), "worms-and-dirt");
  assert.equal(IMG.pictureKey("  Jalapeño Smokey Joe!! "), "jalapeno-smokey-joe");
  assert.equal(IMG.pictureKey("***"), "");
  const keys = IMG.pictureKeys(COUNTER);
  assert.ok(keys.includes("donut-joes-logo") && keys.includes("maple-bacon") && keys.includes("blue-raspberry-bolt") && keys.includes("gift-cards"));
  assert.ok(!keys.includes("img:maple-bacon") && new Set(keys).size === keys.length, "keys, once each");
});

test("the format's pictures: photos (fit, focus), rotators, a dimmed background; text straight on a picture is warned about", () => {
  const counter = LF.checkLayout(COUNTER);
  assert.deepEqual([counter.errors, counter.warnings], [[], []], "the Donut Joe's counter board is clean");
  const base = { format: 1, orientation: "landscape", grid: { cols: 12, rows: 12 }, blocks: [] };
  const bad = LF.checkLayout({ ...base, blocks: [
    { id: "p", type: "photo", at: { col: 1, row: 1, w: 4, h: 4 }, content: { image: "maple-bacon", fit: "stretch", focus: "middle" } },
    { id: "r", type: "rotator", at: { col: 5, row: 1, w: 4, h: 4 }, content: { seconds: 2, items: [] } },
    { id: "r2", type: "rotator", at: { col: 9, row: 1, w: 3, h: 4 }, content: { items: Array.from({ length: 13 }, () => ({ image: "img:a" })) } }] });
  const said = bad.errors.map((e) => e.msg).join("\n");
  for (const w of [/img:/, /fit/, /focus/, /seconds/, /at most 12/]) assert.match(said, w);
  const onPhoto = LF.checkLayout({ ...base, blocks: [
    { id: "pic", type: "photo", at: { col: 1, row: 1, w: 6, h: 6 }, content: { image: "img:maple-bacon" } },
    { id: "words", type: "text", at: { col: 2, row: 2, w: 3, h: 2 }, layer: 1, style: { size: "l" }, content: { title: "Hello" } },
    { id: "band", type: "text", at: { col: 2, row: 4, w: 3, h: 2 }, layer: 1, style: { size: "l", surface: "panel" }, content: { title: "Hello" } }] });
  assert.ok(onPhoto.warnings.some((w) => w.kind === "photo" && /"words"/.test(w.where)), "text straight on the picture");
  assert.ok(!onPhoto.warnings.some((w) => /"band"/.test(w.where)), "text on a band is fine");
  const bg = (dim) => LF.checkLayout({ ...base, theme: { background: { image: "img:shop", dim } }, blocks: [{ id: "t", type: "text", at: { col: 1, row: 1, w: 8, h: 2 }, style: { size: "xl" }, content: { title: "Hi" } }] });
  assert.ok(bg(30).warnings.some((w) => w.kind === "photo" && /dimmed only 30%/.test(w.msg)));
  assert.ok(!bg(70).warnings.some((w) => w.kind === "photo"));
  assert.equal(bg(undefined).doc.theme.background.dim, 60, "dimmed 60% unless said");
  // blocks in the same place on dates that never meet take turns, so they don't overlap (the fall box, then "Take some home")
  const turns = (to) => LF.checkLayout({ ...base, blocks: [
    { id: "a", type: "text", at: { col: 1, row: 1, w: 4, h: 2 }, style: { size: "l" }, content: { title: "Fall" }, when: { dates: { from: "2026-09-15", to } } },
    { id: "b", type: "text", at: { col: 1, row: 1, w: 4, h: 2 }, style: { size: "l" }, content: { title: "Winter" }, when: { dates: { from: "2026-12-01" } } }] });
  assert.ok(!turns("2026-11-30").warnings.some((w) => w.kind === "overlap"));
  assert.ok(turns("2026-12-05").warnings.some((w) => w.kind === "overlap"), "dates that meet do overlap");
});

test("uploading pictures: 1Point only, a new file every time (never overwritten), a key fixed once made, cached for a year", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass"), owner = await login("leighann@barber.test", "owner-pass");
  const org = fake.T.organizations.find((o) => /Barber/.test(o.name));
  const up = (body, token = admin) => lcall({ action: "upload", org_id: org.id, ...body }, token);
  assert.equal((await up({ name: "Maple Bacon", data: dataUrl("picture.webp", "image/webp") }, owner)).status, 403);
  assert.equal((await up({ name: "Maple Bacon", data: dataUrl("picture.webp", "image/webp") }, null)).status, 401);
  let r = await up({ name: "Maple Bacon", data: dataUrl("picture.webp", "image/webp") });
  assert.equal(r.status, 200);
  const a = (await r.json()).picture;
  assert.equal(a.key, "maple-bacon"); assert.match(a.url, new RegExp(`^/img/${org.id}/maple-bacon-[0-9a-f]{8}\\.webp$`));
  assert.deepEqual([a.width, a.height], [320, 200]);
  const stored = fake.storage.get(`layout-images/${a.url.slice(5)}`);
  assert.ok(stored && stored.mime === "image/webp" && /max-age=31536000/.test(stored.cacheControl), "stored, cached a year");
  r = await up({ name: "Maple Bacon", data: dataUrl("picture.jpg", "image/jpeg") });
  const b = (await r.json()).picture;
  assert.equal(b.key, "maple-bacon-2", "a second Maple Bacon gets its own key"); assert.notEqual(b.url, a.url); assert.match(b.url, /\.jpg$/);
  assert.ok(fake.storage.has(`layout-images/${a.url.slice(5)}`), "the first file is untouched");
  r = await up({ name: "Logo", data: dataUrl("picture-tiny.png", "image/png") });
  assert.equal(r.status, 400); assert.match((await r.json()).error, /each side must be 16 to 4096/);
  r = await up({ name: "!!!", data: dataUrl("picture.png", "image/png") });
  assert.equal(r.status, 400); assert.match((await r.json()).error, /Give the picture a name/);
  r = await lcall({ action: "upload", org_id: crypto.randomUUID(), name: "x", data: dataUrl("picture.png", "image/png") }, admin);
  assert.equal(r.status, 404);
  // signed-in users read their own account's pictures and may only rename them (1Point); nobody changes the file
  const rest = async (path, method, body, token) => { const x = await fake.handle(new Request(`${SB}/rest/v1/${path}`, { method, body: body && JSON.stringify(body), headers: { apikey: ANON_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json", Prefer: "return=representation" } })); return { status: x.status, data: x.status === 204 ? null : await x.json() }; };
  assert.equal((await rest(`layout_images?select=key&org_id=eq.${org.id}`, "GET", null, owner)).data.length, 2, "the owner sees the account's pictures");
  const otherOrg = fake.T.organizations.find((o) => o.id !== org.id);
  if (![...fake.users.values()].some((u) => u.email === "stranger@other.test")) fake.addUser("stranger@other.test", "stranger-pass", "org_admin", otherOrg.id, "Stranger");
  const stranger = await login("stranger@other.test", "stranger-pass");
  assert.equal((await rest(`layout_images?select=key&org_id=eq.${org.id}`, "GET", null, stranger)).data.length, 0, "a stranger sees none");
  assert.equal((await rest(`layout_images?id=eq.${a.id}`, "PATCH", { name: "Maple Bacon (box)" }, admin)).status, 200);
  assert.equal((await rest(`layout_images?id=eq.${a.id}`, "PATCH", { path: "x/y.webp" }, admin)).status, 403, "the file can't be swapped");
  assert.equal((await rest(`layout_images?id=eq.${a.id}`, "PATCH", { name: "mine" }, owner)).status, 403, "1Point names them");
  const sql = readFileSync(new URL("../supabase/30-layout-images.sql", import.meta.url), "utf8");
  assert.ok(sql.includes("1048576") && sql.includes("'image/webp'") && sql.includes("grant update (name)"), "30: the bucket's limit and types; only the name changes");
});

test("a layout's pictures: missing ones are problems, the screen gets each one's address, and one in use can't be removed", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const org = fake.T.organizations.find((o) => /Barber/.test(o.name));
  const pic = fake.T.layout_images.find((i) => i.org_id === org.id && i.key === "maple-bacon");
  const l = { id: crypto.randomUUID(), org_id: org.id, name: "Pictures test", family: "menu", orientation: "landscape", draft: {}, published_version: null, published_at: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  fake.T.layouts.push(l);
  const doc = { format: 1, orientation: "landscape", grid: { cols: 12, rows: 12 }, blocks: [
    { id: "hero", type: "rotator", at: { col: 1, row: 1, w: 6, h: 8 }, content: { items: [{ image: "img:maple-bacon", caption: "Maple Bacon", price: "$1.89" }, { image: "img:not-uploaded" }] } },
    { id: "t", type: "text", at: { col: 7, row: 1, w: 6, h: 3 }, style: { size: "xl" }, content: { title: "Donuts" } }] };
  let r = await lcall({ action: "check", layout_id: l.id, doc }, admin);
  let j = await r.json();
  assert.deepEqual(j.errors.map((e) => e.where), ['picture "img:not-uploaded"']); assert.match(j.errors[0].msg, /Upload it under Pictures, or fix the name/);
  r = await lcall({ action: "publish", layout_id: l.id, doc }, admin);
  assert.equal(r.status, 400, "can't publish with a picture missing");
  doc.blocks[0].content.items.pop();
  r = await lcall({ action: "preview", layout_id: l.id, doc, property_id: fake.T.properties.find((p) => p.org_id === org.id).id }, admin);
  j = await r.json();
  assert.deepEqual(j.payload.images, { "maple-bacon": { url: `/img/${pic.path}`, w: 320, h: 200 } }, "the preview has the picture");
  r = await lcall({ action: "publish", layout_id: l.id, doc }, admin);
  assert.equal((await r.json()).version, 1);
  const scr = fake.T.screens.find((x) => x.orientation === "landscape");
  const keep = { directory_id: scr.directory_id, layout_id: scr.layout_id ?? null, property_id: scr.property_id ?? null };
  try {
    Object.assign(scr, { directory_id: null, layout_id: l.id, property_id: fake.T.properties.find((p) => p.org_id === org.id).id });
    const d = await (await screen(req(`/api/screen?key=${scr.key}`))).json();
    assert.deepEqual(d.images, { "maple-bacon": { url: `/img/${pic.path}`, w: 320, h: 200 } }, "the screen gets only what the layout uses, by address");
    assert.ok(!JSON.stringify(d.images).includes("org_id") && !JSON.stringify(d.images).includes("supabase"), "no storage details");
  } finally { Object.assign(scr, keep); }
  // removing: refused in plain words while a draft or a kept version uses it; otherwise the file goes, then the row (E2c)
  r = await lcall({ action: "delete_image", id: pic.id }, admin);
  assert.equal(r.status, 400); assert.match((await r.json()).error, /part of the layout Pictures test, so only WayTuGo can take it off/);
  const spare = fake.T.layout_images.find((i) => i.org_id === org.id && i.key === "maple-bacon-2");
  r = await lcall({ action: "delete_image", id: spare.id }, admin);
  assert.equal(r.status, 200);
  assert.ok(!fake.T.layout_images.includes(spare) && !fake.storage.has(`layout-images/${spare.path}`), "row and file gone");
  assert.equal((await lcall({ action: "delete_image", id: spare.id }, (await login("leighann@barber.test", "owner-pass")))).status, 403);
});

// ── Take this menu with you (DP-11, round E1c; supabase/31-menu-to-go.sql, netlify/functions/menu.mjs) ──
const menuFn = (await import("../netlify/functions/menu.mjs")).default;
const ORIGIN = (process.env.URL || new URL(SITE).origin).replace(/\/+$/, "");   // the site the phone page takes fonts and pictures from
const { menuFor } = await import("../netlify/functions/screen.mjs");

test("the format's QR block and links: a link is a full web address; a QR code too small to read is warned about; reading order", () => {
  const base = { format: 1, orientation: "landscape", grid: { cols: 24, rows: 13, gap: 16, margin: 30 }, viewing: { inches: 55, metres: 4 } };
  const bad = LF.checkLayout({ ...base, blocks: [
    { id: "a", type: "text", at: { col: 1, row: 1, w: 4, h: 2 }, content: { title: "x", link: "javascript:alert(1)" } },
    { id: "b", type: "items", at: { col: 5, row: 1, w: 4, h: 4 }, content: { items: [{ name: "x", link: "donutjoescoffee.com" }] } },
    { id: "c", type: "qr", at: { col: 9, row: 1, w: 3, h: 3 }, content: { line: "x".repeat(81) } }] });
  assert.equal(bad.errors.filter((e) => /web address written in full/.test(e.msg)).length, 2, "no javascript:, no bare domain");
  assert.ok(bad.errors.some((e) => /at most 80/.test(e.msg)));
  const qr = (w, h) => LF.checkLayout({ ...base, blocks: [{ id: "q", type: "qr", at: { col: 1, row: 1, w, h }, style: { size: "m" }, content: {} }] });
  const small = qr(2, 2).warnings.find((w) => w.kind === "qr");
  assert.ok(small && /reads from at least 1 m/.test(small.msg) && /about 0\.\d m/.test(small.msg), JSON.stringify(small));
  assert.ok(!qr(3, 3).warnings.some((w) => w.kind === "qr"), "3 × 3 cells on a 55\" board is big enough");
  assert.ok(LF.qrSide(qr(3, 3).doc, qr(3, 3).doc.blocks[0]) * LF.mmPerPx(55) >= LF.QR_MIN_MM);
  const order = LF.readingOrder(LF.checkLayout(COUNTER).doc.blocks).map((b) => b.id);
  assert.deepEqual(order.slice(0, 6), ["logo", "hero", "hours", "donuts", "pastries", "party"], "the left column, then the middle");
  assert.ok(order.indexOf("coffee") < order.indexOf("energy") && order.indexOf("energy") < order.indexOf("menu-qr") && order.at(-1) === "weather", order.join(" "));
  const bands = LF.readingOrder([{ id: "z", at: { col: 1, row: 9, w: 12, h: 2 } }, { id: "y", at: { col: 7, row: 3, w: 6, h: 4 } }, { id: "x", at: { col: 1, row: 3, w: 6, h: 6 } }, { id: "w", at: { col: 1, row: 1, w: 12, h: 2 } }]).map((b) => b.id);
  assert.deepEqual(bands, ["w", "x", "y", "z"], "bands top to bottom, columns within a band left to right");
  assert.equal(menuFor("DJ7K2Q").url, "https://waytugo.com/m/DJ7K2Q"); assert.equal(menuFor("bad").url, "");
});

test("the phone menu: only a published layout, as designed, blocks on now in reading order, links in a new tab, opens counted", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const org = fake.T.organizations.find((o) => /Barber/.test(o.name));
  const prop = fake.T.properties.find((p) => p.org_id === org.id);
  const [l] = await (await fake.handle(new Request(`${SB}/rest/v1/layouts`, { method: "POST", body: JSON.stringify({ org_id: org.id, name: "Menu test", family: "menu", orientation: "landscape" }), headers: { apikey: SERVICE_KEY, "Content-Type": "application/json", Prefer: "return=representation" } }))).json();
  const code = fake.T.layouts.find((x) => x.id === l.id).menu_code;
  assert.match(code, /^[A-HJKMNP-Z2-9]{6}$/, "a new layout gets its code");
  let r = await menuFn(req(`/m/${code}`));
  assert.equal(r.status, 404, "not until it's published"); assert.match(await r.text(), /This menu link isn't active/);
  assert.equal((await menuFn(req("/m/nope!!"))).status, 404);
  const doc = { format: 1, orientation: "landscape", grid: { cols: 24, rows: 13 }, viewing: { inches: 55, metres: 4 },
    theme: { palette: { bg: "#fff6ea", ink: "#3a2416" }, fonts: { display: "Oswald", body: "Instrument Sans" } }, blocks: [
      { id: "logo", type: "logo", at: { col: 1, row: 1, w: 7, h: 2 }, content: { image: "img:maple-bacon", text: "Barber's" } },
      { id: "right", type: "items", at: { col: 9, row: 1, w: 8, h: 6 }, style: { size: "l" }, content: { heading: "Coffee", items: [{ name: "Cold Brew", price: "$4.29", link: "https://example.com/cold-brew" }, { name: "Mocha", price: "$5.25", tags: ["sold-out"] }] } },
      { id: "left", type: "text", at: { col: 1, row: 3, w: 7, h: 4 }, style: { size: "l" }, content: { title: "Party boxes <b>", body: "Call ahead", link: "https://example.com/party" } },
      { id: "later", type: "text", at: { col: 1, row: 8, w: 7, h: 2 }, style: { size: "l" }, content: { title: "Next year's special" }, when: { dates: { from: "2099-01-01" } } },
      { id: "clock", type: "clock", at: { col: 17, row: 1, w: 4, h: 2 }, style: { size: "l" }, content: {} },
      { id: "qr", type: "qr", at: { col: 21, row: 1, w: 4, h: 4 }, content: {} }] };
  r = await lcall({ action: "publish", layout_id: l.id, doc, override: true }, admin);
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const before = fake.T.menu_scans.filter((x) => x.layout_id === l.id).reduce((n, x) => n + x.scans, 0);
  r = await menuFn(req(`/m/${code.toLowerCase()}`));
  assert.equal(r.status, 200); assert.equal(r.headers.get("cache-control"), "no-store"); assert.equal(r.headers.get("x-robots-tag"), "noindex");
  const html = await r.text();
  const pic = fake.T.layout_images.find((i) => i.org_id === org.id && i.key === "maple-bacon");
  assert.ok(html.includes(`class="logo" src="${ORIGIN}/img/${pic.path}"`), "the logo picture, from this site by full address");
  assert.ok(html.indexOf("Party boxes &lt;b&gt;") > 0 && html.indexOf("Party boxes") < html.indexOf("Cold Brew"), "the left column first, words escaped");
  assert.ok(html.includes('<a class="more" href="https://example.com/party" target="_blank" rel="noopener">') && html.includes('href="https://example.com/cold-brew" target="_blank" rel="noopener"'), "links open in a new tab");
  assert.ok(html.includes('class="item sold"'), "sold out is shown as sold out");
  assert.ok(!html.includes("Next year's special"), "a block not on now isn't shown");
  assert.ok(!html.includes("b-clock") && !html.includes("LobbyQR"), "no clock or QR code on the phone");
  assert.ok(html.includes(`url("${ORIGIN}/fonts/Oswald-Bold.ttf")`) && html.includes("--bg:#fff6ea"), "the layout's fonts and colours");
  assert.ok(html.includes(`data-src="${ORIGIN}/board.html?menu=${code}"`), "See the board");
  assert.equal(fake.T.menu_scans.filter((x) => x.layout_id === l.id).reduce((n, x) => n + x.scans, 0), before + 1, "the open is counted");
  // See the board: the published layout as a screen's answer, with its menu address; not counted
  r = await menuFn(req(`/api/menu?code=${code}`));
  const p = await r.json();
  assert.equal(p.kind, "layout"); assert.deepEqual(p.layout.doc, doc); assert.equal(p.menu.url, `https://waytugo.com/m/${code}`);
  assert.equal(p.images["maple-bacon"].url, `/img/${pic.path}`); assert.equal(p.timezone, prop.timezone);
  assert.equal(fake.T.menu_scans.filter((x) => x.layout_id === l.id).reduce((n, x) => n + x.scans, 0), before + 1, "See the board isn't another open");
  assert.equal((await menuFn(req("/api/menu?code=ZZZZZZ"))).status, 404);
  // the screen and the preview carry the menu address for the QR block
  r = await lcall({ action: "preview", layout_id: l.id, doc, property_id: prop.id }, admin);
  assert.equal((await r.json()).payload.menu.url, `https://waytugo.com/m/${code}`);
  const scr = fake.T.screens.find((x) => x.orientation === "landscape");
  const keep = { directory_id: scr.directory_id, layout_id: scr.layout_id ?? null, property_id: scr.property_id ?? null };
  try {
    Object.assign(scr, { directory_id: null, layout_id: l.id, property_id: prop.id });
    assert.equal((await (await screen(req(`/api/screen?key=${scr.key}`))).json()).menu.url, `https://waytugo.com/m/${code}`);
  } finally { Object.assign(scr, keep); }
  // the opens, for the console: the account's own users, not strangers
  const owner = await login("leighann@barber.test", "owner-pass"), stranger = await login("stranger@other.test", "stranger-pass");
  const count = async (token) => fake.handle(new Request(`${SB}/rest/v1/rpc/menu_scan_count`, { method: "POST", body: JSON.stringify({ p_layout: l.id }), headers: { apikey: ANON_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }));
  assert.equal((await (await count(owner)).json()).total, before + 1);
  assert.equal((await count(stranger)).status, 403);
  const sql = readFileSync(new URL("../supabase/31-menu-to-go.sql", import.meta.url), "utf8");
  assert.ok(sql.includes("create trigger layouts_menu_new before insert") && !/menu_code set default/.test(sql), "31: the code comes from a trigger, not a default");
});

test("the layout page's files: shared screen code, fonts with their licences, the offline cache, one display version", () => {
  const board = readFileSync(new URL("../public/board.js", import.meta.url), "utf8");
  assert.equal(board.match(/const VERSION = "([^"]+)"/)[1], DISPLAY_VERSION, "board.js and the live display version agree");
  const html = readFileSync(new URL("../public/board.html", import.meta.url), "utf8");
  assert.ok(html.indexOf("/screen-core.js") < html.indexOf("/board.js") && html.includes('type="module"'));
  const idx = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.ok(idx.indexOf("/screen-core.js") > 0 && idx.indexOf("/screen-core.js") < idx.indexOf("/display.js"), "the directory loads the shared code first");
  for (const page of ["display.js", "board.js"]) {
    const js = readFileSync(new URL(`../public/${page}`, import.meta.url), "utf8");
    for (const w of ["C.fetchScreen(VERSION", "C.lockdown()", "C.scheduleNightlyReload()", "C.registerOfflineCache()", "C.showIdentify("]) assert.ok(js.includes(w), `${page}: ${w}`);
  }
  const fonts = readdirSync(new URL("../public/fonts/", import.meta.url));
  for (const [name, f] of Object.entries(LF.FONTS)) {
    for (const [file] of f.files) assert.ok(fonts.includes(file), `${name}: ${file}`);
    assert.ok(fonts.includes(`${f.files[0][0].split("-")[0]}-OFL.txt`), `${name}'s licence`);
  }
  const sw = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
  for (const f of ["/screen-core.js", "/board.html", "/board.js", "/board.css", "/layout-format.mjs"]) assert.ok(sw.includes(`"${f}"`), `offline cache: ${f}`);
  assert.ok(sw.includes(`"directory-v7"`) && sw.includes(`"/menu-format.mjs"`) && sw.includes(`startsWith("/fonts/")`) && sw.includes(`startsWith("/img/")`));
  const toml = readFileSync(new URL("../netlify.toml", import.meta.url), "utf8");
  assert.ok(/for = "\/\*\.mjs"[\s\S]*?Content-Type = "text\/javascript/.test(toml), "the module is served as JavaScript");
  assert.ok(/from = "\/img\/\*"\s+to = "https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/public\/layout-images\/:splat"\s+status = 200\s+force = true/.test(toml), "pictures come through /img/ from the bucket");
  assert.ok(/for = "\/img\/\*"[\s\S]*?max-age=31536000, immutable/.test(toml), "and are cached a year");
});

// ── Menus (DP-12, round E2a; supabase/32-menus.sql, public/menu-format.mjs) ──
const MF = await import("../public/menu-format.mjs");
const SPEC = { lists: [
  { key: "donuts", name: "Donuts", kind: "items", room: 3, fields: ["name", "price", "image", "tags"], caps: { name: 20 }, groupPrice: true },
  { key: "feat", name: "Featured", kind: "items", room: 4, fields: ["name", "line", "price", "image"] },
  { key: "hours", name: "Hours", kind: "hours", room: 2, note: true },
  { key: "party", name: "Party box", kind: "text", fields: ["title", "body", "link"] }] };
const asUser = async (token, fn, body) => fake.handle(new Request(`${SB}/rest/v1/rpc/${fn}`, { method: "POST", body: JSON.stringify(body), headers: { apikey: ANON_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }));
const svc = (path, method = "GET", body) => fake.handle(new Request(`${SB}/rest/v1/${path}`, { method, body: body ? JSON.stringify(body) : undefined, headers: { apikey: SERVICE_KEY, "Content-Type": "application/json", Prefer: "return=representation" } }));

test("menus: the lists 1Point sets up and what a customer saves are checked in plain words (the room is a menu expansion)", () => {
  assert.deepEqual(MF.checkMenuSpec(SPEC).errors, []);
  const bad = (spec) => MF.checkMenuSpec({ lists: [spec] }).errors.map((e) => e.msg).join(" ");
  assert.match(bad({ key: "x", name: "X", kind: "items", room: 61, fields: ["name"] }), /room.*1 to 60/);
  assert.match(bad({ key: "x", name: "X", kind: "items", room: 4, fields: ["price"] }), /always has "name"/);
  assert.match(bad({ key: "x", name: "X", kind: "text", room: 2, fields: ["title"] }), /room for 1/);
  assert.match(bad({ key: "x", name: "X", kind: "items", room: 4, fields: ["name"], caps: { name: 200 } }), /caps.name.*4 to 80/);
  assert.match(bad({ key: "X!", name: "X", kind: "items", room: 4, fields: ["name"] }), /lowercase letters/);
  const spec = MF.checkMenuSpec(SPEC).spec;
  const ok = { lists: { donuts: { price: "$1.89 each", entries: [{ id: "aaaa01", name: "Maple Bacon", tags: ["favorite"], image: "img:maple-bacon" }] }, hours: { note: "Exit 242", entries: [{ id: "hhhh01", days: [2, 3], open: "06:00", close: "18:00" }] }, party: { entries: [{ id: "pppp01", title: "Party boxes", link: "https://example.com" }] } } };
  assert.deepEqual(MF.checkMenuContent(spec, ok, { images: new Set(["maple-bacon"]) }).errors, []);
  const why = (c, images) => MF.checkMenuContent(spec, c, { images }).errors.map((e) => `${e.where}: ${e.msg}`).join(" | ");
  assert.match(why({ lists: { donuts: { entries: [1, 2, 3, 4].map((i) => ({ id: `ab${i}cd`, name: `D${i}` })) } } }), /"Donuts" has room for 3; this has 4\. More room is a menu expansion: ask WayTuGo\./);
  assert.match(why({ lists: { donuts: { entries: [{ id: "aaaa01", name: "A name that is far too long" }] } } }), /"Donuts", item 1 \("A name that is far too long"\): Name is 27 characters; this list has room for 20\./);
  assert.match(why({ lists: { donuts: { entries: [{ id: "aaaa01", name: "A", line: "x" }] } } }), /no description box \(WayTuGo can add one\)/);
  assert.match(why({ lists: { donuts: { entries: [{ id: "aaaa01", name: "A", image: "img:not-here" }] } } }, new Set()), /isn't in this account's pictures/);
  assert.match(why({ lists: { donuts: { entries: [{ id: "aaaa01", name: " " }] } } }), /An item needs a name/);
  assert.match(why({ lists: { donuts: { entries: [{ id: "aaaa01", name: "A", tags: ["sold-out"] }] } } }), /Tags are from/);
  assert.match(why({ lists: { hours: { entries: [{ id: "hhhh01", days: [], open: "06:00", close: "18:00" }] } } }), /Choose at least one day/);
  assert.match(why({ lists: { nope: { entries: [] } } }), /There's no list "nope"/);
  assert.match(why({ lists: { party: { entries: [{ id: "pppp01", title: "A" }, { id: "pppp02", title: "B" }] } } }), /has room for 1/);
  assert.match(why({ lists: { party: { entries: [{ id: "pppp01", title: "A", link: "javascript:alert(1)" }] } } }), /web link/);
});

test("menus: the database says the same rules (sizes, rooms, tags) as the menu format", () => {
  const sql = readFileSync(new URL("../supabase/32-menus.sql", import.meta.url), "utf8");
  for (const [f, n] of Object.entries(MF.FIELD_MAX)) assert.ok(sql.includes(`"${f}": ${n}`), `${f} ${n} in the SQL`);
  assert.ok(sql.includes("when 'items' then 60 when 'text' then 1 else 14") && MF.KINDS.items.maxRoom === 60 && MF.KINDS.hours.maxRoom === 14);
  for (const t of Object.keys(MF.ITEM_TAGS)) assert.ok(sql.includes(`'"${t}"'`), `tag ${t}`);
  assert.ok(sql.includes("length(c ->> 'price') > 24") && MF.GROUP_PRICE_MAX === 24 && sql.includes("length(c ->> 'note') > 80") && MF.NOTE_MAX === 80);
});

test("menus: a board draws its lists: only what's shown, sold out today marked (tomorrow it's back), an empty list off, the room kept", () => {
  const doc = LF.checkLayout({ format: 1, orientation: "landscape", grid: { cols: 12, rows: 12 }, blocks: [
    { id: "d", type: "items", at: { col: 1, row: 1, w: 6, h: 6 }, content: { heading: "Donuts", list: "donuts" } },
    { id: "f", type: "rotator", at: { col: 7, row: 1, w: 6, h: 6 }, content: { list: "feat" } },
    { id: "h", type: "hours", at: { col: 1, row: 7, w: 6, h: 3 }, content: { heading: "Hours", list: "hours" } },
    { id: "p", type: "text", at: { col: 7, row: 7, w: 6, h: 3 }, content: { kicker: "Parties", list: "party" } }] }, { lists: SPEC.lists });
  assert.deepEqual(doc.errors, []);
  const menu = { spec: SPEC, content: { lists: {
    donuts: { price: "$1.89 each", entries: [{ id: "a1a1", name: "Maple", tags: ["new"] }, { id: "a2a2", name: "Glazed", soldOut: "2026-10-29" }, { id: "a3a3", name: "Secret", hidden: true }] },
    feat: { entries: [{ id: "f1f1", name: "Fritter", image: "img:apple-fritter", price: "$4.49", soldOut: "2026-10-29" }, { id: "f2f2", name: "Rolls", line: "Soft", image: "img:rolls" }] },
    hours: { note: "Exit 242", entries: [{ id: "h1h1", days: [2, 3], open: "06:00", close: "18:00" }] } } } };
  const on = MF.applyMenu(doc.doc, menu, "2026-10-29", { room: true });
  const b = (id) => on.blocks.find((x) => x.id === id);
  assert.deepEqual(b("d").content.items.map((x) => [x.name, x.tags]), [["Maple", ["new"]], ["Glazed", ["sold-out"]]]);
  assert.equal(b("d").content.price, "$1.89 each"); assert.equal(b("d").content.room, 3); assert.equal(b("d").content.heading, "Donuts");
  assert.deepEqual(b("f").content.items.map((x) => x.caption), ["Rolls"], "a featured item sold out today steps out of the turns");
  assert.deepEqual(b("h").content.hours, [{ days: [2, 3], open: "06:00", close: "18:00" }]); assert.equal(b("h").content.note, "Exit 242");
  assert.equal(b("p").on, false, "an empty list's box is left out"); assert.equal(b("p").content.kicker, "Parties");
  const next = MF.applyMenu(doc.doc, menu, "2026-10-30");
  assert.deepEqual(next.blocks.find((x) => x.id === "d").content.items[1].tags, [], "the next day it's back");
  assert.equal(next.blocks.find((x) => x.id === "d").content.room, undefined, "no room on the phone");
  assert.equal(MF.applyMenu(doc.doc, null, "2026-10-29").blocks.every((x) => x.on === false), true, "no menu: blocks on lists show nothing");
  // a layout and its menu: lists checked, and the content a list gives can't also be written in the layout
  const why = (blocks, lists) => LF.checkLayout({ format: 1, orientation: "landscape", grid: { cols: 12, rows: 12 }, blocks }, { lists }).errors.map((e) => e.msg).join(" | ");
  const blk = (content, type = "items") => [{ id: "d", type, at: { col: 1, row: 1, w: 6, h: 6 }, content }];
  assert.match(why(blk({ list: "donuts" }), null), /this layout has no menu yet/);
  assert.match(why(blk({ list: "nope" }), SPEC.lists), /There's no list "nope"/);
  assert.match(why(blk({ list: "hours" }), SPEC.lists), /"hours" is a hours list; a items block shows an items list|is a hours list/);
  assert.match(why(blk({ list: "donuts", items: [{ name: "x" }] }), SPEC.lists), /come from the menu; take it out of the layout/);
  assert.deepEqual(LF.checkLayout({ format: 1, orientation: "landscape", grid: { cols: 12, rows: 12 }, blocks: blk({ list: "donuts" }) }).errors, [], "a screen drawing a published version doesn't need the menu to check it");
  // the guardrail judges a list block by what its list may hold (a tag can be added any day)
  const small = LF.checkLayout({ format: 1, orientation: "landscape", grid: { cols: 12, rows: 12 }, viewing: { inches: 32, metres: 4 }, blocks: [{ id: "d", type: "items", at: { col: 1, row: 1, w: 6, h: 6 }, style: { size: "l" }, content: { list: "donuts" } }] }, { lists: SPEC.lists });
  assert.ok(small.warnings.some((w) => w.kind === "small"), JSON.stringify(small.warnings));
});

test("menus: Make lists from the Donut Joe's counter board: names, rooms, only the boxes it uses, a lone photo stays the layout's", () => {
  const { spec, content, doc, made } = MF.extractMenu(COUNTER);
  assert.deepEqual(MF.checkMenuSpec(spec).errors, []);
  assert.deepEqual(MF.checkMenuContent(MF.checkMenuSpec(spec).spec, content).errors, []);
  assert.deepEqual(made, ["hero", "hours", "donuts", "pastries", "party", "coffee", "energy", "fall", "take-home", "foot"]);
  const L = Object.fromEntries(spec.lists.map((l) => [l.key, l]));
  assert.deepEqual([L.hero.name, L.party.name, L.foot.name, L.donuts.name, L.energy.name], ["Featured pictures", "Announcement", "Bottom line", "Handmade every morning", "Jammin' Joe's"]);
  assert.deepEqual([L.donuts.room, L.pastries.room, L.coffee.room, L.fall.room, L.hours.room], [16, 8, 8, 4, 2]);
  assert.deepEqual(L.donuts.fields, ["name", "tags"]); assert.ok(L.donuts.groupPrice && L.energy.groupPrice);
  assert.deepEqual(L.coffee.fields, ["name", "line", "price", "link"]); assert.equal(L.party.kind, "text"); assert.equal(L.hours.kind, "hours");
  assert.equal(content.lists.donuts.price, "$1.89 each"); assert.equal(content.lists.energy.price, "$4.99"); assert.equal(content.lists.donuts.entries.length, 12);
  assert.equal(content.lists.hero.entries[0].name, "Maple Bacon"); assert.equal(content.lists.hero.entries[0].image, "img:maple-bacon");
  const d = (id) => doc.blocks.find((b) => b.id === id);
  assert.deepEqual(d("donuts").content, { heading: "Handmade every morning", columns: 2, list: "donuts" });
  assert.ok(!d("fall-pic").content.list && d("fall-pic").content.image, "the photo stays");
  assert.deepEqual(LF.checkLayout(doc, { lists: spec.lists }).errors, []);
  const drawn = MF.applyMenu(LF.checkLayout(doc).doc, { spec, content }, "2026-10-29");
  assert.deepEqual(drawn.blocks.find((b) => b.id === "coffee").content.items, LF.checkLayout(COUNTER).doc.blocks.find((b) => b.id === "coffee").content.items.map((it) => ({ ...it, tags: [] })), "the same board as before");
});

test("M1b: Sold out and Hide save on a tap (menu_switch): just that item, in the menu as it is now; two phones at once both kept; a new revision; a stranger, an unknown item and another day refused", async () => {
  const org = fake.T.organizations.find((o) => /Barber/.test(o.name));
  const admin = await login("scot@1pointusa.com", "admin-pass"), owner = await login("leighann@barber.test", "owner-pass"), editor = await login("editor@barber.test", "editor-pass");
  if (!fake.T.profiles.some((p) => p.email === "stranger2@other.test")) fake.addUser("stranger2@other.test", "x-pass", "org_admin", fake.T.organizations.find((o) => o.name === "Other Owner LLC").id, "Stranger");
  const stranger = await login("stranger2@other.test", "x-pass");
  let r = await fake.handle(new Request(`${SB}/rest/v1/menus`, { method: "POST", body: JSON.stringify({ org_id: org.id, name: "Switch menu", spec: SPEC }), headers: { apikey: ANON_KEY, Authorization: `Bearer ${admin}`, Prefer: "return=representation" } }));
  const [m] = await r.json();
  r = await asUser(owner, "menu_save", { p_menu: m.id, p_base_rev: 0, p_content: { lists: { donuts: { entries: [{ id: "sw0001", name: "Baked Ziti" }, { id: "sw0002", name: "Anchovy" }] } } } });
  assert.equal((await r.json()).rev, 1);
  const today = new Date().toISOString().slice(0, 10);
  // two phones, one after the other with no reload between: both kept, each a revision
  r = await asUser(owner, "menu_switch", { p_menu: m.id, p_list: "donuts", p_entry: "sw0001", p_what: "sold", p_on: true, p_today: today });
  assert.equal(r.status, 200); const a = await r.json(); assert.equal(a.rev, 2); assert.equal(a.entry.soldOut, today);
  r = await asUser(editor, "menu_switch", { p_menu: m.id, p_list: "donuts", p_entry: "sw0002", p_what: "hidden", p_on: true, p_today: today });
  assert.equal((await r.json()).rev, 3);
  const es = () => fake.T.menus.find((x) => x.id === m.id).content.lists.donuts.entries;
  assert.equal(es()[0].soldOut, today); assert.equal(es()[1].hidden, true);
  const revs = fake.T.menu_revisions.filter((x) => x.menu_id === m.id);
  assert.deepEqual(revs.map((x) => [x.rev, x.by_name]), [[1, "Leigh Ann"], [2, "Leigh Ann"], [3, "Front Desk"]]);
  assert.ok(MF.menuChanges(SPEC, revs[0].content, revs[1].content).some((l) => /Baked Ziti/.test(l) && /sold out/i.test(l)), JSON.stringify(MF.menuChanges(SPEC, revs[0].content, revs[1].content)));
  // off again
  r = await asUser(owner, "menu_switch", { p_menu: m.id, p_list: "donuts", p_entry: "sw0001", p_what: "sold", p_on: false, p_today: today });
  assert.equal(r.status, 200); assert.ok(!("soldOut" in es()[0]));
  // a Save from a page opened before the taps is refused as stale (the editor then keeps the taps and saves again)
  r = await asUser(owner, "menu_save", { p_menu: m.id, p_base_rev: 1, p_content: { lists: { donuts: { entries: [{ id: "sw0001", name: "Baked Ziti" }] } } } });
  assert.equal(r.status, 409);
  // refused: a stranger, an item that isn't there, another day, another switch
  r = await asUser(stranger, "menu_switch", { p_menu: m.id, p_list: "donuts", p_entry: "sw0001", p_what: "sold", p_on: true, p_today: today });
  assert.equal(r.status, 403);
  r = await asUser(owner, "menu_switch", { p_menu: m.id, p_list: "donuts", p_entry: "nope01", p_what: "sold", p_on: true, p_today: today });
  assert.equal(r.status, 404); assert.match((await r.json()).message, /isn't on the menu any more/);
  r = await asUser(owner, "menu_switch", { p_menu: m.id, p_list: "donuts", p_entry: "sw0001", p_what: "sold", p_on: true, p_today: "2026-01-01" });
  assert.equal(r.status, 400);
  r = await asUser(owner, "menu_switch", { p_menu: m.id, p_list: "donuts", p_entry: "sw0001", p_what: "price", p_on: true, p_today: today });
  assert.equal(r.status, 400);
  // a full maintenance plan: the customer's taps are refused too
  fake.T.menus.find((x) => x.id === m.id).customer_edit = false;
  r = await asUser(owner, "menu_switch", { p_menu: m.id, p_list: "donuts", p_entry: "sw0001", p_what: "sold", p_on: true, p_today: today });
  assert.equal(r.status, 403);
});

test("menus: saving as the signed-in user: owner and editor go live and are named; a stranger, a stale save and past the room are refused; Restore", async () => {
  const org = fake.T.organizations.find((o) => /Barber/.test(o.name));
  const admin = await login("scot@1pointusa.com", "admin-pass"), owner = await login("leighann@barber.test", "owner-pass"), editor = await login("editor@barber.test", "editor-pass");
  fake.addUser("stranger@other.test", "x-pass", "org_admin", fake.T.organizations.find((o) => o.name === "Other Owner LLC").id, "Stranger");
  const stranger = await login("stranger@other.test", "x-pass");
  // 1Point makes a menu (signed in); an owner can't
  let r = await fake.handle(new Request(`${SB}/rest/v1/menus`, { method: "POST", body: JSON.stringify({ org_id: org.id, name: "Test menu", spec: SPEC }), headers: { apikey: ANON_KEY, Authorization: `Bearer ${owner}`, Prefer: "return=representation" } }));
  assert.equal(r.status, 403);
  r = await fake.handle(new Request(`${SB}/rest/v1/menus`, { method: "POST", body: JSON.stringify({ org_id: org.id, name: "Test menu", spec: SPEC, content: { lists: {} } }), headers: { apikey: ANON_KEY, Authorization: `Bearer ${admin}`, Prefer: "return=representation" } }));
  assert.equal(r.status, 403, "not even 1Point writes the content directly");
  r = await fake.handle(new Request(`${SB}/rest/v1/menus`, { method: "POST", body: JSON.stringify({ org_id: org.id, name: "Test menu", spec: SPEC }), headers: { apikey: ANON_KEY, Authorization: `Bearer ${admin}`, Prefer: "return=representation" } }));
  const [m] = await r.json();
  assert.equal(m.rev, 0); assert.equal(m.customer_edit, true);
  const c1 = { lists: { donuts: { price: "$1.89 each", entries: [{ id: "aaaa01", name: "Maple" }] } } };
  r = await asUser(owner, "menu_save", { p_menu: m.id, p_base_rev: 0, p_content: c1 });
  assert.equal(r.status, 200); assert.equal((await r.json()).rev, 1);
  r = await asUser(editor, "menu_save", { p_menu: m.id, p_base_rev: 1, p_content: { lists: { donuts: { price: "$1.99 each", entries: [{ id: "aaaa01", name: "Maple" }] } } } });
  assert.equal((await r.json()).rev, 2);
  const revs = fake.T.menu_revisions.filter((x) => x.menu_id === m.id);
  assert.deepEqual(revs.map((x) => [x.rev, x.by_name, x.by_1point]), [[1, "Leigh Ann", false], [2, "Front Desk", false]]);
  assert.deepEqual(MF.menuChanges(SPEC, revs[0].content, revs[1].content), ["Donuts: list price $1.89 each → $1.99 each"]);
  r = await asUser(owner, "menu_save", { p_menu: m.id, p_base_rev: 1, p_content: c1 });
  assert.equal(r.status, 409); assert.match((await r.json()).message, /Someone else saved this menu after you opened it \(Front Desk\)/);
  r = await asUser(owner, "menu_save", { p_menu: m.id, p_base_rev: 2, p_content: { lists: { donuts: { entries: [1, 2, 3, 4].map((i) => ({ id: `ab${i}cd`, name: `D${i}` })) } } } });
  assert.equal(r.status, 400); assert.match((await r.json()).message, /room for 3.*menu expansion: ask WayTuGo/);
  r = await asUser(stranger, "menu_save", { p_menu: m.id, p_base_rev: 2, p_content: c1 });
  assert.equal(r.status, 403);
  r = await fake.handle(new Request(`${SB}/rest/v1/menus?id=eq.${m.id}&select=id`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${stranger}` } }));
  assert.deepEqual(await r.json(), [], "a stranger doesn't see it");
  r = await asUser(owner, "menu_restore", { p_menu: m.id, p_rev: 1, p_base_rev: 2 });
  assert.equal((await r.json()).rev, 3);
  assert.deepEqual(fake.T.menus.find((x) => x.id === m.id).content, c1);
  assert.equal(fake.T.menu_revisions.find((x) => x.menu_id === m.id && x.rev === 3).restored_from, 1);
  // a full maintenance plan: only 1Point
  fake.T.menus.find((x) => x.id === m.id).customer_edit = false;
  r = await asUser(owner, "menu_save", { p_menu: m.id, p_base_rev: 3, p_content: c1 });
  assert.equal(r.status, 403); assert.match((await r.json()).message, /WayTuGo keeps this menu up to date/);
  r = await asUser(admin, "menu_save", { p_menu: m.id, p_base_rev: 3, p_content: c1 });
  assert.equal((await r.json()).rev, 4); assert.equal(fake.T.menu_revisions.at(-1).by_1point, true);
});

test("menus: Make lists (1Point only), the board and phone menu get the lists (hidden ones never leave the site), a save reaches the screen", async () => {
  const org = fake.T.organizations.find((o) => /Barber/.test(o.name));
  const prop = fake.T.properties.find((p) => p.org_id === org.id);
  const admin = await login("scot@1pointusa.com", "admin-pass"), owner = await login("leighann@barber.test", "owner-pass");
  const [l] = await (await svc("layouts", "POST", { org_id: org.id, name: "Counter test", family: "menu", orientation: "landscape" })).json();
  for (const k of ["donut-joes-logo", "maple-bacon", "apple-fritter", "cinnamon-rolls", "smokey-joes", "blue-raspberry-bolt", "pumpkin-spice-cake", "gift-cards"])
    if (!fake.T.layout_images.some((i) => i.org_id === org.id && i.key === k)) await svc("layout_images", "POST", { org_id: org.id, key: k, name: k, path: `${org.id}/${k}-1a2b3c4d.webp`, mime: "image/webp", width: 800, height: 600, bytes: 5000 });
  let r = await lcall({ action: "check", layout_id: l.id, doc: COUNTER }, admin);
  assert.deepEqual((await r.json()).errors, []);
  r = await lcall({ action: "make_menu", layout_id: l.id }, owner);
  assert.equal(r.status, 403, "1Point only");
  r = await lcall({ action: "make_menu", layout_id: l.id, rooms: { donuts: 16, pastries: 7, coffee: 2 }, names: { foot: "Bottom line (shop)" } }, admin);
  assert.equal(r.status, 400, "a room below what's in a list"); assert.match((await r.json()).error, /has 6 entries now/);
  r = await lcall({ action: "make_menu", layout_id: l.id, rooms: { donuts: 16, pastries: 7 }, names: { foot: "Bottom line (shop)" } }, admin);
  const made = await r.json();
  assert.equal(r.status, 200, JSON.stringify(made));
  const lay = fake.T.layouts.find((x) => x.id === l.id), menu = fake.T.menus.find((x) => x.id === made.menu_id);
  assert.equal(lay.menu_id, menu.id); assert.equal(menu.spec.lists.find((x) => x.key === "pastries").room, 7);
  assert.equal(menu.spec.lists.find((x) => x.key === "foot").name, "Bottom line (shop)");
  assert.equal((await lcall({ action: "make_menu", layout_id: l.id }, admin)).status, 400, "nothing left to turn into lists");
  // publish the bound draft; the check knows the menu's lists
  const bad = JSON.parse(JSON.stringify(lay.draft)); bad.blocks.find((b) => b.id === "donuts").content.list = "nope";
  assert.match(JSON.stringify((await (await lcall({ action: "check", layout_id: l.id, doc: bad }, admin)).json()).errors), /no list \\"nope\\"/);
  r = await lcall({ action: "publish", layout_id: l.id, doc: lay.draft, override: true }, admin);
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const pv = await (await lcall({ action: "preview", layout_id: l.id, doc: lay.draft, property_id: prop.id }, admin)).json();
  assert.equal(pv.payload.lists.content.lists.donuts.entries.length, 12, "the preview carries the menu");
  const scr = fake.T.screens.find((x) => x.orientation === "landscape" && x.directory_id);
  const keep = { directory_id: scr.directory_id, layout_id: scr.layout_id ?? null, property_id: scr.property_id ?? null };
  try {
    Object.assign(scr, { directory_id: null, layout_id: l.id, property_id: prop.id });
    const first = await screen(req(`/api/screen?key=${scr.key}`));
    const d = await first.json();
    assert.equal(d.lists.spec.lists.find((x) => x.key === "donuts").room, 16);
    assert.deepEqual(Object.keys(d.lists.spec.lists[0]).sort(), ["groupPrice", "key", "kind", "note", "room", "schedule"], "screens get only what they draw with");
    const content = JSON.parse(JSON.stringify(menu.content));
    content.lists.donuts.entries.push({ id: "zzz001", name: "Secret donut", hidden: true }, { id: "zzz002", name: "Lemon Curd", image: "img:gift-cards" });
    r = await asUser(owner, "menu_save", { p_menu: menu.id, p_base_rev: menu.rev, p_content: content });
    assert.equal(r.status, 400, "a picture on a list without a picture box"); 
    content.lists.donuts.entries.pop(); content.lists.donuts.entries.push({ id: "zzz002", name: "Lemon Curd" });
    r = await asUser(owner, "menu_save", { p_menu: menu.id, p_base_rev: menu.rev, p_content: content });
    assert.equal(r.status, 200);
    const again = await screen(req(`/api/screen?key=${scr.key}`, { headers: { "If-None-Match": first.headers.get("etag") } }));
    assert.equal(again.status, 200, "a save reaches the screen");
    const d2 = await again.json();
    assert.ok(d2.lists.content.lists.donuts.entries.some((e) => e.name === "Lemon Curd") && !JSON.stringify(d2).includes("Secret donut"), "hidden never leaves the site");
    assert.ok(d2.images["maple-bacon"], "the pictures the lists use");
    const html = await (await menuFn(req(`/m/${lay.menu_code}`))).text();
    assert.ok(html.includes("Lemon Curd") && html.includes("$1.89 each") && !html.includes("Secret donut") && html.includes("Jammin&#39;"), "the phone menu");
    const see = await (await menuFn(req(`/api/menu?code=${lay.menu_code}`))).json();
    assert.ok(see.lists.content.lists.donuts.entries.length === 13, "See the board gets the lists");
    // a list a published board shows can't be taken off; a picture a menu uses can't be removed
    r = await fake.handle(new Request(`${SB}/rest/v1/menus?id=eq.${menu.id}`, { method: "PATCH", body: JSON.stringify({ spec: { lists: menu.spec.lists.filter((x) => x.key !== "donuts") } }), headers: { apikey: ANON_KEY, Authorization: `Bearer ${admin}` } }));
    assert.equal(r.status, 409); assert.match((await r.json()).message, /"donuts" is shown by the layout "Counter test"/);
    const pic = fake.T.layout_images.find((i) => i.org_id === org.id && i.key === "smokey-joes");
    r = await lcall({ action: "delete_image", id: pic.id }, admin);
    assert.equal(r.status, 400); assert.match((await r.json()).error, /is on the boards now \(Counter test: menu\)/);
  } finally { Object.assign(scr, keep); }
});

test("menus: the editor, the console's Menus tab and the board's room are in place (files)", () => {
  const html = readFileSync(new URL("../public/menu-edit.html", import.meta.url), "utf8"), js = readFileSync(new URL("../public/menu-edit.js", import.meta.url), "utf8");
  assert.ok(html.includes('type="module" src="/menu-edit.js"') && html.includes("WayTuGo keeps this menu up to date for you"));
  for (const w of ['Auth.db("rpc/menu_save"', 'Auth.db("rpc/menu_restore"', "checkMenuContent(", "menuChanges(", "More room is a menu expansion: ask WayTuGo.", "Sold out today", "Hide"]) assert.ok(js.includes(w), w);
  const con = readFileSync(new URL("../public/console.html", import.meta.url), "utf8"), cjs = readFileSync(new URL("../public/console.js", import.meta.url), "utf8");
  assert.ok(con.includes('id="tab-menus"') && con.includes('id="panel-menus"') && cjs.includes("menu-edit.html?m="));
  const board = readFileSync(new URL("../public/board.js", import.meta.url), "utf8");
  assert.ok(board.includes("applyMenu(applyLook(applyBrand(checked.doc, data.brand), data.look, lookAt(nowHere)), data.lists, nowHere, { room: true })") && board.includes('class="item ghost"'));
});

// ── Specials with dates and times, showWhen, more lists, WayTuGo (DP-12, round E2b; supabase/33-menu-specials.sql) ──
const LISTS_BOARD = JSON.parse(readFileSync(new URL("../layouts/donut-joes-counter-55-lists.json", import.meta.url), "utf8"));

test("specials: an entry's when (dates, days, times, past midnight), in words, and what the editor says about it", () => {
  const w = MF.checkWhen({ dates: { from: "2026-09-15", to: "2026-11-30" }, days: [5, 1, 2, 3, 4], from: "11:00", to: "14:00" });
  assert.deepEqual(w.when, { dates: { from: "2026-09-15", to: "2026-11-30" }, days: [1, 2, 3, 4, 5], from: "11:00", to: "14:00" });
  assert.equal(MF.describeWhen(w.when), "Sep 15 – Nov 30 · Mon–Fri · 11 AM – 2 PM");
  assert.equal(MF.describeWhen(null), "Always"); assert.equal(MF.describeWhen({ dates: { from: "2026-12-01" } }), "From Dec 1");
  assert.equal(MF.checkWhen({ days: [1, 2, 3, 4, 5, 6, 7] }).when, null, "every day is the same as no days");
  for (const [bad, re] of [[{ dates: { from: "2026-12-01", to: "2026-11-01" } }, /before the first/], [{ from: "11:00" }, /both times/], [{ from: "11:00", to: "11:00" }, /same/], [{ days: [] }, /at least one day/], [{ weeks: 1 }, /isn't part of when/]])
    assert.match(MF.checkWhen(bad).error, re);
  const at = (date, dow, hm) => ({ date, dow, hm });
  const lunch = { when: { days: [1, 2, 3, 4, 5], from: "11:00", to: "14:00" } }, fall = { when: { dates: { from: "2026-09-15", to: "2026-11-30" } } }, late = { when: { from: "22:00", to: "02:00" } };
  assert.ok(MF.entryOn(lunch, at("2026-10-29", 4, "11:00")) && !MF.entryOn(lunch, at("2026-10-29", 4, "14:00")) && !MF.entryOn(lunch, at("2026-10-31", 6, "12:00")));
  assert.ok(MF.entryOn(fall, at("2026-11-30", 1, "23:59")) && !MF.entryOn(fall, at("2026-12-01", 2, "00:00")));
  assert.ok(MF.entryOn(late, at("2026-10-29", 4, "23:30")) && MF.entryOn(late, at("2026-10-29", 4, "01:30")) && !MF.entryOn(late, at("2026-10-29", 4, "12:00")), "past midnight");
  assert.deepEqual([MF.entryStatus(fall, at("2026-09-01", 2, "09:00")), MF.entryStatus(fall, at("2026-10-29", 4, "09:00")), MF.entryStatus(fall, at("2026-12-02", 3, "09:00")), MF.entryStatus(lunch, at("2026-10-29", 4, "16:00")), MF.entryStatus({}, at("2026-10-29", 4, "16:00"))],
    ["Starts Sep 15", "On now", "Ended Nov 30", "Not on right now", ""]);
});

test("specials: lists with dates (items or text only), the rules in WayTuGo's words, the database saying the same", () => {
  const spec = { lists: [{ key: "sp", name: "Specials", kind: "items", room: 2, fields: ["name", "price"], schedule: true }, { key: "dr", name: "Drinks", kind: "items", room: 3, fields: ["name"] }] };
  assert.deepEqual(MF.checkMenuSpec(spec).errors, []);
  assert.match(MF.checkMenuSpec({ lists: [{ key: "h", name: "H", kind: "hours", room: 2, schedule: true }] }).errors[0].msg, /items or text list/);
  const S = MF.checkMenuSpec(spec).spec;
  const why = (c) => MF.checkMenuContent(S, c).errors.map((e) => `${e.where}: ${e.msg}`).join(" | ");
  assert.equal(why({ lists: { sp: { entries: [{ id: "sp0001", name: "Lunch", when: { days: [1], from: "11:00", to: "14:00" } }] } } }), "");
  assert.match(why({ lists: { dr: { entries: [{ id: "dr0001", name: "Latte", when: { days: [1] } }] } } }), /no dates or times \(WayTuGo can switch them on\)/);
  assert.match(why({ lists: { sp: { entries: [{ id: "sp0001", name: "A", when: { from: "11:00" } }] } } }), /both times/);
  assert.match(why({ lists: { sp: { entries: [{ id: "a1a1", name: "A" }, { id: "a2a2", name: "B", when: { dates: { from: "2099-01-01" } } }, { id: "a3a3", name: "C" }] } } }), /room for 2; this has 3\. More room is a menu expansion: ask WayTuGo\./, "a special waiting for its dates uses up room");
  const sql = readFileSync(new URL("../supabase/33-menu-specials.sql", import.meta.url), "utf8");
  for (const w of ["'WayTuGo keeps this menu up to date for you. Contact WayTuGo for changes.'", "More room is a menu expansion: ask WayTuGo.'", "(WayTuGo can switch them on)", "on an items or text list", "x not in ('dates', 'days', 'from', 'to')"]) assert.ok(sql.includes(w), w);
  assert.ok(!/raise exception '[^']*1Point/.test(sql), "no customer-facing 1Point in 33's messages");
  assert.deepEqual(MF.menuChanges(S, { lists: { sp: { entries: [{ id: "sp0001", name: "Lunch" }] } } }, { lists: { sp: { entries: [{ id: "sp0001", name: "Lunch", when: { days: [1, 2, 3, 4, 5], from: "11:00", to: "14:00" } }] } } }),
    ["Specials · Lunch: when Always → Mon–Fri · 11 AM – 2 PM"]);
});

test("specials on the board: a special shows only while on, the box with nothing on leaves, Take some home shows when the fall list is empty", () => {
  const { spec, content } = MF.extractMenu(COUNTER);
  spec.lists.find((l) => l.key === "fall").schedule = true;
  for (const e of content.lists.fall.entries) e.when = { dates: { from: "2026-09-15", to: "2026-11-30" } };
  content.lists.fall.entries.push({ id: "lnch01", name: "Lunch combo", price: "$8.99", when: { days: [1, 2, 3, 4, 5], from: "11:00", to: "14:00" } });
  const check = LF.checkLayout(LISTS_BOARD, { lists: spec.lists });
  assert.deepEqual(check.errors, []); assert.deepEqual(check.warnings.filter((w) => w.kind === "overlap"), [], "boxes that take turns by a list aren't an overlap");
  const menu = { spec, content };
  const at = (date, dow, hm) => MF.applyMenu(check.doc, menu, { date, dow, hm }, { room: true });
  const on = (d, id) => d.blocks.find((b) => b.id === id).on;
  const thu = at("2026-10-29", 4, "12:00");
  assert.ok(on(thu, "fall") && on(thu, "fall-pic") && !on(thu, "take-home") && !on(thu, "take-home-pic"));
  assert.ok(thu.blocks.find((b) => b.id === "fall").content.items.some((i) => i.name === "Lunch combo"), "the lunch special at noon on a Thursday");
  assert.ok(!at("2026-10-29", 4, "15:00").blocks.find((b) => b.id === "fall").content.items.some((i) => i.name === "Lunch combo"), "gone at 3");
  const dec = at("2026-12-05", 6, "09:00");
  assert.ok(!on(dec, "fall") && !on(dec, "fall-pic") && on(dec, "take-home") && on(dec, "take-home-pic"), "December: the fall list is empty, Take some home shows");
  assert.equal(at("2026-12-07", 1, "12:00").blocks.find((b) => b.id === "fall").on, true, "a Monday lunch in December brings the box back");
  assert.notEqual(MF.menuMoment(menu, { date: "2026-10-29", dow: 4, hm: "10:59" }), MF.menuMoment(menu, { date: "2026-10-29", dow: 4, hm: "11:00" }), "the board redraws when the special's time comes");
  // showWhen in the format: checked against the menu
  const bad = JSON.parse(JSON.stringify(LISTS_BOARD)); bad.blocks.find((b) => b.id === "take-home").showWhen = { list: "nope", is: "empty" };
  assert.match(LF.checkLayout(bad, { lists: spec.lists }).errors.map((e) => e.msg).join(), /isn't on this layout's menu/);
  bad.blocks.find((b) => b.id === "take-home").showWhen = { list: "fall", is: "gone" };
  assert.match(LF.checkLayout(bad).errors.map((e) => e.msg).join(), /"showWhen" is/);
  // the phone menu: only what's on
  assert.ok(!MF.applyMenu(check.doc, menu, { date: "2026-12-05", dow: 6, hm: "09:00" }).blocks.find((b) => b.id === "fall").on);
});

test("more lists on a layout's menu (1Point): Add lists from this layout, a key already there gets -2, a revision by 1Point; customers see WayTuGo", async () => {
  const org = fake.T.organizations.find((o) => /Barber/.test(o.name));
  const admin = await login("scot@1pointusa.com", "admin-pass");
  const menu = fake.T.menus.find((m) => m.org_id === org.id && m.spec.lists.some((l) => l.key === "donuts"));
  const [l2] = await (await svc("layouts", "POST", { org_id: org.id, name: "Chalkboard test", family: "menu", orientation: "portrait", menu_id: menu.id })).json();
  const chalk = { format: 1, orientation: "portrait", grid: { cols: 12, rows: 24 }, blocks: [
    { id: "donuts", type: "items", at: { col: 1, row: 1, w: 12, h: 8 }, content: { heading: "Today's donuts", items: [{ name: "Glazed" }, { name: "Maple" }] } },
    { id: "special", type: "text", label: "Board special", at: { col: 1, row: 10, w: 12, h: 4 }, content: { title: "Two dozen, $24" } }] };
  assert.deepEqual((await (await lcall({ action: "check", layout_id: l2.id, doc: chalk }, admin)).json()).errors, []);
  const rev0 = menu.rev;
  const r = await lcall({ action: "make_menu", layout_id: l2.id }, admin);
  const out = await r.json();
  assert.equal(r.status, 200, JSON.stringify(out));
  assert.equal(out.menu_id, menu.id); assert.deepEqual(out.made, ["donuts", "special"]);
  const keys = menu.spec.lists.map((x) => x.key);
  assert.ok(keys.includes("donuts-2") && keys.includes("special"), keys.join());
  assert.equal(menu.content.lists["donuts-2"].entries.length, 2);
  assert.equal(menu.rev, rev0 + 1); assert.equal(fake.T.menu_revisions.at(-1).by_1point, true);
  const lay = fake.T.layouts.find((x) => x.id === l2.id);
  assert.equal(lay.draft.blocks.find((b) => b.id === "donuts").content.list, "donuts-2", "the block points at its renamed list");
  assert.deepEqual(LF.checkLayout(lay.draft, { lists: menu.spec.lists }).errors, []);
  // the wording customers see
  const ed = readFileSync(new URL("../public/menu-edit.js", import.meta.url), "utf8") + readFileSync(new URL("../public/menu-edit.html", import.meta.url), "utf8")
    + readFileSync(new URL("../public/console.js", import.meta.url), "utf8").match(/function renderMenus[\s\S]*?\n  }\n/)[0];
  for (const w of ["WayTuGo keeps this menu up to date for you. Contact WayTuGo for changes.", "ask WayTuGo.", "set by WayTuGo", '" (WayTuGo)"', "You and WayTuGo", "WayTuGo keeps it up to date"]) assert.ok(ed.includes(w), w);
  assert.ok(!/ask 1Point|\(1Point\)"|You and 1Point|1Point keeps/.test(ed), "no 1Point left where customers look");
  assert.ok(readFileSync(new URL("../public/auth.js", import.meta.url), "utf8").includes("Contact WayTuGo."));
  // the editor's new parts
  const js = readFileSync(new URL("../public/menu-edit.js", import.meta.url), "utf8");
  for (const w of ['window.open("/board.html?preview=1"', "function checkAll(", "Doesn't fit on", "function whenHtml(", "data-when-toggle"]) assert.ok(js.includes(w), w);
  const board = readFileSync(new URL("../public/board.js", import.meta.url), "utf8");
  assert.ok(board.includes("window.opener") && board.includes("menuMoment(data.lists, now) !== drawnMoment"));
});

// ── Customers' own pictures (DP-12, round E2c; supabase/34-customer-pictures.sql, netlify/functions/pictures.mjs) ──
const picturesFn = (await import("../netlify/functions/pictures.mjs")).default;
const pcall = (body, token) => picturesFn(req("/api/pictures", { method: "POST", body, token }));
test("customers' pictures: admins and editors upload, rename and remove their own; the room per account; removal checked in Storage first", async () => {
  const org = fake.T.organizations.find((o) => /Barber/.test(o.name));
  const admin = await login("scot@1pointusa.com", "admin-pass"), owner = await login("leighann@barber.test", "owner-pass"), editor = await login("editor@barber.test", "editor-pass");
  const menu = fake.T.menus.find((m) => m.org_id === org.id && m.spec.lists.some((l) => l.key === "donuts"));
  const other = fake.T.organizations.find((o) => o.id !== org.id);
  const editWas = menu.customer_edit; menu.customer_edit = true;
  // who: their own account only; signed in
  assert.equal((await pcall({ action: "list", org_id: org.id }, null)).status, 401);
  assert.equal((await pcall({ action: "list", org_id: other.id }, owner)).status, 403);
  let r = await pcall({ action: "list", org_id: org.id }, editor);
  let d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d)); assert.equal(d.room, 100); assert.equal(d.can_change, true);
  const before = d.pictures.length;
  assert.ok(d.pictures.some((p) => p.key === "smokey-joes" && p.use === "menu"), "a picture in the lists now says so");
  // upload as the editor and the owner; a key from the name, a new file each time
  r = await pcall({ action: "upload", org_id: org.id, name: "Pumpkin Spice", data: dataUrl("picture.webp", "image/webp") }, editor);
  const pumpkin = (await r.json()).picture;
  assert.equal(r.status, 200); assert.equal(pumpkin.key, "pumpkin-spice");
  r = await pcall({ action: "upload", org_id: org.id, name: "Old special", data: dataUrl("picture.jpg", "image/jpeg") }, owner);
  const old = (await r.json()).picture;
  assert.equal(r.status, 200);
  assert.ok(fake.storage.has(`layout-images/${fake.T.layout_images.find((i) => i.id === old.id).path}`));
  assert.match((await (await pcall({ action: "upload", org_id: org.id, name: "Bad", data: dataUrl("picture.png", "image/webp") }, owner)).json()).error, /don't match its type/);
  // rename: the name only
  r = await pcall({ action: "rename", id: pumpkin.id, name: "Pumpkin spice (fall)" }, editor);
  assert.equal(r.status, 200); assert.equal((await r.json()).picture.key, "pumpkin-spice");
  // the room: 1Point sets it in Accounts; the customer can't; the one past it is refused in plain words
  const have = fake.T.layout_images.filter((i) => i.org_id === org.id).length;
  r = await fake.handle(new Request(`${SB}/rest/v1/organizations?id=eq.${org.id}`, { method: "PATCH", body: JSON.stringify({ picture_room: 500 }), headers: { apikey: ANON_KEY, Authorization: `Bearer ${owner}`, "Content-Type": "application/json", Prefer: "return=representation" } }));
  assert.equal(org.picture_room, 100, "the customer can't raise their own room");
  r = await fake.handle(new Request(`${SB}/rest/v1/organizations?id=eq.${org.id}`, { method: "PATCH", body: JSON.stringify({ picture_room: have }), headers: { apikey: ANON_KEY, Authorization: `Bearer ${admin}`, "Content-Type": "application/json", Prefer: "return=representation" } }));
  assert.equal(org.picture_room, have, "1Point sets the room");
  const files0 = fake.storage.size;
  r = await pcall({ action: "upload", org_id: org.id, name: "One too many", data: dataUrl("picture.webp", "image/webp") }, owner);
  assert.equal(r.status, 409); assert.match((await r.json()).error, new RegExp(`This account has ${have} pictures, the most it holds\\. .*ask WayTuGo for more room\\.`));
  assert.equal(fake.storage.size, files0, "no file stored past the room");
  org.picture_room = 100;
  // the menu uses "old-special", then moves on to "pumpkin-spice" (old-special is only in an old save now)
  const entries = (pic) => ({ lists: { ...menu.content.lists, donuts: { ...menu.content.lists.donuts, entries: menu.content.lists.donuts.entries.map((e, i) => (i === 0 ? { ...e, image: `img:${pic}` } : e)) } } });
  const save = async (content, tok) => fake.handle(new Request(`${SB}/rest/v1/rpc/menu_save`, { method: "POST", body: JSON.stringify({ p_menu: menu.id, p_base_rev: menu.rev, p_content: content }), headers: { apikey: ANON_KEY, Authorization: `Bearer ${tok}`, "Content-Type": "application/json" } }));
  assert.equal((await save(entries("old-special"), owner)).status, 200);
  const oldRev = menu.rev;
  assert.equal((await save(entries("pumpkin-spice"), owner)).status, 200);
  // on the boards now: refused, naming the menu; nothing removed
  r = await pcall({ action: "delete", id: pumpkin.id }, editor);
  assert.equal(r.status, 400); assert.match((await r.json()).error, /"Pumpkin spice \(fall\)" is on the boards now \(.+\)\. Choose another picture/);
  assert.ok(fake.T.layout_images.some((i) => i.id === pumpkin.id) && fake.storage.has(`layout-images/${fake.T.layout_images.find((i) => i.id === pumpkin.id).path}`));
  // part of a layout: the customer is told to ask WayTuGo
  const inLayout = fake.T.layout_images.find((i) => i.org_id === org.id && fake.T.layout_versions.some((v) => JSON.stringify(v.doc).includes(`"img:${i.key}"`)) && !fake.T.menus.some((m) => JSON.stringify(m.content).includes(`"img:${i.key}"`)));
  if (inLayout) { r = await pcall({ action: "delete", id: inLayout.id }, owner); assert.equal(r.status, 400); assert.match((await r.json()).error, /so only WayTuGo can take it off/); }
  // Storage fails to remove the file: nothing is removed, and it says so
  const oldPath = fake.T.layout_images.find((i) => i.id === old.id).path;
  fake.storageStuck.add(oldPath);
  r = await pcall({ action: "delete", id: old.id }, owner);
  assert.equal(r.status, 502); assert.match((await r.json()).error, /Storage still has that picture's file, so nothing was removed/);
  assert.ok(fake.T.layout_images.some((i) => i.id === old.id), "the row stays when the file couldn't be removed");
  fake.storageStuck.delete(oldPath);
  // only an old save used it: removed, file first and checked gone, then the row
  r = await pcall({ action: "delete", id: old.id }, owner);
  d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d)); assert.equal(d.verified, true);
  assert.ok(!fake.T.layout_images.some((i) => i.id === old.id) && !fake.storage.has(`layout-images/${oldPath}`), "row and file gone");
  assert.equal((await pcall({ action: "delete", id: old.id }, owner)).status, 404);
  assert.ok(fake.T.audit_log.some((a) => a.action === "picture.remove" && a.detail.path === oldPath && a.detail.verified === true));
  // Restore that old save: the item comes back without its picture, and it says how many
  r = await fake.handle(new Request(`${SB}/rest/v1/rpc/menu_restore`, { method: "POST", body: JSON.stringify({ p_menu: menu.id, p_rev: oldRev, p_base_rev: menu.rev }), headers: { apikey: ANON_KEY, Authorization: `Bearer ${owner}`, "Content-Type": "application/json" } }));
  d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d)); assert.equal(d.pictures_cleared, 1);
  assert.ok(!menu.content.lists.donuts.entries[0].image, "restored without the removed picture");
  // customer editing off: they can still see their pictures, not change them
  menu.customer_edit = false;
  const saved = fake.T.menus.filter((m) => m.org_id === org.id && m !== menu).map((m) => [m, m.customer_edit]);
  saved.forEach(([m]) => { m.customer_edit = false; });
  d = await (await pcall({ action: "list", org_id: org.id }, editor)).json();
  assert.equal(d.can_change, false);
  r = await pcall({ action: "upload", org_id: org.id, name: "Nope", data: dataUrl("picture.webp", "image/webp") }, editor);
  assert.equal(r.status, 403); assert.match((await r.json()).error, /WayTuGo keeps this menu up to date for you/);
  assert.equal((await pcall({ action: "list", org_id: org.id }, admin)).status, 200, "1Point always");
  menu.customer_edit = true; saved.forEach(([m, v]) => { m.customer_edit = v; });
  // Check storage (1Point only): a left-over file and a missing one are found; left-overs are removed and checked gone
  assert.equal((await pcall({ action: "check_storage", org_id: org.id }, owner)).status, 403);
  fake.storage.set(`layout-images/${org.id}/stray-1a2b3c4d.webp`, { bytes: new Uint8Array(40), mime: "image/webp", at: "2026-01-01T00:00:00Z" });
  fake.storage.set(`layout-images/${org.id}/just-now-1a2b3c4d.webp`, { bytes: new Uint8Array(40), mime: "image/webp", at: new Date().toISOString() });
  const missing0 = (await (await pcall({ action: "check_storage", org_id: org.id }, admin)).json()).missing.map((m) => m.key);   // the test's seeded pictures have no files
  const lost = fake.T.layout_images.find((i) => i.id === pumpkin.id);
  const lostFile = fake.storage.get(`layout-images/${lost.path}`); fake.storage.delete(`layout-images/${lost.path}`);
  d = await (await pcall({ action: "check_storage", org_id: org.id }, admin)).json();
  assert.deepEqual(d.leftover, [`${org.id}/stray-1a2b3c4d.webp`], "an upload in the last few minutes isn't counted as left over");
  assert.deepEqual(d.missing.map((m) => m.key).filter((k) => !missing0.includes(k)), ["pumpkin-spice"]);
  d = await (await pcall({ action: "remove_leftovers", org_id: org.id }, admin)).json();
  assert.equal(d.removed, 1); assert.deepEqual(d.still, []);
  assert.ok(!fake.storage.has(`layout-images/${org.id}/stray-1a2b3c4d.webp`) && fake.storage.has(`layout-images/${org.id}/just-now-1a2b3c4d.webp`));
  fake.storage.set(`layout-images/${lost.path}`, lostFile); fake.storage.delete(`layout-images/${org.id}/just-now-1a2b3c4d.webp`);
  menu.customer_edit = editWas;
  assert.ok(fake.T.layout_images.filter((i) => i.org_id === org.id).length >= before);
});

// ── The chalkboard (DP-13, round E2d; supabase/35-board-looks.sql): looks, chalk colours, options ──
const CHALK1 = JSON.parse(readFileSync(new URL("../layouts/donut-joes-chalkboard-32.json", import.meta.url), "utf8"));
const CHALK2 = CHALK1;   // E2e: one file per board (it was two in E2d)
test("chalkboard: looks in the layout format: House and Chalkboard, chalk colours from six (each readable on slate), lettering, frame, options by tick box", () => {
  const c1 = LF.checkLayout(CHALK1);
  assert.deepEqual(c1.errors, []); assert.deepEqual(c1.warnings, [], "step 1 clean, on the chalkboard too");
  const d = c1.doc;
  assert.deepEqual(d.theme.looks, ["house", "chalkboard"]); assert.equal(d.theme.look, "chalkboard");
  assert.deepEqual(d.options, [{ key: "coffee-bar", label: "Show the coffee bar", default: false }]);
  for (const [k, hex] of Object.entries(LF.CHALK)) assert.ok(LF.contrast(hex, LF.SLATE) >= 4.5, `${k} on slate`);
  // the layout's defaults, then the customer's choice where the layout offers it
  let L = LF.applyLook(d, null);
  assert.equal(L.look.look, "chalkboard"); assert.equal(L.theme.palette.bg, LF.SLATE); assert.equal(L.theme.fonts.display, "Pacifico"); assert.equal(L.look.item, "Bebas Neue");
  assert.equal(L.look.colours.titles, LF.CHALK.yellow);
  L = LF.applyLook(d, { look: "chalkboard", chalk: { titles: "green", prices: "nope" }, lettering: "hand", frame: true });
  assert.equal(L.look.colours.titles, LF.CHALK.green); assert.equal(L.look.colours.prices, LF.CHALK.pink, "an unknown colour keeps the default");
  assert.equal(L.theme.fonts.display, "Caveat Brush"); assert.equal(L.look.chalk.frame, true);
  L = LF.applyLook(d, { look: "house" });
  assert.equal(L.theme.palette.bg, d.theme.palette.bg); assert.equal(L.theme.fonts.display, "Oswald", "House: the counter board's colours and fonts");
  assert.equal(LF.applyLook(d, { look: "neon" }).look.look, "chalkboard");
  // a layout that offers only House can't be made a chalkboard by a choice
  const plain = LF.checkLayout(COUNTER).doc;
  assert.equal(LF.applyLook(plain, { look: "chalkboard" }).look.look, "house"); assert.equal(LF.offersChoice(plain), false); assert.equal(LF.offersChoice(d), true);
  // the coffee bar: two arrangements that never show together
  const c2 = LF.checkLayout(CHALK2, { lists: [{ key: "specials", kind: "items" }, { key: "note", kind: "text" }, ...["hero", "fall", "take-home", "energy", "coffee"].map((k) => ({ key: k, kind: "items" })), { key: "party", kind: "text" }, { key: "hours", kind: "hours" }] });
  assert.deepEqual(c2.errors, []); assert.deepEqual(c2.warnings.filter((w) => w.kind === "overlap"), [], "the two arrangements aren't an overlap");
  const on = (doc, id) => doc.blocks.find((b) => b.id === id).on;
  const off = LF.applyLook(c2.doc, {}), with_ = LF.applyLook(c2.doc, { options: { "coffee-bar": true } });
  assert.ok(on(off, "specials") && !on(off, "specials-coffee") && !on(off, "coffee"));
  assert.ok(!on(with_, "specials") && on(with_, "specials-coffee") && on(with_, "coffee"));
  // the lists don't switch option blocks off (E2b's showWhen is for lists)
  const fake1 = { spec: { lists: [{ key: "specials", kind: "items", room: 6, fields: ["name"] }] }, content: { lists: { specials: { entries: [{ id: "aaaa1", name: "X" }] } } } };
  assert.ok(MF.applyMenu(off, fake1, "2026-10-29").blocks.find((b) => b.id === "specials").on);
  // the format's refusals, in plain words
  const bad = JSON.parse(JSON.stringify(CHALK2));
  bad.theme.look = "neon"; bad.theme.chalk.titles = "#ff0000"; bad.options.push({ key: "coffee-bar", label: "Again" });
  bad.blocks.find((b) => b.id === "coffee").showWhen = { option: "tea", is: "on" };
  const msgs = LF.checkLayout(bad).errors.map((e) => e.msg).join(" | ");
  for (const w of ['"look" is one of', "titles is a chalk colour", 'Two options share the key "coffee-bar"', 'the option "tea"']) assert.ok(msgs.includes(w), `${w}: ${msgs}`);
});

test("chalkboard: a board's look kept with the menu: only the presets, in History's words; the database says the same", () => {
  const spec = { lists: [{ key: "specials", name: "Today's specials", kind: "items", room: 6, fields: ["name", "price"] }] };
  const id = "11111111-2222-3333-4444-555555555555";
  const ok = MF.checkMenuContent(spec, { lists: {}, boards: { [id]: { look: "chalkboard", chalk: { titles: "green" }, lettering: "hand", frame: false, options: { "coffee-bar": true } } } });
  assert.deepEqual(ok.errors, []); assert.equal(ok.content.boards[id].look, "chalkboard");
  for (const [b, w] of [[{ chalk: { titles: "#f00" } }, /white, yellow, pink, blue, green or orange/], [{ look: "neon" }, /House, Chalkboard, Light or Dark/], [{ lettering: "comic" }, /Sign-writer or Chalk hand/],
    [{ frame: "yes" }, /on or off/], [{ background: "x" }, /isn't part of a board's look/], [{ options: { "Coffee Bar": true } }, /ticked or not/]])
    assert.match(MF.checkMenuContent(spec, { lists: {}, boards: { [id]: b } }).errors.map((e) => e.msg).join(), w);
  assert.match(MF.checkMenuContent(spec, { lists: {}, boards: { chalkboard: {} } }).errors.map((e) => e.msg).join(), /named by its layout's id/);
  assert.match(MF.checkMenuContent(spec, { lists: {}, theme: {} }).errors.map((e) => e.msg).join(), /"theme" isn't part of a menu/);
  const lines = MF.menuChanges(spec, { lists: {} }, { lists: {}, boards: { [id]: { look: "chalkboard", chalk: { titles: "green" }, frame: true, options: { "coffee-bar": true } } } }, 40, { [id]: "Chalkboard" });
  for (const w of ["Board look (Chalkboard): (as designed) → Chalkboard", "Board look (Chalkboard): titles chalk (as designed) → green", "Board look (Chalkboard): wooden frame (as designed) → on", "Board look (Chalkboard): coffee bar (as designed) → on"]) assert.ok(lines.includes(w), `${w}: ${lines}`);
  // 35-board-looks.sql has the same presets
  const sql = readFileSync(new URL("../supabase/35-board-looks.sql", import.meta.url), "utf8");
  assert.ok(sql.includes(`not in (${MF.BOARD_CHALK.map((c) => `'${c}'`).join(", ")})`) && sql.includes("not in ('house', 'chalkboard')") && sql.includes("not in ('sign', 'hand')"));
  assert.deepEqual(MF.BOARD_CHALK, Object.keys(LF.CHALK)); assert.deepEqual(MF.BOARD_LOOKS, Object.keys(LF.LOOKS)); assert.deepEqual(MF.BOARD_LETTERING, Object.keys(LF.LETTERING));
});

test("chalkboard: on the counter board's menu: Add lists (specials, chalk note), publish, the customer's look reaches the screen and the phone menu; the board's report for the Pi panel", async () => {
  const org = fake.T.organizations.find((o) => /Barber/.test(o.name));
  const prop = fake.T.properties.find((p) => p.org_id === org.id);
  const admin = await login("scot@1pointusa.com", "admin-pass"), owner = await login("leighann@barber.test", "owner-pass");
  const menu = fake.T.menus.find((m) => m.org_id === org.id && m.spec.lists.some((l) => l.key === "hero"));
  assert.ok(menu, "the counter board's menu from the earlier test");
  const [l] = await (await svc("layouts", "POST", { org_id: org.id, name: "Chalkboard 32", family: "menu", orientation: "portrait", menu_id: menu.id })).json();
  // E2e: one file. Check offers its own content as lists (the room and dates and times from the file), and a block
  // showing one of them (the specials beside the coffee bar) passes meanwhile; Publish refuses until they're made
  let r = await lcall({ action: "check", layout_id: l.id, doc: CHALK1 }, admin);
  let chk = await r.json();
  assert.deepEqual(chk.errors, []);
  assert.deepEqual(chk.offer.map((o) => [o.block, o.key, o.kind, o.room]), [["specials", "specials", "items", 6], ["note", "note", "text", 1]]);
  r = await lcall({ action: "publish", layout_id: l.id, doc: CHALK1, override: true }, admin);
  assert.equal(r.status, 400); assert.match(JSON.stringify(await r.json()), /no list \\"specials\\"/, "not published while a block shows a list not made yet");
  const pv = await (await lcall({ action: "preview", layout_id: l.id, doc: CHALK1, property_id: prop.id }, admin)).json();
  assert.ok(pv.payload.lists.spec.lists.some((x) => x.key === "specials") && pv.payload.layout.doc.blocks.find((b) => b.id === "specials").content.list === "specials", "the preview draws the lists as they will be");
  r = await lcall({ action: "make_menu", layout_id: l.id, blocks: chk.offer.map((o) => o.block) }, admin);
  const out = await r.json();
  assert.equal(r.status, 200, JSON.stringify(out)); assert.deepEqual(out.made, ["specials", "note"]);
  const sp = menu.spec.lists.find((x) => x.key === "specials"), nt = menu.spec.lists.find((x) => x.key === "note");
  assert.ok(sp.room === 6 && sp.schedule === true && nt.kind === "text" && nt.schedule === true, JSON.stringify([sp, nt]));
  const lay0 = fake.T.layouts.find((x) => x.id === l.id);
  assert.ok(!("room" in lay0.draft.blocks.find((b) => b.id === "specials").content), "the room went to the list");
  chk = await (await lcall({ action: "check", layout_id: l.id, doc: lay0.draft }, admin)).json();
  assert.deepEqual([chk.errors, chk.offer], [[], []], "nothing left to offer");
  r = await lcall({ action: "publish", layout_id: l.id, doc: lay0.draft, override: true }, admin);
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  // E2f: the same file pasted again on a board whose lists are made: Check offers the lists already there (no "-2"),
  // and using them points the blocks at them, leaves the menu alone, and drops the file's sample entries
  const keys0 = menu.spec.lists.map((x) => x.key).join(), rev0 = menu.rev;
  chk = await (await lcall({ action: "check", layout_id: l.id, doc: CHALK1 }, admin)).json();
  assert.deepEqual(chk.errors, []);
  assert.deepEqual(chk.offer.map((o) => [o.block, o.key, !!o.existing, o.name]), [["specials", "specials", true, "Today's specials"], ["note", "note", true, "Chalk note"]]);
  r = await lcall({ action: "make_menu", layout_id: l.id, blocks: ["specials", "note"], use: ["specials", "note"] }, admin);
  const used = await r.json();
  assert.equal(r.status, 200, JSON.stringify(used)); assert.deepEqual([used.made, used.used], [[], ["specials", "note"]]);
  assert.equal(menu.spec.lists.map((x) => x.key).join(), keys0, "no new lists"); assert.equal(menu.rev, rev0, "the menu unchanged");
  const lay1 = fake.T.layouts.find((x) => x.id === l.id);
  assert.ok(lay1.draft.blocks.find((b) => b.id === "specials").content.list === "specials" && !lay1.draft.blocks.find((b) => b.id === "specials").content.items, "the block shows the list, its sample entries gone");
  chk = await (await lcall({ action: "check", layout_id: l.id, doc: lay1.draft }, admin)).json();
  assert.deepEqual([chk.errors, chk.offer], [[], []]);
  const scr = fake.T.screens.find((x) => x.orientation === "portrait" && x.directory_id);
  const keep = { directory_id: scr.directory_id, layout_id: scr.layout_id ?? null, property_id: scr.property_id ?? null, last_report: scr.last_report };
  try {
    Object.assign(scr, { directory_id: null, layout_id: l.id, property_id: prop.id });
    const first = await screen(req(`/api/screen?key=${scr.key}`));
    const d = await first.json();
    assert.equal(d.look, null, "nothing chosen yet: the layout's own"); assert.equal(d.layout.id, l.id);
    // the customer picks the look (signed in), with the lists as they are
    const content = JSON.parse(JSON.stringify(menu.content));
    content.boards = { [l.id]: { look: "chalkboard", chalk: { titles: "orange", prices: "green", accents: "pink" }, lettering: "hand", frame: true, options: { "coffee-bar": true } } };
    r = await asUser(owner, "menu_save", { p_menu: menu.id, p_base_rev: menu.rev, p_content: content });
    assert.equal(r.status, 200, await r.clone().text());
    const again = await screen(req(`/api/screen?key=${scr.key}`, { headers: { "If-None-Match": first.headers.get("etag") } }));
    assert.equal(again.status, 200, "a new look reaches the screen");
    const d2 = await again.json();
    assert.deepEqual(d2.look, content.boards[l.id]);
    const drawn = LF.applyLook(LF.checkLayout(d2.layout.doc).doc, d2.look);
    assert.ok(drawn.blocks.find((b) => b.id === "coffee").on && drawn.look.chalk.frame);
    // a colour that isn't a preset is refused (the fake and the database say the same)
    const bad = JSON.parse(JSON.stringify(content)); bad.boards[l.id].chalk.titles = "#ff00ff";
    r = await asUser(owner, "menu_save", { p_menu: menu.id, p_base_rev: menu.rev, p_content: bad });
    assert.equal(r.status, 400); assert.match(await r.text(), /white, yellow, pink, blue, green or orange/);
    // the phone menu in the chosen look (slate, the hand lettering)
    const lay = fake.T.layouts.find((x) => x.id === l.id);
    const html = await (await menuFn(req(`/m/${lay.menu_code}`))).text();
    assert.ok(html.includes(LF.SLATE) && html.includes("Caveat Brush") && html.includes("Coffee bar"), "the phone menu draws the chosen look and options");
    // Add lists keeps the look
    const [l3] = await (await svc("layouts", "POST", { org_id: org.id, name: "Stand extra", family: "menu", orientation: "portrait", menu_id: menu.id })).json();
    const extra = { format: 1, orientation: "portrait", grid: { cols: 12, rows: 24 }, blocks: [{ id: "stand-extra", type: "items", at: { col: 1, row: 1, w: 12, h: 6 }, content: { heading: "Outside today", items: [{ name: "Iced coffee" }] } }] };
    assert.deepEqual((await (await lcall({ action: "check", layout_id: l3.id, doc: extra }, admin)).json()).errors, []);
    r = await lcall({ action: "make_menu", layout_id: l3.id }, admin);
    assert.equal(r.status, 200, await r.clone().text()); assert.ok(menu.spec.lists.some((x) => x.key === "stand-extra"));
    assert.equal(menu.content.boards?.[l.id]?.lettering, "hand", "the look survives more lists being added");
    // the board's report with the check-in, kept to known values for the Pi panel
    const rep = { ms: 412, fps: 58, slow: 2, look: "chalkboard", grain: "on", overflow: ["fall", "<script>"], shrunk: 3, extra: "x".repeat(50) };
    await screen(req(`/api/screen?key=${scr.key}`, { headers: { "X-Screen-Size": "1080x1920", "X-Display-Version": DISPLAY_VERSION, "X-Board": JSON.stringify(rep) } }));
    const b = fake.T.screens.find((x) => x.id === scr.id).last_report?.board;
    assert.deepEqual(b, { ms: 412, fps: 58, slow: 2, look: "chalkboard", grain: "on", overflow: ["fall"], shrunk: 3 });
    const cd = readFileSync(new URL("../public/console-devices.js", import.meta.url), "utf8");
    assert.ok(cd.includes('row("Board", boardLine(s))') && cd.includes("the chalk grain was dropped"));
  } finally { Object.assign(scr, keep); }
});

test("chalkboard: the screen's files: the look drawn by the board page, the grain and its speed check, the frame, the Caveat Brush font and licence, the editor's Board look", () => {
  const board = readFileSync(new URL("../public/board.js", import.meta.url), "utf8"), css = readFileSync(new URL("../public/board.css", import.meta.url), "utf8");
  for (const w of ["applyLook(applyBrand(checked.doc, data.brand), data.look, lookAt(nowHere))", "function grain()", "function measure()", '"X-Board"', "lastReport.fps < 25", "chalkImage"]) assert.ok(board.includes(w), w);
  for (const w of ["#stage.look-chalk .board", "mask-image: var(--grain)", ".look-chalk.framed .board::after", "--chalk-titles", "--chalk-prices", "--chalk-accents", "bottom: var(--sold-bottom, 0.19em)"]) assert.ok(css.includes(w), w);
  assert.ok(!/sold-mark \{[^}]*top: 50%/.test(css), "the sold-out mark no longer centred across a wrapped name");
  assert.ok(readFileSync(new URL("../public/fonts/CaveatBrush-Regular.ttf", import.meta.url)).length > 10000);
  assert.match(readFileSync(new URL("../public/fonts/CaveatBrush-OFL.txt", import.meta.url), "utf8"), /SIL Open Font License/);
  const ed = readFileSync(new URL("../public/menu-edit.js", import.meta.url), "utf8");
  for (const w of ["function lookHtml(", "Back to WayTuGo's design", "data-look-f", "look: content.boards?.[board.id]"]) assert.ok(ed.includes(w), w);
});

test("E2e: one file per board: a block's own room and dates become its list's; Check's offer (E2f: a list already on the menu is used); the layout page's tabs and List settings' guard", async () => {
  const { offerLists } = await import("../netlify/functions/layouts.mjs");
  const doc = { format: 1, orientation: "portrait", grid: { cols: 12, rows: 24 }, blocks: [
    { id: "specials", type: "items", at: { col: 1, row: 1, w: 12, h: 6 }, content: { heading: "Today", room: 6, schedule: true, items: [{ name: "A" }, { name: "B" }] } },
    { id: "donuts", type: "items", at: { col: 1, row: 7, w: 12, h: 6 }, content: { heading: "Donuts", items: [{ name: "Glazed" }] } },
    { id: "note", type: "text", at: { col: 1, row: 13, w: 12, h: 1 }, content: { title: "Hi", schedule: true } },
    { id: "logo", type: "logo", at: { col: 1, row: 14, w: 12, h: 2 }, content: { text: "Shop" } }] };
  const ex = MF.extractMenu(LF.checkLayout(doc).doc);
  const by = Object.fromEntries(ex.spec.lists.map((l) => [l.key, l]));
  assert.ok(by.specials.room === 6 && by.specials.schedule === true && by.note.schedule === true && !by.donuts.schedule && by.donuts.room === 2);
  assert.ok(!("room" in ex.doc.blocks[0].content) && !("schedule" in ex.doc.blocks[0].content) && !("schedule" in ex.doc.blocks[2].content), "taken off the blocks");
  assert.equal(MF.extractMenu(LF.checkLayout({ ...doc, blocks: [{ ...doc.blocks[0], content: { ...doc.blocks[0].content, room: 1 } }] }).doc).spec.lists[0].room, 2, "never below what it holds");
  const off = offerLists(doc, { spec: { lists: [{ key: "donuts", kind: "items" }] } });
  assert.deepEqual(off.offer.map((o) => [o.block, o.key]), [["specials", "specials"], ["donuts", "donuts"], ["note", "note"]], "a list of the same key and kind is used, not copied");
  assert.equal(offerLists(doc, { spec: { lists: [{ key: "donuts", kind: "text", name: "Donuts" }] } }).offer[1].key, "donuts-2", "a different kind still gets -2");
  assert.deepEqual(off.spec.lists.map((l) => l.key), ["specials", "note"], "only keys the menu doesn't have count as lists meanwhile");
  // a block on a list can't also say room or schedule (they're the list's)
  const bad = { ...doc, blocks: [{ ...doc.blocks[0], content: { list: "specials", room: 6 } }] };
  assert.match(LF.checkLayout(bad).errors.map((e) => e.msg).join(), /its room come from the menu/);
  const html = readFileSync(new URL("../public/console.html", import.meta.url), "utf8"), js = readFileSync(new URL("../public/console-layouts.js", import.meta.url), "utf8");
  for (const w of ['data-ltab="design"', 'data-ltab="menu"', 'data-ltab="versions"', 'data-ltab="pictures"', 'id="layout-offer"', 'id="layout-lists"']) assert.ok(html.includes(w), w);
  for (const w of ["Make these lists", "This is a layout, not list settings.", "function listsTable(", "data-of-use"]) assert.ok(js.includes(w), w);
  const cjs = readFileSync(new URL("../public/console.js", import.meta.url), "utf8");
  for (const w of ['field("b-loc", "Weather location"', 'field("b-tz", "Time zone"', "properties?select=id,org_id,name,address,lat,lon,timezone", '.tabs [role=tab]']) assert.ok(cjs.includes(w), w);
  const ed = readFileSync(new URL("../public/menu-edit.js", import.meta.url), "utf8") + readFileSync(new URL("../public/menu-edit.html", import.meta.url), "utf8");
  for (const w of ["window.innerHeight - 84 - others - 40", 'data-side="history"', 'data-side-pane="pics"']) assert.ok(ed.includes(w), w);
});

// ── Templates, copying a shop, sample links (DP-13, round T0; supabase/36-templates.sql, netlify/functions/shops.mjs, sample.mjs) ──
const shopsFn = (await import("../netlify/functions/shops.mjs")).default;
const sampleFn = (await import("../netlify/functions/sample.mjs")).default;
const scall = (body, token) => shopsFn(req("/api/shops", { method: "POST", body, token }));
const asU = (tok) => ({ apikey: ANON_KEY, Authorization: `Bearer ${tok}`, "Content-Type": "application/json", Prefer: "return=representation" });
test("T0: copying a shop (1Point only): the menu, its boards published with new codes and looks, the pictures as the account's own (a key it has gets -2), a building; nothing left when refused", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass"), owner = await login("leighann@barber.test", "owner-pass");
  const T = fake.T;
  const tpl = { ...{ id: crypto.randomUUID(), notes: "", picture_room: 100, created_at: new Date().toISOString() }, name: "WayTuGo Templates (test)", kind: "templates" };
  T.organizations.push(tpl);
  const pic = (org, key) => { const path = `${org}/${key}-${crypto.randomUUID().slice(0, 8)}.webp`; fake.storage.set(`layout-images/${path}`, { bytes: new Uint8Array([1, 2, 3]), mime: "image/webp", at: new Date().toISOString() });
    T.layout_images.push({ id: crypto.randomUUID(), org_id: org, key, name: key, path, mime: "image/webp", width: 800, height: 600, bytes: 3, created_at: new Date().toISOString() }); return path; };
  pic(tpl.id, "latte"); pic(tpl.id, "hero");
  const spec = { lists: [{ key: "specials", name: "Specials", kind: "items", room: 6, fields: ["name", "price", "image"] }] };
  const menu = { id: crypto.randomUUID(), org_id: tpl.id, name: "Coffee shop template", customer_edit: true, spec, content: { lists: { specials: { entries: [{ id: "sp0001", name: "Latte", price: "$4", image: "img:latte" }] } } }, rev: 1, created_at: "", updated_at: "" };
  T.menus.push(menu);
  const doc = { format: 1, orientation: "landscape", grid: { cols: 12, rows: 12 }, blocks: [{ id: "hero", type: "photo", at: { col: 1, row: 1, w: 6, h: 12 }, content: { image: "img:hero" } }, { id: "specials", type: "items", at: { col: 7, row: 1, w: 6, h: 12 }, content: { list: "specials" } }] };
  const l55 = { id: crypto.randomUUID(), org_id: tpl.id, name: "Coffee 55", family: "menu", orientation: "landscape", draft: doc, menu_id: menu.id, menu_code: "TPLAA2", published_version: 1, published_at: "" };
  const l32 = { id: crypto.randomUUID(), org_id: tpl.id, name: "Coffee 32", family: "menu", orientation: "landscape", draft: doc, menu_id: menu.id, menu_code: "TPLAA3", published_version: null, published_at: null };
  T.layouts.push(l55, l32); T.layout_versions.push({ layout_id: l55.id, version: 1, doc, checks: {}, overridden: false, note: "", published_at: "" });
  menu.content.boards = { [l55.id]: { look: "chalkboard" } };
  const samples = { id: crypto.randomUUID(), notes: "", picture_room: 100, created_at: "", name: "WayTuGo Samples (test)", kind: "samples" };
  T.organizations.push(samples); pic(samples.id, "latte");   // the account already has a "latte"
  // who: 1Point only, signed in
  assert.equal((await scall({ action: "copy", menu_id: menu.id, org_id: samples.id, name: "X" }, null)).status, 401);
  assert.equal((await scall({ action: "copy", menu_id: menu.id, org_id: samples.id, name: "X" }, owner)).status, 403);
  // a bad building, then the copy
  let r = await scall({ action: "copy", menu_id: menu.id, org_id: samples.id, name: "Salvatore's", building: { name: "Salvatore's Pizza", lat: "north" } }, admin);
  assert.equal(r.status, 400); assert.match((await r.json()).error, /latitude and a longitude/);
  const files0 = fake.storage.size;
  r = await scall({ action: "copy", menu_id: menu.id, org_id: samples.id, name: "Salvatore's Pizza", board_name: "Salvatore's", boards: { [l32.id]: "Salvatore's counter" },
    building: { name: "Salvatore's Pizza", address: "1 Main St", lat: 33.6, lon: -86.8, timezone: "America/Chicago" } }, admin);
  let d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.equal(d.pictures, 2); assert.deepEqual(d.renamed, { latte: "latte-2" });
  assert.equal(fake.storage.size, files0 + 2, "two files copied");
  const m2 = T.menus.find((m) => m.id === d.menu_id);
  assert.ok(m2.org_id === samples.id && m2.rev === 1 && m2.name === "Salvatore's Pizza");
  assert.equal(m2.content.lists.specials.entries[0].image, "img:latte-2", "the copy's own picture");
  assert.equal(menu.content.lists.specials.entries[0].image, "img:latte", "the template untouched");
  const n55 = T.layouts.find((l) => l.id === d.layouts.find((x) => x.from === l55.id).id), n32 = T.layouts.find((l) => l.id === d.layouts.find((x) => x.from === l32.id).id);
  assert.ok(n55.published_version === 1 && n32.published_version == null && n55.menu_code !== l55.menu_code && n55.org_id === samples.id);
  assert.equal(n55.name, "Salvatore's Pizza: Coffee 55"); assert.equal(n32.name, "Salvatore's counter");
  assert.deepEqual(Object.keys(m2.content.boards), [n55.id], "the look follows the board");
  assert.equal(m2.content.brand?.name, "Salvatore's", "T1b: the name on the boards");
  assert.equal(menu.content.brand, undefined, "the template keeps its own name");
  const v1 = T.layout_versions.find((v) => v.layout_id === n55.id && v.version === 1);
  assert.equal(v1.doc.blocks[0].content.image, "img:hero");
  const imgs = T.layout_images.filter((i) => i.org_id === samples.id).map((i) => i.key).sort();
  assert.deepEqual(imgs, ["hero", "latte", "latte-2"]);
  assert.ok(T.layout_images.filter((i) => i.org_id === samples.id && i.key !== "latte").every((i) => i.path.startsWith(`${samples.id}/`) && fake.storage.has(`layout-images/${i.path}`)));
  const prop = T.properties.find((p) => p.id === d.property_id);
  assert.ok(prop && prop.org_id === samples.id && prop.lat === 33.6 && prop.address === "1 Main St");
  // into a new account made in the same step
  r = await scall({ action: "copy", menu_id: menu.id, new_account: { name: "Salvatore's Pizza LLC", kind: "owner" }, name: "Salvatore's Pizza" }, admin);
  d = await r.json(); assert.equal(r.status, 200, JSON.stringify(d));
  assert.equal(T.organizations.find((o) => o.id === d.org_id)?.name, "Salvatore's Pizza LLC"); assert.deepEqual(d.renamed, {});
  // refused (no room): the copied files and the new account are taken away again
  const files1 = fake.storage.size, orgs1 = T.organizations.length, menus1 = T.menus.length;
  const tight = { id: crypto.randomUUID(), notes: "", picture_room: 1, created_at: "", name: "Tight", kind: "owner" }; T.organizations.push(tight);
  r = await scall({ action: "copy", menu_id: menu.id, org_id: tight.id, name: "Tight shop" }, admin);
  assert.equal(r.status, 409); assert.match((await r.json()).error, /Give it more room under Accounts first/);
  assert.equal(fake.storage.size, files1, "no copied file left"); assert.equal(T.menus.length, menus1);
  r = await scall({ action: "copy", menu_id: crypto.randomUUID(), new_account: { name: "Ghost" }, name: "Ghost" }, admin);
  assert.equal(r.status, 404); assert.equal(T.organizations.length, orgs1 + 1, "only Tight was added");
  // a picture whose file is missing in Storage: refused in plain words, nothing kept
  const hero = T.layout_images.find((i) => i.org_id === tpl.id && i.key === "hero"); const heroFile = fake.storage.get(`layout-images/${hero.path}`);
  fake.storage.delete(`layout-images/${hero.path}`);
  const files2 = fake.storage.size, menus2 = T.menus.length;
  r = await scall({ action: "copy", menu_id: menu.id, org_id: samples.id, name: "No file" }, admin);
  assert.equal(r.status, 409); assert.match((await r.json()).error, /The picture "hero" has no file in Storage/);
  assert.equal(fake.storage.size, files2); assert.equal(T.menus.length, menus2);
  fake.storage.set(`layout-images/${hero.path}`, heroFile);
  // the account types
  const kinds = await fake.handle(new Request(`${SB}/rest/v1/organizations`, { method: "POST", body: JSON.stringify({ name: "Bad", kind: "restaurant" }), headers: asU(admin) }));
  assert.equal(kinds.status, 409);
  globalThis.__t0 = { n55, n32, samples, prop };
});

test("T0: sample links (1Point only): made and changed as a signed-in 1Point user; the page shows the board with the link's building, counts opens, and ends when turned off or past its date", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass"), owner = await login("leighann@barber.test", "owner-pass");
  const { n55, n32, prop } = globalThis.__t0;
  const make = (tok, body) => fake.handle(new Request(`${SB}/rest/v1/sample_links`, { method: "POST", body: JSON.stringify(body), headers: asU(tok) }));
  assert.equal((await make(owner, { slug: "owner-made", layout_id: n55.id, days: 30 })).status, 403, "a customer can't");
  let r = await make(admin, { slug: "demo-n32", layout_id: n32.id, days: 30 });
  assert.equal(r.status, 409); assert.match((await r.json()).message, /Publish the board/);
  assert.equal((await make(admin, { slug: "demo-x", layout_id: n55.id, days: 120 })).status, 409);
  assert.equal((await make(admin, { slug: "demo-x", layout_id: n55.id, days: 30, opens: 9 })).status, 403);
  r = await make(admin, { slug: "Demo-Salvatores", layout_id: n55.id, property_id: prop.id, days: 30 });
  assert.equal(r.status, 201);
  const link = fake.T.sample_links.find((x) => x.slug === "demo-salvatores");
  assert.ok(link && Math.round((Date.parse(link.expires_at) - Date.now()) / 86400_000) === 30);
  // the customer can't see them
  const seen = await (await fake.handle(new Request(`${SB}/rest/v1/sample_links?select=*`, { headers: asU(owner) }))).json();
  assert.deepEqual(seen, []);
  // the page: a wrapper framing the board page by full address; the board's answer with the link's building
  r = await sampleFn(req("/s/Demo-Salvatores"));
  const html = await r.text();
  assert.equal(r.status, 200); assert.match(html, /<iframe src="[^"]*\/board\.html\?sample=demo-salvatores"/); assert.equal(r.headers.get("X-Robots-Tag"), "noindex");
  r = await sampleFn(req("/api/sample?code=demo-salvatores&open=1"));
  let d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.ok(d.kind === "layout" && d.layout.id === n55.id && d.propertyName === "Salvatore's Pizza" && d.sample.slug === "demo-salvatores" && d.images.hero);
  assert.ok(d.lists.content.lists.specials.entries[0].image === "img:latte-2" && d.images["latte-2"]);
  await sampleFn(req("/api/sample?code=demo-salvatores"));
  assert.equal(link.opens, 1, "only the first load counts");
  // the board's phone menu names the sample's building too
  const pm = await (await menuFn(req(`/m/${n55.menu_code}`))).text();
  assert.match(pm, /Salvatore&#39;s Pizza/);
  // 1Point lengthens it (from today), then turns it off
  const patch = (body) => fake.handle(new Request(`${SB}/rest/v1/sample_links?slug=eq.demo-salvatores`, { method: "PATCH", body: JSON.stringify(body), headers: asU(admin) }));
  assert.equal((await patch({ days: 90 })).status, 200);
  assert.equal(Math.round((Date.parse(link.expires_at) - Date.now()) / 86400_000), 90);
  assert.equal((await patch({ opens: 0 })).status, 403);
  assert.equal((await patch({ turned_off_at: new Date().toISOString() })).status, 200);
  r = await sampleFn(req("/api/sample?code=demo-salvatores&open=1"));
  assert.equal(r.status, 410); assert.equal(link.opens, 1);
  // T0b (Scot): its board's phone menu (the QR code) and See the board end with it; opened again, they're back
  assert.equal((await menuFn(req(`/m/${n55.menu_code}`))).status, 404);
  assert.equal((await menuFn(req(`/api/menu?code=${n55.menu_code}`))).status, 404);
  assert.equal((await patch({ turned_off_at: null, days: 30, expires_at: new Date().toISOString() })).status, 200);
  assert.equal((await menuFn(req(`/m/${n55.menu_code}`))).status, 200);
  assert.equal((await patch({ turned_off_at: new Date().toISOString() })).status, 200);
  // a customer's board on no screen and with no link keeps its phone menu as always
  const custBoard = fake.T.layouts.find((l) => l.published_version && fake.T.organizations.find((o) => o.id === l.org_id)?.kind === "owner");
  if (custBoard) assert.equal((await menuFn(req(`/api/menu?code=${custBoard.menu_code}`))).status, 200);
  assert.equal((await sampleFn(req("/api/sample?code=no-such-link"))).status, 404);
  assert.equal((await sampleFn(req("/api/sample?code=x"))).status, 404);
  // past its date
  await make(admin, { slug: "demo-old", layout_id: n55.id, days: 30 });
  fake.T.sample_links.find((x) => x.slug === "demo-old").expires_at = new Date(Date.now() - 1000).toISOString();
  assert.equal((await sampleFn(req("/api/sample?code=demo-old"))).status, 410);
  // the board: sample mode reads the code, draws read-only with the mark
  const core = readFileSync(new URL("../public/screen-core.js", import.meta.url), "utf8"), bj = readFileSync(new URL("../public/board.js", import.meta.url), "utf8"), bh = readFileSync(new URL("../public/board.html", import.meta.url), "utf8");
  assert.ok(core.includes("const CHECKS_IN = !PREVIEW && !VIEW && !MENU && !SAMPLE;"));
  for (const w of ["/api/sample?code=", "This sample has ended. Ask WayTuGo for a new link.", "const READ_ONLY = MENU || SAMPLE;", "This menu link isn't active."]) assert.ok(bj.includes(w), w);
  assert.ok(bh.includes('id="sample-mark"') && bh.includes("Sample · WayTuGo"));
  // the console: Copy to an account in Menus, the account types, the Sample tab
  const cjs = readFileSync(new URL("../public/console.js", import.meta.url), "utf8"), ch = readFileSync(new URL("../public/console.html", import.meta.url), "utf8"), cl = readFileSync(new URL("../public/console-layouts.js", import.meta.url), "utf8");
  for (const w of ["data-copy-menu", "function copyDialog(", '"/api/shops"', 'templates: "WayTuGo templates"', 'samples: "WayTuGo samples"', "function readLoc("]) assert.ok(cjs.includes(w), w);
  for (const w of ['data-ltab="sample"', 'id="sample-make"', 'id="sample-rows"']) assert.ok(ch.includes(w), w);
  for (const w of ['const SAMPLE_BASE = "https://waytugo.com/s/";', "async function loadSamples(", "data-sample-off"]) assert.ok(cl.includes(w), w);
});

test("T1: the coffee-shop template: both boards clean (the counter board's lists and rooms; the portrait board offers Today's specials and the chalk note on the same menu); no real shop's name", async () => {
  const { offerLists } = await import("../netlify/functions/layouts.mjs");
  const d55 = JSON.parse(readFileSync(new URL("../layouts/template-coffee-55.json", import.meta.url), "utf8"));
  const d32 = JSON.parse(readFileSync(new URL("../layouts/template-coffee-32.json", import.meta.url), "utf8"));
  const c55 = LF.checkLayout(d55);
  assert.deepEqual(c55.errors, []);
  const ex = MF.extractMenu(c55.doc);
  const rooms = Object.fromEntries(ex.spec.lists.map((l) => [l.key, l.room]));
  assert.deepEqual({ espresso: rooms.espresso, brewed: rooms.brewed, bakery: rooms.bakery, seasonal: rooms.seasonal, "take-home": rooms["take-home"] }, { espresso: 9, brewed: 6, bakery: 9, seasonal: 4, "take-home": 4 });
  assert.equal(c55.doc.options?.[0]?.key, "seasonal");
  const pics = new Set(JSON.stringify(d55).match(/img:[a-z0-9-]+/g));
  assert.deepEqual([...pics].sort(), ["img:butter-croissant", "img:cinnamon-roll", "img:coffee-beans", "img:cold-brew", "img:latte-art", "img:maple-latte", "img:sausage-biscuit"]);
  const off = offerLists(d32, { spec: ex.spec });
  assert.deepEqual(off.offer.map((o) => [o.key, o.room]), [["specials", 6], ["note", 1]]);
  assert.deepEqual(LF.checkLayout(d32, { lists: [...ex.spec.lists, ...off.spec.lists] }).errors, []);
  for (const d of [d55, d32]) assert.ok(!/Donut Joe|O'Henry|Salvatore|Filling Station|Our Place|Dowdle|Mi Barrio/i.test(JSON.stringify(d.blocks)), "an invented shop");
});

test("T2: the Italian-American template and The Filling Station sample: all four boards clean; Make lists keeps each special's days and times; the board keeps room for the most specials on at once; a rotator with no captions; no real shop in the template", async () => {
  const { offerLists } = await import("../netlify/functions/layouts.mjs");
  const read = (f) => JSON.parse(readFileSync(new URL(`../layouts/${f}`, import.meta.url), "utf8"));
  for (const [f55, f32, offer] of [["template-italian-55.json", "template-italian-32.json", [["note", 1], ["events", 4], ["desserts", 7]]],
    ["the-filling-station-55.json", "the-filling-station-32.json", [["note", 1], ["events", 4], ["desserts", 7]]]]) {
    const d55 = read(f55), d32 = read(f32);
    const c55 = LF.checkLayout(d55);
    assert.deepEqual(c55.errors, [], f55);
    const ex = MF.extractMenu(c55.doc);
    const L = ex.spec.lists.find((l) => l.key === "specials");
    assert.ok(L.schedule, "specials is scheduled");
    const entries = ex.content.lists.specials.entries;
    assert.ok(entries.length >= 10 && entries.every((e) => e.when && (e.when.days || e.when.from)), `${f55}: each special keeps its days and times`);
    assert.deepEqual(MF.checkMenuContent(ex.spec, ex.content).errors, [], "the made menu passes the menu's own rules");
    // what's on: Monday noon is lunch; Wednesday 7 pm is pasta night; Saturday 1 pm the nachos
    const on = (date, dow, hm) => MF.shownEntries(L, ex.content.lists.specials, { date, dow, hm }).map((e) => e.name);
    assert.ok(on("2026-11-02", 1, "12:00").every((n) => /^Lunch/.test(n)) && on("2026-11-02", 1, "12:00").length >= 2, JSON.stringify(on("2026-11-02", 1, "12:00")));
    assert.ok(on("2026-11-04", 3, "19:00").some((n) => /^Wednesday/.test(n)));
    assert.ok(on("2026-11-07", 6, "13:00").some((n) => /nachos/i.test(n)));
    // the board keeps room for the most on at once (3), not the list's whole room
    assert.equal(MF.peakRoom(L, ex.content.lists.specials, "2026-11-02"), 3, f55);
    const drawn = MF.applyMenu(LF.checkLayout(ex.doc, { lists: ex.spec.lists }).doc, ex, { date: "2026-11-02", dow: 1, hm: "12:00" }, { room: true });
    assert.equal(drawn.blocks.find((b) => b.id === "specials").content.room, 3);
    assert.ok(drawn.blocks.find((b) => b.id === "pizza").content.room >= 10, "other lists keep their whole room");
    const off = offerLists(d32, { spec: ex.spec });
    assert.deepEqual(off.offer.map((o) => [o.key, o.room]), offer, f32);
    assert.deepEqual(LF.checkLayout(d32, { lists: [...ex.spec.lists, ...off.spec.lists] }).errors, [], f32);
  }
  // a list whose entries only have dates (Donut Joe's seasons) keeps its whole room
  assert.equal(MF.peakRoom({ room: 6, schedule: true }, { entries: [{ name: "a", when: { dates: { from: "2026-09-15", to: "2026-11-30" } } }, { name: "b" }] }, "2026-11-02"), 6);
  assert.equal(MF.peakRoom({ room: 6, schedule: true }, { entries: [{ name: "a" }, { name: "b" }] }, "2026-11-02"), 6);
  // an item's when is checked like a list entry's
  assert.match(LF.checkLayout({ ...read("template-italian-55.json"), blocks: [{ id: "x", type: "items", at: { col: 1, row: 1, w: 4, h: 4 }, content: { schedule: true, items: [{ name: "a", when: { days: [9] } }] } }] }).errors.map((e) => e.msg).join(" "), /1 = Monday to 7 = Sunday/);
  // the flyers: no captions over them, the board's own rotator rule
  const fs32 = LF.checkLayout(read("the-filling-station-32.json"));
  assert.equal(fs32.doc.blocks.find((b) => b.id === "events").content.captions, false);
  // the template is an invented shop; the sample is the real one
  for (const f of ["template-italian-55.json", "template-italian-32.json"]) assert.ok(!/Donut Joe|O'Henry|Salvatore|Filling Station|Our Place|Dowdle|Mi Barrio|Lorino/i.test(JSON.stringify(read(f).blocks)), `${f}: an invented shop`);
});

test("L1: a layout that turns: its other shape (\"turned\") checked as a layout of its own, every block placed or hidden; arrange gives the shape asked for; Gibbs in portrait", async () => {
  const LF = await import("../public/layout-format.mjs");
  const base = () => ({ format: 1, orientation: "landscape", grid: { cols: 24, rows: 13 }, viewing: { inches: 55, metres: 4 },
    blocks: [{ id: "a", type: "text", at: { col: 1, row: 1, w: 12, h: 2 }, content: { title: "One" } },
      { id: "b", type: "items", at: { col: 13, row: 1, w: 12, h: 6 }, content: { heading: "Two", items: [{ name: "X" }] } }] });
  const d = base(); d.turned = { grid: { cols: 12, rows: 24 }, blocks: { a: { at: { col: 1, row: 1, w: 12, h: 2 }, style: { align: "center" } }, b: { at: { col: 1, row: 3, w: 12, h: 8 }, columns: 2 } } };
  const r = LF.checkLayout(d);
  assert.deepEqual(r.errors, []);
  assert.equal(r.doc.turned.orientation, "portrait");
  const p = LF.arrange(r.doc, "portrait");
  assert.equal(p.orientation, "portrait"); assert.equal(p.grid.cols, 12); assert.equal(p.turnedFrom, "landscape");
  assert.deepEqual(p.blocks.find((x) => x.id === "a").at, { col: 1, row: 1, w: 12, h: 2 }); assert.equal(p.blocks.find((x) => x.id === "a").style.align, "center");
  assert.equal(p.blocks.find((x) => x.id === "b").content.columns, 2);
  assert.equal(LF.arrange(r.doc, "landscape"), r.doc);
  assert.equal(LF.arrange(LF.checkLayout(base()).doc, "portrait"), null, "a layout that doesn't turn has no portrait");
  assert.deepEqual(LF.shapesOf(r.doc), ["landscape", "portrait"]);
  // "hide" leaves a block out of that shape
  const h = base(); h.turned = { grid: { cols: 12, rows: 24 }, blocks: { a: { at: { col: 1, row: 1, w: 12, h: 2 } }, b: "hide" } };
  assert.deepEqual(LF.arrange(LF.checkLayout(h).doc, "portrait").blocks.map((x) => x.id), ["a"]);
  // every block named; none that isn't on the layout; only at, style and columns; placed inside the other grid
  const miss = base(); miss.turned = { grid: { cols: 12, rows: 24 }, blocks: { a: { at: { col: 1, row: 1, w: 12, h: 2 } } } };
  assert.match(LF.checkLayout(miss).errors.map((e) => e.msg).join(" "), /"b" isn't placed/);
  const extra = base(); extra.turned = { grid: { cols: 12, rows: 24 }, blocks: { a: "hide", b: "hide", z: "hide" } };
  assert.match(LF.checkLayout(extra).errors.map((e) => e.msg).join(" "), /a block "z", which isn't on the layout/);
  const bad = base(); bad.turned = { grid: { cols: 12, rows: 24 }, blocks: { a: { at: { col: 1, row: 1, w: 12, h: 2 }, content: {} }, b: { at: { col: 1, row: 3, w: 30, h: 2 } } } };
  const be = LF.checkLayout(bad).errors;
  assert.ok(be.some((e) => /"content" isn't something a block can change in portrait/.test(e.msg)) && be.some((e) => /turned \(portrait\)/.test(e.where)), JSON.stringify(be));
  // its guardrails speak for that shape
  const small = base(); small.turned = { grid: { cols: 12, rows: 24 }, viewing: { inches: 32, metres: 6 }, blocks: { a: { at: { col: 1, row: 1, w: 12, h: 2 } }, b: { at: { col: 1, row: 3, w: 12, h: 8 } } } };
  assert.ok(LF.checkLayout(small).warnings.some((w) => /^In portrait: /.test(w.msg)), "the portrait's own text-size warning");
  // Gibbs: the wayfinding board turns; in portrait the stand's switch still shows one map and its directions
  const g = LF.checkLayout(JSON.parse(readFileSync(new URL("../layouts/gibbs-garden-55.json", import.meta.url), "utf8")));
  assert.deepEqual(g.errors, []);
  const gp = LF.applyLook(LF.arrange(g.doc, "portrait"), { options: { "at-pottery": true } });
  const shown = gp.blocks.filter((b) => b.on !== false).map((b) => b.id);
  assert.ok(shown.includes("map-pottery") && !shown.includes("map-entrance") && shown.includes("ways-pottery") && !shown.includes("slogan"), shown.join(","));
  assert.equal(gp.blocks.find((b) => b.id === "ways-pottery").content.columns, 3);
  // L1b: in portrait the maps are their wide versions (a photo may show its own picture in the other shape); only a photo can
  assert.equal(gp.blocks.find((b) => b.id === "map-pottery").content.image, "img:gibbs-map-pottery-wide");
  assert.equal(LF.arrange(g.doc, "landscape").blocks.find((b) => b.id === "map-pottery").content.image, "img:gibbs-map-pottery-tall");
  const img = base(); img.turned = { grid: { cols: 12, rows: 24 }, blocks: { a: { at: { col: 1, row: 1, w: 12, h: 2 }, image: "img:x" }, b: "hide" } };
  assert.ok(LF.checkLayout(img).errors.some((e) => /Only a photo can show another picture/.test(e.msg)));
});

test("L2: the logo block: the picture, the name or both; the name right, left or below; left, centre or right; per board (1Point's), kept in History's words", async () => {
  const LF = await import("../public/layout-format.mjs"), MF = await import("../public/menu-format.mjs");
  const doc = (content, style = {}) => ({ format: 1, orientation: "landscape", name: "L2", grid: { cols: 12, rows: 6, gap: 10, margin: 30 },
    theme: { palette: { bg: "#ffffff", ink: "#111111" }, fonts: { display: "Instrument Sans", body: "Instrument Sans" } },
    blocks: [{ id: "logo", type: "logo", at: { col: 1, row: 1, w: 6, h: 2 }, style, content }] });
  const ok = LF.checkLayout(doc({ image: "img:mark", text: "Gibbs Garden Center", show: "both", place: "below", tone: "muted" }, { align: "center" }));
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.doc.blocks[0].content.show, "both"); assert.equal(ok.doc.blocks[0].content.place, "below"); assert.equal(ok.doc.blocks[0].content.tone, "muted");
  for (const bad of [{ show: "all" }, { place: "above" }, { tone: "pink" }]) assert.ok(LF.checkLayout(doc({ text: "X", ...bad })).errors.length, JSON.stringify(bad));
  // a board's choice overrides the design: show, place and align
  const d = ok.doc;
  const drawn = LF.applyLook(d, { sizes: { logoShow: "name", logoPlace: "left", logoAlign: "right" } }).blocks[0];
  assert.equal(drawn.content.show, "name"); assert.equal(drawn.content.place, "left"); assert.equal(drawn.style.align, "right");
  const as = LF.applyLook(d, {}).blocks[0];
  assert.equal(as.content.show, "both"); assert.equal(as.style.align, "center");
  assert.deepEqual(LF.boardChoice(d, { sizes: { logoShow: "everything", logoAlign: "middle" } }).sizes.logoShow, null);
  // the rules (as 44-logo-block.sql) and History's lines
  assert.equal(MF.boardProblem({ sizes: { logoShow: "both", logoPlace: "below", logoAlign: "center" } }), "");
  assert.match(MF.boardProblem({ sizes: { logoShow: "all" } }), /picture, the name or both/);
  assert.match(MF.boardProblem({ sizes: { logoPlace: "above" } }), /right of the picture/);
  assert.match(MF.boardProblem({ sizes: { logoAlign: "middle" } }), /left, centre or right/);
  const lines = MF.menuChanges({ lists: [] }, { lists: {}, boards: {} }, { lists: {}, boards: { b1: { sizes: { logoShow: "both", logoPlace: "below" } } } }, 40, { b1: "Wayfinding" });
  assert.ok(lines.some((l) => l === "Board look (Wayfinding): logo shows (as designed) → picture and name") && lines.some((l) => l === "Board look (Wayfinding): logo (as designed) → name below"), lines.join(" | "));
  // L2b: the name's font, size, lines and weight
  const nm = LF.applyLook(d, { sizes: { logoFont: "Poppins", logoSize: 80, logoLine: "one", logoWeight: "regular" } }).blocks[0].content;
  assert.deepEqual([nm.nameFont, nm.nameSize, nm.line, nm.weight], ["Poppins", 80, "one", "regular"]);
  assert.equal(LF.boardChoice(d, { sizes: { logoFont: "Comic Sans MS", logoSize: 150 } }).sizes.logoFont, null);
  assert.equal(LF.boardChoice(d, { sizes: { logoSize: 150 } }).sizes.logoSize, 100);
  assert.deepEqual(LF.checkLayout(doc({ text: "X", line: "one", weight: "regular" })).errors, []);
  assert.ok(LF.checkLayout(doc({ text: "X", line: "two" })).errors.length);
  assert.equal(MF.boardProblem({ sizes: { logoFont: "Poppins", logoSize: 140, logoLine: "wrap", logoWeight: "bold" } }), "");
  assert.match(MF.boardProblem({ sizes: { logoFont: "Comic Sans MS" } }), /isn't one of WayTuGo's fonts/);
  assert.match(MF.boardProblem({ sizes: { logoSize: 65 } }), /60% to 140%/);
  const l2 = MF.menuChanges({ lists: [] }, { lists: {}, boards: {} }, { lists: {}, boards: { b1: { sizes: { logoFont: "Poppins", logoSize: 80, logoLine: "one" } } } }, 40, { b1: "Wayfinding" });
  assert.ok(["Board look (Wayfinding): logo's name in (as designed) → Poppins", "Board look (Wayfinding): logo's name 100% → 80%", "Board look (Wayfinding): logo's name (as designed) → one line"].every((x) => l2.includes(x)), l2.join(" | "));
});

test("G1: Gibbs Garden Center's sample: both boards clean; the board's switch shows one map and its directions at a time; the seasons take turns by date; the gift shop board's lists; Poppins is a board font", async () => {
  const { offerLists } = await import("../netlify/functions/layouts.mjs");
  const read = (f) => JSON.parse(readFileSync(new URL(`../layouts/${f}`, import.meta.url), "utf8"));
  assert.ok(LF.FONTS.Poppins && LF.FONTS.Poppins.files.every(([f]) => existsSync(new URL(`../public/fonts/${f}`, import.meta.url))), "Poppins and its files");
  const d55 = read("gibbs-garden-55.json"), d32 = read("gibbs-garden-32.json");
  const c55 = LF.checkLayout(d55);
  assert.deepEqual(c55.errors, []);
  const ex = MF.extractMenu(c55.doc);
  const doc = LF.checkLayout(ex.doc, { lists: ex.spec.lists }).doc;
  const on = (opts, date) => { const ids = new Set(); for (const b of doc.blocks) { const sw = b.showWhen; if (sw && ((opts[sw.option] ?? false) ? "on" : "off") !== sw.is) continue; const ds = (b.when || []).map((w) => w.dates).filter(Boolean); if (ds.length && !ds.some((x) => date >= x.from && date <= x.to)) continue; ids.add(b.id); } return ids; };
  let ids = on({}, "2026-11-06");
  assert.ok(ids.has("map-entrance") && ids.has("ways-entrance") && !ids.has("map-pottery") && !ids.has("ways-pottery") && ids.has("season-fall") && !ids.has("season-spring"), [...ids].join(" "));
  ids = on({ "at-pottery": true }, "2027-04-10");
  assert.ok(ids.has("map-pottery") && ids.has("ways-pottery") && !ids.has("map-entrance") && ids.has("season-spring") && !ids.has("season-fall"), [...ids].join(" "));
  assert.deepEqual(doc.options.map((o) => [o.key, o.default]), [["at-pottery", false]]);
  const off = offerLists(d32, { spec: ex.spec });
  assert.deepEqual(off.offer.map((o) => [o.key, o.room]), [["shop-pics", 8], ["shop", 8], ["coming-up", 3]]);
  assert.deepEqual(LF.checkLayout(d32, { lists: [...ex.spec.lists, ...off.spec.lists] }).errors, []);
  // every picture the boards ask for is in the keyed pictures list
  const md = readFileSync(new URL("../layouts/gibbs-garden-pictures.md", import.meta.url), "utf8");
  for (const k of [...JSON.stringify([d55, d32]).matchAll(/img:([a-z0-9-]+)/g)].map((m) => m[1])) assert.ok(md.includes(`\`${k}\``), `${k} in the pictures list`);
  // G1c (Scot): ticking the two maps in Add lists was refused ("The name is 46 characters; this list has room for 40"):
  // a picture's list now has room for its own description
  {
    const d55 = JSON.parse(readFileSync(new URL("../layouts/gibbs-garden-55.json", import.meta.url), "utf8"));
    const ex = MF.extractMenu(LF.checkLayout(d55).doc, ["map-entrance", "map-pottery"]);
    assert.deepEqual(ex.made.sort(), ["map-entrance", "map-pottery"]);
    assert.deepEqual(MF.checkMenuContent(MF.checkMenuSpec(ex.spec).spec, ex.content).errors, [], "the maps' lists are made");
  }
});

test("T1b: the shop's brand: its rules; drawn on every board (name, logo, colours, fonts) and the phone menu; only 1Point changes it; a copy takes the name on the boards", async () => {
  // the fonts are the same list in both files
  assert.deepEqual(MF.BRAND_FONTS, Object.keys(LF.FONTS));
  // the rules
  assert.equal(MF.brandProblem({ name: "O'Henry's", colours: { bg: "#f3eee3" }, fonts: { display: "Playfair Display" } }), null);
  assert.match(MF.brandProblem({ colours: { bg: "cream" } }), /like #3b2620/);
  assert.match(MF.brandProblem({ fonts: { display: "Comic Sans MS" } }), /isn't one of WayTuGo's fonts/);
  assert.match(MF.brandProblem({ logo: "img:nope" }, { images: new Set(["latte"]) }), /no picture "nope"/);
  assert.match(MF.brandProblem({ slogan: "x" }), /isn't part of the brand/);
  assert.match(MF.brandProblem({ name: "x".repeat(61) }), /1 to 60/);
  // drawn: the template's name and picture give way; colours with readable text on them; fonts
  const d55 = LF.checkLayout(JSON.parse(readFileSync(new URL("../layouts/template-coffee-55.json", import.meta.url), "utf8"))).doc;
  const withPic = { ...d55, blocks: d55.blocks.map((b) => (b.type === "logo" ? { ...b, content: { ...b.content, image: "img:daybreak-logo" } } : b)) };
  const brand = { name: "O'Henry's Coffees", colours: { bg: "#f3eee3", ink: "#3b2620", accent: "#b98454", panel: "#3b2620", highlight: "#5a3d2e" }, fonts: { display: "Playfair Display" } };
  const b1 = LF.applyBrand(withPic, brand);
  const logo = b1.blocks.find((b) => b.type === "logo");
  assert.equal(logo.content.text, "O'Henry's Coffees"); assert.ok(!logo.content.image, "the template's picture gives way to the name");
  assert.equal(LF.applyBrand(withPic, { logo: "img:oh-logo" }).blocks.find((b) => b.type === "logo").content.image, "img:oh-logo");
  const p = b1.theme.palette;
  assert.ok(p.bg === "#f3eee3" && p.ink === "#3b2620" && p.panel === "#3b2620" && p.onPanel === "#f3eee3");
  assert.ok(LF.contrast(p.onAccent, p.accent) >= 2.5 && LF.contrast(p.onHighlight, p.highlight) >= 4.5 && p.muted !== d55.theme.palette.muted);
  assert.equal(b1.theme.fonts.display, "Playfair Display"); assert.equal(b1.theme.fonts.body, d55.theme.fonts.body, "a font left out keeps the template's");
  assert.equal(LF.applyBrand(d55, null), d55);
  // the chalkboard keeps its slate and chalk lettering, with the brand's name
  const chalk = LF.applyLook(b1, { look: "chalkboard" });
  assert.ok(chalk.theme.palette.bg === LF.SLATE && chalk.blocks.find((b) => b.type === "logo").content.text === "O'Henry's Coffees");
  // in the menu: checked, and its changes in History
  const spec = { lists: [{ key: "coffee", name: "Coffee", kind: "items", room: 4, fields: ["name", "price"] }] };
  assert.equal(MF.checkMenuContent(spec, { lists: {}, brand }).errors.length, 0);
  assert.equal(MF.checkMenuContent(spec, { lists: {}, brand: { colours: { bg: "red" } } }).errors[0].where, "Brand");
  assert.deepEqual(MF.menuChanges(spec, { lists: {} }, { lists: {}, brand: { name: "O'Henry's" } }), ["Brand: name (the template's) → O'Henry's"]);
  // only 1Point changes it: the owner's save keeps 1Point's brand
  const admin = await login("scot@1pointusa.com", "admin-pass"), owner = await login("leighann@barber.test", "owner-pass");
  const org = fake.T.organizations.find((o) => /Barber/.test(o.name));
  const m = { id: crypto.randomUUID(), org_id: org.id, name: "Brand test", customer_edit: true, spec, content: { lists: {} }, rev: 0, created_at: "", updated_at: "" };
  fake.T.menus.push(m);
  const save = (tok, content) => fake.handle(new Request(`${SB}/rest/v1/rpc/menu_save`, { method: "POST", body: JSON.stringify({ p_menu: m.id, p_base_rev: m.rev, p_content: content }), headers: { apikey: ANON_KEY, Authorization: `Bearer ${tok}`, "Content-Type": "application/json" } }));
  assert.equal((await save(admin, { lists: {}, brand })).status, 200);
  assert.equal((await save(owner, { lists: { coffee: { entries: [{ id: "c0001", name: "Latte" }] } }, brand: { name: "Mine now" } })).status, 200);
  assert.equal(m.content.brand.name, "O'Henry's Coffees"); assert.equal(m.content.lists.coffee.entries[0].name, "Latte");
  assert.equal((await save(owner, { lists: {} })).status, 200);
  assert.deepEqual(m.content.brand, brand, "leaving it out doesn't remove it");
  // screens and the phone menu: the brand in the answer, the name on the phone page
  const { toLayoutPayload } = await import("../netlify/functions/screen.mjs");
  const pl = toLayoutPayload({ key: "x", name: "x", orientation: "landscape" }, { id: crypto.randomUUID(), name: "B", doc: d55, lists: { id: m.id, spec, content: m.content } }, null, {});
  assert.deepEqual(pl.brand, brand);
  assert.equal(toLayoutPayload({ key: "x", name: "x", orientation: "landscape" }, { id: "y", name: "B", doc: d55, lists: { id: m.id, spec, content: { lists: {}, brand: { colours: { bg: "red" } } } } }, null, {}).brand, null);
  // the console and the editor
  const ed = readFileSync(new URL("../public/menu-edit.js", import.meta.url), "utf8"), cj = readFileSync(new URL("../public/console.js", import.meta.url), "utf8"), bj = readFileSync(new URL("../public/board.js", import.meta.url), "utf8");
  for (const w of ["function brandHtml(", "(E.admin ? brandHtml() : \"\")", "brand: content.brand || null"]) assert.ok(ed.includes(w), w);
  assert.ok(cj.includes('field("cp-brand", "Name on the boards"') && cj.includes("board_name:"));
  assert.ok(bj.includes("applyBrand(checked.doc, data.brand)"));
  fake.T.menus.splice(fake.T.menus.indexOf(m), 1);
});

test("T1c: the size guardrail: pictures with no words aren't measured, one decimal; Publish's pop-up; the editor says when no published board shows a list, or a board was published since it opened", async () => {
  const doc = { format: 1, orientation: "landscape", viewing: { inches: 55, metres: 4 }, grid: { cols: 12, rows: 6 }, blocks: [
    { id: "pic", type: "photo", at: { col: 1, row: 1, w: 3, h: 3 }, content: { image: "img:x" } },
    { id: "pic-words", type: "photo", at: { col: 4, row: 1, w: 3, h: 3 }, style: { size: "xs" }, content: { image: "img:x", caption: "Latte", line: "Steamed milk" } },
    { id: "spin", type: "rotator", at: { col: 7, row: 1, w: 3, h: 3 }, content: { items: [{ image: "img:x" }, { image: "img:y" }] } },
    { id: "list", type: "items", at: { col: 1, row: 4, w: 12, h: 3 }, style: { size: "xs" }, content: { items: [{ name: "Espresso", line: "A double shot", price: "$3" }] } }] };
  const w = LF.checkLayout(doc).warnings.filter((x) => x.kind === "small").map((x) => x.where);
  assert.deepEqual(w.sort(), ['block "list"', 'block "pic-words"']);
  assert.match(LF.checkLayout(doc).warnings.find((x) => x.kind === "small").msg, /about \d+\.\d mm .* at least \d+\.\d mm/);
  const cl = readFileSync(new URL("../public/console-layouts.js", import.meta.url), "utf8"), ed = readFileSync(new URL("../public/menu-edit.js", import.meta.url), "utf8");
  for (const x of ["function publishPopup(", "Not published yet: ", "Publish anyway", "In the draft only: Publish to show it"]) assert.ok(cl.includes(x), x);
  for (const x of ["Not on a board yet: no published board shows this list", "A board on this menu was published since you opened this page."]) assert.ok(ed.includes(x), x);
});

test("T1d: a board's sizes: the QR code the same size on the glass on any screen (never past its spot), the logo's share; only 1Point sets them", async () => {
  assert.equal(MF.boardProblem({ sizes: { qr: "s", logo: 80 } }), "");
  assert.match(MF.boardProblem({ sizes: { qr: "xl" } }), /Small, Medium or Large/);
  assert.match(MF.boardProblem({ sizes: { logo: 50 } }), /60% to 100%/);
  assert.match(MF.boardProblem({ sizes: { clock: 1 } }), /QR code, the logo, the headings and the body text/);
  const d55 = LF.checkLayout(JSON.parse(readFileSync(new URL("../layouts/template-coffee-55.json", import.meta.url), "utf8"))).doc;
  const qr = d55.blocks.find((b) => b.type === "qr"), fill = LF.qrSide(d55, qr);
  assert.equal(LF.qrSide(d55, qr, {}), fill, "no size: it fills its spot");
  const s55 = LF.qrSide(d55, qr, { size: "s", inches: 55 }), s32 = LF.qrSide(d55, qr, { size: "s", inches: 32 });
  assert.ok(s55 < s32, "the same 7 cm takes fewer of a 55-inch board's pixels than a 32-inch's");
  assert.ok(Math.abs(s55 * LF.mmPerPx(55) - 70) < 1, `${s55 * LF.mmPerPx(55)} mm`);
  assert.equal(LF.qrSide(d55, qr, { size: "l", inches: 32 }), fill, "never past its spot");
  assert.deepEqual(LF.boardChoice(d55, { sizes: { qr: "m", logo: 70 } }).sizes, { qr: "m", logo: 70, headings: 100, body: 100, qrcode: "white", logoShow: null, logoPlace: null, logoAlign: null, logoFont: null, logoSize: 100, logoLine: null, logoWeight: null });
  assert.deepEqual(LF.boardChoice(d55, {}).sizes, { qr: null, logo: 100, headings: 100, body: 100, qrcode: "white", logoShow: null, logoPlace: null, logoAlign: null, logoFont: null, logoSize: 100, logoLine: null, logoWeight: null });
  // T1e: the headings' and body text's sizes
  assert.deepEqual(LF.boardChoice(d55, { sizes: { headings: 120, body: 90 } }).sizes, { qr: null, logo: 100, headings: 120, body: 90, qrcode: "white", logoShow: null, logoPlace: null, logoAlign: null, logoFont: null, logoSize: 100, logoLine: null, logoWeight: null });
  assert.equal(MF.boardProblem({ sizes: { headings: 130, body: 80 } }), "");
  assert.match(MF.boardProblem({ sizes: { headings: 140 } }), /80% to 130%, in steps of 10/);
  // T1f: the QR code on its white square, or drawn on the board
  assert.equal(LF.boardChoice(d55, { sizes: { qrcode: "board" } }).sizes.qrcode, "board");
  assert.equal(LF.boardChoice(d55, { sizes: { qrcode: "odd" } }).sizes.qrcode, "white");
  assert.equal(MF.boardProblem({ sizes: { qrcode: "board" } }), "");
  assert.match(MF.boardProblem({ sizes: { qrcode: "inverted" } }), /white square or drawn on the board/);
  assert.deepEqual(MF.menuChanges({ lists: [] }, { lists: {} }, { lists: {}, boards: { [crypto.randomUUID()]: { sizes: { qrcode: "board" } } } }), ["Board look (a board): QR code on a white square → drawn on the board"]);
  assert.match(MF.boardProblem({ sizes: { body: 95 } }), /80% to 130%, in steps of 10/);
  assert.deepEqual(MF.menuChanges({ lists: [] }, { lists: {} }, { lists: {}, boards: { [crypto.randomUUID()]: { sizes: { headings: 120 } } } }), ["Board look (a board): headings 100% → 120%"]);
  assert.equal(LF.applyLook(d55, { sizes: { qr: "s" } }).look.sizes.qr, "s");
  assert.deepEqual(MF.menuChanges({ lists: [] }, { lists: {} }, { lists: {}, boards: { [crypto.randomUUID()]: { sizes: { qr: "s", logo: 80 } } } }), ["Board look (a board): QR code (fills its spot) → Small", "Board look (a board): logo 100% → 80%"]);
  // only 1Point: the owner's save keeps them
  const admin = await login("scot@1pointusa.com", "admin-pass"), owner = await login("leighann@barber.test", "owner-pass");
  const org = fake.T.organizations.find((o) => /Barber/.test(o.name)), lid = crypto.randomUUID();
  const m = { id: crypto.randomUUID(), org_id: org.id, name: "Sizes test", customer_edit: true, spec: { lists: [] }, content: { lists: {} }, rev: 0, created_at: "", updated_at: "" };
  fake.T.menus.push(m);
  const save = (tok, content) => fake.handle(new Request(`${SB}/rest/v1/rpc/menu_save`, { method: "POST", body: JSON.stringify({ p_menu: m.id, p_base_rev: m.rev, p_content: content }), headers: { apikey: ANON_KEY, Authorization: `Bearer ${tok}`, "Content-Type": "application/json" } }));
  assert.equal((await save(admin, { lists: {}, boards: { [lid]: { sizes: { qr: "s", logo: 80 } } } })).status, 200);
  assert.equal((await save(owner, { lists: {}, boards: { [lid]: { look: "chalkboard", sizes: { qr: "l" } } } })).status, 200);
  assert.deepEqual(m.content.boards[lid], { look: "chalkboard", sizes: { qr: "s", logo: 80 } });
  assert.equal((await save(owner, { lists: {} })).status, 200);
  assert.deepEqual(m.content.boards[lid], { sizes: { qr: "s", logo: 80 } }, "Back to WayTuGo's design keeps them");
  fake.T.menus.splice(fake.T.menus.indexOf(m), 1);
  const ed = readFileSync(new URL("../public/menu-edit.js", import.meta.url), "utf8"), bj = readFileSync(new URL("../public/board.js", import.meta.url), "utf8");
  assert.ok(ed.includes("function sizesHtml(") && ed.includes("${E.admin ? sizesHtml(b, ch) : \"\"}"));
  assert.ok(bj.includes("qrSide(doc, b, { size: doc.look?.sizes?.qr, inches: data?.screenInches })") && bj.includes("transform:scale(${k})"));
  assert.ok(bj.includes('for (const cap of el.querySelectorAll(".photo-cap"))') && bj.includes("for (const line of cap.children) if (line.scrollWidth > line.clientWidth + 1) return false;"), "a picture's caption is fitted too");
});

test("D1: Light and Dark: a board's two colour schemes, each with its fonts; checked; the brand on both (accent, panel and highlight on both, a background and text on the one they suit, fonts on both); the database's words", async () => {
  const LF = await import("../public/layout-format.mjs"), MF = await import("../public/menu-format.mjs");
  const pal = (bg, ink) => ({ bg, ink, muted: "#777777", accent: "#b3261e", onAccent: "#ffffff", panel: "#222222", onPanel: "#ffffff", highlight: "#2f5d50", onHighlight: "#ffffff", line: "#cccccc" });
  const base = { format: 1, orientation: "landscape", grid: { cols: 12, rows: 6 }, blocks: [{ id: "t", type: "text", at: { col: 1, row: 1, w: 6, h: 2 }, content: { title: "Hello" } }] };
  const both = { looks: ["dark", "light"], look: "dark", palettes: { dark: { palette: pal("#111111", "#f5f5f5"), fonts: { display: "Bebas Neue", body: "Poppins" } }, light: { palette: pal("#f6efe2", "#1f1a17"), fonts: { display: "Alfa Slab One", body: "Instrument Sans" } } } };
  const c = LF.checkLayout({ ...base, theme: both });
  assert.deepEqual(c.errors, []);
  assert.equal(c.doc.theme.palette.bg, "#111111", "drawn by default in its default look");
  assert.equal(c.doc.theme.fonts.display, "Bebas Neue");
  const lt = LF.applyLook(c.doc, { look: "light" });
  assert.equal(lt.theme.palette.bg, "#f6efe2"); assert.equal(lt.theme.fonts.display, "Alfa Slab One"); assert.equal(lt.look.look, "light");
  assert.equal(LF.applyLook(c.doc, null).theme.palette.bg, "#111111");
  assert.equal(LF.applyLook(c.doc, { look: "chalkboard" }).theme.palette.bg, "#111111", "a look it doesn't offer: its own default");
  // the rules
  const msg = (theme) => LF.checkLayout({ ...base, theme }).errors.map((e) => e.msg).join(" ");
  assert.match(msg({ looks: ["dark", "light"] }), /"palettes"/);
  assert.match(msg({ looks: ["dark", "light"], palettes: { dark: both.palettes.dark } }), /offers Light, so "palettes" needs "light"/);
  assert.match(msg({ ...both, looks: ["house", "dark", "light"], look: "dark" }), /doesn't offer House as well/);
  assert.match(msg({ looks: ["dark"], palettes: { dark: both.palettes.dark, light: both.palettes.light } }), /"light" isn't among the board's "looks"/);
  assert.match(msg({ ...both, palettes: { ...both.palettes, dusk: both.palettes.dark } }), /isn't Light or Dark/);
  assert.match(msg({ ...both, palettes: { ...both.palettes, dark: { palette: { bg: "black" } } } }), /must be a colour/);
  assert.deepEqual(LF.checkLayout({ ...base, theme: { ...both, looks: ["dark", "light", "chalkboard"] } }).errors, [], "Chalkboard goes with them");
  assert.ok(LF.checkLayout({ ...base, theme: { ...both, palette: pal("#ffffff", "#000000") } }).warnings.some((w) => /aren't used/.test(w.msg)), "a palette beside them: a warning, not a refusal");
  assert.deepEqual(LF.checkLayout(c.doc).errors.filter((e) => /^theme/.test(e.where)), [], "a checked copy's colours check again");
  // each look is checked for reading: a hard-to-read Light is caught even though Dark is drawn by default
  const poor = { ...both, palettes: { ...both.palettes, light: { palette: { ...pal("#f6efe2", "#e9e0d0") }, fonts: {} } } };
  assert.ok(LF.checkLayout({ ...base, theme: poor }).warnings.some((w) => /^In Light: /.test(w.msg)));
  // the brand: accent on both; a dark background and light text on Dark only; fonts on both
  const br = LF.applyBrand(c.doc, { colours: { accent: "#123456", bg: "#0a0a2a", ink: "#fafafa" }, fonts: { display: "Lora" } });
  assert.equal(br.theme.palettes.dark.palette.bg, "#0a0a2a"); assert.equal(br.theme.palettes.light.palette.bg, "#f6efe2");
  assert.equal(br.theme.palettes.dark.palette.accent, "#123456"); assert.equal(br.theme.palettes.light.palette.accent, "#123456");
  assert.equal(br.theme.palettes.light.fonts.display, "Lora"); assert.equal(br.theme.palettes.dark.fonts.display, "Lora");
  assert.equal(br.theme.palette.bg, "#0a0a2a", "the default look drawn with it");
  assert.equal(LF.applyLook(br, { look: "light" }).theme.palette.accent, "#123456");
  const brL = LF.applyBrand(c.doc, { colours: { bg: "#fff8ee" } });
  assert.equal(brL.theme.palettes.light.palette.bg, "#fff8ee"); assert.equal(brL.theme.palettes.dark.palette.bg, "#111111");
  // a House board's brand as before
  const h = LF.checkLayout({ ...base, theme: { palette: pal("#ffffff", "#000000") } }).doc;
  assert.equal(LF.applyBrand(h, { colours: { bg: "#0a0a2a" } }).theme.palette.bg, "#0a0a2a");
  assert.equal(LF.applyBrand(h, { colours: { bg: "#0a0a2a" } }).theme.palettes, undefined);
  // the menu's rules and History
  assert.equal(MF.boardProblem({ look: "light" }), ""); assert.equal(MF.boardProblem({ look: "dark" }), "");
  assert.match(MF.boardProblem({ look: "dusk" }), /House, Chalkboard, Light or Dark/);
  assert.deepEqual(MF.menuChanges({ lists: [] }, { lists: {} }, { lists: {}, boards: { [crypto.randomUUID()]: { look: "light" } } }), ["Board look (a board): (as designed) → Light"]);
});

test("D1: a look by the time of day: the day look from its time and the evening look from its, every day, by the building's clock; the sunrise-and-sunset tick box overrides the times (from the building's location; none: the times); the board, the phone menu and the editor follow it", async () => {
  const LF = await import("../public/layout-format.mjs"), MF = await import("../public/menu-format.mjs");
  // sunrise and sunset: Birmingham (the Perimeter Park building's location), within 3 minutes of the almanac
  const mins = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
  const near = (got, want) => Math.abs(mins(got) - mins(want)) <= 3;
  const nov = LF.sunTimes("2026-11-06", 33.4663, -86.808, "America/Chicago"), jun = LF.sunTimes("2026-06-21", 33.4663, -86.808, "America/Chicago");
  assert.ok(near(nov.rise, "06:11") && near(nov.set, "16:51"), JSON.stringify(nov));
  assert.ok(near(jun.rise, "05:37") && near(jun.set, "20:00"), JSON.stringify(jun), "summer time");
  const den = LF.sunTimes("2026-11-06", 39.74, -104.99, "America/Denver");
  assert.ok(near(den.rise, "06:34") && near(den.set, "16:52"), JSON.stringify(den), "another time zone");
  assert.equal(LF.sunTimes("2026-12-21", 78.2, 15.6, "Arctic/Longyearbyen"), null, "polar night");
  assert.equal(LF.sunTimes("2026-11-06", null, null, "America/Chicago"), null, "no location");
  // the schedule
  const looks = ["dark", "light"];
  const w = LF.lookWhen({ day: "light", evening: "dark", dayAt: "06:00", eveningAt: "17:00" }, looks);
  assert.deepEqual(w, { day: "light", evening: "dark", dayAt: "06:00", eveningAt: "17:00", sun: false });
  for (const [hm, want] of [["05:59", "dark"], ["06:00", "light"], ["16:59", "light"], ["17:00", "dark"], ["23:59", "dark"]]) assert.equal(LF.lookByTime(w, { hm }, null), want, hm);
  const night = LF.lookWhen({ day: "dark", evening: "light", dayAt: "20:00", eveningAt: "04:00" }, looks);
  assert.equal(LF.lookByTime(night, { hm: "23:00" }, null), "dark"); assert.equal(LF.lookByTime(night, { hm: "12:00" }, null), "light", "times across midnight");
  const sunny = LF.lookWhen({ day: "light", evening: "dark", dayAt: "06:00", eveningAt: "17:00", sun: true }, looks);
  assert.equal(LF.lookByTime(sunny, { hm: "16:55" }, { rise: "06:11", set: "16:51" }), "dark", "the tick box overrides 17:00");
  assert.equal(LF.lookByTime(sunny, { hm: "06:05" }, { rise: "06:11", set: "16:51" }), "dark");
  assert.equal(LF.lookByTime(sunny, { hm: "16:55" }, null), "light", "no location: the times");
  assert.equal(LF.lookWhen({ day: "light", evening: "light", dayAt: "06:00", eveningAt: "17:00" }, looks), null);
  assert.equal(LF.lookWhen({ day: "light", evening: "chalkboard", dayAt: "06:00", eveningAt: "17:00" }, looks), null, "a look the board doesn't offer");
  // boardChoice and applyLook follow it
  const doc = LF.checkLayout(JSON.parse(readFileSync(new URL("../layouts/template-burger-55.json", import.meta.url), "utf8"))).doc;
  const choice = { when: { day: "light", evening: "dark", dayAt: "06:00", eveningAt: "17:00", sun: true } };
  const at = (hm) => ({ now: { hm, date: "2026-11-06", dow: 5 }, sun: { rise: "06:11", set: "16:51" } });
  assert.equal(LF.boardChoice(doc, choice, at("12:00")).look, "light");
  assert.equal(LF.boardChoice(doc, choice, at("18:00")).look, "dark");
  assert.equal(LF.applyLook(doc, choice, at("12:00")).theme.fonts.display, "Alfa Slab One");
  assert.equal(LF.applyLook(doc, choice, at("18:00")).theme.fonts.display, "Bebas Neue");
  assert.equal(LF.boardChoice(doc, choice).look, "light", "no clock: the day look");
  assert.deepEqual(LF.boardChoice(doc, choice).when, { day: "light", evening: "dark", dayAt: "06:00", eveningAt: "17:00", sun: true });
  // the menu's rules (= 47-light-dark.sql) and History
  assert.equal(MF.boardProblem(choice), "");
  assert.equal(MF.boardProblem({ when: { day: "house", evening: "chalkboard", dayAt: "07:00", eveningAt: "18:30" } }), "");
  assert.match(MF.boardProblem({ when: { day: "dark", evening: "dark", dayAt: "06:00", eveningAt: "17:00" } }), /different looks/);
  assert.match(MF.boardProblem({ when: { day: "light", evening: "dark", dayAt: "6 am", eveningAt: "17:00" } }), /times of day/);
  assert.match(MF.boardProblem({ when: { day: "light", evening: "dark", dayAt: "17:00", eveningAt: "17:00" } }), /different times/);
  assert.match(MF.boardProblem({ when: { day: "light", evening: "dark", dayAt: "06:00", eveningAt: "17:00", days: [1] } }), /day look, an evening look/);
  assert.match(MF.boardProblem({ when: { day: "light", evening: "dark", dayAt: "06:00", eveningAt: "17:00", sun: "yes" } }), /ticked or not/);
  assert.deepEqual(MF.menuChanges({ lists: [] }, { lists: {} }, { lists: {}, boards: { [crypto.randomUUID()]: choice } }), ["Board look (a board): one look all day → Light by day, Dark in the evening, at sunrise and sunset"]);
  // the phone menu: as it is now in the building (its location from the building record, never from the layout)
  const { renderMenu } = await import("../netlify/functions/menu.mjs");
  const lid = crypto.randomUUID();
  const r = { layout: { id: lid, doc: JSON.parse(readFileSync(new URL("../layouts/template-burger-55.json", import.meta.url), "utf8")) }, images: {},
    lists: { id: "m", spec: { lists: [] }, content: { lists: {}, boards: { [lid]: choice } } }, prop: { name: "B", timezone: "America/Chicago", lat: 33.4663, lon: -86.808 } };
  const noon = Date.parse("2026-11-06T12:00:00-06:00"), evening = Date.parse("2026-11-06T16:55:00-06:00");
  assert.ok(renderMenu(r, "https://x", "ABCDEF", noon).includes("#f6efe2"), "Light at noon");
  assert.ok(renderMenu(r, "https://x", "ABCDEF", evening).includes("#17181a"), "Dark after sunset (4:51 pm), before the 5:00 pm time");
  assert.ok(renderMenu({ ...r, prop: { ...r.prop, lat: null, lon: null } }, "https://x", "ABCDEF", evening).includes("#f6efe2"), "no location: the 5:00 pm time");
  // the screen's answer carries the building's location (for sunrise and sunset) beside its time zone
  const { toLayoutPayload } = await import("../netlify/functions/screen.mjs");
  const pl = toLayoutPayload({ key: "x", name: "x", orientation: "landscape" }, { id: lid, name: "B", doc: r.layout.doc, lists: null }, { timezone: "America/Denver", lat: 39.74, lon: -104.99 }, {});
  assert.deepEqual(pl.place, { lat: 39.74, lon: -104.99 }); assert.equal(pl.timezone, "America/Denver");
  // the board page and the editor
  const bj = readFileSync(new URL("../public/board.js", import.meta.url), "utf8"), ed = readFileSync(new URL("../public/menu-edit.js", import.meta.url), "utf8");
  assert.ok(bj.includes("sunTimes(now.date, pl.lat, pl.lon, data?.timezone") && bj.includes("if (lookByTime(w, a.now, a.sun) !== drawnLook) { render(); return; }"));
  assert.ok(ed.includes('radio(`look:${b.id}`, "time", "By time of day", !!ch.when)') && ed.includes("Change at sunrise and sunset instead") && ed.includes("properties?org_id=eq.${m.org_id}&select=id,name,timezone,lat,lon"));
  // DP-14: the building's location and time zone in the menu editor, saved to the building (as the directory editor does)
  assert.ok(ed.includes("function placeHtml(b)") && ed.includes('Auth.db(`properties?id=eq.${id}`, { method: "PATCH", prefer: "return=minimal", body: { lat, lon, timezone: v("tz") } })'));
  // nothing about a place is in a template
  for (const f of ["template-burger-55.json", "template-burger-32.json"]) assert.ok(!/"(lat|lon|timezone|dayAt|eveningAt|sun)"\s*:/.test(readFileSync(new URL(`../layouts/${f}`, import.meta.url), "utf8")), `${f}: no place, time zone or look schedule in the template`);
});

test("D1: the burger-joint template (The Meet Market): Dark by default and Light; the counter board turns to portrait; its lists and rooms; the 32\" board offers Today's specials by day and time; six pictures; an invented shop", async () => {
  const LF = await import("../public/layout-format.mjs"), MF = await import("../public/menu-format.mjs");
  const { offerLists } = await import("../netlify/functions/layouts.mjs");
  const read = (f) => JSON.parse(readFileSync(new URL(`../layouts/${f}`, import.meta.url), "utf8"));
  const d55 = read("template-burger-55.json"), d32 = read("template-burger-32.json");
  const c55 = LF.checkLayout(d55);
  assert.deepEqual(c55.errors, []); assert.deepEqual(c55.warnings, []);
  assert.deepEqual(c55.doc.theme.looks, ["dark", "light"]); assert.equal(c55.doc.theme.look, "dark");
  assert.deepEqual(LF.shapesOf(c55.doc), ["landscape", "portrait"]);
  const port = LF.arrange(c55.doc, "portrait");
  assert.equal(port.orientation, "portrait"); assert.ok(!port.blocks.some((b) => b.id === "drinks-pic" && b.on !== false), "the drink photo steps aside in portrait");
  const ex = MF.extractMenu(d55);
  assert.deepEqual(Object.fromEntries(ex.spec.lists.filter((l) => ["burgers", "offbun", "sides", "drinks"].includes(l.key)).map((l) => [l.key, l.room])), { burgers: 9, offbun: 6, sides: 9, drinks: 5 });
  assert.equal(ex.content.lists.sides.entries[0].name, "Fried Cheese Chips");
  assert.deepEqual(MF.checkMenuContent(ex.spec, ex.content).errors, []);
  const off = offerLists(d32, { spec: ex.spec });
  assert.deepEqual(off.offer.map((o) => [o.key, o.room]), [["specials", 4]]);
  assert.deepEqual(LF.checkLayout(d32, { lists: [...ex.spec.lists, ...off.spec.lists] }).errors, []);
  const L = off.spec.lists[0], C = off.content.lists.specials;
  const on = (date, dow, hm) => MF.shownEntries(L, C, { date, dow, hm }).map((e) => e.name);
  assert.deepEqual(on("2026-11-04", 3, "12:30"), ["Burger of the Month: The Firecracker", "Weekday Lunch", "Wing Wednesday"]);
  assert.deepEqual(on("2026-11-07", 6, "11:00"), ["Burger of the Month: The Firecracker", "Weekend Brunch Burger"]);
  const pics = new Set(JSON.stringify([d55, d32]).match(/img:[a-z0-9-]+/g));
  assert.deepEqual([...pics].sort(), ["img:burger-bowl", "img:cheese-chips", "img:double-smash", "img:keto-shake", "img:pimento-bacon", "img:wings"]);
  const md = readFileSync(new URL("../layouts/template-burger-pictures.md", import.meta.url), "utf8");
  for (const p of pics) assert.ok(md.includes("`" + p.slice(4) + "`"), `${p} in the pictures list`);
  for (const d of [d55, d32]) assert.ok(!/Donut Joe|O'Henry|Salvatore|Filling Station|Our Place|Dowdle|Mi Barrio|Maker|Santos/i.test(JSON.stringify(d.blocks)), "an invented shop");
});

test("V1: the viewer's choices and its sample directory: kept within limits; the same choices always draw the same invented tenants; the extras, touch and shape reach the screen; one-line summary; the site's rules (= 48-viewer.sql)", async () => {
  const V = await import("../public/viewer-sample.mjs");
  const c = V.normalizeConfig({ kind: "touch", name: "  Landmark <b>Business</b>   Center ", tenants: 99, shape: "portrait", qr: true });
  assert.deepEqual(c, { v: 1, kind: "touch", name: "Landmark bBusiness/b Center", subtitle: "", tenants: 60, shape: "portrait", weather: true, qr: true, places: false, contacts: true, news: false });
  assert.equal(V.normalizeConfig({ tenants: 1 }).tenants, 4); assert.equal(V.normalizeConfig({ kind: "wayfinding" }).kind, "directory");
  assert.equal(V.configProblem(c), "");
  for (const [bad, re] of [[{ ...c, kind: "wayfinding" }, /building directory, a touch directory or a menu board/], [{ ...c, tenants: 61 }, /4 to 60/], [{ ...c, tenants: 12.5 }, /4 to 60/],
    [{ ...c, name: "x".repeat(61) }, /up to 60/], [{ ...c, email: "a@b.c" }, /isn't one of/], [{ ...c, qr: "yes" }, /on or off/], [{ ...c, v: 3 }, /version 1 or 2/]]) assert.match(V.configProblem(bad), re);
  const a = V.sampleTenants({ name: "Landmark", tenants: 12 }), b = V.sampleTenants({ name: "Landmark", tenants: 12 });
  assert.deepEqual(a, b, "the same choices, the same tenants (the console's redraw matches)");
  assert.notDeepEqual(a.map((t) => t.name), V.sampleTenants({ name: "Perimeter Park", tenants: 12 }).map((t) => t.name), "another building, another list");
  assert.equal(a.length, 12); assert.equal(new Set(a.map((t) => t.name)).size, 12);
  assert.deepEqual(a.map((t) => t.name), [...a.map((t) => t.name)].sort((x, y) => x.localeCompare(y)), "A to Z");
  const sixty = V.sampleTenants({ name: "Big", tenants: 60 });
  assert.equal(new Set(sixty.map((t) => t.name)).size, 60); assert.ok(sixty.some((t) => t.suite.startsWith("5")), "five floors");
  const d = V.sampleDirectory(c);
  assert.equal(d.propertyName, "Landmark bBusiness/b Center"); assert.equal(d.orientation, "portrait"); assert.equal(d.touch, true); assert.equal(d.tenants.length, 60);
  assert.equal(d.togo.enabled, true); assert.deepEqual(d.placeLists, []); assert.equal(d.weather.enabled, true); assert.equal(d.news.enabled, false);
  assert.equal(V.sampleDirectory({}).propertyName, "Stonepoint Office Park");
  assert.deepEqual(V.sampleDirectory({ contacts: false }).managedBy, {});
  assert.match(d.welcome, /demonstration content/);
  assert.equal(V.summary(c), "Touch directory · Landmark bBusiness/b Center · 60 tenants · portrait · weather, QR, contacts");
  assert.equal(V.summary({ weather: false, contacts: false }), "Building directory · (no name) · 10 tenants · landscape · no extras");
  // V1b: 10 tenants to start; News headlines, sample ones, in the box news and places share (the screen decides its room)
  assert.equal(V.normalizeConfig({}).tenants, 10);
  const withNews = V.sampleDirectory({ news: true, places: true });
  assert.equal(withNews.news.enabled, true); assert.equal(withNews.news.items.length, 6);
  assert.ok(withNews.news.items.every((n) => n.source === "Local news · sample") && withNews.news.items.some((n) => n.title === "Regional Airport Adds Three Nonstop Routes"), "real-life samples (V5f)");
  // V1c: people at each tenant on the touch directory (2 to 4, invented); events with the places; pictures only once added
  const touch = V.sampleTenants({ kind: "touch", name: "Landmark", tenants: 30 }), plain = V.sampleTenants({ name: "Landmark", tenants: 30 });
  assert.ok(touch.every((t) => t.people.length >= 2 && t.people.length <= 4), "2 to 4 people each");
  assert.ok(touch.every((t) => t.people.every((x) => x.first && x.last && x.title && /^\(205\) 555-\d{4}$/.test(x.phone) && /\.example$/.test(x.email))), "invented: 555 numbers, .example addresses");
  assert.deepEqual(touch.map((t) => t.name), plain.map((t) => t.name), "the same tenants either way");
  assert.ok(plain.every((t) => t.people.length === 0), "a building directory has no people");
  assert.deepEqual(V.sampleTenants({ kind: "touch", name: "Landmark", tenants: 30 }), touch, "the same people every time (the console's redraw)");
  assert.deepEqual(withNews.placeLists.map((l) => l.heading), ["Events", "Nearby"]);
  assert.equal(withNews.placeLists[0].items[0].name, "Holiday Market at City Center Plaza");
  assert.ok(withNews.news.items.every((n) => n.image === (V.PICS.length ? n.image : "")) && withNews.placeLists[0].items.every((e) => typeof e.image === "string"));
  const picsMd = readFileSync(new URL("../public/viewer-pics/README.md", import.meta.url), "utf8");
  for (const k of V.PICS) assert.ok(picsMd.includes("`" + k + "`"), k);
  for (const k of V.PICS) assert.ok(existsSync(new URL(`../public/viewer-pics/${k}.jpg`, import.meta.url)), `${k}.jpg is there`);
  assert.equal(withNews.keepInfo, true, "ticked, the box is kept (the viewer only)"); assert.equal(V.sampleDirectory({}).keepInfo, false);
  assert.deepEqual(V.sampleDirectory({}).news.items, []);
  assert.equal(V.configProblem({ ...V.normalizeConfig({}), news: "yes" }), "news is on or off.");
  const { news: _n, ...old } = V.normalizeConfig({}); assert.equal(V.configProblem(old), "", "a visit kept before V1b (no news) is fine");
  assert.equal(V.summary({ news: true, weather: false, contacts: false }), "Building directory · (no name) · 10 tenants · landscape · news");
  const sql49 = readFileSync(new URL("../supabase/49-viewer-news.sql", import.meta.url), "utf8");
  assert.ok(sql49.includes("'places', 'contacts', 'news')) then") && sql49.includes("if c ? 'news' and jsonb_typeof(c -> 'news') is distinct from 'boolean'"));
  // the database's rules say the same (48-viewer.sql)
  const sql = readFileSync(new URL("../supabase/48-viewer.sql", import.meta.url), "utf8");
  for (const w of ["'directory', 'touch'", "between 4 and 60", "> 60", "'landscape', 'portrait'", "'page', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'", ">= 120", ">= 5000", "interval '400 days'", "grant execute on function public.viewer_record(uuid, jsonb, integer, integer, text, jsonb) to service_role"]) assert.ok(sql.includes(w), w);
});

test("V1: /api/viewer keeps a visit only as it should be: POST, a code, real choices, a small body; only the page and utm_ words from the source; the page is framed only by WayTuGo's and 1Point's sites; a preview draws only what it's sent", async () => {
  const fn = (await import("../netlify/functions/viewer.mjs")).default, { cleanSource } = await import("../netlify/functions/viewer.mjs");
  const V = await import("../public/viewer-sample.mjs");
  const post = (b) => fn(new Request("https://x/api/viewer", { method: "POST", body: typeof b === "string" ? b : JSON.stringify(b) }));
  const id = crypto.randomUUID(), config = V.normalizeConfig({ name: "Test" });
  assert.equal((await fn(new Request("https://x/api/viewer"))).status, 405);
  assert.equal((await post("not json")).status, 400);
  assert.equal((await post({ id: "nope", config })).status, 400);
  assert.equal((await post({ id, config: { ...config, kind: "wayfinding" } })).status, 400);
  assert.equal((await post({ id, config, source: { page: "x".repeat(21000) } })).status, 413);   // (V5: room for the choices and a snapshot)
  assert.deepEqual(cleanSource({ page: " /waytugo-viewer ", utm_source: "google", ip: "203.0.113.9", email: "a@b.c", utm_term: 5 }), { page: "/waytugo-viewer", utm_source: "google" });
  const toml = readFileSync(new URL("../netlify.toml", import.meta.url), "utf8");
  assert.ok(toml.includes(`for = "/viewer.html"`) && toml.includes("frame-ancestors 'self' https://waytugo.com https://www.waytugo.com https://1pointusa.com https://www.1pointusa.com https://*.netlify.app"));
  const vj = readFileSync(new URL("../public/viewer.js", import.meta.url), "utf8");
  assert.ok(vj.includes('window.parent.postMessage({ source: "waytugo-viewer", ...msg }, parentOrigin)') && vj.includes("ALLOWED.some((re) => re.test(o))"), "messages only to an allowed page");
  assert.ok(!/localStorage|document\.cookie|navigator\.userAgent/.test(vj), "no cookies, no stored ids, nothing about the device");
  const dj = readFileSync(new URL("../public/display.js", import.meta.url), "utf8");
  assert.ok(dj.includes("if (draftMode || PREVIEW) return;"));
  assert.ok(dj.includes("if (news.sample) return;") && dj.includes("if (Array.isArray(sample)) { news.sample = true;"), "V1b: a preview's sample headlines, never replaced by the live feed");
  assert.ok(dj.includes('if (!stage.classList.contains("landscape") || (PREVIEW && data?.keepInfo)) return;'), "kept only in a preview; real screens unchanged");
  assert.ok(vj.includes("form.reset();"), "each visit starts from the defaults");
  assert.ok(dj.includes("if (PREVIEW && data?.keepInfo && newsWanted() && (attempt(u * 1.9, false, true) || attempt(u * 1.9, true, true))) return;"), "the viewer fits the names beside the box");
  assert.ok(dj.includes("fitTenants(); ensureRotation();   // V1b") && dj.includes("if (!data && !PREVIEW) setTimeout(() => location.reload(), 30000);"), "a preview's box turns at once, and a preview never reloads itself");
  const ch = readFileSync(new URL("../public/console.html", import.meta.url), "utf8"), cj = readFileSync(new URL("../public/console.js", import.meta.url), "utf8");
  assert.ok(ch.includes('id="tab-viewer" hidden>Viewer</button>') && cj.includes('$("tab-viewer").hidden = !S.admin;'), "the Viewer tab is 1Point's");
});

test("D2: Light and Dark for directory screens: the customer's choice, or one by day and the other in the evening (by the clock or at sunrise and sunset); it reaches the screen and the preview; the database's rules", async () => {
  const scr = fake.T.screens.find((x) => x.key === "ppi-1s");
  const dir = fake.T.directories.find((x) => x.id === scr.directory_id);
  const first = await screen(req("/api/screen?key=ppi-1s"));
  const d0 = await first.json();
  assert.equal(d0.look, "dark", "Dark by default"); assert.equal(d0.lookWhen, null);
  const when = { day: "light", evening: "dark", dayAt: "07:00", eveningAt: "18:30", sun: true };
  try {
    Object.assign(dir, { look: "light", look_when: when, updated_at: new Date(Date.now() + 1000).toISOString() });
    const next = await screen(req("/api/screen?key=ppi-1s", { headers: { "If-None-Match": first.headers.get("ETag") } }));
    assert.equal(next.status, 200, "a change of look is a new answer");
    const d1 = await next.json();
    assert.equal(d1.look, "light"); assert.deepEqual(d1.lookWhen, when);
  } finally { Object.assign(dir, { look: "dark", look_when: null }); }
  // only Dark and Light, and only a real schedule, reach a screen
  const pay = (look, look_when) => toPayload({ key: "k" }, { look, look_when }, {}, []);
  assert.equal(pay("neon").look, "dark");
  assert.equal(pay("dark", { day: "dark", evening: "dark", dayAt: "06:00", eveningAt: "17:00" }).lookWhen, null, "the same look twice");
  assert.equal(pay("dark", { day: "house", evening: "dark", dayAt: "06:00", eveningAt: "17:00" }).lookWhen, null, "a menu board's look");
  assert.deepEqual(pay("dark", { day: "dark", evening: "light", dayAt: "08:00", eveningAt: "20:00" }).lookWhen, { day: "dark", evening: "light", dayAt: "08:00", eveningAt: "20:00", sun: false });
  // the screen's rules are the menu boards': by the clock, and sunrise and sunset override the times
  const w = LF.lookWhen(when, ["dark", "light"]), sun = LF.sunTimes("2026-11-13", 33.52, -86.8, "America/Chicago");
  assert.ok(sun && sun.rise > "06:00" && sun.rise < "06:45" && sun.set > "16:30" && sun.set < "17:00", `Birmingham's sun on 13 November: ${JSON.stringify(sun)}`);
  assert.equal(LF.lookByTime(w, { hm: "06:45" }, sun), "light", "after sunrise, though before 07:00");
  assert.equal(LF.lookByTime(w, { hm: "17:30" }, sun), "dark", "after sunset, though before 18:30");
  assert.equal(LF.lookByTime({ ...w, sun: false }, { hm: "17:30" }, null), "light", "untick it: the times");
  const dj = readFileSync(new URL("../public/display.js", import.meta.url), "utf8");
  assert.ok(dj.includes('document.documentElement.classList.toggle("light", light)') && dj.includes('import("/layout-format.mjs")') && dj.includes("if (min !== lookMin) { lookMin = min; showLook(); }"), "the screen puts .light on the page, and checks the clock each minute");
  assert.ok(dj.includes("traffic.map.setOptions({ styles: light ? MAP_LIGHT : MAP_STYLE"), "the traffic map follows the look");
  const css = readFileSync(new URL("../public/display.css", import.meta.url), "utf8");
  assert.ok(css.includes("html.light {") && !/rgba\(13, 27, 46|rgba\(199, 205, 214, 0\.(0|1[0-4]|[2-9])/.test(css) && css.includes("html.light .slide:not(.text-only) .slide-text { color: #ffffff;"), "the page's colours come from variables the Light look swaps; a headline over its photo stays light");
  const ed = readFileSync(new URL("../public/edit.js", import.meta.url), "utf8"), eh = readFileSync(new URL("../public/edit.html", import.meta.url), "utf8");
  assert.ok(ed.includes('look: d.look === "light" ? "light" : "dark", look_when: d.look_when || null,') && ed.includes("lookWhen: d.look_when || null") && eh.includes('id="look-sun"') && eh.includes('value="time"> By time of day'), "the editor saves it and previews it");
  const sql = readFileSync(new URL("../supabase/50-directory-look.sql", import.meta.url), "utf8");
  assert.ok(sql.includes("add column if not exists look text not null default 'dark'") && sql.includes("check (look in ('dark', 'light'))") && sql.includes("before insert or update of look_when on public.directories")
    && sql.includes("not in ('day', 'evening', 'dayAt', 'eveningAt', 'sun')") && sql.includes("'The day look and the evening look are different looks.'"), "50's rules match the screen's");
  const chk = readFileSync(new URL("../supabase/check-directory-look.sql", import.meta.url), "utf8");
  assert.ok(chk.includes("perform set_config('role', 'authenticated', true)") && chk.includes("ALL 4 CHECKS PASSED"), "the check saves as signed-in users");
});

test("V2: the viewer's version 2: up to 20 tenants with the visitor's own names and suites over the samples (the samples stay put as the slider moves); Light or Dark; the logo and building photo (placeholders, or their own shown only in their browser); the site's rules (= 51-viewer-v2.sql)", async () => {
  const V = await import("../public/viewer-sample.mjs");
  const c = V.normalizeConfig({ v: 2, kind: "touch", tenants: 30, look: "light", logo: "own", photo: "sample", rows: [{ name: " Acme  <Dental> ", suite: "210" }, { name: "", suite: "B" }, { name: "", suite: "" }] });
  assert.equal(c.tenants, 20, "the slider's 20 at most"); assert.equal(c.look, "light"); assert.equal(c.logo, "own"); assert.equal(c.photo, "sample");
  assert.deepEqual(c.rows, [{ name: "Acme Dental", suite: "210" }, { name: "", suite: "B" }], "trimmed; nothing typed at the end isn't kept");
  assert.equal(V.configProblem(c), "");
  for (const [bad, re] of [[{ ...c, tenants: 21 }, /4 to 20/], [{ ...c, look: "dim" }, /Dark or Light/], [{ ...c, logo: "data:image/png;base64,AA" }, /off, the sample or their own/],
    [{ ...c, rows: Array.from({ length: 21 }, () => ({ name: "x", suite: "" })) }, /one for each tenant/], [{ ...c, rows: [{ name: "x", suite: "1", email: "a@b.c" }] }, /a name and a suite/],
    [{ ...c, rows: [{ name: "x", suite: "1234567890123" }] }, /up to 12/], [{ v: 1, ...V.normalizeConfig({}), look: "light" }, /version 2's/]]) assert.match(V.configProblem(bad), re);
  // the rows: the same samples whatever the name or the slider, so a row never changes under the visitor
  const ten = V.sampleRows({ v: 2, tenants: 10 }), twenty = V.sampleRows({ v: 2, name: "Somewhere Else", tenants: 20 });
  assert.deepEqual(ten.map((r) => [r.sample, r.sampleSuite]), twenty.slice(0, 10).map((r) => [r.sample, r.sampleSuite]));
  const mine = V.sampleRows(c);
  assert.equal(mine[0].name, "Acme Dental"); assert.equal(mine[0].suite, "210"); assert.equal(mine[1].name, mine[1].sample); assert.equal(mine[1].suite, "B");
  assert.ok(mine.every((r) => r.people.length >= 2 && r.people.every((x) => /\.example$/.test(x.email))), "a touch directory's people, invented, for typed-in companies too");
  const d = V.sampleDirectory(c, { ownLogo: "data:image/png;base64,MINE" });
  assert.equal(d.tenants.length, 20); assert.ok(d.tenants.some((t) => t.name === "Acme Dental" && t.suite === "210"));
  assert.equal(d.logo, "data:image/png;base64,MINE", "their own logo, from their browser"); assert.equal(d.background.image, V.PLACEHOLDER.photo); assert.equal(d.background.enabled, true);
  assert.equal(d.look, "light"); assert.equal(d.lookWhen, null);
  assert.equal(V.sampleDirectory(c).logo, V.PLACEHOLDER.logo, "a kept visit's own logo redraws as the placeholder");
  assert.equal(V.sampleDirectory({ v: 2 }).logo, ""); assert.deepEqual(V.sampleDirectory({ v: 2 }).background, {});
  for (const f of ["your-logo.png", "office-occupancy.jpg", "stonepoint-logo.png"]) assert.ok(existsSync(new URL(`../public/viewer-pics/${f}`, import.meta.url)), f);
  assert.equal(V.summary(c), "Touch directory · (no name) · 20 tenants (2 typed in) · landscape · Light · own logo, photo · weather, contacts");
  // version 1 visits redraw as before
  const old = V.normalizeConfig({ v: 1, name: "Landmark", tenants: 40 });
  assert.equal(old.tenants, 40); assert.ok(!("rows" in old)); assert.equal(V.sampleDirectory(old).look, "dark");
  // the page: the slider to 20, a row per tenant, their pictures never sent
  const html = readFileSync(new URL("../public/viewer.html", import.meta.url), "utf8"), js = readFileSync(new URL("../public/viewer.js", import.meta.url), "utf8");
  assert.ok(html.includes('name="tenants" type="range" min="4" max="20"') && html.includes('name="look" value="light"') && html.includes("never uploaded or saved"));
  assert.ok(js.includes("ownLogo: own.logo?.url") && !/body\(\)[^\n]*own\./.test(js) && js.includes('logo: pic("logo")'), "only the word \"own\" goes in the visit");
  const fn = readFileSync(new URL("../netlify/functions/viewer.mjs", import.meta.url), "utf8");
  assert.ok(fn.includes("text.length > 20000"), "room for 20 typed rows (V5: and a snapshot)");
  const sql = readFileSync(new URL("../supabase/51-viewer-v2.sql", import.meta.url), "utf8");
  for (const w of ["'look', 'logo', 'photo', 'rows'", "> 20", "('dark', 'light')", "('off', 'sample', 'own')", "> 60 or char_length(r ->> 'suite') > 12", "jsonb_array_length(c -> 'rows') > (c ->> 'tenants')::int"]) assert.ok(sql.includes(w), w);
});

test("V3: the viewer's optional location type: its samples (20 each), name and contacts only where nothing is typed; none chosen, Other and Just Exploring keep the defaults; third in Add your building; kept with the visit; the console's breakdown and CSV; the site's rules (= 52-viewer-type.sql)", async () => {
  const V = await import("../public/viewer-sample.mjs");
  assert.deepEqual(Object.keys(V.TYPES), ["office", "medical", "government", "hospitality", "retail", "education", "restaurant", "other", "exploring"]);
  for (const k of ["office", "medical", "government", "hospitality", "retail", "education", "restaurant"]) {
    const t = V.typeSamples(k);
    assert.equal(t.tenants.length, 20, k); assert.equal(new Set(t.tenants.map((x) => x[0])).size, 20, `${k}: 20 different`);
    assert.ok(t.tenants.every(([n, s]) => n.length <= V.LIMITS.name && (s == null || s.length <= V.LIMITS.suite)), `${k}: within the limits`);
  }
  const base = { v: 2, tenants: 10 };
  const def = V.sampleDirectory(base), other = V.sampleDirectory({ ...base, type: "other" }), exploring = V.sampleDirectory({ ...base, type: "exploring" });
  assert.deepEqual(other.tenants, def.tenants); assert.deepEqual(exploring.tenants, def.tenants); assert.equal(other.propertyName, "Stonepoint Office Park");
  const med = V.sampleDirectory({ ...base, type: "medical" });
  assert.equal(med.propertyName, "Northgate Medical Plaza"); assert.ok(med.tenants.some((t) => t.name === "Northgate Family Medicine")); assert.notDeepEqual(med.tenants, def.tenants);
  const hotel = V.sampleDirectory({ ...base, type: "hospitality" });
  assert.ok(hotel.tenants.some((t) => t.name === "Grand Ballroom" && t.suite === "Level 2")); assert.equal(hotel.managedBy.name, "Front Desk");
  assert.ok(V.sampleDirectory({ ...base, type: "restaurant" }).tenants.every((t) => /^(Stall \d+|Center Bar|Main Floor)$/.test(t.suite)), "a food hall's counters");
  // what the visitor typed is never replaced
  const mine = V.sampleDirectory({ ...base, type: "government", name: "Gardendale City Hall", rows: [{ name: "Acme Dental", suite: "210" }] });
  assert.equal(mine.propertyName, "Gardendale City Hall"); assert.ok(mine.tenants.some((t) => t.name === "Acme Dental" && t.suite === "210"));
  assert.ok(mine.tenants.some((t) => t.name === "City Clerk"), "the other rows follow the type");
  // kept: "" when none; only known types
  assert.equal(V.normalizeConfig(base).type, ""); assert.equal(V.normalizeConfig({ ...base, type: "casino" }).type, "");
  assert.equal(V.configProblem(V.normalizeConfig({ ...base, type: "retail" })), "");
  assert.match(V.configProblem({ ...V.normalizeConfig(base), type: "casino" }), /location type/);
  assert.match(V.configProblem({ ...V.normalizeConfig({ v: 1 }), type: "office" }), /version 2's/);
  assert.equal(V.summary({ ...base, type: "medical", name: "X" }), "Building directory · Medical / Healthcare · X · 10 tenants · landscape · Dark · weather, contacts");
  // the page: optional, third in "Add your building" (after the name and subtitle, before the tenants; Scot, 2026-11-13)
  const html = readFileSync(new URL("../public/viewer.html", import.meta.url), "utf8");
  assert.ok(html.includes('<option value="">Choose a location type (optional)</option>') && html.includes("personalize the example names")
    && html.indexOf('name="type"') > html.indexOf('name="subtitle"') && html.indexOf('name="type"') < html.indexOf('name="tenants"'));
  // the console: a column, the breakdowns, a CSV safe to open in a spreadsheet
  const con = readFileSync(new URL("../public/console-viewer.js", import.meta.url), "utf8");
  assert.ok(con.includes('"Not specified"') && con.includes("By location type") && con.includes("By ad source") && con.includes("toCsv(rows)"));
  const ch = readFileSync(new URL("../public/console.html", import.meta.url), "utf8");
  assert.ok(ch.includes('id="viewer-csv"') && ch.includes("<th>Location type</th>") && ch.includes('id="viewer-breakdown"'));
  const sql = readFileSync(new URL("../supabase/52-viewer-type.sql", import.meta.url), "utf8");
  assert.ok(sql.includes("('', 'office', 'medical', 'government', 'hospitality', 'retail', 'education', 'restaurant', 'other', 'exploring')") && sql.includes("'rows', 'type'"));
});

test("V4: the menu board in the viewer: WayTuGo's templates read live (never Samples, never unpublished); a template board as a screen's answer in an invented Birmingham building; the visitor's name, logo, look, shape and items laid over it in their browser; kept as version 2; the site's rules (= 53-viewer-menu.sql)", async () => {
  const V = await import("../public/viewer-sample.mjs");
  const vb = (await import("../netlify/functions/viewer-boards.mjs")).default;
  const { seedTemplates } = await import("./viewer-templates-seed.mjs");
  const sbr = async (path, opts = {}) => { const r = await fake.handle(new Request(`${SB}/rest/v1/${path}`, { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json", Prefer: "return=representation" }, ...opts })); const t = await r.text(); return { status: r.status, data: t ? JSON.parse(t) : null }; };
  const seeded = await seedTemplates(sbr);
  try {
    // a samples account's board and an unpublished template board never show
    const smp = fake.T.organizations.find((o) => o.kind === "samples");
    const list = await (await vb(new Request("https://x/api/viewer-boards"))).json();
    const mine = list.templates.filter((t) => seeded.boards.some((b) => b.menu.id === t.id));
    assert.equal(mine.length, 2); assert.ok(!list.templates.some((t) => fake.T.menus.find((m) => m.id === t.id)?.org_id === smp?.id));
    const coffee = mine.find((t) => t.name.startsWith("Daybreak")).boards[0];
    assert.equal(coffee.inches, 55); assert.deepEqual(coffee.looks, ["house", "chalkboard"]); assert.equal(coffee.turns, false);
    const burger = mine.find((t) => t.name.startsWith("The Meet Market")).boards[0];
    assert.equal(burger.turns, true, "the burger board turns to portrait"); assert.deepEqual(burger.looks.slice().sort(), ["dark", "light"]);
    const r = await vb(new Request(`https://x/api/viewer-boards?board=${coffee.id}`));
    assert.equal(r.status, 200);
    const pay = await r.json();
    assert.equal(pay.kind, "layout"); assert.equal(pay.viewer, true); assert.equal(pay.propertyName, ""); assert.equal(pay.timezone, "America/Chicago"); assert.equal(pay.weather.lat, 33.5186);
    assert.equal((await vb(new Request(`https://x/api/viewer-boards?board=${crypto.randomUUID()}`))).status, 404);
    assert.equal((await vb(new Request("https://x/api/viewer-boards?board=nope"))).status, 404);
    const cust = fake.T.layouts.find((l) => l.published_version != null && fake.T.organizations.find((o) => o.id === l.org_id)?.kind !== "templates");
    if (cust) assert.equal((await vb(new Request(`https://x/api/viewer-boards?board=${cust.id}`))).status, 404, "a customer's board isn't the viewer's");
    // the visitor's choices laid over it
    const rows = V.menuRows(pay);
    assert.ok(rows.length >= 4 && rows.length <= 8 && rows[0].name === "Espresso", JSON.stringify(rows.slice(0, 2)));
    const c = V.normalizeConfig({ v: 2, kind: "menu", board: coffee.id, name: "Gardendale Grind", look: "chalkboard", logo: "own", items: [{ name: "Civic Cortado", price: "$4.25" }, { name: "", price: "$3.10" }] });
    const d = V.menuDraft(pay, c, { ownLogo: "data:image/png;base64,MINE" });
    assert.equal(d.brand.name, "Gardendale Grind"); assert.equal(d.brand.logo, "img:viewer-logo"); assert.equal(d.images["viewer-logo"].url, "data:image/png;base64,MINE");
    assert.equal(d.menu.url, "https://waytugo.com/waytugo-viewer#quote-form", "V4c: the QR code asks for a quote");
    assert.ok(d.layout.doc.blocks.filter((b) => b.type === "qr").every((b) => b.content.line === "Scan to ask for a quote") && d.layout.doc.blocks.some((b) => b.type === "qr"));
    assert.notEqual(pay.menu?.url, d.menu.url, "the answer itself keeps the template's");
    assert.equal(d.look.look, "chalkboard"); assert.equal(d.orientation, "landscape", "a board that doesn't turn keeps its shape");
    const main = V.mainList(d);
    assert.equal(main.entries[0].name, "Civic Cortado"); assert.equal(main.entries[0].price, "$4.25"); assert.equal(main.entries[1].name, rows[1].name); assert.equal(main.entries[1].price, "$3.10");
    assert.equal(V.mainList(pay).entries[0].name, "Espresso", "the answer itself is untouched");
    assert.equal(V.menuDraft(pay, { ...c, look: "dark" }).look.look ?? null, pay.look?.look ?? null, "a look the board doesn't offer: its own");
    assert.equal(V.menuDraft(pay, c).images["viewer-logo"].url, V.PLACEHOLDER.logo, "a kept visit's own logo redraws as the placeholder");
    assert.ok(!("viewer-logo" in (V.menuDraft(pay, { ...c, logo: "off" }).images || {})), "off keeps the template's");
    assert.ok(!("viewer-logo" in (V.menuDraft(pay, { ...c, logo: "sample" }).images || {})), "V5f: the sample keeps the template's too (the box starts ticked)");
    const bp = await (await vb(new Request(`https://x/api/viewer-boards?board=${burger.id}`))).json();
    assert.equal(V.menuDraft(bp, { ...c, board: burger.id, look: "light", shape: "portrait" }).orientation, "portrait", "a board that turns follows the choice");
    // the rules
    assert.equal(V.configProblem(c), "");
    for (const [bad, re] of [[{ ...c, look: "neon" }, /House, Chalkboard/], [{ ...c, board: "Daybreak" }, /templates/], [{ ...c, items: Array.from({ length: 9 }, () => ({ name: "x", price: "" })) }, /8 at most/],
      [{ ...c, items: [{ name: "x", price: "12345678901234567" }] }, /price up to 16/], [{ ...c, items: [{ name: "x", price: "", image: "data:" }] }, /a name and a price/]]) assert.match(V.configProblem(bad), re);
    assert.equal(V.normalizeConfig({ v: 1, kind: "menu" }).kind, "directory", "no menu board in version 1");
    assert.equal(V.summary(c, { boardName: "Daybreak Coffee Co.: Counter board" }), "Menu board · Gardendale Grind · Daybreak Coffee Co.: Counter board · landscape · Chalkboard · own logo · 2 items typed in");
    // kept through /api/viewer
    const keep = (await import("../netlify/functions/viewer.mjs")).default;
    assert.equal((await keep(new Request("https://x/api/viewer", { method: "POST", body: JSON.stringify({ id: crypto.randomUUID(), config: c }) }))).status, 204);
  } finally {
    const ids = new Set(seeded.boards.map((b) => b.layout.id)), menus = new Set(seeded.boards.map((b) => b.menu.id));
    fake.T.layout_versions = fake.T.layout_versions.filter((v) => !ids.has(v.layout_id)); fake.T.layouts = fake.T.layouts.filter((l) => !ids.has(l.id));
    fake.T.menus = fake.T.menus.filter((m) => !menus.has(m.id)); fake.T.layout_images = fake.T.layout_images.filter((i) => i.org_id !== seeded.org.id);
    fake.T.organizations = fake.T.organizations.filter((o) => o.id !== seeded.org.id);
  }
  // the page, the board page and the console
  const html = readFileSync(new URL("../public/viewer.html", import.meta.url), "utf8");
  assert.ok(html.includes('name="kind" value="menu"') && !html.includes('id="tpl"') && html.includes('Sample menu board to start from') && html.includes('id="board"') && html.includes('id="items"') && html.includes("Add your restaurant"));
  const bj = readFileSync(new URL("../public/board.js", import.meta.url), "utf8");
  assert.ok(bj.includes('PREVIEW && r === 0 && !data?.viewer'), "no overflow marks on the viewer's board");
  const cv = readFileSync(new URL("../public/console-viewer.js", import.meta.url), "utf8");
  assert.ok(cv.includes("menuDraft(await r.json(), c)") && cv.includes('"/board.html?preview=1"'), "the console redraws a menu board visit");
  const sql = readFileSync(new URL("../supabase/53-viewer-menu.sql", import.meta.url), "utf8");
  assert.ok(sql.includes("o.kind = 'templates'") && sql.includes("public.menu_page(v_code, false)") && sql.includes("('house', 'chalkboard', 'light', 'dark')") && sql.includes("jsonb_array_length(c -> 'items') > 8")
    && sql.includes("grant execute on function public.viewer_boards() to service_role"));
});

test("V5: the viewer's visits from the page's load: events counted (only the viewer's, 0 to 10,000); a visit kept before anything is drawn, then filled in; snapshots; device and browser as categories (never the browser's description); crawlers not kept; waytugo.com's page loads; the picture's file name; the site's rules (= 54-viewer-events.sql)", async () => {
  const V = await import("../public/viewer-sample.mjs");
  const D = await import("../netlify/lib/viewer-device.mjs");
  const keep = (await import("../netlify/functions/viewer.mjs")).default, page = (await import("../netlify/functions/viewer-page.mjs")).default;
  // the events' rules
  assert.equal(V.eventsProblem({ viewer_page_loaded: 1, full_preview_opened: 3 }), ""); assert.equal(V.eventsProblem(null), "");
  for (const bad of [[], "x", { clicked_ad: 1 }, { full_preview_opened: -1 }, { full_preview_opened: 1.5 }, { full_preview_opened: 10001 }, { full_preview_opened: "1" }]) assert.ok(V.eventsProblem(bad), JSON.stringify(bad));
  assert.deepEqual(V.VISIT_EVENTS, ["viewer_page_loaded", "viewer_loaded_unseen", "viewer_seen", "viewer_initialized", "configuration_edited", "full_preview_opened", "full_preview_closed", "directory_image_downloaded", "directory_share_initiated", "directory_share_completed", "directory_email_requested", "directory_email_sent", "configuration_saved", "saved_link_opened", "saved_link_shared", "tv_paired", "tv_stopped", "quote_form_opened", "quote_submitted", "viewer_error"]);   // (V6: four more; V7: two)
  // the device and browser, as categories
  const IPHONE_FB = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0.0.40.97;FBBV/123]";
  const ANDROID_IG = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Mobile Safari/537.36 Instagram 350.0.0.0.0 Android";
  const ANDROID_TAB = "Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";
  const DESK = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Edg/130.0";
  assert.deepEqual([D.deviceOf(IPHONE_FB), D.browserOf(IPHONE_FB)], ["phone", "facebook"]);
  assert.deepEqual([D.deviceOf(ANDROID_IG), D.browserOf(ANDROID_IG)], ["phone", "instagram"]);
  assert.deepEqual([D.deviceOf(ANDROID_TAB), D.deviceOf(DESK), D.browserOf(DESK)], ["tablet", "desktop", "other"]);
  for (const bot of ["facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)", "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "Mozilla/5.0 (compatible; bingbot/2.0)"]) assert.ok(D.isRobot(bot), bot);
  assert.ok(!D.isRobot(IPHONE_FB) && !D.isRobot(DESK) && !D.isRobot(ANDROID_IG));
  // a visit kept as the page loads (no choices yet), then filled in
  const post = (b, ua = IPHONE_FB) => keep(new Request("https://x/api/viewer", { method: "POST", body: JSON.stringify(b), headers: { "user-agent": ua } }));
  const id = crypto.randomUUID(), load = crypto.randomUUID(), c = V.normalizeConfig({ v: 2, name: "V5 unit" });
  assert.equal((await post({ id, config: null, events: { viewer_page_loaded: 1 }, source: { page: "/waytugo-viewer", utm_source: "facebook" }, load })).status, 204);
  let row = fake.T.viewer_visits.find((r) => r.id === id);
  assert.ok(row && row.config === null && row.device === "phone" && row.browser === "facebook" && row.page_load === load && row.events.viewer_page_loaded === 1, JSON.stringify(row));
  assert.ok(!JSON.stringify(row).includes("FBAN") && !JSON.stringify(row).includes("iPhone OS"), "the browser's description isn't kept");
  assert.equal((await post({ id, config: c, events: { viewer_page_loaded: 1, viewer_initialized: 1, configuration_edited: 2, full_preview_opened: 1 }, snapshot: c, init_ms: 640, seconds: 35, changes: 9 }, DESK)).status, 204);
  row = fake.T.viewer_visits.find((r) => r.id === id);
  assert.ok(row.config.name === "V5 unit" && row.snapshots.length === 1 && row.init_ms === 640 && row.device === "phone" && row.events.configuration_edited === 2, JSON.stringify(row));
  assert.equal((await post({ id, config: null, events: { configuration_edited: 1 } })).status, 204);
  assert.equal(fake.T.viewer_visits.find((r) => r.id === id).config.name, "V5 unit", "a send without choices doesn't clear them");
  // refused: a visit with neither choices nor events, bad events, a bad snapshot, a bad page-load code
  for (const b of [{ id: crypto.randomUUID(), config: null }, { id: crypto.randomUUID(), config: c, events: { clicked_ad: 1 } }, { id: crypto.randomUUID(), config: c, snapshot: { ...c, email: "a@b.c" } }, { id: crypto.randomUUID(), config: c, load: "nope" }])
    assert.equal((await post(b)).status, 400, JSON.stringify(b).slice(0, 80));
  // crawlers aren't kept
  const botId = crypto.randomUUID();
  assert.equal((await post({ id: botId, config: null, events: { viewer_page_loaded: 1 } }, "facebookexternalhit/1.1")).status, 204);
  assert.ok(!fake.T.viewer_visits.some((r) => r.id === botId), "a crawler isn't a visit");
  // waytugo.com's page loads: plain text (a beacon), kept once, only from WayTuGo's and 1Point's sites
  const send = (b, origin = "https://waytugo.com", ua = ANDROID_IG) => page(new Request("https://x/api/viewer-page", { method: "POST", body: typeof b === "string" ? b : JSON.stringify(b), headers: { "content-type": "text/plain;charset=UTF-8", origin, "user-agent": ua } }));
  let r = await send({ id: load, source: { page: "/waytugo-viewer", utm_source: "facebook", utm_campaign: "reel-v1", ip: "203.0.113.9" } });
  assert.equal(r.status, 204); assert.equal(r.headers.get("access-control-allow-origin"), "https://waytugo.com");
  assert.equal((await send({ id: load, source: { page: "/other" } })).status, 204);
  const pl = fake.T.viewer_page_loads.filter((x) => x.id === load);
  assert.ok(pl.length === 1 && pl[0].source.utm_campaign === "reel-v1" && !pl[0].source.ip && pl[0].device === "phone" && pl[0].browser === "instagram", JSON.stringify(pl));
  assert.equal((await send({ id: crypto.randomUUID() }, "https://evil.example")).status, 403);
  assert.equal((await send("nope")).status, 400); assert.equal((await send({ id: "x" })).status, 400);
  assert.equal((await page(new Request("https://x/api/viewer-page"))).status, 405);
  // the picture's file name
  assert.equal(V.imageName("Landmark Business Center"), "waytugo-landmark-business-center.png");
  assert.equal(V.imageName("  Café / O'Henry's #2!! "), "waytugo-cafe-o-henry-s-2.png");
  assert.equal(V.imageName(""), "waytugo-preview.png"); assert.equal(V.imageName("../../etc"), "waytugo-etc.png");
  // the pages: the first script keeps the visit as the page loads; See My Directory; the full-screen view; Save / Share
  const html = readFileSync(new URL("../public/viewer.html", import.meta.url), "utf8"), js = readFileSync(new URL("../public/viewer.js", import.meta.url), "utf8");
  assert.ok(html.indexOf('s.ev.viewer_page_loaded = (s.ev.viewer_page_loaded || 0) + 1;') < html.indexOf('<script type="module"') && html.includes("window.sessionStorage") && html.includes("crypto.randomUUID) return crypto.randomUUID()") && html.includes("<script nomodule>"), "kept first, in the plainest script");
  assert.ok(html.includes('id="see"') && html.includes("See My Directory") && html.includes('id="full-back"') && html.includes("Back to Viewer") && html.includes('id="full-quote">Request a Quote') && html.includes('id="full-save">Save / Share') && html.includes("Download Image"));
  assert.ok(js.includes('"See My Menu Board"') && js.includes('form.addEventListener("change"') && js.includes("snapshot = c; keep(true);") && js.includes('tell({ type: "full", open: true })') && js.includes('e.data.type === "full-ready"') && js.includes("navigator.canShare?.({ files: [F.file] })"));
  const snap = readFileSync(new URL("../public/viewer-snap.mjs", import.meta.url), "utf8");
  assert.ok(snap.includes("Preview created with WayTuGo · waytugo.com") && snap.includes("CONCEPT PREVIEW") && !/fetch\([^)]*api\//.test(snap), "the picture is framed and made here, nothing sent");
  // the database's rules say the same
  const sql = readFileSync(new URL("../supabase/54-viewer-events.sql", import.meta.url), "utf8");
  for (const w of [...V.VISIT_EVENTS.filter((e) => !["directory_email_sent", "viewer_loaded_unseen", "viewer_seen", "directory_email_requested", "configuration_saved", "saved_link_opened", "saved_link_shared", "tv_paired", "tv_stopped"].includes(e)).map((e) => `'${e}'`), "alter column config drop not null", "check (device in ('phone', 'tablet', 'desktop'))", "check (browser in ('facebook', 'instagram', 'other'))",
    "while jsonb_array_length(v_snaps) > 5", "drop function if exists public.viewer_record(uuid, jsonb, integer, integer, text, jsonb);", "grant execute on function public.viewer_page_record(uuid, jsonb, text, text) to service_role", "interval '400 days'", ">= 120", ">= 5000"]) assert.ok(sql.includes(w), w);
  const chk = readFileSync(new URL("../supabase/check-viewer-events.sql", import.meta.url), "utf8");
  assert.ok(chk.includes("ALL 8 CHECKS PASSED") && chk.includes("p_id => v_old, p_config =>"), "the check: and the code before V5 still works");
  fake.T.viewer_visits = fake.T.viewer_visits.filter((r) => r.id !== id); fake.T.viewer_page_loads = fake.T.viewer_page_loads.filter((x) => x.id !== load);
});

test("V5b: Email Me a Copy: off until 1Point turns it on in the console (1Point only; addresses checked); the picture emailed once through the alert mail server, attached, from the console's name and address with replies where set; never kept, nor the address; robots and bad input refused; 3 a visit, 1 an hour to an address, the daily limit; a failed send can be tried again", async () => {
  const send = (await import("../netlify/functions/viewer-email.mjs")).default, settingsFn = (await import("../netlify/functions/viewer-email-settings.mjs")).default;
  const V = await import("../public/viewer-sample.mjs");
  const admin = await login("scot@1pointusa.com", "admin-pass"), owner = await login("leighann@barber.test", "owner-pass");
  const srv = await fakeSmtp({ starttls: true, password: "gmail-app-pass" });
  const saved = { ...process.env };
  Object.assign(process.env, { SMTP_HOST: "localhost", SMTP_PORT: String(srv.port), SMTP_USER: "scotmuncher@gmail.com", SMTP_PASS: "gmail-app-pass", ALERT_EMAIL_FROM: "Lobby Directory <scotmuncher@gmail.com>" });
  const tlsOptions = { ca: CERT };
  const api = (body, token = admin) => settingsFn(req("/api/viewer-email-settings", { method: body ? "POST" : "GET", token, body }), {}, { tlsOptions });
  const post = (b, ua = "Mozilla/5.0 (iPhone)") => send(new Request("https://x/api/viewer-email", { method: "POST", body: JSON.stringify(b), headers: { "user-agent": ua } }), {}, { tlsOptions });
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEUlEQVR4nGPgU1DkU1BkgFAACGYBPZUHEw8AAAAASUVORK5CYII=";
  const visit = crypto.randomUUID(), visit2 = crypto.randomUUID();
  for (const id of [visit, visit2]) fake.T.viewer_visits.push({ id, started_at: new Date().toISOString(), updated_at: new Date().toISOString(), config: V.normalizeConfig({ v: 2 }), seconds: 0, changes: 0, quote: null, source: {}, events: {}, snapshots: [], failures: 0 });
  try {
    // off until turned on
    assert.equal((await (await send(new Request("https://x/api/viewer-email"))).json()).enabled, false);
    assert.equal((await post({ visit, email: "pat@example.com", image: PNG })).status, 403);
    // the console: 1Point only; addresses checked; the mail server shown, Gmail noted, no password
    assert.equal((await api(null, owner)).status, 403);
    assert.equal((await api({ action: "save", enabled: true, from_address: "not an address" })).status, 400);
    assert.equal((await api({ action: "save", enabled: true, daily_limit: 900 })).status, 400);
    assert.equal((await api({ action: "save", enabled: true, from_name: "WayTuGo <x>", from_address: "", reply_to: "scot@1pointusa.com", daily_limit: 3 })).status, 200);
    const info = await (await api(null)).json();
    assert.ok(info.settings.enabled && info.settings.from_name === "WayTuGo x" && info.settings.from_address === null && info.from === "WayTuGo x <scotmuncher@gmail.com>", JSON.stringify(info));
    assert.ok(!JSON.stringify(info).includes("gmail-app-pass"), "no password");
    assert.equal((await (await send(new Request("https://x/api/viewer-email"))).json()).enabled, true);
    // a test copy from the console
    const t = await (await api({ action: "test", email: "scot@1pointusa.com" })).json();
    assert.equal(t.ok, true, t.error);
    // a visitor's copy: attached, from the console's name and the server's address, replies to Scot's; the text says why
    let r = await post({ visit, email: "pat@example.com", image: PNG, kind: "directory", name: "Landmark <Tower>", code: visit.slice(0, 8).toUpperCase(), fileName: "waytugo-landmark-tower.png" });
    assert.equal(r.status, 200, await r.clone().text());
    const m = srv.got.messages.at(-1);
    assert.deepEqual(m.to, ["pat@example.com"]); assert.equal(m.from, "scotmuncher@gmail.com");
    assert.match(m.data, /^From: WayTuGo x <scotmuncher@gmail\.com>$/m); assert.match(m.data, /^Reply-To: scot@1pointusa\.com$/m);
    assert.match(m.data, /^Subject: Your WayTuGo directory preview: Landmark Tower$/m);
    assert.match(m.data, /Content-Type: multipart\/mixed/); assert.match(m.data, /Content-Disposition: attachment; filename="waytugo-landmark-tower\.png"/);
    assert.ok(m.data.includes(PNG.split(",")[1].slice(0, 40)), "the picture attached");
    const parts = m.data.split(/\n--/).filter((x) => /Content-Type: text\/(html|plain)/.test(x)).map((x) => Buffer.from(x.split("\n\n").slice(1).join("").replace(/\s/g, ""), "base64").toString());
    assert.ok(parts.some((x) => x.includes("asked for a copy at waytugo.com") && x.includes("any list")) && parts.some((x) => x.includes(visit.slice(0, 8).toUpperCase())), "why they got it; the code");
    assert.ok(!parts.join("").includes("<Tower>"), "the name made safe");
    // nothing kept but a fingerprint: no address, no picture
    assert.ok(!JSON.stringify(fake.T).includes("pat@example.com") && !JSON.stringify(fake.T).includes(PNG.slice(40, 80)), "neither the address nor the picture kept");
    assert.ok(fake.T.viewer_email_sends.length === 1 && /^[0-9a-f]{64}$/.test(fake.T.viewer_email_sends[0].addr_hash));
    // refused: the same address again within the hour; a bad address; a bad picture; a robot; the trap (told it went, nothing sent)
    assert.equal((await post({ visit, email: "PAT@example.com", image: PNG })).status, 429);
    assert.equal((await post({ visit, email: "pat@", image: PNG })).status, 400);
    assert.equal((await post({ visit, email: "a@b.co\r\nBcc: x@y.z", image: PNG })).status, 400);
    assert.equal((await post({ visit, email: "sam@example.com", image: "data:image/svg+xml;base64,PHN2Zz4=" })).status, 400);
    assert.equal((await post({ visit, email: "sam@example.com", image: PNG }, "Mozilla/5.0 (compatible; bingbot/2.0)")).status, 400);
    const before = srv.got.messages.length;
    assert.equal((await post({ visit, email: "sam@example.com", image: PNG, website: "http://spam" })).status, 200);
    assert.equal(srv.got.messages.length, before, "the trap sends nothing");
    assert.equal((await post({ visit: crypto.randomUUID(), email: "sam@example.com", image: PNG })).status, 400, "no such visit");
    // a failed send gives its claim back: the same address may try again at once
    process.env.SMTP_PASS = "wrong";
    assert.equal((await post({ visit, email: "sam@example.com", image: PNG })).status, 503);
    process.env.SMTP_PASS = "gmail-app-pass";
    assert.equal((await post({ visit, email: "sam@example.com", image: PNG })).status, 200);
    // 3 a visit (pat, sam, and a third), then the daily limit (3) stops another visit
    assert.equal((await post({ visit, email: "lee@example.com", image: PNG })).status, 200);
    assert.equal((await post({ visit, email: "kim@example.com", image: PNG })).status, 429);
    const daily = await post({ visit: visit2, email: "kim@example.com", image: PNG });
    assert.equal(daily.status, 429); assert.match((await daily.json()).error, /more copies today/);
    // turned off again: refused
    assert.equal((await api({ action: "save", enabled: false })).status, 200);
    assert.equal((await post({ visit: visit2, email: "kim@example.com", image: PNG })).status, 403);
    // the pages
    const html = readFileSync(new URL("../public/viewer.html", import.meta.url), "utf8"), js = readFileSync(new URL("../public/viewer.js", import.meta.url), "utf8");
    assert.ok(html.includes('id="mail-to"') && html.includes('name="website"') && html.includes("Request a quote on waytugo.com") && js.includes('ev("directory_email_sent")'));
    const sql = readFileSync(new URL("../supabase/55-viewer-email.sql", import.meta.url), "utf8");
    for (const w of ["'directory_email_sent'", ">= 3 then return 'visit-limit'", "interval '1 hour') then return 'address-limit'", "enabled      boolean not null default false", "revoke all on public.viewer_email_sends from anon, authenticated"]) assert.ok(sql.includes(w), w);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fake.T.viewer_email_settings.length = 0; fake.T.viewer_email_sends.length = 0;
    fake.T.viewer_visits = fake.T.viewer_visits.filter((v) => v.id !== visit && v.id !== visit2);
    srv.close();
  }
});

test("V5c: the viewer's first visit and the phone: the preview frame's address set only once the viewer listens, the screen page says it's ready, Loading… and Try again, the screen pages not locked down in a preview (a swipe scrolls the page on a phone) while real screens are, the phone's strip, folds and bottom bar, Back through the history; the display version moves on together", async () => {
  const read = (f) => readFileSync(new URL(`../public/${f}`, import.meta.url), "utf8");
  const html = read("viewer.html"), js = read("viewer.js"), core = read("screen-core.js"), disp = read("display.js"), dcss = read("display.css"), bcss = read("board.css");
  assert.ok(/<iframe id="pv" title="[^"]*" tabindex="-1"><\/iframe>/.test(html) && !/<iframe id="pv"[^>]*src=/.test(html), "no address in the page");
  assert.ok(html.includes('id="pv-loading"') && html.includes('id="pv-retry"') && html.includes('id="bar-see"') && html.includes('id="more-btn"') && html.includes('id="full-x"'));
  assert.ok(js.includes('e.data?.type === "preview-ready"') && js.includes("PV.timer = setTimeout(previewFailed, 15000)") && js.includes('ev("viewer_error", { page: false })') && js.includes('history.pushState({ wtgFull: 1 }, "")') && js.includes('window.addEventListener("popstate"'));
  assert.ok(js.includes('await import("/viewer-snap.mjs")') && !/^import .*viewer-snap/m.test(js), "the picture maker loaded only when needed");
  assert.ok(disp.includes('window.parent.postMessage({ type: "preview-ready" }, location.origin)'));
  assert.ok(core.includes('if (PREVIEW) { document.documentElement.classList.add("is-preview"); return; }'), "a preview skips the lock-down");
  for (const css of [dcss, bcss]) assert.ok(css.includes("html, body { touch-action: none;") && css.includes("html.is-preview, html.is-preview body { touch-action: auto;"), "screens locked, previews not");
  const ver = (await import("../netlify/lib/version.mjs"));
  assert.ok(JSON.stringify(ver).includes("2.24.2") || readFileSync(new URL("../netlify/lib/version.mjs", import.meta.url), "utf8").includes("2.24.2"));
  assert.ok(disp.includes('const VERSION = "2.24.2"') && read("board.js").includes('const VERSION = "2.24.2"'));
});

test("V5f: the viewer opens on a complete board: portrait, Stonepoint Office Park with its logo, address and photo, real-life news headlines with pictures, weather and contacts; QR and places off; the visitor's name or a location type replaces the sample building (the YOUR LOGO box for their logo); a menu keeps its template's logo", async () => {
  const V = await import("../public/viewer-sample.mjs");
  const html = readFileSync(new URL("../public/viewer.html", import.meta.url), "utf8");
  const on = (re) => re.test(html);
  assert.ok(on(/name="shape" value="portrait" checked/) && !on(/name="shape" value="landscape" checked/), "portrait first");
  for (const n of ["logo", "photo", "news", "weather", "contacts"]) assert.ok(new RegExp(`name="${n}" checked`).test(html), `${n} ticked`);
  for (const n of ["qr", "places"]) assert.ok(!new RegExp(`name="${n}" checked`).test(html), `${n} not ticked`);
  assert.ok(html.includes("Tap for full screen") && html.includes("Back to the sample"));
  assert.ok(/name="tenants" type="range" min="4" max="20" step="1" value="8"/.test(html) && html.includes('<output id="tenants-out">8</output>'), "V5g: 8 tenants to start, so the news shows whole beside them");
  // the first view, as the viewer sends it
  const first = V.sampleDirectory({ v: 2, kind: "directory", name: "", subtitle: "", tenants: 8, shape: "portrait", weather: true, qr: false, places: false, contacts: true, news: true, look: "dark", logo: "sample", photo: "sample", rows: [], type: "" });
  assert.equal(first.propertyName, "Stonepoint Office Park"); assert.equal(first.buildingLabel, "100 Stonepoint Parkway"); assert.equal(first.orientation, "portrait");
  assert.equal(first.logo, V.SAMPLE_BUILDING.logo); assert.equal(first.background.image, "/viewer-pics/office-occupancy.jpg");
  assert.equal(first.managedBy.company, "Stonepoint Property Group"); assert.equal(first.leasedBy.company, "Stonepoint Realty Partners");
  assert.equal(first.news.items.length, 6); assert.ok(first.news.items.every((n) => n.image.startsWith("/viewer-pics/")), "every headline has its picture");
  assert.notEqual(first.news.items[0].image, first.background.image, "the photo behind the list isn't the first story's");
  assert.ok(first.news.items.every((n) => !/monkey|donut|goat|squirrel|sock/i.test(n.title)), "no jokes");
  assert.equal(first.togo.enabled, false); assert.deepEqual(first.placeLists, []);
  // their name (or a type with its own samples) replaces the sample building; the logo box then invites theirs
  const named = V.sampleDirectory({ v: 2, name: "Acme Tower", logo: "sample", photo: "sample", contacts: true });
  assert.equal(named.propertyName, "Acme Tower"); assert.equal(named.buildingLabel, ""); assert.equal(named.logo, V.PLACEHOLDER.logo);
  const med = V.sampleDirectory({ v: 2, type: "medical", logo: "sample" });
  assert.equal(med.propertyName, "Northgate Medical Plaza"); assert.equal(med.logo, V.PLACEHOLDER.logo); assert.equal(med.buildingLabel, "");
  assert.equal(V.sampleDirectory({ v: 2, type: "exploring", logo: "sample" }).logo, V.SAMPLE_BUILDING.logo, "Just Exploring keeps Stonepoint");
  assert.equal(V.sampleDirectory({ v: 2, subtitle: "2 Main St" }).buildingLabel, "2 Main St");
  assert.equal(V.sampleDirectory({ v: 2, logo: "own" }).logo, V.PLACEHOLDER.logo, "a kept visit's own logo: the YOUR LOGO box");
  for (const t of Object.keys(V.TYPES)) assert.ok(!/^Your |Sample/.test(V.typeSamples(t)?.building || ""), `${t}: a real-sounding name`);
  // the pictures: there, light enough for a phone, listed
  const md = readFileSync(new URL("../public/viewer-pics/README.md", import.meta.url), "utf8");
  for (const k of V.PICS) {
    const f = new URL(`../public/viewer-pics/${k}.jpg`, import.meta.url);
    assert.ok(existsSync(f) && statSync(f).size <= 300 * 1024, `${k}.jpg under 300 KB`); assert.ok(md.includes("`" + k + "`"), `${k} in the README`);
  }
  assert.ok(existsSync(new URL("../public/viewer-pics/stonepoint-logo.png", import.meta.url)));
});

test("V6: saved links and permission to contact: a design saved for 12 months with the visitor's own logo and photo (only when the design uses them), its code without look-alikes, the same design saved again gets its code back, opened by its code (any case) and counted, expired or unknown codes missing, robots and bad input refused, the limits; a visit opened from a link keeps its code; Email Me a Copy carries the link, and keeps the address only when the unticked box was ticked, after the email has gone; the console's Saved links, contacts and CSV; the site's rules (= 57-viewer-saved.sql)", async () => {
  const savedFn = (await import("../netlify/functions/viewer-saved.mjs")).default, send = (await import("../netlify/functions/viewer-email.mjs")).default;
  const { cleanSource } = await import("../netlify/functions/viewer.mjs");
  const V = await import("../public/viewer-sample.mjs");
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEUlEQVR4nGPgU1DkU1BkgFAACGYBPZUHEw8AAAAASUVORK5CYII=";
  const JPG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";
  const visit = crypto.randomUUID(), old = crypto.randomUUID();
  const day = 864e5, mk = (id, at) => ({ id, started_at: at, updated_at: at, config: V.normalizeConfig({ v: 2 }), seconds: 0, changes: 0, quote: null, source: {}, events: {}, snapshots: [], failures: 0 });
  fake.T.viewer_visits.push(mk(visit, new Date().toISOString()), mk(old, new Date(Date.now() - 2 * day).toISOString()));
  const post = (b, ua = "Mozilla/5.0 (iPhone)") => savedFn(new Request("https://x/api/viewer-saved", { method: "POST", body: JSON.stringify(b), headers: { "user-agent": ua } }));
  const get = (code, ua = "Mozilla/5.0 (iPhone)") => savedFn(new Request(`https://x/api/viewer-saved?code=${encodeURIComponent(code)}`, { headers: { "user-agent": ua } }));
  const c = V.normalizeConfig({ v: 2, kind: "directory", name: "Acme Tower", tenants: 8, shape: "portrait", logo: "own", photo: "own", rows: [{ name: "Acme Law", suite: "200" }] });
  // saved: a code without look-alikes, the link, the pictures and the campaign with it (a "saved" in the source dropped)
  let r = await post({ visit, config: c, logo: PNG, photo: JPG, source: { utm_source: "meta", utm_campaign: "dir_demo", saved: "ZZZZZZZZ" } });
  assert.equal(r.status, 200, await r.clone().text());
  const d = await r.json();
  assert.match(d.code, V.SAVED_RE); assert.ok(!/[01OIL]/.test(d.code)); assert.equal(d.url, `https://waytugo.com/v/${d.code}`);
  const row = fake.T.viewer_saved.find((x) => x.code === d.code);
  assert.ok(row.logo === PNG && row.photo === JPG && row.visit === visit && JSON.stringify(row.source) === '{"utm_source":"meta","utm_campaign":"dir_demo"}');
  assert.ok(Date.parse(row.expires_at) - Date.now() > 364 * day && Date.parse(row.expires_at) - Date.now() < 366 * day, "12 months");
  // the same design again: the same code; a changed one: a new code
  assert.equal((await (await post({ visit, config: c, logo: PNG, photo: JPG })).json()).code, d.code);
  const d2 = await (await post({ visit, config: { ...c, name: "Acme Tower B" }, logo: PNG, photo: JPG })).json();
  assert.ok(d2.code && d2.code !== d.code);
  // a picture kept only when the design uses it; a picture that isn't one dropped
  const d3 = await (await post({ visit, config: { ...c, logo: "sample", photo: "off" }, logo: PNG, photo: "data:image/svg+xml;base64,PHN2Zz4=" })).json();
  const row3 = fake.T.viewer_saved.find((x) => x.code === d3.code);
  assert.ok(row3.logo === null && row3.photo === null, "no pictures the design doesn't use");
  // opened by its code, in any case or with a dash; counted
  for (const code of [d.code, d.code.toLowerCase(), `${d.code.slice(0, 4)}-${d.code.slice(4)}`]) {
    r = await get(code); assert.equal(r.status, 200, code);
    const o = await r.json(); assert.ok(o.config.name === "Acme Tower" && o.logo === PNG && o.photo === JPG && o.config.rows[0].name === "Acme Law");
  }
  assert.equal(row.opens, 3);
  // missing: unknown, look-alike letters, expired; robots get nothing
  assert.equal((await get("ABCDEFGH")).status, 404); assert.equal((await get("0O1IL0O1")).status, 404); assert.equal((await get("")).status, 404);
  assert.equal((await get(d.code, "Mozilla/5.0 (compatible; Googlebot/2.1)")).status, 404);
  row3.expires_at = new Date(Date.now() - 1000).toISOString();
  assert.equal((await get(d3.code)).status, 404, "expired");
  // refused: a visit not kept in the last day; choices the viewer can't make; robots; too large
  assert.equal((await post({ visit: old, config: c })).status, 400);
  assert.equal((await post({ visit: crypto.randomUUID(), config: c })).status, 400);
  assert.equal((await post({ visit, config: { ...c, kind: "billboard" } })).status, 400);
  assert.equal((await post({ visit, config: c })).status, 200);
  assert.equal((await post({ visit, config: c }, "facebookexternalhit/1.1")).status, 404);
  assert.equal((await post({ visit, config: c, logo: "data:image/png;base64," + "A".repeat(4_300_000) })).status, 413);
  // 10 a visit
  for (let i = 0; i < 10; i++) await post({ visit, config: { ...c, tenants: 4 + i } });
  const lim = await post({ visit, config: { ...c, tenants: 20 } });
  assert.equal(lim.status, 429); assert.match((await lim.json()).error, /most links/);
  // a visit opened from a link keeps its code (only a real one) in its source
  assert.deepEqual(cleanSource({ utm_source: "saved_link", saved: "K7M2QX9P" }), { utm_source: "saved_link", saved: "K7M2QX9P" });
  assert.deepEqual(cleanSource({ saved: "k7m2qx9p" }), {}); assert.deepEqual(cleanSource({ saved: "<script>" }), {});
  assert.equal(V.savedCode(" k7m2-qx9p "), "K7M2QX9P"); assert.equal(V.savedCode("K7M2QX90"), "");
  // Email Me a Copy: the link in the email; the address kept only with the box ticked, after the email has gone
  const srv = await fakeSmtp({ starttls: true, password: "gmail-app-pass" });
  const env = { ...process.env };
  Object.assign(process.env, { SMTP_HOST: "localhost", SMTP_PORT: String(srv.port), SMTP_USER: "scotmuncher@gmail.com", SMTP_PASS: "gmail-app-pass", ALERT_EMAIL_FROM: "Lobby Directory <scotmuncher@gmail.com>" });
  fake.T.viewer_email_settings.length = 0; fake.T.viewer_email_settings.push({ id: true, enabled: true, from_name: "WayTuGo", from_address: null, reply_to: null, daily_limit: 50 });
  fake.T.viewer_email_sends.length = 0;
  const mail = (b) => send(new Request("https://x/api/viewer-email", { method: "POST", body: JSON.stringify(b), headers: { "user-agent": "Mozilla/5.0 (iPhone)" } }), {}, { tlsOptions: { ca: CERT } });
  const textOf = (m) => m.data.split(/\n--/).filter((x) => /Content-Type: text\/plain/.test(x)).map((x) => Buffer.from(x.split("\n\n").slice(1).join("").replace(/\s/g, ""), "base64").toString()).join("");
  try {
    r = await mail({ visit, email: "pat@example.com", image: PNG, kind: "directory", name: "Acme Tower", saved: d.code, contact: false });
    assert.equal(r.status, 200, await r.clone().text());
    let t = textOf(srv.got.messages.at(-1));
    assert.ok(t.includes(`https://waytugo.com/v/${d.code}`) && t.includes("12 months") && t.includes("any list"), t);
    assert.equal(fake.T.viewer_contacts.length, 0, "unticked: nothing kept");
    r = await mail({ visit, email: "sam@example.com", image: PNG, kind: "directory", saved: d.code, contact: true });
    assert.equal(r.status, 200);
    t = textOf(srv.got.messages.at(-1));
    assert.ok(t.includes("may contact you about this directory") && t.includes("reply"), "the email says so");
    assert.equal(fake.T.viewer_contacts.length, 1);
    const k = fake.T.viewer_contacts[0];
    assert.ok(k.email === "sam@example.com" && k.visit === visit && k.code === d.code && k.wording === V.CONTACT_WORDING && Date.parse(k.expires_at) - Date.now() > 364 * day);
    // a "contact" that isn't exactly true isn't permission; a failed send keeps nothing
    await mail({ visit, email: "lee@example.com", image: PNG, contact: "yes" });
    assert.equal(fake.T.viewer_contacts.length, 1);
    fake.T.viewer_email_sends.length = 0; process.env.SMTP_PASS = "wrong";
    assert.equal((await mail({ visit, email: "kim@example.com", image: PNG, contact: true })).status, 503);
    assert.equal(fake.T.viewer_contacts.length, 1, "not kept when the email didn't go");
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
    Object.assign(process.env, env); srv.close?.();
    fake.T.viewer_email_settings.length = 0; fake.T.viewer_email_sends.length = 0;
  }
  // the pages: the link box, the unticked box, the note; the events; no address or name in what the page is told
  const html = readFileSync(new URL("../public/viewer.html", import.meta.url), "utf8"), js = readFileSync(new URL("../public/viewer.js", import.meta.url), "utf8");
  assert.ok(html.includes('id="link-make"') && html.includes('id="link-copy"') && html.includes('id="saved-note"'));
  assert.ok(/<input type="checkbox" id="mail-contact">/.test(html) && !/id="mail-contact"[^>]*checked/.test(html) && html.includes(V.CONTACT_WORDING), "unticked, with the same words");
  assert.ok(html.includes("src.saved = sv"), "the page's first script keeps the link's code");
  for (const e of ["configuration_saved", "saved_link_opened", "saved_link_shared", "directory_email_requested"]) assert.ok(js.includes(`ev("${e}")`), e);
  assert.ok(!/tell\(\{[^}]*(email|name: c\.name)/.test(js), "the page is never told an address or a name");
  assert.ok(js.includes("· Saved: ${savedLink(L.code)"), "the quote's summary ends with the link");
  // the console: the funnel step, the lists, the CSV
  const con = readFileSync(new URL("../public/console-viewer.js", import.meta.url), "utf8"), chtml = readFileSync(new URL("../public/console.html", import.meta.url), "utf8");
  assert.ok(con.includes('step("Saved a link"') && chtml.includes('id="vsaved-rows"') && chtml.includes('id="vcontact-rows"'));
  for (const w of ["links_saved", "saved_codes", "links_shared", "emails_requested", "opened_from_link", "contact_ok", "contact_email"]) assert.ok(con.includes(`"${w}"`), w);
  // the database's rules say the same
  const sql = readFileSync(new URL("../supabase/57-viewer-saved.sql", import.meta.url), "utf8");
  for (const e of V.VISIT_EVENTS.filter((x) => !["tv_paired", "tv_stopped"].includes(x))) assert.ok(sql.includes(`'${e}'`), e);   // (58 has V7's)
  for (const w of ["interval '12 months'", "'^[2-9ABCDEFGHJKMNPQRSTUVWXYZ]{8}$'", ">= 10 then return jsonb_build_object('error', 'visit-limit')", ">= 500", "gen_random_uuid()",
    "grant execute on function public.viewer_save(uuid, jsonb, text, text, jsonb) to service_role", "revoke all on public.viewer_contacts from anon", "create policy viewer_contacts_read on public.viewer_contacts for select to authenticated using (public.is_platform_admin())"]) assert.ok(sql.includes(w), w);
  assert.ok(!sql.includes("random() *"), "codes from a cryptographic source");
});

test("V7: Show on a TV: a TV gets a 4-digit code and a secret (only fingerprints kept), waits, and draws once a phone enters the code; the code works for one phone; the design and the pictures each fetched only when newer, the pictures only those the design uses; only the paired phone changes it; Stop showing (the phone or the TV) deletes it, pictures and all; 5 wrong codes a visit; robots and bad input refused; the TV page and the viewer's button, dialog and events; the console; the site's rules (= 58-viewer-tv.sql)", async () => {
  const fn = (await import("../netlify/functions/viewer-tv.mjs")).default;
  const V = await import("../public/viewer-sample.mjs");
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEUlEQVR4nGPgU1DkU1BkgFAACGYBPZUHEw8AAAAASUVORK5CYII=";
  const visit = crypto.randomUUID(), visit2 = crypto.randomUUID();
  for (const id of [visit, visit2]) fake.T.viewer_visits.push({ id, started_at: new Date().toISOString(), updated_at: new Date().toISOString(), config: V.normalizeConfig({ v: 2 }), seconds: 0, changes: 0, quote: null, source: {}, events: {}, snapshots: [], failures: 0 });
  const post = async (b, ua = "Mozilla/5.0 (iPhone)") => { const r = await fn(new Request("https://x/api/viewer-tv", { method: "POST", body: JSON.stringify(b), headers: { "user-agent": ua } })); return { status: r.status, d: await r.json() }; };
  const poll = async (code, tv, v = 0, pv = 0) => (await fn(new Request(`https://x/api/viewer-tv?code=${code}&tv=${tv}&v=${v}&pv=${pv}`, { headers: { "user-agent": "Mozilla/5.0 (Linux; Android 9; AFTMM) Silk/120" } }))).json();
  // the TV: a code (1000 to 9999) and a secret; only a fingerprint of the secret kept
  const t = (await post({ action: "new" })).d;
  assert.match(t.code, /^[1-9]\d{3}$/); assert.match(t.tv, /^[0-9a-f]{48}$/);
  const row = fake.T.viewer_tv.find((x) => x.code === t.code);
  assert.ok(row && /^[0-9a-f]{64}$/.test(row.tv_hash) && !JSON.stringify(fake.T.viewer_tv).includes(t.tv), "only a fingerprint");
  assert.equal((await poll(t.code, t.tv)).state, "waiting");
  assert.equal((await poll(t.code, "f".repeat(48))).state, "gone", "another secret reads nothing");
  // the phone: a wrong code, then the right one; the code works for one phone
  let r = await post({ action: "pair", code: t.code === "1234" ? "1235" : "1234", visit });
  assert.equal(r.status, 404); assert.match(r.d.error, /isn't showing/);
  r = await post({ action: "pair", code: ` ${t.code.slice(0, 2)} ${t.code.slice(2)} `, visit });   // spaces as typed
  assert.equal(r.status, 200, JSON.stringify(r.d)); const phone = r.d.phone; assert.match(phone, /^[0-9a-f]{48}$/);
  assert.equal((await post({ action: "pair", code: t.code, visit: visit2 })).status, 409, "already in use");
  // the design and its pictures; the pictures only those it uses; then a change without them
  const c = V.normalizeConfig({ v: 2, kind: "directory", name: "TV Tower", tenants: 8, shape: "portrait", logo: "own", photo: "sample" });
  r = await post({ action: "show", code: t.code, phone, config: c, pics: true, logo: PNG, photo: PNG });
  assert.equal(r.status, 200); assert.equal(r.d.version, 1);
  let p = await poll(t.code, t.tv);
  assert.ok(p.state === "paired" && p.config.name === "TV Tower" && p.logo === PNG && p.photo === null && p.pics_version === 1, JSON.stringify(p).slice(0, 200));
  await post({ action: "show", code: t.code, phone, config: { ...c, name: "TV Tower B" }, pics: false });
  p = await poll(t.code, t.tv, 1, 1);
  assert.ok(p.config.name === "TV Tower B" && !("logo" in p), "the pictures only when newer");
  p = await poll(t.code, t.tv, 2, 1);
  assert.ok(!p.config && p.version === 2, "nothing newer");
  assert.equal(fake.T.viewer_tv.find((x) => x.code === t.code).logo, PNG, "the pictures kept while paired");
  // only the paired phone; choices the viewer can't make refused
  assert.equal((await post({ action: "show", code: t.code, phone: "e".repeat(48), config: c })).status, 410);
  assert.equal((await post({ action: "show", code: t.code, phone, config: { ...c, kind: "billboard" } })).status, 400);
  // Stop showing: deleted, pictures and all; the TV sees it's gone; the phone's next change is told it's over
  assert.equal((await post({ action: "stop", code: t.code, phone })).status, 200);
  assert.ok(!fake.T.viewer_tv.some((x) => x.code === t.code), "deleted");
  assert.equal((await poll(t.code, t.tv)).state, "gone");
  assert.equal((await post({ action: "show", code: t.code, phone, config: c })).status, 410);
  // the TV giving its code up
  const t2 = (await post({ action: "new" })).d;
  await post({ action: "stop", code: t2.code, tv: t2.tv });
  assert.equal((await poll(t2.code, t2.tv)).state, "gone");
  // 5 wrong codes a visit, then even a good one waits
  const t3 = (await post({ action: "new" })).d;
  const wrong = t3.code === "9999" ? "9998" : "9999";
  for (let i = 0; i < 4; i++) await post({ action: "pair", code: wrong, visit: visit2 });
  r = await post({ action: "pair", code: t3.code, visit: visit2 });
  assert.equal(r.status, 429);   // (the 4 wrong plus the earlier "in use" make 5)
  assert.match(r.d.error, /Too many wrong codes/);
  // a code unused for 10 minutes is gone; a pairing 2 hours after its last change is gone
  fake.T.viewer_tv.find((x) => x.code === t3.code).created_at = new Date(Date.now() - 11 * 60e3).toISOString();
  assert.equal((await poll(t3.code, t3.tv)).state, "gone");
  // refused: robots; a visit that isn't kept; bad codes
  assert.equal((await post({ action: "new" }, "Mozilla/5.0 (compatible; Googlebot/2.1)")).status, 404);
  assert.equal((await post({ action: "pair", code: "12a4", visit })).status, 400);
  assert.equal((await post({ action: "pair", code: "1234", visit: crypto.randomUUID() })).status, 400);
  assert.equal((await poll("12", "x")).state, "gone");
  // the pages
  const tvh = readFileSync(new URL("../public/tv.html", import.meta.url), "utf8"), tvj = readFileSync(new URL("../public/tv.js", import.meta.url), "utf8");
  assert.ok(tvh.includes('id="code"') && tvh.includes("waytugo.com/waytugo-viewer") && tvh.includes("Show on a TV") && tvh.includes('id="full"') && tvh.includes('src="/tv.js"'));
  assert.ok(tvj.includes("navigator.wakeLock") && tvj.includes("MAX_CODES = 6") && tvj.includes('action: "stop"') && tvj.includes("sampleDirectory(c, { ownLogo: T.logo, ownPhoto: T.photo })"));
  const html = readFileSync(new URL("../public/viewer.html", import.meta.url), "utf8"), js = readFileSync(new URL("../public/viewer.js", import.meta.url), "utf8");
  assert.ok(html.includes('id="tv-btn"') && html.includes('id="full-tv"') && html.includes('id="tvdlg"') && html.includes("waytugo.com/tv") && html.includes('inputmode="numeric"'));
  for (const e of ["tv_paired", "tv_stopped"]) assert.ok(js.includes(`ev("${e}")`), e);
  assert.ok(js.includes('sessionStorage.getItem("wtg-viewer-tv")') && js.includes("pics = fp !== TVS.sentPics"), "kept in the tab; the pictures only when they change");
  const con = readFileSync(new URL("../public/console-viewer.js", import.meta.url), "utf8");
  assert.ok(con.includes('step("Shown on a TV"') && con.includes('"tv_paired"];'));
  // the database's rules say the same
  const sql = readFileSync(new URL("../supabase/58-viewer-tv.sql", import.meta.url), "utf8");
  for (const e of V.VISIT_EVENTS) assert.ok(sql.includes(`'${e}'`), e);
  for (const w of ["interval '10 minutes'", "interval '2 hours'", ">= 5 then return 'tries'", ">= 300", "if r.paired_at is not null then", "gen_random_uuid()",
    "revoke all on public.viewer_tv from anon, authenticated", "grant execute on function public.viewer_tv_pair(text, uuid, text) to service_role"]) assert.ok(sql.includes(w), w);
});

test("V8: buildings per person: invited limited to chosen buildings (each in their account); listed with them; changed to All and back; a limited person sees only their buildings' directories and tenants (no screens, Pis, menus, layouts, pictures or people) and saves them, but not another building's; can't manage people; an account admin with all buildings sets their staff's buildings but can't move accounts or change their own; 1Point moves a person to another account (their list emptied, still limited)", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass"), owner = await login("leighann@barber.test", "owner-pass");
  const barber = fake.T.organizations.find((o) => o.name === "Barber Companies").id, other = fake.T.organizations.find((o) => o.name === "Other Owner LLC").id;
  const props = fake.T.properties.filter((p) => p.org_id === barber);
  assert.ok(props.length >= 2, "Barber has more than one building");
  const [b1, b2] = props, otherProp = fake.T.properties.find((p) => p.org_id === other);
  const call = (t, method, body, q = "") => users(req(`/api/users${q}`, { method, token: t, body }));
  // invited by the account admin, limited to one building; a building from another account refused
  assert.equal((await call(owner, "POST", { action: "invite", email: "pm1@barber.test", role: "org_editor", buildings: [otherProp.id] })).status, 400);
  let r = await call(owner, "POST", { action: "invite", email: "pm1@barber.test", full_name: "Property Manager", role: "org_editor", buildings: [b1.id] });
  assert.equal(r.status, 201, await r.clone().text());
  const pm = fake.T.profiles.find((x) => x.email === "pm1@barber.test");
  assert.equal(pm.all_buildings, false); assert.deepEqual(fake.T.profile_properties.filter((x) => x.user_id === pm.user_id).map((x) => x.property_id), [b1.id]);
  let list = (await (await call(owner, "GET")).json()).users;
  assert.deepEqual(list.find((u) => u.user_id === pm.user_id).buildings, [b1.id]);
  assert.equal(list.find((u) => u.email === "leighann@barber.test").buildings, null, "everyone else: all");
  // signed in as them: only their building
  fake.users.get(pm.user_id).password = "pm-pass";
  const pmT = await login("pm1@barber.test", "pm-pass");
  const rest = async (t, path, opts = {}) => { const x = await fake.handle(new Request(`${SB}/rest/v1/${path}`, { method: opts.method || "GET", headers: { apikey: ANON_KEY, Authorization: `Bearer ${t}`, "Content-Type": "application/json", Prefer: opts.prefer || "" }, body: opts.body ? JSON.stringify(opts.body) : undefined })); return { status: x.status, d: x.status === 204 ? null : await x.json().catch(() => null) }; };
  assert.deepEqual((await rest(pmT, "properties?select=id")).d.map((x) => x.id), [b1.id]);
  const d1 = fake.T.directories.find((d) => d.property_id === b1.id), d2 = fake.T.directories.find((d) => d.property_id === b2.id);
  assert.ok((await rest(pmT, "directories?select=id")).d.every((x) => fake.T.directories.find((d) => d.id === x.id).property_id === b1.id));
  for (const t of ["screens", "menus", "layouts", "layout_images"]) assert.equal((await rest(pmT, `${t}?select=id`)).d.length, 0, t);
  assert.equal((await rest(pmT, "profiles?select=user_id")).d.length, 1, "only themselves");
  // they save their building's tenants; not another building's
  r = await rest(pmT, "tenants", { method: "POST", prefer: "return=minimal", body: [{ directory_id: d1.id, sort: 999, name: "PM Test Tenant", suite: "1" }] });
  assert.ok(r.status < 300, JSON.stringify(r));
  if (d2) assert.equal((await rest(pmT, "tenants", { method: "POST", prefer: "return=minimal", body: [{ directory_id: d2.id, sort: 999, name: "Sneaky", suite: "1" }] })).status, 403);
  // no people, no Pis, no pictures
  assert.equal((await users(req("/api/users", { token: pmT }))).status, 403);
  assert.equal((await devices(req("/api/devices", { token: pmT }))).status, 403, "Pis: 1Point only (as for every customer login)");
  // All buildings, then back to one; an empty list: none
  assert.equal((await call(owner, "PATCH", { user_id: pm.user_id, buildings: "all" })).status, 200);
  assert.equal(fake.T.profiles.find((x) => x.user_id === pm.user_id).all_buildings, true);
  assert.ok((await rest(pmT, "properties?select=id")).d.length >= 2);
  assert.equal((await call(owner, "PATCH", { user_id: pm.user_id, buildings: [] })).status, 200);
  assert.equal((await rest(pmT, "properties?select=id")).d.length, 0, "none chosen: none");
  assert.equal((await call(owner, "PATCH", { user_id: pm.user_id, buildings: [b2.id] })).status, 200);
  assert.deepEqual((await rest(pmT, "properties?select=id")).d.map((x) => x.id), [b2.id]);
  // the account admin can't move accounts or change their own buildings; 1Point moves them (list emptied, still limited)
  const me = fake.T.profiles.find((x) => x.email === "leighann@barber.test");
  assert.equal((await call(owner, "PATCH", { user_id: pm.user_id, org_id: other })).status, 403);
  assert.equal((await call(owner, "PATCH", { user_id: me.user_id, buildings: [b1.id] })).status, 400);
  assert.equal((await call(admin, "PATCH", { user_id: pm.user_id, org_id: other })).status, 200);
  const moved = fake.T.profiles.find((x) => x.user_id === pm.user_id);
  assert.ok(moved.org_id === other && moved.all_buildings === false && !fake.T.profile_properties.some((x) => x.user_id === pm.user_id));
  assert.equal((await rest(pmT, "properties?select=id")).d.length, 0);
  assert.equal((await call(admin, "PATCH", { user_id: pm.user_id, buildings: [otherProp.id] })).status, 200);
  assert.deepEqual((await rest(pmT, "properties?select=id")).d.map((x) => x.id), [otherProp.id]);
  // a limited account admin manages no one
  r = await call(owner, "POST", { action: "invite", email: "pm2@barber.test", role: "org_admin", buildings: [b1.id] });
  assert.equal(r.status, 201);
  const pm2 = fake.T.profiles.find((x) => x.email === "pm2@barber.test"); fake.users.get(pm2.user_id).password = "pm2-pass";
  const pm2T = await login("pm2@barber.test", "pm2-pass");
  assert.equal((await users(req("/api/users", { token: pm2T }))).status, 403);
  // the pages: People's Buildings and Account; the console and editor for a limited login
  const cjs = readFileSync(new URL("../public/console.js", import.meta.url), "utf8"), chtml = readFileSync(new URL("../public/console.html", import.meta.url), "utf8"), ejs = readFileSync(new URL("../public/edit.js", import.meta.url), "utf8");
  assert.ok(chtml.includes("<th>Buildings</th>") && chtml.includes('id="tab-screens"') && cjs.includes("data-buildings") && cjs.includes("data-org") && cjs.includes('$("tab-screens").hidden = S.limited'));
  assert.ok(ejs.includes('if (S.limited) $("sizes-panel").hidden = true;'));
  const sql = readFileSync(new URL("../supabase/60-buildings-per-person.sql", import.meta.url), "utf8");
  for (const w of ["all_buildings boolean not null default true", "create or replace function public.may_property", "'buildings_only'", "profile_properties_guard", "profiles_moved"]) assert.ok(sql.includes(w), w);
  fake.T.tenants = fake.T.tenants.filter((t) => t.name !== "PM Test Tenant");
});

test("V8a: a 1Point admin becomes an account's Editor with the account and buildings chosen in one step (a building from another account refused); a building moved to another account takes its directories, tenants and screens, and its old account's people lose it from their lists (others' lists untouched); only 1Point moves one", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass"), owner = await login("leighann@barber.test", "owner-pass");
  const barber = fake.T.organizations.find((o) => o.name === "Barber Companies").id, other = fake.T.organizations.find((o) => o.name === "Other Owner LLC").id;
  const call = (t, method, body) => users(req("/api/users", { method, token: t, body }));
  const rest = async (t, path, opts = {}) => { const x = await fake.handle(new Request(`${SB}/rest/v1/${path}`, { method: opts.method || "GET", headers: { apikey: ANON_KEY, Authorization: `Bearer ${t}`, "Content-Type": "application/json", Prefer: opts.prefer || "" }, body: opts.body ? JSON.stringify(opts.body) : undefined })); return { status: x.status, d: x.status === 204 ? null : await x.json().catch(() => null) }; };
  // a demo building in Barber (standing in for the demo account), with a directory, a tenant and a screen
  const demo = { id: crypto.randomUUID(), org_id: barber, name: "V8a Demo Building", timezone: "America/Chicago" }; fake.T.properties.push(demo);
  const dir = { id: crypto.randomUUID(), property_id: demo.id, slug: "v8a-demo", title: "V8a Demo" }; fake.T.directories.push(dir);
  fake.T.tenants.push({ id: crypto.randomUUID(), directory_id: dir.id, sort: 0, name: "V8a Tenant", suite: "1" });
  fake.T.screens.push({ id: crypto.randomUUID(), directory_id: dir.id, key: "v8a-screen", name: "V8a Screen" });
  const keep = fake.T.properties.find((p) => p.org_id === barber && p.id !== demo.id), otherProp = fake.T.properties.find((p) => p.org_id === other);
  // a 1Point admin is made a Barber Editor, limited to the demo building and one other, in one change
  let r = await call(admin, "POST", { action: "invite", email: "rep@1pointusa.test", full_name: "Sales Rep", role: "platform_admin" });
  assert.equal(r.status, 201, await r.clone().text());
  const rep = fake.T.profiles.find((x) => x.email === "rep@1pointusa.test");
  assert.equal((await call(admin, "PATCH", { user_id: rep.user_id, role: "org_editor", org_id: barber, buildings: [otherProp.id] })).status, 400, "a building from another account");
  assert.equal(fake.T.profiles.find((x) => x.user_id === rep.user_id).role, "platform_admin", "nothing changed");
  r = await call(admin, "PATCH", { user_id: rep.user_id, role: "org_editor", org_id: barber, buildings: [demo.id, keep.id] });
  assert.equal(r.status, 200, await r.clone().text());
  let me = fake.T.profiles.find((x) => x.user_id === rep.user_id);
  assert.ok(me.role === "org_editor" && me.org_id === barber && me.all_buildings === false);
  assert.deepEqual(fake.T.profile_properties.filter((x) => x.user_id === rep.user_id).map((x) => x.property_id).sort(), [demo.id, keep.id].sort());
  fake.users.get(rep.user_id).password = "rep-pass";
  const repT = await login("rep@1pointusa.test", "rep-pass");
  assert.ok((await rest(repT, "properties?select=id")).d.some((x) => x.id === demo.id));
  // a second rep limited to the demo building only; a person in the other account limited to their own building
  r = await call(owner, "POST", { action: "invite", email: "rep2@barber.test", role: "org_editor", buildings: [demo.id] }); assert.equal(r.status, 201);
  const rep2 = fake.T.profiles.find((x) => x.email === "rep2@barber.test");
  const theirs = { user_id: crypto.randomUUID(), email: "v8a-other@other.test", role: "org_editor", org_id: other, all_buildings: false };
  fake.T.profiles.push(theirs); fake.T.profile_properties.push({ user_id: theirs.user_id, property_id: otherProp.id });
  // the account admin can't move it; 1Point can
  assert.ok((await rest(owner, `properties?id=eq.${demo.id}`, { method: "PATCH", prefer: "return=minimal", body: { org_id: other } })).status >= 400);
  assert.equal(fake.T.properties.find((p) => p.id === demo.id).org_id, barber);
  r = await rest(admin, `properties?id=eq.${demo.id}`, { method: "PATCH", prefer: "return=minimal", body: { org_id: other } });
  assert.ok(r.status < 300, JSON.stringify(r));
  // its directory, tenant and screen went with it; the old account's lists lost it; the others' untouched
  assert.ok(!fake.T.profile_properties.some((x) => x.property_id === demo.id), "no leftover entries");
  assert.deepEqual(fake.T.profile_properties.filter((x) => x.user_id === rep.user_id).map((x) => x.property_id), [keep.id]);
  assert.equal(fake.T.profile_properties.filter((x) => x.user_id === rep2.user_id).length, 0, "the rep with only that building has none");
  assert.ok(fake.T.profile_properties.some((x) => x.user_id === theirs.user_id && x.property_id === otherProp.id));
  assert.deepEqual((await rest(repT, "properties?select=id")).d.map((x) => x.id), [keep.id]);
  assert.equal((await rest(repT, `tenants?directory_id=eq.${dir.id}&select=id`)).d.length, 0);
  assert.equal((await rest(owner, `properties?id=eq.${demo.id}&select=id`)).d.length, 0, "Barber's admin no longer sees it");
  // the pages: a window with lists, not a typed answer; the move is confirmed with what goes and who loses it
  const cjs = readFileSync(new URL("../public/console.js", import.meta.url), "utf8");
  assert.ok(!cjs.includes("prompt(`Which account") && cjs.includes("function joinAccount(u, role)") && cjs.includes('<select id="j-org">'));
  assert.ok(cjs.includes("async function confirmMove(p, toId)") && cjs.includes("await confirmMove(p, body.org_id)"));
  const sql = readFileSync(new URL("../supabase/61-move-building.sql", import.meta.url), "utf8");
  assert.ok(sql.includes("create trigger properties_moved after update of org_id on public.properties"));
  // tidy
  fake.T.screens = fake.T.screens.filter((s) => s.key !== "v8a-screen"); fake.T.tenants = fake.T.tenants.filter((t) => t.directory_id !== dir.id);
  fake.T.directories = fake.T.directories.filter((d) => d.id !== dir.id); fake.T.properties = fake.T.properties.filter((p) => p.id !== demo.id);
  fake.T.profile_properties = fake.T.profile_properties.filter((x) => x.user_id !== theirs.user_id); fake.T.profiles = fake.T.profiles.filter((x) => x.user_id !== theirs.user_id);
});

test("V9: people on Directory to Go: 1Point's premium switch (with a note) per directory; the owner shows a company's people on phones apart from touch screens, with Call, Text and Email; the page marks cards without anyone's details; a card gives one company's people with only the actions allowed (no extension called, no text without a mobile); a phone opening many cards is slowed; the arrival message names the visitor and whom they've come to see", async () => {
  const admin = await login("scot@1pointusa.com", "admin-pass"), owner = await login("leighann@barber.test", "owner-pass");
  const api = async (t, path, opts = {}) => { const x = await fake.handle(new Request(`${SB}/rest/v1/${path}`, { method: opts.method || "GET", headers: { apikey: ANON_KEY, Authorization: `Bearer ${t}`, "Content-Type": "application/json", Prefer: opts.prefer || "" }, body: opts.body ? JSON.stringify(opts.body) : undefined })); return { status: x.status, d: x.status === 204 ? null : await x.json().catch(() => null) }; };
  const barber = fake.T.organizations.find((o) => o.name === "Barber Companies").id;
  const prop = { ...fake.defaults?.properties?.() , id: crypto.randomUUID(), org_id: barber, name: "Inverness 40", place_lists: [], managed_by: {}, leased_by: {}, footer: "" }; fake.T.properties.push(prop);
  const dir = { id: crypto.randomUUID(), property_id: prop.id, slug: "v9-inverness", title: "Lobby", subtitle: "", footer_override: null, togo_enabled: true, togo_code: "VKNE23", togo_people: false, togo_people_note: "", amenities_enabled: false, updated_at: new Date().toISOString() };
  fake.T.directories.push(dir);
  const co = { id: crypto.randomUUID(), property_id: prop.id, name: "In-Rel", show_people: false, show_title: true, show_phone: false, show_email: false, togo_people: false, togo_call: false, togo_text: false, togo_email: false };
  fake.T.companies.push(co);
  fake.T.tenants.push({ id: crypto.randomUUID(), directory_id: dir.id, sort: 0, name: "In-Rel", suite: "300", arrow: "", note: "", company_id: co.id });
  const P = (o) => ({ id: crypto.randomUUID(), company_id: co.id, sort: 0, first_name: "", last_name: "", title: "", phone: "", mobile: "", email: "", suite: "", show: true, ...o });
  fake.T.people.push(P({ sort: 0, first_name: "Jane", last_name: "Smith", title: "Office Manager", phone: "(205) 555-0100", mobile: "205-555-0199", email: "jane@inrel.test" }),
    P({ sort: 1, first_name: "Sam", last_name: "Jones", phone: "x204" }), P({ sort: 2, first_name: "Pat", last_name: "Hidden", phone: "2055550123", show: false }));
  const page = async () => (await togo(req("/d/VKNE23"))).text();
  const card = (c, headers = { "x-forwarded-for": "203.0.113.9" }) => togo(req("/d/VKNE23/card", { method: "POST", body: { c }, headers }));
  try {
    // off: the list as before, no cards
    let html = await page();
    assert.ok(html.includes("In-Rel") && !html.includes('class="tenant" data-i') && !html.includes('id="sheet"'));
    assert.equal((await card(co.id)).status, 404);
    // only 1Point switches the premium, and only with a note
    assert.ok((await api(owner, `directories?id=eq.${dir.id}`, { method: "PATCH", prefer: "return=minimal", body: { togo_people: true } })).status >= 400);
    assert.ok((await api(owner, "rpc/togo_people_set", { method: "POST", body: { p_directory: dir.id, p_on: true, p_note: "mine" } })).status >= 400);
    assert.ok((await api(admin, "rpc/togo_people_set", { method: "POST", body: { p_directory: dir.id, p_on: true, p_note: " " } })).status >= 400, "a note is needed");
    let r = await api(admin, "rpc/togo_people_set", { method: "POST", body: { p_directory: dir.id, p_on: true, p_note: "Form signed 11/25, Test" } });
    assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(dir.togo_people, true);
    assert.ok(fake.T.audit_log.some((a) => a.action === "togo_people" && a.entity_id === dir.id));
    // premium on, company off: cards with no people
    html = await page();
    assert.ok(html.includes('class="tenant" data-i="0"') && !html.includes("people ›"));
    assert.deepEqual((await (await card(co.id)).json()).people, []);
    // the owner shows In-Rel's people on phones (touch stays off), with Call, Text and Email
    r = await api(owner, `companies?id=eq.${co.id}`, { method: "PATCH", prefer: "return=minimal", body: { togo_people: true, togo_call: true, togo_text: true, togo_email: true } });
    assert.ok(r.status < 300, JSON.stringify(r));
    assert.equal(co.show_people, false, "touch screens unchanged");
    html = await page();
    assert.ok(html.includes("2 people ›") && !html.includes("555") && !html.includes("jane@inrel") && !html.includes("Smith"), "the page marks the card, with nobody's details");
    let res = await card(co.id); const c1 = await res.json();
    assert.equal(res.status, 200); assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(c1, { company: "In-Rel", building: "Inverness 40", people: [
      { name: "Jane Smith", first: "Jane", title: "Office Manager", call: "(205) 555-0100", text: "205-555-0199", email: "jane@inrel.test" },
      { name: "Sam Jones", first: "Sam" }] }, "Sam's extension isn't called; Pat isn't ticked Show");
    // only what's ticked
    co.togo_text = false; co.show_title = false;
    assert.deepEqual((await (await card(co.id)).json()).people[0], { name: "Jane Smith", first: "Jane", call: "(205) 555-0100", email: "jane@inrel.test" });
    co.togo_text = true; co.show_title = true;
    // wrong method, a bad id, another company
    assert.equal((await togo(req("/d/VKNE23/card"))).status, 405);
    assert.equal((await card("not-a-uuid")).status, 400);
    assert.deepEqual((await (await card(crypto.randomUUID())).json()).people, []);
    // one phone opening many cards is slowed; another isn't
    for (let i = 0; i < 40; i++) await card(co.id, { "x-forwarded-for": "198.51.100.7" });
    assert.equal((await card(co.id, { "x-forwarded-for": "198.51.100.7" })).status, 429);
    assert.equal((await card(co.id, { "x-forwarded-for": "198.51.100.8" })).status, 200);
    // the arrival message; the page's script has it, asks first, and keeps the name on the phone
    const { arrival } = await import("../netlify/functions/togo.mjs");
    assert.deepEqual(arrival({ visitor: "John Doe", company: "Acme Co", first: "Jane", name: "Jane Smith", building: "Inverness 40" }),
      { text: "Hi Jane, this is John Doe from Acme Co. I'm in the lobby at Inverness 40 to see you.", subject: "John Doe (Acme Co) has arrived to see Jane Smith \u2013 Inverness 40 lobby" });
    assert.equal(arrival({ visitor: "John Doe", first: "", name: "Front Desk", building: "Inverness 40" }).text, "Hi, this is John Doe. I'm in the lobby at Inverness 40 to see you.");
    for (const code of html.match(/<script>[\s\S]*?<\/script>/g)) new Function(code.replace(/<\/?script>/g, ""));   // every script on the page is valid
    assert.ok(html.includes("now?") && html.includes("sessionStorage") && html.includes('"sms:"') && html.includes('"mailto:"') && html.includes('"tel:"') && html.includes("Send an email"));
    // the editor: the switches, the mobile number, the summary, 1Point's premium
    const ejs = readFileSync(new URL("../public/edit.js", import.meta.url), "utf8");
    for (const w of ['["mobile", "Mobile (for texts)", 40]', 'class="p-togo"', "function whereSummary(b)", "rpc/togo_people_set", "On the lobby screen", "On phones:"]) assert.ok(ejs.includes(w), w);
  } finally {
    fake.T.people = fake.T.people.filter((x) => x.company_id !== co.id); fake.T.companies = fake.T.companies.filter((x) => x.id !== co.id);
    fake.T.tenants = fake.T.tenants.filter((x) => x.directory_id !== dir.id); fake.T.directories = fake.T.directories.filter((x) => x.id !== dir.id);
    fake.T.properties = fake.T.properties.filter((x) => x.id !== prop.id);
  }
});

test("V9a: invitation and reset links survive an email scanner: the page reads the code from the address without using it; the code is used once, on saving a password (a second use, or the wrong kind, is refused); the old style of link still reads; the emails' templates are documented", async () => {
  const { readFileSync } = await import("node:fs");
  const auth = readFileSync(new URL("../public/auth.js", import.meta.url), "utf8"), login = readFileSync(new URL("../public/login.html", import.meta.url), "utf8");
  assert.ok(auth.includes('q.get("token_hash")') && auth.includes('gotrue("/verify", { body: { type: link.type, token_hash: link.token_hash } })'));
  assert.ok(login.includes('id="setpw-forgot"'));
  // the fake's verify: once only, the right kind only
  const before = fake.outbox.length;
  await fake.handle(new Request(`${SB}/auth/v1/recover?redirect_to=${encodeURIComponent("https://1pdirectory.netlify.app/login.html")}`, { method: "POST", headers: { apikey: ANON_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ email: "leighann@barber.test" }) }));
  const m = fake.outbox.at(-1); assert.ok(fake.outbox.length > before && m.type === "recovery");
  assert.match(m.link, /\?token_hash=th-[\w-]+&type=recovery$/);
  const verify = (b) => fake.handle(new Request(`${SB}/auth/v1/verify`, { method: "POST", headers: { apikey: ANON_KEY, "Content-Type": "application/json" }, body: JSON.stringify(b) }));
  assert.equal((await verify({ type: "invite", token_hash: m.token_hash })).status, 403, "the wrong kind");
  const ok = await verify({ type: "recovery", token_hash: m.token_hash });
  assert.equal(ok.status, 200); assert.ok((await ok.json()).access_token);
  assert.equal((await verify({ type: "recovery", token_hash: m.token_hash })).status, 403, "used once");
  // the steps document the templates
  const steps = readFileSync(new URL("../supabase/email-templates.md", import.meta.url), "utf8");
  for (const w of ["token_hash={{ .TokenHash }}&type=invite", "token_hash={{ .TokenHash }}&type=recovery"]) assert.ok(steps.includes(w), w);
});

test("V5e: background loads and quick exits: the page's first script counts a load off screen (hidden or prerendered) and when it's seen; the console leaves background loads out and counts the steps among visitors who stayed 3 seconds or more", async () => {
  const html = readFileSync(new URL("../public/viewer.html", import.meta.url), "utf8"), con = readFileSync(new URL("../public/console-viewer.js", import.meta.url), "utf8");
  assert.ok(html.includes('document.visibilityState === "visible" && !document.prerendering') && html.includes("s.ev.viewer_loaded_unseen = (s.ev.viewer_loaded_unseen || 0) + 1") && html.includes('document.addEventListener("prerenderingchange", seenNow)'));
  assert.ok(html.indexOf("viewer_loaded_unseen") < html.indexOf("send();"), "counted before the first send");
  assert.ok(con.includes("export const STAYED_MS = 3000;") && con.includes('background: n(r, "viewer_loaded_unseen") > 0 && n(r, "viewer_seen") === 0'));
  const V = await import("../public/viewer-sample.mjs");
  assert.equal(V.eventsProblem({ viewer_loaded_unseen: 2, viewer_seen: 1 }), "");
  const sql = readFileSync(new URL("../supabase/56-viewer-seen.sql", import.meta.url), "utf8");
  // (V6: 57-viewer-saved.sql has the newer list)
  for (const e of V.VISIT_EVENTS.filter((x) => !["directory_email_requested", "configuration_saved", "saved_link_opened", "saved_link_shared", "tv_paired", "tv_stopped"].includes(x))) assert.ok(sql.includes(`'${e}'`), e);
});

let passed = 0;
for (const [name, fn] of tests) {
  try { await fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { console.log(`  FAIL ${name}\n       ${e.message}`); process.exitCode = 1; }
}
console.log(`\n${passed}/${tests.length} passed`);
