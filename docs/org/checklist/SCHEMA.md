# Programme checklist format (ac-checklist/2)

Status: authoritative
Owner: CEO

The repository copy of every programme checklist from 2026-12-11. It is the durable backing for the interactive checklist page, so the checklist survives a lost account, a lost artifact or a session restart. Reconciliation writes both: the page's database and this file, in the same reconciliation (see [update-status.md](../procedures/update-status.md)).

## File
One JSON file per checklist in `docs/org/checklist/`, for example `programme-checklist.json`. UTF-8, two-space indent, rows sorted by `id`. No secrets, credentials, customer data or personal data.

```json
{
  "schema": "ac-checklist/2",
  "title": "string",
  "updated_at": "2026-12-11T16:00:00Z",
  "last_reconciliation": "REC-0001 or null",
  "requirements": [ { "...": "one object per atomic requirement, fields below" } ],
  "reconciliations": [ { "...": "one object per reconciliation, fields below" } ]
}
```

## Requirement fields
| Field | Type | Rule |
|---|---|---|
| `id` | string | Unique. Pattern `^[A-Z0-9][A-Z0-9-]*$`, e.g. `RST-D04`, `P006-STAGE` |
| `programme` | string | Non-empty, e.g. `RESTORATION`, `PROMPT-004..008`, `PROMPT-009..015` |
| `stage` | string | Non-empty |
| `title` | string | Non-empty; one atomic requirement |
| `priority` | string | One of `P0`, `P1`, `P2`, `P3` |
| `depends_on` | array of strings | Each must be the `id` of another row in the same file; no self-reference |
| `agent` | string | Responsible role or assignment ID; may be empty |
| `status` | string | One of the status values below |
| `evidence_class` | string | One of `independently-reproduced`, `agent-reported`, `owner-confirmed`, `recovered-record`, `simulated`, `environment-blocked`, `not-tested` |
| `evidence` | string | Required (non-empty) when status is `VERIFIED`, `IMPLEMENTED`, `AWAITING REVIEW`, `AWAITING VERIFICATION` or `ACCEPTED RISK` |
| `files`, `commits`, `prs` | arrays of strings | May be empty. `prs` entries are PR numbers as strings, e.g. `"85"` |
| `tests` | string | Test command and result, or empty |
| `reviewer` | string | Required (non-empty) when status is `VERIFIED` |
| `blocker` | string | Required (non-empty) when status is `BLOCKED` |
| `origin` | string | `recovered` (row existed in the previous organisation's records), `reconstructed` (rebuilt from repository evidence), `new` |
| `history` | array | Entries `{ "at": ISO-8601 UTC, "from": status or null, "to": status, "by": string, "note": string }`; last entry's `to` equals `status` |
| `last_reconciled` | string or null | ISO-8601 UTC |

Unknown extra fields are an error, so a typo cannot hide data.

## Status values (owner instruction 2026-12-11, section 22)
`NOT STARTED`, `READY`, `IN PROGRESS`, `IMPLEMENTED`, `AWAITING REVIEW`, `REVISION REQUIRED`, `AWAITING VERIFICATION`, `VERIFIED`, `BLOCKED`, `DEFERRED BY OWNER`, `ACCEPTED RISK`, `NOT APPLICABLE`.

## Progress (derived, never typed)
- Denominator: every row except `NOT APPLICABLE`. `DEFERRED BY OWNER` and `ACCEPTED RISK` stay in the denominator, so deferring work never raises the percentage.
- Verified %: `VERIFIED` rows / denominator, one decimal.
- Implemented %: rows in `IMPLEMENTED`, `AWAITING REVIEW`, `AWAITING VERIFICATION`, `VERIFIED` / denominator.
- Computed by `scripts/org/checklist_progress.py`, which rounds half up like the page (`Math.round(1000*n/d)/10`), so both show the same numbers. Its numbers are meaningful only for a file that passes `scripts/org/checklist_validate.py`; run the validator first.
- Ordering: rows sorted by `id` in plain code-point (ASCII) order. Reconciliation ids follow `REC-NNNN`.

## Reconciliation fields
`{ "id": "REC-0001", "requested_at", "started_at", "finished_at": ISO-8601 UTC, "trigger": "button" | "owner-message" | "ceo" , "summary": string, "changed": [ { "id", "from", "to" } ], "blockers": [string] }`. Times come from `date -u`, never estimates.

## Change log
- 2026-12-11 Created (organisation restoration, RST-D01).
- 2026-12-11 Rounding, validate-first and ordering rules clarified after review AG-RST-03.
