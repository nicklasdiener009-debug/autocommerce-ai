# Documentation index

Status: current
Owner: CEO session (kept by the briefs that add docs)

One page that maps every documentation directory. A test ([test_docs_index.py](../scripts/tests/test_docs_index.py)) fails when a doc file below `docs/` (one level of each directory listed here) is not linked from this page, so add new docs to the right table.

**Naming.** Briefs and some branches say `docs/ops`; the repository directory is **`docs/operations`**. Use `docs/operations` for runbooks, checklists and ops references. A branch that still adds files under `docs/ops/` (for example `task/B123-04-owner-checklist`) must move them to `docs/operations/` when merged.

## Where to look
| You need | Go to |
|---|---|
| The owner's decisions (D-numbers) | [org/registers/decisions.md](org/registers/decisions.md) |
| What the launch does not do (and the workaround) | [operations/known-limitations.md](operations/known-limitations.md) |
| What the owner must do before the first real order | [operations/owner-launch-checklist.md](operations/owner-launch-checklist.md), then [operations/go-live-checklist.md](operations/go-live-checklist.md) |
| Runbooks and incident handling | `operations/` table below, start with [incident-response.md](operations/incident-response.md) |
| Security rules and reviews | [security/security-baseline.md](security/security-baseline.md), `security/reviews/`, [org/procedures/security.md](org/procedures/security.md) |
| Legal texts (terms, privacy, withdrawal, imprint) | Agent drafts live in the storefront copy, not in docs; the lawyer review (D-048) is item C5 in the [owner launch checklist](operations/owner-launch-checklist.md) |
| Module capsules (entry points, invariants, test commands per module) | `docs/org/capsules/` (arrives with task B132-07; not on every branch yet), until then [org/CONTEXT-PACK.md](org/CONTEXT-PACK.md) |
| How agents work (rules, models, token policy) | [org/README.md](org/README.md), [org/07-token-efficiency-policy.md](org/07-token-efficiency-policy.md), [org/05-model-routing.md](org/05-model-routing.md) |

Other directories without a table: `org/reports/` (stage and worker reports per prompt), `org/prompts/` (owner prompts), `org/templates/`, `org/checklist/` (programme checklist and schema), `security/reviews/` (security review reports), `operations/staging/`, `operations/ci-prep/` and `operations/launch-rehearsal/` (config, CI snippets and screenshots used by the runbooks).


## architecture
| File | Title |
|---|---|
| [architecture/catalogue-import.md](architecture/catalogue-import.md) | Catalogue import: contract (PROMPT-003 workstream B) |
| [architecture/checkout-hardening.md](architecture/checkout-hardening.md) | Checkout hardening: cart binding, session reuse, delayed webhooks, shared rate limits (PROMPT-003) |
| [architecture/commerce-operations.md](architecture/commerce-operations.md) | Commerce operations: programme contract (PROMPT-009 to PROMPT-015) |
| [architecture/first-shopping-journey.md](architecture/first-shopping-journey.md) | First shopping journey: contracts (PROMPT-002, extended in PROMPT-003) |
| [architecture/initial-system-blueprint.md](architecture/initial-system-blueprint.md) | Initial system blueprint |
| [architecture/market-and-checkout-rules.md](architecture/market-and-checkout-rules.md) | Market and checkout rules (NL/DE, test only) |
| [architecture/order-notifications.md](architecture/order-notifications.md) | Guest order notifications (PROMPT-003 workstream C) |
| [architecture/product-lifecycle.md](architecture/product-lifecycle.md) | Product lifecycle: programme contract (PROMPT-004 to PROMPT-008) |
| [architecture/repository-structure.md](architecture/repository-structure.md) | Repository structure |
| [architecture/stack-decision-summary.md](architecture/stack-decision-summary.md) | Stack decision summary (for the owner) |
| [architecture/supplier-connectors.md](architecture/supplier-connectors.md) | Supplier connectors: registry, safe HTTP client and writing a connector |
| [architecture/supplier-pipeline.md](architecture/supplier-pipeline.md) | Supplier integration and product data pipeline: contract (PROMPT-004) |
| [architecture/system-overview.md](architecture/system-overview.md) | System overview |
| [architecture/technology-stack-evaluation.md](architecture/technology-stack-evaluation.md) | Technology stack evaluation |
| [architecture/verification-spike.md](architecture/verification-spike.md) | Verification spike for the approved stack (V-1 to V-11) |

## engineering
| File | Title |
|---|---|
| [engineering/ci-cd.md](engineering/ci-cd.md) | CI/CD design |
| [engineering/contribution-guide.md](engineering/contribution-guide.md) | Contribution guide |
| [engineering/development-standards.md](engineering/development-standards.md) | Development standards |
| [engineering/fault-injection.md](engineering/fault-injection.md) | Fault-injection tests |
| [engineering/git-workflow.md](engineering/git-workflow.md) | Git workflow |
| [engineering/local-development.md](engineering/local-development.md) | Local development |
| [engineering/testing-strategy.md](engineering/testing-strategy.md) | Testing strategy |

