// npm run inbox — reads Warden's mailbox and runs each email through the vault.
// Holds the agent's key only. Off unless LIVE_EMAIL=on in .env.
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { loadOrders } from "../app/src/agent/orders.ts";
import { loadSuppliers } from "../app/src/agent/payees.ts";
import { agentVault, type Outcome } from "../app/src/agent/planner.ts";
import { loadAi } from "../app/src/ai/settings.ts";
import { AuditDb } from "../app/src/audit/db.ts";
import { chainByDomain } from "../app/src/cctp/chains.ts";
import { trackCctp } from "../app/src/cctp/iris.ts";
import { loadConfig } from "../app/src/config.ts";
import { handleEmail } from "../app/src/mail/handle.ts";
import { Inbox } from "../app/src/mail/imap.ts";
import { mailer } from "../app/src/mail/smtp.ts";
import { readState } from "../app/src/ops/state.ts";
import { friendlyError } from "../app/src/stellar/errors.ts";
import { sleep, StellarClient } from "../app/src/stellar/tx.ts";
import { Vault } from "../app/src/stellar/vault.ts";

const EVERY_MS = 20_000;
/** A refusal recorded on-chain costs a little XLM. Below this, say so. */
const LOW_XLM = 50;
const say = (s: string) => console.log(`${new Date().toISOString().slice(11, 19)}  ${s}`);

const cfg = loadConfig("agent");
if (!cfg.mail.on) {
  console.log("Live email is off. To turn it on, fill in the WARDEN_MAIL_ settings in .env and set LIVE_EMAIL=on. See docs/LIVE-EMAIL.md.");
  process.exit(0);
}
if (cfg.mail.missing.length) {
  console.error(`Live email is on, but .env is missing: ${cfg.mail.missing.join(", ")}.`);
  process.exit(1);
}
const agent = Keypair.fromSecret(cfg.secrets.agent);
const client = new StellarClient(cfg);
const db = AuditDb.open(cfg.dataDir);
// Emails that were being handled when Warden last stopped: never retried, but not left hanging.
db.db.prepare("UPDATE mail_log SET outcome = 'error', note = 'Warden stopped while handling this' WHERE outcome = 'reading'").run();
const send = mailer(cfg.mail, cfg.secrets.mailPass);
const inbox = new Inbox(cfg.mail, cfg.secrets.mailPass, db);

let xlmAt = 0;
async function checkXlm(): Promise<void> {
  if (Date.now() - xlmAt < 10 * 60_000) return;
  xlmAt = Date.now();
  const a = await client.horizon.loadAccount(agent.publicKey());
  const xlm = Number(a.balances.find((b) => b.asset_type === "native")?.balance ?? 0);
  if (xlm < LOW_XLM) say(`WARNING: the AI's account has ${xlm.toFixed(1)} test XLM left. Refusals stop being recorded when it runs out. Run: npm run topup`);
}

/** A payment to another chain is finished by Circle a little later. */
async function followMint(o: Outcome): Promise<void> {
  const c = o.status === "bridging" && o.dest?.kind === "cctp" ? chainByDomain(o.dest.domain) : null;
  if (!c || !o.tx) return;
  const r = await trackCctp(cfg.irisUrl, o.tx.hash);
  if (r.stage !== "forwarded" || !r.mintTxHash) return say(`Circle has not finished a payment to ${c.name} yet (${r.stage}).`);
  db.addTx({ actionId: o.actionId, chain: c.id, role: "cctp_mint", hash: r.mintTxHash, status: "success" });
  db.setInvoiceStatus(o.invoiceId, "paid");
  db.audit("cctp_forwarded", { burn: o.tx.hash, mint: r.mintTxHash, chain: c.id, seconds: r.seconds }, o.invoiceId, o.actionId);
}

let stop = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    if (stop) process.exit(1);
    stop = true;
    say("Stopping after the current email…");
  });
}

say(`Reading ${cfg.mail.user} every ${EVERY_MS / 1000} s. ${loadAi(cfg.dataDir) ? "An AI model reads the emails" : "No AI key is set, so fixed rules read the emails"}. ${send ? "New bank details are confirmed by email with suppliers that have an address on file" : "Confirm-by-email is off (no WARDEN_SMTP_HOST)"}. Ctrl+C stops it.`);
let failures = 0;
while (!stop) {
  try {
    await inbox.visit(async (mail) => {
      if (stop) throw new Error("stopping"); // the rest is picked up next time
      const now = loadConfig("agent"); // the demo may have moved to a new vault
      const vault = new Vault(client, now.vaultId as string, agent.publicKey(), now.usdcSac);
      const ai = loadAi(now.dataDir);
      const r = await handleEmail(
        {
          planner: {
            vault: agentVault(vault, agent),
            db,
            suppliers: loadSuppliers(undefined, path.join(now.dataDir, "suppliers.json")),
            orders: loadOrders(Math.max(1, readState(now.dataDir, now.networkPassphrase).demoRuns)),
          },
          proveRefusals: now.proveRefusals,
          mail: now.mail,
          send,
          ai: ai ? { provider: ai.provider, key: ai.key, model: ai.model } : null,
        },
        mail,
      );
      const link = r.result?.tx ? `  ${r.result.tx.url}` : "";
      if (r.outcome !== "seen") say(`Email: ${r.result ? r.result.status.toUpperCase() : r.outcome}${r.why ? ` (${r.why})` : ""}${link}`);
      if (r.result) void followMint(r.result).catch((e: unknown) => say(`Following a cross-chain payment failed: ${friendlyError(e)}`));
    });
    db.setMeta("mail_last_visit", new Date().toISOString());
    failures = 0;
    await checkXlm().catch(() => undefined);
  } catch (e) {
    if (stop) break;
    failures++;
    const login = (e as { authenticationFailed?: boolean }).authenticationFailed === true;
    say(login ? "The mail server refused the login. Check WARDEN_MAIL_USER and the app password in .env." : `Could not read the mailbox: ${(e as Error).message}. Trying again.`);
    if (login) break; // retrying a wrong password can lock the mailbox
    await inbox.close();
  }
  for (let t = 0; t < EVERY_MS * Math.min(2 ** failures, 15) && !stop; t += 500) await sleep(500);
}
await inbox.close();
db.close();
process.exit(stop ? 0 : 1);
