# Script review acceptance · 2A

Baseline c7ffa54 on codex/short-drama-baseline. Management snapshot v4 still lists 56f5652. The recorded 5cc3f9c object and drama-review-2a.test.ts were absent from local history. No historical test counts were carried forward. Implementation commits 447c587 and 24f293f.

## Reuse and changes

| Layer | Existing entry and source | Revision and changes |
| --- | --- | --- |
| Local | script-desk.tsx calls shared inspectScript on editor text. script-report.tsx already filtered and selected local findings. | Live buffer plus saved digest. Recheck locally without a model. Keep line IDs, ignores, resolution and scores. |
| AI | desk.ts audit uses direction, cards, Canon, adjacent episodes and current text. use-rewrites.ts controls calls. | Require evidence, recheck base after return, discard previous success on retry. Show unique quotes or explicit ambiguity. Treat advisory items as WARNING. |
| G4 | runDramaValidation runs check_g4_v22.py, compares cards and checks Canon. runner.ts and the formal transition remain unchanged. | Read-only desk g4 uses the same validation on saved text. Display BLOCK and WARNING without granting execution or approval. Batch offsets restart at the split. |
| Repairs | Existing per-episode work, candidate comparison and adoption. | Combine current findings by episode, preserve local IDs and supply external guidance. No model request until explicitly requested. Queue is local to the open desk and saved revision. Global and batch findings require manual review. |

## Local coverage

No canonical numbered list was found in the supplied plans. These 16 acceptance groups cover all 19 existing rule codes. The isolated fixture triggered every code. Trigger coverage does not establish editorial accuracy.

1. Effective length — words
2. Scene count — scenes
3. Hook — hook
4. Sentence and row length — longLine, longRow
5. Emotional emphasis — punch
6. Turn taking — switch, sameSpeaker
7. Acting cues — bracket
8. Voice-over — os, osStreak
9. Action ratio — action
10. Opening action — openAction
11. Formal language — stiff
12. Conversational tone — colloquial
13. Unfilmable action — abstract
14. Repetition — repeat
15. Cast — roster
16. Structure — format

## Reproduction and observations

From app, use a fresh CLI data directory and SHORT_DRAMA_WORKSPACE_DIR under workspace/qa-2a-1217. Existing local evidence includes rules.cjs, layers.cjs, sample.cjs, ui.cjs, regression.log and viewport PNGs. Use only isolated fixtures. Browser requests for text models, audit and generation were intercepted. Local saves and G4 used the real server.

- Create six CRLF episodes with a preface, repeated long dialogue in and across episodes, a unique phrase in episode 2 and a time marker in episode 5. Lock episode 3. In Chrome at 1440×960 dark and 390×844 light, filter episode 3 WARNING. No add button was available. Filter episode 2, add a row, select all twice and switch to queue status. The count stayed equal to the eligible rows. No generation request occurred.
- Click the second identical long line. Both editors scrolled to the correct occurrence. Run a simulated audit. A unique substring selected just the quote, while duplicate text showed episode scope. Run G4. The episode 5 BLOCK selected line 22. WRN-01 retained distinct 1–3 and 4–6 scopes. The six-episode fixture failed as intended. A separate three-episode fixture passed with warnings.
- Queue local, AI and G4 findings. Explicit candidate generation produced two intercepted requests, only for episodes 2 and 5, with the expected local IDs and separate external guidance. No save until manual editing. Edit episode 2, press Ctrl+S and reopen the panel. Both external layers expired, the queue emptied and each layer reran separately. An HTTP 422 retry showed failure and removed the old findings.
- Direct desk calls with simulated output accepted an empty list and a verified quote. Invalid JSON and missing evidence were rejected. Saving a newer revision during a delayed audit rejected the late response. Browser evidence includes 390jump.png, 390done.png, 390fail.png and 1440filter.png.
- pnpm exec node --import tsx --test packages/server/tests/drama.test.ts passed 5/5. pnpm --dir packages/<package> exec tsc --noEmit passed for shared, server and workbench. pnpm lint:boundaries and git diff --check passed.

Real-model causality, character voice, emotional beats, foreshadowing, editorial quality and human acceptance remain pending. No release build or full suite. Stop before 2B. Future work should first restore unadopted candidates by project, episode and revision without dispatch.
