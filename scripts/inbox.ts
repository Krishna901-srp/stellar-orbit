// npm run inbox — reads Warden's mailbox and runs each email through the vault.
// Holds the agent's key only. Off unless LIVE_EMAIL=on in .env.
// The loop lives in app/src/mail/runner.ts, shared with the desktop app.
import { loadConfig } from "../app/src/config.ts";
import { InboxRunner } from "../app/src/mail/runner.ts";

const say = (s: string) => console.log(`${new Date().toISOString().slice(11, 19)}  ${s}`);

const cfg = loadConfig("agent");
if (!cfg.mail.on) {
  console.log("Live email is off. To turn it on, open Email in the dashboard (or fill in the WARDEN_MAIL_ settings in .env and set LIVE_EMAIL=on). See docs/LIVE-EMAIL.md.");
  process.exit(0);
}
if (cfg.mail.missing.length) {
  console.error(`Live email is on, but .env is missing: ${cfg.mail.missing.join(", ")}.`);
  process.exit(1);
}

const runner = new InboxRunner(say);
let stopping = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    if (stopping) process.exit(1);
    stopping = true;
    say("Stopping after the current email…");
    void runner.stop();
  });
}
const why = runner.start();
if (why) {
  console.error(why);
  process.exit(1);
}
process.exit((await runner.done()) ? 0 : 1);
