// "What's different from last time", drawn the same on the dashboard and the public page.
import { h, stamp } from "./h.js";

const SEVERITY = { danger: ["refused", "Danger"], warn: ["waiting", "Warning"], info: ["held", "Note"] };

/** What is different from this supplier's past invoices. Null means it was read before the X-ray existed. */
export function xraySection(findings) {
  if (!findings) return "";
  return h(
    "div",
    { class: "xray" },
    h("p", { class: "label" }, "What's different from last time"),
    findings.length
      ? h("ul", {}, findings.map((f) => h("li", {}, stamp(...SEVERITY[f.severity]), h("span", {}, f.text))))
      : h("p", { class: "small" }, "Nothing unusual."),
  );
}

/** Live email: who read it. The fixed rules are only used when no AI key is connected. */
export function readerLine(reading) {
  if (!reading?.reader) return "";
  const who = reading.reader === "ai" ? "Read by an AI model." : "Read by fixed rules: no AI is connected right now.";
  return h("p", { class: "small" }, reading.terms ? `${who} Discount offered: ${reading.terms}.` : who);
}
