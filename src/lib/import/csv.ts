import Papa from "papaparse";
import * as XLSX from "xlsx";
import {
  parseAmount,
  parseDate,
  detectDateOrder,
  type DateOrder,
  type ParsedTxn,
} from "./normalize";

export interface ColumnMap {
  date: string | null;
  description: string | null;
  amount: string | null;
  debit: string | null;
  credit: string | null;
  balance: string | null;
  category: string | null;
}

export type AmountSign = "negative_is_spend" | "positive_is_spend" | "debit_credit_columns";

export interface SheetData {
  headers: string[];
  rows: Record<string, unknown>[];
  fingerprint: string;
}

/** Stable fingerprint of a header row. */
export function fingerprintHeaders(headers: string[]): string {
  const norm = headers
    .map((h) =>
      String(h ?? "")
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "")
        .trim(),
    )
    .filter(Boolean)
    .join("|");
  // djb2
  let h = 5381;
  for (let i = 0; i < norm.length; i++) h = ((h << 5) + h + norm.charCodeAt(i)) | 0;
  return `csv:${(h >>> 0).toString(16)}:${norm.slice(0, 80)}`;
}

export async function readTabularFile(file: File): Promise<SheetData> {
  const isExcel = /\.(xlsx|xls)$/i.test(file.name);
  let headers: string[] = [];
  let rows: Record<string, unknown>[] = [];

  if (isExcel) {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: "array", cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: "" });
    const headerIdx = matrix.findIndex((r) => r.filter((c) => String(c ?? "").trim()).length >= 2);
    if (headerIdx < 0) return { headers: [], rows: [], fingerprint: "" };
    headers = (matrix[headerIdx] as unknown[]).map(
      (c, i) => String(c ?? "").trim() || `Column ${i + 1}`,
    );
    rows = matrix
      .slice(headerIdx + 1)
      .filter((r) => r.some((c) => String(c ?? "").trim() !== ""))
      .map((r) => Object.fromEntries(headers.map((h, i) => [h, (r as unknown[])[i] ?? ""])));
  } else {
    const text = await file.text();
    // skip preamble lines before the real header (some exports add title rows)
    const parsed = Papa.parse<string[]>(text.trim(), { skipEmptyLines: true });
    const matrix = (parsed.data || []).filter((r) => Array.isArray(r));
    const headerIdx = matrix.findIndex((r) => r.filter((c) => String(c ?? "").trim()).length >= 2);
    if (headerIdx < 0) return { headers: [], rows: [], fingerprint: "" };
    headers = matrix[headerIdx].map((c, i) => String(c ?? "").trim() || `Column ${i + 1}`);
    rows = matrix
      .slice(headerIdx + 1)
      .filter((r) => r.some((c) => String(c ?? "").trim() !== ""))
      .map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ""])));
  }

  return { headers, rows, fingerprint: fingerprintHeaders(headers) };
}

const sample = (rows: Record<string, unknown>[], col: string, n = 60) =>
  rows.slice(0, n).map((r) => r[col]);

