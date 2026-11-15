# Plaid sandbox connectivity
- [ ] Verify permitted secure vault token creation, resolution, and deletion: extension is installed, but secure lifecycle verification was blocked by the platform's secrets-access restriction.
- [ ] Add sandbox connectivity, optional mapping, sync logging, and reviewed weekly prefill; blocked pending verified vault lifecycle and PLAID_CLIENT_ID / PLAID_SECRET.
- [ ] Verify sandbox flows only in the demo household and clean up test data; blocked pending connectivity implementation and demo sign-in access.

# FSA and RSU tracking
- [x] Add nullable account and snapshot fields and account categories.
- [x] Add conditional account fields, ticker labels, and RSU weekly entry.
- [x] Add FSA urgency cards and projection classification.
- [x] Run rule tests, verify demo-only stored data and fixture UI, and clean up test accounts.
- [ ] Real demo-account signed-in browser verification: blocked because session approval is unavailable; fixture UI and actual demo database checks passed separately.