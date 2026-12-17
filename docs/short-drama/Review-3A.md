# 3A storyboard and two-track verification

2026-12-17 · baseline 9838f13 · change 8d27000 · historical fix bf2e9d5 is an ancestor.

## What changed

An empty import previously invented two linked defaults. The import now uses declared pack references and saved keyword rules. Explicit keywords still match the episode or the shot as shown in the review dialog. Regeneration resolves the video input edges for each target. Legacy image titles work without file metadata. Old prompt content, visual style and shot text are checked against that shot's linked filenames. The model sees the selected shots in episode order even if the caller supplies them in reverse.

## Local evidence

Disposable workspace qa-3a-1217 under workspace/ outside Git. The CLI ran on port 4293. Text generation used local stub responses. The verifier bundled the current module with an isolated alias for the model API and left the host model code untouched.

| Check | Result and evidence |
| --- | --- |
| Dual fixture | Three episodes, six 30 s packs per track. Both passed G8 validation. Consent disabled after the stub run. See seedA.log. |
| Existing cases | 6/6 including no links, separate props, long shots, stray references, adoption/cancellation and reordering. See verify.log. |
| Failure and retest | Both tracks previously retained an unrelated PNG in visual style and a name with multiple dots in shot text. Both now exclude them. The isolated reverse-order two-shot test verified numbered responses, title-only legacy links and stale input removal. See verify.ts and verify.log. |
| Empty import | Extracted collection helpers originally assigned two files without declarations. After the fix zero were assigned. In the mixed pair only the declaring shot matched the dotted prop name. See empty.ts. |
| Track switch | Chrome 1440 × 960 switched J to S to J, returning to the same J canvas. See bta.log. |
| Replacement | Seeded manual text, a history entry and a lock in each isolated canvas. Desktop S on baseline and 390 × 844 J after repair both reused unchanged bindings. Changed references prompted a choice. Cancellation preserved both IDs. Confirmation replaced only the active ID. Old and opposite project files remained byte-identical. See rebindA.log, narrowA.log and 390conflict.png. |
| Script change | A simulated changed script read prompted reimport. Opening the original returned to the bound J canvas and left both files unchanged. See driftA.log. |
| Engineering checks | Five existing server tests passed. TypeScript passed in shared, server and workbench. lint:boundaries and git diff --check passed. |

Manual edits remain in the original canvas. They are not automatically applied to the replacement. No live model, media generation, production work, real historical user data, physical phone or human editorial acceptance. Multi-shot reply mapping was exercised at module level. The browser tests covered import, reentry and replacement.
