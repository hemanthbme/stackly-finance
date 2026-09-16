import type { ParsedTxn } from "./normalize";

export interface OfxFile {
  accountId: string | null;
  ledgerBalance: number | null;
  ledgerBalanceDate: string | null;
  txns: ParsedTxn[];
}

/** OFX dates look like YYYYMMDD or YYYYMMDDHHMMSS[.xxx][TZ] */
function ofxDate(v: string | undefined): string | null {
  if (!v) return null;
  const m = v.trim().match(/^(\d{4})(\d{2})(\d{2})/);
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/**
 * Tolerant tokenizer for OFX 1.x SGML (unclosed tags) and OFX 2.x XML.
 * Produces a flat event stream: open tags, close tags, and tag values.
 */
type Token =
  | { kind: "open"; tag: string }
  | { kind: "close"; tag: string }
  | { kind: "value"; tag: string; value: string };

function tokenize(src: string): Token[] {
  const body = src.slice(Math.max(0, src.search(/<[A-Za-z!?]/)));
  const tokens: Token[] = [];
  const re = /<\s*(\/?)\s*([A-Za-z0-9._]+)[^>]*>([^<]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const closing = m[1] === "/";
    const tag = m[2].toUpperCase();
    const text = (m[3] ?? "").replace(/\s+/g, " ").trim();
    if (closing) {
      tokens.push({ kind: "close", tag });
      continue;
    }
    if (text) tokens.push({ kind: "value", tag, value: decode(text) });
    else tokens.push({ kind: "open", tag });
  }
  return tokens;
}

const decode = (s: string) =>
  s
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#38;/g, "&");

export function parseOfx(text: string): OfxFile {
  const tokens = tokenize(text);
  const txns: ParsedTxn[] = [];
  let accountId: string | null = null;
  let ledgerBalance: number | null = null;
  let ledgerBalanceDate: string | null = null;

  let cur: Record<string, string> | null = null;
  let inLedger = false;
  let ledgerAmt: string | undefined;
  let ledgerAsOf: string | undefined;

  for (const t of tokens) {
    if (t.kind === "open") {
      if (t.tag === "STMTTRN") cur = {};
      else if (t.tag === "LEDGERBAL") {
        inLedger = true;
        ledgerAmt = undefined;
        ledgerAsOf = undefined;
      }
      continue;
    }
    if (t.kind === "close") {
      if (t.tag === "STMTTRN" && cur) {
        pushTxn(txns, cur);
        cur = null;
      } else if (t.tag === "LEDGERBAL") {
        inLedger = false;
        if (ledgerAmt !== undefined) ledgerBalance = Number(ledgerAmt.replace(/,/g, ""));
        ledgerBalanceDate = ofxDate(ledgerAsOf);
      }
      continue;
    }
    // value token
    if (cur) {
      cur[t.tag] = t.value;
      continue;
    }
    if (inLedger) {
      if (t.tag === "BALAMT") ledgerAmt = t.value;
      if (t.tag === "DTASOF") ledgerAsOf = t.value;
      continue;
    }
    if (t.tag === "ACCTID" && !accountId) accountId = t.value;
  }
  // some files never close STMTTRN
  if (cur && Object.keys(cur).length) pushTxn(txns, cur);

  txns.sort((a, b) => a.date.localeCompare(b.date));
  return { accountId, ledgerBalance, ledgerBalanceDate, txns };
}

function pushTxn(out: ParsedTxn[], f: Record<string, string>) {
  const date = ofxDate(f["DTPOSTED"] || f["DTUSER"] || f["DTAVAIL"]);
  const amount = Number(String(f["TRNAMT"] ?? "").replace(/[,$\s]/g, ""));
  if (!date || !Number.isFinite(amount) || amount === 0) return;
  const name = (f["NAME"] || "").trim();
  const memo = (f["MEMO"] || "").trim();
  const rawDescription =
    [name, memo && memo !== name ? memo : ""].filter(Boolean).join(" ") ||
    f["TRNTYPE"] ||
    "(no description)";
  out.push({
    date,
    rawDescription,
    amount, // OFX: negative = money out
    externalId: (f["FITID"] || "").trim() || undefined,
    bankCategory: f["TRNTYPE"] ? f["TRNTYPE"].toLowerCase() : undefined,
  });
}

export const isOfxFile = (name: string) => /\.(ofx|qfx)$/i.test(name);
