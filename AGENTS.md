# Architecture rules
- Store RSU valuation in the existing snapshot balance alongside shares and price, so all existing financial readers remain compatible.
- Keep new-account validation and deadline calculations in a browser-safe pure module for shared UI use and concrete rule tests.
- Exclude FSA from projection models and projection history; current net worth elsewhere continues to include it.
- Keep Plaid calls in authenticated TanStack server functions, checking household membership before privileged access; financial readers stay snapshot-only.
- Encrypt item tokens with versioned AES-256-GCM envelopes bound to household/item IDs; clients receive only explicitly granted safe institution columns.
- Centralize Plaid sign/mapping/prefill rules in browser-safe helpers and persist source per reviewed snapshot; missing readings never become zero.