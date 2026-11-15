import type { Account } from "@/lib/data-hooks";
import { fmtMoneyExact } from "@/lib/finance";
import { fsaPace } from "@/lib/account-tracking";
import { useProfile } from "@/lib/profile-context";
import { todayInTz } from "@/lib/tz";

export function FsaCards({ accounts, balances }: {
  accounts: Account[];
  balances: Map<string, { current: number }>;
}) {
  const { profile } = useProfile();
  const today = todayInTz(profile?.user_timezone || "UTC");
  const fsas = accounts.filter((a) => a.category === "fsa" && a.is_active);
  if (!fsas.length) return null;
  return <div className="grid gap-4 md:grid-cols-2">
    {fsas.map((a) => {
      const balance = balances.get(a.id)?.current ?? 0;
      const pace = a.use_by_date ? fsaPace(balance, a.use_by_date, today) : null;
      const tone = pace?.tone === "destructive" ? "text-destructive border-destructive/40" : pace?.tone === "warning" ? "text-warning border-warning/40" : "text-foreground border-border";
      return <div key={a.id} className={`rounded-2xl border bg-card p-5 shadow-card ${tone}`}>
        <h3 className="font-display text-lg font-semibold">{a.name} · FSA</h3>
        <div className="mt-2 text-2xl font-bold">{fmtMoneyExact(balance)} <span className="text-sm font-normal">remaining to spend</span></div>
        <div className="mt-2 text-sm">{!pace ? "No use by date" : pace.passed ? "Deadline passed" : pace.days === 0 ? "Due today" : `${pace.days} days left · ${fmtMoneyExact(pace.daily ?? 0)}/day to use it all`}</div>
        {a.use_by_date && <div className="mt-1 text-xs text-muted-foreground">Use by {a.use_by_date}</div>}
      </div>;
    })}
  </div>;
}