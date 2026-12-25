# Live email: setup

Anyone can email Warden an invoice and watch the vault decide on a public page. It is off by default, and everything else works without it.

Three separate programs run on your computer:

| Command | What it does | Who can reach it |
|---|---|---|
| `npm run dashboard` | Your dashboard: approvals, rules, suppliers | Only this computer. **Never put this on the internet.** |
| `npm run inbox` | Reads the mailbox every 20 seconds and asks the vault | Nobody. It only makes outgoing connections |
| `npm run public` | The read-only page with the receipts | Only this computer, until you start a tunnel to it |

## The easy way: the Email page

You don't have to edit any file. Open **Email** in the dashboard's sidebar, pick your provider (Gmail, Yahoo, iCloud, Fastmail, Zoho or another IMAP mailbox), type the mailbox's address and an app password, and press **Test and turn on**. The page shows how to make an app password for the provider you picked, with a link to the right settings page. Warden signs in to check the address and password before it saves anything, and it never shows the password again.

- **In the desktop app,** that is all: the app reads the mailbox every 20 seconds while it is open, and the Email page lists each email and what became of it.
- **In the browser dashboard,** the page saves the settings to `.env`; then run `npm run inbox` to start reading.

**Turn off** stops reading and keeps the settings; **Disconnect and delete** also forgets the address and password. Outlook and Microsoft 365 aren't supported: they only allow Microsoft's own sign-in for mail apps, not app passwords.

The steps below do the same by hand, and add the public page.

## 1. The mailbox

Create a new mailbox just for Warden, with IMAP switched on and an **app password**. Then fill in `.env`:

    LIVE_EMAIL=on
    WARDEN_MAIL_HOST=imap.gmail.com
    WARDEN_MAIL_USER=the new address
    WARDEN_MAIL_PASS=the app password
    WARDEN_SMTP_HOST=smtp.gmail.com

The host names above are Gmail's; other providers list theirs in their help pages. The ports default to 993 and 465.

Emails that were already in the mailbox are left alone. Warden reads the inbox and the Spam folder, opens them read-only, and never deletes or marks anything.

## 2. The AI that reads the emails

Connect a provider under Settings in the dashboard. The model only copies out the invoice details; it cannot pay, and it has no tools. At most 200 emails a day are sent to it (`LIVE_EMAIL_AI_MAX_PER_DAY`). The text of each email goes to that provider.

Without a key, fixed rules read the emails, and each receipt says so.

## 3. Start it

    npm run inbox
    npm run public      # http://localhost:4403/

Run each in its own terminal. Ctrl+C stops them. `LIVE_EMAIL=off` keeps the inbox from starting.

## 4. Put the public page on the internet

Only the public page's port may be tunnelled. With Cloudflare's `cloudflared` installed:

    cloudflared tunnel --url http://localhost:4403

It prints a public address. That address changes each time; for a fixed one, log in to Cloudflare yourself and use a named tunnel. `npm run public` refuses to start if its port is the dashboard's.

## 5. Confirm new bank details by email (optional)

When an email asks to pay a known supplier at a new account, Warden can ask that supplier "was this you?".

1. Set `WARDEN_SMTP_HOST` (see step 1) and restart `npm run inbox`.
2. In the dashboard, open Suppliers, and under "Email on file" enter an address for the supplier. **Only use a mailbox you control, never a real company's.** Use a different mailbox from Warden's own: replies count only if they come from exactly the address on file, and most mail apps answer a `+tag` address from the plain one.

Warden emails that address a 6-digit code, at most once per supplier per day. The supplier replies `CONFIRM 123456` or `NOT ME 123456`. The answer appears on the Approvals page. The code works once, for 48 hours, and five wrong codes switch it off.

The answer only informs you. It never pays, approves or shortens a cooling-off. A From line can be forged, so the code is what matters, and for a real change you should still call the supplier.

## Limits

| Setting | Default | What happens above it |
|---|---|---|
| `LIVE_EMAIL_PER_SENDER_PER_HOUR` | 5 | "skipped: rate limit": not read, nothing on-chain |
| `LIVE_EMAIL_GLOBAL_PER_HOUR` | 120 | the same |
| `LIVE_EMAIL_AI_MAX_PER_DAY` | 200 | "skipped: daily AI limit" |
| `LIVE_EMAIL_PROOFS_PER_HOUR` | 30 | still refused, but "checked, not recorded on-chain (hourly limit)" |

Each recorded refusal costs the AI's account a little test XLM. The inbox warns when it runs low; `npm run topup` adds more.

## What visitors can and cannot see

The page shows the decision, the rule, the transaction links, what the X-ray found, and at most 400 characters of the email as plain text. Email addresses are masked (`so…@gm…`). It has no forms, answers read requests only, opens the database read-only and loads no keys.

A stranger can type anything in the From line, so a matching sender proves nothing. That is why the vault checks the account, not the sender.
