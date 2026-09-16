/** Shared parsing/normalization helpers for the statement import portal. */

/** One transaction, whatever the source format. Negative amount = money out. */
export interface ParsedTxn {
  date: string; // ISO yyyy-mm-dd
  rawDescription: string;
  amount: number;
  balance?: number;
  externalId?: string;
  bankCategory?: string;
}

const PROCESSOR_PREFIXES = [
  /^tst\*\s*/i,
  /^sq\s*\*\s*/i,
  /^sp\s+/i,
  /^pp\s*\*\s*/i,
  /^paypal\s*\*\s*/i,
  /^pypl\s*\*?\s*/i,
  /^tsys\s*\*?\s*/i,
  /^wwwy?\./i,
  /^www\./i,
  /^dd\s*\*\s*/i,
  /^ec\s*\*\s*/i,
  /^intuit\s*\*\s*/i,
  /^amzn\s+mktp\s*/i,
  /^chkcard\s+/i,
  /^pos\s+debit\s+/i,
  /^debit\s+card\s+purchase\s+/i,
  /^purchase\s+authorized\s+on\s+/i,
  /^recurring\s+payment\s+authorized\s+on\s+/i,
];

const STATE_CODES = new Set(
  "al ak az ar ca co ct de fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy dc".split(
    " ",
  ),
);

// Common city names that trail US card descriptors. Not bank-specific.
const CITY_TOKENS = new Set(
  (
    "new york los angeles san francisco san jose san diego san antonio santa clara santa monica " +
    "chicago houston phoenix philadelphia dallas austin fort worth jacksonville columbus charlotte " +
    "indianapolis seattle denver boston portland las vegas nashville memphis louisville baltimore " +
    "milwaukee albuquerque tucson fresno sacramento mesa kansas city atlanta omaha raleigh miami " +
    "oakland minneapolis tulsa arlington tampa honolulu anaheim aurora santa ana st louis pittsburgh " +
    "cincinnati orlando irvine newark durham chandler lubbock scottsdale reno boise richmond spokane " +
    "des moines montgomery modesto fayetteville shreveport tacoma oxnard fontana columbus sunnyvale " +
    "mountain view palo alto cupertino fremont hayward berkeley pasadena burbank glendale"
  ).split(" "),
);

const CITY_PHRASES = [
  "new york",
  "los angeles",
  "san francisco",
  "san jose",
  "san diego",
  "san antonio",
  "santa clara",
  "santa monica",
  "santa ana",
  "las vegas",
  "kansas city",
  "fort worth",
  "st louis",
  "des moines",
  "mountain view",
  "palo alto",
];

const TRAILING_NOISE = new Set(["usa", "us", "ca", "online", "inc", "llc", "co", "corp", "the"]);

