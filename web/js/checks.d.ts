// Types for checks.js, so the TypeScript tests can check it.
export type CheckState = "pass" | "fail" | "ask" | "skipped";
export interface Check { label: string; state: CheckState }
export const CHECKS: { label: string; codes: number[] }[];
export function vaultChecks(code: number | null): Check[] | null;
export function attemptChecks(a: { role: string; status: string; checkCode: number | null }): Check[] | null;
