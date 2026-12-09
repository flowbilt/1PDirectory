# Supabase email templates: invitation and password reset (DP-15 V9a)

**Why:** corporate email security (Microsoft 365's link checking and similar scanners) opens every link in an
incoming email before the person sees it. Supabase's standard link signs the person in the moment it is opened and
can be used once, so the scanner used it up and the person's own click failed ("Email link is invalid or has
expired"). Found 2026-12-09 with Barber Companies' first editor: the sign-in log showed each link used by an outside
server seconds after it was sent.

**The fix:** the emails link to our own sign-in page with a code. Opening the page uses nothing. The code is used only
when the person types a new password and presses **Save password and continue** (`public/auth.js`, `setPassword`, which
sends the code to Supabase's `/verify`). A scanner opens pages; it doesn't fill in and submit forms.

These two templates are set in the Supabase dashboard (they aren't in the code): **Authentication → Emails →
Templates**. Replace each template's **Message body** with the one below; the **Subject** can stay or use the one
given. Leave the other templates (Confirm signup, Magic link, Change email, Reauthentication) as they are: the
directory doesn't use them.

## Invite user

Subject: `You're invited to manage your WayTuGo directory`

```html
<h2>Welcome to WayTuGo</h2>
<p>You've been invited to manage your building's directory.</p>
<p><a href="https://1pdirectory.netlify.app/login.html?token_hash={{ .TokenHash }}&type=invite">Set your password</a></p>
<p>The link opens a page where you choose your password. It works once and expires after a while; if it has expired,
use <b>Forgot your password?</b> on the sign-in page, or ask WayTuGo to send a new invitation.</p>
<p>WayTuGo, powered by 1Point USA</p>
```

## Reset password

Subject: `Set a new password for your WayTuGo directory`

```html
<h2>Set a new password</h2>
<p>Someone asked to reset the password for your WayTuGo directory sign-in.</p>
<p><a href="https://1pdirectory.netlify.app/login.html?token_hash={{ .TokenHash }}&type=recovery">Choose a new password</a></p>
<p>The link opens a page where you choose your new password. It works once and expires after a while. If you didn't
ask for this, you can ignore this email: your password hasn't changed.</p>
<p>WayTuGo, powered by 1Point USA</p>
```

## Notes

- The address is written out in full (`https://1pdirectory.netlify.app/login.html`) rather than taken from the site's
  settings, so it can't fall back to another page.
- `{{ .TokenHash }}` is filled in by Supabase. Type it exactly, with the spaces and the dot.
- Emails sent before the change still use the old style of link; the page still understands those, for as long as they
  last.
- How long a link lasts is Supabase's email link (OTP) expiry setting, under **Authentication**; the emails don't
  promise a time.
