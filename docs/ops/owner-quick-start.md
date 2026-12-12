# Owner quick-start: the admin in 10 minutes a day (en)

Status: proposed
Owner: CEO (B113-06)

Open the Medusa admin and choose **Control centre** in the sidebar. Pick your store at the top. Everything below is a page of the control centre. Nothing is live yet (no real payments, suppliers or customers), so right now you practise on simulated data. Problems: [incident-runbook.md](incident-runbook.md).

## Daily routine (about 10 minutes)
| Min | Page | Look at | Do |
|---|---|---|---|
| 1 | **Overview** | "Everything is paused" banner, Active alerts, Needs attention counts, orders and revenue today and last 7 days | If the banner is unexpected or an alert is critical: open the runbook. A value like `100+` means the list is capped. |
| 2 | **Approvals** | Pending approvals | Approve or reject each held action. When unsure, reject or cancel: it can be asked again. |
| 2 | **Exceptions** | Open exceptions, critical and high first | Open, read, add a note, then resolve or dismiss. Never ignore critical ones. |
| 1 | **Supplier orders** | Uncertain submissions and orders needing manual work | Uncertain: do not resend; reconcile after checking the supplier's own records. |
| 1 | **Medusa Orders** + Supplier orders trace | Orders flagged in Exceptions, one order at a time | Decide: fulfil, wait, cancel. |
| 1 | **Chargebacks** (refunds: Medusa Orders) | Dispute list; refund requests | Refunds are only your decision. Check the amount and reason, then decide. Dispute deadlines are on the Chargebacks page. |
| 1 | **Support** | Escalated cases, oldest first | Approve or write the reply wording; support only answers with your approval on money matters. |
| 1 | **Budgets** | Over limit, at limit, within | Over limit: raise the limit deliberately or leave it blocked. |
| 0 | **Pauses** | Active pauses | Only lift a pause when you know why it was set (the history shows who and why). |

## Weekly (add 10 minutes)
Finance page (ledger and reconciliation run), Audit page (who did what), Supplier freshness on the overview (stale stock or cost counts), launch checklist page.

## The pause button
Pauses page, choose scope (`global` stops everything that asks for permission), type a reason, confirm. A pause stops supplier orders and market activation. It does not stop checkout or customer e-mail; for that ask the CEO to stop the processes.

## Rules of thumb
- Money, customer messages and anything at a supplier or Stripe is your decision. The CEO prepares the facts.
- When unsure: pause globally, then ask. Pausing is always safe and reversible.
- No secrets or customer data in chat; ids only.

---

# Eigenaar-snelstart: de admin in 10 minuten per dag (nl)

Open de Medusa-admin en kies **Control centre** in de zijbalk. Kies bovenaan je winkel. Er is nog niets live (geen echte betalingen, leveranciers of klanten); je oefent nu met gesimuleerde data. Problemen: [incident-runbook.md](incident-runbook.md) (Engels).

## Dagelijkse routine (ongeveer 10 minuten)
| Min | Pagina | Kijk naar | Doe |
|---|---|---|---|
| 1 | **Overview** | Banner "Everything is paused", actieve alerts, "Needs attention", bestellingen en omzet vandaag en 7 dagen | Onverwachte banner of kritieke alert: open het runbook. `100+` betekent dat de lijst is afgekapt. |
| 2 | **Approvals** | Openstaande goedkeuringen | Keur elke vastgehouden actie goed of af. Twijfel je: afwijzen of annuleren, het kan opnieuw gevraagd worden. |
| 2 | **Exceptions** | Open uitzonderingen, kritiek en hoog eerst | Openen, lezen, notitie toevoegen, dan oplossen of afwijzen. Negeer kritieke nooit. |
| 1 | **Supplier orders** | Onzekere inzendingen en bestellingen die handwerk nodig hebben | Onzeker: niet opnieuw versturen; eerst de eigen administratie van de leverancier controleren, dan afstemmen (reconcile). |
| 1 | **Medusa Orders** + trace bij Supplier orders | Bestellingen uit Exceptions, één per keer | Beslis: leveren, wachten of annuleren. |
| 1 | **Chargebacks** (terugbetaling: Medusa Orders) | Betwistingen; terugbetalingsverzoeken | Terugbetalingen zijn alleen jouw beslissing. Controleer bedrag en reden. Betwistingstermijnen staan op de pagina Chargebacks. |
| 1 | **Support** | Geëscaleerde zaken, oudste eerst | Keur de tekst van het antwoord goed of schrijf die; bij geldzaken antwoordt support alleen met jouw goedkeuring. |
| 1 | **Budgets** | Over limiet, op limiet, binnen limiet | Over limiet: bewust de limiet verhogen, of geblokkeerd laten. |
| 0 | **Pauses** | Actieve pauzes | Hef een pauze pas op als je weet waarom die is gezet (de geschiedenis toont wie en waarom). |

## Wekelijks (10 minuten extra)
Finance (grootboek en afstemming), Audit (wie deed wat), leveranciersversheid op het overzicht (verouderde voorraad of kosten), launch-checklist.

## De pauzeknop
Pagina Pauses, kies het bereik (`global` stopt alles wat om toestemming vraagt), typ een reden, bevestig. Een pauze stopt leveranciersbestellingen en markt-activatie. Checkout en klant-e-mail stopt ze niet; vraag de CEO dan de processen te stoppen.

## Vuistregels
- Geld, berichten aan klanten en alles bij een leverancier of Stripe is jouw beslissing. De CEO bereidt de feiten voor.
- Twijfel: pauzeer globaal en vraag dan. Pauzeren is altijd veilig en omkeerbaar.
- Geen geheimen of klantgegevens in chat; alleen id's.

## Change log
- 2026-12-12 B113-06: created.
