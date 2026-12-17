# Local production baseline

The CLI mounts the shared drama pages. Express serves /api/drama and persists local Markdown and project state. Ship the workflow validators in vendor/workflow-v22. Run pnpm dev from the repository root with Python available.

## First increment

- POST /api/drama/projects/:id/d3/authorize accepts only a boolean authorized field. Enabling requires G7 GO. Recycle revokes consent.
- Before each G8 text dispatch, reload state and require G7 GO, active D3, an unfrozen gate and explicit consent. Reject missing authorization with HTTP 409. Offline packaging and validation require no spending.
- Keep existing numbered packs intact. Route reruns to unique sibling draft directories excluded from active canvas imports. Do not grant active gate credit for a draft. Manual promotion remains outside this increment.
- Verify in a disposable workspace with a sentinel file, repeated packaging, denied generation and an invalid authorization payload. Check repository validator discovery and existing gate tests. Do not contact a paid provider.

## Recovery and delivery

- Build G8 in a unique sibling draft. Publish a successful first package by directory rename only when the active directory is empty. Preserve failures and existing files. Verify a failed validation followed by a successful retry.
- Preserve unresolved G7 wording and block delivery until corrected. Exercise unresolved and clean inputs.
- Distinguish package validation from actual image and video generation in the workbench. Check that offline packs do not imply real media.
- Project file listings return a boolean isPlaceholder for each file. Only an exact byte match with the built-in PNG is a known placeholder. A negative match does not certify usable media.
- Enforce explicit consent for linked D3 image and video requests at local model dispatch. Unrelated canvas projects must retain ordinary generation behavior.
- POST /api/drama/projects/:id/d3/canvas accepts a string canvasId and returns ok and project. Bind one active canvas per project and track using track and previous. Reopen unchanged bindings locally. Reject conflicts and block unlinked legacy D3 tasks until reopened from the studio.

Manual draft promotion and independent canvas storage remain separate concerns.

## Stage 2 integration

### Writing

- POST /api/drama/projects/:id/gates/G3/run accepts an optional numeric episodeCount. The default remains ten cards. Require a safe integer of at least three because the v2.2 validator requires three to five episodes per ordinary batch. Require one ordered heading per episode before replacing the story cards.
- G4/run appends one batch per request. Use up to five episodes, leaving at least three for the last batch. Resume from the saved script prefix. Reject gaps, duplicates and malformed responses before writing. A complete script is rechecked without regenerating it.
- Store cards in 03-故事卡/分集故事卡.md and the combined script in 04-剧本正文/剧本正文.md. Read the older fixed-range files when the corresponding new file is absent. Keep partial G4 execution uncredited. Validate all complete batches separately against the same Canon and combine the diagnostic lists for the workbench.
- Verify invalid counts, ordered headings, restart after an interrupted response, preservation of a manually edited prefix, and cross-batch validation with isolated files and simulated model output.

### Gates

- POST /api/drama/projects/:id/gates/:gate/transition requires an explicit reason for recycle and both a reviewer and a note for unfreeze. Approved gates reopen through recycle. A locked gate cannot initiate a return.
- Each return opens a ticket. Clear the target and downstream execution and validation credit, including when escalation freezes the project. On approval resume at the ticket target and preserve the review. Set revalidatedAt only after the source gate passes again. Existing tickets without a lifecycle remain historical.
- During escalation reject generation and repair. Require the active stage for repairs. G4 execution credit represents the final batch only. Verify same-stage and cross-stage escalation, incomplete batch rejection, sequential revalidation and the manual G8 start.

The writing workflow owns configurable episode counts and batches. Canon owns the project facts and character naming. Gate decisions consume the current writing and Canon state, so unfinished batches and unresolved issues cannot pass. Preserve existing project files during the transition. Verify each boundary in isolated projects before publishing the branch.

### Canon

