// GET /d/<code>  -> Directory to Go: a phone-sized page of one directory, opened from the QR code on its screen
// (DP-08 round 12). waytugo.com forwards /d/* here (a rewrite on the waytugo.com site), so the visitor stays on
// waytugo.com. Public and read-only: it shows only what the screen shows (building, address, tenants and suites,
// contacts, and the place lists when the directory shows them). One database call (togo_page,
// supabase/24-directory-to-go.sql) gets the content and counts the open; nothing about the visitor is kept.
// The page is self-contained (styles and script inline); the WayTuGo logo is an image from this site.
//
// V9 (DP-15, 62-people-to-go.sql): with 1Point's premium switched on for the directory, tenants open company cards,
// and a company whose owner shows its people on phones lists them with Call, Text and Email as the owner allows.
// POST /d/<code>/card { c } gives one company's card (togo_card), never a list, with a limit per phone. Each action asks
// first and opens the visitor's own app; Text and Email ask the visitor's name (and company), which stays on the phone.
import { createHash } from "node:crypto";
import { rpc } from "../lib/sb.mjs";

const CODE_RE = /^[A-HJKMNP-Z2-9]{6}$/i;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const IMAGE_RE = /^data:image\/(jpeg|png|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
const img = (src) => (typeof src === "string" && IMAGE_RE.test(src) ? src : "");
const tel = (p) => String(p || "").replace(/[^0-9+]/g, "");
/** A place's address or web link (DP-10 round 18), as on the touch screen's QR: a web address as it is, a bare
 *  domain as https, anything else as an address in maps. */
export function placeUrl(link) {
  const v = String(link || "").trim().slice(0, 200);
  if (!v) return "";
  if (/^https?:\/\/\S+$/i.test(v)) return v;
  if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(v)) return `https://${v}`;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(v)}`;
}

const HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",                       // every open is counted, and edits show at once
  "X-Robots-Tag": "noindex",                         // a lobby's own page, not something for search engines
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

const STYLE = `
:root{--navy:#0d1b2e;--deep:#081322;--card:#13233a;--ink:#fff;--muted:#9fb0c6;--steel:#c7cdd6;--rule:rgba(199,205,214,.16);--accent:#2f8cff}
*{box-sizing:border-box;margin:0;padding:0}
html{-webkit-text-size-adjust:100%}
body{background:var(--navy);color:var(--ink);font:16px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;min-height:100vh;display:flex;flex-direction:column}
main{flex:1;width:100%;max-width:640px;margin:0 auto;padding:22px 18px 8px}
header{padding-bottom:18px;border-bottom:2px solid var(--steel);margin-bottom:18px}
.logo{display:block;max-width:100%;max-height:84px;object-fit:contain;object-position:left center;margin-bottom:12px}
h1{font-family:Georgia,"Times New Roman",serif;font-size:30px;line-height:1.1;letter-spacing:-.01em;text-wrap:balance}
.sub{color:var(--muted);margin-top:6px}
.addr{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:12px}
.btn{display:inline-flex;align-items:center;gap:6px;padding:9px 14px;border-radius:999px;background:var(--card);color:var(--ink);text-decoration:none;font-weight:600;font-size:15px;border:1px solid var(--rule)}
.search{width:100%;padding:12px 14px;border-radius:12px;border:1px solid var(--rule);background:var(--deep);color:var(--ink);font-size:16px;margin:4px 0 10px}
.search::placeholder{color:var(--muted)}
h2{font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin:22px 0 8px;font-weight:600}
ul{list-style:none}
.tenant{display:flex;justify-content:space-between;gap:14px;align-items:baseline;padding:12px 0;border-bottom:1px solid var(--rule)}
.tenant b{font-size:17px}
.tenant .note{display:block;color:var(--muted);font-size:13px;font-style:italic;margin-top:2px}
.suite{font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;color:var(--steel)}
.suite small{font-weight:400;color:var(--muted);font-size:12px;margin-right:4px}
.none{color:var(--muted);padding:14px 0;display:none}
.contacts{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.contact{background:var(--card);border-radius:12px;padding:12px 14px}
.contact .role{color:var(--muted);font-size:13px}
.contact b{display:block;margin-top:2px}
.contact a{color:var(--ink)}
.place{display:flex;gap:12px;align-items:center;padding:10px 0;border-bottom:1px solid var(--rule)}
.place img{width:64px;height:64px;border-radius:10px;object-fit:cover;flex:none;background:var(--card)}
.place .dist{color:var(--steel);font-size:14px;white-space:nowrap;margin-left:auto;padding-left:10px}
.place .line{color:var(--muted);font-size:14px}
.welcome{color:var(--muted);text-align:center;margin:22px 0 4px}
.owner{display:block;max-width:60%;max-height:56px;object-fit:contain;margin:16px auto 0}
footer{background:var(--deep);border-top:1px solid var(--rule);margin-top:26px;padding:22px 18px 26px;text-align:center}
footer a{color:var(--ink);text-decoration:none;display:inline-block}
footer img{display:block;width:170px;height:auto;margin:0 auto 6px}
footer .by{color:var(--muted);font-size:13px}
footer .by b{color:var(--ink)}
@media (max-width:420px){.contacts{grid-template-columns:1fr}h1{font-size:26px}}
button.tenant{width:100%;background:none;border:0;border-bottom:1px solid var(--rule);color:inherit;font:inherit;text-align:left;cursor:pointer}
button.tenant .go{color:var(--accent);font-size:13px;font-weight:600;display:block;margin-top:3px}
.sheet{position:fixed;inset:0;background:rgba(4,10,20,.72);display:flex;align-items:flex-end;justify-content:center;z-index:5}
.sheet[hidden]{display:none}
.panel{background:var(--navy);width:100%;max-width:640px;max-height:88vh;overflow:auto;border-radius:18px 18px 0 0;padding:20px 18px 24px;border-top:2px solid var(--steel)}
.panel h3{font-family:Georgia,"Times New Roman",serif;font-size:24px;line-height:1.15}
.panel .meta{color:var(--steel);margin-top:4px}
.panel .meta i{color:var(--muted)}
.person{padding:12px 0;border-bottom:1px solid var(--rule)}
.person b{font-size:17px}
.person .t{color:var(--muted);font-size:14px}
.acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}
.act{padding:9px 14px;border-radius:999px;background:var(--accent);color:#fff;border:0;font-family:inherit;font-weight:600;font-size:15px;line-height:1;cursor:pointer}
.close,.ghost{margin-top:16px;width:100%;padding:13px;border-radius:12px;border:1px solid var(--rule);background:var(--card);color:var(--ink);font-family:inherit;font-weight:600;font-size:16px;cursor:pointer}
.ask label{display:block;color:var(--muted);font-size:14px;margin:12px 0 4px}
.ask input{width:100%;padding:12px 14px;border-radius:12px;border:1px solid var(--rule);background:var(--deep);color:var(--ink);font-size:16px}
.ask .row{display:flex;gap:10px;margin-top:18px}
.ask .row button{flex:1;margin:0}
.ask .err{color:#ffb4a8;font-size:14px;margin-top:8px}
.msg{color:var(--muted);font-size:14px;margin-top:10px}
`;

/** A tenant in the list: as before, or (V9, cards on) a button that opens its company card. */
function tenantRow(t, i, cards) {
  const q = esc(`${t.name} ${t.suite} ${t.note || ""}`.toLowerCase());
  const inner = `<span><b>${esc(t.name)}</b>${t.note ? `<span class="note">${esc(t.note)}</span>` : ""}${cards && t.c ? `<span class="go">${t.shown === 1 ? "1 person" : `${Number(t.shown) || 0} people`} ›</span>` : ""}</span>${t.suite ? `<span class="suite"><small>Suite</small>${esc(t.suite)}</span>` : ""}`;
  return cards ? `<li><button type="button" class="tenant" data-i="${i}" data-q="${q}">${inner}</button></li>` : `<li class="tenant" data-q="${q}">${inner}</li>`;
}

/** The visitor's arrival message (V9): it names them, whom they've come to see and the building. */
export function arrival({ visitor, company, first, name, building }) {
  const who = `${String(visitor || "").trim()}${String(company || "").trim() ? ` from ${String(company).trim()}` : ""}`;
  const text = `Hi${first ? ` ${first}` : ""}, this is ${who}. I'm in the lobby at ${building} to see you.`;
  const subject = `${String(visitor || "").trim()}${String(company || "").trim() ? ` (${String(company).trim()})` : ""} has arrived to see ${name} \u2013 ${building} lobby`;
  return { text, subject };
}

/** The script for company cards (V9). Tenants' names, suites and notes are already on the page; a card's people come
 *  from POST <this page>/card, one company at a time. */
function cardScript(tenants, building) {
  const list = tenants.map((t) => ({ n: t.name, s: t.suite || "", o: t.note || "", c: t.c || "" }));
  const json = (v) => JSON.stringify(v).replace(/</g, "\\u003c");
  return `<div class="sheet" id="sheet" hidden><div class="panel" id="panel" role="dialog" aria-modal="true"></div></div>
<script>(function(){
var T=${json(list)},B=${json(building)},sheet=document.getElementById("sheet"),panel=document.getElementById("panel"),cache={};
var arrival=${arrival.toString().replace(/^export /, "")};
function e(v){return String(v==null?"":v).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});}
function open(html){panel.innerHTML=html;sheet.hidden=false;document.body.style.overflow="hidden";}
function shut(){sheet.hidden=true;panel.innerHTML="";document.body.style.overflow="";}
sheet.addEventListener("click",function(ev){if(ev.target===sheet)shut();});
document.addEventListener("keydown",function(ev){if(ev.key==="Escape"&&!sheet.hidden)shut();});
function me(){try{return JSON.parse(sessionStorage.getItem("wtg-visitor")||"{}");}catch(x){return{};}}
function head(t){return '<h3>'+e(t.n)+'</h3>'+(t.s?'<div class="meta">Suite '+e(t.s)+'</div>':'')+(t.o?'<div class="meta"><i>'+e(t.o)+'</i></div>':'');}
var cur=null;
function card(i){var t=T[i];cur={t:t,people:[]};
  if(!t.c){open(head(t)+'<button type="button" class="close" data-x>Back to the directory</button>');return;}
  open(head(t)+'<p class="msg">Loading\u2026</p>');
  (cache[t.c]?Promise.resolve(cache[t.c]):fetch(location.pathname.replace(/\\/+$/,"")+"/card",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({c:t.c})}).then(function(r){return r.json();})).then(function(d){
    if(cur.t!==t)return;
    if(d.error){open(head(t)+'<p class="msg">'+(d.error==="busy"?"Too many cards opened just now. Please wait a few minutes and try again.":"This card isn\u2019t available right now.")+'</p><button type="button" class="close" data-x>Back to the directory</button>');return;}
    cache[t.c]=d;cur.people=d.people||[];cur.building=d.building||B;
    open(head(t)+(cur.people.length?'<h2>People</h2>':'')+cur.people.map(function(x,j){return '<div class="person"><b>'+e(x.name)+'</b>'+(x.title?'<div class="t">'+e(x.title)+'</div>':'')+(x.suite?'<div class="t">Suite '+e(x.suite)+'</div>':'')+
      '<div class="acts">'+(x.call?'<button type="button" class="act" data-a="call" data-j="'+j+'">Call</button>':'')+(x.text?'<button type="button" class="act" data-a="text" data-j="'+j+'">Text</button>':'')+(x.email?'<button type="button" class="act" data-a="email" data-j="'+j+'">Send an email</button>':'')+'</div></div>';}).join("")+
      '<button type="button" class="close" data-x>Back to the directory</button>');
  }).catch(function(){if(cur.t===t)open(head(t)+'<p class="msg">This card isn\u2019t available right now.</p><button type="button" class="close" data-x>Back to the directory</button>');});
}
var VERB={call:"Call",text:"Text",email:"Email"};
function ask(a,j){var x=cur.people[j],v=me(),named=a!=="call";
  open('<div class="ask"><h3>'+e(VERB[a])+' '+e(x.name)+' now?</h3>'+(named?'<p class="msg">Who\u2019s arriving? Your name goes only into your own '+(a==="text"?"text":"email")+', so '+e(x.first||x.name)+' knows who\u2019s here.</p><label for="v-name">Your name</label><input id="v-name" autocomplete="name" maxlength="60" value="'+e(v.name||"")+'"><label for="v-co">Your company (optional)</label><input id="v-co" autocomplete="organization" maxlength="60" value="'+e(v.co||"")+'"><p class="err" id="v-err" hidden>Enter your name.</p>':'')+
    '<div class="row"><button type="button" class="ghost" data-back>Cancel</button><button type="button" class="act" data-go="'+a+'" data-j="'+j+'">'+e(VERB[a])+'</button></div></div>');
  var n=document.getElementById("v-name");if(n){n.addEventListener("input",function(){document.getElementById("v-err").hidden=true;});if(!n.value)n.focus();}
}
function go(a,j){var x=cur.people[j];
  if(a==="call"){location.href="tel:"+x.call.replace(/[^0-9+]/g,"");return;}
  var name=(document.getElementById("v-name").value||"").trim(),co=(document.getElementById("v-co").value||"").trim();
  if(!name){document.getElementById("v-err").hidden=false;document.getElementById("v-name").focus();return;}
  try{sessionStorage.setItem("wtg-visitor",JSON.stringify({name:name,co:co}));}catch(z){}
  var m=arrival({visitor:name,company:co,first:x.first||"",name:x.name,building:cur.building||B});
  if(a==="text")location.href="sms:"+x.text.replace(/[^0-9+]/g,"")+"?&body="+encodeURIComponent(m.text);
  else location.href="mailto:"+encodeURIComponent(x.email).replace(/%40/g,"@")+"?subject="+encodeURIComponent(m.subject)+"&body="+encodeURIComponent(m.text);
}
document.querySelector(".tenants").addEventListener("click",function(ev){var b=ev.target.closest("button.tenant");if(b)card(Number(b.getAttribute("data-i")));});
panel.addEventListener("click",function(ev){var b=ev.target.closest("button");if(!b)return;
  if(b.hasAttribute("data-x"))shut();
  else if(b.hasAttribute("data-back"))card(T.indexOf(cur.t));
  else if(b.getAttribute("data-a"))ask(b.getAttribute("data-a"),Number(b.getAttribute("data-j")));
  else if(b.getAttribute("data-go"))go(b.getAttribute("data-go"),Number(b.getAttribute("data-j")));
});
})();</script>`;
}

function contactCard(role, c) {
  if (!c || !(c.name || c.company || c.phone)) return "";
  return `<div class="contact"><div class="role">${esc(role)}</div>${c.name ? `<b>${esc(c.name)}</b>` : ""}${c.company ? `<div>${esc(c.company)}</div>` : ""}${c.phone ? `<div><a href="tel:${esc(tel(c.phone))}">${esc(c.phone)}</a></div>` : ""}</div>`;
}

function footer(base) {
  return `<footer><a href="https://waytugo.com" rel="noopener"><img src="${esc(base)}/waytugo-logo.png" alt="waytugo" width="170" height="67"><span class="by">Powered by <b>WayTuGo</b> · waytugo.com</span></a></footer>`;
}

function page(base, title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0d1b2e"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${STYLE}</style></head>
<body>${body}${footer(base)}</body></html>`;
}

export function renderTogo(data, base) {
  const d = data.dir || {}, p = data.prop || {};
  const swap = !!(p.logo_swap && p.company_logo);
  const topLogo = img(swap ? p.company_logo : p.logo), ownerLogo = img(swap ? p.logo : p.company_logo);
  const wordmark = !swap && !!(topLogo && p.logo_replaces_name);
  const tenants = Array.isArray(data.tenants) ? data.tenants : [];
  const cards = !!d.cards;                                   // V9: 1Point's premium: tenants open company cards
  const lists = d.amenities_enabled && Array.isArray(p.place_lists) ? p.place_lists.filter((l) => Array.isArray(l?.items) && l.items.some((a) => a?.name)) : [];
  const welcome = d.footer_override ?? p.footer ?? "";
  const maps = p.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.address)}` : "";
  const contacts = contactCard("Managed by", p.managed_by) + contactCard("Leased by", p.leased_by);
  const body = `<main>
<header>
  ${topLogo ? `<img class="logo" src="${topLogo}" alt="${esc(p.name || d.title)}">` : ""}
  ${wordmark ? `<h1 class="sr" style="position:absolute;left:-9999px">${esc(d.title)}</h1>` : `<h1>${esc(d.title || p.name)}</h1>`}
  ${d.subtitle ? `<div class="sub">${esc(d.subtitle)}</div>` : ""}
  ${p.address ? `<div class="addr"><span class="sub" style="margin:0">${esc(p.address)}</span>${maps ? `<a class="btn" href="${esc(maps)}" rel="noopener">Open in Maps</a>` : ""}</div>` : ""}
</header>
${tenants.length > 6 ? `<input class="search" type="search" placeholder="Find a tenant or suite" aria-label="Find a tenant or suite" autocomplete="off">` : ""}
<h2>Directory</h2>
<ul class="tenants">${tenants.map((t, i) => tenantRow(t, i, cards)).join("")}</ul>
<p class="none">No tenant matches that.</p>
${contacts ? `<h2>Contacts</h2><div class="contacts">${contacts}</div>` : ""}
${lists.map((l) => `<h2>${esc(l.heading || "Nearby")}</h2><ul>${l.items.filter((a) => a?.name).map((a) => `<li class="place">${img(a.image) ? `<img src="${img(a.image)}" alt="">` : ""}<div><b>${placeUrl(a.link) ? `<a href="${esc(placeUrl(a.link))}" rel="noopener">${esc(a.name)}</a>` : esc(a.name)}</b>${a.line ? `<div class="line">${esc(a.line)}</div>` : ""}</div>${a.distance ? `<span class="dist">${esc(a.distance)}</span>` : ""}</li>`).join("")}</ul>`).join("")}
${welcome ? `<p class="welcome">${esc(welcome)}</p>` : ""}
${ownerLogo ? `<img class="owner" src="${ownerLogo}" alt="">` : ""}
</main>
${cards ? cardScript(tenants, p.name || d.title || "") : ""}
<script>(function(){var s=document.querySelector(".search");if(!s)return;var rows=[].slice.call(document.querySelectorAll(".tenant")),none=document.querySelector(".none");
s.addEventListener("input",function(){var q=s.value.trim().toLowerCase(),n=0;rows.forEach(function(r){var on=!q||r.getAttribute("data-q").indexOf(q)>=0;r.style.display=on?"":"none";if(on)n++;});none.style.display=n?"none":"block";});})();</script>`;
  return page(base, d.title || p.name || "Directory", body);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JSON_HEADERS = { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "X-Content-Type-Options": "nosniff" };
/** A fingerprint of the phone's connection for the limit: hashed with the day, so no address is kept. Through
 *  waytugo.com's forward the visitor's address is the first in X-Forwarded-For. */
export function phoneFingerprint(req, day = new Date().toISOString().slice(0, 10)) {
  const h = (k) => req.headers.get(k) || "";
  const ip = h("x-forwarded-for").split(",")[0].trim() || h("x-nf-client-connection-ip") || "unknown";
  return createHash("sha256").update(`togo-card|${day}|${ip}|${h("user-agent").slice(0, 200)}`).digest("hex").slice(0, 40);
}
async function card(req, code) {
  const out = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: JSON_HEADERS });
  if (req.method !== "POST") return out({ error: "method" }, 405);
  if (!CODE_RE.test(code)) return out({ error: "missing" }, 404);
  const body = await req.json().catch(() => ({}));
  if (!UUID.test(String(body?.c || ""))) return out({ error: "bad" }, 400);
  try {
    const r = await rpc("togo_card", { p_code: code.toUpperCase(), p_company: body.c, p_fp: phoneFingerprint(req) });
    if (!r || r.missing) return out({ error: "missing" }, 404);
    if (r.error) return out({ error: r.error }, 429);
    return out({ company: r.company || "", building: r.building || "", people: Array.isArray(r.people) ? r.people : [] });
  } catch {
    return out({ error: "unavailable" }, 502);
  }
}

export default async (req) => {
  const url = new URL(req.url);
  const base = (process.env.URL || url.origin).replace(/\/+$/, "");   // this site, where the logo lives
  // V9: POST /d/<code>/card { c }: one company's card
  const cardPath = url.pathname.match(/^\/d\/([^/]+)\/card\/?$/);
  if (cardPath) return card(req, decodeURIComponent(cardPath[1]));
  const code = decodeURIComponent(url.pathname.replace(/^\/d\//, "").replace(/\/+$/, ""));
  const notFound = () => new Response(page(base, "Directory not found", `<main><header><h1>This directory link isn't active</h1><div class="sub">The code may have been replaced, or the building has switched it off. The directory on the lobby screen shows the current code.</div></header></main>`), { status: 404, headers: HEADERS });
  if (!CODE_RE.test(code)) return notFound();
  try {
    const r = await rpc("togo_page", { p_code: code.toUpperCase() });
    if (!r || r.missing) return notFound();
    return new Response(renderTogo(r, base), { status: 200, headers: HEADERS });
  } catch (e) {
    return new Response(page(base, "Directory unavailable", `<main><header><h1>The directory is unavailable right now</h1><div class="sub">Please try again in a minute.</div></header></main>`), { status: 502, headers: HEADERS });
  }
};

export const config = { path: "/d/*" };
