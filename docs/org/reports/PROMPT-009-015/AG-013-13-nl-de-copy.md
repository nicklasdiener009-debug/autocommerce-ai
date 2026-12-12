# AG-013-13 nl/de customer copy review

Status: draft
Owner: AG-013 worker

Scope: storefront dictionaries, e-mail templates, support drafts and acknowledgements. Native-speaker review is still an owner task.

## Findings
- Storefront `i18n/nl.ts` and `de.ts`: same keys (enforced by type and `apps/storefront/__tests__/i18n.test.ts`, which already checks keys, empty strings, placeholders and English words). Both already use je / du. No change.
- E-mail templates (`notifications/templates/index.ts`, `customer.ts`): already du / je. One nl fix: "ontvang je hierover een apart bericht" (was a missing article).
- German was mixed: `lib/support-intake/templates.ts` (acknowledgement) and `lib/support/draft.ts` (support reply drafts) used Sie. Both now use du ("Hallo,", "Viele Grüße"; the acknowledgement no longer says "ein Mitarbeiter").
- No checkout legal text exists in the storefront or e-mail templates yet, so nothing to change or flag there. Legal pages (Impressum, Datenschutz, AGB, Widerruf) are not in the repo.
- Backend admin UI `admin/i18n/json/de.json` uses Sie in 5 staff-facing strings. Left as is (staff, not customers).

## New test
`apps/backend/src/modules/notifications/__tests__/copy-consistency.unit.spec.ts`: all e-mail templates exist in nl and de, none empty or English, nl differs from de, de has no Sie forms, nl has no u/uw, and the de block of `support/draft.ts` has no Sie forms.

## Places to change if the owner picks Sie (de)
1. `apps/storefront/i18n/de.ts`: every string with du/dein/dir/deine (about 60), plus imperatives such as "Gehe zurück", "versuche", "gib ein", "wähle", "prüfe".
2. `apps/backend/src/modules/notifications/templates/index.ts`: `COPY["de-DE"]`.
3. `apps/backend/src/modules/notifications/templates/customer.ts`: all `de` branches in `copyFor`.
4. `apps/backend/src/lib/support-intake/templates.ts`: `COPY["de-DE"]` (was Sie before this change; `git show` the parent for the old wording).
5. `apps/backend/src/lib/support/draft.ts`: the `de` block (old Sie wording is in git history; greeting "Guten Tag,", closing "Mit freundlichen Grüßen").
6. Flip the assertion in `copy-consistency.unit.spec.ts` (`DE_FORMAL`) and add a storefront check for du forms.
7. Support eval datasets in `lib/support/eval/` contain German customer messages (inputs, not replies); no change needed.
