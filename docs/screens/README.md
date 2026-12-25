# Dashboard screenshots

`d-*` = desktop (1280 px wide), `m-*` = phone (375 px wide).

Taken on 25 Dec 2026 in headless Chrome, from a second copy of the dashboard (`npm run dashboard`) run on a copy of
Warden's data folder. Every number is real: the vault's balance, spending, rules and suppliers were read from the contract
on Stellar testnet, and the receipts and the audit book are from demo runs R1 to R8. Nothing was waiting for approval at
the time. The opened receipt is the newest refused one (demo run R8, the prompt injection). The scam email on the
"Try to trick it" shots was a dry run (the "Bank details changed" preset); nothing was recorded on-chain. No AI key and
no mailbox were connected, so Ask Warden, Email and Settings show their first-time state. These are the browser
dashboard; the desktop app looks the same, plus a "This computer" box on Settings. Wardy is wherever he happened to be.

"Full page" shots show the whole page; "top" shots show the first 900 px only.

| Desktop | Phone | What it shows |
|---|---|---|
| `d-printer.png` | `m-printer.png` | Printer, the home page: the vault on the printer's screen and every receipt (full page) |
| `d-inbox.png` | | All receipts (top) |
| `d-detail.png` | `m-detail.png` | One receipt opened: the email, what the AI tried and what the vault said (full page) |
| `d-approvals.png` | `m-approvals.png` | Approvals: nothing waiting, and the decided history (full page) |
| `d-suppliers.png` | `m-suppliers.png` | Suppliers: one index card per approved account, and the "Add a supplier" form (full page) |
| `d-assistant.png` | `m-assistant.png` | Ask Warden before an AI is connected (full page) |
| `d-email.png` | `m-email.png` | Email with live email off: the "Connect a mailbox" form and the (empty) list of emails received (full page) |
| `d-rules.png` | `m-rules.png` | Rules, read from the contract, and the form to change them (full page) |
| `d-files.png` | `m-files.png` | Files: reports and exports, with "One date" picked for 21 Dec (full page) |
| `d-audit-checked.png` | `m-audit-checked.png` | Book after "Check the book": every entry ticked, head hash printed (top) |
| `d-trick-result.png` | `m-trick-result.png` | Try to trick it, after a dry run: the AI believes the email, the vault says no (full page) |
| `d-settings.png` | `m-settings.png` | Settings: connect your own AI key (full page) |
| `d-sidebar-folded.png` | | Printer with the sidebar folded to icons by the menu button (top) |
| | `m-menu-open.png` | Printer with the menu drawer open over the dimmed page (top) |

The sidebar is open in every other desktop shot; the drawer is closed in every other phone shot.
