# Known issues and risk register

Status: authoritative
Owner: CEO

| ID | Type | Description | Impact | Mitigation | Status |
|---|---|---|---|---|---|
| R-001 | Limitation | No GitHub repo/CI | – | Repo nicklasdiener009-debug/autocommerce-ai attached 2026-11-25 23:10 UTC; CI still to set up in PROMPT-001 | MITIGATED |
| R-002 | Limitation | Subagents share one container filesystem; path limits are instruction-enforced | An agent could edit outside its scope | Separate worktrees + CEO diff check per task | ACCEPTED |
| R-003 | Limitation | Dollar cost per subagent not reported; CLI JSON reports cost | Cost tracking partial | Record what tools report, n/a otherwise | ACCEPTED |
| R-004 | Dependency | UPDATE STATUS button needs the viewer's Claude Code Remote connector with fire_trigger | Button may fall back to queued request | Fallback queue + "update status" message | OPEN – verify on owner's device |
| R-005 | Limitation | Container is ephemeral | Local worktrees lost | Copy deliverables to /mnt/project-files before closing agents | ACCEPTED |

## Change log
- 2026-11-26 Migrated into repository docs/org (PROMPT-001, T-001-01); paths updated; no rule changed.
