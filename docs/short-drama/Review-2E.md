# 2E project screenwriter review

2026-12-17 · base f032c4f · codex/short-drama-baseline

## Scope

The desk already provided episode navigation, selection-aware replacement, model controls and candidate comparison. The new panel adds source inspection and a read-only conversation. It uses the same scoped evidence as single-episode writing. A follow-up belongs to one project, revision, materials context, episode and selection. Refreshing or leaving clears the session. Transferring an answer fills an editable instruction. Generation and adoption remain separate user actions.

## Offline verification

Disposable fixtures and logs are outside Git under workspace/qa-2e-1217. No production project, paid provider or human sign-off was used.

- Two projects shared identical three-episode text with a repeated prop and distinct story cards. Episode two received its selection, local clue and previous clue. The third clue and other project card were absent. The desk state and project file list with modification times stayed unchanged across queries.
- Verified same-scope follow-up, rejection of foreign history, changed selection, invalid offsets, malformed output and stopped work. The model stub returned an extra save action, a valid quote, a future quote and a nonexistent source. Only the valid quote survived and no action ran.
- Locked and read-only projects blocked generation. Missing G3 approval blocked generation and adoption. Changed cards invalidated a candidate and a late answer. A stale base failed. Explicit adoption replaced only the selected occurrence.
- Chrome at 1440 × 960 dark and 390 × 844 light used an isolated CLI. Model listing and inference were stubbed. The browser drove local lookup, session reset, cancellation with delayed output, question, follow-up, transfer, cancellation of an ambiguous target, comparison, adoption and reload. A separate server probe exercised task cancellation. A selection spanning episodes disabled lookup and generation. Viewport and document widths matched.
- Five existing drama tests passed. Shared, server and workbench TypeScript checks and lint:boundaries passed.

## Pending

Live model response quality, provider cancellation and editorial accuracy require separate authorized evaluation. Exact excerpt matching checks provenance only. Full legacy and end-to-end regression remains in 2F.
