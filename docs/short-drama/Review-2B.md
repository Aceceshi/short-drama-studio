# 2B candidate verification

Baseline 2aa357f. Management station v4 linked 4f12ceb, which already used the server revision after saves. Kept the existing comparison, score, selection and history UI. Implementation bd05c37 adds project-local candidates, server validation and a per-project write queue.

## Reproduction

Use a disposable CLI root and SHORT_DRAMA_WORKSPACE_DIR. The local evidence directory is workspace/qa-2b-1217 outside the repository. probe.cjs creates new project pairs. browser.cjs and batch.cjs operate on those disposable projects in that order. Browser runs use port 4282 with an intercepted model list and simulated generation. Persistence, history, edits, rejection and adoption use the real desk endpoint. No paid calls or release operations.

| Scenario | Expected and observed |
| --- | --- |
| LF and CRLF | Use a preface, three episodes separated by three line breaks, repeated dialogue and a locked third episode. Both formats preserved exact unselected text, separators and neighbors after two adoptions. |
| Recovery | Old projects without candidates opened empty. Restoring the workspace store returned both candidates without changing the original. Page refresh and closing and reopening in a new tab retrieved saved candidates through load only. Rejected candidates remained absent on refresh. |
| Selection | In both layouts the second occurrence of 钥匙 was selected. LF offsets were 44–46 and CRLF offsets were 49–51. Only the selected word became 字条. Restoring the pre-adoption snapshot returned the exact original. |
| Queue | Filter BLOCK for episodes 1–2, generate two simulated candidates, refresh, adopt one, refresh, adopt the other. Both runs preserved the original before adoption and matched expected full text afterwards. Zero candidates remained. |
| Conflict | In each format two concurrent saves on one base yielded one success and one STALE. Foreign candidate IDs, mismatched project, locked episode, selection exterior change and outdated revision were rejected. |
| Stale UI | Save a new revision outside the page, reload, compare. Single adoption, bulk adoption and regeneration were disabled. Rejection still worked. |

Chrome 1440×960 dark and 390×844 light. See probe.log, browser.log, batch.log, 1440restored.png, 390restored.png, 390history.png and 390stale.png. Browser model interception exercises transport and UI, while the direct probe uses the server generation path with a simulated model.

From app, pnpm exec node --import tsx --test packages/server/tests/drama.test.ts passed 5/5. pnpm --dir packages/<package> exec tsc --noEmit passed for shared, server and workbench. pnpm lint:boundaries and git diff --check passed.

One pending candidate per episode. Replacing a candidate requires its current ID. The CLI process serializes project script and candidate writes. This does not lock external editors or provide crash atomicity across multiple files. Model quality, human acceptance, full suite and release packaging remain unverified. No 2C scheduler work.
