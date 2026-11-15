import { describe, expect, test } from "vitest";
import { rsuValue, defaultFsaDeadline, fsaPace } from "./account-tracking";
import { ASSET_CATEGORIES, CASH_CATEGORIES, INVESTMENT_CATEGORIES, RETIREMENT_CATEGORIES, accountLabel, signedBalance } from "./finance";
import { buildAccountModels, projectScenario } from "./projection";
import type { Account, Snapshot } from "./data-hooks";

const account = (category: Account["category"]): Account => ({ id: category, household_id: "demo", member_id: null, name: category, category, ownership: "joint", institution: null, is_active: true, include_in_net_worth: true });
const snapshot = (category: string, balance: number, contribution = 0): Snapshot => ({ id: category, household_id: "demo", account_id: category, week_ending: "2026-11-15", balance, contribution, payment: 0, notes: null });
describe("New account rules", () => {
  test("1250 vested shares at 184.20 store a balance of 230250", () => expect(rsuValue("1250", "184.20")).toBe(230250));
  test("blank shares cannot silently store zero", () => expect(rsuValue("", "184.20")).toBeNull());
  test("blank price cannot silently store zero", () => expect(rsuValue("1250", "")).toBeNull());
  test("negative shares are rejected", () => expect(rsuValue("-1", "184.20")).toBeNull());
  test("negative price is rejected", () => expect(rsuValue("1250", "-1")).toBeNull());
  test("explicit zero is valid", () => expect(rsuValue("0", "184.20")).toBe(0));
  test("RSU is a positive asset and an investment", () => { expect(signedBalance("rsu", 230250)).toBe(230250); expect(INVESTMENT_CATEGORIES.includes("rsu")).toBe(true); });
  test("FSA is a positive asset with no cash, retirement or investment grouping", () => { expect(signedBalance("fsa", 700)).toBe(700); expect(ASSET_CATEGORIES.includes("fsa")).toBe(true); expect([...CASH_CATEGORIES, ...INVESTMENT_CATEGORIES, ...RETIREMENT_CATEGORIES].includes("fsa")).toBe(false); });
  test("ticker appears beside RSU name only", () => { expect(accountLabel({ name: "Shares", category: "rsu", ticker: "AAPL" })).toBe("Shares (AAPL)"); expect(accountLabel({ name: "Checking", category: "checking", ticker: "AAPL" })).toBe("Checking"); });
  test("FSA defaults to December 31 of current year", () => expect(defaultFsaDeadline("2026-11-15")).toBe("2026-12-31"));
  test("700 over 47 days requires 14.89 per day", () => { const pace = fsaPace(700, "2027-01-01", "2026-11-15"); expect(pace.days).toBe(47); expect(pace.daily?.toFixed(2)).toBe("14.89"); });
  test("past deadline does not produce negative daily pace", () => { const pace = fsaPace(700, "2026-11-14", "2026-11-15"); expect(pace.passed).toBe(true); expect(pace.daily).toBeNull(); });
  test("due today avoids division by zero", () => expect(fsaPace(700, "2026-11-15", "2026-11-15").daily).toBeNull());
  test("30 days is normal, 29 warning, 7 warning, 6 destructive", () => {
    expect(fsaPace(700, "2026-12-15", "2026-11-15").tone).toBe("normal");
    expect(fsaPace(700, "2026-12-14", "2026-11-15").tone).toBe("warning");
    expect(fsaPace(700, "2026-11-22", "2026-11-15").tone).toBe("warning");
    expect(fsaPace(700, "2026-11-21", "2026-11-15").tone).toBe("destructive");
  });
  test("projection includes RSU and excludes FSA", () => { const models = buildAccountModels([account("rsu"), account("fsa")], [snapshot("rsu", 230250), snapshot("fsa", 700)]); expect(models.map((m) => m.id)).toEqual(["rsu"]); });
  test("RSU compounds identically to brokerage and reads contribution", () => {
    const levers = { investReturnPct: 6, appreciationPct: 3, cashMultiplier: 1 };
    const rsu = projectScenario(buildAccountModels([account("rsu")], [snapshot("rsu", 230250, 120)]), levers, 0, 1);
    const brokerage = projectScenario(buildAccountModels([account("brokerage")], [snapshot("brokerage", 230250, 120)]), levers, 0, 1);
    expect(rsu.netWorth).toEqual(brokerage.netWorth);
    expect(rsu.netWorth[1]).toBeCloseTo(230250 * 1.005 + 520, 6);
  });
  test("existing debt still subtracts its positive balance", () => expect(signedBalance("car_loan", 12400)).toBe(-12400));
  test("every existing asset and liability retains its signed balance", () => {
    for (const c of ["checking", "savings", "retirement_401k", "brokerage", "ira", "other_asset"] as const) expect(signedBalance(c, 100)).toBe(100);
    for (const c of ["credit_card", "car_loan", "mortgage", "student_loan", "personal_loan", "other_liability"] as const) expect(signedBalance(c, 100)).toBe(-100);
    expect(CASH_CATEGORIES).toEqual(["checking", "savings"]);
    expect(RETIREMENT_CATEGORIES).toEqual(["retirement_401k", "ira"]);
  });
});