## operations
| File | Title |
|---|---|
| [operations/activation-checklist.md](operations/activation-checklist.md) | Activation checklist (test to live) |
| [operations/arm-compatibility.md](operations/arm-compatibility.md) | Arm compatibility |
| [operations/backup-restore.md](operations/backup-restore.md) | Backup and restore |
| [operations/data-retention.md](operations/data-retention.md) | Personal-data retention and export (AG-011-05) |
| [operations/go-live-checklist.md](operations/go-live-checklist.md) | Go-live checklist (owner) |
| [operations/incident-response.md](operations/incident-response.md) | Incident response |
| [operations/launch-rehearsal.md](operations/launch-rehearsal.md) | Launch-day rehearsal on the staging stack (AG-015-39) |
| [operations/known-limitations.md](operations/known-limitations.md) | Known limitations at launch |
| [operations/load-test-reads.md](operations/load-test-reads.md) | Read-traffic load test (storefront and store API) |
| [operations/log-privacy.md](operations/log-privacy.md) | Log privacy |
| [operations/observability.md](operations/observability.md) | Observability |
| [operations/owner-guide.md](operations/owner-guide.md) | Owner guide to the control centre |
| [operations/owner-launch-checklist.md](operations/owner-launch-checklist.md) | Owner launch checklist |
| [operations/performance-baseline.md](operations/performance-baseline.md) | Performance baseline (first shopping journey) |
| [operations/request-ids-and-readiness.md](operations/request-ids-and-readiness.md) | Request ids and readiness (AG-015-10) |
| [operations/staging-bootstrap.md](operations/staging-bootstrap.md) | Staging bootstrap and smoke test |
| [operations/staging-deployment-design.md](operations/staging-deployment-design.md) | Staging deployment design (Oracle Always Free Ampere A1) |
| [operations/staging-runbook.md](operations/staging-runbook.md) | Staging runbook (private Oracle A1 staging) |
| [operations/support-handoff.md](operations/support-handoff.md) | Support hand-off: what a person sees and does |
| [operations/troubleshooting.md](operations/troubleshooting.md) | Troubleshooting: first shopping journey |

## security
| File | Title |
|---|---|
| [security/security-baseline.md](security/security-baseline.md) | Security baseline |

## i18n
| File | Title |
|---|---|
| [i18n/native-speaker-review.md](i18n/native-speaker-review.md) | i18n native-speaker review list (NL, DE) |

## org (organisation, policies)
| File | Title |
|---|---|
| [org/01-environment-audit.md](org/01-environment-audit.md) | Environment audit (PROMPT-000, 2026-11-25) |
| [org/02-constitution.md](org/02-constitution.md) | Project Constitution — AutoCommerce AI |
| [org/03-organisation.md](org/03-organisation.md) | Organisation |
| [org/04-agent-lifecycle.md](org/04-agent-lifecycle.md) | Agent lifecycle |
| [org/05-model-routing.md](org/05-model-routing.md) | Model, effort and tool routing |
| [org/06-project-foundation-audit.md](org/06-project-foundation-audit.md) | PROMPT-001 project foundation audit |
| [org/07-token-efficiency-policy.md](org/07-token-efficiency-policy.md) | Token utilisation and computational efficiency policy |
| [org/CONTEXT-PACK.md](org/CONTEXT-PACK.md) | Context pack for worker threads |
| [org/MIGRATION.md](org/MIGRATION.md) | Migration record — PROMPT-000 organisation into docs/org |
| [org/README.md](org/README.md) | AutoCommerce AI — Organisation Knowledge System (authoritative) |

## org/registers
| File | Title |
|---|---|
| [org/registers/agents.md](org/registers/agents.md) | Agent registry |
| [org/registers/architecture.md](org/registers/architecture.md) | Architecture |
| [org/registers/audit-log.md](org/registers/audit-log.md) | Audit log |
| [org/registers/contracts.md](org/registers/contracts.md) | Integration contracts |
| [org/registers/decisions.md](org/registers/decisions.md) | Decision register |
| [org/registers/improvements.md](org/registers/improvements.md) | Improvement register (separate from prompt requirements) |
| [org/registers/prompts.md](org/registers/prompts.md) | Prompt execution history |
| [org/registers/risks.md](org/registers/risks.md) | Known issues and risk register |
| [org/registers/tasks.md](org/registers/tasks.md) | Task registry |

## org/procedures
| File | Title |
|---|---|
| [org/procedures/failure-recovery.md](org/procedures/failure-recovery.md) | Failure recovery and handovers |
| [org/procedures/git-workspaces.md](org/procedures/git-workspaces.md) | Git and workspace coordination |
| [org/procedures/security.md](org/procedures/security.md) | Permissions and security |
| [org/procedures/update-status.md](org/procedures/update-status.md) | UPDATE STATUS — reconciliation procedure |
| [org/procedures/verification.md](org/procedures/verification.md) | Verification, revision and the completion gate |
