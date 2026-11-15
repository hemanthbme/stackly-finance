import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useMemo, useState, useRef } from "react";
import { RequireHousehold } from "@/components/RequireHousehold";
import { useAccounts, useMembers } from "@/lib/data-hooks";
import { useHousehold } from "@/lib/household-context";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CATEGORY_LABELS, fmtMoney, isLiability, signedBalance, weekEnding, accountLabel } from "@/lib/finance";
import { rsuValue } from "@/lib/account-tracking";
import { RsuSnapshotFields } from "@/components/RsuSnapshotFields";
import { toast } from "sonner";
import { Save, TrendingDown, TrendingUp, Minus, RefreshCw } from "lucide-react";
import { plaidBalanceSync } from "@/lib/plaid.functions";
import { buildPlaidPrefill, readingAge, isStaleReading, type ConnectedReading } from "@/lib/plaid";

export const Route = createFileRoute("/_app/weekly")({
  head: () => ({ meta: [
    { title: "Weekly — Stackly" },
    { name: "description", content: "Weekly for your Stackly household finance account." },
    { property: "og:title", content: "Weekly — Stackly" },
    { property: "og:description", content: "Weekly for your Stackly household finance account." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary_large_image" },
  ] }),
  component: () => (<RequireHousehold><WeeklyPage /></RequireHousehold>),
});

function WeeklyPage() {
  const { active } = useHousehold();
  const { data: accounts } = useAccounts();
  const { data: members } = useMembers();
  const [week, setWeek] = useState(weekEnding());
  const [values, setValues] = useState<Record<string, string>>({});
  const [rsuFields, setRsuFields] = useState<Record<string, { shares: string; price: string }>>({});
  const [previous, setPrevious] = useState<Record<string, { balance: number; week_ending: string }>>({});
  const [saving, setSaving] = useState(false);
  const [filling, setFilling] = useState(false);
  const [readingTimes, setReadingTimes] = useState<Record<string, string>>({});
  const syncBalances = useServerFn(plaidBalanceSync);
  const entryContext = useRef({ householdId: active?.id, week });
  entryContext.current = { householdId: active?.id, week };

  useEffect(() => {
    (async () => {
      if (!active) return;
      const [{ data: thisWeek }, { data: prior }] = await Promise.all([
        supabase.from("weekly_snapshots").select("account_id,balance,share_count,share_price")
          .eq("household_id", active.id).eq("week_ending", week),
        supabase.from("weekly_snapshots").select("account_id,balance,week_ending,share_count,share_price")
          .eq("household_id", active.id).lt("week_ending", week)
          .order("week_ending", { ascending: false }),
      ]);
      const next: Record<string, string> = {};
      const nextRsu: Record<string, { shares: string; price: string }> = {};
      for (const a of accounts) {
        const found = (thisWeek ?? []).find((s: any) => s.account_id === a.id);
        next[a.id] = found ? String(found.balance) : "";
        if (a.category === "rsu") {
          const source = found ?? (prior ?? []).find((s) => s.account_id === a.id);
          const shares = source?.share_count == null ? "" : String(source.share_count);
          const price = source?.share_price == null ? "" : String(source.share_price);
          nextRsu[a.id] = { shares, price };
          const value = rsuValue(shares, price);
          next[a.id] = value === null ? "" : String(value);
        }
      }
      setValues(next);
      setRsuFields(nextRsu);
      setReadingTimes({});

      const prevMap: Record<string, { balance: number; week_ending: string }> = {};
      for (const row of (prior ?? []) as any[]) {
        if (!prevMap[row.account_id]) {
          prevMap[row.account_id] = { balance: Number(row.balance), week_ending: row.week_ending };
        }
      }
      setPrevious(prevMap);
    })();
  }, [week, active?.id, accounts]);

  const fillConnected = async () => {
    if (!active) return;
    const householdId = active.id;
    const selectedWeek = week;
    setFilling(true);
    try {
      const { data: institutions, error } = await supabase.from("connected_institutions")
        .select("id,status").eq("household_id", householdId).neq("status", "removed");
      if (error) throw error;
      if (!institutions?.length) { toast.info("No connected banks yet"); return; }
      const readings: ConnectedReading[] = [];
      let failures = 0;
      for (const institution of institutions) {
        try {
          const result = await syncBalances({ data: { householdId, institutionId: institution.id } });
          readings.push(...result.readings);
          if (result.status !== "success") failures++;
        } catch { failures++; }
      }
      if (entryContext.current.householdId !== householdId || entryContext.current.week !== selectedWeek) return;
      const prefill = buildPlaidPrefill(accounts, readings);
      setValues((current) => ({ ...current, ...prefill.values }));
      setReadingTimes(prefill.ages);
      const count = Object.keys(prefill.ages).length;
      toast[failures ? "warning" : "success"](`${count} balances filled${failures ? " · unavailable balances left blank" : ""}`);
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not fetch balances"); }
    finally { setFilling(false); }
  };
  const changeManualBalance = (id: string, value: string) => {
    setValues((current) => ({ ...current, [id]: value }));
    setReadingTimes((current) => { const next = { ...current }; delete next[id]; return next; });
  };
  const ageLabel = (id: string) => readingTimes[id] ? <p className={`mt-1 text-xs ${isStaleReading(readingTimes[id]) ? "text-warning" : "text-muted-foreground"}`}>as of {readingAge(readingTimes[id])}{isStaleReading(readingTimes[id]) ? " · older than 24 hours" : ""}</p> : null;

  const grouped = useMemo(() => {
    const map = new Map<string, typeof accounts>();
    for (const a of accounts) {
      const key = a.member_id || "joint";
      const arr = map.get(key) ?? [];
      arr.push(a); map.set(key, arr);
    }
    return Array.from(map.entries());
  }, [accounts]);

  const save = async () => {
    if (!active) return;
    for (const a of accounts.filter((a) => a.category === "rsu")) {
      const fields = rsuFields[a.id];
      if (!fields || rsuValue(fields.shares, fields.price) === null) return toast.error(`Enter non-negative shares and price for ${accountLabel(a)}`);
    }
    setSaving(true);
    const rows = accounts
      .filter((a) => values[a.id] !== undefined && values[a.id] !== "")
      .map((a) => ({
        household_id: active.id,
        account_id: a.id,
        week_ending: week,
        balance: Math.abs(Number(values[a.id])), // store positive; sign applied via category
        source: readingTimes[a.id] ? "plaid" : "manual",
        ...(a.category === "rsu" ? { share_count: Number(rsuFields[a.id]?.shares), share_price: Number(rsuFields[a.id]?.price) } : {}),
      }));
    if (rows.length === 0) { setSaving(false); return toast.error("Enter at least one balance"); }
    const { error } = await supabase.from("weekly_snapshots").upsert(rows, { onConflict: "account_id,week_ending" });
    setSaving(false);
    if (error) return toast.error(error.message);

    // Net worth milestone notifications
    const milestones = [10000, 25000, 50000, 75000, 100000, 150000, 200000, 250000, 300000, 400000, 500000, 750000, 1000000];
    const previousNet = accounts
      .filter((a) => a.include_in_net_worth)
      .reduce((s, a) => s + signedBalance(a.category, previous[a.id]?.balance ?? 0), 0);
    const newNet = accounts
      .filter((a) => a.include_in_net_worth && values[a.id] !== undefined && values[a.id] !== "")
      .reduce((s, a) => s + signedBalance(a.category, Math.abs(Number(values[a.id]))), 0);
    const hit = milestones.find((m) => previousNet < m && newNet >= m);
    if (hit) toast.success("🎉 Net worth milestone hit — you just crossed " + fmtMoney(hit) + "!", { duration: 6000 });

    toast.success(`Saved ${rows.length} balances for week ending ${week}`);
  };

  const netThisWeek = useMemo(
    () => accounts.reduce((s, a) => {
      if (!a.include_in_net_worth) return s;
      const v = Number(values[a.id]);
      if (!v || Number.isNaN(v)) return s;
      return s + signedBalance(a.category, Math.abs(v));
    }, 0),
    [accounts, values]
  );

  const rsuInputs = (id: string, suffix: string) => <RsuSnapshotFields id={`${id}-${suffix}`} shares={rsuFields[id]?.shares ?? ""} price={rsuFields[id]?.price ?? ""} onChange={(shares, price) => {
    setRsuFields((s) => ({ ...s, [id]: { shares, price } }));
    const balance = rsuValue(shares, price);
    setValues((s) => ({ ...s, [id]: balance === null ? "" : String(balance) }));
  }} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-bold">Weekly Snapshot</h1>
          <p className="text-sm text-muted-foreground">Current financial snapshot for this week — just enter the latest balance for every account.</p>
        </div>
        <div className="flex items-end gap-3">
          <div className="space-y-1.5"><Label>Week ending</Label><Input type="date" value={week} disabled={filling} onChange={(e) => setWeek(e.target.value)} /></div>
          <Button variant="outline" onClick={fillConnected} disabled={filling || saving}><RefreshCw className="mr-1 h-4 w-4" />{filling ? "Fetching…" : "Fill from connected accounts"}</Button>
          <Button onClick={save} disabled={saving || filling} className="bg-gradient-primary shadow-glow"><Save className="mr-1 h-4 w-4" />{saving ? "Saving…" : "Save snapshot"}</Button>
        </div>
      </div>

      {accounts.length === 0 ? (
        <div className="rounded-2xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
          Add at least one account first.
        </div>
      ) : (
        <div className="space-y-4">
          {grouped.map(([memberId, accts]) => (
            <div key={memberId} className="overflow-hidden rounded-2xl border border-border bg-card shadow-card">
              <div className="border-b border-border bg-muted/30 px-4 py-2.5 text-sm font-medium">
                {memberId === "joint" ? "Joint accounts" : members.find((m) => m.id === memberId)?.name ?? "Unassigned"}
              </div>
              <table className="hidden md:table w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2">Account</th>
                    <th className="px-4 py-2">Category</th>
                    <th className="px-4 py-2 w-44">Current Balance</th>
                    <th className="px-4 py-2 w-56">vs. Last Week</th>
                  </tr>
                </thead>
                <tbody>
                  {accts.map((a) => {
                    const v = values[a.id] ?? "";
                    const prev = previous[a.id];
                    const current = Number(v);
                    const hasCurrent = v !== "" && !Number.isNaN(current);
                    const liab = isLiability(a.category);
                    const rawDiff = hasCurrent && prev ? current - prev.balance : null;
                    const goodDirection = rawDiff === null ? null : (liab ? rawDiff < 0 : rawDiff > 0);
                    return (
                      <tr key={a.id} className="border-t border-border">
                        <td className="px-4 py-2 font-medium">
                          {accountLabel(a)}
                          {liab && <span className="ml-2 rounded bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium uppercase text-destructive">Liability</span>}
                        </td>
                        <td className="px-4 py-2 text-xs text-muted-foreground">{CATEGORY_LABELS[a.category]}</td>
                        <td className="px-4 py-2">
                          {a.category === "rsu" ? rsuInputs(a.id, "desktop") : <Input
                            inputMode="decimal"
                            value={v}
                            onChange={(e) => changeManualBalance(a.id, e.target.value)}
                            placeholder={prev ? String(prev.balance) : "0.00"}
                            className={hasCurrent && prev && rawDiff !== null
                              ? goodDirection ? "border-success/60" : rawDiff === 0 ? "" : "border-destructive/60"
                              : ""}
                          />}
                          {ageLabel(a.id)}
                        </td>
                        <td className="px-4 py-2 text-xs">
                          {prev ? (
                            <div className="flex flex-col">
                              <span className="text-muted-foreground">Last: {fmtMoney(prev.balance)}</span>
                              {rawDiff !== null && (
                                <span className={`inline-flex items-center gap-1 font-medium ${goodDirection ? "text-success" : rawDiff === 0 ? "text-muted-foreground" : "text-destructive"}`}>
                                  {rawDiff > 0 ? <TrendingUp className="h-3 w-3" /> : rawDiff < 0 ? <TrendingDown className="h-3 w-3" /> : <Minus className="h-3 w-3" />}
                                  {rawDiff > 0 ? "+" : ""}{fmtMoney(rawDiff)} this week
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-muted-foreground">No prior entry</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {/* Mobile cards */}
              <div className="md:hidden divide-y divide-border">
                {accts.map((a) => {
                  const v = values[a.id] ?? "";
                  const prev = previous[a.id];
                  const current = Number(v);
                  const hasCurrent = v !== "" && !Number.isNaN(current);
                  const liab = isLiability(a.category);
                  const rawDiff = hasCurrent && prev ? current - prev.balance : null;
                  const goodDirection = rawDiff === null ? null : (liab ? rawDiff < 0 : rawDiff > 0);
                  return (
                    <div key={a.id} className="p-4 space-y-2">
                      <div className="flex items-center justify-between">
                        <div className="font-medium">{accountLabel(a)}</div>
                        {liab && <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium uppercase text-destructive">Liability</span>}
                      </div>
                      <div className="text-xs text-muted-foreground">{CATEGORY_LABELS[a.category]}</div>
                      {a.category === "rsu" ? rsuInputs(a.id, "mobile") : <Input
                        inputMode="decimal"
                        value={v}
                        onChange={(e) => changeManualBalance(a.id, e.target.value)}
                        placeholder={prev ? String(prev.balance) : "0.00"}
                      />}
                      {ageLabel(a.id)}
                      {prev && (
                        <div className="text-xs">
                          <span className="text-muted-foreground">Last: {fmtMoney(prev.balance)}</span>
                          {rawDiff !== null && (
                            <span className={`ml-2 inline-flex items-center gap-1 font-medium ${goodDirection ? "text-success" : rawDiff === 0 ? "text-muted-foreground" : "text-destructive"}`}>
                              {rawDiff > 0 ? <TrendingUp className="h-3 w-3" /> : rawDiff < 0 ? <TrendingDown className="h-3 w-3" /> : <Minus className="h-3 w-3" />}
                              {rawDiff > 0 ? "+" : ""}{fmtMoney(rawDiff)} this week
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          <div className="flex justify-end text-sm text-muted-foreground">
            Net worth (entered): <span className={`ml-2 font-display text-lg font-bold ${netThisWeek >= 0 ? "text-success" : "text-destructive"}`}>{fmtMoney(netThisWeek)}</span>
          </div>
        </div>
      )}
    </div>
  );
}
