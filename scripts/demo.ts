// npm run demo — the 9-row story on Stellar testnet: three invoices paid (one on
// Base via Circle), one big invoice approved by the owner, five scams refused by
// the vault on-chain, and a leaked AI key that cannot change the rules.
// The story lives in app/src/ops/demo.ts, shared with the desktop app.
import { runDemo } from "../app/src/ops/demo.ts";
import { SETUP_STEPS } from "../app/src/ops/setup.ts";
import { friendlyError } from "../app/src/stellar/errors.ts";

try {
  const r = await runDemo({
    log: (s) => console.log(s),
    setup: {
      step: (id, title) => console.log(`\n[${SETUP_STEPS.findIndex((s) => s.id === id)}] ${title}`),
      info: (text) => console.log(`    ${text}`),
    },
  });
  process.exit(r.ok === r.total ? 0 : 1);
} catch (e) {
  console.error(`\nDemo stopped: ${friendlyError(e)}`);
  process.exit(1);
}