- The sole editable source is 06-Canon圣经与伏笔台账.md. Start at v1.0. Project summaries mirror its version. Advance the minor version on a changed Canon save, retain the previous source in a hidden snapshot and preserve unrelated prose on G1A reruns.
- A changed Canon invalidates the active G4 or G6 continuity result. Once G4 has passed, editing requires an active G6 review or an explicit recycle to a writing stage. Reload the authoritative version after saving in the editor.
- Import only the four-column G1A rename table. Reject missing, ambiguous or conflicting names before writing. G2 takes current names from Canon. G4 continues to use BLK-10 for old names and aliases.
- The ledger records the planting, recovery window, deadline, extension approval, resolution evidence, status and affected batches. At G4 check the last episode in scope. Deadlines are inclusive. Partial disclosure remains open. Report malformed entries, overdue entries and unsupported closures as blocking issues without losing Python diagnostics.
- Verify in disposable projects with unchanged and changed saves, conflicting mappings, alias leaks, deadline boundaries, partial disclosure, recovery and abandonment. Snapshot expiry across old episode edits remains separate.

## Stage 3 D3 production

- Separate Track S (`08-AI制作衔接/轨道S-Seedance`, with Seedance 2.0 director prompts and `BGM_Cue_Sheet.md`) and Track J (`08-AI制作衔接/轨道J-长包`) outputs so rerunning one track preserves the other. Persist `d3Track` via `POST /api/drama/projects/:id/d3/track` or G8 execution.
- Track media assets in `project.mediaAssets` via `POST /api/drama/projects/:id/d3/media` and read-only version upgrades (`V01` -> `V02`) via `POST /api/drama/projects/:id/d3/media/:assetId/upgrade`. Reject placeholder PNG bytes as upgrade targets and reject overwriting existing version file paths.

## Stage 4 unified workbench

- Sync the selected D3 track (`d3Track`) between the project page and `/api/drama/projects/:id/d3/track`, and load track-specific lens packs when opening the D3 canvas (with legacy flat-layout fallback).
- Display `project.mediaAssets` versions and placeholder/real media status inside the G8 panel, and provide direct header navigation from the drama project page to Agent creation (`/create`) and personal assets (`/assets`).

## Integration checks

Use disposable CLI roots and mock inputs. Check navigation at desktop and phone widths, restored episode and unsaved edits. Reuse project files, shot pack references, storage adapters and existing rewrite jobs. Match assets by file identity, never ordinal position. For each track verify the shot references, destinations and preserved media after reimport. Never silently switch project, overwrite an edited draft or dispatch generation during review. Record unverified scenarios in pending-test or todo.

### Project asset review contract

POST /api/drama/projects/:id/d3/assets accepts { track, base, assets }. Track is S or J. Base is the last read list for this track, with [] on first use. Reject stale lists with HTTP 409 and invalid rows with 400. Each row identifies a reference file, a prompt, and an optional script match (character, location, prop or variant). File identifiers are labels only and never used for filesystem access. Return the saved project. Merge explicit shot references with confirmed script matches per episode. Display inferred impact before saving. Saving changes neither active packs nor the existing canvas.

### Canvas binding contract

POST /api/drama/projects/:id/d3/canvas accepts { canvasId, track, previous } where previous is the bound ID or null. Bind only a saved canvas with matching project and track metadata. Keep one active ID per track and enforce spend consent on both. Resolve existing single bindings by inspecting the saved script node. Reimport after confirmation creates a separate canvas. A stale binding request must leave the old work intact. Navigate using the original pack path even after local shot moves.

### Assistant review contract

POST /api/drama/projects/:id/d3/assets/suggest accepts {track, asset, instruction, model}. Validate one row and current track, check project consent immediately before dispatch, and return {prompt} without mutation. Apply only to the dialog draft until explicit save. Storyboard generation must keep operations pending until adoption and reject stale revisions. Script generation uses the selected episode and range, with reference context and affected shots shown for review. No generation on navigation or adoption.

