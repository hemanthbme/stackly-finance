# Architecture rules
- Store RSU valuation in the existing snapshot balance alongside shares and price, so all existing financial readers remain compatible.
- Keep new-account validation and deadline calculations in a browser-safe pure module for shared UI use and concrete rule tests.
- Exclude FSA from projection models and projection history; current net worth elsewhere continues to include it.