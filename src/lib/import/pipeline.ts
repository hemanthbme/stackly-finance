import { merchantKey, daysBetween, type ParsedTxn } from "./normalize";

export type RowStatus = "ready" | "needs_category" | "duplicate" | "near_duplicate" | "transfer";
export type Confidence = "rule" | "partial" | "bank" | null;

export interface StagedRow {
  id: string;
  fileName: string;
  format: "csv" | "ofx";
  accountId: string;
  profileId: string | null;
  date: string;
  rawDescription: string;
  merchant: string;
  amount: number; // signed: negative = money out
  isCredit: boolean;
  sourceHash: string;
  category: string; // spending_category value, or "custom:<uuid>"
  isFixed: boolean;
  memberId: string | null;
  status: RowStatus;
  confidence: Confidence;
  include: boolean;
  note: string | null; // why it was flagged
}

export interface MerchantRule {
  id: string;
  merchant_key: string;
  category: string;
  custom_category_id: string | null;
  is_fixed: boolean;
  member_id: string | null;
  hit_count: number;
}

export interface ExistingEntry {
  source_hash: string | null;
  raw_description: string | null;
  notes: string | null;
  amount: number;
  spent_at: string;
}

const TRANSFER_KEYWORDS = [
  "PAYMENT THANK YOU",
  "THANK YOU",
  "AUTOPAY",
  "ONLINE TRANSFER",
  "CREDIT CARD PAYMENT",
  "EPAY",
  "CARD PAYMENT",
  "TRANSFER TO",
  "TRANSFER FROM",
];

/** Duplicate-proof fingerprint for a transaction. */
export function buildSourceHash(
  accountId: string,
  txn: { date: string; amount: number; externalId?: string },
  merchant: string,
  occurrenceIndex: number,
): string {
  if (txn.externalId) return `v1|${accountId}|fitid|${txn.externalId}`;
  return `v1|${accountId}|${txn.date}|${merchant}|${txn.amount.toFixed(2)}|${occurrenceIndex}`;
}

let uid = 0;
const nextId = () => `row-${Date.now().toString(36)}-${uid++}`;

/** Convert parsed transactions from one file into staged rows. */
export function stageFile(
  txns: ParsedTxn[],
  meta: { fileName: string; format: "csv" | "ofx"; accountId: string; profileId: string | null },
): StagedRow[] {
  const seen = new Map<string, number>();
  return txns.map((t) => {
    const merchant = merchantKey(t.rawDescription);
    const tripleKey = `${t.date}|${merchant}|${t.amount.toFixed(2)}`;
    const occ = seen.get(tripleKey) ?? 0;
    seen.set(tripleKey, occ + 1);
    return {
      id: nextId(),
      fileName: meta.fileName,
      format: meta.format,
      accountId: meta.accountId,
      profileId: meta.profileId,
      date: t.date,
      rawDescription: t.rawDescription,
      merchant,
      amount: t.amount,
      isCredit: t.amount > 0,
      sourceHash: buildSourceHash(meta.accountId, t, merchant, occ),
      category: "",
      isFixed: false,
      memberId: null,
      status: "needs_category",
      confidence: null,
      include: true,
      note: null,
    } as StagedRow;
  });
}

const CATEGORY_VALUES = [
  "food",
  "coffee_snacks",
  "groceries",
  "gas_transportation",
  "shopping",
  "entertainment",
  "bills",
  "travel",
  "other",
];

function mapBankCategory(v: string | undefined): string | null {
  if (!v) return null;
  const s = v.toLowerCase();
  if (CATEGORY_VALUES.includes(s)) return s;
  if (/grocer|supermarket/.test(s)) return "groceries";
  if (/coffee|cafe/.test(s)) return "coffee_snacks";
  if (/restaurant|dining|food|fast food/.test(s)) return "food";
  if (/gas|fuel|transport|transit|auto|uber|lyft/.test(s)) return "gas_transportation";
  if (/shop|merchandise|retail|general/.test(s)) return "shopping";
  if (/entertain|recreation|movie/.test(s)) return "entertainment";
  if (/bill|utilit|insurance|telecom|service/.test(s)) return "bills";
  if (/travel|airline|hotel|lodging/.test(s)) return "travel";
  return null;
}