### Shot regeneration

Resolve each selected prompt through its own video input edges. Supply the connected reference names to the text model and retain the same references in the proposed Markdown. Do not invent default assets for an unlinked shot: its asset section states that no reference is connected and its shots carry no asset markers. Drop asset markers the model adds for references outside the connected set. Keep the asset section and the shot lines consistent after any length clamping. Reorder pair checks use the same video node lookup instead of node ID prefixes. Verify isolated shots with different linked props and both adoption and cancellation.

## 2A review contract

- POST /api/drama/projects/:id/desk with {action: "g4", base} runs the same default-target V22 and Canon validation as G4 approval, without persisting gate credit. Return {base, passed, findings} with rule, detail, level, episode number (0 for global or batch scope, with an optional inclusive batch pair), and episode-relative line (0 for scope only). Resolve batch offsets against the actual Python input. Reject missing reports. Keep gate transition and its independent recheck unchanged.
- Both audit and g4 check the saved SHA-256 base before and after execution. Audit returns {base, audit} with nonempty reason, advice and verifiable quote. Never infer approval from empty local or AI output. Clear previous successes on retry. Mark results stale when dirty or mismatched. Recheck each layer explicitly without implicit model calls.
- Group the existing local rule codes into 16 checks for acceptance by pairing sentence and row length, OS ratio and streak, and dialogue switches and speaker streak. Keep existing local checks, ignored/resolved history and issue IDs. Only current, actionable episodes may enter the session queue. Pass local IDs and quoted external guidance to the existing per-episode candidate flow. No automatic adoption. Verify with a disposable prefaced multi-episode script, repeated dialogue, a locked episode, simulated audit errors and delayed responses, actual G4 and both viewport sizes.

## 2B desk contract

Use the existing POST desk endpoint and private .desk.json. Load returns candidates (missing means empty). Each candidate stores an opaque id, projectId, episode no, saved SHA-256 base, before and proposed body, note, optional model name and retry work. Do not store channel settings. Stage via action candidate after a completed generation or history conversion with projectId, base, no, body, note, optional work/model and previous candidate id or null. Require current version, unlocked episode, one matching heading, unchanged selection exterior and matching previous id. Discard via action discard with base and candidateIds. Both operations return candidates without modifying text.

Save with source 采用候选 requires candidateIds. Under the project write queue, reconstruct the requested replacements from stored bodies and require exact equality with submitted text. Verify identity, current base, unlocked state and episode bytes. Consume selected candidates and advance only unchanged siblings from that base. Normal saves leave prior candidates stale. History recovery uses the existing snapshots and base guard. Serialize script writes and desk metadata edits in the same CLI process. External file editors remain outside that queue.

Verify old projects, reload, discard, stale replacement, simultaneous saves, cross-project IDs, locked targets, history restore, LF and CRLF selection boundaries, sequential adoption, unchanged preface, separators and neighbors. Use isolated projects and simulated model responses only.

## 2C desk schedule

Use POST desk actions schedule, step and clearSchedule. Persist one schedule in .desk.json alongside candidates. Bind project, saved SHA-256 base, writing gate, model identifiers, mode, goal, instruction, ordered targets and cursor. Schedule validates from/to against available episodes or cards, mode, goal and selected model. No dispatch on creation. Step requires the same schedule ID, cursor, base and model, processes at most one eligible episode through existing generation and stores the candidate and cursor together. Clear by ID and cursor without discarding candidates. Recheck locks and existing candidates per step. Explicit adoption of a completed scheduled candidate can advance the saved base. Other edits invalidate continuation.

Reuse project exclusivity and task cancellation. The browser drives steps while open. Pause at the next boundary, stop via abort and reject late output. Errors leave the cursor retryable. Reload displays progress and requires confirmation before another call. Restrict dispatch to active G4 after G3 or G6 after G5. Stop for reconciliation, escalation, missing special approval, finalization, production and spend authorization. No automatic gate transitions or spending consent.

