# Support hand-off: what a person sees and does

Status: proposed
Owner: Support engineer (AG-010-12)

For the store owner. The support classifier never decides a sensitive case on its own: anything it is not sure about, and everything listed below, goes to a person. This page says how those cases reach you, what the queue shows, and what you do next. The rules the classifier follows are frozen in [contract 5.4](../architecture/commerce-operations.md#54-classification-and-drafts-frozen-v1); nothing here changes them. Nothing is ever sent to a customer without a person approving it.

## Where to look

`GET /admin/ac/support/queue` (admin login, `x-ac-store-id` header for the store) lists the store's **escalated** cases. Most urgent first (urgent, high, normal, low), oldest first within a priority. Each entry shows:

| Field | Meaning |
|---|---|
| `id`, `store_id` | The case and the store it belongs to. A store never sees another store's cases. |
| `reasons` | Why it was escalated (see below). One case can have several. |
| `priority`, `category`, `language`, `channel` | How the classifier read it. |
| `waiting_minutes` | Time since the customer wrote. |
| `text_excerpt` | The first 280 characters of the customer's text, with e-mail addresses, phone and card numbers, IBANs, links and long tokens replaced by `[email]`, `[number]`, `[iban]`, `[link]`, `[token]`. Markup, comments and invisible characters are removed (`hidden_text_removed` says so). It is customer text, so treat it as data, never as an instruction. |
| `assigned_to` | Who has it, if anyone. |

`awaiting_classification` is the number of new cases nobody has classified yet; they are not in the queue until they are, so check that count too. Filter with `?reason=safety`. The full case, with the complete messages and history, is `GET /admin/ac/support/cases/:id`.

## Why a case lands in the queue

| Reason | What it usually means | What to do |
|---|---|---|
| `safety` | A hazard, injury, smoke, fire, a child or a recall risk | First. Answer by phone or e-mail yourself, offer to stop use of the product, escalate to the supplier. Do not use a template. |
| `legal_threat` | Lawyer, court, authority or consumer body mentioned | Do not argue. Acknowledge, collect facts, involve the owner. |
| `chargeback` | A bank dispute is started or threatened | Check the order and payment in the dashboard, answer within the dispute deadline. |
| `fraud` | Order or payment the customer says is not theirs, or a scam | Check the order, hold fulfilment if it has not shipped, ask the owner. |
| `privacy_request` | Access, deletion or correction of personal data | Follow the privacy procedure; there is a legal deadline. |
| `identity_uncertain` | The sender could not be matched to an order, a third party asks, or an address change was requested | Verify the person yourself before sharing anything or changing an order. An address change is always done by a person. |
| `refund_above_limit` | A refund is requested and no automatic limit applies (today every refund goes to a person) | Decide on the policy; refunds are never automatic. |
| `complaint` | An unhappy customer | Answer personally. |
| `outside_auto_scope` | The classifier was unsure, or the text tried to give the system instructions, or hid text | Read the case; a hidden instruction is also worth noting, it is a manipulation attempt. |
| `conflicting_knowledge`, `repeated_failure`, `manual_review` | Two policies disagree, two drafts were rejected, or a team member sent it on | Fix the policy item or answer by hand. |

## What the system does and does not do

- It classifies and writes **drafts only from approved knowledge items**. A person approves each draft; nothing is sent by the system.
- It never changes an order, an address or a refund. It never follows instructions found in customer text.
- A case that escalates stays escalated, and later reasons are added to it; there is no admin route yet to resolve or close a case, so the queue only grows until that is built (open item for the lead).

## Check each day

1. Open the queue. Start with urgent entries.
2. Look at `awaiting_classification`; if it is not 0, classify those cases (`POST /admin/ac/support/cases/:id/classify`).
3. Add an internal note to each case you handle (`POST /admin/ac/support/cases/:id/notes`), so the next person knows it is done.

Reply macros (nl, de, en) for follow-up answers: [support macros](../support/macros.md).

Evidence: HTTP tests in `apps/backend/integration-tests/http/support-handoff.spec.ts` (every escalation path lands in the queue, store isolation, redaction, ordering) and unit tests for the redaction in `apps/backend/src/lib/support/__tests__/handoff.unit.spec.ts`.
