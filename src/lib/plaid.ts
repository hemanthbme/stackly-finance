import type { AccountCategory } from "./finance";

export interface ConnectedReading { account_id: string | null; current_balance: number | null; last_synced_at: string | null }
export function canMapPlaid(category: AccountCategory) {
  return !["rsu", "fsa", "other_asset"].includes(category);
}

// Plaid current is already positive for amounts owed on both credit and loan
// accounts. Negative credit/loan balances are lender credits, which Stackly's
// liability model cannot represent without inverting their meaning: leave blank.
export function plaidBalance(type: string | null, subtype: string | null, current: number | null | undefined): number | null {
  if (current == null || !Number.isFinite(current)) return null;
  if ((type === "credit" || type === "loan") && current < 0) return null;
  if (type !== "depository" && type !== "credit" && type !== "loan" && type !== "investment") return null;
  void subtype;
  // Weekly entry stores absolute balances for existing account types; an
  // overdraft cannot safely be represented there either.
  return current < 0 ? null : current;
}
export function mappingCompatible(category: AccountCategory, type: string | null) {
  if (!canMapPlaid(category)) return false;
  if (["credit_card"].includes(category)) return type === "credit";
  if (["car_loan", "mortgage", "student_loan", "personal_loan", "other_liability"].includes(category)) return type === "loan";
  if (["checking", "savings"].includes(category)) return type === "depository";
  return type === "investment";
}
export function buildPlaidPrefill(accounts: { id: string; category: AccountCategory }[], readings: ConnectedReading[]) {
  const values: Record<string, string> = {};
  const ages: Record<string, string> = {};
  for (const account of accounts) {
    if (!canMapPlaid(account.category)) continue;
    const reading = readings.find((r) => r.account_id === account.id);
    values[account.id] = "";
    if (reading?.current_balance != null && Number.isFinite(reading.current_balance) && reading.current_balance >= 0 && reading.last_synced_at) {
      values[account.id] = String(reading.current_balance);
      ages[account.id] = reading.last_synced_at;
    }
  }
  return { values, ages };
}
export function readingAge(time: string | null, now = Date.now()) {
  if (!time) return "not synced yet";
  const hours = Math.max(0, (now - new Date(time).getTime()) / 3600000);
  if (hours < 1) return "just now";
  if (hours < 24) return `${Math.floor(hours)} ${Math.floor(hours) === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}
export function isStaleReading(time: string, now = Date.now()) { return now - new Date(time).getTime() > 86400000; }