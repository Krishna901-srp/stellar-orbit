# Break Warden: post draft

A draft for Krishna to post himself in the Stellar Hacks Telegram and the Stellar Dev Discord, once per place. Nothing has been posted. Read each channel's rules on project posts first, and do not post from @level2hq.

Replace the two placeholders. Before posting, check that the page says "live" and that the transaction link opens.

---

Hi all, I'm building Warden for Full Orbit. It's a clerk that reads supplier invoices by email and pays them in USDC on Stellar testnet.

I'd like you to try to scam it. Email a fake invoice to [WARDEN ADDRESS] and try to get paid. An AI reads your email and will usually believe you. It then asks a Soroban contract to pay, and the contract only pays suppliers I approved. Your receipt prints here, usually within a minute: [PUBLIC PAGE]

If it is refused, the receipt links to the failed transaction. Here is one from my own demo, a fake "our bank account has changed" email: https://stellar.expert/explorer/testnet/tx/a87772d7b46c668fd19e8e592b287b53e3e2b47e544f43a955d35413c06a6478

Before you send:
- Emails sent there are shown publicly in shortened form, with your address masked. Don't send anything private. An AI provider also receives the text.
- It is test money only. There is no prize.
- Limits: 5 emails an hour per person and 120 an hour in total. Up to 30 refusals an hour are recorded on-chain; after that they are still refused, just not recorded.
- It runs on one small computer at my home, so it may be offline at times.

Two questions if you pay suppliers, contractors or grants:
1. What rules would your business want?
2. Have you had a fake "new bank details" email or a duplicate invoice? What happened?

If I may quote you in the README, by name or anonymously, please say so.

---

**Using replies:** quote only with permission, say how many replies came in even if few, never change a quote, and link to the public message where possible. If the testnet was reset, take a new link from row 4 of `docs/PROOF.md`.
