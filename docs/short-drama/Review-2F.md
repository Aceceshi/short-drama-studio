# 2F regression record · 2026-12-17

Baseline A is a40290f. Revision B is 22c5a67. The only runtime change in B is the responsive grid in project.tsx. Management station v4 referenced a09b279, requested 15 cases and listed eight acceptance categories plus upstream recycle and version recovery. The following is a local mapping to the dated development plan. The original numbered list was unavailable.

## Evidence

Local files under workspace/qa-2f-1217 are outside Git. Node with tsx ran the actual gate runner and temporary project store. Gate transitions used the isolated CLI on 127.0.0.1:4291. Text generation used deterministic callbacks. The G8 consent flag was tested only in these disposable fixtures and cleared after generation. No provider was used. Browser checks used independent Chrome contexts and simulated source feeds for M1.

| Case | Revision | Observed outcome | Evidence |
| --- | --- | --- | --- |
| 01 Navigation | A, B | All eight stages opened on desktop and phone. Advanced workflow, rework disclosure and upstream read-only state were accessible. | navFinal.log |
| 02 Four sources | A | Created original, novel, script and reference-video transcript projects at both widths. All four modes produced three cards in separate gate runs. | nav.log, flow.log |
| 03 Direction | A, B | Original skipped G1A. Adaptations imported the name map. A reached G3. Missing direction failed and B reached the planning prompt. | flow.log, flowB.log |
| 04 Card edit | A, B | Editing card 2 preserved the preamble, other cards and CRLF byte for byte. Jump opened episode 2. | uiF.log, cardB.log |
| 05 Layout and reentry | A, B | 390 × 844 list height increased from 81 to 443 px. 1440 × 960 stayed at 615 px. Reload restored episode 2 when unlocked and returned to G3 after invalidation. A different project opened episode 1. | nav2.log, navFinal.log, 390card.png, 390cardB.png |
| 06 Writing and review | A, B | Three episodes passed G4. G5 produced batch and final review. A separate audit rejected an invented quote. G4 caught the seeded CANON-LEDGER issue. | flow.log, qaA.log |
| 07 Scheduling | B | Skipped locked episode 3, preserved cursor on stop, rejected wrong cursor, model and closed gates. Retry finished 1, 2 and 4. Guided adoption advanced to episode 2. | qaC.log |
| 08 Project writer and candidates | B | Same-text projects rejected foreign history. Query preserved files. Selection adoption changed one occurrence. Changed cards, stale base and missing approval blocked writes. | qaE.log |
| 09 Canon | B | Six material types and seven rows reached Canon v1.8. Generation, audit and scheduling excluded future fields. Cross-project media and stale writes failed. | qaD.log |
| 10 Restoration | A | Recovery saved pre-restore text, touched only episode 1, retained the episode 2 lock and reproduced F05 on reload. Stale save failed. | historyF.log, snapshot e6ffd0fd-8088-4b25-aadc-2cf0d59dc182 |
| 11 G6 and G7 | A | G6 draft alone could not advance. Explicit adoption created backup. G7 produced five delivery files and passed validation in both flows. | flow.log |
| 12 G7B and G8 | A | Foriginal-5b9396 produced six 30 s J packs. Fnovel-792513 produced twelve 15 s S packs. Both totaled 180 s, passed G8 with exit 0 and reached GO. Start and consent checks blocked early dispatch. | flow.log |
| 13 Legacy compatibility | A | Removed G7B and optional fields in the synthetic novel state at creation. G7B was reconstructed locked. Reopening an advanced legacy state reconstructed GO. | flow.log, historyF.log |
| 14 Upstream recycle | A | G8 to G2 preserved G1A, cleared direction, disabled D3, locked G3 through G8 and preserved all 51 tracked paths and mtimes under 08. G3 edits required explicit reconciliation. | historyF.log |
| 15 M1 sources | A, B | Paused one built-in source, refreshed six others, reopened with pause retained. A failed single refresh preserved the cached item. Detail and add-to-assets succeeded. No built-in delete button. | m1c.log, 1440cached.png |

## Failures and limits

The initial stub lacked the required continuity heading. G4 rejected it. A corrected reply passed. A G6 transition attempted before adoption failed as expected. The initial browser filter also blocked runtime modules and was narrowed to the generation endpoint. The narrow grid used the minimum track height, leaving too little usable space for editing. B gives the editor and action rows the available height with independent scrolling.

Five existing drama tests, TypeScript checks in shared, server and workbench, and lint:boundaries passed. Automatic approval review blocked scripts/verify-drama-prod.ts under the production-script exclusion. It was not executed. No release build, live model, real user cache or work, physical keyboard, final artwork, editorial sign-off or management write-back. M1 covered local reference reuse through assets. External registry availability and downstream canvas use remain unverified.