/** Produce a stable merchant key from a raw statement description. */
export function merchantKey(raw: string): string {
  let s = (raw || "").toString();

  // strip processor prefixes (possibly stacked)
  for (let i = 0; i < 3; i++) {
    const before = s;
    for (const re of PROCESSOR_PREFIXES) s = s.replace(re, "");
    s = s.trim();
    if (s === before) break;
  }

  // dates in any common format
  s = s.replace(/\b\d{1,4}[/\-.]\d{1,2}([/\-.]\d{1,4})?\b/g, " ");
  // store / location numbers
  s = s.replace(/#\s*\d+/g, " ");
  // long reference / authorization strings
  s = s.replace(/\b[a-z]*\d{6,}[a-z0-9]*\b/gi, " ");
  // standalone digit runs of 3+
  s = s.replace(/\b\d{3,}\b/g, " ");
  // punctuation
  s = s
    .replace(/[^a-z0-9 &]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  // trailing state codes / noise words
  let parts = s.split(" ").filter(Boolean);
  while (parts.length > 1) {
    const last = parts[parts.length - 1].toLowerCase();
    if (STATE_CODES.has(last) || TRAILING_NOISE.has(last) || /^\d+$/.test(last)) {
      parts.pop();
    } else break;
  }
  // trailing city names (two-word phrases first, then single tokens)
  for (let pass = 0; pass < 3; pass++) {
    const lower = parts.map((x) => x.toLowerCase());
    const tail2 = lower.slice(-2).join(" ");
    if (parts.length > 3 && CITY_PHRASES.includes(tail2)) {
      parts = parts.slice(0, -2);
      continue;
    }
    const tail1 = lower[lower.length - 1];
    if (parts.length > 2 && CITY_TOKENS.has(tail1)) {
      parts = parts.slice(0, -1);
      continue;
    }
    break;
  }

  // drop a trailing single-letter fragment
  if (parts.length > 1 && parts[parts.length - 1].length === 1) parts.pop();

  const key = parts.join(" ").toUpperCase().trim();
  return key || (raw || "").toUpperCase().trim().slice(0, 60) || "UNKNOWN";
}

/** Parse a money-ish string: currency symbols, thousands separators, parentheses negatives. */
export function parseAmount(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  let s = String(v).trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  if (/^-/.test(s)) {
    neg = true;
    s = s.slice(1);
  }
  if (/-$/.test(s)) {
    neg = true;
    s = s.slice(0, -1);
  }
  s = s.replace(/[^0-9.,]/g, "");
  if (!s) return null;
  // decide decimal separator
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma > lastDot) {
    s = s.replace(/\./g, "").replace(",", ".");
  } else {
    s = s.replace(/,/g, "");
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

const pad = (n: number) => String(n).padStart(2, "0");
export const toISO = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/** Excel serial date -> ISO. */
export function excelSerialToISO(n: number): string | null {
  if (!Number.isFinite(n) || n < 20000 || n > 60000) return null;
  const ms = Math.round((n - 25569) * 86400 * 1000);
  const d = new Date(ms);
  if (isNaN(d.getTime())) return null;
  return toISO(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export type DateOrder = "mdy" | "dmy" | "ymd";

/** Parse one date value given an assumed day/month order. Returns ISO or null. */
export function parseDate(v: unknown, order: DateOrder = "mdy"): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date && !isNaN(v.getTime())) {
    return toISO(v.getFullYear(), v.getMonth() + 1, v.getDate());
  }
  if (typeof v === "number") return excelSerialToISO(v);
  const s = String(v).trim();
  if (!s) return null;

  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return toISO(+m[1], +m[2], +m[3]);

  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) {
    let a = +m[1],
      b = +m[2];
    let y = +m[3];
    if (y < 100) y += y < 70 ? 2000 : 1900;
    let month: number, day: number;
    if (order === "dmy") {
      day = a;
      month = b;
    } else {
      month = a;
      day = b;
    }
    if (month > 12 && day <= 12) {
      const t = month;
      month = day;
      day = t;
    }
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    return toISO(y, month, day);
  }

  m = s.match(/^(\d{8})$/);
  if (m) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;

  const d = new Date(s);
  if (!isNaN(d.getTime())) return toISO(d.getFullYear(), d.getMonth() + 1, d.getDate());
  if (/^\d+(\.\d+)?$/.test(s)) return excelSerialToISO(Number(s));
  return null;
}

/** Does any value prove day-first ordering (first number > 12)? */
export function detectDateOrder(values: unknown[]): DateOrder | null {
  let sawSlashy = false;
  for (const v of values) {
    const s = String(v ?? "").trim();
    let m = s.match(/^(\d{4})[-/.]\d{1,2}[-/.]\d{1,2}/);
    if (m) return "ymd";
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}/);
    if (!m) continue;
    sawSlashy = true;
    if (+m[1] > 12) return "dmy";
    if (+m[2] > 12) return "mdy";
  }
  return sawSlashy ? null : "mdy";
}

export function daysBetween(a: string, b: string): number {
  return Math.abs((Date.parse(a) - Date.parse(b)) / 86400000);
}
