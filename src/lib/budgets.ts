export type BudgetPeriod = "daily" | "weekly" | "monthly";
export type BudgetType = "individual" | "combined";

export interface BudgetSelection {
  id: string;
  budget_type: BudgetType;
  period: BudgetPeriod;
  member_id: string | null;
  daily_limit: number;
  is_active: boolean;
  created_at: string;
}

function newestFirst<T extends BudgetSelection>(a: T, b: T) {
  const byCreatedAt = b.created_at.localeCompare(a.created_at);
  return byCreatedAt || b.id.localeCompare(a.id);
}

export function newestActiveCombinedDailyBudget<T extends BudgetSelection>(budgets: readonly T[]) {
  return budgets
    .filter((budget) =>
      budget.budget_type === "combined" &&
      budget.period === "daily" &&
      budget.is_active
    )
    .sort(newestFirst)[0];
}

export function newestActiveIndividualBudgets<T extends BudgetSelection>(budgets: readonly T[]) {
  const byMember = new Map<string, T>();
  for (const budget of budgets) {
    if (budget.budget_type !== "individual" || !budget.is_active || !budget.member_id) continue;
    const current = byMember.get(budget.member_id);
    if (!current || newestFirst(budget, current) < 0) byMember.set(budget.member_id, budget);
  }
  return Array.from(byMember.values());
}

export function deriveBudgetLimits(dailyLimit: number) {
  return {
    daily: dailyLimit,
    weekly: dailyLimit * 7,
    monthly: dailyLimit * 31,
  };
}
