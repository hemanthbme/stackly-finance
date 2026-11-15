import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { encryptPlaidToken, decryptPlaidToken } from "./plaid-crypto.server";
import { plaidBalance, mappingCompatible } from "./plaid";

type Client = SupabaseClient<Database>;
type Credentials = { clientId: string; secret: string; tokenKey: string };
type PlaidAccount = { account_id: string; name: string; type: string; subtype: string | null; mask: string | null; balances: { current: number | null; available: number | null; iso_currency_code: string | null } };
class PlaidError extends Error {
  constructor(public code: string, public status: number) { super(`Plaid Sandbox request failed (${status}): ${code}`); }
}
function check<T>(result: { data: T; error: { message: string } | null }): NonNullable<T> {
  if (result.error) throw new Error(result.error.message);
  // Mutation requests without RETURNING legitimately return null.
  return result.data as NonNullable<T>;
}
export async function assertPlaidHousehold(client: Pick<Client, "rpc">, householdId: string) {
  const allowed = check(await client.rpc("is_household_member", { _household_id: householdId }));
  if (!allowed) throw new Error("You do not have access to this household");
}
async function call<T>(credentials: Credentials, path: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(`https://sandbox.plaid.com${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", "PLAID-CLIENT-ID": credentials.clientId, "PLAID-SECRET": credentials.secret, "Plaid-Version": "2020-09-14" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) {
    // Never log raw provider bodies: they may contain credentials or tokens.
    const value = await response.json().catch(() => ({})) as { error_code?: string };
    const code = /^[A-Z_]+$/.test(value.error_code ?? "") ? String(value.error_code) : "PROVIDER_ERROR";
    console.error("Plaid Sandbox request failed", response.status, code);
    throw new PlaidError(code, response.status);
  }
  return response.json() as Promise<T>;
}
async function institution(admin: Client, householdId: string, id: string) {
  const result = check(await admin.from("connected_institutions")
    .select("id,household_id,status,access_token_ref,plaid_item_id,institution_name")
    .eq("id", id).eq("household_id", householdId).single());
  if (!result || result.status === "removed" || !result.access_token_ref || !result.plaid_item_id) throw new Error("Connected bank unavailable");
  return { ...result, access_token_ref: result.access_token_ref, plaid_item_id: result.plaid_item_id };
}
export async function createLink(admin: Client, credentials: Credentials, householdId: string, userId: string, institutionId?: string) {
  const body: Record<string, unknown> = { user: { client_user_id: `${householdId}:${userId}` }, client_name: "Stackly Sandbox", country_codes: ["US"], language: "en" };
  if (institutionId) {
    const item = await institution(admin, householdId, institutionId);
    body.access_token = await decryptPlaidToken(item.access_token_ref, credentials.tokenKey, householdId, item.plaid_item_id);
  } else {
    // Balance cannot initialize Link alone. Auth is the minimum companion
    // product; no Auth endpoints or transaction/investment/liability data used.
    body.products = ["auth"];
  }
  const result = await call<{ link_token: string }>(credentials, "/link/token/create", body);
  return { linkToken: result.link_token };
}
export async function exchangeItem(admin: Client, credentials: Credentials, householdId: string, userId: string, publicToken: string) {
  const result = await call<{ access_token: string; item_id: string }>(credentials, "/item/public_token/exchange", { public_token: publicToken });
  let insertedId: string | undefined;
  try {
    const data = await call<{ accounts: PlaidAccount[]; item: { institution_id: string | null } }>(credentials, "/accounts/get", { access_token: result.access_token });
    let institutionName = "Sandbox institution";
    if (data.item.institution_id) {
      const info = await call<{ institution: { name: string } }>(credentials, "/institutions/get_by_id", { institution_id: data.item.institution_id, country_codes: ["US"] });
      institutionName = info.institution.name;
    }
    const encrypted = await encryptPlaidToken(result.access_token, credentials.tokenKey, householdId, result.item_id);
    const inst = check(await admin.from("connected_institutions").insert({ household_id: householdId, provider: "plaid_sandbox", institution_name: institutionName, institution_id: data.item.institution_id, plaid_item_id: result.item_id, access_token_ref: encrypted, created_by: userId, status: "healthy" }).select("id").single());
    insertedId = inst.id;
    if (data.accounts.length) check(await admin.from("connected_accounts").insert(data.accounts.map((a) => ({ household_id: householdId, institution_id: inst.id, external_account_id: a.account_id, account_id: null, name: a.name, type: a.type, subtype: a.subtype, mask: a.mask, current_balance: null, available_balance: null, currency: a.balances.iso_currency_code }))));
    return { institutionId: inst.id, accountsDiscovered: data.accounts.length };
  } catch (error) {
    // If local persistence fails, revoke the upstream item and clear any
    // partially inserted local connection (never any financial history).
    await call(credentials, "/item/remove", { access_token: result.access_token }).catch(() => undefined);
    if (insertedId) {
      await admin.from("connected_accounts").delete().eq("institution_id", insertedId).eq("household_id", householdId);
      await admin.from("connected_institutions").delete().eq("id", insertedId).eq("household_id", householdId);
    }
    throw error;
  }
}
export async function syncInstitution(admin: Client, credentials: Credentials, householdId: string, userId: string, id: string) {
  const item = await institution(admin, householdId, id);
  const started = new Date().toISOString();
  const log = check(await admin.from("sync_log").insert({ household_id: householdId, institution_id: id, status: "failed", created_by: userId, started_at: started }).select("id").single());
  const saved = check(await admin.from("connected_accounts").select("id,external_account_id,account_id").eq("institution_id", id).eq("household_id", householdId));
  const readings: { account_id: string | null; current_balance: number | null; last_synced_at: string | null }[] = [];
  let accountsSynced = 0;
  let failed = 0;
  let errorCode: string | null = null;
  let loginRequired = false;
  try {
    const accessToken = await decryptPlaidToken(item.access_token_ref, credentials.tokenKey, householdId, item.plaid_item_id);
    // Request each discovered account independently: a failed account cannot
    // discard another account's fresh balance.
    for (const account of saved) {
      try {
        const result = await call<{ accounts: PlaidAccount[] }>(credentials, "/accounts/balance/get", { access_token: accessToken, options: { account_ids: [account.external_account_id] } });
        const fresh = result.accounts.find((a) => a.account_id === account.external_account_id);
        const balance = fresh ? plaidBalance(fresh.type, fresh.subtype, fresh.balances.current) : null;
        if (!fresh || balance == null) throw new PlaidError("BALANCE_UNAVAILABLE", 200);
        const now = new Date().toISOString();
        check(await admin.from("connected_accounts").update({ current_balance: balance, available_balance: fresh.balances.available, currency: fresh.balances.iso_currency_code, last_synced_at: now }).eq("id", account.id).eq("household_id", householdId).eq("external_account_id", fresh.account_id));
        readings.push({ account_id: account.account_id, current_balance: balance, last_synced_at: now }); accountsSynced++;
      } catch (error) {
        failed++; errorCode = error instanceof PlaidError ? error.code : "SYNC_FAILED";
        check(await admin.from("connected_accounts").update({ current_balance: null, available_balance: null }).eq("id", account.id).eq("household_id", householdId));
        readings.push({ account_id: account.account_id, current_balance: null, last_synced_at: null });
        if (errorCode === "ITEM_LOGIN_REQUIRED") loginRequired = true;
      }
    }
  } catch (error) {
    failed = saved.length || 1; errorCode = error instanceof PlaidError ? error.code : "SYNC_FAILED";
    check(await admin.from("connected_accounts").update({ current_balance: null, available_balance: null }).eq("institution_id", id).eq("household_id", householdId));
    for (const a of saved) readings.push({ account_id: a.account_id, current_balance: null, last_synced_at: null });
  }
  const status = failed ? accountsSynced ? "partial" : "failed" : "success";
  if (loginRequired) errorCode = "ITEM_LOGIN_REQUIRED";
  const finished = new Date().toISOString();
  check(await admin.from("sync_log").update({ finished_at: finished, status, accounts_synced: accountsSynced, error_code: errorCode, error_message: errorCode ? `Sandbox sync: ${errorCode}` : null }).eq("id", log.id).eq("household_id", householdId));
  check(await admin.from("connected_institutions").update({ ...(accountsSynced ? { last_synced_at: finished } : {}), status: errorCode === "ITEM_LOGIN_REQUIRED" ? "login_required" : status === "success" ? "healthy" : status, error_code: errorCode }).eq("id", id).eq("household_id", householdId));
  return { status, accountsSynced, errorCode, readings };
}
export async function removeItem(admin: Client, credentials: Credentials, householdId: string, id: string) {
  const item = await institution(admin, householdId, id);
  const accessToken = await decryptPlaidToken(item.access_token_ref, credentials.tokenKey, householdId, item.plaid_item_id);
  try { await call(credentials, "/item/remove", { access_token: accessToken }); }
  catch (error) { if (!(error instanceof PlaidError) || error.code !== "ITEM_NOT_FOUND") throw error; }
  check(await admin.from("connected_institutions").update({ access_token_ref: null, plaid_item_id: null, status: "removed", error_code: null }).eq("id", id).eq("household_id", householdId));
  check(await admin.from("connected_accounts").update({ account_id: null, current_balance: null, available_balance: null }).eq("institution_id", id).eq("household_id", householdId));
  return { removed: true };
}
export async function mapAccount(admin: Client, householdId: string, connectedId: string, accountId: string | null) {
  const connected = check(await admin.from("connected_accounts").select("id,type,institution_id").eq("id", connectedId).eq("household_id", householdId).single());
  await institution(admin, householdId, connected.institution_id);
  if (accountId) {
    const account = check(await admin.from("accounts").select("id,category,is_active").eq("id", accountId).eq("household_id", householdId).single());
    if (!account.is_active || !mappingCompatible(account.category, connected.type)) throw new Error("Choose an active account with a matching account type");
  }
  check(await admin.from("connected_accounts").update({ account_id: accountId }).eq("id", connectedId).eq("household_id", householdId));
  return { mapped: true };
}