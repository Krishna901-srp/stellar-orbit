// Reads Warden's mailbox every 20 seconds and runs each new email through the
// vault. Used by `npm run inbox` and, when live email is on, by the desktop app.
// Holds the agent's key only. Never retries a refused login: that can lock a mailbox.
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { loadOrders } from "../agent/orders.ts";
import { loadSuppliers } from "../agent/payees.ts";
import { agentVault, type Outcome } from "../agent/planner.ts";
import { loadAi } from "../ai/settings.ts";
import { AuditDb } from "../audit/db.ts";
import { chainByDomain } from "../cctp/chains.ts";
import { trackCctp } from "../cctp/iris.ts";
import { loadConfig } from "../config.ts";
import { readState } from "../ops/state.ts";
import { friendlyError } from "../stellar/errors.ts";
import { sleep, StellarClient } from "../stellar/tx.ts";
import { Vault } from "../stellar/vault.ts";
import { handleEmail } from "./handle.ts";
import { Inbox } from "./imap.ts";
import { mailer } from "./smtp.ts";

export const EVERY_MS = 20_000;
/** A refusal recorded on-chain costs a little XLM. Below this, say so. */
const LOW_XLM = 50;

export interface InboxStatus {
  running: boolean;
  since: string | null;
  lastVisit: string | null;
  /** Why it stopped or what went wrong last, in plain words. */
  problem: string | null;
}

export class InboxRunner {
  private stopping = false;
  private loop: Promise<void> | null = null;
  private readonly say: (s: string) => void;
  private state: InboxStatus = { running: false, since: null, lastVisit: null, problem: null };

  constructor(say: (s: string) => void = () => undefined) {
    this.say = say;
  }

  status(): InboxStatus {
    return { ...this.state };
  }

  /** Starts reading if live email is on and complete. Returns why not, otherwise null. */
  start(): string | null {
    if (this.loop) return null;
    const cfg = loadConfig("agent");
    if (!cfg.mail.on) return "Live email is off.";
    if (cfg.mail.missing.length) return `Live email is missing: ${cfg.mail.missing.join(", ")}.`;
    this.stopping = false;
    this.state = { running: true, since: new Date().toISOString(), lastVisit: null, problem: null };
    this.loop = this.run().finally(() => {
      this.loop = null;
      this.state.running = false;
    });
    return null;
  }

  /** Finishes the email in hand, then stops. */
  async stop(): Promise<void> {
    this.stopping = true;
    await this.loop;
  }

  /** Waits for the loop to end. True if it was asked to stop, false if it gave up (a refused login). */
  async done(): Promise<boolean> {
    await this.loop;
    return this.stopping;
  }

  private async run(): Promise<void> {
    const cfg = loadConfig("agent");
    const agent = Keypair.fromSecret(cfg.secrets.agent);
    const client = new StellarClient(cfg);
    const db = AuditDb.open(cfg.dataDir);
    // Emails that were being handled when Warden last stopped: never retried, but not left hanging.
    db.db.prepare("UPDATE mail_log SET outcome = 'error', note = 'Warden stopped while handling this' WHERE outcome = 'reading'").run();
    const send = mailer(cfg.mail, cfg.secrets.mailPass);
    const inbox = new Inbox(cfg.mail, cfg.secrets.mailPass, db);
    const say = this.say;

    let xlmAt = 0;
    const checkXlm = async (): Promise<void> => {
      if (Date.now() - xlmAt < 10 * 60_000) return;
      xlmAt = Date.now();
      const a = await client.horizon.loadAccount(agent.publicKey());
      const xlm = Number(a.balances.find((b) => b.asset_type === "native")?.balance ?? 0);
      if (xlm < LOW_XLM) say(`WARNING: the AI's account has ${xlm.toFixed(1)} test XLM left. Refusals stop being recorded when it runs out. Run: npm run topup`);
    };

    /** A payment to another chain is finished by Circle a little later. */
    const followMint = async (o: Outcome): Promise<void> => {
      const c = o.status === "bridging" && o.dest?.kind === "cctp" ? chainByDomain(o.dest.domain) : null;
      if (!c || !o.tx) return;
      const r = await trackCctp(cfg.irisUrl, o.tx.hash);
      if (r.stage !== "forwarded" || !r.mintTxHash) return say(`Circle has not finished a payment to ${c.name} yet (${r.stage}).`);
      db.addTx({ actionId: o.actionId, chain: c.id, role: "cctp_mint", hash: r.mintTxHash, status: "success" });
      db.setInvoiceStatus(o.invoiceId, "paid");
      db.audit("cctp_forwarded", { burn: o.tx.hash, mint: r.mintTxHash, chain: c.id, seconds: r.seconds }, o.invoiceId, o.actionId);
    };

    say(`Reading ${cfg.mail.user} every ${EVERY_MS / 1000} s. ${loadAi(cfg.dataDir) ? "An AI model reads the emails" : "No AI key is set, so fixed rules read the emails"}. ${send ? "New bank details are confirmed by email." : "No SMTP server is set, so Warden won't email suppliers."}`);
    let failures = 0;
    try {
      while (!this.stopping) {
        try {
          await inbox.visit(async (mail) => {
            if (this.stopping) throw new Error("stopping"); // the rest is picked up next time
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
          const at = new Date().toISOString();
          db.setMeta("mail_last_visit", at);
          this.state.lastVisit = at;
          this.state.problem = null;
          failures = 0;
          await checkXlm().catch(() => undefined);
        } catch (e) {
          if (this.stopping) break;
          failures++;
          const login = (e as { authenticationFailed?: boolean }).authenticationFailed === true;
          const problem = login ? "The mail server refused the address or the app password." : `Could not read the mailbox: ${(e as Error).message}. Trying again.`;
          this.state.problem = problem;
          say(problem);
          if (login) break; // retrying a wrong password can lock the mailbox
          await inbox.close();
        }
        for (let t = 0; t < EVERY_MS * Math.min(2 ** failures, 15) && !this.stopping; t += 500) await sleep(500);
      }
    } finally {
      await inbox.close();
      db.close();
    }
  }
}
