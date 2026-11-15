import { describe, expect, test, vi, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { encryptPlaidToken } from "./plaid-crypto.server";
import { syncInstitution, removeItem, mapAccount, createLink } from "./plaid.server";

const householdId = "434cc75b-3933-44d9-be90-ef8e62531899";
const credentials = { clientId: "synthetic-fixture", secret: "synthetic-fixture", tokenKey: "synthetic-fixture" };
type Row = Record<string, unknown>;
async function fixture() {
  const tables: Record<string, Row[]> = {
    connected_institutions: [{ id: "institution", household_id: householdId, status: "healthy", plaid_item_id: "item", access_token_ref: await encryptPlaidToken("fixture", credentials.tokenKey, householdId, "item") }],
    connected_accounts: [
      { id: "credit", household_id: householdId, institution_id: "institution", external_account_id: "credit-external", account_id: "credit-local", type: "credit", current_balance: 900 },
      { id: "loan", household_id: householdId, institution_id: "institution", external_account_id: "loan-external", account_id: null, type: "loan", current_balance: 900 },
    ],
    accounts: [{ id: "loan-local", household_id: householdId, category: "car_loan", is_active: true }],
    sync_log: [], weekly_snapshots: [{ id: "history", balance: 467400 }],
  };
  const touched: string[] = [];
  const client = { from: (table: string) => {
    let action = "read"; let payload: Row = {}; let single = false;
    const filters: [string, unknown][] = [];
    const query = {
      select: () => query,
      single: () => { single = true; return query; },
      eq: (key: string, value: unknown) => { filters.push([key, value]); return query; },
      insert: (row: Row) => { action = "insert"; payload = row; return query; },
      update: (row: Row) => { action = "update"; payload = row; return query; },
      then: (resolve: (value: { data: Row | Row[] | null; error: null }) => unknown) => {
        let rows = tables[table].filter((row) => filters.every(([key, value]) => row[key] === value));
        if (action === "insert") { const row = { id: "log", ...payload }; tables[table].push(row); rows = [row]; touched.push(table); }
        if (action === "update") { rows.forEach((row) => Object.assign(row, payload)); touched.push(table); }
        return Promise.resolve(resolve({ data: single ? rows[0] ?? null : rows, error: null }));
      },
    }; return query;
  } } as unknown as SupabaseClient<Database>;
  return { client, tables, touched };
}
function mockBalances(failLoan = false) {
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    const body = JSON.parse(init.body);
    const external = body.options?.account_ids[0];
    if (failLoan && external === "loan-external") return Response.json({ error_code: "ITEM_LOGIN_REQUIRED" }, { status: 400 });
    return Response.json({ accounts: [{ account_id: external, type: external === "credit-external" ? "credit" : "loan", subtype: external === "credit-external" ? "credit card" : "auto", balances: { current: external === "credit-external" ? 2150 : 12400, available: null, iso_currency_code: "USD" } }] });
  }));
}
afterEach(() => vi.unstubAllGlobals());
describe("Sandbox service fixtures (no live household writes)", () => {
  test("sync updates account balances and logs, never snapshots", async () => {
    const f = await fixture(); mockBalances();
    const result = await syncInstitution(f.client, credentials, householdId, "demo-user", "institution");
    expect(result.status).toBe("success"); expect(result.accountsSynced).toBe(2);
    expect(f.tables.connected_accounts.map((row) => row.current_balance)).toEqual([2150, 12400]);
    expect(f.tables.sync_log[0].status).toBe("success");
    expect(f.touched).not.toContain("weekly_snapshots");
    expect(f.tables.weekly_snapshots).toEqual([{ id: "history", balance: 467400 }]);
  });
  test("one account failure retains the other and returns null rather than zero", async () => {
    const f = await fixture(); mockBalances(true);
    const result = await syncInstitution(f.client, credentials, householdId, "demo-user", "institution");
    expect(result.status).toBe("partial"); expect(result.accountsSynced).toBe(1);
    expect(result.readings[1].current_balance).toBeNull();
    expect(f.tables.connected_accounts[1].current_balance).toBeNull();
    expect(f.tables.connected_institutions[0].status).toBe("login_required");
  });
  test("mapping saves the account ID, without names or financial writes", async () => {
    const f = await fixture();
    await mapAccount(f.client, householdId, "loan", "loan-local");
    expect(f.tables.connected_accounts[1].account_id).toBe("loan-local");
    expect(f.touched).toEqual(["connected_accounts"]);
  });
  test("disconnect revokes item, clears token, and preserves history and accounts", async () => {
    const f = await fixture(); const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ removed: true })); vi.stubGlobal("fetch", fetchMock);
    await removeItem(f.client, credentials, householdId, "institution");
    expect(fetchMock.mock.calls[0][0]).toBe("https://sandbox.plaid.com/item/remove");
    expect(f.tables.connected_institutions[0].access_token_ref).toBeNull();
    expect(f.tables.connected_institutions[0].status).toBe("removed");
    expect(f.tables.weekly_snapshots).toEqual([{ id: "history", balance: 467400 }]); expect(f.tables.accounts).toHaveLength(1);
    expect(f.touched).not.toContain("accounts"); expect(f.touched).not.toContain("weekly_snapshots");
  });
  test("Link requests Auth only against Sandbox, with no added data products", async () => {
    const f = await fixture();
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ link_token: "synthetic-link-fixture" }));
    vi.stubGlobal("fetch", fetchMock);
    await createLink(f.client, credentials, householdId, "demo-user");
    expect(fetchMock.mock.calls[0][0]).toBe("https://sandbox.plaid.com/link/token/create");
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.products).toEqual(["auth"]);
    expect(body.user.client_user_id).toBe(`${householdId}:demo-user`);
  });
});