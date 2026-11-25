(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const { esc, toast, since, slug, roleName } = window.UI;
  const PAGE = 25;
  const ONLINE_MIN = 15;
  // A screen's Orientation (DP-11: called "Layout" until layouts, the new kind of screen content, arrived)
  const ORIENTATIONS = { auto: "Automatic (match the TV)", portrait: "Portrait", "portrait-flipped": "Portrait (turned the other way)",
                    landscape: "Landscape", "landscape-flipped": "Landscape (upside down)" };
  // Signed-in users may read only these screen columns (supabase/06-trust.sql); hardware comes from /api/devices.
  const SCREEN_COLS = "id,directory_id,key,name,location_note,orientation,last_seen,last_report,identify_until,created_at,no_cec,hide_powered_by,touch,screen_inches,touch_idle_s,layout_id,property_id";

  const S = { me: null, admin: false, orgs: [], props: [], dirs: [], screens: [], layouts: [], menus: [], tenantCount: {}, tenantText: {}, people: [], page: 0 };
  window.ConsoleState = S;
  const Dev = window.ConsoleDevices;

  // ── Load ──
  async function load() {
    const [orgs, props, dirs, screens, tenants] = await Promise.all([
      Auth.db("organizations?select=*&order=name.asc"),
      Auth.db("properties?select=id,org_id,name,address,lat,lon,timezone&order=name.asc"),
      Auth.db("directories?select=id,property_id,slug,title,subtitle,updated_at&order=title.asc"),
      Auth.db(`screens?select=${SCREEN_COLS}&order=name.asc`),
      Auth.db("tenants?select=directory_id,name"),
    ]);
    // Layouts (DP-11, 29-layout-engine.sql); before 29 is run there are none
    const LCOLS = "id,org_id,name,family,orientation,published_version,published_at,updated_at";
    // Menus (DP-12 E2a, 32-menus.sql): each layout's menu, and the menus themselves; before 32 is run there are none
    const layouts = await Auth.db(`layouts?select=${LCOLS},menu_id&order=name.asc`).catch(() => Auth.db(`layouts?select=${LCOLS}&order=name.asc`)).catch(() => []);
    const menus = await Auth.db("menus?select=id,org_id,name,customer_edit,rev,updated_at&order=name.asc").catch(() => []);
    Object.assign(S, { orgs, props, dirs, screens, layouts, menus, tenantCount: {}, tenantText: {} });
    for (const t of tenants) {
      S.tenantCount[t.directory_id] = (S.tenantCount[t.directory_id] || 0) + 1;
      S.tenantText[t.directory_id] = (S.tenantText[t.directory_id] || "") + " " + t.name.toLowerCase();
    }
  }
  const prop = (id) => S.props.find((p) => p.id === id);
  const dir = (id) => S.dirs.find((d) => d.id === id);
  const org = (id) => S.orgs.find((o) => o.id === id);
  const layout = (id) => S.layouts.find((l) => l.id === id);
  const menu = (id) => S.menus.find((m) => m.id === id);
  /** A screen's building: its directory's, or (a layout screen) its own */
  const screenProp = (s) => { const d = dir(s.directory_id); return d ? prop(d.property_id) : s.property_id ? prop(s.property_id) : null; };
  window.ConsoleLookup = { prop, dir, org, layout, menu, screenProp };
  const status = (s) => (!s.last_seen ? "never" : (Date.now() - Date.parse(s.last_seen)) / 60000 <= ONLINE_MIN ? "online" : "offline");

  // ── Tabs ──
  document.querySelectorAll(".tabs [role=tab]").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
  // Back/forward buttons and links to #people etc. switch tabs too
  window.addEventListener("hashchange", () => {
    const t = location.hash.slice(1);
    const btn = document.querySelector(`[data-tab="${t}"]`);
    if (btn && !btn.hidden) showTab(t);
  });
  function showTab(name) {
    document.querySelectorAll(".tabs [role=tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === name)));
    document.querySelectorAll(".tabpanel").forEach((p) => (p.hidden = p.id !== `panel-${name}`));
    if (location.hash.slice(1) !== name) history.replaceState(null, "", `#${name}`);
    if (name === "people") renderPeople();
    if (name === "health") Dev.loadHealth();
    if (name === "setup") window.ConsoleSetup?.load();
    if (name === "layouts") window.ConsoleLayouts?.show();
    if (name === "menus") renderMenus();
    if (name === "viewer") window.ConsoleViewer?.show();   // DP-14 (V1)
  }

  // ── Screens ──
  function renderScreens() {
    const q = $("screen-search").value.trim().toLowerCase();
    const ownerF = $("screen-owner").value, statusF = $("screen-status").value;
    const rows = S.screens.filter((s) => {
      const d = dir(s.directory_id), p = screenProp(s), l = layout(s.layout_id);
      if (ownerF && p?.org_id !== ownerF) return false;
      if (statusF && status(s) !== statusF) return false;
      if (!q) return true;
      const pi = Dev.list().find((x) => x.screen_id === s.id);
      return [s.name, s.key, s.location_note, d?.title, d?.subtitle, p?.name, l?.name, S.tenantText[s.directory_id], pi?.serial, pi?.last_health?.ip].join(" ").toLowerCase().includes(q);
    });
    const counts = { online: 0, offline: 0, never: 0 };
    S.screens.forEach((s) => counts[status(s)]++);
    $("screen-summary").innerHTML = `<span class="dot online"></span>${counts.online} online <span class="dot offline"></span>${counts.offline} offline <span class="dot never"></span>${counts.never} not yet checked in`;

    const pages = Math.max(1, Math.ceil(rows.length / PAGE));
    S.page = Math.min(S.page, pages - 1);
    const shown = rows.slice(S.page * PAGE, S.page * PAGE + PAGE);
    $("screen-rows").innerHTML = shown.length ? shown.map((s) => {
      const d = dir(s.directory_id), p = screenProp(s), l = layout(s.layout_id), st = status(s);
      const rep = s.last_report || {};
      return `<tr>
        <td><span class="dot ${st}"></span>${{ online: "Online", offline: "Offline", never: "Not yet" }[st]}${Dev.statusNote(s)}</td>
        ${Dev.thumbCell(s)}
        <td><strong>${esc(s.name)}</strong><div class="sub">${esc(s.key)}${s.location_note ? ` · ${esc(s.location_note)}` : ""}</div></td>
        <td>${d ? `${esc(d.title)}${d.subtitle ? ` · ${esc(d.subtitle)}` : ""}<div class="sub">${esc(p?.name || "")} · ${S.tenantCount[d.id] || 0} tenants</div>`
          : l ? `Layout: ${esc(l.name)}<div class="sub">${esc(p?.name || "")} · ${l.published_version ? `version ${l.published_version}` : "not published"}</div>`
          : `<span class="warn">Not assigned</span>`}</td>
        <td>${esc({ ...ORIENTATIONS, auto: "Automatic" }[s.orientation] || s.orientation)}${rep.w ? `<div class="sub">${rep.w}×${rep.h}</div>` : ""}</td>
        <td>${since(s.last_seen)}</td>
        <td class="actions">
          ${d ? `<a class="ghost" href="/edit.html?d=${d.id}&s=${s.id}">Edit tenants</a>` : ""}
          ${l && menu(l.menu_id) ? `<a class="ghost" href="/menu-edit.html?m=${l.menu_id}">Edit menu</a>` : ""}
          <a class="ghost" href="/?screen=${encodeURIComponent(s.key)}&view=1" target="_blank" rel="noopener">View</a>
          ${Dev.actionButton(s)}
          ${S.admin ? `<button type="button" class="ghost" data-screen="${s.id}">Settings</button>` : ""}
        </td></tr>`;
    }).join("") : `<tr><td colspan="7" class="empty-rows">No screens match.</td></tr>`;
    Dev.fillThumbs($("screen-rows"));
    $("screen-pager").innerHTML = pages > 1
      ? Array.from({ length: pages }, (_, i) => `<button type="button" class="ghost${i === S.page ? " current" : ""}" data-page="${i}">${i + 1}</button>`).join("")
      : "";
  }
  ["screen-search", "screen-owner", "screen-status"].forEach((id) => $(id).addEventListener("input", () => { S.page = 0; renderScreens(); }));
  $("screen-pager").addEventListener("click", (e) => { const b = e.target.closest("[data-page]"); if (b) { S.page = Number(b.dataset.page); renderScreens(); } });
  $("screen-rows").addEventListener("click", (e) => { const b = e.target.closest("[data-screen]"); if (b) screenDialog(S.screens.find((s) => s.id === b.dataset.screen)); });
  $("add-screen").addEventListener("click", () => screenDialog(null));

  // What a screen shows: a directory (grouped by building), or a layout (grouped by account; DP-11). Values "d:<id>" / "l:<id>".
  const showsOptions = (s) => `<option value="">Not assigned</option>` + S.props.map((p) => {
    const ds = S.dirs.filter((d) => d.property_id === p.id);
    return ds.length ? `<optgroup label="${esc(p.name)}">${ds.map((d) => `<option value="d:${d.id}"${d.id === s?.directory_id ? " selected" : ""}>${esc(d.title)}${d.subtitle ? ` · ${esc(d.subtitle)}` : ""}</option>`).join("")}</optgroup>` : "";
  }).join("") + S.orgs.map((o) => {
    const ls = S.layouts.filter((l) => l.org_id === o.id);
    return ls.length ? `<optgroup label="Layouts · ${esc(o.name)}">${ls.map((l) => `<option value="l:${l.id}"${l.id === s?.layout_id ? " selected" : ""}>Layout: ${esc(l.name)} (${l.orientation}${l.published_version ? "" : ", not published"})</option>`).join("")}</optgroup>` : "";
  }).join("");
  const propOptions = (orgId, selected) => S.props.filter((p) => p.org_id === orgId).map((p) => `<option value="${p.id}"${p.id === selected ? " selected" : ""}>${esc(p.name)}</option>`).join("");

  function screenDialog(s) {
    const isNew = !s;
    openDialog({
      title: isNew ? "Add screen" : `Screen settings: ${s.name}`,
      body: `
        ${field("s-name", "Name", `<input id="s-name" required maxlength="80" value="${esc(s?.name || "")}">`)}
        ${field("s-key", "Screen address", `<input id="s-key" required pattern="[a-z0-9][a-z0-9-]{0,47}" value="${esc(s?.key || "")}" ${isNew ? "" : "readonly"}>`, isNew ? "Lowercase letters, numbers and dashes. The Pi opens this address, so it can't change later." : `The Pi opens ${location.origin}/?screen=${esc(s.key)}`)}
        ${field("s-dir", "Shows", `<select id="s-dir">${showsOptions(s)}</select>`, "A directory, or a layout (Layouts tab). A layout's orientation must match this screen's Orientation, unless it turns (its JSON has the other shape, \"turned\").")}
        ${field("s-prop", "Building", `<select id="s-prop"></select>`, "The building this screen is in: a layout takes its time zone, weather and address from it.")}
        ${field("s-orient", "Orientation", `<select id="s-orient">${Object.entries(ORIENTATIONS).map(([o, label]) => `<option value="${o}"${(s?.orientation || "auto") === o ? " selected" : ""}>${label}</option>`).join("")}</select>`, "The screen turns within a minute; the Pi keeps the turn from its next start (saving offers Reboot Pi). A portrait TV that comes out upside down is mounted the other way round: choose Portrait (turned the other way).")}
        <div class="field" id="f-s-nocec"><label class="check"><input type="checkbox" id="s-nocec"${s?.no_cec ? " checked" : ""}> This display has no HDMI-CEC</label>
          <span class="hint">Tick for a computer monitor or touch display the Pi can't switch on or ask over HDMI (e.g. the Beetronics). Health then stops counting "TV not answering" for this screen. Set the display's own power-on-after-power-loss instead.</span></div>
        <div class="field" id="f-s-nopowered"><label class="check"><input type="checkbox" id="s-nopowered"${s?.hide_powered_by ? " checked" : ""}> Hide "Powered by WayTuGo"</label>
          <span class="hint">The small WayTuGo mark at the bottom of the screen. Shown by default; hide it only for a customer who pays not to have it.</span></div>
        <div class="field" id="f-s-touch"><label class="check"><input type="checkbox" id="s-touch"${s?.touch ? " checked" : ""}> This is a touch screen</label>
          <span class="hint">For a display with a touch panel. Visitors can then tap a company for its suite and people, with an A to Z strip when the list is long, and the customer's keyboard button if they switch it on in the editor.</span></div>
        ${field("s-inches", "Screen size (inches)", `<input id="s-inches" type="number" min="7" max="100" step="0.1" inputmode="decimal" value="${s?.screen_inches ?? ""}" placeholder="e.g. 13.3">`, "Measured corner to corner, as the display is sold. Touch buttons are sized from it so they suit a finger at any size.")}
        ${field("s-idle", "Back to the directory after (seconds)", `<input id="s-idle" type="number" min="15" max="300" step="1" inputmode="numeric" value="${s?.touch_idle_s ?? 45}">`, "Touch screens only: with no touch for this long, an open company card or keyboard closes and the list goes back to the top. 15 to 300; 45 is standard.")}
        ${field("s-loc", "Location note", `<input id="s-loc" maxlength="120" value="${esc(s?.location_note || "")}" placeholder="e.g. 3rd floor, north elevator lobby">`)}
        <div id="s-hw"></div>
        ${isNew ? "" : `<button type="button" id="s-delete" class="ghost danger">Remove this screen</button>`}`,
      afterOpen() {
        if (!isNew && S.admin) Dev.hardware(s.id).then((hw) => {   // 1Point only; the server refuses everyone else
          if (!hw || !Object.keys(hw).length || !$("s-hw")) return;
          $("s-hw").innerHTML = `<details class="hw"><summary>Hardware</summary><dl>${Object.entries(hw).map(([k, v]) => `<dt>${esc(k.replace(/_/g, " "))}</dt><dd>${esc(v)}</dd>`).join("")}</dl></details>`;
        });
        // A layout needs the screen's building (one of the layout's account's)
        const syncProp = () => {
          const v = $("s-dir").value, l = v.startsWith("l:") ? layout(v.slice(2)) : null;
          $("f-s-prop").hidden = !l;
          if (l) {
            const keep = $("s-prop").value || s?.property_id || (s?.directory_id ? dir(s.directory_id)?.property_id : "");
            $("s-prop").innerHTML = propOptions(l.org_id, keep);
          }
        };
        $("s-dir").addEventListener("change", syncProp); syncProp();
        $("s-name").addEventListener("input", () => { if (isNew && !$("s-key").dataset.touched) $("s-key").value = slug($("s-name").value); });
        $("s-key").addEventListener("input", () => ($("s-key").dataset.touched = "1"));
        $("s-delete")?.addEventListener("click", async () => {
          if (!confirm(`Remove ${s.name}? The Pi will show an error until it's pointed at another screen.`)) return;
          await Auth.db(`screens?id=eq.${s.id}`, { method: "DELETE" });
          closeDialog(); toast("Screen removed."); refresh();
        });
      },
      async save() {
        const shows = $("s-dir").value, isLayout = shows.startsWith("l:");
        const body = { name: $("s-name").value.trim(), directory_id: shows.startsWith("d:") ? shows.slice(2) : null,
          layout_id: isLayout ? shows.slice(2) : null, property_id: isLayout ? $("s-prop").value || null : null, orientation: $("s-orient").value, location_note: $("s-loc").value.trim(), no_cec: $("s-nocec").checked, hide_powered_by: $("s-nopowered").checked,
          touch: $("s-touch").checked, screen_inches: $("s-inches").value.trim() === "" ? null : Number($("s-inches").value),
          touch_idle_s: $("s-idle").value.trim() === "" ? 45 : Number($("s-idle").value) };
        if (!body.name) throw new Error("Enter a name.");
        if (isLayout && !body.property_id) throw new Error("Choose the building this screen is in (the layout's account has no buildings yet: add one on the Buildings tab).");
        if (!S.layouts.length && !isLayout) { delete body.layout_id; delete body.property_id; }   // before 29-layout-engine.sql is run
        if (body.screen_inches !== null && !(body.screen_inches >= 7 && body.screen_inches <= 100)) throw new Error("Screen size: a number of inches from 7 to 100, or leave it blank.");
        if (!(Number.isInteger(body.touch_idle_s) && body.touch_idle_s >= 15 && body.touch_idle_s <= 300)) throw new Error("Back to the directory after: a whole number of seconds from 15 to 300.");
        if (isNew) {
          body.key = $("s-key").value.trim();
          if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(body.key)) throw new Error("The screen address can use lowercase letters, numbers and dashes.");
          await Auth.db("screens", { method: "POST", body, prefer: "return=minimal" });
        } else {
          await Auth.db(`screens?id=eq.${s.id}`, { method: "PATCH", body, prefer: "return=minimal" });
        }
        toast(isNew ? `Screen added. Point its Pi at /?screen=${body.key || s.key}` : "Saved. The screen updates within a minute.");
        // O1 (DP-13; Scot missed the reboot after a flip): a changed Orientation shows within a minute; the Pi itself
        // turns its picture at its next start, so offer that now (1Point, an enrolled Pi on this screen)
        const pi = !isNew && (s.orientation || "auto") !== body.orientation ? window.ConsoleDevices?.list?.().find((d) => d.screen_id === s.id && d.enrolled) : null;
        if (pi && confirm(`Orientation saved. The screen turns within a minute.\n\nReboot ${s.name}'s Pi now so it keeps this turn from now on? The screen is blank for about a minute.`)) {
          try { await Auth.api("/api/devices", { method: "POST", body: { action: "command", device_id: pi.id, command: "reboot" } }); toast("Saved. The Pi reboots within a minute and comes back turned."); }
          catch (ex) { toast(`Saved, but the reboot wasn't sent: ${ex.message} Use Pi → Reboot Pi.`, true); }
        }
        await refresh();
      },
    });
  }

  // ── Buildings ──
  function renderBuildings() {
    const q = $("building-search").value.trim().toLowerCase();
    const list = S.props.filter((p) => !q || [p.name, p.address, org(p.org_id)?.name, ...S.dirs.filter((d) => d.property_id === p.id).map((d) => d.title)].join(" ").toLowerCase().includes(q));
    $("building-summary").textContent = `${S.props.length} building${S.props.length === 1 ? "" : "s"}, ${S.dirs.length} directories`;
    $("building-cards").innerHTML = list.map((p) => {
      const ds = S.dirs.filter((d) => d.property_id === p.id);
      return `<article class="card">
        <header><h2>${esc(p.name)}</h2>${S.admin ? `<span class="sub">${esc(org(p.org_id)?.name || "")}</span>` : ""}${p.address ? `<div class="sub">${esc(p.address)}</div>` : ""}</header>
        <ul class="dir-list">${ds.map((d) => {
          const scr = S.screens.filter((s) => s.directory_id === d.id);
          return `<li><a href="/edit.html?d=${d.id}"><strong>${esc(d.title)}</strong>${d.subtitle ? ` · ${esc(d.subtitle)}` : ""}</a>
            <span class="sub">${S.tenantCount[d.id] || 0} tenants${S.limited ? "" : ` · ${scr.length ? scr.map((s) => `<span class="dot ${status(s)}" title="${esc(s.name)}"></span>`).join("") : "no screen"}`}</span></li>`;   // (V8: a limited login sees no screens)
        }).join("") || `<li class="sub">No directories yet.</li>`}${S.screens.filter((s) => s.layout_id && s.property_id === p.id).map((s) =>
          `<li><span><strong>${esc(s.name)}</strong> · layout: ${esc(layout(s.layout_id)?.name || "")}</span><span class="sub"><span class="dot ${status(s)}" title="${esc(s.name)}"></span></span></li>`).join("")}</ul>
        ${S.admin ? `<footer><button type="button" class="ghost" data-add-dir="${p.id}">Add directory</button><button type="button" class="ghost" data-edit-prop="${p.id}">Building details</button>
</footer>` : ""}
      </article>`;
    }).join("") || `<p class="empty-rows">No buildings match.</p>`;
  }
  $("building-search").addEventListener("input", renderBuildings);
  $("add-building").addEventListener("click", () => buildingDialog(null));
  $("building-cards").addEventListener("click", async (e) => {
    const add = e.target.closest("[data-add-dir]"), ed = e.target.closest("[data-edit-prop]");
    if (add) directoryDialog(add.dataset.addDir);
    if (ed) buildingDialog(prop(ed.dataset.editProp));
  });

  const orgOptions = (selected) => S.orgs.map((o) => `<option value="${o.id}"${o.id === selected ? " selected" : ""}>${esc(o.name)}</option>`).join("");

  const TZS = [["America/Chicago", "Central"], ["America/New_York", "Eastern"], ["America/Denver", "Mountain"], ["America/Phoenix", "Arizona"], ["America/Los_Angeles", "Pacific"]];
  /** "33.3449, -86.8236" -> { lat, lon }; blank -> nulls; anything else is refused in plain words */
  function readLoc(text) {
    const loc = String(text || "").trim();
    if (!loc) return { lat: null, lon: null };
    const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(loc);
    const lat = m ? Number(m[1]) : NaN, lon = m ? Number(m[2]) : NaN;
    if (!(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180)) throw new Error("The weather location is a latitude and longitude, like 33.3449, -86.8236.");
    return { lat, lon };
  }
  // V8a (61-move-building.sql): moving a building to another account (a sales demo becoming the customer's). Everything
  // in its directories goes with it; say what, which screens keep showing it, and whose access ends.
  async function confirmMove(p, toId) {
    const from = org(p.org_id)?.name || "its account", to = org(toId)?.name || "the new account";
    const dirs = S.dirs.filter((d) => d.property_id === p.id);
    const screens = S.screens.filter((s) => dirs.some((d) => d.id === s.directory_id) || (s.layout_id && s.property_id === p.id));
    let people = [];
    try { people = (await Auth.api("/api/users")).users.filter((u) => u.org_id === p.org_id && u.role !== "platform_admin"); } catch { /* the message just says less */ }
    const stranded = people.filter((u) => Array.isArray(u.buildings) && u.buildings.length && u.buildings.every((b) => b === p.id));
    const lines = [
      `Move ${p.name} from ${from} to ${to}?`,
      "",
      `Its ${dirs.length} director${dirs.length === 1 ? "y goes" : "ies go"} with it: tenants, companies, people, logos, photo, contacts, places and drive times. Its web address and To-go QR code stay the same.`,
      screens.length ? `These screens keep showing it, now as ${to}'s: ${screens.map((s) => s.name).join(", ")}. Point any demo screen at a sample afterwards.` : "No screen shows it yet.",
      people.length ? `${from}'s ${people.length} ${people.length === 1 ? "person loses" : "people lose"} access to it.` : "",
      stranded.length ? `${stranded.map((u) => u.full_name || u.email).join(", ")} had only this building and will have none: choose theirs in People afterwards.` : "",
      `${to}'s people with all buildings see it at once; give anyone limited to buildings access in People.`,
    ].filter((x, i) => x || i === 1);
    return confirm(lines.join("\n"));
  }
  function buildingDialog(p) {
    const isNew = !p;
    openDialog({
      title: isNew ? "Add building" : `Building: ${p.name}`,
      body: `${field("b-org", "Account", `<select id="b-org">${orgOptions(p?.org_id)}</select>`)}
        ${field("b-name", "Building name", `<input id="b-name" required maxlength="80" value="${esc(p?.name || "")}">`)}
        ${field("b-addr", "Address", `<input id="b-addr" maxlength="120" value="${esc(p?.address || "")}">`, "Also shows under the name on screens that have no subtitle, and on a menu's phone page.")}
        ${field("b-loc", "Weather location", `<input id="b-loc" inputmode="decimal" placeholder="e.g. 33.3449, -86.8236" value="${p?.lat != null && p?.lon != null ? `${p.lat}, ${p.lon}` : ""}">`, "Latitude, longitude. In Google Maps, right-click the building and click the numbers at the top of the menu to copy them. It also centres the traffic map.")}
        ${field("b-tz", "Time zone", `<select id="b-tz">${TZS.map(([v, n]) => `<option value="${v}"${(p?.timezone || "America/Chicago") === v ? " selected" : ""}>${n}</option>`).join("")}${p?.timezone && !TZS.some(([v]) => v === p.timezone) ? `<option value="${esc(p.timezone)}" selected>${esc(p.timezone)}</option>` : ""}</select>`, "For the clock, opening hours and specials' times on this building's screens.")}
        ${isNew ? "" : `<p class="hint">A building's logo, photo, contacts, places and drive times are edited in any of its directories (E2f: the location and time zone are here too, so a building whose screens show only layouts is complete).</p>`}`,
      async save() {
        const body = { org_id: $("b-org").value, name: $("b-name").value.trim(), address: $("b-addr").value.trim(), timezone: $("b-tz").value };
        if (!body.name) throw new Error("Enter the building name.");
        // E2f (DP-13): the weather location and time zone, here as in the directory editor (a layout-only building has no directory)
        Object.assign(body, readLoc($("b-loc").value));
        if (!isNew && body.org_id !== p.org_id && !(await confirmMove(p, body.org_id))) throw new Error("Not moved. Change the Account back to save other changes.");
        if (isNew) await Auth.db("properties", { method: "POST", body, prefer: "return=minimal" });
        else await Auth.db(`properties?id=eq.${p.id}`, { method: "PATCH", body, prefer: "return=minimal" });
        toast(isNew ? "Building added. Now add its directories." : "Saved.");
        await refresh();
      },
    });
  }

  function directoryDialog(propertyId) {
    const p = prop(propertyId);
    openDialog({
      title: `Add directory to ${p.name}`,
      body: `${field("d-title", "Title", `<input id="d-title" required maxlength="80" placeholder="e.g. ${esc(p.name)} - Third Floor">`, "The heading on the screen.")}
        ${field("d-sub", "Subtitle", `<input id="d-sub" maxlength="80" placeholder="e.g. North Tower">`, "Optional second line.")}
        ${field("d-slug", "Directory address", `<input id="d-slug" required pattern="[a-z0-9][a-z0-9-]{0,47}">`)}
        <label class="check"><input type="checkbox" id="d-screen" checked> Also create a screen for it, with the same address</label>
        ${field("d-orient", "Screen orientation", `<select id="d-orient"><option value="auto">Automatic</option><option value="landscape">Landscape</option><option value="portrait">Portrait</option></select>`)}`,
      afterOpen() {
        $("d-title").addEventListener("input", () => { if (!$("d-slug").dataset.touched) $("d-slug").value = slug($("d-title").value); });
        $("d-slug").addEventListener("input", () => ($("d-slug").dataset.touched = "1"));
      },
      async save() {
        const title = $("d-title").value.trim(), s = $("d-slug").value.trim();
        if (!title) throw new Error("Enter a title.");
        if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(s)) throw new Error("The address can use lowercase letters, numbers and dashes.");
        const [d] = await Auth.db("directories", { method: "POST", prefer: "return=representation", body: { property_id: p.id, title, subtitle: $("d-sub").value.trim(), slug: s } });
        if ($("d-screen").checked) await Auth.db("screens", { method: "POST", prefer: "return=minimal", body: { key: s, name: title, directory_id: d.id, orientation: $("d-orient").value } });
        toast("Directory added. Add its tenants next.");
        location.href = `/edit.html?d=${d.id}`;
      },
    });
  }

  // ── People ──
  async function renderPeople() {
    if (S.me.role === "org_editor") return;
    try { S.people = (await Auth.api("/api/users")).users; }
    catch (ex) { $("people-rows").innerHTML = `<tr><td colspan="5" class="error">${esc(ex.message)}</td></tr>`; return; }
    $("people-summary").textContent = `${S.people.length} ${S.people.length === 1 ? "person" : "people"}`;
    const roles = S.admin ? ["platform_admin", "org_admin", "org_editor"] : ["org_admin", "org_editor"];
    $("people-rows").innerHTML = S.people.map((u) => `<tr>
      <td><strong>${esc(u.full_name || u.email)}</strong>${u.full_name ? `<div class="sub">${esc(u.email)}</div>` : ""}</td>
      <td>${u.is_me ? roleName(u.role) : `<select data-role="${u.user_id}" aria-label="Role for ${esc(u.email)}">${roles.map((r) => `<option value="${r}"${r === u.role ? " selected" : ""}>${roleName(r)}</option>`).join("")}</select>`}</td>
      <td class="admin-only">${u.role === "platform_admin" || u.is_me ? esc(u.org_name || (u.role === "platform_admin" ? "1Point" : ""))
        : `<select data-org="${u.user_id}" aria-label="Account for ${esc(u.email)}">${S.orgs.map((o) => `<option value="${o.id}"${o.id === u.org_id ? " selected" : ""}>${esc(o.name)}</option>`).join("")}</select>`}</td>
      <td>${buildingsCell(u)}</td>
      <td>${u.last_sign_in_at ? since(u.last_sign_in_at) : `<span class="warn">Invited, not signed in yet</span>`}</td>
      <td class="actions">${u.is_me ? `<span class="sub">You</span>` : `
        <button type="button" class="ghost" data-email="${u.user_id}">${u.last_sign_in_at ? "Send password reset" : "Resend invitation"}</button>
        <button type="button" class="ghost danger" data-remove="${u.user_id}">Remove</button>`}</td></tr>`).join("");
  }
  // V8 (DP-15, 60-buildings-per-person.sql): a person's buildings: all of their account's, or the ones chosen
  const namesOf = (ids) => ids.map((id) => prop(id)?.name).filter(Boolean);
  function buildingsCell(u) {
    if (u.role === "platform_admin") return '<span class="sub">All</span>';
    const label = u.buildings == null ? "All buildings" : u.buildings.length ? esc(namesOf(u.buildings).join(", ") || `${u.buildings.length} building${u.buildings.length === 1 ? "" : "s"}`)
      : '<span class="warn">No buildings yet</span>';
    return `${label}${u.is_me ? "" : ` <button type="button" class="ghost small" data-buildings="${u.user_id}">Change</button>`}`;
  }
  function buildingsPicker(orgId, chosen) {   // chosen: null (all) or a list
    const ps = S.props.filter((p) => p.org_id === orgId);
    return `<div class="field" id="f-b-pick"><span class="label">Buildings</span>
      <label class="check"><input type="radio" name="b-scope" value="all"${chosen == null ? " checked" : ""}> All buildings in the account</label>
      <label class="check"><input type="radio" name="b-scope" value="some"${chosen != null ? " checked" : ""}> Only these:</label>
      <div class="b-list" id="b-list">${ps.length ? ps.map((p) => `<label class="check"><input type="checkbox" value="${p.id}"${chosen?.includes(p.id) ? " checked" : ""}> ${esc(p.name)}</label>`).join("") : '<span class="sub">This account has no buildings yet.</span>'}</div>
      <span class="hint">Someone limited to buildings sees only those buildings' directories and tenants: no screens, settings, menus or people.</span></div>`;
  }
  function pickerValue() {
    if (document.querySelector('input[name="b-scope"]:checked')?.value !== "some") return "all";
    return [...document.querySelectorAll("#b-list input:checked")].map((x) => x.value);
  }
  function pickerWire() {
    const sync = () => { const some = document.querySelector('input[name="b-scope"]:checked')?.value === "some"; document.querySelectorAll("#b-list input").forEach((x) => (x.disabled = !some)); };
    document.querySelectorAll('input[name="b-scope"]').forEach((x) => x.addEventListener("change", sync)); sync();
    document.querySelectorAll("#b-list input").forEach((x) => x.addEventListener("change", () => { const some = document.querySelector('input[name="b-scope"][value="some"]'); if (some) some.checked = true; }));
  }
  function editBuildings(u) {
    openDialog({
      title: `Buildings for ${u.full_name || u.email}`,
      ok: "Save",
      body: buildingsPicker(u.org_id, u.buildings),
      afterOpen: pickerWire,
      async save() {
        const buildings = pickerValue();
        if (Array.isArray(buildings) && !buildings.length && !confirm("No buildings chosen: they won't see any building until you choose some. Save anyway?")) throw new Error("Choose at least one building, or All buildings.");
        await Auth.api("/api/users", { method: "PATCH", body: { user_id: u.user_id, buildings } });
        toast(buildings === "all" ? `${u.email} now has every building.` : `${u.email} now has ${buildings.length} building${buildings.length === 1 ? "" : "s"}.`);
        renderPeople();
      },
    });
  }
  function joinAccount(u, role) {
    openDialog({
      title: `${u.full_name || u.email}: ${roleName(role)}`,
      ok: `Make ${roleName(role)}`,
      body: `${field("j-org", "Account", `<select id="j-org"><option value="">Choose the account…</option>${orgOptions()}</select>`, "They stop being a 1Point admin and see only this account.")}
        <div id="j-buildings"></div>`,
      afterOpen() {
        const draw = () => { $("j-buildings").innerHTML = $("j-org").value ? buildingsPicker($("j-org").value, null) : ""; pickerWire(); };
        $("j-org").addEventListener("change", draw); draw();
      },
      async save() {
        const org_id = $("j-org").value;
        if (!org_id) throw new Error("Choose the account.");
        const buildings = pickerValue();
        if (Array.isArray(buildings) && !buildings.length) throw new Error("Tick at least one building, or choose All buildings.");
        await Auth.api("/api/users", { method: "PATCH", body: { user_id: u.user_id, role, org_id, buildings } });
        toast(`${u.email} is now ${roleName(role)} in ${org(org_id)?.name || "the account"}.`);
        renderPeople();
      },
    });
  }
  $("people-rows").addEventListener("click", async (e) => {
    const bb = e.target.closest("[data-buildings]");
    if (bb) { const u = S.people.find((x) => x.user_id === bb.dataset.buildings); if (u) editBuildings(u); return; }
    const em = e.target.closest("[data-email]"), rm = e.target.closest("[data-remove]");
    try {
      if (em) { const r = await Auth.api("/api/users", { method: "POST", body: { action: "email", user_id: em.dataset.email } }); toast(`Sent a ${r.sent} email.`); }
      if (rm) {
        const u = S.people.find((x) => x.user_id === rm.dataset.remove);
        if (!confirm(`Remove ${u.email}? They won't be able to sign in.`)) return;
        await Auth.api(`/api/users?user_id=${u.user_id}`, { method: "DELETE" }); toast("Removed."); renderPeople();
      }
    } catch (ex) { toast(ex.message, true); }
  });
  $("people-rows").addEventListener("change", async (e) => {
    // V8: 1Point moves a person to another account (their building list is emptied)
    const os = e.target.closest("[data-org]");
    if (os) {
      const u = S.people.find((x) => x.user_id === os.dataset.org), to = org(os.value);
      if (!u || !to) return;
      if (!confirm(`Move ${u.email} to ${to.name}?${u.buildings != null ? " Their buildings are cleared: choose theirs in the new account next." : " They'll have every building in it."}`)) { os.value = u.org_id; return; }
      try { await Auth.api("/api/users", { method: "PATCH", body: { user_id: u.user_id, org_id: to.id } }); toast(`${u.email} is now in ${to.name}.`); await renderPeople(); const moved = S.people.find((x) => x.user_id === u.user_id); if (moved?.buildings != null) editBuildings(moved); }
      catch (ex) { toast(ex.message, true); os.value = u.org_id; }
      return;
    }
    const sel = e.target.closest("[data-role]"); if (!sel) return;
    const u = S.people.find((x) => x.user_id === sel.dataset.role);
    // V8a: a 1Point admin becoming an account's Editor or Account admin: choose the account (and buildings) from lists
    if (S.admin && sel.value !== "platform_admin" && !u.org_id) { const role = sel.value; sel.value = u.role; joinAccount(u, role); return; }
    try { await Auth.api("/api/users", { method: "PATCH", body: { user_id: u.user_id, role: sel.value } }); toast(`${u.email} is now ${roleName(sel.value)}.`); renderPeople(); }
    catch (ex) { toast(ex.message, true); sel.value = u.role; }
  });

  $("invite").addEventListener("click", () => {
    const roles = S.admin ? ["org_admin", "org_editor", "platform_admin"] : ["org_editor", "org_admin"];
    openDialog({
      title: "Invite someone",
      ok: "Send invitation",
      body: `${field("i-email", "Email", `<input id="i-email" type="email" required>`)}
        ${field("i-name", "Name", `<input id="i-name" maxlength="80">`)}
        ${field("i-role", "Role", `<select id="i-role">${roles.map((r) => `<option value="${r}">${roleName(r)}</option>`).join("")}</select>`,
          "Editors change tenants and building details. Account admins can also invite and remove their own people.")}
        ${S.admin ? field("i-org", "Account", `<select id="i-org">${orgOptions()}</select>`) : ""}
        <div id="i-buildings"></div>`,
      afterOpen() {
        // V8: their buildings, from the chosen account (All by default)
        const orgNow = () => (S.admin ? $("i-org").value : S.me.org_id);
        const draw = () => { $("i-buildings").innerHTML = $("i-role").value === "platform_admin" ? "" : buildingsPicker(orgNow(), null); pickerWire(); };
        if (S.admin) { const sync = () => ($("f-i-org").hidden = $("i-role").value === "platform_admin"); $("i-role").addEventListener("change", sync); sync(); $("i-org").addEventListener("change", draw); }
        $("i-role").addEventListener("change", draw); draw();
      },
      async save() {
        const body = { action: "invite", email: $("i-email").value, full_name: $("i-name").value, role: $("i-role").value, org_id: S.admin ? $("i-org").value : S.me.org_id,
          ...($("i-role").value === "platform_admin" ? {} : { buildings: pickerValue() }) };
        if (Array.isArray(body.buildings) && !body.buildings.length) throw new Error("Choose at least one building, or All buildings.");
        await Auth.api("/api/users", { method: "POST", body });
        toast(`Invitation sent to ${body.email}.`);
        renderPeople();
      },
    });
  });

  // ── Accounts (1Point only) ──
  // ── Menus (DP-12, round E2a): the customer's lists, one set for every board on it and the phone menu ──
  function renderMenus() {
    const n = S.menus.length;
    $("menu-summary").textContent = `${n} menu${n === 1 ? "" : "s"}`;
    $("menu-rows").innerHTML = n ? S.menus.map((m) => {
      const boards = S.layouts.filter((l) => l.menu_id === m.id);
      return `<tr><td><strong>${esc(m.name)}</strong>${S.admin ? `<div class="sub">${esc(org(m.org_id)?.name || "")}</div>` : ""}</td>
        <td>${boards.length ? boards.map((l) => esc(l.name)).join("<br>") : `<span class="sub">none yet</span>`}</td>
        <td>${m.rev ? `Save ${m.rev}<div class="sub">${since(m.updated_at)}</div>` : `<span class="sub">not saved yet</span>`}</td>
        <td>${m.customer_edit ? "You and WayTuGo" : "WayTuGo keeps it up to date"}</td>
        <td class="actions"><a class="ghost" href="/menu-edit.html?m=${m.id}">${m.customer_edit || S.admin ? "Edit menu" : "See menu"}</a>${S.admin && boards.length ? `<button type="button" class="ghost" data-copy-menu="${m.id}">Copy to an account…</button>` : ""}</td></tr>`;
    }).join("") : `<tr><td colspan="5" class="empty-rows">No menus yet. WayTuGo builds each menu board from your own layout; its lists show here to edit.</td></tr>`;
  }

  // T0 (DP-13): 1Point's own accounts for the example shops and for prospects' samples
  const ORG_KIND = { owner: "Owner", manager: "Owner / manager", templates: "WayTuGo templates", samples: "WayTuGo samples" };
  // ── T0 (DP-13): Copy a shop (1Point only): a menu, every board on it and their pictures, into an account as its own:
  // a template into WayTuGo Samples before an appointment, or a fitted sample into the customer's account once they sign
  $("menu-rows").addEventListener("click", (e) => { const b = e.target.closest("[data-copy-menu]"); if (b) copyDialog(S.menus.find((m) => m.id === b.dataset.copyMenu)); });
  function copyDialog(m) {
    if (!m) return;
    const boards = S.layouts.filter((l) => l.menu_id === m.id);
    const from = org(m.org_id);
    const preferred = (from?.kind === "templates" && S.orgs.find((o) => o.kind === "samples")) || S.orgs.find((o) => o.id !== m.org_id) || S.orgs[0];
    const orgsSorted = [...S.orgs].sort((a, b) => a.name.localeCompare(b.name));
    openDialog({
      title: `Copy "${m.name}" to an account`, ok: "Copy", wide: true,
      body: `<p class="hint">Copies the menu with its lists, ${boards.length === 1 ? "its board" : `its ${boards.length} boards`} (published as they are now, each with its own phone-menu QR code) and the pictures they use. The copy is the account's own: changing it never touches "${esc(m.name)}".</p>
        ${field("cp-org", "Copy into", `<select id="cp-org">${orgsSorted.map((o) => `<option value="${o.id}"${o.id === preferred?.id ? " selected" : ""}>${esc(o.name)}${o.kind === "templates" || o.kind === "samples" ? ` (${ORG_KIND[o.kind]})` : ""}</option>`).join("")}<option value="new">New account…</option></select>`)}
        <div id="cp-new" hidden>
          ${field("cp-new-name", "New account's name", `<input id="cp-new-name" maxlength="80" placeholder="e.g. Salvatore's Pizza LLC">`)}
          ${field("cp-new-kind", "Type", `<select id="cp-new-kind">${Object.entries(ORG_KIND).map(([v, t]) => `<option value="${v}">${t}</option>`).join("")}</select>`)}
        </div>
        ${field("cp-name", "The copy's name", `<input id="cp-name" required maxlength="80" placeholder="e.g. Salvatore's Pizza">`, "The menu's name. Each board is named after it unless you name it below.")}
        ${field("cp-brand", "Name on the boards", `<input id="cp-brand" maxlength="60" placeholder="(the copy's name)">`, "The shop's name in place of the template's, on every board and the phone menu. Its logo, colours and fonts are set in the menu editor's Brand panel.")}
        <fieldset class="cp-boards"><legend>Boards</legend>${boards.map((l) => `<label class="cp-board"><span>${esc(l.name)}${l.published_version ? "" : ` <span class="warn">(not published: copied as a draft)</span>`}</span>
          <input data-cp-board="${l.id}" maxlength="80" placeholder="(the copy's name): ${esc(l.name)}" aria-label="Name for the copy of ${esc(l.name)}"></label>`).join("")}</fieldset>
        <label class="check"><input type="checkbox" id="cp-bld"> Add a building for it in that account</label>
        <div id="cp-bld-box" hidden>
          ${field("cp-b-name", "Building name", `<input id="cp-b-name" maxlength="80" placeholder="(the copy's name)">`)}
          ${field("cp-b-addr", "Address", `<input id="cp-b-addr" maxlength="120">`)}
          ${field("cp-b-loc", "Weather location", `<input id="cp-b-loc" inputmode="decimal" placeholder="e.g. 33.3449, -86.8236">`, "Latitude, longitude, copied from Google Maps (right-click the building).")}
          ${field("cp-b-tz", "Time zone", `<select id="cp-b-tz">${TZS.map(([v, n]) => `<option value="${v}">${n}</option>`).join("")}</select>`)}
        </div>`,
      afterOpen() {
        $("cp-org").addEventListener("change", () => { $("cp-new").hidden = $("cp-org").value !== "new"; });
        $("cp-bld").addEventListener("change", () => { $("cp-bld-box").hidden = !$("cp-bld").checked; });
      },
      async save() {
        const name = $("cp-name").value.trim();
        if (!name) throw new Error("Give the copy a name, e.g. Salvatore's Pizza.");
        const body = { action: "copy", menu_id: m.id, name, board_name: $("cp-brand").value.trim() || name, boards: {} };
        for (const i of document.querySelectorAll("[data-cp-board]")) if (i.value.trim()) body.boards[i.dataset.cpBoard] = i.value.trim();
        if ($("cp-org").value === "new") {
          const n = $("cp-new-name").value.trim();
          if (!n) throw new Error("Give the new account a name.");
          body.new_account = { name: n, kind: $("cp-new-kind").value };
        } else body.org_id = $("cp-org").value;
        if ($("cp-bld").checked) body.building = { name: $("cp-b-name").value.trim() || name, address: $("cp-b-addr").value.trim(), timezone: $("cp-b-tz").value, ...readLoc($("cp-b-loc").value) };
        const r = await Auth.api("/api/shops", { method: "POST", body });
        const renamed = Object.entries(r.renamed || {});
        toast(`Copied: "${name}" with ${r.layouts.length} board${r.layouts.length === 1 ? "" : "s"} and ${r.pictures} picture${r.pictures === 1 ? "" : "s"}${renamed.length ? ` (${renamed.map(([a, b]) => `${a} is ${b} there`).join(", ")})` : ""}.`);
        await refresh();
      },
    });
  }

  function renderAccounts() {
    if (!S.admin) return;
    $("account-summary").textContent = `${S.orgs.length} account${S.orgs.length === 1 ? "" : "s"}`;
    $("account-rows").innerHTML = S.orgs.map((o) => {
      const ps = S.props.filter((p) => p.org_id === o.id);
      const sc = S.screens.filter((s) => ps.some((p) => p.id === screenProp(s)?.id));
      return `<tr><td><strong>${esc(o.name)}</strong></td><td>${esc(ORG_KIND[o.kind] || "Owner")}</td><td>${ps.length}</td><td>${sc.length}</td>
        <td><button type="button" class="linkish" data-people="${o.id}">View people</button></td>
        <td class="actions"><button type="button" class="ghost" data-edit-org="${o.id}">Edit</button></td></tr>`;
    }).join("");
  }
  $("account-rows").addEventListener("click", (e) => {
    const ed = e.target.closest("[data-edit-org]"), pp = e.target.closest("[data-people]");
    if (ed) accountDialog(org(ed.dataset.editOrg));
    if (pp) showTab("people");
  });
  $("add-account").addEventListener("click", () => accountDialog(null));
  function accountDialog(o) {
    openDialog({
      orgId: o?.id,
      title: o ? `Account: ${o.name}` : "Add account",
      body: `${field("a-name", "Name", `<input id="a-name" required maxlength="80" value="${esc(o?.name || "")}">`)}
        ${field("a-kind", "Type", `<select id="a-kind">${Object.entries(ORG_KIND).map(([v, t]) => `<option value="${v}"${(o?.kind || "owner") === v ? " selected" : ""}>${t}</option>`).join("")}</select>`, "WayTuGo templates and WayTuGo samples are 1Point's own accounts: the example shops, and templates fitted to a prospect (T0).")}
        ${o && "picture_room" in o ? field("a-pics", "Room for pictures", `<input id="a-pics" type="number" min="0" max="10000" step="1" value="${o.picture_room}">`,
          "How many pictures the account can keep (its own and WayTuGo's). More room is a picture expansion.")
          + `<div class="row"><button type="button" class="ghost" id="a-check">Check storage</button><span class="sub" id="a-check-out"></span></div>` : ""}
        ${o ? "" : `<p class="hint">Next, add their buildings on the Buildings tab and invite their people.</p>`}`,
      async save() {
        const body = { name: $("a-name").value.trim(), kind: $("a-kind").value };
        if (!body.name) throw new Error("Enter a name.");
        if ($("a-pics")) {   // E2c (DP-12)
          const n = Number($("a-pics").value);
          if (!Number.isInteger(n) || n < 0 || n > 10000) throw new Error("Room for pictures is a whole number from 0 to 10,000.");
          body.picture_room = n;
        }
        if (o) await Auth.db(`organizations?id=eq.${o.id}`, { method: "PATCH", body, prefer: "return=minimal" });
        else await Auth.db("organizations", { method: "POST", body, prefer: "return=minimal" });
        toast("Saved."); await refresh();
      },
    });
  }

  // E2c: Check storage, for one account: its files in Storage against its pictures; left-over files can be removed
  document.addEventListener("click", async (ev) => {
    if (ev.target.id !== "a-check" && ev.target.id !== "a-tidy") return;
    const id = current?.orgId, out = $("a-check-out"); if (!id || !out) return;
    ev.target.disabled = true; out.textContent = "Checking…";
    try {
      const tidy = ev.target.id === "a-tidy";
      const r = await Auth.api("/api/pictures", { method: "POST", body: { action: tidy ? "remove_leftovers" : "check_storage", org_id: id } });
      const rep = tidy ? r.report : r;
      const lines = [`${rep.pictures} picture${rep.pictures === 1 ? "" : "s"}, ${rep.files} file${rep.files === 1 ? "" : "s"} in storage.`];
      if (tidy) lines.push(`Removed ${r.removed} left-over file${r.removed === 1 ? "" : "s"}${r.still.length ? `; ${r.still.length} would not go: try again later` : ", checked gone"}.`);
      if (rep.leftover.length) lines.push(`${rep.leftover.length} left-over file${rep.leftover.length === 1 ? "" : "s"} with no picture. <button type="button" class="ghost danger" id="a-tidy">Remove them</button>`);
      if (rep.missing.length) lines.push(`Missing file${rep.missing.length === 1 ? "" : "s"} (the picture shows blank): ${rep.missing.map((m) => esc(m.name || m.key)).join(", ")}. Upload ${rep.missing.length === 1 ? "it" : "them"} again.`);
      if (!rep.leftover.length && !rep.missing.length) lines.push("Everything matches.");
      out.innerHTML = lines.join(" ");
    } catch (ex) { out.textContent = ex.message; }
    ev.target.disabled = false;
  });

  // ── Dialog helper ──
  const field = (id, label, control, hint = "") => `<div class="field" id="f-${id}"><label for="${id}">${label}</label>${control}${hint ? `<span class="hint">${hint}</span>` : ""}</div>`;
  let current = null;
  function openDialog(opts) {
    current = opts;
    $("dlg-title").textContent = opts.title;
    $("dlg-body").innerHTML = opts.body;
    $("dlg-ok").textContent = opts.ok || "Save";
    $("dlg").classList.toggle("wide", !!opts.wide);   // a dialog with more in it (List settings)
    $("dlg-error").hidden = true;
    $("dlg").showModal();
    opts.afterOpen?.();
    $("dlg-body").querySelector("input:not([readonly]),select")?.focus();
  }
  function closeDialog() { $("dlg").close(); current = null; }
  window.ConsoleDialog = { open: openDialog, field };   // for console-setup.js
  $("dlg-form").addEventListener("submit", async (e) => {
    if (e.submitter?.value !== "ok") return;
    e.preventDefault();
    const btn = $("dlg-ok");
    btn.disabled = true;
    try { await current.save(); closeDialog(); }
    catch (ex) { $("dlg-error").textContent = ex.message; $("dlg-error").hidden = false; }
    finally { btn.disabled = false; }
  });

  // ── Boot ──
  async function refresh() {
    await load();
    await Dev.load(S.admin);
    Dev.renderNew(S.screens);
    renderScreens(); renderBuildings(); renderAccounts();
    $("tab-menus").hidden = !S.admin && !S.menus.length;   // E2a: owners and editors see it once a menu is theirs
    if (!$("panel-menus").hidden) renderMenus();
    window.ConsoleLayouts?.refreshed();
  }
  window.ConsoleRefresh = refresh;
  // DP-10 round 17: an open Pi panel and a waiting command refresh the Pi list; the Screens list follows at once
  Dev.onChange(() => { Dev.renderNew(S.screens); renderScreens(); });
  $("sign-out").addEventListener("click", () => Auth.signOut());

  (async () => {
    try {
      await Auth.requireSession();
      S.me = await Auth.me();
      S.admin = S.me.role === "platform_admin";
      document.body.classList.toggle("is-admin", S.admin);
      $("tab-accounts").hidden = !S.admin;
      $("tab-health").hidden = !S.admin;
      $("tab-setup").hidden = !S.admin;
      $("tab-layouts").hidden = !S.admin;   // DP-11 E1a: 1Point makes and publishes layouts
      $("tab-viewer").hidden = !S.admin;    // DP-14 (V1): visits to the viewer on waytugo.com
      // V8: a person limited to buildings: their buildings' directories only (no screens, people or menus)
      S.limited = !S.admin && S.me.all_buildings === false;
      document.body.classList.toggle("is-limited", S.limited);
      $("tab-people").hidden = S.me.role === "org_editor" || S.limited;
      $("tab-screens").hidden = S.limited;
      await refresh();
      if (S.limited) $("tab-menus").hidden = true;
      $("who").textContent = `${S.me.full_name || S.me.email} · ${S.admin ? "1Point" : org(S.me.org_id)?.name || ""} · ${roleName(S.me.role)}${S.limited ? ` · ${S.props.length} building${S.props.length === 1 ? "" : "s"}` : ""}`;
      if (S.admin) { $("screen-owner").hidden = false; $("screen-owner").innerHTML = `<option value="">All accounts</option>` + orgOptions(); }
      const tab = location.hash.slice(1);
      showTab(["screens", "buildings", "people", "health", "setup", "layouts", "menus", "accounts", "viewer"].includes(tab) && !document.querySelector(`[data-tab=${tab}]`).hidden ? tab : S.limited ? "buildings" : "screens");
      // Once a minute, but only while this tab is on screen (a console left open in a background tab costs nothing),
      // and at once when it comes back. An open Pi panel refreshes itself instead (console-devices.js).
      const minuteRefresh = async () => {
        if (document.hidden || document.querySelector("dialog[open]")) return;
        try { S.screens = await Auth.db(`screens?select=${SCREEN_COLS}&order=name.asc`); await Dev.load(S.admin); Dev.renderNew(S.screens); renderScreens(); } catch { /* keep last */ }
      };
      setInterval(minuteRefresh, 60000);
      document.addEventListener("visibilitychange", () => { if (!document.hidden) minuteRefresh(); });
    } catch (ex) {
      if (ex.message !== "Signing in…") { $("load-error").textContent = ex.message; $("load-error").hidden = false; }
    }
  })();
})();
