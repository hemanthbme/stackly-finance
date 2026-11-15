import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RequireHousehold } from "@/components/RequireHousehold";
import { useHousehold } from "@/lib/household-context";
import { useProfile } from "@/lib/profile-context";
import { useAccounts, useMembers } from "@/lib/data-hooks";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { UploadCloud, ShieldCheck, Undo2, FileText, Loader2, Sparkles, Link2 } from "lucide-react";
import { accountLabel, SPENDING_CATEGORIES, fmtMoneyExact } from "@/lib/finance";
import {
  readTabularFile,
  inferColumnMap,
  inferDateOrder,
  parseTabular,
  type ColumnMap,
  type SheetData,
  type AmountSign,
} from "@/lib/import/csv";
import { parseOfx, isOfxFile } from "@/lib/import/ofx";
import type { DateOrder, ParsedTxn } from "@/lib/import/normalize";
import {
  stageFile,
  categorizeRows,
  markDuplicates,
  markTransfers,
  toSpendingEntry,
  type StagedRow,
  type MerchantRule,
  type ExistingEntry,
} from "@/lib/import/pipeline";

export const Route = createFileRoute("/_app/import")({
  head: () => ({ meta: [
    { title: "Import — Stackly" },
    { name: "description", content: "Import for your Stackly household finance account." },
    { property: "og:title", content: "Import — Stackly" },
    { property: "og:description", content: "Import for your Stackly household finance account." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary_large_image" },
  ] }),
  component: () => (
    <RequireHousehold>
      <ImportPage />
    </RequireHousehold>
  ),
});

const card = "rounded-2xl border border-border bg-card shadow-card";

interface PendingCsv {
  kind: "csv";
  file: File;
  sheet: SheetData;
  map: ColumnMap;
  dateOrder: DateOrder | null;
  amountSign: AmountSign;
  accountId: string;
  memberId: string;
  name: string;
}
interface PendingOfx {
  kind: "ofx";
  file: File;
  txns: ParsedTxn[];
  acctId: string | null;
  balance: number | null;
  balanceDate: string | null;
  accountId: string;
  memberId: string;
  name: string;
}
type Pending = PendingCsv | PendingOfx;

interface CustomCategory {
  id: string;
  name: string;
  is_active: boolean;
}
interface Batch {
  id: string;
  file_name: string;
  format: string;
  rows_parsed: number;
  rows_imported: number;
  rows_skipped_duplicate: number;
  rows_skipped_transfer: number;
  status: string;
  created_at: string;
}

function ImportPage() {
  const { active } = useHousehold();
  const { profile } = useProfile();
  const { data: accounts } = useAccounts();
  const { data: members } = useMembers();
  const tz = profile?.user_timezone || "UTC";

  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending[]>([]);
  const [rows, setRows] = useState<StagedRow[]>([]);
  const [bankCats, setBankCats] = useState<Record<string, string | undefined>>({});
  const [rules, setRules] = useState<MerchantRule[]>([]);
  const [customCats, setCustomCats] = useState<CustomCategory[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [lastResult, setLastResult] = useState<{ batchIds: string[]; imported: number } | null>(
    null,
  );
  const fileInput = useRef<HTMLInputElement>(null);

  const accountOptions = useMemo(() => accounts.filter((a) => a.is_active), [accounts]);
  const accountName = useCallback(
    (id: string) => accountOptions.find((a) => a.id === id)?.name ?? "Imported",
    [accountOptions],
  );
  const categoryOptions = useMemo(
    () => [
      ...SPENDING_CATEGORIES.map((c) => ({ value: c.value as string, label: c.label })),
      ...customCats
        .filter((c) => c.is_active)
        .map((c) => ({ value: `custom:${c.id}`, label: c.name })),
    ],
    [customCats],
  );
  const categoryLabel = useCallback(
    (v: string) => categoryOptions.find((c) => c.value === v)?.label ?? v,
    [categoryOptions],
  );

  const loadReference = useCallback(async () => {
    if (!active) return;
    const [r, c, b] = await Promise.all([
      supabase
        .from("merchant_rules")
        .select("*")
        .eq("household_id", active.id)
        .order("hit_count", { ascending: false }),
      supabase
        .from("transaction_categories")
        .select("id,name,is_active")
        .eq("household_id", active.id),
      supabase
        .from("import_batches")
        .select("*")
        .eq("household_id", active.id)
        .order("created_at", { ascending: false })
        .limit(25),
    ]);
    setRules((r.data ?? []) as MerchantRule[]);
    setCustomCats((c.data ?? []) as CustomCategory[]);
    setBatches((b.data ?? []) as Batch[]);
  }, [active?.id]);

  useEffect(() => {
    loadReference();
  }, [loadReference]);

  // ---------- file intake ----------
  const handleFiles = async (files: FileList | null) => {
    if (!files || !files.length || !active) return;
    setBusy(true);
    try {
      const next: Pending[] = [];
      const staged: StagedRow[] = [];
      const cats: Record<string, string | undefined> = {};

      const { data: profiles } = await supabase
        .from("import_profiles")
        .select("*")
        .eq("household_id", active.id);

      for (const file of Array.from(files)) {
        if (isOfxFile(file.name)) {
          const parsed = parseOfx(await file.text());
          const fp = parsed.accountId ? `ofx:${parsed.accountId}` : null;
          const prof = fp ? (profiles ?? []).find((p: any) => p.header_fingerprint === fp) : null;
          if (prof?.account_id) {
            const s = stageFile(parsed.txns, {
              fileName: file.name,
              format: "ofx",
              accountId: prof.account_id,
              profileId: prof.id,
            });
            s.forEach((row, i) => {
              cats[row.id] = parsed.txns[i]?.bankCategory;
            });
            if (prof.default_member_id)
              s.forEach((row) => {
                row.memberId = prof.default_member_id;
              });
            staged.push(...s);
          } else {
            next.push({
              kind: "ofx",
              file,
              txns: parsed.txns,
              acctId: parsed.accountId,
              balance: parsed.ledgerBalance,
              balanceDate: parsed.ledgerBalanceDate,
              accountId: "",
              memberId: "",
              name: file.name.replace(/\.[^.]+$/, ""),
            });
          }
          continue;
        }

        const sheet = await readTabularFile(file);
        if (!sheet.headers.length) {
          toast.error(`Could not read ${file.name}`);
          continue;
        }
        const prof = (profiles ?? []).find((p: any) => p.header_fingerprint === sheet.fingerprint);
        if (prof?.account_id && prof.column_map && prof.amount_sign) {
          const txns = parseTabular(sheet, {
            map: prof.column_map as unknown as ColumnMap,
            dateOrder: (prof.date_format as DateOrder) || "mdy",
            amountSign: prof.amount_sign as AmountSign,
          });
          const s = stageFile(txns, {
            fileName: file.name,
            format: "csv",
            accountId: prof.account_id,
            profileId: prof.id,
          });
          s.forEach((row, i) => {
            cats[row.id] = txns[i]?.bankCategory;
          });
          if (prof.default_member_id)
            s.forEach((row) => {
              row.memberId = prof.default_member_id;
            });
          staged.push(...s);
        } else {
          const map = inferColumnMap(sheet);
          const order = inferDateOrder(sheet, map.date);
          next.push({
            kind: "csv",
            file,
            sheet,
            map,
            dateOrder: order,
            amountSign: map.debit ? "debit_credit_columns" : "negative_is_spend",
            accountId: "",
            memberId: "",
            name: file.name.replace(/\.[^.]+$/, ""),
          });
        }
      }

      setBankCats((prev) => ({ ...prev, ...cats }));
      setPending((p) => [...p, ...next]);
      if (staged.length) await addStaged(staged, { ...bankCats, ...cats });
      if (staged.length)
        toast.success(`Recognised ${staged.length} transactions from a known layout`);
    } catch (e: any) {
      toast.error(e?.message ?? "Could not read those files");
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const addStaged = async (incoming: StagedRow[], catMap: Record<string, string | undefined>) => {
    if (!active) return;
    const { data: existing } = await supabase
      .from("spending_entries")
      .select("source_hash,raw_description,notes,amount,spent_at")
      .eq("household_id", active.id)
      .order("spent_at", { ascending: false })
      .limit(5000);
    const { data: freshRules } = await supabase
      .from("merchant_rules")
      .select("*")
      .eq("household_id", active.id);
    const ruleList = (freshRules ?? []) as MerchantRule[];
    setRules(ruleList);

    setRows((prev) => {
      const all = [...prev, ...incoming];
      const { rows: categorized } = categorizeRows(all, ruleList, catMap);
      const withDupes = markDuplicates(categorized, (existing ?? []) as unknown as ExistingEntry[]);
      return markTransfers(withDupes);
    });
  };

  // ---------- mapping step ----------
  const updatePending = (i: number, patch: Partial<Pending>) =>
    setPending((p) => p.map((x, idx) => (idx === i ? ({ ...x, ...patch } as Pending) : x)));

  const confirmPending = async (i: number) => {
    const p = pending[i];
    if (!active || !p) return;
    if (!p.accountId) return toast.error("Pick which account this file belongs to");
    setBusy(true);
    try {
      let txns: ParsedTxn[] = [];
      let fingerprint: string | null = null;
      let payload: any = null;

      if (p.kind === "csv") {
        if (!p.map.date || (!p.map.amount && !p.map.debit && !p.map.credit)) {
          setBusy(false);
          return toast.error("Pick at least a date column and an amount column");
        }
        if (!p.dateOrder) {
          setBusy(false);
          return toast.error("Tell us the date order for this file");
        }
        txns = parseTabular(p.sheet, {
          map: p.map,
          dateOrder: p.dateOrder,
          amountSign: p.amountSign,
        });
        fingerprint = p.sheet.fingerprint;
        payload = {
          household_id: active.id,
          name: p.name || p.file.name,
          format: "csv",
          header_fingerprint: fingerprint,
          account_id: p.accountId,
          default_member_id: p.memberId || null,
          column_map: p.map as any,
          date_format: p.dateOrder,
          amount_sign: p.amountSign,
        };
      } else {
        txns = p.txns;
        fingerprint = p.acctId ? `ofx:${p.acctId}` : null;
        payload = {
          household_id: active.id,
          name: p.name || p.file.name,
          format: "ofx",
          header_fingerprint: fingerprint,
          account_id: p.accountId,
          default_member_id: p.memberId || null,
          column_map: {} as any,
          date_format: null,
          amount_sign: "negative_is_spend",
        };
      }

      if (!txns.length) {
        setBusy(false);
        return toast.error("No transactions could be read from this file");
      }

      const { data: user } = await supabase.auth.getUser();
      let profileId: string | null = null;
      // partial unique index: do the upsert by hand so the fingerprint match stays exact
      const { data: existingProfile } = fingerprint
        ? await supabase
            .from("import_profiles")
            .select("id")
            .eq("household_id", active.id)
            .eq("header_fingerprint", fingerprint)
            .maybeSingle()
        : { data: null };
      if (existingProfile?.id) {
        const { data: saved, error } = await supabase
          .from("import_profiles")
          .update(payload)
          .eq("id", existingProfile.id)
          .select()
          .maybeSingle();
        if (error) toast.error(`Layout not saved: ${error.message}`);
        else profileId = saved?.id ?? existingProfile.id;
      } else {
        const { data: saved, error } = await supabase
          .from("import_profiles")
          .insert({ ...payload, created_by: user.user?.id })
          .select()
          .maybeSingle();
        if (error) toast.error(`Layout not saved: ${error.message}`);
        else profileId = saved?.id ?? null;
      }

      const s = stageFile(txns, {
        fileName: p.file.name,
        format: p.kind,
        accountId: p.accountId,
        profileId,
      });
      const cats: Record<string, string | undefined> = {};
      s.forEach((row, idx) => {
        cats[row.id] = txns[idx]?.bankCategory;
        if (p.memberId) row.memberId = p.memberId;
      });
      setBankCats((prev) => ({ ...prev, ...cats }));
      setPending((list) => list.filter((_, idx) => idx !== i));
      await addStaged(s, { ...bankCats, ...cats });
      toast.success(`${txns.length} transactions read from ${p.file.name}`);
    } finally {
      setBusy(false);
    }
  };

  // ---------- review interactions ----------
  const patchRow = (id: string, patch: Partial<StagedRow>) =>
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const setCategoryForRow = (row: StagedRow, category: string) => {
    const siblings = rows.filter(
      (r) => r.merchant === row.merchant && r.id !== row.id && !r.category,
    );
    setRows((prev) =>
      prev.map((r) => {
        if (r.id === row.id)
          return {
            ...r,
            category,
            status: r.status === "needs_category" ? "ready" : r.status,
            confidence: "rule",
          };
        if (r.merchant === row.merchant && !r.category) {
          return {
            ...r,
            category,
            status: r.status === "needs_category" ? "ready" : r.status,
            confidence: "rule",
          };
        }
        return r;
      }),
    );
    saveRule(row.merchant, category, row.isFixed, row.memberId);
    if (siblings.length)
      toast.success(
        `Also filled ${siblings.length} more ${row.merchant} row${siblings.length > 1 ? "s" : ""}`,
      );
  };

  const saveRule = async (
    merchant: string,
    category: string,
    isFixed: boolean,
    memberId: string | null,
  ) => {
    if (!active || !category) return;
    const { data: user } = await supabase.auth.getUser();
    const isCustom = category.startsWith("custom:");
    await supabase.from("merchant_rules").upsert(
      {
        household_id: active.id,
        merchant_key: merchant,
        category: (isCustom ? "other" : category) as any,
        custom_category_id: isCustom ? category.slice(7) : null,
        is_fixed: isFixed,
        member_id: memberId,
        created_by: user.user?.id,
      } as any,
      { onConflict: "household_id,merchant_key" },
    );
  };

  const sections = useMemo(
    () => ({
      ready: rows.filter((r) => r.status === "ready"),
      needs: rows.filter((r) => r.status === "needs_category"),
      dupes: rows.filter((r) => r.status === "duplicate" || r.status === "near_duplicate"),
      transfers: rows.filter((r) => r.status === "transfer"),
    }),
    [rows],
  );

  const toImport = rows.filter((r) => r.include && r.category);
  const summary = `${toImport.length} to import, ${sections.dupes.length} duplicate${sections.dupes.length === 1 ? "" : "s"} skipped, ${sections.transfers.filter((t) => !t.include).length} transfer${sections.transfers.filter((t) => !t.include).length === 1 ? "" : "s"} excluded`;

  // ---------- commit ----------
  const runImport = async () => {
    if (!active || !toImport.length) return;
    setBusy(true);
    try {
      const { data: user } = await supabase.auth.getUser();
      const userId = user.user?.id;
      if (!userId) throw new Error("Not signed in");

      const files = Array.from(new Set(rows.map((r) => r.fileName)));
      const batchIds: string[] = [];
      let imported = 0;

      for (const fileName of files) {
        const fileRows = rows.filter((r) => r.fileName === fileName);
        const selected = fileRows.filter((r) => r.include && r.category);
        if (!selected.length) continue;
        const { data: batch, error: bErr } = await supabase
          .from("import_batches")
          .insert({
            household_id: active.id,
            profile_id: fileRows[0].profileId,
            file_name: fileName,
            format: fileRows[0].format,
            account_id: fileRows[0].accountId,
            rows_parsed: fileRows.length,
            rows_imported: selected.length,
            rows_skipped_duplicate: fileRows.filter(
              (r) => !r.include && (r.status === "duplicate" || r.status === "near_duplicate"),
            ).length,
            rows_skipped_transfer: fileRows.filter((r) => !r.include && r.status === "transfer")
              .length,
            created_by: userId,
          })
          .select()
          .single();
        if (bErr) throw bErr;
        batchIds.push(batch.id);

        const payload = selected.map((r) =>
          toSpendingEntry(r, {
            householdId: active.id,
            userId,
            batchId: batch.id,
            timezone: tz,
            categoryLabel,
            accountName: accountName(r.accountId),
          }),
        );
        for (let i = 0; i < payload.length; i += 200) {
          const { error } = await supabase
            .from("spending_entries")
            .insert(payload.slice(i, i + 200) as any);
          if (error) throw error;
        }
        imported += selected.length;
      }

      // bump hit counts for rules that matched
      const counts = new Map<string, number>();
      for (const r of toImport) counts.set(r.merchant, (counts.get(r.merchant) ?? 0) + 1);
      await Promise.all(
        rules
          .filter((rule) => counts.has(rule.merchant_key))
          .map((rule) =>
            supabase
              .from("merchant_rules")
              .update({ hit_count: rule.hit_count + (counts.get(rule.merchant_key) ?? 0) })
              .eq("id", rule.id),
          ),
      );

      setLastResult({ batchIds, imported });
      setRows([]);
      setBankCats({});
      await loadReference();
      toast.success(`Imported ${imported} transactions`);
    } catch (e: any) {
      toast.error(e?.message ?? "Import failed");
    } finally {
      setBusy(false);
    }
  };

  const undoBatch = async (batchId: string) => {
    if (!active) return;
    setBusy(true);
    const { error } = await supabase
      .from("spending_entries")
      .delete()
      .eq("household_id", active.id)
      .eq("import_batch_id", batchId);
    if (error) {
      setBusy(false);
      return toast.error(error.message);
    }
    await supabase
      .from("import_batches")
      .update({ status: "undone", rows_imported: 0 })
      .eq("id", batchId);
    setLastResult((r) =>
      r && r.batchIds.includes(batchId)
        ? { ...r, batchIds: r.batchIds.filter((b) => b !== batchId) }
        : r,
    );
    await loadReference();
    setBusy(false);
    toast.success("Import undone");
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-bold">Statement import</h1>
        <p className="text-sm text-muted-foreground">
          Upload statement files from any bank or card and turn them into spending entries.
        </p>
      </div>

      {/* Drop zone */}
      <div className={`${card} p-6`}>
        <label
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleFiles(e.dataTransfer.files);
          }}
          className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed border-border bg-background/40 p-10 text-center transition hover:bg-background/70"
        >
          <UploadCloud className="h-8 w-8 text-muted-foreground" />
          <div className="font-medium">Drop statement files here, or click to choose</div>
          <div className="text-xs text-muted-foreground">
            .csv, .xlsx, .ofx, .qfx — several at once is better, it helps us spot transfers between
            your accounts
          </div>
          <input
            ref={fileInput}
            type="file"
            multiple
            accept=".csv,.xlsx,.xls,.ofx,.qfx"
            className="hidden"
            onChange={(e) => handleFiles(e.target.files)}
          />
        </label>
        <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
          <ShieldCheck className="h-4 w-4" style={{ color: "oklch(0.74 0.17 160)" }} />
          Your files are read entirely on this device. Statement files are never uploaded — only the
          transactions you approve are saved.
        </div>
        {busy && (
          <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Working…
          </div>
        )}
      </div>

      {/* Mapping step */}
      {pending.map((p, i) => (
        <MappingCard
          key={`${p.file.name}-${i}`}
          pending={p}
          accounts={accountOptions}
          members={members}
          onChange={(patch) => updatePending(i, patch)}
          onConfirm={() => confirmPending(i)}
          onCancel={() => setPending((list) => list.filter((_, idx) => idx !== i))}
        />
      ))}

      {/* Review */}
      {rows.length > 0 && (
        <div className="space-y-4">
          <div className={`${card} flex flex-wrap items-center justify-between gap-3 p-4`}>
            <div className="text-sm font-medium">{summary}</div>
            <div className="flex gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  setRows([]);
                  setBankCats({});
                }}
              >
                Discard
              </Button>
              <Button
                className="bg-gradient-primary"
                disabled={busy || !toImport.length}
                onClick={runImport}
              >
                Import {toImport.length} transactions
              </Button>
            </div>
          </div>

          <Section
            title="Needs category"
            rows={sections.needs}
            accent="oklch(0.82 0.16 80)"
            {...{ members, categoryOptions, patchRow, setCategoryForRow, categoryLabel }}
          />
          <Section
            title="Ready to import"
            rows={sections.ready}
            accent="oklch(0.74 0.17 160)"
            {...{ members, categoryOptions, patchRow, setCategoryForRow, categoryLabel }}
          />
          <Section
            title="Possible duplicates"
            rows={sections.dupes}
            accent="oklch(0.65 0.24 20)"
            subtitle="Excluded by default — tick a row to import it anyway."
            {...{ members, categoryOptions, patchRow, setCategoryForRow, categoryLabel }}
          />
          <Section
            title="Transfers"
            rows={sections.transfers}
            accent="oklch(0.62 0.22 277)"
            subtitle="Money moved between your own accounts. Excluded by default so it is not counted as spending."
            {...{ members, categoryOptions, patchRow, setCategoryForRow, categoryLabel }}
          />
        </div>
      )}

      {/* Result */}
      {lastResult && lastResult.batchIds.length > 0 && (
        <div className={`${card} flex flex-wrap items-center justify-between gap-3 p-5`}>
          <div>
            <div className="font-display text-lg font-bold">
              Imported {lastResult.imported} transactions
            </div>
            <div className="text-sm text-muted-foreground">
              Changed your mind? Undo puts everything back exactly as it was.
            </div>
          </div>
          <Button
            variant="outline"
            onClick={() => lastResult.batchIds.forEach((b) => undoBatch(b))}
          >
            <Undo2 className="mr-2 h-4 w-4" />
            Undo this import
          </Button>
        </div>
      )}

      {/* History */}
      <div className={`${card} p-5`}>
        <div className="mb-3 flex items-center gap-2">
          <FileText className="h-4 w-4 text-muted-foreground" />
          <h2 className="font-display text-lg font-bold">Import history</h2>
        </div>
        {batches.length === 0 && (
          <div className="text-sm text-muted-foreground">Nothing imported yet.</div>
        )}
        <div className="space-y-2">
          {batches.map((b) => (
            <div
              key={b.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border px-3 py-2 text-sm"
            >
              <div className="min-w-0">
                <div className="truncate font-medium">{b.file_name}</div>
                <div className="text-xs text-muted-foreground">
                  {new Date(b.created_at).toLocaleString()} · {b.rows_parsed} read ·{" "}
                  {b.rows_imported} imported · {b.rows_skipped_duplicate} duplicates ·{" "}
                  {b.rows_skipped_transfer} transfers
                  {b.status === "undone" && " · undone"}
                </div>
              </div>
              {b.status === "committed" && (
                <Button size="sm" variant="outline" onClick={() => undoBatch(b.id)}>
                  <Undo2 className="mr-1.5 h-3.5 w-3.5" />
                  Undo
                </Button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ---------------- mapping card ---------------- */

function MappingCard({
  pending,
  accounts,
  members,
  onChange,
  onConfirm,
  onCancel,
}: {
  pending: Pending;
  accounts: ReturnType<typeof useAccounts>["data"];
  members: { id: string; name: string }[];
  onChange: (patch: Partial<Pending>) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const isCsv = pending.kind === "csv";
  const sheet = isCsv ? (pending as PendingCsv).sheet : null;
  const map = isCsv ? (pending as PendingCsv).map : null;

  const preview = useMemo(() => {
    if (!isCsv || !sheet || !map) return null;
    const p = pending as PendingCsv;
    if (!p.dateOrder) return null;
    const txns = parseTabular(sheet, { map, dateOrder: p.dateOrder, amountSign: p.amountSign });
    return txns.find((t) => t.amount !== 0) ?? null;
  }, [pending, isCsv, sheet, map]);

  const colSelect = (field: keyof ColumnMap, label: string) => (
    <div className="space-y-1.5">
      <Label className="text-xs">{label}</Label>
      <Select
        value={map?.[field] ?? "__none"}
        onValueChange={(v) =>
          onChange({
            map: { ...(map as ColumnMap), [field]: v === "__none" ? null : v },
          } as Partial<Pending>)
        }
      >
        <SelectTrigger>
          <SelectValue placeholder="Not used" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__none">Not used</SelectItem>
          {sheet?.headers.map((h) => (
            <SelectItem key={h} value={h}>
              {h}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <div className={`${card} space-y-4 p-5`}>
      <div className="flex items-center gap-2">
        <Sparkles className="h-4 w-4" style={{ color: "oklch(0.82 0.16 80)" }} />
        <h2 className="font-display text-lg font-bold">New layout: {pending.file.name}</h2>
      </div>
      <p className="text-sm text-muted-foreground">
        We have not seen this layout before. Check what we worked out below — we will remember it,
        so files like this go straight through next time.
      </p>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label className="text-xs">Which account is this?</Label>
          <Select
            value={pending.accountId || undefined}
            onValueChange={(v) => onChange({ accountId: v } as Partial<Pending>)}
          >
            <SelectTrigger>
              <SelectValue placeholder="Choose account" />
            </SelectTrigger>
            <SelectContent>
              {accounts.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  {accountLabel(a)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Default member (optional)</Label>
          <Select
            value={pending.memberId || "__none"}
            onValueChange={(v) =>
              onChange({ memberId: v === "__none" ? "" : v } as Partial<Pending>)
            }
          >
            <SelectTrigger>
              <SelectValue placeholder="No one in particular" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none">No one in particular</SelectItem>
              {members.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Name this layout</Label>
          <Input
            value={pending.name}
            onChange={(e) => onChange({ name: e.target.value } as Partial<Pending>)}
          />
        </div>
      </div>

      {isCsv && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            {colSelect("date", "Date column")}
            {colSelect("description", "Description column")}
            {colSelect("amount", "Amount column")}
            {colSelect("debit", "Money out column (if separate)")}
            {colSelect("credit", "Money in column (if separate)")}
            {colSelect("balance", "Balance column (optional)")}
            {colSelect("category", "Their category column (optional)")}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-xs">Date order</Label>
              <Select
                value={(pending as PendingCsv).dateOrder ?? ""}
                onValueChange={(v) => onChange({ dateOrder: v as DateOrder } as Partial<Pending>)}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Which comes first, day or month?" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="mdy">Month first (12/31/2026)</SelectItem>
                  <SelectItem value="dmy">Day first (31/12/2026)</SelectItem>
                  <SelectItem value="ymd">Year first (2026-12-31)</SelectItem>
                </SelectContent>
              </Select>
              {!(pending as PendingCsv).dateOrder && (
                <p className="text-xs" style={{ color: "oklch(0.82 0.16 80)" }}>
                  Every date in this file could be read either way, so please tell us which it is.
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">Does this read correctly?</Label>
              <div className="rounded-xl border border-border p-3 text-sm">
                {preview ? (
                  <>
                    <div>
                      We read this as{" "}
                      <span className="font-semibold">
                        {preview.amount < 0
                          ? `${fmtMoneyExact(Math.abs(preview.amount))} spent`
                          : `${fmtMoneyExact(preview.amount)} received`}
                      </span>{" "}
                      at <span className="font-medium">{preview.rawDescription}</span> on{" "}
                      {preview.date}.
                    </div>
                    <div className="mt-2 flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          /* keep */
                        }}
                      >
                        That's right
                      </Button>
                      {(pending as PendingCsv).amountSign !== "debit_credit_columns" && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            onChange({
                              amountSign:
                                (pending as PendingCsv).amountSign === "negative_is_spend"
                                  ? "positive_is_spend"
                                  : "negative_is_spend",
                            } as Partial<Pending>)
                          }
                        >
                          No, flip it
                        </Button>
                      )}
                    </div>
                  </>
                ) : (
                  <span className="text-muted-foreground">
                    Pick a date and amount column to see a sample row.
                  </span>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {!isCsv && (
        <div className="flex items-center gap-2 rounded-xl border border-border p-3 text-sm text-muted-foreground">
          <Link2 className="h-4 w-4" />
          {(pending as PendingOfx).txns.length} transactions read.
          {(pending as PendingOfx).acctId
            ? " We'll remember this account number for next time."
            : ""}
        </div>
      )}

      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          Skip this file
        </Button>
        <Button className="bg-gradient-primary" onClick={onConfirm}>
          Continue
        </Button>
      </div>
    </div>
  );
}

/* ---------------- review section ---------------- */

function Section({
  title,
  subtitle,
  rows,
  accent,
  members,
  categoryOptions,
  patchRow,
  setCategoryForRow,
  categoryLabel,
}: {
  title: string;
  subtitle?: string;
  rows: StagedRow[];
  accent: string;
  members: { id: string; name: string }[];
  categoryOptions: { value: string; label: string }[];
  patchRow: (id: string, patch: Partial<StagedRow>) => void;
  setCategoryForRow: (row: StagedRow, category: string) => void;
  categoryLabel: (v: string) => string;
}) {
  if (!rows.length) return null;
  return (
    <div className={`${card} p-5`}>
      <div className="mb-1 flex items-center gap-2">
        <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: accent }} />
        <h2 className="font-display text-lg font-bold">
          {title} ({rows.length})
        </h2>
      </div>
      {subtitle && <p className="mb-3 text-xs text-muted-foreground">{subtitle}</p>}
      <div className="space-y-2">
        {rows.map((r) => (
          <div
            key={r.id}
            className="grid items-center gap-2 rounded-xl border border-border px-3 py-2 md:grid-cols-[auto_1fr_auto_170px_auto_150px]"
          >
            <Checkbox
              checked={r.include}
              onCheckedChange={(v) => patchRow(r.id, { include: !!v })}
            />
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">{r.merchant}</div>
              <div className="truncate text-xs text-muted-foreground">
                {r.date} · {r.rawDescription}
                {r.note ? ` · ${r.note}` : ""}
                {r.confidence === "partial" && " · similar merchant, please check"}
              </div>
            </div>
            <div
              className="text-sm font-semibold"
              style={{ color: r.isCredit ? "oklch(0.74 0.17 160)" : undefined }}
            >
              {r.isCredit ? "+" : "−"}
              {fmtMoneyExact(Math.abs(r.amount))}
            </div>
            <Select value={r.category || undefined} onValueChange={(v) => setCategoryForRow(r, v)}>
              <SelectTrigger className="h-9">
                <SelectValue placeholder="Choose category" />
              </SelectTrigger>
              <SelectContent>
                {categoryOptions.map((c) => (
                  <SelectItem key={c.value} value={c.value}>
                    {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="flex items-center gap-2">
              <Switch checked={r.isFixed} onCheckedChange={(v) => patchRow(r.id, { isFixed: v })} />
              <span className="text-xs text-muted-foreground">Fixed</span>
            </div>
            <Select
              value={r.memberId ?? "__none"}
              onValueChange={(v) => patchRow(r.id, { memberId: v === "__none" ? null : v })}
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
          </div>
        ))}
      </div>
      <p className="sr-only">{rows.map((r) => categoryLabel(r.category)).join(",")}</p>
    </div>
  );
}
