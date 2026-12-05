import { describe, expect, test } from "vitest";
import {
  deriveBudgetLimits,
  newestActiveCombinedDailyBudget,
  newestActiveIndividualBudgets,
  type BudgetSelection,
} from "./budgets";

const budget = (overrides: Partial<BudgetSelection>): BudgetSelection => ({
  id: "budget-a",
  budget_type: "combined",
  period: "daily",
  member_id: null,
  daily_limit: 100,
  is_active: true,
  created_at: "2026-05-04T04:52:25Z",
  ...overrides,
});

describe("active budget rules", () => {
  test("the $110 daily budget from 5 December wins over the stale $100 budget regardless of array order", () => {
    const selected = newestActiveCombinedDailyBudget([
      budget({ id: "old", daily_limit: 100 }),
      budget({ id: "new", daily_limit: 110, created_at: "2026-12-05T01:34:14Z" }),
    ]);
    expect(selected?.id).toBe("new");
    expect(selected?.daily_limit).toBe(110);
  });

  test("an inactive newer daily budget cannot replace the active budget", () => {
    const selected = newestActiveCombinedDailyBudget([
      budget({ id: "active", daily_limit: 110 }),
      budget({ id: "inactive", daily_limit: 999, is_active: false, created_at: "2026-12-06T00:00:00Z" }),
    ]);
    expect(selected?.id).toBe("active");
  });

  test("weekly and monthly budgets do not masquerade as a daily budget", () => {
    expect(newestActiveCombinedDailyBudget([
      budget({ period: "weekly", daily_limit: 700 }),
      budget({ id: "monthly", period: "monthly", daily_limit: 3000 }),
    ])).toBeUndefined();
  });

  test("110 per day derives exactly 770 per week and 3410 per month", () => {
    expect(deriveBudgetLimits(110)).toEqual({ daily: 110, weekly: 770, monthly: 3410 });
  });

  test("each member gets only their newest active individual budget", () => {
    const selected = newestActiveIndividualBudgets([
      budget({ id: "member-old", budget_type: "individual", member_id: "member-1", daily_limit: 100 }),
      budget({ id: "member-new", budget_type: "individual", member_id: "member-1", daily_limit: 200.87, created_at: "2026-12-05T00:00:00Z" }),
      budget({ id: "member-two", budget_type: "individual", member_id: "member-2", daily_limit: 50 }),
    ]);
    expect(selected.map((item) => item.id).sort()).toEqual(["member-new", "member-two"]);
  });
});
