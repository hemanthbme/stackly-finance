import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const household = z.object({ householdId: z.string().uuid() });
const item = household.extend({ institutionId: z.string().uuid() });
const credentials = (clientId: string | undefined, secret: string | undefined, tokenKey: string | undefined) => {
  if (!clientId || !secret || !tokenKey) throw new Error("Add your Plaid Sandbox credentials in Project Settings → Secrets before connecting");
  return { clientId, secret, tokenKey };
};

export const plaidLinkTokenCreate = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(household.extend({ institutionId: z.string().uuid().optional() }))
  .handler(async ({ data, context }) => {
    const service = await import("./plaid.server");
    await service.assertPlaidHousehold(context.supabase, data.householdId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return service.createLink(supabaseAdmin, credentials(process.env["PLAID_CLIENT_ID"], process.env["PLAID_SECRET"], process.env["PLAID_TOKEN_KEY"]), data.householdId, context.userId, data.institutionId);
  });
export const plaidItemExchange = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(household.extend({ publicToken: z.string().min(1).max(1024) }))
  .handler(async ({ data, context }) => {
    const service = await import("./plaid.server");
    await service.assertPlaidHousehold(context.supabase, data.householdId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return service.exchangeItem(supabaseAdmin, credentials(process.env["PLAID_CLIENT_ID"], process.env["PLAID_SECRET"], process.env["PLAID_TOKEN_KEY"]), data.householdId, context.userId, data.publicToken);
  });
export const plaidBalanceSync = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator(item)
  .handler(async ({ data, context }) => {
    const service = await import("./plaid.server");
    await service.assertPlaidHousehold(context.supabase, data.householdId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return service.syncInstitution(supabaseAdmin, credentials(process.env["PLAID_CLIENT_ID"], process.env["PLAID_SECRET"], process.env["PLAID_TOKEN_KEY"]), data.householdId, context.userId, data.institutionId);
  });
export const plaidItemRemove = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator(item)
  .handler(async ({ data, context }) => {
    const service = await import("./plaid.server");
    await service.assertPlaidHousehold(context.supabase, data.householdId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return service.removeItem(supabaseAdmin, credentials(process.env["PLAID_CLIENT_ID"], process.env["PLAID_SECRET"], process.env["PLAID_TOKEN_KEY"]), data.householdId, data.institutionId);
  });
export const plaidAccountMap = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(household.extend({ connectedAccountId: z.string().uuid(), accountId: z.string().uuid().nullable() }))
  .handler(async ({ data, context }) => {
    const service = await import("./plaid.server");
    await service.assertPlaidHousehold(context.supabase, data.householdId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return service.mapAccount(supabaseAdmin, data.householdId, data.connectedAccountId, data.accountId);
  });