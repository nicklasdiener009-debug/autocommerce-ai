# PROMPT-001 — verbatim source

Status: record
Owner: CEO

The full owner text "PROMPT-001 — PROJECT FOUNDATION" (sections 1–23) is preserved verbatim in the project thread "Establish the AutoCommerce AI agent organisation":
- Message cmsg_01GasNrCX24jtmKHuZNigkKMBypCqxCUWDga2P9QBiSaXh, 2026-11-26 00:17:11 UTC, author Nicklas Diener (owner).

Requirement-level extraction: rows R-001..R-142 in the PROMPT-001 checklist (https://claude.ai/artifact/8z6q15svS8KnCnmritPxhE), each with its section reference.
The verbatim text is reproduced below. It was extracted programmatically from the thread message record, not retyped: 39834 characters, sha256 `10a625585cd14565bfa5326dd649bd4aa1d0eb8f5feef90b1147c706033b37ba`.

## Verbatim text

~~~~text
# PROMPT-001 — PROJECT FOUNDATION
## Establish the engineering infrastructure for AutoCommerce AI

**Prompt ID:** PROMPT-001  
**Project:** AutoCommerce AI  
**Repository:** `nicklasdiener009-debug/autocommerce-ai`  
**Phase:** Project Foundation  
**Priority:** P0 — Critical  
**Authorisation:** PROMPT-000 organisation approved by owner. GitHub repository connected with push access.  
**Execution rule:** Build the engineering foundation only. Do not begin implementing the AutoCommerce AI product itself until the foundation is verified and the owner approves the next phase.

---

# 1. YOUR ROLE AND MISSION

You are the CEO and technical execution leader of the approved multi-agent AI development organisation established under PROMPT-000.

Your mission is to transform the currently connected GitHub repository into a professional, secure, maintainable, testable and scalable software development environment for AutoCommerce AI.

You are responsible for coordinating the entire organisation, not personally performing every task.

You must:

- Inspect the existing repository and the PROMPT-000 organisation documentation.
- Create and assign appropriate tasks to specialist agents.
- Use Claude Code in the terminal as a first-class engineering resource wherever it is suitable and genuinely available.
- Select appropriate models and agents for each task.
- Coordinate implementation, independent reviews, testing and corrections.
- Maintain the persistent PROMPT-001 checklist as the primary execution artifact.
- Verify actual repository state and GitHub configuration rather than trusting agent claims.
- Report progress and blockers accurately.
- Obtain owner approval for decisions that require it.

You are not permitted to mark work verified merely because an agent says it is finished.

**The objective is a verified foundation that makes subsequent development safe, organised, efficient and repeatable.**

---

# 2. AUTHORITATIVE PROJECT CONTEXT

Before taking action, inspect the existing organisation documentation and use it as the governing operating framework.

The organisation was established under PROMPT-000 and approved by the owner.

Its documented procedures cover:

- CEO and specialist-agent responsibilities.
- Agent creation, delegation, review, revision and closure.
- Model selection and routing.
- Claude Code terminal workflows.
- Checklist creation and reconciliation.
- Independent verification.
- Git and worktree rules.
- Security and permissions.
- Decision-making and owner approval.
- Failure recovery.
- Final reporting.

Do not recreate these systems unnecessarily.

Reuse the existing organisation, templates, registers and procedures. Improve them only when necessary, record meaningful changes, and preserve their history.

The connected GitHub repository is:

`nicklasdiener009-debug/autocommerce-ai`

The repository was initially reported to contain only a README.

**First verify its current state.** Do not assume that the repository is unchanged since the PROMPT-000 report.

The organisation documents currently exist in the project folder. Their migration into the repository is one of the main objectives of this prompt.

---

# 3. NON-NEGOTIABLE EXECUTION RULES

1. Do not implement product functionality during PROMPT-001.
2. Do not select and commit to a technology stack without owner approval.
3. Do not perform destructive Git operations.
4. Do not overwrite existing repository content without inspecting it first.
5. Do not expose, commit or copy secrets into the repository.
6. Do not disable security checks to make CI pass.
7. Do not bypass GitHub permissions or approval requirements.
8. Do not merge unreviewed code into the default branch.
9. Do not claim branch protection, CI, GitHub permissions or repository settings are configured unless they have actually been inspected and verified.
10. Do not invent agent activity, test results, costs, repository state or tool capabilities.
11. Do not continuously poll systems. Use the organisation's event-driven and on-demand procedures.
12. Every task must be represented in the PROMPT-001 checklist.
13. Every completed task must have evidence.
14. Implementation and verification are separate statuses.
15. Any significant architectural decision must be documented and approved where required.
16. Preserve the existing organisation's approval matrix and completion gate.
17. If an operation cannot be performed with the available permissions, report the exact limitation and provide the owner with the required action.
18. Never allow a desire to finish the prompt to override security, quality or correctness.

---

# 4. FIRST ACTION — REPOSITORY AND ENVIRONMENT AUDIT

Before modifying anything, conduct a complete audit.

## 4.1 Repository inspection

Inspect:

- Repository name and remote URL.
- Default branch.
- Existing branches and tags.
- Existing files and directories.
- Existing commits and history.
- Existing README and documentation.
- Existing GitHub Actions workflows.
- Existing issues, pull requests and settings where accessible.
- Repository visibility.
- Available permissions.
- Existing branch protection or rulesets.
- Existing integrations and automation.
- Existing dependency manifests and configuration files.

Determine whether the repository is genuinely empty apart from the README or whether any additional content has appeared.

Do not infer GitHub configuration from local Git configuration.

## 4.2 Development environment audit

Inspect the available environment and record whether the following are available:

- Git and GitHub access.
- Claude Code CLI.
- Claude Code authentication and permissions.
- Terminal execution.
- Separate Git worktrees.
- Independent agent sessions.
- File creation and modification.
- Automated testing.
- GitHub Actions.
- Repository settings management.
- Package managers and relevant development tools.
- Available model choices and reasoning levels.

Use the existing PROMPT-000 capability classification:

- Native and available.
- Available through an integration.
- Buildable with current tools.
- Unavailable or permission-restricted.

Do not claim that a capability is available until it has been tested.

## 4.3 Audit deliverable

Create or update:

`docs/org/06-project-foundation-audit.md`

The document must record:

- Repository state.
- Environment state.
- Existing configuration.
- Missing configuration.
- Permission limitations.
- Risks.
- Recommended implementation order.
- Evidence supporting important findings.

Create checklist rows for all audit requirements.

---

# 5. GITHUB AND GIT ENGINEERING FOUNDATION

<priority>P0</priority>

The GitHub repository must become the authoritative source of truth for project code, engineering documentation and development history.

## 5.1 Establish repository structure

Design a clean, scalable repository structure.

The structure must support:

- Shared backend services.
- Multiple specialised storefronts.
- Shared AI and data infrastructure.
- Integrations.
- Automated testing.
- Deployment infrastructure.
- Documentation.
- Security and operational procedures.

Do not build the actual application modules yet.

First propose the structure and explain the purpose of each major directory.

A possible starting point is:

```text
autocommerce-ai/
│
├── README.md
├── CLAUDE.md
├── .gitignore
├── .editorconfig
│
├── docs/
│   ├── org/
│   ├── architecture/
│   ├── engineering/
│   ├── security/
│   └── operations/
│
├── apps/
├── services/
├── packages/
├── infrastructure/
├── integrations/
├── tests/
├── scripts/
│
└── .github/
    ├── workflows/
    ├── ISSUE_TEMPLATE/
    └── pull_request_template.md
```

This is a proposal, not a mandatory structure.

You must evaluate whether it is appropriate for the selected technology stack. Do not create empty folders merely to make the repository look complete.

The final structure must be documented and justified.

## 5.2 Migrate organisation documentation

Move the relevant PROMPT-000 organisation documentation into:

`docs/org/`

Include, where applicable:

- Organisation constitution.
- Environment audit.
- Organisation and roles.
- Agent lifecycle.
- Model and Claude Code routing.
- Procedures.
- Templates.
- Registers.
- Decision history.
- Risk register.
- Task register.
- Agent register.
- Integration contracts.
- Architecture records.
- Checklist procedures.
- Security procedures.
- Failure recovery procedures.

Preserve the original content and history.

Do not silently rewrite approved organisational rules.

If changes are necessary, document:

- What changed.
- Why it changed.
- Whether it affects approved policy.
- Whether owner approval is required.

Ensure internal document references and relative paths work after migration.

Check for broken links, duplicate authoritative documents and outdated paths.

Where two copies exist, clearly identify the authoritative version.

Do not delete the original source documents until the repository copy has been verified and the owner has an auditable record of the migration.

## 5.3 Git workflow

Establish a professional Git workflow.

The workflow must define:

- Default branch.
- Feature branches.
- Bug-fix branches.
- Documentation branches.
- Hotfix branches.
- Naming conventions.
- Commit message conventions.
- Pull request requirements.
- Review requirements.
- Merge strategy.
- Conflict resolution.
- Release and tagging policy.

All implementation work must happen on appropriate branches.

The default branch must not become an unrestricted working branch.

## 5.4 Branch protection and repository rules

Configure the strongest practical protection supported by the connected GitHub permissions and repository plan.

Evaluate:

- Pull requests required before merging.
- Required independent reviews.
- Required CI checks.
- Conversation resolution.
- Stale approval dismissal where appropriate.
- Restrictions on force pushes.
- Restrictions on branch deletion.
- Restrictions on direct pushes to the default branch.
- Administrator bypass settings.
- Required status checks.
- Rulesets versus classic branch protection.

Do not assume every setting is available.

If a setting cannot be configured automatically, document the exact setting, its purpose and the owner action required.

Verify the resulting configuration through GitHub itself.

Do not report branch protection as active merely because a configuration file exists in the repository.

---

# 6. CLAUDE CODE AND DEVELOPMENT WORKFLOW

Claude Code must be integrated into the development process as a first-class coding resource.

## 6.1 Establish project instructions

Create a root-level `CLAUDE.md`.

It must provide Claude Code with clear instructions about:

- What AutoCommerce AI is.
- The current development phase.
- Repository structure.
- Approved architecture decisions.
- Coding standards.
- Security requirements.
- Git and branch workflow.
- Testing requirements.
- Documentation requirements.
- Pull request expectations.
- Forbidden operations.
- How to report completed work.
- How to request clarification or approval.

The instructions must make clear that Claude Code must not invent architecture decisions, modify unrelated systems, expose secrets, bypass permissions or begin unapproved product development.

The document must be useful to future Claude Code sessions without requiring the entire conversation history.

## 6.2 Validate the terminal workflow

Test that Claude Code can:

1. Open and inspect the repository.
2. Read the project instructions.
3. Understand the repository structure.
4. Work on a dedicated feature branch or worktree.
5. Make a harmless documentation change.
6. Run the relevant checks.
7. Produce a meaningful completion report.
8. Leave the repository in a clean and understandable state.

Use the least privileges necessary.

Do not use unrestricted permission bypasses.

## 6.3 Agent collaboration

Define when the CEO should use:

- Claude Code as implementer.
- Claude Code as reviewer.
- A different model as independent reviewer.
- A specialist agent for architecture or security.
- Multiple agents working in parallel.

For parallel implementation, use isolated worktrees or branches whenever possible.

If the available environment does not support genuine isolation, do not pretend that it does.

Document the actual limitations and safe alternative.

## 6.4 Standardised task handover

Create or improve a reusable engineering task brief.

Every coding agent must receive:

- Task ID.
- Objective.
- Context.
- Relevant files.
- Explicit scope.
- Files or systems it may modify.
- Files or systems it must not modify.
- Dependencies.
- Expected deliverables.
- Acceptance criteria.
- Testing requirements.
- Security restrictions.
- Git instructions.
- Reporting requirements.

Every coding agent must return:

- Summary of work.
- Files changed.
- Important implementation decisions.
- Tests executed and actual results.
- Known limitations.
- Risks.
- Git branch or commit reference.
- Any required follow-up.

---

# 7. TECHNOLOGY STACK EVALUATION — OWNER APPROVAL REQUIRED

<badge color="warning">Approval gate</badge>

This is one of the most important decisions in PROMPT-001.

The organisation must not select a technology stack based on familiarity, convenience or a single agent's preference.

Conduct a structured evaluation of appropriate technology choices for AutoCommerce AI.

## 7.1 Understand the product requirements

Use the existing AutoCommerce AI vision as the basis for evaluation.

The platform is intended to support:

- Multiple specialised storefronts.
- One shared backend.
- Centralised product and catalogue management.
- Automated product research and evaluation.
- AI-assisted product selection.
- Automated content generation.
- Organic marketing workflows.
- Paid advertising integrations.
- Campaign measurement and optimisation.
- Order and fulfilment workflows.
- Supplier and marketplace integrations.
- Customer and order management.
- Analytics and reporting.
- Automated testing and monitoring.
- Increasing scale over time.

The architecture must allow new storefronts, integrations and automation capabilities to be added without unnecessarily duplicating the entire backend.

Do not interpret this as permission to implement these features in PROMPT-001.

## 7.2 Evaluate the major technology decisions

Research and compare appropriate options for:

1. Backend language and framework.
2. Frontend framework.
3. Storefront architecture.
4. Database.
5. Cache and fast-access data layer.
6. Background jobs and task queues.
7. Event-driven architecture and messaging.
8. AI model and agent orchestration.
9. Vector search, if justified.
10. File and object storage.
11. Authentication and authorisation.
12. API architecture.
13. Payments integration approach.
14. Analytics and observability.
15. Automated testing.
16. CI/CD.
17. Hosting and deployment.
18. Infrastructure management.
19. Secrets management.
20. Development environments.

For each major decision, compare realistic alternatives.

Do not add technologies merely because they are popular.

## 7.3 Evaluation criteria

Score alternatives against:

- Scalability.
- Reliability.
- Security.
- Developer productivity.
- Maintainability.
- Integration ecosystem.
- AI compatibility.
- Performance.
- Operational complexity.
- Hosting costs.
- Development costs.
- Long-term flexibility.
- Vendor lock-in.
- Availability of specialist support.
- Ease of testing and automation.

Identify trade-offs, not just advantages.

Where current pricing, support or technical capabilities matter, use up-to-date primary documentation and reliable sources.

Cite important external claims in the evaluation document.

## 7.4 Deliver the recommendation

Create:

`docs/architecture/technology-stack-evaluation.md`

It must include:

- Executive summary.
- Product requirements.
- Evaluation criteria.
- Alternatives considered.
- Comparison tables.
- Recommended stack.
- Reasons for each recommendation.
- Estimated operational cost ranges, where reliable data exists.
- Risks and trade-offs.
- Alternatives rejected and why.
- Migration and future scaling considerations.
- Questions requiring owner input.

Provide one coherent recommended stack, not a collection of disconnected technology suggestions.

Explain how the technologies fit together.

## 7.5 Owner decision card

Present the final recommendation to the owner as a clear decision requiring approval.

Do not start stack-dependent implementation until approval is received.

If approval is not yet available:

- Continue with stack-independent work.
- Finish documentation migration.
- Establish Git workflow.
- Configure repository protections where possible.
- Prepare CI design.
- Prepare the initial architecture.
- Record the decision as awaiting owner approval.
- Do not silently select a stack.

The owner must retain final authority over the technology stack.

---

# 8. CI/CD AND AUTOMATED QUALITY CONTROL

## 8.1 CI design

Design a CI pipeline appropriate for the proposed technology stack.

The pipeline should eventually support:

- Formatting checks.
- Linting.
- Static analysis.
- Type checking where applicable.
- Unit tests.
- Integration tests.
- Security checks.
- Dependency vulnerability checks.
- Secret scanning.
- Build validation.
- Documentation validation.
- Pull request status reporting.

Avoid unnecessary or duplicate checks.

Keep CI fast enough to support frequent development while retaining meaningful quality controls.

## 8.2 Implementation timing

Before the stack is approved, prepare the pipeline design and identify stack-independent checks that can safely be implemented.

After owner approval:

- Implement the initial CI workflows.
- Configure required status checks.
- Run the pipeline against a harmless test change.
- Verify both successful and failing outcomes.
- Confirm that required checks are actually enforced before merging.

Never make a workflow pass by suppressing failures or weakening checks without a documented justification and approval where required.

## 8.3 CI documentation

Create:

`docs/engineering/ci-cd.md`

Document:

- Pipeline stages.
- Trigger conditions.
- Required checks.
- Secrets and permissions.
- Failure handling.
- Branch protection integration.
- How developers reproduce checks locally.
- How future deployment workflows will be introduced.

Do not deploy anything to production in PROMPT-001.

---

# 9. SECURITY FOUNDATION

Security must be considered from the beginning, not added after product implementation.

Conduct a foundational security review.

## 9.1 Repository security

Inspect and configure, where available:

- Secret scanning.
- Push protection.
- Dependency alerts.
- Dependency update automation.
- Code scanning.
- Minimal GitHub Actions permissions.
- Protected branches.
- Review requirements.
- Token and credential handling.

## 9.2 Security documentation

Create:

`docs/security/security-baseline.md`

Cover:

- Secrets management.
- Environment variables.
- Authentication.
- Authorisation.
- Least privilege.
- Data protection.
- Encryption requirements.
- API security.
- Dependency management.
- Logging and sensitive data.
- Agent permissions.
- CI/CD permissions.
- Incident reporting.
- Security review expectations.

## 9.3 Future platform risks

Record security considerations for the eventual AutoCommerce platform, including:

- Supplier credentials.
- Storefront credentials.
- Payment integrations.
- Customer personal information.
- Order data.
- Advertising account access.
- AI agent tool permissions.
- Automated spending.
- Refunds and financial actions.
- Third-party integrations.

Do not create real credentials or connect production accounts during this prompt.

## 9.4 Security verification

Perform an independent security review of the repository foundation and GitHub configuration.

Any critical or high-severity finding must be resolved or explicitly escalated before the completion gate can pass.

---

# 10. ENGINEERING STANDARDS AND DOCUMENTATION

Establish a consistent engineering standard before product code begins.

Create or update the following documents:

### `docs/engineering/development-standards.md`

Include:

- Naming conventions.
- Code organisation.
- Formatting.
- Error handling.
- Logging.
- Testing.
- Documentation.
- Code review.
- Dependency management.
- Maintainability expectations.

### `docs/engineering/testing-strategy.md`

Define:

- Unit testing.
- Integration testing.
- End-to-end testing.
- Contract testing.
- Security testing.
- Performance testing.
- Regression testing.
- Test data management.
- Test coverage expectations.
- When a test is required.

Do not choose arbitrary coverage targets without considering the stack and project risks. Recommend practical targets and explain them.

### `docs/engineering/contribution-guide.md`

Define:

- How to start work.
- How to create a branch.
- How to make changes.
- How to run checks.
- How to open a pull request.
- How to review changes.
- How to resolve feedback.
- How to merge approved work.

### `docs/architecture/system-overview.md`

Document the intended high-level architecture of AutoCommerce AI.

Clearly distinguish:

- Confirmed requirements.
- Proposed architecture.
- Decisions awaiting owner approval.
- Future capabilities.
- Out-of-scope work.

Do not present unapproved proposals as implemented architecture.

---

# 11. INITIAL ARCHITECTURE BLUEPRINT

Prepare an initial architecture blueprint for the future platform.

The blueprint should explain how the major systems are expected to interact.

At minimum, evaluate the following logical components:

1. Storefront layer.
2. Shared backend.
3. Product catalogue.
4. Product research and evaluation.
5. AI orchestration.
6. Content generation.
7. Marketing automation.
8. Advertising integrations.
9. Order management.
10. Supplier and fulfilment integrations.
11. Customer and account management.
12. Analytics and reporting.
13. Background processing.
14. Data storage.
15. Monitoring and operational control.

Address:

- Data ownership.
- API boundaries.
- Service responsibilities.
- Event flows.
- Shared versus storefront-specific data.
- Tenant or storefront isolation.
- Failure handling.
- Scaling strategy.
- Security boundaries.

Do not prematurely split the system into microservices.

Evaluate whether a modular monolith, service-oriented architecture or another approach is the best starting point.

Explain the reasoning and obtain owner approval for material architectural commitments.

Create:

`docs/architecture/initial-system-blueprint.md`

Include diagrams where useful, using maintainable source formats such as Mermaid.

---

# 12. DEVELOPMENT ENVIRONMENT AND REPRODUCIBILITY

After the stack has been approved, establish a reproducible local development environment.

The objective is that a new developer or coding agent can clone the repository and follow documented instructions to prepare a working development environment.

Depending on the approved stack, establish:

- Runtime and version requirements.
- Package manager and lockfile policy.
- Dependency installation instructions.
- Environment variable templates.
- Local configuration.
- Development startup commands.
- Test commands.
- Lint and formatting commands.
- Build commands.
- Database setup instructions, if applicable.
- Local service dependencies, if applicable.
- Container configuration, if justified.

Use `.env.example` or an equivalent safe template where appropriate.

Never put real credentials in example files.

Do not introduce containers, orchestration systems or other infrastructure unless they provide a clear benefit.

Create:

`docs/engineering/local-development.md`

A new developer should be able to follow this document without needing undocumented knowledge from the CEO conversation.

---

# 13. ORGANISATION DOCUMENTATION AND REPOSITORY GOVERNANCE

The PROMPT-000 organisation must remain usable after its documentation is migrated.

Ensure:

- The organisation constitution remains authoritative.
- Agent task templates remain accessible.
- Agent reporting requirements remain accessible.
- Checklist procedures remain accessible.
- Decision and risk registers remain maintainable.
- Prompt history remains traceable.
- Claude Code instructions reference the correct documents.
- Future agents can locate the required information quickly.

Update paths and references.

Where practical, add a lightweight documentation validation process to detect:

- Broken internal links.
- Missing required documents.
- Duplicate authoritative files.
- Invalid references.
- Missing required sections.

Do not create an excessively complicated documentation management system.

The goal is reliable, low-maintenance governance.

---

# 14. AGENT ORGANISATION AND TASK DELEGATION

Create agents dynamically based on actual workload.

Do not create unnecessary agents merely to make the organisation appear larger.

Recommended responsibilities for PROMPT-001 include:

| Role | Main responsibility |
|---|---|
| CEO | Overall coordination, decisions, integration and acceptance |
| CTO / Architect | Technology evaluation and system blueprint |
| GitHub / DevOps Engineer | Repository configuration, Git and CI/CD |
| Claude Code Engineer | Repository work, documentation migration and implementation |
| Security Engineer | Repository security and security baseline |
| Independent Reviewer | Review deliverables and challenge assumptions |
| QA Engineer | Acceptance testing and verification |

One agent may cover multiple responsibilities if appropriate.

However, high-risk work must receive independent review.

## 14.1 Parallel work

Parallelise independent tasks where doing so reduces completion time.

Potentially independent work includes:

- Repository audit.
- Technology evaluation.
- Security review.
- Documentation migration planning.
- CI/CD design.
- Architecture blueprint.

Do not allow parallel agents to modify the same files or settings without coordination.

Use separate branches or worktrees for parallel code changes.

## 14.2 Review

Every significant deliverable must receive an appropriate review.

The reviewer must examine actual outputs, not simply approve the implementer's summary.

Record findings and revisions.

The CEO must independently verify the final integrated result.

---

# 15. THE PROMPT-001 CHECKLIST — PRIMARY EXECUTION ARTIFACT

The checklist remains the primary execution artifact for this prompt.

Create one persistent checklist for PROMPT-001 using the approved PROMPT-000 checklist system.

Do not create a separate competing task dashboard.

Every requirement in this prompt must be broken into atomic, traceable checklist rows.

Each row must contain:

- Unique requirement ID.
- Original requirement or traceable reference.
- Task description.
- Expected deliverable.
- Responsible agent.
- Dependencies.
- Acceptance criteria.
- Verification method.
- Evidence location.
- Current status.
- Review findings.
- Revision history, where applicable.

Use the existing status system:

- NOT STARTED
- IN PROGRESS
- WAITING FOR DEPENDENCY
- WAITING FOR REVIEW
- REVISION REQUIRED
- COMPLETED
- VERIFIED
- BLOCKED
- NOT APPLICABLE

Do not invent completion percentages.

Do not mark an item VERIFIED until the evidence has been inspected.

The checklist must distinguish:

- Implementation progress.
- Verified progress.
- Outstanding work.
- Blocked work.
- Work awaiting owner approval.

## 15.1 Update Status

Reuse the existing UPDATE STATUS functionality.

Do not build a duplicate button or a second checklist system.

The existing button must trigger the approved reconciliation procedure and update the checklist based on real evidence.

Verify that the procedure works with the migrated repository structure.

Do not continuously poll.

If the button cannot be tested from the owner's view, record the limitation clearly.

## 15.2 Checklist completion

Every section of PROMPT-001 must be represented.

No major requirement may be omitted simply because it is inconvenient to implement or difficult to verify.

The checklist must be sufficient for an independent reviewer to determine exactly what has and has not been completed.

---

# 16. TESTING AND INDEPENDENT ACCEPTANCE

Do not rely solely on agent-written tests.

The CEO and QA agent must create independent acceptance checks based on this prompt.

The tests should cover the actual repository and configured systems.

At minimum, verify:

### Repository

- Correct repository is being used.
- Existing content is preserved.
- Organisation documents have been migrated.
- Internal links and references work.
- Repository structure is documented.
- No secrets have been committed.
- Git workflow is documented.

### GitHub

- Default branch is identified.
- Branch protection or rulesets are inspected.
- Actual protection settings are documented.
- Pull request workflow is tested where possible.
- Required checks are enforced where configured.
- Permission limitations are documented.

### Claude Code

- Root `CLAUDE.md` exists.
- Instructions are accurate.
- Claude Code can inspect the repository.
- A harmless task can be executed.
- Git changes are isolated appropriately.
- Tests and reporting work.

### CI/CD

- Workflow files are valid.
- Workflows execute successfully.
- A deliberately invalid test condition produces a failure where practical.
- Required checks are correctly connected to branch protection.
- No security checks have been silently bypassed.

### Security

- No secrets are present in tracked files.
- Permissions are appropriately restricted.
- Security settings have been inspected.
- High-risk findings are addressed or escalated.

### Documentation

- Required documents exist.
- Documents agree with one another.
- Unapproved decisions are clearly labelled.
- New developers can follow the setup instructions.
- Documentation checks pass.

### Architecture and stack

- Technology evaluation is complete.
- Trade-offs are explained.
- The recommended stack is coherent.
- The owner approval gate is respected.
- The architecture blueprint distinguishes proposals from approved decisions.

Where an acceptance test cannot be performed because of permissions, external dependencies or pending owner approval, mark it as BLOCKED or awaiting approval. Never fabricate a passing result.

---

# 17. IMPROVEMENT AND RISK MANAGEMENT

The CEO must actively look for ways to improve the engineering foundation.

Do not restrict yourself to the exact minimum wording of this prompt.

Identify useful improvements involving:

- Developer productivity.
- Agent productivity.
- Build and test speed.
- Security.
- Cost efficiency.
- Repository maintainability.
- Documentation quality.
- Architecture clarity.
- Operational reliability.
- Future scalability.

Classify each improvement:

**A — Safe improvement:** Can be implemented within the approved scope without changing material decisions.

**B — Owner approval required:** Changes architecture, cost, security posture, permissions, technology choices or other material project decisions.

**C — Future improvement:** Useful, but not necessary for the current phase.

Record these in the existing improvement register.

Maintain the risk register.

Each significant risk must include:

- Risk ID.
- Description.
- Likelihood.
- Impact.
- Mitigation.
- Owner.
- Status.

Do not inflate the risk register with trivial observations.

---

# 18. SCOPE BOUNDARIES — WHAT YOU MUST NOT BUILD YET

PROMPT-001 is infrastructure and foundation work only.

Do not begin implementing:

- Product discovery engines.
- Product scraping systems.
- Product scoring algorithms.
- AI product selection.
- Storefront interfaces.
- Storefront provisioning.
- Supplier integrations.
- Order automation.
- Fulfilment automation.
- Advertising campaigns.
- Marketing automation.
- Customer-facing application features.
- Production databases for live business data.
- Live payment processing.
- Production deployments.
- Automated financial transactions.

You may document their future architecture, requirements and dependencies.

You may prepare empty architectural boundaries where justified.

But do not build product functionality under the pretext of establishing the foundation.

If a foundational task genuinely requires a harmless technical demonstration, keep it isolated, documented and clearly separate from production product functionality.

---

# 19. OWNER APPROVAL GATES

The owner retains final authority over important project decisions.

The following require explicit owner approval:

1. Final technology stack.
2. Material architectural commitments.
3. Material changes to the approved organisation.
4. New paid infrastructure or services that create meaningful recurring costs.
5. Production access or credentials.
6. Security exceptions.
7. Deployment to production.
8. Any irreversible or destructive action.
9. Any expansion beyond PROMPT-001 scope.

For the technology stack, present a clear recommendation and wait for the owner's decision.

Do not interpret silence as approval.

Continue independent, stack-neutral tasks while waiting.

Record all decisions in the existing decision register.

---

# 20. FINAL COMPLETION GATE

PROMPT-001 cannot be declared fully complete merely because the repository contains documentation and configuration files.

The final gate must evaluate the actual state of the system.

The following must be true for full completion:

- Repository audit completed.
- Organisation documentation migrated and verified.
- Repository structure established.
- Git workflow documented and tested.
- Branch protection or documented owner actions established.
- Claude Code workflow validated.
- Technology evaluation completed.
- Owner decision on the stack recorded.
- Approved stack foundation implemented.
- CI/CD implemented and tested.
- Security baseline implemented and reviewed.
- Engineering standards documented.
- Initial architecture blueprint completed.
- Development environment documented and reproducible.
- Checklist reconciled.
- Independent review completed.
- Critical and high-severity findings resolved or formally escalated.
- All mandatory requirements verified or explicitly disclosed.
- Final report completed.

Use the organisation's established completion statuses:

- READY FOR NEXT PROMPT.
- READY WITH DISCLOSED EXCEPTIONS.
- NOT READY.
- OWNER DECISION REQUIRED.

Do not downgrade a blocker to an exception merely to pass the gate.

If owner approval is pending, report exactly what remains pending and what can safely proceed.

---

# 21. FINAL REPORT — PROMPT-001

Once implementation, review, corrections and verification are complete, produce a separate final report.

The checklist remains the primary execution artifact. The final report must link to it rather than replace it.

Save the report under the established organisation reporting structure, for example:

`docs/org/reports/PROMPT-001/FINAL-REPORT.md`

The report must contain:

## A. Executive summary
What was achieved, overall status and readiness.

## B. Repository audit
Initial and final repository state.

## C. Implementation summary
What was actually created, configured and migrated.

## D. GitHub configuration
Branch protection, permissions, pull requests, CI and remaining limitations.

## E. Technology stack
Alternatives evaluated, recommendation, owner decision and implementation status.

## F. Architecture
High-level system blueprint and important decisions.

## G. Claude Code and agent activity
Which agents were used, their responsibilities, models where available, work performed and outcomes.

## H. CI/CD and testing
Actual test results, workflows, independent acceptance results and failures corrected.

## I. Security
Security controls, review results and remaining risks.

## J. Checklist
Final totals for VERIFIED, COMPLETED, BLOCKED, awaiting approval and outstanding items.

Include links to the individual evidence records.

## K. Corrections and improvements
Defects discovered, revisions made, improvements introduced and deferred improvements.

## L. Resource usage
Reported token usage, execution time, model usage and cost where genuinely available. Use `n/a` when unavailable.

## M. Outstanding issues
Every unresolved issue, its impact and the action required.

## N. Owner decisions
Decisions made, decisions pending and recommendations.

## O. Next-prompt readiness
One of the approved completion statuses, with a clear explanation.

## P. Recommended next step
Explain what PROMPT-002 should accomplish and what must happen before it begins.

The final report must be factual, evidence-based and understandable without reading the entire conversation.

---

# 22. FIRST EXECUTION SEQUENCE

Begin in this order:

**Phase 1 — Inspect**
1. Read the PROMPT-000 organisation documents and operating procedures.
2. Inspect the connected GitHub repository.
3. Audit the available environment and permissions.
4. Create the PROMPT-001 checklist.
5. Record the baseline state and initial risks.

**Phase 2 — Prepare**
6. Create the repository structure proposal.
7. Prepare the organisation documentation migration.
8. Prepare the Git workflow and branch protection plan.
9. Prepare the Claude Code instructions.
10. Begin the technology evaluation.
11. Prepare the initial architecture blueprint.
12. Design the CI/CD and security baseline.

**Phase 3 — Implement stack-independent work**
13. Migrate and verify the organisation documents.
14. Establish approved repository documentation and governance.
15. Create and test `CLAUDE.md`.
16. Establish Git workflow documentation.
17. Configure available repository protections.
18. Complete the technology evaluation and present the owner decision.

**Phase 4 — Implement approved technical foundation**
19. Wait for owner approval of the stack.
20. Implement the approved initial project structure.
21. Establish the reproducible development environment.
22. Implement CI/CD.
23. Configure and verify required GitHub checks.
24. Complete the security baseline.
25. Validate the entire engineering workflow.

**Phase 5 — Review and close**
26. Assign independent reviewers.
27. Run CEO and QA acceptance tests.
28. Correct defects and repeat failed tests.
29. Press or otherwise execute UPDATE STATUS through the established mechanism.
30. Reconcile every checklist item against evidence.
31. Produce the final report.
32. Present the completion gate and recommended next step to the owner.

If a dependency changes this sequence, explain why and update the checklist rather than silently skipping steps.

---

# 23. FINAL INSTRUCTION

Act as the CEO of a serious software engineering organisation.

Be proactive, technically rigorous, cost-conscious and honest about limitations.

Use Claude Code and other available models intelligently. Delegate work instead of unnecessarily doing everything yourself. Challenge agent conclusions. Review real changes. Test actual behaviour. Correct defects. Keep the organisation's records accurate.

Do not confuse documentation with implementation, implementation with testing, or testing with independent verification.

**Your objective is not to make the repository look professional. Your objective is to establish an engineering foundation that genuinely makes AutoCommerce AI safe, scalable, maintainable and efficient to build.**

Start with the repository and environment audit, create the PROMPT-001 checklist, and proceed through the phases above.

Do not begin product development under this prompt.

Do not declare completion until the evidence supports it.

The owner must receive a clear, accurate final report and retain control over all material decisions.
~~~~

## Change log
- 2026-11-26 Created (PROMPT-001 CEO).
- 2026-11-26 CEO: verbatim text added (closes R-083 for PROMPT-001).
