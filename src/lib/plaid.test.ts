import { describe, expect, test } from "vitest";
import { plaidBalance, mappingCompatible, buildPlaidPrefill, isStaleReading } from "./plaid";
import { encryptPlaidToken, decryptPlaidToken } from "./plaid-crypto.server";
import { assertPlaidHousehold } from "./plaid.server";

describe("Plaid balance signs", () => {
  test("credit cards keep a positive amount owed", () => expect(plaidBalance("credit", "credit card", 2150)).toBe(2150));
  test("mortgages keep a positive principal balance", () => expect(plaidBalance("loan", "mortgage", 402300)).toBe(402300));
  test("auto loans keep a positive principal balance", () => expect(plaidBalance("loan", "auto", 12400)).toBe(12400));
  test("student loans keep a positive amount owed", () => expect(plaidBalance("loan", "student", 21000)).toBe(21000));
  test("personal loans keep a positive amount owed", () => expect(plaidBalance("loan", "personal", 7000)).toBe(7000));
  test("other loans keep a positive amount owed", () => expect(plaidBalance("loan", "other", 3200)).toBe(3200));
  test("lender credits do not become phantom debt", () => expect(plaidBalance("credit", "credit card", -50)).toBeNull());
  test("loan overpayment is unavailable rather than inverted", () => expect(plaidBalance("loan", "mortgage", -50)).toBeNull());
  test("missing current balance never becomes zero", () => expect(plaidBalance("depository", "checking", null)).toBeNull());
  test("a real zero balance remains valid", () => expect(plaidBalance("loan", "auto", 0)).toBe(0));
  test("cash balance stays positive", () => expect(plaidBalance("depository", "checking", 5850)).toBe(5850));
});
describe("Reviewed prefill rules", () => {
  const accounts = [{ id: "mapped", category: "checking" as const }, { id: "manual", category: "savings" as const }, { id: "rsu", category: "rsu" as const }, { id: "fsa", category: "fsa" as const }, { id: "home", category: "other_asset" as const }];
  test("only mapped successful balances fill, with reading age", () => {
    const result = buildPlaidPrefill(accounts, [{ account_id: "mapped", current_balance: 5850, last_synced_at: "2026-11-15T04:00:00Z" }]);
    expect(result.values).toEqual({ mapped: "5850", manual: "" });
    expect(result.ages).toEqual({ mapped: "2026-11-15T04:00:00Z" });
  });
  test("failed fetch remains blank, not zero", () => expect(buildPlaidPrefill(accounts, [{ account_id: "mapped", current_balance: null, last_synced_at: null }]).values.mapped).toBe(""));
  test("over 24 hours is stale, exactly 24 hours is not", () => { const now = Date.parse("2026-11-15T06:00:00Z"); expect(isStaleReading("2026-11-14T05:59:59Z", now)).toBe(true); expect(isStaleReading("2026-11-14T06:00:00Z", now)).toBe(false); });
  test("RSU FSA and Home Value cannot map", () => { for (const category of ["rsu", "fsa", "other_asset"] as const) expect(mappingCompatible(category, "investment")).toBe(false); });
  test("cash cannot map to debt", () => expect(mappingCompatible("checking", "credit")).toBe(false));
});
describe("Authenticated encryption", () => {
  // Synthetic local fixture, not a project secret or real Plaid credential.
  const secret = "test-fixture-not-a-real-project-key";
  test("AES-GCM roundtrip stores only a versioned ciphertext envelope", async () => {
    const envelope = await encryptPlaidToken("synthetic-token-fixture", secret, "demo", "item");
    expect(envelope.includes("synthetic-token-fixture")).toBe(false);
    expect(JSON.parse(envelope).v).toBe(1);
    expect(await decryptPlaidToken(envelope, secret, "demo", "item")).toBe("synthetic-token-fixture");
  });
  test("wrong household fails authentication", async () => { const envelope = await encryptPlaidToken("fixture", secret, "demo", "item"); await expect(decryptPlaidToken(envelope, secret, "other", "item")).rejects.toThrow(); });
  test("wrong item fails authentication", async () => { const envelope = await encryptPlaidToken("fixture", secret, "demo", "item"); await expect(decryptPlaidToken(envelope, secret, "demo", "other")).rejects.toThrow(); });
  test("tampering fails authentication", async () => {
    const envelope = JSON.parse(await encryptPlaidToken("fixture", secret, "demo", "item"));
    envelope.tag = btoa("abcdefghijklmnop");
    await expect(decryptPlaidToken(JSON.stringify(envelope), secret, "demo", "item")).rejects.toThrow();
  });
  test("each encryption uses a fresh IV", async () => {
    const first = JSON.parse(await encryptPlaidToken("fixture", secret, "demo", "item"));
    const second = JSON.parse(await encryptPlaidToken("fixture", secret, "demo", "item"));
    expect(first.iv).not.toBe(second.iv);
  });
});
test("cross-household access is rejected before privileged work", async () => {
  const client = { rpc: async () => ({ data: false, error: null }) };
  await expect(assertPlaidHousehold(client as unknown as Parameters<typeof assertPlaidHousehold>[0], "other-household")).rejects.toThrow("do not have access");
});