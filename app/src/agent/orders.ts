// Three-way match: invoice against purchase order against goods received. Plain
// code, no AI. It covers what the vault cannot see: an APPROVED supplier billing
// for something you never ordered, never received, or already paid for.
// It runs in the app, so it only ever holds a payment the vault would allow. It
// is not a vault rule: someone holding the AI's key could skip it.
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../config.ts";
import { fromUnits, toUnits } from "../stellar/codec.ts";
import type { Units } from "./types.ts";

export interface PurchaseOrder {
  /** As written on the order, e.g. "PO-301-R7". */
  po: string;
  /** Supplier slug, as in the vault's label ("ACME"). */
  supplier: string;
  what: string;
  amount: Units;
  /** Goods receipt: someone confirmed the delivery. */
  received: boolean;
}

/** Sample orders for the demo. {{RUN}} gives every demo run its own set, like the invoice numbers. */
export function loadOrders(run: number, file = path.join(ROOT, "fixtures/orders.json")): PurchaseOrder[] {
  const rows = JSON.parse(fs.readFileSync(file, "utf8").replaceAll("{{RUN}}", String(run))) as (Omit<PurchaseOrder, "amount"> & { amount: string })[];
  return rows.map((r) => ({ ...r, amount: toUnits(r.amount) }));
}

/** "PO-301-R7", "po 301 R7" and "purchase order 301-R7" → "301R7". */
export function normaliseOrderNo(raw: string): string {
  return raw.toUpperCase().trim().replace(/^(?:PURCHASE ORDER|PO)(?![A-Z])/, "").replace(/[^A-Z0-9]/g, "");
}

/** Key under which money billed against an order is counted. */
export const orderKey = (supplier: string, orderNo: string) => `${supplier}/${normaliseOrderNo(orderNo)}`;

/** Why the invoice does not match an order, in one or two sentences; null when it matches. */
export function orderProblem(
  inv: { supplier: string | null; orderNo: string | null; owed: Units },
  orders: PurchaseOrder[],
  billedOn: (key: string) => Units,
): string | null {
  if (!inv.orderNo) return "The invoice names no purchase order.";
  const key = inv.supplier ? orderKey(inv.supplier, inv.orderNo) : null;
  const order = key ? orders.find((o) => orderKey(o.supplier, o.po) === key) : undefined;
  if (!key || !order) return `You have no purchase order ${inv.orderNo} with this supplier.`;
  if (!order.received) return `The goods on ${order.po} (${order.what}) are not marked as received.`;
  const billed = billedOn(key);
  if (billed + inv.owed > order.amount) {
    const before = billed > 0n ? `, and ${fromUnits(billed)} USDC of it is already billed` : "";
    return `${order.po} (${order.what}) is for ${fromUnits(order.amount)} USDC${before}. This invoice asks for ${fromUnits(inv.owed)} USDC.`;
  }
  return null;
}
