export function rsuValue(shares: string, price: string): number | null {
  if (!shares.trim() || !price.trim()) return null;
  const count = Number(shares), close = Number(price);
  if (!Number.isFinite(count) || !Number.isFinite(close) || count < 0 || close < 0) return null;
  const balance = count * close;
  return Number.isFinite(balance) ? balance : null;
}

export function defaultFsaDeadline(today: string): string {
  return `${today.slice(0, 4)}-12-31`;
}

export function fsaPace(balance: number, deadline: string, today: string) {
  const days = Math.round((Date.parse(`${deadline}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
  return {
    days,
    passed: days < 0,
    daily: days > 0 ? balance / days : null,
    tone: days < 7 ? "destructive" : days < 30 ? "warning" : "normal",
  };
}