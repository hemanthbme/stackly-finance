import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { RequireHousehold } from "@/components/RequireHousehold";
import { useHousehold } from "@/lib/household-context";
import { useAccounts } from "@/lib/data-hooks";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Banknote, Link2, Plug, RefreshCw, Unplug } from "lucide-react";
import { accountLabel, fmtMoney } from "@/lib/finance";
import { mappingCompatible, readingAge } from "@/lib/plaid";
import { openPlaidLink } from "@/lib/plaid-link";
import { plaidLinkTokenCreate, plaidItemExchange, plaidBalanceSync, plaidItemRemove, plaidAccountMap } from "@/lib/plaid.functions";
import type { Database } from "@/integrations/supabase/types";

export const Route = createFileRoute("/_app/connected")({
  head: () => ({ meta: [
    { title: "Connected banks — Stackly" },
    { name: "description", content: "Manage your household’s Sandbox bank connections and reviewed weekly balances in Stackly." },
    { property: "og:title", content: "Connected banks — Stackly" },
    { property: "og:description", content: "Manage Sandbox bank connections and optional household account mappings." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary_large_image" },
  ] }),
  component: () => <RequireHousehold><ConnectedPage /></RequireHousehold>,
});
type Inst = Pick<Database["public"]["Tables"]["connected_institutions"]["Row"], "id" | "institution_name" | "status" | "last_synced_at" | "error_code">;
type ConnAcct = Database["public"]["Tables"]["connected_accounts"]["Row"];
type SyncLog = Database["public"]["Tables"]["sync_log"]["Row"];
function ConnectedPage() {
  const { active } = useHousehold();
  const { data: accounts } = useAccounts();
  const [insts, setInsts] = useState<Inst[]>([]);
  const [accts, setAccts] = useState<ConnAcct[]>([]);
  const [logs, setLogs] = useState<SyncLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const createLink = useServerFn(plaidLinkTokenCreate);
  const exchange = useServerFn(plaidItemExchange);
  const sync = useServerFn(plaidBalanceSync);
  const remove = useServerFn(plaidItemRemove);
  const map = useServerFn(plaidAccountMap);
  const load = async () => {
    if (!active) return;
    const [institutions, discovered, history] = await Promise.all([
      supabase.from("connected_institutions").select("id,institution_name,status,last_synced_at,error_code").eq("household_id", active.id).order("created_at"),
      supabase.from("connected_accounts").select("*").eq("household_id", active.id).order("name"),
      supabase.from("sync_log").select("*").eq("household_id", active.id).order("started_at", { ascending: false }).limit(20),
    ]);
    const error = institutions.error || discovered.error || history.error;
    if (error) toast.error(error.message);
    setInsts(institutions.data ?? []); setAccts(discovered.data ?? []); setLogs(history.data ?? []); setLoading(false);
  };
  useEffect(() => { setInsts([]); setAccts([]); setLogs([]); setLoading(true); void load(); }, [active?.id]);
  const perform = async (action: () => Promise<void>) => {
    setBusy(true);
    try { await action(); await load(); } catch (error) { toast.error(error instanceof Error ? error.message : "Could not complete bank request"); }
    finally { setBusy(false); }
  };
  const connect = (institutionId?: string) => perform(async () => {
    if (!active) return;
    const { linkToken } = await createLink({ data: { householdId: active.id, institutionId } });
    const publicToken = await openPlaidLink(linkToken);
    if (publicToken === null) return;
    if (institutionId) {
      const result = await sync({ data: { householdId: active.id, institutionId } });
      toast[result.status === "success" ? "success" : "warning"](`Reconnection: ${result.status}`);
    } else {
      const result = await exchange({ data: { householdId: active.id, publicToken } });
      toast.success(`Bank connected · ${result.accountsDiscovered} accounts discovered`);
    }
  });
  return <div className="space-y-6">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="font-display text-3xl font-bold">Connected Accounts</h1><p className="mt-1 text-sm text-warning">Sandbox · test banks only</p></div>
      <Button disabled={busy} onClick={() => connect()}><Plug className="mr-2 h-4 w-4" />{busy ? "Connecting…" : "Connect a bank"}</Button>
    </div>
    {!loading && insts.length === 0 && <div className="border border-dashed border-border py-12 text-center"><Banknote className="mx-auto h-10 w-10 text-muted-foreground" /><h2 className="mt-4 font-display text-xl">No connected banks</h2></div>}
    {insts.map((inst) => <section key={inst.id} className="rounded-2xl border border-border bg-card p-5 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div><h2 className="flex items-center gap-2 font-display text-xl"><Link2 className="h-4 w-4 text-primary" />{inst.institution_name}</h2><p className="mt-1 text-sm text-muted-foreground">{inst.status.replaceAll("_", " ")} · {inst.last_synced_at ? `synced ${readingAge(inst.last_synced_at)}` : "not synced yet"}</p></div>
        {inst.status !== "removed" && <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => perform(async () => { if (!active) return; const result = await sync({ data: { householdId: active.id, institutionId: inst.id } }); toast[result.status === "success" ? "success" : "warning"](`${result.accountsSynced} balances synced · ${result.status}${result.errorCode ? ` (${result.errorCode})` : ""}`); })}><RefreshCw className="mr-1 h-4 w-4" />Sync balances</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { if (!window.confirm("Disconnect this bank? Future syncing stops, but all accounts and snapshot history are kept.")) return; void perform(async () => { if (!active) return; await remove({ data: { householdId: active.id, institutionId: inst.id } }); toast.success("Disconnected · history kept"); }); }}><Unplug className="mr-1 h-4 w-4" />Disconnect</Button>
        </div>}
      </div>
      {inst.status === "login_required" && <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-l-2 border-warning bg-warning/10 p-3 text-sm"><span>Your bank needs you to sign in again.</span><Button variant="outline" size="sm" disabled={busy} onClick={() => connect(inst.id)}>Reconnect</Button></div>}
      {inst.status !== "removed" && <div className="mt-5 divide-y divide-border">
        {accts.filter((a) => a.institution_id === inst.id).map((a) => <div key={a.id} className="flex flex-wrap items-center gap-3 py-3">
          <div className="min-w-0 flex-1"><p className="font-medium">{a.name}</p><p className="text-xs text-muted-foreground">{[a.type, a.subtype].filter(Boolean).join(" · ")}{a.mask ? ` · •••${a.mask}` : ""}</p></div>
          <span className="font-mono text-sm">{a.current_balance == null ? "—" : fmtMoney(Number(a.current_balance))}</span>
          <Select value={a.account_id ?? "none"} disabled={busy} onValueChange={(value) => perform(async () => { if (!active) return; await map({ data: { householdId: active.id, connectedAccountId: a.id, accountId: value === "none" ? null : value } }); toast.success("Account mapping saved"); })}>
            <SelectTrigger className="w-full sm:w-64" aria-label={`Link ${a.name} to Stackly account`}><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="none">Don’t link this account</SelectItem>{accounts.filter((account) => account.is_active && mappingCompatible(account.category, a.type)).map((account) => <SelectItem key={account.id} value={account.id} disabled={accts.some((other) => other.id !== a.id && other.account_id === account.id)}>{accountLabel(account)}</SelectItem>)}</SelectContent>
          </Select>
        </div>)}
      </div>}
      {logs.some((log) => log.institution_id === inst.id) && <details className="mt-4 border-t border-border pt-3 text-sm"><summary className="cursor-pointer text-muted-foreground">Sync history</summary><ul className="mt-2 space-y-2">{logs.filter((log) => log.institution_id === inst.id).map((log) => <li key={log.id} className="flex flex-wrap justify-between gap-2"><span>{readingAge(log.started_at)}</span><span>{log.status} · {log.accounts_synced} accounts{log.error_code ? ` · ${log.error_code}` : ""}</span></li>)}</ul></details>}
    </section>)}
  </div>;
}