/** Guess the column mapping from the data itself. */
export function inferColumnMap(data: SheetData): ColumnMap {
  const { headers, rows } = data;
  const stats = headers.map((h) => {
    const vals = sample(rows, h);
    const nonEmpty = vals.filter((v) => String(v ?? "").trim() !== "");
    const dates = nonEmpty.filter((v) => parseDate(v) !== null).length;
    const nums = nonEmpty.map((v) => parseAmount(v)).filter((v) => v !== null) as number[];
    const decimals = nums.filter((n) => !Number.isInteger(n)).length;
    const negatives = nums.filter((n) => n < 0).length;
    const avgLen = nonEmpty.length
      ? nonEmpty.reduce((a: number, v) => a + String(v).length, 0) / nonEmpty.length
      : 0;
    const uniq = new Set(nonEmpty.map((v) => String(v))).size;
    return {
      name: h,
      lower: h.toLowerCase(),
      count: nonEmpty.length,
      total: vals.length,
      dateRatio: nonEmpty.length ? dates / nonEmpty.length : 0,
      numRatio: nonEmpty.length ? nums.length / nonEmpty.length : 0,
      nums,
      decimals,
      negatives,
      avgLen,
      uniqRatio: nonEmpty.length ? uniq / nonEmpty.length : 0,
    };
  });

  const named = (re: RegExp) => stats.find((s) => re.test(s.lower));

  const date =
    named(/^(transaction |posted |post |value |booking )?date$/) ??
    stats.filter((s) => s.dateRatio > 0.8).sort((a, b) => b.dateRatio - a.dateRatio)[0];

  const numeric = stats.filter((s) => s.numRatio > 0.8 && s.count > 0 && s.name !== date?.name);

  // debit/credit pair: two numeric columns where exactly one is populated per row
  let debit: string | null = null,
    credit: string | null = null;
  for (let i = 0; i < numeric.length; i++) {
    for (let j = i + 1; j < numeric.length; j++) {
      const a = numeric[i],
        b = numeric[j];
      const check = rows.slice(0, 60);
      if (!check.length) continue;
      const exclusive = check.filter((r) => {
        const av = String(r[a.name] ?? "").trim() !== "";
        const bv = String(r[b.name] ?? "").trim() !== "";
        return av !== bv;
      }).length;
      if (exclusive / check.length > 0.85) {
        const aDebit = /debit|withdraw|payment|out|spent/.test(a.lower);
        const bDebit = /debit|withdraw|payment|out|spent/.test(b.lower);
        if (bDebit && !aDebit) {
          debit = b.name;
          credit = a.name;
        } else {
          debit = a.name;
          credit = b.name;
        }
        break;
      }
    }
    if (debit) break;
  }

  const balance =
    named(/balance/)?.name ??
    numeric.find(
      (s) =>
        s.count / Math.max(1, s.total) > 0.95 &&
        s.decimals > 0 &&
        s.negatives === 0 &&
        s.name !== debit &&
        s.name !== credit,
    )?.name ??
    null;

  const amount = debit
    ? null
    : (named(/^amount$|amount|value|debit\/credit/)?.name ??
      numeric
        .filter((s) => s.name !== balance)
        .sort(
          (a, b) =>
            b.decimals + (b.negatives > 0 ? 20 : 0) - (a.decimals + (a.negatives > 0 ? 20 : 0)),
        )[0]?.name ??
      null);

  const description =
    named(/description|payee|merchant|name|memo|details|particulars/)?.name ??
    stats
      .filter((s) => s.numRatio < 0.5 && s.dateRatio < 0.5)
      .sort((a, b) => b.avgLen * (0.5 + b.uniqRatio) - a.avgLen * (0.5 + a.uniqRatio))[0]?.name ??
    null;

  const category = named(/category|type of transaction|classification/)?.name ?? null;

  return {
    date: date?.name ?? null,
    description,
    amount,
    debit,
    credit,
    balance,
    category: category && category !== description ? category : null,
  };
}

export function inferDateOrder(data: SheetData, dateCol: string | null): DateOrder | null {
  if (!dateCol) return null;
  return detectDateOrder(sample(data.rows, dateCol, 400));
}

export interface CsvParseOptions {
  map: ColumnMap;
  dateOrder: DateOrder;
  amountSign: AmountSign;
}

/** Turn mapped sheet rows into the common transaction shape. Negative = money out. */
export function parseTabular(data: SheetData, opts: CsvParseOptions): ParsedTxn[] {
  const { map, dateOrder, amountSign } = opts;
  const out: ParsedTxn[] = [];
  for (const r of data.rows) {
    const date = map.date ? parseDate(r[map.date], dateOrder) : null;
    if (!date) continue;

    let amount: number | null = null;
    if (amountSign === "debit_credit_columns" && (map.debit || map.credit)) {
      const d = map.debit ? parseAmount(r[map.debit]) : null;
      const c = map.credit ? parseAmount(r[map.credit]) : null;
      if (d !== null && Math.abs(d) > 0) amount = -Math.abs(d);
      else if (c !== null && Math.abs(c) > 0) amount = Math.abs(c);
    } else if (map.amount) {
      const raw = parseAmount(r[map.amount]);
      if (raw !== null) amount = amountSign === "positive_is_spend" ? -raw : raw;
    }
    if (amount === null || amount === 0) continue;

    const rawDescription =
      String((map.description ? r[map.description] : "") ?? "").trim() || "(no description)";
    const balance = map.balance ? (parseAmount(r[map.balance]) ?? undefined) : undefined;
    const bankCategory = map.category
      ? String(r[map.category] ?? "").trim() || undefined
      : undefined;

    out.push({ date, rawDescription, amount, balance, bankCategory });
  }
  out.sort((a, b) => a.date.localeCompare(b.date));
  return out;
}
