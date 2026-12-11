# Wave 2 addendum to the common rules

Status: authoritative
Owner: CEO

Applies to every wave 2 brief, on top of [AG-0915-00-common-rules.md](AG-0915-00-common-rules.md). Where they differ, this file wins.

- **Base.** Branch `task/<ID>-<slug>` from `claude/prompt-009-015-wave-1` at the commit the lead names. That branch is `main` (with PROMPT-007 and 008 merged) plus all six wave 1 worker branches and their wiring. Some wave 1 branches still get small review fixes; the lead merges them into the integration branch. Do not depend on behaviour a review fix might change; depend on the ports and the contract.
- **Use wave 1 through its interfaces only.** Governance through `GovernancePort` (`resolveGovernance(container)`), exceptions through `ExceptionPort` (`EXCEPTION_PORT_KEY`), the ledger, supplier orders and support through their module services' public methods, pure code from `src/lib/order-ops`, `src/lib/pricing`, `src/lib/currency`, `src/lib/markets`, `src/lib/marketing-channels`. Never edit wave 1 paths. If you need a change there, message the lead with the exact change.
- **DRAFT contract sections.** Your brief's section is a DRAFT in the contract; the brief plus that section is authoritative for you. Put any interpretation in your report under "Contract text proposed", so the lead can freeze it as contract v1.3.
- **Action keys.** Use actions from `src/lib/governance/catalogue.ts`. If you need a new action, propose it in your report and use it behind the port; the lead adds it to the catalogue at integration.
- **Wiring.** Same rule as wave 1: one final commit `chore(<ID>): wiring for integration` with only your entries in `medusa-config.ts` and `middlewares.ts`. Jobs and subscribers live in your owned files, no wiring needed.
- **HTTP specs.** You run your own HTTP spec in your own container; the fixed port is only a problem inside one container.
- **Reviewer logs.** If you run subagents, give each its own log file prefix.