/** Apply learned rules, then partial matches, then the file's own category column. */
export function categorizeRows(
  rows: StagedRow[],
  rules: MerchantRule[],
  bankCategories: Record<string, string | undefined> = {},
  defaultMemberByAccount: Record<string, string | null> = {},
): { rows: StagedRow[]; hits: Record<string, number> } {
  const byKey = new Map(rules.map((r) => [r.merchant_key, r]));
  const hits: Record<string, number> = {};
  const out = rows.map((row) => {
    if (row.category) return row;
    const fallbackMember = defaultMemberByAccount[row.accountId] ?? null;
    const exact = byKey.get(row.merchant);
    if (exact) {
      hits[exact.id] = (hits[exact.id] ?? 0) + 1;
      return {
        ...row,
        category: exact.custom_category_id ? `custom:${exact.custom_category_id}` : exact.category,
        isFixed: exact.is_fixed,
        memberId: exact.member_id ?? fallbackMember,
        confidence: "rule" as Confidence,
        status: "ready" as RowStatus,
      };
    }
    const partial = rules.find(
      (r) =>
        r.merchant_key.length >= 4 &&
        (row.merchant.startsWith(r.merchant_key) ||
          row.merchant.includes(r.merchant_key) ||
          r.merchant_key.includes(row.merchant)),
    );
    if (partial) {
      return {
        ...row,
        category: partial.custom_category_id
          ? `custom:${partial.custom_category_id}`
          : partial.category,
        isFixed: partial.is_fixed,
        memberId: partial.member_id ?? fallbackMember,
        confidence: "partial" as Confidence,
        status: "ready" as RowStatus,
      };
    }
    const bank = mapBankCategory(bankCategories[row.id]);
    if (bank) {
      return {
        ...row,
        category: bank,
        memberId: fallbackMember,
        confidence: "bank" as Confidence,
        status: "ready" as RowStatus,
      };
    }
    return { ...row, memberId: fallbackMember, status: "needs_category" as RowStatus };
  });
  return { rows: out, hits };
}

/** Flag exact and near duplicates against what is already in the database. */
export function markDuplicates(rows: StagedRow[], existing: ExistingEntry[]): StagedRow[] {
  const hashes = new Set(existing.map((e) => e.source_hash).filter(Boolean) as string[]);
  const prior = existing.map((e) => ({
    merchant: merchantKey(e.raw_description || e.notes || ""),
    amount: Math.abs(Number(e.amount)),
    date: e.spent_at,
  }));
  return rows.map((r) => {
    if (hashes.has(r.sourceHash)) {
      return { ...r, status: "duplicate" as RowStatus, include: false, note: "Already imported" };
    }
    const near = prior.find(
      (p) =>
        p.merchant === r.merchant &&
        Math.abs(p.amount - Math.abs(r.amount)) < 0.01 &&
        daysBetween(p.date, r.date) <= 4,
    );
    if (near) {
      return {
        ...r,
        status: "near_duplicate" as RowStatus,
        include: false,
        note: `Similar entry on ${near.date}`,
      };
    }
    return r;
  });
}

/** Flag internal transfers: matched opposite pairs across accounts, plus keyword hits. */
export function markTransfers(rows: StagedRow[]): StagedRow[] {
  const flagged = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i],
        b = rows[j];
      if (a.accountId === b.accountId) continue;
      if (Math.sign(a.amount) === Math.sign(b.amount)) continue;
      if (Math.abs(Math.abs(a.amount) - Math.abs(b.amount)) > 0.01) continue;
      if (daysBetween(a.date, b.date) > 3) continue;
      if (flagged.has(a.id) || flagged.has(b.id)) continue;
      flagged.add(a.id);
      flagged.add(b.id);
    }
  }
  return rows.map((r) => {
    const kw = TRANSFER_KEYWORDS.some((k) => r.rawDescription.toUpperCase().includes(k));
    if (!flagged.has(r.id) && !kw) return r;
    if (r.status === "duplicate" || r.status === "near_duplicate") return r;
    return {
      ...r,
      status: "transfer" as RowStatus,
      include: false,
      note: flagged.has(r.id)
        ? "Matched an opposite entry in another account"
        : "Looks like an account transfer",
    };
  });
}

export const CREDIT_LABEL = "Statement credit";

/** Build the spending_entries row for a staged row, matching the app's notes conventions. */
export function toSpendingEntry(
  row: StagedRow,
  ctx: {
    householdId: string;
    userId: string;
    batchId: string;
    timezone: string;
    categoryLabel: (v: string) => string;
    accountName: string;
  },
) {
  const isCustom = row.category.startsWith("custom:");
  const dbCategory = row.isCredit ? "other" : isCustom ? "other" : row.category || "other";
  const parts: string[] = [];
  if (row.isCredit) {
    parts.push(`[CREDIT] ${CREDIT_LABEL}`);
  } else {
    if (row.isFixed) parts.push("[FIXED]");
    if (isCustom) parts.push(`[${ctx.categoryLabel(row.category)}]`);
  }
  const notes =
    [parts.join(" ").trim(), row.rawDescription].filter(Boolean).join(" — ").trim() || null;
  return {
    household_id: ctx.householdId,
    member_id: row.memberId,
    amount: Math.abs(row.amount),
    category: dbCategory,
    payment_method: ctx.accountName,
    notes,
    spent_at: row.date,
    spent_local_date: row.date,
    user_timezone: ctx.timezone,
    created_by: ctx.userId,
    import_batch_id: ctx.batchId,
    source_hash: row.sourceHash,
    raw_description: row.rawDescription,
    source: "import",
  };
}
