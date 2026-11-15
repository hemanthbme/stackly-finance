import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fmtMoneyExact } from "@/lib/finance";
import { rsuValue } from "@/lib/account-tracking";

export function RsuSnapshotFields({ id, shares, price, onChange }: {
  id: string; shares: string; price: string;
  onChange: (shares: string, price: string) => void;
}) {
  const value = rsuValue(shares, price);
  return <div className="min-w-0 space-y-2">
    <div className="space-y-1"><Label htmlFor={`${id}-shares`}>Shares vested</Label><Input id={`${id}-shares`} type="number" min="0" step="any" required value={shares} onChange={(e) => onChange(e.target.value, price)} /></div>
    <div className="space-y-1"><Label htmlFor={`${id}-price`}>Friday close price (manual)</Label><Input id={`${id}-price`} type="number" min="0" step="any" required value={price} onChange={(e) => onChange(shares, e.target.value)} /></div>
    {value !== null && <div className="text-xs text-muted-foreground break-words">{Number(shares).toLocaleString("en-US")} shares x {fmtMoneyExact(Number(price))} = {fmtMoneyExact(value)}</div>}
  </div>;
}