Verify with offline model callbacks and browser interception. Lock 3 of 4, stop during 2, release delayed response, restart, retry 2 then 4 only. Verify pause, error, stale cursor/base, model mismatch, approval and production barriers, both viewport sizes and existing regressions.

## 2D episode materials contract

The existing Canon Markdown is authoritative. Append a versioned materials table through the existing snapshot and gate checks. Each row stores a stable ID, kind, effective episode, name, aliases, detail, story time, holder or knower, optional media ID, track/file reference and ledger ID. Later entries for an ID take effect from their episode, with the last edit winning ties. No prior row, media, script, shot or canvas is rewritten. A missing table means no entries.

POST desk load includes materials and structured ledger information. materialPreview and materialSave require saved script base, Canon digest and one validated draft. Preview computes the effective interval, old and new name or alias matches in cards and script, and pack references by active path, track and file. Save additionally requires the current preview fingerprint and must recompute it before writing. Reject stale, foreign, invalid, frozen and read-only changes. Never use user-provided labels as paths.

Episode generation, audit and schedule use the same as-of selection. Include the current card, previous and current episode, explicitly mapped source chapters and visible facts. Do not pass undated outlines, global summaries, raw future ledger text, unrestricted asset prompts or next episodes. Batch writing uses facts visible at the start of the batch. Whole-project planning and editorial review retain their respective scopes.

Verify a flashback, alias and ownership change, late identity and recovery, unlinked legacy files, both tracks, stale preview, gate restrictions, unchanged media and actual model inputs via isolated callbacks. Check desktop and narrow screen.

## 2E writer contract

- POST desk writerContext and writerAsk with projectId matching the route, base, writerKey from load, episode no and optional episode-local UTF-16 range. Bind writerKey to project, gate, genre, tier, cards, Canon and source. Check the script separately via base. Resolve the selected text on the server. Return labeled sources for the current card, previous episode, current episode, mapped chapters, episode-visible Canon and selection. No next episode or unrestricted memory.
- Context inspection is local. Ask adds instruction, model, requestId and same-scope turns. Accept plain data only. Validate model citations against source ID and literal excerpt. Display only verified quotes, separately mark unsupported answers. Neither read action writes files. Keep the conversation in the mounted project desk, isolated by revision, episode and selection. Do not replay on refresh or execute model-supplied actions.
- Reuse generate and candidate actions for edits. Bind new writer requests to project, saved context and episode. Check the human writing gate before dispatch, staging and adoption. Reject a changed context or invalid range and ignore stopped answers. Manual adoption alone changes the script. Continue to use 2C scheduling for multiple episodes.
- Verify two isolated projects sharing script bytes with distinct clues, three episodes, repeated selected text, follow-up and new session, future exclusion, malformed citations, stale response and cancellation, locked/read-only and pending approval boundaries, unchanged files on query and explicit adoption on desktop and phone layouts.

## 2F regression acceptance

Exercise four source modes through story cards and new and legacy fixtures through G8. Check upstream recycle, version restoration, project isolation and source cache preservation. On narrow screens, keep the file list compact and allocate the editor and gate controls their own scrollable rows. At 390 × 844 a story card must show the header and editable body together. Verify CRLF preservation, stage reentry and action access at phone and desktop widths. Keep desktop columns unchanged.

## 3A linked storyboard references

On import, use pack declarations and the explicitly saved keyword rules for the current track. A set of packs without references must not generate default links. On regeneration, resolve the actual video inputs, including legacy image titles when metadata is absent. Filter stale image markers from prior shot text, model style and individual segments, including filenames containing multiple dots. List selected shots in episode order and associate replies with their original node IDs. Keep candidate and revision checks intact.

Verify empty and distinct links, mixed order, S/J re-entry, source change cancellation and explicit replacement. Preserve the old canvas, manual prompt, history, locks and the other track. Use isolated fixtures and model stubs.
