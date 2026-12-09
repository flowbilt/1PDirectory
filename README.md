# Lobby Directory

Tenant directories for lobby screens, replacing Yodeck and Wix. Hosted on Netlify, with accounts and data in Supabase. Each screen is a Raspberry Pi 4 running Chromium full screen.

## Pages

| Address | Who | What |
|---|---|---|
| `/login.html` | everyone | Sign in, forgotten password, and setting a password from an invitation or reset email (DP-15 V9a: the emails link here with a code that is used only when the password is saved, so email scanners can't use it up; templates in `supabase/email-templates.md`) |
| `/console.html` | signed in | Screens (status, search, orientation, what each shows), Buildings, People, **Menus** (DP-12: 1Point, and an account once a menu is theirs), and (1Point only) Health, Pi setup, **Layouts** (DP-11) and Accounts |
| `/menu-edit.html?m=…` | signed in | **The menu editor** (DP-12, round E2a): the customer's lists on their boards (see Menus). 1Point always; the account's admins and editors while customer editing is on |
| `/tech.html` | 1Point | The technician page, sized for a phone: Identify, Reload screen, Reboot Pi, Orientation (called Layout before DP-11), and Wi-Fi search and join. Add it to the phone's home screen |
| `/edit.html?d=…` | signed in | Edit one directory's tenants, plus its building's shared settings (address, logo, an owner or manager logo, background photo, contacts), with a live preview. **Sizes** (per screen; `&s=` picks the screen, as the console's Edit tenants link does): title, top logo, bottom logo and Bottom line, each 50–250% of standard within limits (`supabase/18-sizes.sql`); and since DP-08 round 10 the clock and date, weather, news and contacts, each 70–150% (`supabase/22-widget-sizes.sql`; a larger news panel grows with its text and still steps aside when the tenants need the room). Only the sliders for parts the screen shows appear. **Since DP-08 round 11:** per directory, **Show traffic map**, **Show drive times** and **Show nearby places** (all off until ticked), and per building the drive time destinations (up to 3) and nearby places (up to 20: name, distance or walking time, a short line); see The information panel. Standard is unchanged; anyone who can see the screen can change them; the screen picks them up within a minute of publishing |
| `/d/<code>` (and `waytugo.com/d/<code>`) | anyone | **Directory to Go** (DP-08 round 12): the phone page a screen's QR code opens. Read-only: the building, address (with Open in Maps), tenants and suites (a search box for longer directories), contacts (tap to call) and the place lists when the directory shows them; the WayTuGo mark at the bottom. Only for directories with Directory to Go switched on; every open is counted per directory per day (no personal data). waytugo.com forwards `/d/*` here (see The information panel and Directory to Go). DP-15 V9: with 1Point's premium, company cards with people, Call, Text and Email (`POST /d/<code>/card`; see People on Directory to Go) |
| `/?device=<serial>` | lobby screens | What a Pi shows: whichever screen the console assigns it to. A screen that shows a **layout** (DP-11) moves itself to `/board.html` with the same options, and back to `/` when it shows a directory again, so a Pi's address never changes |
| `/?screen=ppi-2s` | lobby screens | A fixed screen. Older screens use `?site=landmark-center`, which still works |
| `/?screen=ppi-2s&view=1` | anyone | Looking at a screen (the console's **View** button). Shows the same thing but doesn't count as the screen checking in |
| `/` | anyone | A short note that no screen was chosen. (It used to show The Landmark Center.) |

Lobby screens check for changes every minute (`/api/screen`). The same check records the screen as online, and the directory is sent only when something has changed; otherwise the answer is "not modified". Only real screens record check-ins: the editor's preview, the console's View button and the bare address never do.

What each person sees is enforced by the database (see `supabase/01-schema.sql`):

- **1Point admin:** everything. Creates accounts, buildings, directories and screens, and invites anyone.
- **Account admin:** edits their own buildings, and invites or removes their own people.
- **Editor:** edits their own buildings only.

Owner users can't read a screen's hardware record (serial, MACs, IPs, the Yodeck snapshot): signed-in users may read only the screen columns listed in `supabase/06-trust.sql`, and 1Point sees hardware through the site's server.

## Netlify environment variables

| Name | Secret | Purpose |
|---|---|---|
| `SUPABASE_URL` | No | Supabase project URL |
| `SUPABASE_ANON_KEY` | No | Supabase publishable (or legacy anon) key |
| `SUPABASE_SERVICE_KEY` | **Yes**, Production + Functions only | Supabase secret (or legacy service_role) key |
| `NWS_CONTACT` | No | Email address for the National Weather Service |
| `NEWS_FEEDS`, `NEWS_BLOCKLIST` | No | Optional news settings. `NEWS_FEEDS`: comma-separated feed addresses. `NEWS_BLOCKLIST`: comma-separated words **added to** the built-in list (in `netlify/functions/news.mjs`). A word also blocks its usual forms ("murder" → murders, murderer, murdered; "body" → bodies) but not other words that start the same way ("dead" doesn't block "deadline"); end a word with `*` to block every word starting with it (`terror*`); several words match as a phrase (`mass shooting`). Headline and description are both checked. |
| `SETTINGS_KEY` | **Yes** | Any long random text (24+ characters). Encrypts the mail server password saved in the console (**Pi setup → Alert emails → Mail server settings**; `supabase/19-mail.sql`). Set once and keep it: changing it makes the saved password unreadable (the console then asks for it again) |
| `SMTP_HOST` | No | Company mail server for alert emails, e.g. `secure.emailsrvr.com` (Rackspace). **Fallback only** once a mail server is saved in the console, which wins |
| `SMTP_PORT` | No | `465` (encrypted from the start) or `587` (STARTTLS). Plain, unencrypted mail servers are refused |
| `SMTP_USER` | No | The mailbox alerts are sent from, e.g. `directory@1pointusa.com` |
| `SMTP_PASS` | **Yes** | That mailbox's password |
| `ALERT_EMAIL_TO` | No | Who gets alerts until recipients are added in the console (**Pi setup → Alert emails**), comma-separated |
| `ALERT_EMAIL_FROM` | No | Sender, e.g. `Lobby Directory <directory@1pointusa.com>`: the same mailbox as `SMTP_USER` (mail servers refuse other senders) |
| `RESEND_API_KEY` | **Yes** | Optional instead of the SMTP settings: Resend, used only when `SMTP_HOST` isn't set |
| `GOOGLE_MAPS_KEY` | No (public by design) | The traffic map's Google Maps **browser** key. It's sent to screens, so in Google Cloud it must be restricted to **Websites** `https://1pdirectory.netlify.app/*` and to the **Maps JavaScript API** only. Without it, the map stays off |
| `TOGO_BASE` | No | Optional: the start of the Directory to Go link in the QR codes. Default `https://waytugo.com/d/`; set it to `https://1pdirectory.netlify.app/d/` only if waytugo.com isn't forwarding yet |
| `MENU_BASE` | No | Optional (DP-11 E1c): the start of the Take this menu with you link in a layout's QR code. Default `https://waytugo.com/m/`; set it to `https://1pdirectory.netlify.app/m/` only if waytugo.com isn't forwarding `/m/*` yet |
| `GOOGLE_ROUTES_KEY` | **Yes**, Functions only | The drive times' Google **server** key, restricted to the **Routes API** only. Never sent to a screen or the browser. Without it, drive times stay off |

Without a way to send, alerts are only logged. Settings take effect at the next deploy (Deploys → Trigger deploy).

`ADMIN_PASSWORD` is no longer used and can be deleted once everyone signs in with their own login.

## The information panel (DP-08 round 11)

The news box is shared: news headlines, a **live traffic map**, **drive times** and **nearby places** take turns in it, so
the tenant list keeps its room (when there's news, every third turn is one of the others). Each is switched on per
directory in the editor and is off until ticked. Its text size is the editor's **News and information** slider.

- **Traffic map:** Google Maps with its traffic layer, centred on the building's weather location (so set that first),
  with a pin on the building, no controls, and the Google logo. It's loaded once per page (Google bills per map load:
  about 10,000 free a month) and kept; the traffic colours refresh themselves. If Google refuses the key, the map simply
  leaves the rotation.
- **Drive times:** live, traffic-aware minutes to the building's destinations (e.g. Birmingham Airport, BJCC), with
  "+N min for traffic" when it's 3 minutes or more over the usual time, and "Google Maps · updated 3:30 PM". Google's
  terms allow no shared copy, so **each screen asks for itself** through `/api/traffic`: every 30 minutes, weekdays from
  6 a.m. to 7 p.m. building time, never more than once in 25 minutes per screen (`traffic_claim` in
  `supabase/23-info-panel.sql`). Only real screens ask: the console's View and the editor's preview show the
  destinations with a dash. Nothing Google returns is stored, on the server or on the screen. Live traffic is Google's
  "Pro" routing tier: 5,000 free a month, then $10 per 1,000; three screens with two destinations come to about 3,500 a
  month. Set daily caps in Google Cloud as the backstop.
- **Places and promotions** (round 12): up to five lists per building, each with its own heading ("Nearby", "While you're here!", "For family fun!"), up to 12 entries each (name, distance or walk time, a short line, and an optional picture or logo, made small in the editor: at most 320 px, under about 100 KB, 12 pictures per building). Each list takes its turn; an empty list never shows. Four entries to a slide, three when the list has pictures. Round 11's places became the first list, "Nearby".
- **Offline:** the map and drive times drop out while a screen is reconnecting; news and places carry on.
- The display page tells Google its origin (`<meta name="referrer">` in `index.html`; the site otherwise sends
  `Referrer-Policy: same-origin`), so a key restricted to the site's address works.
- **Checking a customer's screen (DP-09 round 15c):** the console's View never asks Google, so it shows the drive
  times as dashes. The Pi panel's **Drive times** line says what the real screen reported at its last check-in:
  showing for how many destinations and when Google answered, or why not (hours, waiting its turn, switched off, no
  destinations, no key, Google's error). Never the minutes themselves (Google's terms forbid keeping them): for
  those, **Take screenshot** while they're up.

## Directory to Go and the WayTuGo mark (DP-08 round 12)

- **Powered by WayTuGo · waytugo.com:** a small, quiet line at the very bottom of every screen, below the bottom logo.
  1Point can hide it per screen (console, **Screen settings → Hide "Powered by WayTuGo"**) for a customer who pays not
  to have it. It steps aside while "Reconnecting…" shows.
- **Directory to Go:** a QR code at the end of the contacts band with "Take this directory with you!" (the customer can
  change the words), switched on per directory in the editor (off by default), with its own size slider (70–150%).
  The screen draws the code itself (`public/vendor/qrcode.js`: Kazuhiko Arase's MIT-licensed encoder, bundled; no
  outside service). It opens `waytugo.com/d/<code>`: each directory has its own 6-character code (no 0/O/1/I/L), shown
  in the editor with the scan count (last 30 days, and in all); **Replace the code** makes a new one at once and the old
  link stops working.
- **waytugo.com forwards `/d/*` here** with one rewrite on the waytugo.com Netlify site, so visitors stay on
  waytugo.com: in that site's `_redirects` file, `/d/*  https://1pdirectory.netlify.app/d/:splat  200!` (or the same
  as a `[[redirects]]` rule in its `netlify.toml`).

## People under tenants (DP-09 round 14)

- **Found only through their company:** in the editor, each tenant's **People** button opens the list of people at that
  company. On a touch screen (round 15) a visitor taps the company to see them; there's no building-wide list or search
  of names, by design (someone looking for a person should know the company).
- **Per building, not per screen:** the database keeps one company per name per building (`companies`, made and linked
  from the tenant rows; case and spaces don't matter), so every screen in the building that lists a company shares
  its people. Fixing a typo in a tenant's name keeps its people. Removing a tenant from a directory keeps the company
  and its people for the building.
- **An entry holds** first and last name, title, phone or extension, email, and a suite when it differs from the
  company's. The customer fills in as much as they want: a person is kept whether or not they show (later work, such
  as telling a person a visitor is here, will need the record).
- **The owner decides what shows:** per company, **Show … people on touch screens** (off until the owner turns it on)
  and which details show (title on; phone and email off by default); per person, a **Show** tick. The owner's admins
  and editors edit them, and so can 1Point (for a customer who pays for full management); 1Point sets no default.
- **Never anywhere else:** people go only to screens marked touch, only with the switch on, only those ticked Show, and
  only the details shown. Display-only screens and the Directory to Go phone page never get them
  (`supabase/26-people.sql`).
- **On phones, as a premium (DP-15 V9):** see People on Directory to Go below. Display-only screens still never get
  them, and the phone page gets them only with 1Point's premium on and the owner's phone switch for that company.

## Invitation and reset emails (DP-15 V9a)

Found 2026-12-09 with Barber Companies' first editor: her company's email security opened every link in our emails
seconds after they arrived (the Supabase sign-in log showed each link used from outside servers, and Microsoft 365's
link checking), and Supabase's standard link signs in the moment it is opened and works once, so her own click always
said "Email link is invalid or has expired". Gmail doesn't do this, which is why earlier tests passed.

Now the **Invite user** and **Reset password** email templates (set in the Supabase dashboard, Authentication → Emails;
text in `supabase/email-templates.md`) link to `/login.html?token_hash=…&type=invite|recovery`. Opening the page uses
nothing; the code is sent to Supabase's `/verify` only when the person saves a password (`auth.js`, `setPassword`), and
the address bar is cleared of it straight away. A used or expired code says so, with **Forgot your password?** beside
it. The older style of link (the session after `#`) still works for emails sent before the change.

## People on Directory to Go (DP-15 V9)

For a building whose lobby screen stays display-only (first: In-Rel at Inverness 40): visitors who scan the QR code
tap a company on their phone for its card, as on a touch screen, and reach its people. Touch screens don't change.
`supabase/62-people-to-go.sql`.

- **A WayTuGo premium, per directory:** in the directory editor's Directory to Go section, 1Point (only) ticks **People
  on phones** and notes the **Permission on file** (e.g. "Form signed 11/25, Jane Smith"; needed to switch it on), then
  **Save the premium switch** (saves at once). Who and when are kept and logged. The customer sees whether it's included.
- **The owner chooses, per company** (People under a tenant): **Show … people on phones (Directory to Go)**, separate
  from **… on touch screens** (either, both or neither), and which actions phones offer: **Call**, **Text**, **Email**.
  The person's own **Show** tick still decides who appears; the company's **Title** choice applies on phones too.
  A person has a new **Mobile (for texts)**. Call needs a full number (7+ digits: an extension can't be called), Text a
  mobile (10+ digits), Email a real address. Under each company, a plain summary says what goes where ("On the lobby
  screen: the company name and suite only. On phones: 3 people, with Call (2), Text (1), Email (3).").
- **On the phone:** tenants are buttons (with "3 people ›" when a company has people on phones); a tap opens the
  company card (suite, note, people with title and suite). Each action asks first ("Text Jane Smith now?") and opens
  the visitor's own app. Text and Email ask **Who's arriving?** (name required, company optional; kept on that phone
  for the visit only, never sent to WayTuGo) and fill in: "Hi Jane, this is John Doe from Acme Co. I'm in the lobby at
  Inverness 40 to see you." (the email's subject: "John Doe (Acme Co) has arrived to see Jane Smith – Inverness 40
  lobby"). The visitor can edit it before sending. Call just dials.
- **Harder to harvest:** the page itself carries no one's details (`togo_page` marks which companies have a card and how
  many people). `POST /d/<code>/card { c }` (`togo_card`) gives one company's people, only for a company listed in
  that directory with its phone switch on, at most 40 cards in 10 minutes per phone (a hashed fingerprint of the
  connection and browser for the day; no address kept) and 600 an hour per directory. waytugo.com's existing `/d/*`
  forward carries it; no change to that site.
- **Later (not built):** messages sent by WayTuGo itself ("I've arrived", no app needed): a texting provider, carrier
  registration, per-message costs and employee consent; and it can't know who "I" is without asking the visitor.

## The touch directory (DP-09 round 15)

Only on screens marked **This is a touch screen** (console, Screen settings). Display-only screens are exactly as before.

- **Tap a company** for its card: name, note, suite (and arrow), and its people when the owner has switched them on
  (People under tenants, above), with only the details the owner shows; a person's own suite shows when it differs.
  **Back to the directory** is at the bottom of the card, in reach; a tap outside the card closes it too.
- **Sized for a finger:** from **Screen size (inches)** (32" when blank), names are never smaller than a fingertip's
  row (about 15 mm), and buttons are about that tall.
- **A to Z, only when needed:** when the list can't fit at a finger's size, it scrolls (drag it with a finger), and a
  strip of the letters in use sits under it; tapping one brings that letter's first company to the top.
- **Dragging works however the panel reaches the browser (round 16):** some touch panels arrive as a mouse, and a mouse
  drag doesn't scroll a list, so the display scrolls the list itself when it's dragged (the directory, a card's people
  and the keyboard's matches), with a short glide after a flick. A drag of more than about 2 mm isn't a tap; a small
  wobble still is. Real touch input scrolls the browser's own way.
- **The accessible keyboard, when the customer chooses:** the editor's **Show the accessible keyboard on touch
  screens** (per directory, off by default) adds a **Search** button at the bottom left of the directory. It opens an
  on-screen keyboard in the lower part of the screen that finds **companies by name only** (never people: they're
  found only through their company); tap a result for its card. Since round 16 (display 2.14.0): keys about 12 mm
  (0.8 of a fingertip, between 4 and 7 units) in a compact block; the matches sit above the keys and always keep room
  for at least three, updating with each key; **Show** puts the keys away so the matches have the whole panel (with
  exactly one match it opens that company's card); tapping the field or **Keyboard** brings the keys back.
- **Back to the directory by itself:** after **Back to the directory after (seconds)** with no touch (Screen settings,
  15 to 300, 45 standard), an open card or keyboard closes and the list goes back to the top. A directory change
  published while a visitor is using the screen waits until they're done.
- **Places and promotions (DP-10 round 18, display 2.15.0; 18b, 2.15.1):** on a touch screen whose directory shows places
  (the editor's Show places and promotions), a **Places and Events** button sits beside Search; it opens every list, a tab per
  heading, each place with its picture, name, distance and line. A place on the information panel's slide can be
  tapped too, and the panel holds that slide while its card is open. A place's card shows the picture larger, the
  name, distance and line, and, when the editor gives the place an **Address or web link**, a QR code with the place's own line beside it (the editor's **Line beside the QR**, e.g. "Get tickets"; blank
  says "Take it with you: scan with your phone's camera"): a web address as it is, a bare domain (`barbermotorsports.com`) as https, anything else as an address in
  Google Maps. **Back to the list** or **Back to the directory**; the idle time closes everything. The Directory to Go
  phone page makes a place with a link tappable too. Display-only screens are unchanged.
- **Trying it without a touch screen:** the console's **View** shows a pointer on touch screens, and a mouse click
  works as a tap.
- `supabase/28-touch-directory.sql`: `screens.touch_idle_s`, `directories.touch_keyboard`, and `screen_state` sending
  the idle time.

## Layouts (DP-11, round E1a)

A screen can show a **layout** instead of a directory: a grid, a theme and blocks, kept as data (never code), the
start of the display templates in `expansion-brief.md` (menus, schedules, boards). The directory is untouched: a
directory screen is drawn exactly as before (the browser checks compare it element by element with the previous display).

**In the console (1Point only in E1a):** the **Layouts** tab lists layouts. **Add layout** (account, name, kind,
orientation), then paste the layout's JSON and:
- **Check**: problems (it can't be published until they're fixed) and warnings (the guardrails: text too small for the
  screen size and viewing distance, low contrast, blocks overlapping); keeps it as the draft.
- **Preview** in one of the account's buildings: drawn exactly as a screen draws it now (its schedules follow that
  building's clock); a block whose text doesn't fit even at the smallest size allowed is marked in red and becomes a warning.
- **Publish** (with an optional note): a new version. With warnings it asks first; **Publish anyway** is recorded with
  the version. Every version is kept and never changed; **Roll back to this** publishes an earlier one again as the
  newest. Screens showing the layout change within a minute.
- Then point a screen at it in **Screen settings → Shows** (layouts are listed by account) and choose the **Building**
  it's in (the layout takes its time zone, weather and address from it). A layout's orientation is fixed: a portrait
  layout goes only on a screen whose Orientation is Portrait (or Portrait turned the other way), and the console says so
  in plain words if not. To go back, choose the screen's directory again in Shows.

A layout belongs to the **account**, not a building, so later one layout can show at many sites (every block has an
`id` that never changes, which leaves room for per-site overrides). Owners see their account's layouts and layout
screens; customers' content editing comes with E2.

**Pictures (round E1b).** Below a layout's JSON, **Pictures** lists the account's pictures. **Upload pictures** takes
one or many JPEG, PNG or WebP files; the console shrinks each in the browser first (longest side at most 1,920 pixels,
WebP, under 900 KB; a logo keeps its transparency), then the site checks what the file really is from its own bytes and
stores it. Each picture gets a **key** from its file name (`Maple Bacon.jpg` → `img:maple-bacon`), unique in the account
(a second Maple Bacon becomes `img:maple-bacon-2`) and fixed once made, so a layout can be written before its pictures
are uploaded. **Copy key**, **Rename** (the name only; the key stays) and **Remove**. Rules:
- A picture's file is never changed or overwritten: uploading again makes a new file with a new key. So every address
  is permanent and cached for a year, and each screen fetches a picture once and keeps it in its offline copy.
- A picture can't be removed while any layout of the account uses it, in its draft or any kept version (Roll back
  needs it); the console says which layout.
- Check, Preview and Publish treat a key the account doesn't have as a problem ("There's no picture …").
- Pictures live in Supabase Storage (the public `layout-images` bucket, at most 1 MB each, `supabase/30-layout-images.sql`)
  and are served through this site at `/img/…` (a rewrite in `netlify.toml`), so screens only ever see the site's
  address. The bucket's address in `netlify.toml` is the project's public URL; no key is involved.
- Only 1Point uploads, renames and removes pictures for now; owners see their account's.

**Take this menu with you (round E1c).** Every layout has a menu code (six letters and digits, like Directory to Go's),
made when the layout is added. A `qr` block puts the code on the board; it opens **`waytugo.com/m/<code>`** on a phone
(waytugo.com forwards `/m/*` here, as it does `/d/*`; `MENU_BASE` can point the codes elsewhere). The console shows the
address under the layout's name, with how often it's been opened in the last 30 days and in all.
- The phone page shows the layout's **published version as designed**: its colours, fonts, logo and pictures, laid out
  to scroll down a phone in reading order (each column of the board top to bottom), with only the blocks on now by the
  building's clock (the fall box shows on the phone only while it's on the board). No clock, weather or QR code.
  A rotator becomes a strip of pictures to swipe.
- Items, text, photos and a rotator's pictures can carry a `link` (a full web address); on the phone they're marked
  and open in a new tab. The board itself shows no links.
- **See the board** opens the board itself, scaled to the phone (pinch to zoom), for showing a prospect what they'd get.
- The building: the one of the most recently seen screen showing the layout, else the account's first by name.
- Each open is counted per layout per day; nothing about the visitor is kept. Not indexed by search engines.

**The format** (`public/layout-format.mjs` checks it; the site, the console and the screen all use that one file):

```json
{ "format": 1, "orientation": "portrait",
  "grid": { "cols": 12, "rows": 24, "gap": 16, "margin": 40 },
  "viewing": { "inches": 43, "metres": 3 },
  "theme": { "palette": { "bg": "#fff7ec", "ink": "#2b1a12", "accent": "#c0392b", "onAccent": "#ffffff" },
             "fonts": { "display": "Fraunces", "body": "Instrument Sans" } },
  "blocks": [ { "id": "hero", "type": "photo", "at": { "col": 1, "row": 4, "w": 12, "h": 7 }, "layer": 0,
                "style": { "surface": "panel", "radius": "l", "size": "xl" },
                "content": { "caption": "Maple Bacon", "price": "$1.89" },
                "when": { "days": [2, 3, 4, 5, 6], "from": "06:00", "to": "11:00", "dates": { "to": "2026-11-30" } } } ] }
```

- **Canvas:** 1080 × 1920 (portrait) or 1920 × 1080 (landscape) whatever the screen; the screen scales it to fit and
  turns it to its Orientation. `gap` and `margin` are canvas pixels; the bottom margin is never less than 36, where
  "Powered by WayTuGo" sits (only 1Point's per-screen switch hides it).
- **Grid:** 4–24 columns, 4–48 rows; each block's `at` is whole cells (`col` and `row` from 1). Blocks on the same
  `layer` (0–9) shouldn't overlap (a warning) unless their schedules never show them together; a higher layer sits on top.
- **Palette** names: `bg ink muted accent onAccent panel onPanel highlight onHighlight line` (colours as `#rrggbb`).
  A block's `surface` (`none bg accent panel highlight`) picks its background and the matching text colour; `ink` overrides it.
- **Fonts** (stored on the site, from google/fonts, so they work offline): Instrument Sans, Lora, Oswald, Bebas Neue,
  Alfa Slab One, Fraunces, Playfair Display, Pacifico, Crimson Pro; roles `display`, `body`, `accent`.
- **Style:** `surface`, `ink`, `font` (role), `size` (`xs s m l xl xxl huge`: 24 to 120 canvas pixels), `align`, `valign`,
  `radius` (`none s m l round`), `pad` (`none s m l`), `border` (palette name), `tilt` (−8 to 8°), `shadow`, `case` (`upper`).
- **Block types** and their content: `text` (kicker, title, body, note); `items` (heading, a group `price` such as
  "$1.89 each", `columns` 1–3, `leaders`, items with name, line, price and tags `sold-out seasonal new limited favorite`);
  `chips` (heading, items with tags); `price` (a sticker: label, price, note; round by default); `photo` (caption, line,
  price, `image` as `img:<key>`, `fit` `cover` or `contain`, `focus` `center top bottom left right` for which part a cover
  crop keeps; a quiet panel when there's no picture); `rotator` (E1b: up to 12 pictures taking turns, cross-fading every
  `seconds` 4–60, default 8; each with image, alt, caption, line and price; `fit` and `focus` for all); `logo` (`image`,
  else `text`); `clock` (time, date or both);
  `weather` (the building's, as on the directory); `hours` (opening hours by day: "Open now · until 6 PM", "Closed now ·
  opens tomorrow at 6 AM", and the week); `timetable` (columns and rows by day, today highlighted); `nownext` (sessions
  by day and time: what's on now and next).
- **QR block** (E1c): `qr` with an optional `line` under the code (default "Take this menu with you"); it draws the
  layout's own menu code, as large as its box allows less one line of text. **Guardrail:** a code reads from about 10
  times its width, so one under 100 mm across on the screen size given is a warning ("reads from about 0.7 m").
  On a 55" landscape board on the 24-column grid, 3 × 3 cells is enough.
- **Links** (E1c): `link` on items, `text`, `photo` and a rotator's pictures: a web address written in full
  (`https://…`, at most 300 characters); only the phone menu uses it.
- **Lists** (E2a): `list` on `items`, `chips`, `rotator`, `photo`, `text` and `hours` blocks shows a list of the layout's
  menu (see Menus); `chips` can carry a list `price` beside its heading.
- **Background picture** (E1b): `theme.background` `{ "image": "img:…", "dim": 0–90 }` (dimmed by the `bg` colour,
  60% unless said). **Guardrail:** text standing straight on a photo or rotator, or on a background dimmed below 60%,
  is a warning; give the block a `surface` (a band behind the text). Blocks in the same place whose `dates` never meet
  take turns, so they aren't an overlap (a fall box, then the box that follows it).
- **Schedules:** `when` is one schedule or a list (the block shows when any matches): `days` 1 = Monday to 7 = Sunday,
  `from`/`to` 24-hour times in the building's time zone (`to` not included; past midnight works), `dates` from/to
  (both days included). `"on": false` hides a block by hand. The screen re-checks every second, so a block appears or
  goes on the minute.
- **Text fits itself:** each block's text shrinks to fit its box, down to 55% of its size; past that it overflows
  (the preview marks it and Publish warns).
- The first layout, **Donut Joe's Pelham** (an internal spec from the DP-06 mockup, not for a public ad), is in
  `layouts/donut-joes-pelham.json`. The second, **Donut Joe's counter board** (55" landscape, with the shop's pictures:
  the logo, a rotating hero, the energy drinks, a fall box that hands over to "Take some home" on December 1), is
  `layouts/donut-joes-counter-55.json`; its menu source is `layouts/donut-joes-menu-source.md`. Internal spec only. Since E1c it carries the QR code ("Scan for
  the menu", where the drinks photo was; the drinks joined the hero) and links on the party box and the Joe to Go
  Carafe (to the shop's home page until it has the exact pages).

## Menus (DP-12, round E2a)

WayTuGo builds each board from the company's own layout; the customer edits only what's on its lists: items,
descriptions, prices, pictures (from the account's pictures; uploading their own comes in E2b), Sold out today, Hide,
the order, a price over a whole list, the hours, the announcement and the bottom line. Scot's decisions (2026-10-28):
what they enter fills the board automatically and stays lined up; **changes go live at once, with no approval step**;
lists are **overbuilt** (room for about 40 when the menu has 30; only filled entries show; past the room is a paid
**menu expansion**); 1Point can always edit, the customer is the secondary editor; **one set of lists** feeds the
counter board, the 32" chalkboard and outdoor stand, and the phone menu. List headings stay with 1Point (the customer
asks the company to change one). Desktop first; the phone version of the editor is a round of its own.

- **A menu** (`supabase/32-menus.sql`, `public/menu-format.mjs`) belongs to an account and feeds every layout that names
  it. 1Point sets its lists up (the *spec*): each list's `key`, `name` (what the customer sees), `kind` (`items`, `text`
  with room for 1, or `hours`), `room`, `fields` (the boxes the customer fills: `name line price image tags link`, or
  `title body link`), `caps` (the most characters per box, so a name can't outgrow its line), `groupPrice` (one price
  over the list, like "$1.89 each"), `note` (a line under the hours), `hint`. The customer's entries are the *content*.
- **A layout's block shows a list** with `"list": "<key>"` on an `items`, `chips`, `rotator`, `photo`, `text` or `hours`
  block (chips can carry a list price too). Its heading, size, colours and place stay in the layout; the content the
  list gives (items, the list price, a photo's picture and caption, a text's title and body, the hours) can't also be
  written in the layout. Check and Publish check every list against the layout's menu.
- **Stays lined up:** an items or chips block keeps its list's full room on the board (invisible rows), so the text is
  the size the board was designed at, however much is filled in, and adding an item never shrinks the others. The
  guardrail judges a list block by what its list may hold (a tag can be added any day). The phone menu shows only
  what's there. **Show the empty room** (in the Layouts preview and the menu editor) draws the room dashed.
- **Only what's shown:** hidden entries stay in the editor and never leave the site; an item sold out today is struck
  through with "Sold out" on the boards and the phone, and clears itself at the building's midnight; a featured
  picture that's sold out steps out of the turns; a list with nothing showing leaves its box out.
- **Saving** (`menu_save`, called as the signed-in user, so the database decides who may): 1Point always; the account's
  admins and editors while the menu's **customer editing** is on (off for a full maintenance plan: the editor is then
  read-only, "1Point keeps this menu up to date for you"). The database refuses past the room ("has room for 16; this
  has 17. More room is a menu expansion: ask 1Point."), over a box's cap, a box the list doesn't have, a picture from
  another account, and a save over someone else's newer one ("Someone else saved this menu after you opened it
  (Front Desk, …). Reload…"). Before saving, the editor draws **every board on the menu** with the changes and refuses a
  save that would make a list run out of its box, saying which (1Point may **Save anyway**). Saved changes reach the
  screens within a minute (the screen's answer carries the menu's revision).
- **History:** every save is kept, whole, with who made it and whether it was 1Point (the terms' errors-and-omissions
  line); the editor lists what changed in plain lines ("Coffee bar · Cold Brew: price $4.29 → $4.49") and **Restore**
  puts an earlier save back as a new one. A picture a menu uses can't be removed (E2c: only while it's on the boards now).
- **Making a menu (1Point):** on a layout's page in the Layouts tab, **Make lists from this layout** checks the JSON,
  then offers each items, chips, pictures, text and hours block as a list, with a name and a room (about a third more
  than it holds now) to change; it makes the menu from what the blocks say, points the blocks at the lists and keeps
  the draft; Preview and Publish put the board on them. A lone photo stays the layout's unless ticked. Or **use** a
  menu the account already has (the chalkboard on the counter board's lists). **List settings** edits the spec as JSON
  (a list a published layout shows can't be taken off; a room can't go below what's in it); **The customer edits it
  too** switches customer editing.
- **The Donut Joe's counter board's rooms** (`layouts/donut-joes-counter-55.json`, measured on the board): featured
  pictures 7, hours 2, donuts 16, pastries 7, coffee 8, Jammin' Joe's 5, fall 4, take some home 4 (40 items of room for
  the 34 there now). The room costs some text size on this board: donuts 66% → 60%, pastries 73% → 64%, the fall box
  63% → 59% of their set sizes (worth seeing on a real 55").

### E2b (DP-12): specials with dates and times, showWhen, the WayTuGo name

- **Customers see WayTuGo** (Scot, 2026-10-29): every line a customer can see says WayTuGo, made by 1PointUSA
  ("WayTuGo keeps this menu up to date for you. Contact WayTuGo for changes.", "More room is a menu expansion: ask
  WayTuGo.", saves by 1Point's staff marked "(WayTuGo)" in History). 1Point's own screens (Layouts, List settings, Save
  anyway) keep "1Point". The database's customer-facing messages follow (`supabase/33-menu-specials.sql`).
- **Specials with dates and times:** a list set up with `"schedule": true` (items or text; in List settings) gives each
  entry a **When** in the menu editor: first and last day, days, from and to times (all optional; no days is every day,
  no times all day; past midnight works). The editor says *On now*, *Starts Nov 1*, *Ended Oct 31* or *Not on right
  now*. Boards and the phone menu show an entry only while its When says so, switching by the building's clock with no
  save. An entry waiting for its dates uses up room like any other.
- **A box that follows a list:** a block's `"showWhen": { "list": "fall", "is": "empty" }` (or `"showing"`) shows it only
  while that list has nothing on (or something on). The overlap guardrail knows such boxes take turns. The Donut Joe's
  counter board on its lists is `layouts/donut-joes-counter-55-lists.json`: the fall box and its picture while the fall
  list has a special on, Take some home and its picture whenever it doesn't.
- **Preview full size:** opens the board with the unsaved changes in its own window (full screen if wanted), following
  the changes as they're typed. Nothing reaches a screen.
- **Fit while typing:** every board on the menu is drawn out of sight and checked after each change; a list that would
  run out of its box is outlined in red with "Doesn't fit on Counter board: shorten what's written here, or hide an
  item." Save still refuses it (1Point may save anyway).
- **Add lists from this layout (1Point):** on a layout that already shows a menu, the blocks not yet on lists become
  more lists on that menu (kept as a new save by 1Point); a key the menu already has gets `-2`. So a second board (the
  chalkboard) can **Use this menu**, then add its own lists beside the shared ones.

### After E2b (DP-12): List settings as a form, and the character count

- **List settings is a form** (Scot: menu edits never need code; layouts may stay scripted): on a layout's Menu box,
  one card per list with the name the customer sees, its room (not below what's on it now), the boxes the customer
  fills as ticks, each text box with its **most** characters (live only while ticked), **Price over the whole list**,
  **Line under the hours**, **Dates and times on each entry**, and a hint. Saving checks the rules and that what's on
  the lists now still fits them ("…doesn't fit these settings: "Coffee bar", item 1: This list has no price box…"); the
  database checks again. The JSON is still there under **Advanced** (used instead of the form when changed), for what
  the form doesn't do, such as taking a list off.
- **The character count:** near a box's limit (80%) the menu editor shows "22 of 25" by the box; at the limit, "25 of
  25 · the most this box holds on the board", so a customer knows why typing stopped.

### E2c (DP-12): customers' own pictures, and sold out taking no room

- **Your pictures** (menu editor): an account's Account Admins and Editors upload their own pictures (shrunk in the
  browser to WebP, longest side 1,920, under 900 KB; the site reads each file's own bytes, as for 1Point), rename them,
  and remove ones not on the boards. Each says *On the boards now*, *Part of the board's design (WayTuGo's)*, *In your
  unsaved changes* or *Not on the boards*. Only while customer editing is on for one of the account's menus; 1Point
  always (`/api/pictures`, `netlify/lib/pictures.mjs`; shared shrink in `public/picture-shrink.mjs`).
- **Choosing an item's picture:** **Choose…** / **Change** on the row opens a picker with thumbnails, a find-by-name
  box, **Upload a new picture** (chosen at once) and **No picture**.
- **Room for pictures:** 100 per account to start ("12 of 100"); 1Point changes it per account in **Accounts → Edit**
  (a picture expansion). The database refuses the one past it: "This account has 100 pictures, the most it holds.
  Remove ones you no longer use, or ask WayTuGo for more room." (`supabase/34-customer-pictures.sql`).
- **Removing** (Scot: verify the pictures are removed from Supabase as well): refused while the picture is on the
  boards now (a menu's lists, or any layout's draft or kept version); otherwise the site deletes the file from Storage,
  **asks Storage again** that it's gone, and only then removes the picture's row. If Storage still has it, nothing is
  removed and it says so. A picture only an *old* menu save used can go; **Restore** of that save brings its items back
  with no picture and says how many. The same order applies to 1Point's Remove in the Layouts tab.
- **Check storage** (1Point, Accounts → Edit): the account's files in Storage against its pictures: left-over files
  (with no picture; ones uploaded in the last 10 minutes are left alone) can be removed and are checked gone; missing
  files are named, to upload again.
- **Sold out today takes no room** (Scot, 2026-10-29: ticking sold out made the fall list not fit): the *Sold out* mark
  is laid over the end of the row (the struck-through price), never beside the name, so marking an item sold out can't
  change whether a list fits. Display 2.21.0. **2.21.1** (Scot: the first mark was muddy): a small, solid red *Sold out*
  with a thin white edge, the price under it hidden.

### E2d (DP-13): the chalkboard, looks and options

- **One layout, two looks** (`theme.looks: ["house", "chalkboard"]`, the default `theme.look`, and `theme.chalk`
  `{ titles, prices, accents, lettering, frame }`): **House** is the layout's own palette and fonts (the chalkboard
  copies the counter board's); **Chalkboard** is a slate drawn by the screen (no picture), plain text in white chalk,
  chalk colours from six (white, yellow, pink, blue, green, orange; each passes the contrast check on slate) for the
  **titles**, the **prices** and the **accents** (chips, lines, the edges of boxes), **Sign-writer** lettering (Pacifico
  titles, Bebas Neue items) or **Chalk hand** (Caveat Brush, OFL, from google/fonts), a chalk grain over the lettering,
  and an optional **wooden frame**. On the slate a logo shows its `chalkImage` (a light version) if the layout has one,
  else the name in chalk. `layout-format.mjs`: `applyLook`, `boardChoice`, `offersChoice`.
- **Options by tick box** (`"options": [{ "key": "coffee-bar", "label": "Show the coffee bar", "default": false }]`): a
  block says which way it shows, `"showWhen": { "option": "coffee-bar", "is": "on" | "off" }`, so 1Point lays out both
  arrangements (on the chalkboard, Today's specials takes the full width with the coffee bar off, and shares it with
  the coffee bar when on). Blocks for the two states are never counted as overlapping.
- **Who picks:** the customer (while customer editing is on) and WayTuGo, in the menu editor's **Board look** panel, one
  per board whose layout offers choices; the preview follows at once, the fit is checked as for any change, and **Back
  to WayTuGo's design** clears the choice. Saved with the menu as `content.boards[<layout id>]`
  (`supabase/35-board-looks.sql`; only the presets are accepted, in plain words), in History ("Board look (Donut Joe's
  chalkboard): titles chalk (as designed) → green"), kept by Restore and by Add lists from this layout. Screens get it
  as `look` beside `lists`; the phone menu draws in it too. The outdoor stand shows the same layout on its own screen, so
  it always matches.
- **The chalk grain and its speed:** a small speckled tile made once on a canvas and laid over the lettering as a mask
  (chosen over a live SVG filter). Each layout screen measures how long it took to draw and the frame rate over 20
  seconds while its pictures turn, and sends it with the check-in (`X-Board`); the Pi panel shows a **Board** line:
  "Drawn in 1.4 s · pictures change at 60 fps · Chalkboard with the chalk grain · nothing overflowing" (also any block
  whose text doesn't fit: E1's open item, the overflow report). Below 25 frames a second the grain is dropped on that
  screen, and the line says so.
- **Sold out on a name that wraps** (Scot, DP-13): the mark is anchored to the name's last line. Display **2.22.0**.
- **The Donut Joe's chalkboard** (`layouts/donut-joes-chalkboard-32.json`, one file since E2e):
  32" portrait, 12 × 24, on the counter board's menu: featured pictures, **Today's specials** (its own list, room 6),
  the **chalk note** (its own, one line), Fall flavors or Take some home, Jammin' Joe's, the announcement, hours and the
  phone-menu QR; the coffee bar by tick box.

### E2e (DP-13): the layout page in tabs, one file per board, the menu editor's preview

- **The layout page has four tabs** (Scot: the JSON, Add lists and List settings were confusing in one space):
  **Design** (Layout (JSON), Check, Preview, Publish), **Menu** (which menu, a table of its lists with kind, room,
  what's on each and whether this board shows it, List settings, Add lists from this layout, customer editing),
  **Versions** and **Pictures**. The preview stays beside them.
- **One file per board:** on a layout whose Menu tab has a menu, **Check** offers the blocks that still write their
  own items, text or hours as new lists on that menu ("Make these lists", with a room each); until they're made, a
  block of the same file may already show one of them (the chalkboard's specials beside the coffee bar), Preview draws
  them as they will be, and Publish refuses. A block that writes its own items may say `"room": 6` and `"schedule": true`
  (items or text): the list it becomes gets that room (never below what it holds) and dates and times; both are taken
  off the block when it's made a list, and a block on a list can't say them.
- **List settings** refuses a layout pasted under *Advanced: edit as JSON*: "This is a layout, not list settings.
  Cancel, then paste it on the Design tab, in Layout (JSON)."
- **The menu editor's preview** (Scot: a portrait board was cut off at the bottom): the board fits the window's height
  as well as the column's width, the preview column stays in view while the lists scroll, and **Your pictures** and
  **History** are tabs under it, each scrolling on its own. A landscape board still fills the column's width.
- The counter board's Joe to Go Carafe links to its own page on the shop's site (Scot); on the live menu that link is
  the customer's (menu editor → Coffee bar).
- Display **2.22.1** (the layout format's new `room` and `schedule`, so every screen has the same format as the site).

### E2f (DP-13): pasting a board again, the preview column, a building's location

- **Pasting a board's file again** (Scot: the coffee bar came back as a "-2" copy): when a block's list is already on
  the menu, with the same key and kind, Check offers it as **already on the menu: the board shows what's there**, with
  **use it** ticked; Make these lists then points the board at it and adds nothing (the file's sample entries are left
  out, so the customer's own items stay). A list of another kind under that key still gets `-2`.
- **The menu editor's preview column scrolls as one** (Scot: the inner scroll bar was stuck): Your pictures and History
  no longer scroll on their own, so the end of either is reached with the column's one scroll bar.
- **Buildings → Building details** has the **weather location** ("lat, lon") and the **time zone** (Central, Eastern,
  Mountain, Arizona, Pacific), so a building whose screens show only layouts (a restaurant's boards) has them without a
  directory. The board's clock and dates use the building's time zone.

### T0 (DP-13): templates, copying a shop, sample links

Scot's plan (DP-13): one complete example shop per kind of restaurant (coffee shop, Italian, pizzeria, sandwich shop,
sports bar and grill, Mexican) to show prospects; before an appointment, a template is copied and fitted to the shop;
once they sign, the fitted copy goes into their own account. Only 1Point copies or makes samples, never the customer.

- **Account types** (Accounts → Edit → Type): **WayTuGo templates** (the example shops) and **WayTuGo samples** (templates
  fitted to prospects), besides Owner and Owner / manager. They're ordinary accounts, so a template is edited as any menu is.
- **Copy to an account…** (Menus, 1Point only; `netlify/functions/shops.mjs`, `supabase/36-templates.sql` `shop_copy`):
  copies a menu with its lists and items, **every board on it** (published as they are now, each with its own new
  phone-menu code; one never published comes as a draft), each board's look, and **the pictures they use**, as the
  account's own files (a key the account already has gets `-2`, and the copy's lists and boards follow it). Into an
  existing account or a new one made in the same dialog, optionally with a new building (name, address, weather location,
  time zone). Board names default to "<copy's name>: <board's name>". All or nothing: if the database refuses (no room
  for the pictures, say), the copied files and a new account are removed again. The copy shares nothing with the original.
- **Sample links** (a layout's **Sample** tab, 1Point only): `waytugo.com/s/<name>` shows the board's published version to a
  prospect, filling their window, with a **Sample · WayTuGo** mark in the corner; WayTuGo's changes show within a minute;
  its QR code opens the board's phone menu. Each link has a building (its name, address and clock), a length of **30,
  60 or 90 days** from when it's set (changeable; an ended link can be opened again), and **Turn off**, which ends it at
  once. Opens are counted (the page's first load). The name is chosen or random (`demo-` and six letters). Pages:
  `/s/<name>` (a small page framing `board.html?sample=<name>` by full address, so it works on waytugo.com) and
  `/api/sample?code=` (`netlify/functions/sample.mjs`; 404 for no such link, 410 once ended). A board on no screen
  takes its building from its newest open sample link (`menu_page`), so its phone menu names the prospect's shop.
- **A sample's phone menu ends with it** (T0b, Scot: the QR code still opened after Turn off; `supabase/37-sample-menus.sql`):
  a board in a WayTuGo samples account has a phone menu (its QR code, and See the board) only while one of its sample
  links is open; once the last is turned off or past its date, the QR code says the link isn't active, and opening a
  link again brings it back. Boards in every other account (customers', WayTuGo templates) are unchanged.
- **waytugo.com forwards `/s/*` here**, as it does `/d/*` and `/m/*`: in that site's `_redirects`,
  `/s/*  https://1pdirectory.netlify.app/s/:splat  200!`.

### T1 (DP-13): the coffee-shop template

- **Two boards on one menu**, for an invented shop (Daybreak Coffee Co.), priced like a Birmingham-area specialty
  coffee shop: `layouts/template-coffee-55.json` (55" landscape counter board: featured pictures, espresso bar with
  12 oz · 16 oz prices, brewed & iced, bakery & breakfast, Make it yours add-ons, the QR code, hours, an announcement,
  the clock and weather, and a seasonal box that swaps with Take some home by the board's **Show the seasonal menu**
  tick box) and `layouts/template-coffee-32.json` (32" portrait menu board: its own Today's specials (room 6) and chalk
  note, both with dates and times, beside the counter board's lists; Chalkboard look with the wooden frame by default).
  Both draw clean in House and Chalkboard. Pictures: seven free Unsplash photos, listed with their keys in
  `layouts/template-coffee-pictures.md`.
- **The phone menu's See the board** (`board.html?menu=`) now takes the board away and says "This menu link isn't
  active." when its menu stops answering (a sample whose links are all off, T0b), as the sample page does; any other
  failure still keeps what's drawn. A board that comes back draws again.

### T1b (DP-13): the shop's brand

Scot (2026-10-30): for now 1Point holds brand setup: the customer provides it on request, 1Point sets it up and sends
the final design for the customer's approval.

- **A brand per shop, kept with its menu** (`content.brand`; `supabase/38-brand.sql`, `public/menu-format.mjs`
  `brandProblem`): the **shop's name**, a **logo picture** from the account, **five colours** (background, text,
  accent, dark panel, highlight; like `#3b2620`) and **two fonts** (headings and body, WayTuGo's fonts only). Anything
  left out keeps the template's own.
- **Drawn everywhere the menu is** (`public/layout-format.mjs` `applyBrand`, before the look): every board on the
  menu, the phone menu and sample links. The name replaces the template's on every logo block (a name without a logo
  picture takes the template's picture away); the colours bring readable text on the accent, panel and highlight
  (cream on espresso when it reads well), a quieter text and lines to match; the fonts replace the template's. The
  Chalkboard look keeps its slate and chalk lettering, with the brand's name and logo.
- **Only 1Point changes it:** the menu editor's **Brand** panel (1Point only; colour pickers, font lists, the logo
  from the account's pictures, the name; a warning when text would be hard to read) with the live preview; anyone
  else's save or Restore keeps the brand as it is (the database's own rule). Changes show in History ("Brand: …").
- **Copying a shop** (T0) copies the brand, and the dialog's **Name on the boards** (default: the copy's name) puts
  the prospect's name on every board straight away.

### T1c (DP-13): publishing and lists that seemed to go nowhere

Scot (2026-11-02): on the O'Henry's sample, a new Bottom line saved in the menu editor but the board kept the old one.
The coffee boards had been published before Make lists linked them to their lists, and Publish had stopped at its
guardrail warnings with only a note at the foot of the page.

- **Publish says so at once:** with warnings, a pop-up lists them ("Not published yet: 6 warnings") with **Publish
  anyway**; with problems, a pop-up says nothing was published and lists them.
- **The size guardrail:** a picture with no words on it (no caption, line or price, and not on a list) isn't measured
  (it has no text), and the sizes show one decimal ("about 12.6 mm; at least 12.9 mm"), not "13 mm; at least 13 mm".
- **The menu editor:** a list that no published board shows says "Not on a board yet" (saving it changes only the
  phone menu; WayTuGo publishes the board); coming back to the tab after a board on the menu was published offers
  **Reload to see it**.
- **The layout's Menu tab:** "On this board" says **In the draft only: Publish to show it** for a list the draft shows
  but the published version doesn't.
- **Menu changes never need a Publish:** once a board is published on its lists, Save in the menu editor is all it takes.

### T1d (DP-13): a board's sizes; the QR code without a box

Scot (2026-11-02): the QR code sized for the screen (on a 55" it can take less of the board than on a 32" and still read
on a phone), the logo or shop's name sized to its spot, and the QR code open on the background with its line under it.

- **Sizes, per board, 1Point only** (the menu editor's **Board look** panel, under "WayTuGo only: sizes for this
  board"; kept with the board's look in `content.boards[<id>].sizes`; `supabase/39-board-sizes.sql`):
  **QR code** Fills its spot (as before), **Small** (7 cm), **Medium** (10 cm) or **Large** (13 cm) on the glass,
  worked out from the screen's own size in inches (Screen settings), else the layout's, and never past its spot
  (`layout-format.mjs` `qrSide`); **Logo** 60% to 100% of its spot (a picture scaled from the side it's aligned to, a
  name in smaller lettering). Anyone else's save, Restore or "Back to WayTuGo's design" keeps them; History says
  "Board look (…): QR code … → Small".
- **Text sizes, per board, 1Point only** (T1e, Scot: "I'll need the ability to change Headings and Body text font
  size", per board; `supabase/40-text-sizes.sql`): **Headings** and **Body text** 80% to 130% in steps of 10, in the
  same "WayTuGo only: sizes for this board" part of the Board look. The body share scales a block's text; headings
  (lists' headings, a text block's or caption's title, "Open now") take the headings' share whatever the body's
  (`board.css` `--head-k`, `--body-k`); the logo, clock, weather, QR line and price badges keep their own. Text still
  shrinks to fit its box, and the preview marks a box that no longer fits. History: "Board look (…): headings 100% → 120%".
- **A picture's caption fits its box** (T1e, Scot: "A seasonal latte" in Playfair Display ran to the box's right edge):
  a caption sits over its picture, outside the block's flow, so the fitting now measures it too (a word too long for
  the caption box, or a caption taller or wider than the picture) and shrinks the block's text until it fits inside
  the caption's padding (`board.js` `fits`).
- **The QR code without a box** (the coffee templates): `"style": { "align": "center", "size": "m" }` on the `qr`
  block: the code's own white square (phones need it) straight on the background, "Scan for the menu" under it in the
  board's text colour.
- **The QR code drawn on the board, per board, 1Point only** (T1f, Scot on the chalkboard's white square: "Inverting
  the code may be the way to go. We can try it for layout purposes and test it later before launch";
  `supabase/41-qr-on-board.sql`): **QR drawn** in the sizes part of the Board look: **On a white square** (as before;
  every phone reads it) or **On the board**, the code in the board's own lettering colour with no square (light on a
  chalkboard, dark on a light board; `screen-core.js` `svgQR(url, ink)`). Light on dark is an inverted code: newer
  iPhones and most Android cameras read it, some older phones and scanner apps don't, so test it with several phones
  before a board goes live with it. History: "Board look (…): QR code on a white square → drawn on the board".
- **Chalkboard titles keep their tall letters** (T1f, Scot: the header chopped off): the chalk grain is a mask, and a
  mask shows only the lettering's own box, so a script's tall letters and tails past a tight line were cut (the
  logo's line was 0.95). On the chalkboard the logo and headings get lines of 1.3 (`board.css`); text still fits its box
  (Donut Joe's chalk note fits at a little smaller). **T1f2** (Scot: the tails below the line still cut, "Daybreak",
  "Slow-Steeped", "Good coffee"): a script's tails reach past even that line, so the chalkboard's logo and a text block's
  title get 0.2em of room below inside the masked box; a caption's lines clip only side to side (`overflow-x: clip`),
  so "Steeped"'s p keeps its tail in any look.

### T2 (DP-13): the Italian-American template, The Filling Station sample, specials through the day

- **Hwy 31 Pizza Café & Bar** (invented; Scot's name): `layouts/template-italian-55.json` (55" landscape menu board:
  the name, six featured pictures, hours, Specialty pizzas with "14″ · slice" prices (room 10), Starters (8), Pasta "with
  salad & bread" (9), Burgers & subs "with fries" (7), **Today's specials**, the QR code, the bottom line, clock, weather)
  and `layouts/template-italian-32.json` (32" portrait specials board on the same menu: the name, the featured pictures,
  Today's specials, a chalk note, **What's on** (three event pictures taking turns), Save room (desserts), hours, QR).
  Playfair Display and Instrument Sans on cream, tomato red, basil green and mustard; House or Chalkboard (the 32"
  board's default, framed). Pictures: nine Unsplash photos, `layouts/template-italian-pictures.md`.
- **The Filling Station Gardendale sample** (for Scot's pitch to the owner; WayTuGo Samples only):
  `layouts/the-filling-station-55.json` and `the-filling-station-32.json`, the same boards with their own menu, prices,
  hours, slogan, logo (a white one for the Chalkboard look), red `#9e262f` and green `#016e5d` on white, Alfa Slab One
  headings, their photos and their three event flyers (shown whole, no captions over them). Pictures and their keys:
  `layouts/the-filling-station-pictures.md` (one stock pizza; they have no pizza photo of their own).
- **Today's specials changes itself through the day and week:** a list with `"schedule": true` whose items each say
  `"when"` (days and times). Make lists now keeps each item's days and times on the list's entries (`menu-format.mjs`
  `extractMenu`; a layout item may say `"when"`, checked like a block's), so the specials arrive scheduled: lunch Mon–Fri
  11–3, happy hour Mon–Fri 3–6, a night's special Monday to Thursday from 5, live music, late-night offers, weekend
  nachos. The menu editor changes them like any scheduled entry.
- **Room for the specials that are on, not the whole list:** a board keeps a list's empty room so the text stays one
  size (E2a). For a scheduled list whose entries have days or times of their own, the board now keeps room for the
  most entries that are ever on together in a week (`menu-format.mjs` `peakRoom`: 3 for both specials lists), never more
  than the list's room. A list whose entries only have dates (Donut Joe's seasons), or none, keeps its whole room as
  before.
- **A rotator with no captions:** `"captions": false` on a `rotator` block, for pictures that carry their own words (a
  shop's flyers); each entry's name stays as the picture's description.

### M1 (DP-13): the menu editor on a phone

Scot: "optimize the console editing for mobile use". The menu editor (`menu-edit.html`) is what a shop uses day to day
(Sold out, tonight's price), often from a phone behind the counter. On a screen 720 px wide or narrower, or a phone held
sideways (500 px or less tall, up to 950 px wide), `menu-edit.js` sets `body.phone` and:
- **each list folds** to its name, its count and a one-line summary ("8 items · 1 sold out", "11 items · 2 on now",
  the bottom line's words); a tap opens it. The Brand and Board look panels fold too. A list that no longer fits opens
  by itself so its message shows. Folding works on a read-only menu too;
- **an item is one line:** its name and price, a **Sold out today** switch (red when on), its On now / Not on right now
  label on a scheduled list, and **More**, which opens the rest (description, picture, tags, link, When, Hide, Up, Down,
  Remove);
- **boxes take 16 px text** (so an iPhone doesn't zoom in on each tap) and buttons, switches and day circles are at
  least 44 px;
- **Undo, See the board and Save** sit in a bar at the foot of the screen, with the saved line over them;
- **See the board** shows the preview full screen (the board picker and Close above it), sized to the phone upright or
  sideways; Close comes back to the same place.

Wider screens draw exactly as before (no folds, the old item rows, no bottom bar). The console's other pages (M2) and
the directory editor (M3) are next.

### M1b (DP-13): Sold out and Hide on a tap; Save in the background; boards every 30 seconds

Scot, behind the counter: "I sell out of baked ziti ... I need it off the board and I don't need to wait for the save
... does the save keep going?" Prices and names still take Save (Scot: they "need a 'Yes, I meant to do that' that save
implies and the audit trail").
- **Sold out today and Hide save on the tap** (on any screen): `supabase/42-quick-switch.sql` `menu_switch(menu, list,
  entry, 'sold' | 'hidden', on, today)` changes just that item in the menu as WayTuGo has it now, then saves through
  `menu_write` (the same rules: who may edit, customer editing on, the menu's checks, the brand and sizes kept; a new
  revision, so History shows who did it). Taps go one after another in the order made; a tap on one phone never undoes
  another's. An item not saved yet goes with Save, as before.
- **Save runs in the background:** the editor stays usable while it checks the boards and saves; what's typed meanwhile
  stays as Unsaved changes (before M1b it was wiped when the save finished). A Save keeps every item's Sold out and Hide
  that it didn't change itself, from this phone's taps or another's; if someone saved meanwhile and all they changed was
  Sold out or Hide, the Save folds that in and goes again rather than refusing. The line in the bar says Saving…,
  Saved 12:41, or "Not saved yet: no connection. Trying again…" (every 5 seconds, and when the connection comes back).
- **A page closed meanwhile:** every request goes with `keepalive` (`auth.js`), so one already sent finishes. Taps not yet
  confirmed are kept on the phone (`localStorage`, `waytugo-menu-pending:<menu>`) and sent the next time the menu opens
  ("1 change didn't save before the page closed: sending it now"); a Save that hadn't gone out comes back as Unsaved
  changes to check and Save again.
- **Boards check every 30 seconds** (`board.js`; Scot: "Let's go with 30 seconds"), so a change reaches them within half
  a minute. Directories stay at a minute. Each check is one database call (about double a board's checking cost).

### O1 (DP-13): an Orientation change shows at once, the flip included

Scot, on the bench Pi: landscape to portrait showed at once but a flip didn't, until he remembered the reboot. A change
of shape always showed at once (the page turns itself while the Pi's output is the other shape); a flip keeps the shape,
so nothing changed until the Pi's next start turned its output.
- **The kiosk says how it turned the output** at this start: it opens the page with `&turned=<0|90|180|270>`
  (`setup-kiosk.sh`, `PAGE_URL`; a fixed `--url` with no `?` gets `?turned=`). A Pi takes it with **Update Pi** (or a card
  from a newly prepared master); until then it behaves as before.
- **The page turns by the difference** (`screen-core.js` `rotation`): Pi turn T is page turn 360 − T, so the page's turn
  is (turned − wanted) mod 360, with 180 now drawn too. A flip shows within a minute; and a Pi started as Portrait
  (turned the other way) and switched to Landscape turns the right way (before, it came out upside down until the
  restart). Without `turned`, as before.
- **The console offers the reboot:** saving a changed Orientation on a screen whose Pi has enrolled asks "Reboot … Pi now
  so it keeps this turn from now on?" and sends Reboot Pi (1Point; the Pi panel's Reboot as before). The Orientation help
  says the screen turns within a minute and the Pi keeps it from its next start.

### G1 (DP-13): the Gibbs Garden Center sample, two "You are here" maps, Poppins

For Scot's quote to Gibbs Garden Center (Hanceville): a directory board that stands on a rolling stand and moves between
spots, and a second board in the gift shop by checkout. WayTuGo Samples only.
- **`layouts/gibbs-garden-55.json`**, 55" landscape at 4 m: their name, eight department photos taking turns, a
  **"You are here" map and its directions** (nine destinations with arrows), **In season now**, hours (Mon–Sat 7:30–5,
  closed Sundays), clock, weather, "Happiness Grows Here!" with their phone, the QR code. Their green, pink and clay;
  Poppins headings (their website and the wordmark on their bags), Instrument Sans text.
- **Where the stand is, from the menu editor:** the layout's option **"This board is at the Pottery House"** (Board look
  tick box) switches the map and the directions together: off is the front entrance, on is the Pottery House. The two
  maps (`img:gibbs-map-entrance`, `img:gibbs-map-pottery`) and both sets of directions are **believable placeholders**,
  marked "Sample map for demonstration"; real maps are drawn if Gibbs signs.
- **In season now takes turns by date**: four blocks (fall, winter, spring, summer, September 2026 to August 2027), each
  with block `when.dates`, one shown at a time.
- **`layouts/gibbs-garden-32.json`**, 32" portrait gift shop board on the same menu: the name, six gift shop photos,
  **In the Gift Shop** (two columns, names only), **Coming up** (three placeholder events, each shown from Nov. 1 until
  its day), the wayfinding board's hours, the QR code.
- **Pictures:** 15, keyed, `layouts/gibbs-garden-pictures.md` (their own photos from gibbsgardencenter.com, plus the two
  sample maps). Their logo file is the open item: the GGC monogram on their bags, to ask them for.
- **Poppins** joins the board fonts (`public/fonts/Poppins-SemiBold.ttf`, `Poppins-Bold.ttf`, OFL) and the Brand panel's
  fonts (`menu-format.mjs` `BRAND_FONTS`); `supabase/43-poppins.sql` lets a saved brand say Poppins
  (`menu_brand_problem`, 38's with one more font), checked by `check-poppins.sql`.

### G1b (DP-13): the menu editor follows the board in Preview; Gibbs in their flyers' style

Scot: "having the controls for two layouts on the same board" was confusing; "When the change is made from one board to
another on preview, the controls should follow the choice."
- **The editor shows the board picked in Preview** (`menu-edit.js` `boardLists`, `drawLists`): that board's Board look
  only, and its lists in the order they sit on it (`readingOrder`). A list both boards show (Hours) is under each.
- **Not showing now:** the picked board's lists that aren't on it right now fold into one group (`.me-later`), each with
  why: an option's other arrangement ('Shows when "This board is at the Pottery House" is ticked (Board look)'; the
  label's bracketed note left off), a block outside its dates or times (`blockShows`, `describeWhen`), or switched off.
  Ticking the option moves the lists at once.
- **The other boards' lists** are one line per board ("On Gibbs Garden Center · Gift shop 32: …") with **Show that
  board**, which turns the preview and the lists to it. A list no board shows (T1c's note) and a list that doesn't fit
  (on any board) are always drawn. Save still saves the whole menu and checks every board.
- **Gibbs, from their flyer** (Scot: "their flyer designer does a good job"): Alfa Slab One headings, Lora text, dark
  green `#2f4a2c` panels, a gold `#c9a33a` band, cream `#f4efe1`; the logo `img:gibbs-logo` is their GGC monogram (from
  Scot) with its white taken out and the name beside it in grey, as their flyers set it. Poppins stays a board font
  (unused by Gibbs now).

### G1c (DP-13): a picture's list has room for its description; re-pasting a board onto its menu

- **Found by Scot:** after re-pasting the Gibbs wayfinding board (G1b's steps said Check, Preview, Publish), its blocks
  wrote their own content again, so the editor marked every list "Not on a board yet". Re-pasting a board needs **Check →
  Make these lists** (the offer's "use it": the blocks point at the lists already on the menu) before Publish. Trying
  the Menu tab's Add lists instead, with the two maps ticked, was refused: "The name is 46 characters; this list has room
  for 40" (a lone photo's list had a fixed 40, below its own description). **Fixed:** `extractMenu` sizes a photo's
  list name like the other kinds (`capFor`, at least 40, a third over the longest). Test in G1's.

### L2 (DP-13): the logo block: the picture, the name or both

Scot: "a block where I could include or exclude either [the logo or the text] and they would orient to the left or the
right or if I wanted to use one or the other I could justify center, right, left."
- **In the layout** (`layout-format.mjs` `TYPES.logo`): `"show": "picture" | "name" | "both"` (default: the picture if
  there is one, else the name), `"place": "right" | "left" | "below"` (where the name sits with both), `"tone": "ink" |
  "muted" | "accent"` (the name's colour). The block's `style.align` puts the whole of it left, centre or right, and
  `style.font` picks the heading, body or accent font for the name. A picture that isn't there gives the name; no name
  gives the picture alone.
- **Per board, 1Point's** (menu editor → Board look → the WayTuGo-only sizes): **Logo shows**, **With both** and **Logo
  sits**, each "As designed (…)" or a choice. Kept as the board's `sizes.logoShow`, `logoPlace`, `logoAlign`
  (`boardChoice`, applied by `applyLook`), checked by `menu-format.mjs` `boardProblem` and `supabase/44-logo-block.sql`
  (41's `menu_board_problem` with three parts more; `check-logo-block.sql`), written in History. The logo's size (T1d)
  scales the picture and name together.
- **Drawn** (`board.js` `logo`, `logoShow`; `board.css` `.logo-lock`): with both, the picture as tall as the spot (about
  60% of it with the name below), at most 45% of its width beside the name; the name fits the rest, shrinking like any
  text. The Brand panel's name and logo fill the same block; the Chalkboard's light logo too.
- **Gibbs** now use it: their monogram (`img:gibbs-monogram`, the white taken out) with "Gibbs Garden Center" as live
  text beside it, in Instrument Sans (the theme's accent font) and the muted grey, as on their flyers. `gibbs-logo` (the
  baked-in lockup) is no longer used by the layouts.

### L2b (DP-13): the logo's name: font, size, one line or wrapping, weight

Scot: "Font control of the logo would be good, and sizing. For instance this name stacks no matter the font."
- **Per board, 1Point's** (Board look's WayTuGo-only sizes, under the L2 rows): **Name's font** (any of WayTuGo's
  fonts; as designed, the font of the block's `style.font` role), **Name's size** (60–140%, the name only; the Logo % still
  scales picture and name together), **Name's lines** (One line, shrinking to fit; or Wraps), **Name's weight** (Regular
  or Bold). Kept as `sizes.logoFont`, `logoSize`, `logoLine`, `logoWeight`; checked by `boardProblem` and
  `supabase/45-logo-name.sql` (44's `menu_board_problem` with four parts more; `check-logo-name.sql`); written in History.
- **In the layout:** the logo block's `"line": "one" | "wrap"` and `"weight": "regular" | "bold"`. The board loads a
  chosen font with the layout's own (`board.js` `addFonts`). Gibbs's wayfinding board now sets `"line": "one"`.

### L1 (DP-13): boards that turn: one layout, both shapes

Scot: "the way that the directories reorient between landscape and portrait? What would be the possibility of doing the
same with the menu boards... and all boards for that matter." A directory reflows by code; a board is a hand-placed
grid, so it turns by a second, hand-placed arrangement.
- **In the layout:** `"turned": { "grid": { … }, "viewing": { … }, "blocks": { "<id>": { "at": { … }, "style": { … },
  "columns": 2 }, "<id>": "hide" } }`, the other shape. Same blocks, lists, pictures, looks and options; each block is
  placed again (with style changes, and an items block's columns) or hidden there. Every block must be named, so nothing
  goes missing unsaid. `checkLayout` checks it as a layout of its own (`checkTurned`: its errors under "turned
  (portrait): …", its guardrails "In portrait: …" for its own screen and distance); `arrange(doc, shape)` gives the
  layout in a shape (null when it has none), `shapesOf(doc)`.
- **On a screen:** the screen's **Orientation** picks the shape (`board.js` `wantedShape`): Portrait (either way round)
  the portrait arrangement, Landscape the landscape one; **Automatic** the window's shape, drawn again when the window
  turns (a phone on a sample link or See the board). A layout without `turned` is as before. O1's instant turn and Reboot
  offer apply: changing Orientation shows within a minute.
- **The database** (`supabase/46-turning-boards.sql`): a screen may show a layout of the other shape when its published
  version turns (29's `guard_screen_layout`, one condition more); a new version, published or rolled back, can't drop
  `turned` while a screen shows it that way (29's `guard_layout_update`). `check-turning-boards.sql`.
- **The console:** a layout that turns gets **as Landscape / Portrait** beside Preview; **Preview** and **Publish** draw
  both shapes for the overflow check (each overflow named with its shape). The screen dialog's hint says a layout that
  turns suits either Orientation. **The menu editor:** a board that turns gets **Landscape / Portrait** beside the board
  picker; the fit check runs on both shapes ("Doesn't fit on Gibbs … (portrait)").
- **Gibbs:** the wayfinding board turns: in portrait (55" at 3 m, 12 × 24) the logo across the top, the map, the
  directions in two columns, the department photos (smaller captions) beside In season now, then hours, clock and
  weather, and the QR code; the slogan is hidden.

### L1b (DP-13): Gibbs in portrait, rearranged; a photo's own picture per shape; centred lists

Scot, on the portrait board: "The gallery shows prominently on landscape and on the bottom in portrait. Let's move the
map and directions down bottom, center Where to Find it and increase the map size ... Make the map rectangle. It fits
the customer site layout better. Leave the bottom items where they are."
- **Gibbs portrait** (`turned`): the logo; the department photos (w8 h7) beside In season now (w4); the map, full width
  (h8); Where to find it centred in three columns, smaller text (size s); hours, clock, weather and the QR code where
  they were.
- **Wide maps:** `img:gibbs-map-entrance-wide`, `img:gibbs-map-pottery-wide` (1760 × 1100, the grounds laid out wide; still
  "Sample map for demonstration"). The landscape board keeps its tall maps, redrawn with the porch label centred (Scot)
  under new keys, `img:gibbs-map-entrance-tall` and `img:gibbs-map-pottery-tall` (a picture's key is fixed: an upload of the
  same name would become "-2").
- **A photo's picture per shape:** a turned block may say `"image"` (photos only), so a wide spot shows a wide picture
  (`checkTurned`, `arrange`).
- **Centred lists:** an items block aligned centre (or right) now centres its heading and each name with its price
  (`board.js` `align-center` / `align-right` on the block; `board.css`); before, only the lines under the names moved.

### D1 (DP-14): Light and Dark, a look by the time of day, the building's location in the menu editor, The Meet Market

Scot (2026-11-06): "The idea at one point was to go with a light and dark choice ... I like dark for the default"; "The
dark and light menus should be able to be scheduled as well"; "Sunset option is great, and it needs to be a tick box
that overrides scheduling. Every day for now"; "This needs to be a set it and forget it"; and, on the directory editor's
weather location and time zone, "If this isn't in the code for the menu style boards it needs to be added."
- **Light and Dark** (`layout-format.mjs`): two looks a layout can offer, each with its own palette and fonts in
  `theme.palettes` (`{ "dark": { "palette": { … }, "fonts": { … } }, "light": { … } }`); `theme.looks` lists them
  (`["dark", "light"]`) and `theme.look` is the default. A layout offering them has no House; Chalkboard goes with
  either. Each look is checked for reading (warnings say "In Light: …"). Boards on House or Chalkboard are unchanged.
- **The brand on Light and Dark:** its fonts, accent, dark panel and highlight go on both; its background and text go on
  the look they suit (a light background on Light, a dark one on Dark; text alone by its own shade).
- **A look by the time of day** (the menu editor's Board look → **By time of day**): a day look from one time and an
  evening look from another, every day, by the building's clock; **Change at sunrise and sunset instead** (a tick box)
  overrides the two times with the building's sunrise and sunset, worked out each day from the building's location
  (`sunTimes`, the almanac method, to a minute or two). Kept with the menu as the board's `"when": { "day", "evening",
  "dayAt", "eveningAt", "sun" }` (customer's, like the look; `47-light-dark.sql`). The board changes look at the time
  without reloading; the phone menu shows the look of the moment. A building with no location uses the times.
- **Nothing about a place is in a layout:** the location and time zone are the building's (`properties.lat`, `lon`,
  `timezone`), the same record the directory editor, the console's Buildings and the weather use; each screen uses its
  own building (`/api/screen` sends `place` beside `timezone`).
- **The building's location and time zone in the menu editor:** a **Location and time zone** panel (shared by the
  board's building: the building of a screen showing it, else the account's first), with latitude, longitude and time
  zone and its own **Save location and time zone**, saved straight to the building as the directory editor does.
- **The Meet Market** (invented; Scot's name), the burger-joint template: a downtown keto burger bar.
  `layouts/template-burger-55.json` (55" landscape counter board that **turns to portrait**: featured pictures, hours with
  happy hour, burgers (room 9), off the bun (6), starters & sides with the fried cheese chips and four keto dips (9),
  Have it your way, shakes & drinks (5), Trivia Tuesday, QR) and `layouts/template-burger-32.json` (32" portrait board on
  the same menu: its own Today's specials by day and time, room 4). Dark by default (charcoal, amber and brick, Bebas Neue
  and Poppins), Light offered (cream, butcher red, Alfa Slab One and Instrument Sans). Pictures: six Unsplash photos,
  `layouts/template-burger-pictures.md`.
- Display **2.23.0** (screens reload themselves). No Pi change.

### V1 (DP-14): "See Your WayTuGo in Action", the viewer waytugo.com embeds

Scot (2026-11-10): the configurator first for the directory (the first ads are aimed at it), built here and handed to
the waytugo.com site builder; "I would want to know that they've been there and created something ... in advance of
knowing if that interest is leading to sales" (each visit's choices kept, in place of screenshots); the inquiry goes
through waytugo.com's own inquiry form.
- **The viewer** (`public/viewer.html`, `viewer.js`, `viewer.css`; public, no sign-in, no cookies): Building directory
  or Touch directory, the building's name and subtitle, about how many tenants (4 to 60), landscape or portrait, and
  extras (weather, contacts, Directory to Go QR, places nearby). The preview is the **real directory screen**
  (`index.html?preview=1`) drawn from invented content (`public/viewer-sample.mjs`: 60 invented businesses shuffled by
  the building's name, suites by floor, sample contacts, "demonstration content" on the bottom line and a Sample label
  above the screen). The touch directory can be tapped. On a phone the preview comes first.
- **Embedded on waytugo.com** in an iframe (`/waytugo-viewer`); framed only by waytugo.com, 1pointusa.com and Netlify
  preview addresses (`netlify.toml`, frame-ancestors). Messages to the embedding page (only to those sites):
  `{ source: "waytugo-viewer", type: "height" | "event" | "quote" }`; events `viewer_start`, `viewer_type_selected`,
  `viewer_preview_shown`, `viewer_quote_started` (for the site's tag, as information, not conversions); the quote
  carries the visit's code, a one-line summary and the choices for the site's inquiry form. The page answers
  `{ source: "waytugo-site", type: "quote-sent", visit }` when its form is sent. On its own (not embedded), Request a
  Quote shows 1Point's phone and email with the configuration's code.
- **Each visit kept without a name** (`/api/viewer`, `netlify/functions/viewer.mjs` → `viewer_record`,
  `supabase/48-viewer.sql`, table `viewer_visits`): from its first change, a few seconds after the last and when the
  page is left; the choices, seconds looked at, how many changes, the page and utm_ words from the address, and the
  quote (started or sent). No IP address, cookie or device detail. Limits: 120 new visits a minute and 5,000 a day,
  updates within a day, visits older than 400 days removed. Only the site writes (service key); only 1Point reads and
  removes.
- **The console's Viewer tab** (1Point only; `public/console-viewer.js`): the visits, newest first, with a summary
  line; **View** redraws one exactly (same choices, same invented tenants); **Remove** for test visits.
- Display **2.23.1**: a preview (`index.html?preview=1`) no longer fetches a screen first (it used to leave
  "Showing saved information. Reconnecting…" on the bottom line). No Pi change.
- **V1b** (Scot, 2026-11-10: "the default for the directory should be landscape, and there should be a news
  placeholder so when they turn it on they can see the space it takes. Same for places"): the viewer starts as a
  landscape building directory with **10 tenants** every time (`form.reset()`; browsers had brought back a reload's
  choices); a **News headlines** extra with six plainly-labelled sample headlines ("Sample headline: …", source
  "Sample news"), never the live feed (`49-viewer-news.sql` lets a kept visit say `news`); news and places take turns
  in the information box. **In the viewer only** (Scot: "Viewer keeps it"), a ticked News or Places keeps its box,
  fitting the names beside it (smaller, or in two columns) up to about 30 tenants; a real screen still gives the box
  up when the names would be clearly bigger without it, or don't fit beside it. Display **2.23.2**: a preview takes
  sample headlines (`news.items`) and `keepInfo`; its box starts turning as soon as its data arrives (a screen's starts
  with its news); a preview never schedules the 30-second reload a screen with no data does.
- **V1c** (Scot: "add a few employees per tenant so the touch doesn't just show the same thing as the company line";
  "Part of what makes the directory come alive is the news story or events with images"): on the touch directory each
  invented tenant has 2 to 4 invented people (names, titles, 555 numbers, `.example` addresses), the same every time
  for the same choices; the sample stories are silly on purpose ("Docs Find Donuts Boost Metabolism", "Monkey Runs
  Amok in Banana Factory" and four more) with pictures; Places and promotions adds an **Events** list ("Monster Trikes
  at Crambone Arena", a chili cook-off, a dog day) before Nearby. The nine pictures are Scot's, cropped to the picture
  alone, in `public/viewer-pics/` (`PICS` in viewer-sample.mjs lists them; a story without one shows as text).

- **V2** (Scot, 2026-11-12/13): the slider runs **4 to 20** (larger lists on request); a row per tenant with the sample's
  name and suite as placeholders, which the visitor can type over (kept with the visit as `rows`; **Back to the
  samples**); the samples are the same whatever the name or slider, so a row never changes under the visitor; **Dark
  or Light** (noted: a real screen can follow sunrise and sunset); a **logo** and **building photo**, each a placeholder
  (`viewer-pics/your-logo.png`, `viewer-pics/building.jpg`, the Gardendale Civic Center from Scot) or the visitor's own,
  shrunk in their browser and shown only there (the visit keeps only `"own"`; the console's View shows the
  placeholder). Choices version 2 (`viewer-sample.mjs`; `supabase/51-viewer-v2.sql`); version 1 visits redraw as before.

- **V3** (Scot's brief, 2026-11-13, "Optional Industry Selection & Sample Content Personalization"): an optional
  **location type** dropdown, third in step 2 "Add your building" (after the name and subtitle; Scot moved it there from below the extras). Office, medical, government,
  hospitality, retail, education and restaurant (a food hall's counters until the menu board joins the viewer) each
  have 20 sample tenants and suites, a name shown while none is typed, and building contacts (`TYPES`, `typeSamples` in
  viewer-sample.mjs); Other, Just Exploring and none keep the defaults. Only placeholders change: anything typed stays.
  Kept as `type` (`supabase/52-viewer-type.sql`). Console: a Location type column ("Not specified"), By location type
  and By ad source tables (visits, engaged = 30 s and 3 changes, average time, quotes), and **Download CSV** (cells
  that start with = + - @ are quoted so a spreadsheet won't run them).

- **V4c** (Scot): on the viewer's menu board, the QR code opens the quote form on waytugo.com (`https://waytugo.com/waytugo-viewer#quote-form`) with the line "Scan to ask for a quote", in place of the template's own phone menu. The template itself is unchanged.
- **V4b**: one dropdown, **Sample menu board to start from**, of every template board by its own name, A to Z (size and shape after it unless the name says the size), since several template shops share one menu; an empty list says so. The account must be of type **WayTuGo templates** (Accounts → Edit → Type).
- **V4** (Scot, 2026-11-13): **Menu board** is a third display. Step 2 becomes "Add your restaurant": **Sample menu to
  start from** (the shops in WayTuGo Templates accounts, read live from `/api/viewer-boards`; never WayTuGo Samples,
  never unpublished boards), **Board** (each published board with its size and shape), the restaurant's name, the
  location type, **Menu items and prices** (the board's main list's first items as samples, 8 at most), Screen only for a
  board that turns, and the looks that board offers. Step 3 is the logo (placeholder or their own; unticked keeps the
  template's). The preview is the real board page (`board.html?preview=1`, no overflow marks for `viewer` answers)
  drawn from the template board with the visitor's choices laid over it in their browser (`viewer-sample.mjs`
  `menuDraft`, `mainList`, `menuRows`), in an invented Birmingham building (`netlify/functions/viewer-boards.mjs`).
  Kept as `kind: "menu"`, `board`, `items` (`supabase/53-viewer-menu.sql`: `viewer_boards`, `viewer_board`, the rules).
  The console names the board and View redraws it; the CSV adds `menu_board` and `items_typed_in`. Display 2.24.1.

- **V5** (DP-15, Scot's brief "Full-Screen Preview, Save/Share & Engagement Tracking", 2026-11-16):
  - **See My Directory** / **See My Menu Board** under the preview: the screen whole, as large as the visitor's screen
    allows, with **Request a Quote** and **Save / Share** along the bottom and **Back to Viewer** at the top (Esc too).
    The screen is the preview itself moved over a dark background (nothing redrawn; the touch directory still taps).
    On its own the view fills the window; embedded, the browser's own full screen where allowed (the page's iframe
    has `allow="fullscreen"`), otherwise the page is asked to make the frame fill the window
    (`{type:"full", open}`, answered `{source:"waytugo-site", type:"full-ready"}`); before the page has that script,
    the view covers the part of the frame the visitor can see (an IntersectionObserver). Request a Quote closes it
    first; Back to Viewer keeps every choice.
  - **Save / Share** (`public/viewer-snap.mjs`, no outside library): a PNG made in the visitor's browser from the
    real screen page in the preview frame (its styles, fonts and pictures folded into one SVG, drawn at 1920 × 1080 or
    1080 × 1920), framed with "CONCEPT PREVIEW · Sample content · not a photo of an installed display" above and the
    logo and "Preview created with WayTuGo · waytugo.com" below, outside the screen (2048 × 1362 landscape,
    1208 × 2280 portrait). **Download Image** (`waytugo-<building>.png`, `imageName`), **Share…** where the device
    can share a picture (`navigator.canShare`), the text with `waytugo.com/waytugo-viewer?utm_source=viewer_share`;
    on a phone "press and hold the picture" as the fallback (in-app browsers). The visitor's own logo and photo are in
    it as on their screen (Scot: "Agreed"); nothing is uploaded.
  - **Visits from the page's load** (`viewer.html`'s first script, plain enough for any browser): the visit's code and
    counts in the tab's `sessionStorage` (no cookie; a reload carries on the same visit; a new one after 20 hours),
    sent at once with `config: null`; `viewer.js` takes over (`window.__wtg`). Counted events (`VISIT_EVENTS`):
    `viewer_page_loaded`, `viewer_initialized` (sent the moment the first preview is drawn, with `init_ms`),
    `configuration_edited` (once per control the visitor finished changing: the form's `change`, Back to the samples,
    their own picture; not per key), `full_preview_opened`/`_closed`, `directory_image_downloaded`,
    `directory_share_initiated`/`_completed` (the share sheet reports finished or cancelled), `quote_form_opened`,
    `quote_submitted`, `viewer_error` (the code didn't load or run, before it started). A snapshot of the choices each
    time the full view opens. A failed send is retried once, then counted (`failures`). The page hears the new events
    as plain events (the first edit only), the old four names too.
  - **waytugo.com's own page load** (`/api/viewer-page`, `netlify/functions/viewer-page.mjs`, a plain-text beacon from
    the site builder's script; only from WayTuGo's and 1Point's sites): a code the page also gives the viewer as
    `?load=`, so a load with no visit is someone who left before the viewer started.
  - **Device and browser as categories** (Scot: "OK"): phone, tablet or desktop; Facebook, Instagram or other browser
    (`netlify/lib/viewer-device.mjs`, from the User-Agent, which isn't kept). Crawlers and link previews aren't kept.
  - `supabase/54-viewer-events.sql`: `viewer_visits` gains `events`, `snapshots`, `device`, `browser`, `init_ms`,
    `failures`, `page_load` (config may be null); `viewer_page_loads`; `viewer_record` with seven optional inputs
    (the six before V5 unchanged); `viewer_page_record`.
  - **Console**: the funnel (page loads on waytugo.com, visits, started, edited, full screen, saved or shared, quote
    opened, quote sent, with percentages; page loads with no visit; visits where the viewer failed; sends that failed),
    By ad source (with page loads), By device and browser, By location type; columns Device and Did; the list shows
    visits that built something unless **Show page loads too** is ticked; View offers each full-screen snapshot;
    Remove takes its page load too. **Engaged**: 30 seconds and 2 edits (Scot: "Yes"); visits before V5, 30 seconds
    and 3 changes. The CSV adds last_active, device, browser, page_loads, viewer_started, start_ms, edits,
    full_previews, downloads, shares_started, shares_completed, quote_opened, quote_sent, snapshots, send_failures,
    viewer_failed, from_page_load.

- **V5b** (DP-15, 2026-11-17; Scot: Share didn't list his email program, and Request a Quote on the viewer's own
  address reached no form):
  - **Email me a copy** in Save / Share (shown only when 1Point turns it on): the visitor types their address and
    presses Send; the picture (a PNG, or a JPEG over about 3.3 MB) goes to `/api/viewer-email`
    (`netlify/functions/viewer-email.mjs`) once and is emailed as an attachment through the alert emails' mail server
    (the console's Pi setup → Alert emails, or Netlify's `SMTP_*`; Resend too), with the configuration code, a link
    back to the viewer (`utm_source=viewer_email`) and why they got it. Neither the picture nor the address is kept:
    only a one-way fingerprint (SHA-256 with `SETTINGS_KEY`) for two days. Limits (`viewer_email_claim`): a visit kept
    in the last day, 3 a visit, 1 an hour to an address, a daily limit; a failed send gives its claim back
    (`viewer_email_release`); a hidden "website" field traps robots; crawlers refused. Counted as
    `directory_email_sent` ("Emailed" in the console; part of "Saved or shared").
  - **Viewer emails** in the console's Viewer tab (`/api/viewer-email-settings`, 1Point only): on or off, From name,
    From address (empty: the mail server's own), Replies go to, Most emails a day, Send a test copy. Kept in
    `viewer_email_settings` (`supabase/55-viewer-email.sql`), so nothing is edited in Netlify. With Gmail, the From
    address is the Gmail account's own (or a "Send mail as" address set up in it); the console says so.
  - `netlify/lib/smtp.mjs`: optional `replyTo`, a plain-text part and attachments (alert emails unchanged).
  - **On the viewer's own address** (not inside waytugo.com, which has the form): Request a Quote, from the full view
    or the column, brings the code box into view and flashes it: the code, **Request a quote on waytugo.com**
    (`https://waytugo.com/#quote`), and the phone and email.

- **V5c** (DP-15, 2026-11-19; Scot's "Mobile Viewer Usability Corrections": visitors from the ads were doing almost
  nothing; the console showed 43 visits, 15 with a drawn preview, 1 edit):
  - **The first-load race (fixed).** The preview frame's address was in the page, so the screen page could finish
    loading before `viewer.js` (a module, with its imports) was listening for it: the preview stayed blank until the
    visitor changed something, and `viewer_initialized` was never sent. Now the frame starts empty and `viewer.js`
    sets its address once it listens; the screen page also posts `{type:"preview-ready"}` (display.js; the board page
    already posts `layout-ready`); **Loading your preview…** until it's drawn; after 15 s, **The preview didn't load**
    with **Try again** (counted as `viewer_error`). `viewer-snap.mjs` is loaded only when Save / Share opens.
  - **Swipes over the preview (fixed).** The screen pages' touch lock-down (`touch-action: none`, from DP-08 round 13)
    applied in a preview too, so on a phone a swipe that began on the preview didn't scroll the page. In a preview
    (`?preview=1`) `ScreenCore.lockdown()` now only marks `html.is-preview`, and display.css and board.css let it take
    touches normally. Real screens are unchanged. Display **2.24.2**.
  - **The phone layout** (`html.vw-phone`, up to 760 px): the preview a strip (about a third of the screen, touch-free
    so swipes scroll; a tap opens it full screen; nothing to tap until it's drawn), the three displays as one row,
    the building name next, the rest of step 2 under **More options**, steps 3 and 4 opened by their headings
    (keyboard too), and **See My Directory** / **See My Menu Board** in a bar at the bottom of the screen. Embedded,
    the bar follows the bottom of the visitor's screen from the page's `{source:"waytugo-site", type:"viewport", top,
    height}` messages (the V5c site script); without them it stays in the page under the strip. Embedded on a phone,
    the viewer's own heading is hidden (the page has it).
  - **Back:** opening the full view adds a history step (`history.pushState`), so a phone's Back (Android's, the
    Facebook app's, an iPhone swipe) returns to the editor; ✕ and Back to Viewer take the step back out. A **✕** close
    in the full view's top row.
  - Tests: `tests/touch-swipe.mjs` drags a finger with raw touch events (Playwright's gestures don't scroll in headless
    Chromium); browser checks reproduce the race (the viewer's code held back 2 s: blank before, drawn now) and the
    swipe (0 px before, scrolls now).

- **V5d** (DP-15, 2026-11-19; Scot on his phone after V5c: "the bottom swipes independently from the top and the
  bottom content gets buried and unreachable… Sideways is worse"): three places where a swipe on a touch screen
  didn't move the page:
  - **A phone on its side** (800–930 px wide) got the tablet layout: a full-width preview taller than the screen, the
    controls a thin strip under it, the preview taking the swipes. `phoneMQ` is now `(max-width: 760px), (pointer:
    coarse) and (max-height: 520px)`: the phone layout sideways too (the strip half the screen's height, a slimmer
    bar, a smaller heading).
  - **The touch directory's lists** inside the preview scroll on their own and never hand a swipe on to the page (as
    they must on a lobby touch screen). On any touch screen (`html.vw-touch`, `(pointer: coarse)`; a tablet too) the
    editor's preview now takes no touches, with **Tap to see it full screen**; in the full view it's fully touchable.
    A mouse keeps the clickable preview.
  - **The tenant (and item) list** was a 320 px scroll box; on a phone it now grows with the page.

- **V5e** (DP-15, 2026-11-19; from the 30-day CSV: 24 of 43 ad visits gone within about a second, 13 with two page
  loads in the same second): `supabase/56-viewer-seen.sql` adds two events: `viewer_loaded_unseen` (the page loaded
  while hidden or prerendered: `document.visibilityState`/`document.prerendering`, counted by viewer.html's first
  script) and `viewer_seen` (on screen at some point; a later `visibilitychange`/`prerenderingchange` sends it at once).
  A visit with the first and not the second is a **background load**. The console's funnel: Viewer visits, Background
  loads (left out), **Stayed 3 s or more** (`stayed()`: 3 s of visible time, or 3 s between the visit's first and last
  send, or an edit, full screen or quote; visits before V5 count as stayed), then every step counted among the
  stayers, with percentages of them; the same columns in the three tables; "Background load" and "Left under 3 s" in
  the list (with Show page loads too); CSV `seen`, `background_load`, `stayed_3s`.
- **V5f** (DP-15, 2026-11-20; Scot: "The first shot needs to be a complete board ... as true to life as if they're
  walking into a lobby"): the viewer opens on a **complete portrait building directory** (viewer.html's defaults:
  portrait, logo, building photo and news ticked; weather and contacts as before; QR and places off). With no name
  typed and no location type with its own samples, the sample building is **Stonepoint Office Park**
  (`SAMPLE_BUILDING` in viewer-sample.mjs: "100 Stonepoint Parkway", `viewer-pics/stonepoint-logo.png`, Stonepoint
  contacts); a typed name or such a type replaces it, with the "YOUR LOGO" box (`PLACEHOLDER.logo`) for their logo.
  The location types' names are real-sounding. The news and events are **real-life samples** (invented, local, not
  political) with Scot's pictures (`viewer-pics/README.md`), source "Local news · sample"; `office-occupancy.jpg` is
  also the building photo (`PLACEHOLDER.photo`). A menu board keeps its template's logo unless the visitor adds their
  own. "Tap for full screen" is smaller; a portrait preview on a computer takes 70% of the window's height. The full
  view's Request a Quote scrolls to the code box after the history's step back (`history.scrollRestoration` manual).
  Kept visits redraw with the new samples.
- **V5g** (DP-15, 2026-11-20; Scot: "at 10 tenants, the news drops off the board or the tenants hide behind the
  news"): the viewer starts at **8 tenants** (the slider still goes to 20), so the portrait board shows the news whole.
- **V6** (DP-15, 2026-11-23; the Directory Builder hand-off "Save, share, and email a preview"; Scot: 12 months, the
  visitor's own logo and photo saved, `waytugo.com/v/CODE`, a code of its own, an unticked contact box, contacts kept
  12 months): **saved links**. Save / Share's **Get a link to this design** saves the choices and the visitor's own logo
  and photo (as their browser shrank them; made smaller if over about 1.9 MB) through `/api/viewer-saved`
  (`netlify/functions/viewer-saved.mjs`; `supabase/57-viewer-saved.sql` `viewer_save`, `viewer_saved_open`): a code of
  8 letters and digits without look-alikes (`SAVED_RE`), from a cryptographic source, kept 12 months, with the saving
  visit's campaign; the same design saved again by the same visit gets its code back; 10 a visit, 500 a day. **Copy**
  and **Share the link…**. `viewer.html?saved=CODE` (waytugo.com's `/v/:code` redirect, with `utm_source=saved_link`)
  draws the saved design (`applySaved`), with a note, ready to change (not counted as an edit); the visit keeps the code
  in its source (`saved`). An unknown or expired code: the sample, with a note. **Email me a copy** saves a link too
  and puts it in the email; its **unticked** box ("WayTuGo (1Point USA) may contact me about this directory.",
  `CONTACT_WORDING`) keeps the address only when ticked and only once the email has gone (`viewer_contact_add`;
  `viewer_contacts`, 12 months). Request a Quote's summary ends with `· Saved: waytugo.com/v/CODE` when the design shown
  is the one saved. Events: `configuration_saved`, `saved_link_opened`, `saved_link_shared`,
  `directory_email_requested`. Console (Viewer tab): the **Saved a link** step, Saved a link / Link shared / From link /
  Contact OK on the visits, the **Saved links** and **Asked to be contacted** lists (View, Delete), Remove taking a
  visit's links and contacts with it, CSV `links_saved`, `saved_codes`, `links_shared`, `emails_requested`,
  `opened_from_link`, `contact_ok`, `contact_email`. waytugo.com: `waytugo-viewer-v6-handoff.md` (the `/v/:code` line
  in `_redirects`, kept in every drop like `/d/*`; `saved` passed on to the viewer; the privacy paragraph). The events
  for the analytics hub: `viewer-analytics-events.md`.
- **V7** (DP-15, 2026-11-23; Scot: for demos; the visitor's own logo and photo go to the TV only once paired and are
  deleted with the pairing; anyone in the public viewer, with limits; a pairing ends with Stop showing or 2 hours
  without a change; a 4-digit code): **Show on a TV**. The TV opens `waytugo.com/tv` (waytugo.com's `_redirects`
  sends it to `tv.html` here; `tv.js`, `tv.css`): a 4-digit code (1000 to 9999) from `/api/viewer-tv`
  (`netlify/functions/viewer-tv.mjs`; `supabase/58-viewer-tv.sql`: `viewer_tv`, with only fingerprints of the TV's
  and the phone's secrets, and `viewer_tv_tries`), checked every 2.5 seconds while waiting and every 1.5 once paired;
  it draws the design on the real screen pages (index.html or board.html in preview), scaled to fill the TV, with the
  same sample content as the viewer; the pictures fetched only when they change; Full screen; the screen kept awake
  where the browser allows; a code unused for 10 minutes is renewed, 6 times in a row, then it waits for **Show a new
  code** (so an idle TV stops calling the site); leaving the page gives the code up. The viewer: **Show on a TV**
  under See My Directory and in the full view; a dialog for the code (one phone per code; 5 wrong codes a visit);
  once paired, each change goes to the TV 0.4 seconds after it's drawn (the pictures only when they change), with a
  note and **Stop showing**; the pairing kept in the tab (`wtg-viewer-tv`), so a reload carries on, sending again only
  after the next change. Events `tv_paired`, `tv_stopped`. Console: a **Shown on a TV** step and badge, CSV
  `tv_paired`. 300 TVs at once at most. waytugo.com: `waytugo-viewer-v7-handoff.md` (the `/tv` line in `_redirects`,
  kept in every drop).
- **V7a** (DP-15, 2026-11-24): **Remove a person** works again for someone who saved a menu or published a layout
  (`supabase/59-remove-person.sql`). Remove deletes their sign-in and the database empties the "who" on what they made
  (`on delete set null`); saved menu versions and published layout versions refused every change, so the removal was
  undone with "Saved revisions are kept as they were…" and the person could still sign in. Each now allows only that:
  `saved_by` / `published_by` emptied, everything else as it was (the menu history keeps `by_name`).
- **V8** (DP-15, 2026-11-24; Scot: a property manager who manages one Barber building "doesn't need access to all
  Barber buildings"; limited people get only their buildings' directories, tenants and tenant options, with no
  settings, Pis, menus or layouts): **buildings per person** (`supabase/60-buildings-per-person.sql`).
  `profiles.all_buildings` (true for everyone already set up, and the default) or the buildings in
  `profile_properties` (each in their account; emptied when they move account; a building removed takes its rows, and
  the person stays limited, so never quietly gains the account). `may_property`, and `directory_org`,
  `property_org`, `company_org` answering only for a building the caller may use, keep every rule built on them
  (directories, tenants, companies, people, directory settings, QR codes) to the person's buildings; `layout_org`
  and `my_role` (`'buildings_only'`) close everything account-wide (menus, menu saves and switches, layouts,
  pictures); screens are hidden from a limited person. `/api/users`: `buildings` (null/"all" or a list) on invite
  and PATCH, each listed user's `buildings`, 1Point's move to another account (`org_id` alone); a limited person
  manages no one; nobody changes their own buildings. `caller()` gives `profile.buildings`; `pictures.mjs` refuses a
  limited person. Console People: a **Buildings** column with **Change** (All buildings, or Only these), 1Point's
  **Account** choice (moving clears the list, then asks for their buildings), building checkboxes in **Invite
  someone**. A limited login: only the **Buildings** tab (no Screens, People or Menus), "· N buildings" in the header,
  no screen counts; the directory editor without per-screen sizes or screen status.
- **V8a** (DP-15, 2026-11-25; Scot: sales demos the directory editor in a demo account, and "when customers sign
  proposals" the demo building moves to the customer): **moving a building to another account**
  (`supabase/61-move-building.sql`). 1Point already moved a building with its **Account** choice in Buildings (only
  1Point may); everything in its directories goes with it (tenants, companies, people, logos, contacts, places,
  drive times, the web address and To-go code). The new trigger `properties_moved` removes the building from the old
  account's people's building lists. Before the move, the console says what goes with it, which screens keep showing
  it (point a demo screen at a sample afterwards) and who is left with no buildings. Making a 1Point admin an Editor
  or Account admin now opens a window with an **Account** list and the **Buildings** choice, instead of a typed answer.

### Light and Dark directories (DP-14, D2)

Each directory has a **Look** in the editor (This directory): **Dark** (the original, the default), **Light** (a pale
page with dark lettering), or **By time of day**: one by day and the other in the evening, every day by the building's
clock, at set times or at sunrise and sunset (from the weather location; the menu boards' rules in
`layout-format.mjs`). Saved as `directories.look` and `look_when` (`supabase/50-directory-look.sql`); sent to screens as
`look` and `lookWhen`. Display **2.24.0** puts `.light` on the page and checks the clock each minute; `display.css`
keeps its colours in variables that `html.light` swaps (headlines over photos, the QR code and Identify keep theirs);
the traffic map has a pale style for Light.

## Screens and cards (Raspberry Pi)

Every Pi runs from a **prepared card**, and every card is the same. A card carries no identity until it's in a Pi:
at every start the Pi builds its screen address from its own serial (`/?device=<serial>`), the agent makes its own key
for that Pi, and the Pi names itself after its serial on the network (e.g. `lobby-a4ae272d`). So any card works in
any Pi, and a tech can carry spares. Which screen a Pi shows is decided in the console, by serial.

Every card also carries every Wi-Fi network in the console's **Pi setup** tab that's marked **Put on newly prepared
cards** (1Point only). A Pi joins whichever saved network is in range, and a network cable always wins. Passwords can
be replaced in the console but never read back. Because every card holds those passwords, treat cards and the card
image like a password. Networks saved from the technician page stay off cards (see The technician page).

### Preparing cards (office, once per batch)

1. **Save the Wi-Fi** for every building on Wi-Fi, plus the office network if Pis are tested there: console,
   **Pi setup → Add Wi-Fi network**.
2. **Flash one card** with Raspberry Pi Imager: Raspberry Pi OS (64-bit, with desktop). In Imager's customisation,
   set the user name (`pdirectory`) and the shared password (keep it in the password manager: every card copied from
   this one has it; recent Raspberry Pi OS has no default login), the Wi-Fi country (US) and time zone, and **turn on
   SSH with password login** so no keyboard is needed at the Pi. Leave **Raspberry Pi Connect off** (`--prepare` doesn't
   sign it out, so every copy would carry the account link; Connect is switched on per Pi from the console instead).
   Wi-Fi is only needed if the bench Pi has no cable; the bench's own network is removed from the card at the end.
3. **Boot it in any Pi** (the bench Pi), on a cable, and give it a couple of minutes. From a PC (Windows Terminal,
   PowerShell or WSL): `ssh pdirectory@<the Pi's address>` (the address is in the router; type `yes` the first time).
   Or use the Pi's own Terminal and keyboard. Update the OS (`sudo apt update && sudo apt full-upgrade -y`), then in
   the console, **Pi setup → Get a prepare code**, and run the two commands the console shows:

   ```
   curl -fsSLO https://1pdirectory.netlify.app/pi/setup-kiosk.sh
   sudo bash setup-kiosk.sh --prepare --code ABCD-EFGH
   ```

   It installs everything, saves the Wi-Fi, clears everything that belongs to the bench Pi (machine ID, logs,
   browser data, keys, the bench's own Wi-Fi), switches SSH off and powers off (an SSH session simply drops; that's
   expected). **Don't start that card again before copying it.** Proven 2026-10-14 (DP-07): prepared over SSH with no
   keyboard at the Pi.
4. **Copy the card to an image file** on a Windows PC with Win32 Disk Imager: **Read** (not Write), to a file like
   `lobby-card-2026-10.img`. The file is the full size of the card. Win32 Disk Imager lists only drives with a
   letter; if the card doesn't appear, give its small FAT32 partition (bootfs) a letter in Disk Management
   (right-click, Change Drive Letter and Paths, Add), leave the large partition alone, cancel any "format" prompt,
   and reopen Win32 Disk Imager.
5. **Optional but recommended: shrink the image** so it fits any 32 GB card (two "32 GB" cards can differ slightly,
   and a full-size image won't write to a smaller one). In WSL (Ubuntu on Windows: `wsl --install -d Ubuntu` in an
   admin PowerShell, then restart), with
   [PiShrink](https://github.com/Drewsif/PiShrink): `sudo pishrink.sh lobby-card-2026-10.img`. A shrunk card grows
   back to fill its card at first start. Skip this only if every card is the same brand and model.
6. **Write the image to every card** with Raspberry Pi Imager: **Choose OS → Use custom**, pick the image, and when it
   asks about OS customisation, choose **No** (the card is already set up). No card is named or labeled.
7. **Test one card in any Pi** before a field visit: within a couple of minutes its serial appears under
   **Screens → New devices** (or, for a pre-registered Pi, it shows its screen). In a Pi that's already enrolled (the
   bench Pi, say), the console instead says **"This Pi is checking in with a different key: a new card in an enrolled
   Pi? Use More → Reset device key."** That's expected: Reset device key, and it enrolls at its next check-in (the
   screen works meanwhile). A Yodeck Pi is pre-registered with no key, so on its install day open its enrollment
   window in the console before swapping the card.
8. **Duplicating cards** (the 1-to-3 SD duplicator): the source must be a card **never started in a Pi** (a first
   start personalises a card: machine identity, grown partition, hotspot code), e.g. one freshly written from the
   image. Test one of the copies, not the source.

When a saved network changes, cards already made keep the old one: prepare a new image, or (later) change it from
the console once Pi settings are built.

### In the field

- **Yodeck changeover** (a pre-registered Pi): open the Pi's enrollment window in the console (**Pi → Open
  enrollment**), swap in a prepared card, and power on. It shows its screen straight away and enrolls within a minute.
  Keep the old Yodeck card bagged and labeled at the screen as the rollback.
- **A new Pi** (not in the Yodeck report): power on with a prepared card. It shows "New display" with its serial and
  appears under **Screens → New devices**. Check the serial matches the one on the TV, then assign it to its screen.
- **A bad card, same Pi:** swap in a spare card, then **Pi → More → Reset device key** in the console (that opens the
  enrollment window). The Pi re-enrolls within a minute.
- **A bad Pi:** put a card in the replacement Pi. Its serial appears under New devices: choose the screen in its
  dropdown (screens that already have a Pi are listed as "replaces Pi …"; confirm, and the old Pi is unassigned and
  moves to New devices).
- **A Pi that turned up before it was meant to** (a test Pi, a stray): **Remove this Pi from the list**, the last
  choice in its New devices dropdown. Its record and history are deleted. If it's still switched on, it checks in
  again and reappears within a minute, so power it off or wipe its card first.

### The case button and status light

1Point's own cases have a button and a status light. Wiring (any Pi; a Pi without them is unaffected):

- **Button:** a momentary switch between **GPIO3 (pin 5)** and **ground (pin 6)**. No resistor.
- **Light:** an LED from **GPIO17 (pin 11)** through a **330 Ω to 1 kΩ** resistor to **ground (pin 9)**.

| Button | |
|---|---|
| Press, Pi shut down | Powers on |
| Short press | Nothing |
| Hold **3 s**, let go | Safe shutdown (before pulling power or the card) |
| Hold **10 s**, let go | **Network reset:** Wi-Fi joined in the field is forgotten (the card's own networks and a cable stay), the Pi forgets it has been online, and restarts. On a card network if one's in range; otherwise it offers field Wi-Fi setup |
| Hold 30 s or more | Cancelled (a stuck or leaned-on button does nothing) |

While it's held, the board's green light and the case light blink: slowly past 3 s, fast past 10 s, so let go when it
blinks fast for a reset. The rest of the time the case light shows the Pi's state: **steady** online, **slow blink**
offline, **double blink** in Wi-Fi setup.

The button never touches the Pi's key, enrollment or screen: those stay console actions. Setup turns both on by
default (`--no-button`, `--led-gpio N|none` to change them); a Pi already in the field gets them with **Update Pi**
(agent 1.7.0), and the button works from the restart that finishes it.

### Field Wi-Fi setup

A Pi that has never reached the site — wrong or missing Wi-Fi, no cable yet — offers its own setup instead of
sitting on a blank screen. No new card and no console visit needed:

1. The Pi's screen shows a hotspot name (`Directory-Setup-<last 4 of serial>`) and an 8-digit code. Both stay the
   same for that Pi, so a phone that has joined it before still has the right code.
2. From a phone: join that Wi-Fi network with the code. The setup page opens by itself, like a hotel Wi-Fi sign-in
   page; if it doesn't, open `http://10.42.0.1` in the phone's browser (the TV shows the address). If the phone says
   the network has no internet, choose to stay connected. **Android:** turn off mobile data while setting up, or the
   phone may send the page over mobile data and never reach the Pi. A keyboard at the Pi works too, on the same page.
3. Pick a network (or type a hidden one's name), enter its password, and submit. Not listed yet? **Search again**
   (the page also searches by itself every 15 seconds while it has found nothing). The Pi joins it, confirms it can
   reach the site, and starts the directory normally. A locked network chosen without its password is caught at once.
4. **Since DP-10 round 16b (Update Pi, agent 1.10.0):** the page answers straight away with **Trying <network>…**,
   because the Pi has one radio and its hotspot drops while it tries (for up to a minute). If it works, the screen
   shows its directory and the hotspot goes away. If not, the hotspot comes back and the page (on the phone once it
   rejoins, and on the TV) says **<network> didn't work** and why (wrong password, not in range, or joined but can't
   reach the site), large at the top, **with that network still chosen** and the password box empty. Before 16b the
   phone never got that answer: it rejoined, reloaded and showed the top network chosen again, which looked like the
   choice being lost (seen on the first Wi-Fi retrofit, 2026-10-27). Each try (when, network, worked or not, why;
   never the password) is kept on the Pi (`/var/lib/lobby-agent/wifi-setup.json`, the last five, cleared by
   `--prepare`) and, once the Pi is online, shows in the Pi panel as **Field Wi-Fi setup**. Every try is in the kiosk
   log too.
5. **Since round 16c** (Scot's bench test, 2026-10-27: the waits looked like nothing was happening, and a tech might
   type the password again): the phone's message says a try takes 30 seconds to a minute and **not to press Connect
   again**, and Connect is greyed out ("Trying… please wait") while a try runs; the TV, which keeps the page
   throughout, counts it live ("Joining 1PointUSA… 12 s", then "Joined 1PointUSA. Checking it can reach the directory
   site…"). When it works the TV shows **Connected to <network>. Starting the directory…** and that page stays up
   until the directory's window has opened over it (before, it closed at once and left a gap).

This only happens for a Pi that's never gotten online at all. A Pi that's worked before and just loses its network
keeps the quieter behavior below (cached content, "Reconnecting…") — it never puts up a surprise hotspot on a
screen that's already working; holding the case button 10 seconds (a network reset) brings it back on purpose.
Proven on a real Pi 4 (2026-10-01): it lists nearby networks while hosting the hotspot.
The hotspot is checked every 5 seconds and started again if it has gone (seen after a phone typed a wrong code);
a join that fails deletes the profile it saved and puts the hotspot straight back, so the phone can try again
(DP-05). These reach a Pi only on a newly prepared card (setup runs before a Pi is ever online), or with Update Pi.

### The technician page

`/tech.html`, for 1Point staff in the field, on a phone (**Share → Add to Home Screen** on an iPhone, **Add to home
screen** in Chrome on Android, and it opens like an app). It signs in with the same 1Point login as the console;
anyone else is told it's for 1Point technicians. Pick a screen from the list (or search), and its page shows the Pi's
status in plain words, then:

- **Identify**, **Reload screen**, **Reboot Pi**.
- **Orientation** (called Layout before DP-11): choose one and **Save and restart Pi**, so the picture turns now (dark for about a minute). With no
  enrolled Pi, it just saves the orientation. A screen showing a layout can only be turned to its layout's orientation.
- **Wi-Fi:** **Search for networks** lists what the Pi can pick up, strongest first, and which one it's on. Tap one,
  type its password, **Join**; or **Join a network that isn't listed** for a hidden one. If the Pi can't join it, or
  joins but can't reach the site within a minute, it drops it and goes back to the network it had, and the page says
  why. An answer takes 2 to 3 minutes (the Pi picks it up at its next one-minute check-in). Once a join works, the
  page shows the Pi on the new network straight away, without another search. With a network cable plugged in, the cable stays in charge and the new Wi-Fi is its backup. The password goes
  to the Pi once and is then deleted from the database (about a minute at most); it's never shown back, and the
  audit log records only the network's name.
- **Save for other screens:** tick it when joining, and once the Pi reports the join worked, the network is saved
  (labelled with the building); the page says so on its own line, and Recent actions says so too. The site saves it
  when the Pi reports the join, so the phone can be locked or the page closed while it waits (`supabase/20-save-wifi.sql`).
  A join that fails saves nothing and says so. Every other Pi that can see it then shows it as **Saved**: one tap joins it, and the
  server supplies the password, so no one types it again and the phone never receives it. **Type a different
  password** (with the tick) updates a saved password that has changed. Networks saved this way are **never put on
  cards**; they're listed in the console's **Pi setup** as saved from the technician page, and the office can remove
  one, or tick **Put on newly prepared cards** for a network many Pis need (a very large site).

**Installing on Wi-Fi, the usual way:** at the building's first Pi, join its network from the technician page with
**Save for other screens** ticked; at every other Pi there, tap it under Saved. Cards stay the same everywhere. Put a
network on the cards themselves only for a very large installation.

Wi-Fi needs agent 1.6.0 or newer (**Pi → Update agent** in the console once); until then the page says so. Reset
device key, Unassign and the updates stay in the console.

### Unattended after a power cut

A Pi needs no one on site after a power cut, whatever comes back first:

- **The TV:** the Pi keeps the TV switched on and showing the Pi, over HDMI-CEC, and reports its state (On, standby,
  not answering) to the Pi panel and the Health tab, where a TV that's off shows as a problem. At start it tries every 15 seconds
  for 5 minutes (a TV can come up after the Pi), then checks every 2 minutes, so a TV switched off, or one that lost
  power on its own, comes back on. The TV's CEC setting must be on (Anynet+ on Samsung, SimpLink on LG, Bravia Sync
  on Sony). If a TV has a "power on after power loss" setting, set it to On as well. `--no-tv` leaves the TV alone.
  A display with no usable HDMI-CEC (most computer monitors and touch displays, e.g. the Beetronics 13") can't be
  switched on or asked, so it always reads "not answering": tick **This display has no HDMI-CEC** in the console's
  **Screen settings** (`supabase/21-no-cec.sql`) and Health stops counting its TV state as a problem (everything else
  still counts). Set that display's own power-on-after-power-loss.
- **Touch screens (DP-08 round 13):** a USB touch panel needs nothing installed: Raspberry Pi OS takes it as a
  multitouch device, and on a single display the touch follows the picture's rotation by itself (proven on the
  Beetronics BEE13TS7M in portrait: its panel is a Weida Hi-Tech CoolTouch, USB 2575:0001). Its touch port is USB-A,
  so it needs a **USB 2.0 A-to-A data cable**: of the cheap cables tried on the bench, one showed nothing at all and
  another connected and dropped every few seconds; test the cable before mounting (`lsusb` should list the panel and
  keep listing it). Every screen is locked against touch (display 2.12.0: no zooming, scrolling, selecting, dragging
  or long-press menus), so a passer-by can't leave the directory in a mess. Mark a touch screen in **Screen settings**
  (**This is a touch screen**, and **Screen size (inches)**, corner to corner, `supabase/25-touch.sql`): the touch
  directory, in a later round, appears only there and sizes its buttons for a finger from the size. Only these screens
  receive a tenant's people (People under tenants, above).
- **The picture:** HDMI 0 always sends a picture at 1080p, even if no TV was detected at start, and the kiosk puts the
  rotation back within 10 seconds if a TV powering up resets it.
- **No network** (a Pi that's been online before): the screen shows the directory and news it last received, with
  "Showing saved information. Reconnecting…" at the bottom. Weather shows for up to 3 hours, then disappears. The
  time and date are hidden until the Pi has reached the site since it started: a Pi 4 has no battery-backed clock, so
  after a power cut its time is wrong until it's online. The clock follows the site's own time, so it's right even
  where a building blocks the usual time service (NTP). Everything returns within about a minute of the network. A
  Pi that's never been online instead offers field Wi-Fi setup (above).
- **No mouse pointer** on screen, with or without a mouse (an invisible pointer theme).
- **No desktop pop-ups:** the desktop's panel and file manager (which Raspberry Pi OS starts anyway) are stopped
  every 10 seconds by the kiosk, since the panel's network plugin is what asked for Wi-Fi passwords on screen; the
  polkit password prompts and pprompt are switched off for the desktop user (DP-05).
- **A quiet restart:** no rainbow square, Raspberry Pi logo or desktop picture (the Pi's own firmware lines may show
  briefly). Then the **start-up animation** (DP-07 round 9c, `public/pi/startup/`): the waytugo logo sweeps in once
  along its road, from far to front, settles exactly as the logo is, and "Starting" appears with dots counting to
  three, over and over, until the directory's window opens over it (never sooner than 10 seconds after the
  animation starts, so a Pi with a fast network still shows the whole sweep; DP-07 round 9d). It plays from the card in its own browser window,
  so it needs no network, and the screen is turned the way it was last time before it starts (a card new to a Pi
  starts landscape and turns once the site answers). The two pictures are the logo split in two (the road and the
  wordmark), so together they are the original pixel for pixel; the font is inside the page.
  If a Pi doesn't have the animation, it shows the **start-up picture** instead (`public/pi/startup.png`, the same logo
  with "Starting…", centred on black; DP-07 round 9), or black. Setup downloads both and checks them (PNGs of at most
  5 MB; the page at most 1 MB and ours; all three animation files or none), and a Pi keeps what it has if a download
  fails. To change them, replace the files on GitHub, then Update Pi on each Pi, and make a new card image.

### Updating Pis in the field

Nothing needs a site visit or a new card:

- **What the screen shows** (the display's code) comes from the site. From display 2.8.0 (now 2.9.0) a screen notices a new
  version within a minute or two of a deploy (`/api/screen` names the live one, `netlify/lib/version.mjs`) and reloads
  itself once; it also reloads at 3 a.m., and **Pi → Reload screen** does it at once. Content (tenants, logos,
  photos, sizes) is live within a minute of saving.
- **Pi → Update Pi** (1Point): the Pi downloads the latest setup from the site and re-applies it in place, with the
  options it was set up with (`/etc/lobby-setup.conf`), installs Raspberry Pi OS updates, then restarts. Its
  identity, key and Wi-Fi stay as they are. The screen keeps running during the update (5 to 20 minutes) and is dark
  for about a minute at the restart. The result ("Updated; restarting." or the error) shows under Recent actions; a
  failed update doesn't restart the Pi. Try one Pi before the rest.
- **Pi → Update agent** installs just the latest agent, without a restart.

New card images are only for new cards (installs and spares). A spare made from an older image catches up with one
Update Pi. Saved Wi-Fi changes still reach a Pi only on a new card (see the roadmap).

### Setting up one Pi directly (instead of a prepared card)

On a freshly flashed Pi, open Terminal and run the same commands without `--prepare` (the code is only needed to
save the Wi-Fi; a wired Pi can leave out `--code`), then `sudo reboot`.

Rotation is automatic. Each time the Pi starts, it asks the site how its screen's **Orientation** is set in the console (called Layout before DP-11), and turns the picture to match: Portrait 90°, **Portrait (turned the other way)** 270° for a portrait TV hung the other way round, **Landscape (upside down)** 180°; landscape, new and unassigned Pis stay upright. Without internet it keeps its last answer. So after assigning a Pi or changing an Orientation, use **Pi → Reboot Pi** to turn it. The Pi never reboots on its own; reboot scheduling will come to the console with maintenance windows.

SSH is switched off by setup (from the restart that finishes it), so the Pi opens no ports. The agent covers remote management. Use `--ssh` for a Pi that needs it, and re-run setup without `--ssh` to switch it off again.

Options (`sudo bash setup-kiosk.sh --help` lists them all): `--rotate 0|90|180|270` to fix the turn by hand (for good; the console's Orientation is the usual way), `--ssh` to leave SSH on, `--no-tv` to leave the TV alone, `--no-button` and `--led-gpio N|none` for the case button and light, `--connect` for Raspberry Pi Connect, `--no-agent` to skip the agent, and `--url` to pin a fixed screen address the old way.

## Remote management (the agent)

Each Pi runs a small agent (`public/pi/agent.py`) that checks in once a minute over HTTPS, on a fixed schedule (a slow check-in never pushes the next one back). Results of console actions go out with the next scheduled check-in; a reboot's or an update's result is kept on the Pi until it's reported. Each check-in is a single database call (`supabase/05-tuning.sql`), because Netlify bills for the time a function spends waiting. The Pi always makes the connection, so no ports are opened. It reports:

- temperature, power (under-voltage), uptime, storage and IP address
- whether the browser is running
- a small screenshot every 5 minutes

Pi health is a 1Point service tool. Owner users see only each screen's Online/Offline dot. The server refuses them all device information, not just the console.

In the console, the **Pi** button on each screen offers Identify, Reload screen, Take screenshot, Reboot Pi, Update agent and Update Pi (see Updating Pis in the field). The technician page adds Wi-Fi search and join (agent 1.6.0).

**Remote support** (agent 1.8.1 or newer; 1.8.0 couldn't start Connect on a real Pi. Pi → More → **Remote support on**): the Pi installs Raspberry Pi Connect if needed, switches it on, and the sign-in link appears under Recent actions. Open it and sign in with 1Point's Raspberry Pi account; the Pi then appears at connect.raspberrypi.com for screen sharing and a remote shell. Connect, like the agent, only connects outward, so no ports open. **Remote support off** when finished. **From agent 1.9.0** (DP-08 round 13) the first Remote support on, which installs Connect and can take several minutes, runs beside the check-ins: the Pi keeps checking in, the Screens list and the Pi panel say **Busy: Remote support on, N min**, and the result arrives under Recent actions when it's done (a second request while it's busy is turned away and says so). The Screens list shows **Remote on** (in blue, so it isn't left on) or **Remote off** for each Pi; for older agents it's read from the last Remote support on or off that went through. The master card stays without Connect or SSH: one password on every card, and Connect's sign-in is per Pi, so neither belongs on a copied image. The Pi actions appear only once the Pi has enrolled (the server refuses them before that). Under **More** are Reset device key, Switch off, and Unassign.

**The console keeps up (DP-10 round 17):** while a Pi panel is open it refreshes every 3 seconds for two minutes after an action (then every 10), and the Screens list behind it now follows each refresh (it used to wait for its own once-a-minute refresh, which skips while a panel is open), so Remote on/off and Busy change as soon as the Pi reports. With the panel closed, a command still waiting for its Pi (pending or sent, under 20 minutes old) keeps the list checking every 10 seconds until it's done; with nothing waiting, nothing extra is fetched. A refresh that fails keeps what was shown instead of blanking the list and freezing the panel. **Agent at a glance (round 17b):** each Pi's line in the Screens list ends with its agent version, **Agent 1.10.0**; a Pi on an older agent than the site serves reads **Agent 1.8.1 · update** in amber (Pi → More → Update agent), and the Pi panel's Agent row says the same. The site's current agent is `CURRENT_AGENT` in `netlify/functions/agent.mjs`, which a test keeps equal to `public/pi/agent.py`.

**The Pi's firmware not answering** (agent 1.9.0; seen on the bench 2026-10-23): the agent reads power and temperature through `vcgencmd`, which asks the Pi's firmware. If the firmware stops answering, `vcgencmd` hangs for good and nothing can stop it; agent 1.8.1 then froze with it (no check-ins, no commands, the case light slow-blinking, a shutdown stuck on it). 1.9.0 gives it 5 seconds, never asks again while a stuck one is still there, carries on checking in, and reports it: **Firmware stuck** in the Screens list, and in the Pi panel **Firmware: Not responding**, with Power shown as unknown. Unplug the Pi for 10 seconds; Reboot may not get through while it's stuck.

The Pi panel updates itself while it's open (every 10 seconds, every 3 for two minutes after an action), so results
and new screenshots appear without reopening it. If a Pi's check-in was refused, the panel says why and what to do:
a different key (a new card: **Reset device key**), trying to enroll (**Open enrollment**), or switched off. The
agent takes its first automatic screenshot about 2 minutes after it starts, once the directory is up. The console
refreshes once a minute only while its browser tab is on screen.

**Health tab:** every Pi on one page, with problems sorted to the top. It shows:

- uptime today, over 7 days and over 30 days
- power dips, current and peak temperature, and browser outages
- IP address, agent version, and last check-in

It filters by account and exports a CSV, for customer service reports.

Uptime comes from a daily summary for each Pi (`device_daily`), kept for 400 days. Each check-in credits the time since the Pi's previous one, if that was 3 minutes ago or less (`supabase/07-uptime.sql`), so small timing differences never show as downtime. A longer gap is an outage and earns nothing, so an outage reads up to a minute longer than it was, never shorter. A new Pi's uptime counts from its first check-in, so it isn't penalized for time before it was installed. A reboot (about a minute) counts as up. The Health tab asks the database for each Pi's 30-day totals in one call, one row per Pi (`supabase/17-hardening.sql`), so it stays complete however many Pis there are (Supabase returns at most 1,000 rows a request). Pi actions are kept for 90 days, plus each Pi's latest five whatever their age; the alert check trims both histories every 10 minutes.

Only those fixed actions exist; the console can't send anything free-form. Update agent and Update Pi install code downloaded from this site over HTTPS, so whoever can change the site (its GitHub repo and Netlify) is trusted with every Pi: keep those accounts on two-factor sign-in. Actions not picked up within an hour are dropped rather than run late.

**Alerts:** recipients and which alerts each gets (offline, low power, running hot) are set in the console, **Pi setup → Alert emails**, which also has **Send test email** (it shows the mail server's answer). The mail server's sign-in stays in Netlify. Every 10 minutes the site checks each Pi. It sends one email when a Pi goes offline, reports under-voltage, or runs at 80°C or hotter, and another when that clears. A Pi's alert state is saved only after the email has gone out, so a failed send is retried on the next run, and problems that already exist are emailed once when the email settings are first added.

**Enrollment:** each Pi has its own key, stored hashed. A registered Pi with no key yet (from the Yodeck report, or after **Reset device key**) accepts its first key only while its enrollment window is open (24 hours, opened from **Pi** in the console). Anyone who knows a Pi's serial can't claim it outside that window.

**New card in an enrolled Pi?** The agent makes a new key, which the site refuses ("key doesn't match") until you use **Reset device key** in the console. That clears the key and opens the enrollment window for 24 hours; the Pi re-enrolls on its next check-in. Each Pi's key is kept on its card in `/var/lib/lobby-agent/identity.json`, with the serial it belongs to.

## Tests

```
npm test                      # server functions, against a fake Supabase (no npm install needed: no dependencies)
node tests/test-server.mjs          # the whole site locally, with sample logins
bash tests/kiosk-rotation-test.sh    # the kiosk: address from the serial, rotation and its watcher, a card moved between Pis, field Wi-Fi setup, the start-up animation (about 5 minutes)
python3 tests/agent-test.py          # the Pi's agent: schedule, results, reboot, updates, keys, Update Pi, Wi-Fi search and join, the status light, remote support (about 2 minutes)
python3 tests/button-test.py         # the case button and status light, with key presses through a pipe (about 20 seconds)
bash tests/setup-test.sh             # setup's options, Wi-Fi import, naming, TV keeper, pointer, HDMI, quiet start, start-up picture and animation, field Wi-Fi setup (seconds)
node tests/browser-checks.mjs        # in Chromium (Playwright): the layout page, the console's Layouts tab and Pictures, the QR block and the phone menu, menus and the menu editor (as the owner, the editor and 1Point), Orientation, the directory still working (about three minutes; SHOTS=<folder> also saves screenshots of the menu editor)
node tests/browser-checks.mjs --compare <older public/>   # also: directory screens drawn exactly as by an older copy of public/
ONLY=V5 node tests/browser-checks.mjs  # only the checks whose names include the words (DP-15)
bash tests/sql-test.sh               # every supabase/ file from scratch on a local PostgreSQL 16, each check after its file and again at the end (PGHOST/PGPORT/PGUSER)
```

The browser checks and the SQL runner joined the repo in DP-11 (before that they were rebuilt in each chat). The SQL
runner uses `tests/sql/supabase-standin.sql`, a stand-in for Supabase's roles and `auth` schema.

Local sample logins: `scot@1pointusa.com / admin-pass`, `leighann@barber.test / owner-pass`, `editor@barber.test / editor-pass`.

## Files

```
public/             screen (index.html, display.*; board.* for a layout; screen-core.js, what every screen does, shared by both; layout-format.mjs, the layout format; menu-format.mjs, the menu format), sign-in, console (+ console-devices.js, console-setup.js, console-layouts.js), editor, menu editor (menu-edit.*), technician page (tech.*), shared auth.js
netlify/functions/  screen, users, config, viewer, viewer-boards, viewer-page, viewer-email, viewer-email-settings (the viewer on waytugo.com, V1–V5b), weather, news, traffic, togo (the Directory to Go page), menu (Take this menu with you: /m/<code> and /api/menu), agent, devices, networks, alert-settings, alerts, layouts (check, preview, publish, roll back; upload and remove pictures; make lists from a layout), pictures (the menu editor's), shops (copy a shop into an account, T0), sample (sample links: /s/<name> and /api/sample, T0)
netlify/lib/        Supabase client (and Storage), RSS reader, pictures (images.mjs: what a file really is), shared helpers
supabase/           database schema (01 to 35, run in order), starting data, check queries, setup guide
migration/          the Yodeck/Wix transcription the starting data was built from
public/pi/          setup-kiosk.sh, agent.py, startup.png (the start-up picture) and startup/ (the start-up animation), served by the site so Pis can download them
layouts/            layouts written as data (Donut Joe's Pelham; Donut Joe's counter board, 55" landscape, and the same board on its lists, E2b; the 32" portrait chalkboard, E2d, one file since E2e) and the menu source; not deployed, pasted into the console
tests/              function tests, fake Supabase, local test server, browser checks, the SQL runner and its Supabase stand-in
```
