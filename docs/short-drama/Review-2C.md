# 2C creation schedule verification

Baseline 1b768cf on codex/short-drama-baseline. Management snapshot v4 referenced 1d95220, which already ignored late manual rewrite responses. The new schedule reuses exclusive project execution, modelRequest cancellation and 2B candidate storage. Implementation commits e7b8d73 and a84d06b.

## Behavior and evidence

Start in the writing desk under AI 编剧 → 创作调度. Choose guided or automatic, draft missing episodes or revise existing ones, text model, range and optional instruction. Check the target list and maximum calls before starting. Previously locked episodes and pending candidates are excluded up front. The skip count covers targets that become unavailable later. Pausing finishes the current episode. Stopping requests cancellation and keeps the interrupted episode pending. Closing a record clears only its schedule.

Local evidence is under workspace/qa-2c-1217 outside Git. Use fresh disposable CLI data and drama directories. The browser drives one request per step. A refresh or restart requires explicit continuation. Closing the page does not guarantee cancellation of an already dispatched request. This is not a background worker or a billing guarantee.

| Check | Observed |
| --- | --- |
| Four-episode plan, episode 3 locked | Targets 1, 2 and 4. Stop during 2, then release the delayed response. Only candidate 1 persisted and the cursor stayed at 1. |
| Restart | A fresh CLI process on port 4285 loaded a saved schedule with candidate 1 and cursor 1. A separate Node process continued with simulated calls 2 and 4 only. A subsequent CLI read returned candidates 1, 2 and 4 with unchanged script. See restart.log. |
| Pause and retry | Inject an empty output on 2. Progress stayed at 1. Retry 2 and pause after it. The cursor advanced to 2. Continue 4 and verify unchanged original. Call order including cancellation and failure was 1, 2, 2, 2, 4. |
| Guided | One confirmation produced one candidate, then paused. The direct draft probe adopted episode 1 explicitly and continued episode 2 on the revised base. |
| Guards | Wrong model, stale cursor, missing G3 approval, pending G4 approval, G7, G7B and G8 blocked dispatch. Locking after creation skipped the newly locked episode. See probe.log and restart.log. |
| Browser | Chrome 1440×960 dark and 390×844 light. Both layouts passed stop, reload, retry, pause, continue, clear and guided checks. See browser.log and PNGs suffixed setup, run, resume, done and guided. |

The browser used a simulated text model list and routed step and task requests to the actual desk, exclusive, control and modelRequest functions with a fake callback. Schedule creation, load and clear used CLI HTTP. No paid model, production work or remote asset writes. Real channel connectivity, model quality, provider cancellation, G6 live projects and human acceptance remain unverified.

From app, pnpm exec node --import tsx --test packages/server/tests/drama.test.ts passed 5/5. pnpm --dir packages/<package> exec tsc --noEmit passed for shared, server and workbench. pnpm lint:boundaries and git diff --check passed. No full suite or release build. Stop before 2D.
