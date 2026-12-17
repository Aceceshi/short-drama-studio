# 2D project materials verification

Baseline 3e144cc. Management station v4 referenced 8295c46. Kept the existing D3 reference review, track and filename identity, media registry, Canon snapshots, gate rules and ledger. Added effective-episode revisions in the same Canon file, with project-local media IDs and optional track/file links.

## Reproduction

Use a disposable workspace with four episodes, two same-named media assets on separate tracks, two prompt packs with the same filename, and a clue planted at 1 and recovered at 4. Local evidence lives in workspace/qa-2d-1217 outside Git. Run probe.cjs with pnpm exec node --import tsx from app, then browser.cjs against the isolated CLI on port 4287. The probes use synthetic data, simulated model callbacks and real project file operations.

| Check | Result |
| --- | --- |
| Legacy project | An existing Canon without the new table loaded with no material rows. Creating and updating six types produced seven rows. Editing old rows directly was rejected. |
| Episode scope | Episode 1 showed the brass key and its original holder. Episode 3 revealed the later alias, ownership, identity and a flashback set ten years earlier. Ledger F01 remained open at 1 and showed recovery at 4. |
| Prompt inspection | Generation, audit and a 2C step at 1 excluded seeded future markers from the next episode, Canon, ledger text, later aliases, raw book, global memory, premise, direction and D3 prompts. Episode 3 audit received the later facts. Real G4 returned the expected short-script block. |
| Impact | Editing a row from 2 with another revision at 3 affected only 2. A file-only J reference matched the J pack and excluded the same filename on S. Changed input, stale preview, foreign IDs, mismatched tracks and read-only writes were rejected. Original media registry, references, prompt pack and script stayed intact. |
| Chrome | At 1440×960 dark and 390×844 light, edit an alias, preview, confirm, refresh, link J audio by ID and switch to 3. No future sentinel appeared in the episode 1 materials panel. The separate directory still lists all episode titles. No model action occurred. |

See probe.log, browser.log, regression.log and the viewport PNGs ending in first, preview, saved and later. From app, pnpm exec node --import tsx --test packages/server/tests/drama.test.ts passed 5/5. pnpm --dir packages/<package> exec tsc --noEmit passed for shared, server and workbench. pnpm lint:boundaries and git diff --check passed.

## Boundaries

Impact is a conservative estimate from names, aliases, file references and episode pack numbering. It does not inspect unsaved canvas changes. The ledger editor remains in the advanced Canon workflow. The desk reads one episode at a time. Existing multi-episode generation uses start-of-batch facts and still sees its batch of cards or text. Planning and whole-script review have broader context. User-written cards, instructions or mapped source passages can themselves contain spoilers. No guarantee about real-model reasoning or editorial quality. No paid calls, release build or full suite. Stop before 2E.
