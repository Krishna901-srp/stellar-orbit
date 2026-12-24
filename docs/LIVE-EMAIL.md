# Live email: setup

Anyone can email Warden an invoice and watch the vault decide on a public page. It is off by default, and everything else works without it.

Three separate programs run on your computer:

| Command | What it does | Who can reach it |
|---|---|---|
| `npm run dashboard` | Your dashboard: approvals, rules, suppliers | Only this computer. **Never put this on the internet.** |
| `npm run inbox` | Reads the mailbox every 20 seconds and asks the vault | Nobody. It only makes outgoing connections |
| `npm run public` | The read-only page with the receipts | Only this computer, until you start a tunnel to it |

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
