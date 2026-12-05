# Daily budget reliability
- [x] Deactivate stale duplicate budgets and add an atomic owner-only replacement operation.
- [ ] Make all active-budget readers deterministic and route all budget saves through replacement.
- [ ] Add the prominent daily-budget editor with derived limits, set date, and individual-budget details.
- [ ] Test save/replacement rules and verify the UI and unaffected financial records.

# Plaid sandbox connectivity
- [x] Add AES-GCM encrypted, server-only token storage and household-scoped schema; do not use or probe Vault.
- [x] Add Sandbox server functions, optional mapping, sync logging, and reviewed weekly prefill without changing financial readers.
- [x] Run encryption, subtype-sign, failure/prefill, and isolation tests; 45 tests passed, including existing account regressions.
- [ ] Verify real Sandbox flows only in the Rivera demo household and clean up; requires PLAID_CLIENT_ID / PLAID_SECRET and approved demo sign-in.

# FSA and RSU tracking
- [x] Add nullable account and snapshot fields and account categories.
- [x] Add conditional account fields, ticker labels, and RSU weekly entry.
- [x] Add FSA urgency cards and projection classification.
- [x] Run rule tests, verify demo-only stored data and fixture UI, and clean up test accounts.
- [ ] Real demo-account signed-in browser verification: blocked because session approval is unavailable; fixture UI and actual demo database checks passed separately.