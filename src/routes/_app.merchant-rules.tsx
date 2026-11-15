import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RequireHousehold } from "@/components/RequireHousehold";
import { useHousehold } from "@/lib/household-context";
import { useMembers } from "@/lib/data-hooks";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { Trash2, Tags } from "lucide-react";
import { SPENDING_CATEGORIES } from "@/lib/finance";

export const Route = createFileRoute("/_app/merchant-rules")({
  head: () => ({ meta: [
    { title: "Merchant Rules — Stackly" },
    { name: "description", content: "Merchant Rules for your Stackly household finance account." },
    { property: "og:title", content: "Merchant Rules — Stackly" },
    { property: "og:description", content: "Merchant Rules for your Stackly household finance account." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary_large_image" },
  ] }),
  component: () => (
    <RequireHousehold>
      <MerchantRulesPage />
    </RequireHousehold>
  ),
});

const card = "rounded-2xl border border-border bg-card shadow-card";

interface Rule {
  id: string;
  merchant_key: string;
  category: string;
  custom_category_id: string | null;
  is_fixed: boolean;
  member_id: string | null;
  hit_count: number;
}
interface CustomCategory {
  id: string;
  name: string;
  is_active: boolean;
}

function MerchantRulesPage() {
  const { active } = useHousehold();
  const { data: members } = useMembers();
  const [rules, setRules] = useState<Rule[]>([]);
  const [cats, setCats] = useState<CustomCategory[]>([]);
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!active) return;
    setLoading(true);
    const [r, c] = await Promise.all([
      supabase
        .from("merchant_rules")
        .select("*")
        .eq("household_id", active.id)
        .order("hit_count", { ascending: false }),
      supabase
        .from("transaction_categories")
        .select("id,name,is_active")
        .eq("household_id", active.id),
    ]);
    setRules((r.data ?? []) as Rule[]);
    setCats((c.data ?? []) as CustomCategory[]);
    setLoading(false);
  }, [active?.id]);

  useEffect(() => {
    load();
  }, [load]);

  const options = useMemo(
    () => [
      ...SPENDING_CATEGORIES.map((c) => ({ value: c.value as string, label: c.label })),
      ...cats.filter((c) => c.is_active).map((c) => ({ value: `custom:${c.id}`, label: c.name })),
    ],
    [cats],
  );

  const valueOf = (r: Rule) =>
    r.custom_category_id ? `custom:${r.custom_category_id}` : r.category;

  const patch = async (r: Rule, next: Partial<Rule>) => {
    setRules((prev) => prev.map((x) => (x.id === r.id ? { ...x, ...next } : x)));
    const { error } = await supabase
      .from("merchant_rules")
      .update(next as any)
      .eq("id", r.id);
    if (error) {
      toast.error(error.message);
      load();
    }
  };

  const setCategory = (r: Rule, v: string) => {
    const isCustom = v.startsWith("custom:");
    patch(r, {
      category: isCustom ? "other" : v,
      custom_category_id: isCustom ? v.slice(7) : null,
    });
  };

  const remove = async (r: Rule) => {
    if (!confirm(`Forget the rule for ${r.merchant_key}?`)) return;
    const { error } = await supabase.from("merchant_rules").delete().eq("id", r.id);
    if (error) return toast.error(error.message);
    setRules((prev) => prev.filter((x) => x.id !== r.id));
    toast.success("Rule removed");
  };

  const filtered = rules.filter((r) => r.merchant_key.toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-bold">Merchant rules</h1>
        <p className="text-sm text-muted-foreground">
          Everything the importer has learned. Change or remove anything here and future imports
          follow your edit.
        </p>
      </div>

      <div className={`${card} p-5`}>
        <div className="mb-4 flex items-center gap-2">
          <Tags className="h-4 w-4 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search merchants…"
            className="max-w-xs"
          />
          <div className="ml-auto text-xs text-muted-foreground">
            {rules.length} rule{rules.length === 1 ? "" : "s"}
          </div>
        </div>

        {loading && <div className="text-sm text-muted-foreground">Loading…</div>}
        {!loading && filtered.length === 0 && (
          <div className="text-sm text-muted-foreground">
            No rules yet. Categorize a few rows on the statement import page and they appear here.
          </div>
        )}

        <div className="space-y-2">
          {filtered.map((r) => (
            <div
              key={r.id}
              className="grid items-center gap-2 rounded-xl border border-border px-3 py-2 md:grid-cols-[1fr_170px_auto_150px_auto_auto]"
            >
              <div className="truncate text-sm font-medium">{r.merchant_key}</div>
              <Select value={valueOf(r)} onValueChange={(v) => setCategory(r, v)}>
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {options.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="flex items-center gap-2">
                <Switch checked={r.is_fixed} onCheckedChange={(v) => patch(r, { is_fixed: v })} />
                <span className="text-xs text-muted-foreground">Fixed</span>
              </div>
              <Select
                value={r.member_id ?? "__none"}
                onValueChange={(v) => patch(r, { member_id: v === "__none" ? null : v })}
              >
                <SelectTrigger className="h-9">
                  <SelectValue placeholder="Member" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none">No member</SelectItem>
                  {members.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="text-xs text-muted-foreground">used {r.hit_count}×</div>
              <Button size="icon" variant="ghost" onClick={() => remove(r)}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
