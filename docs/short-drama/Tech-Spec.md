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
- POST /api/drama/projects/:id/d3/canvas accepts a string canvasId and returns ok and project. Bind one active canvas per project. Repeat bindings are idempotent. Reject conflicts and block unlinked legacy D3 tasks until reopened from the studio.

Manual draft promotion and independent canvas storage remain separate concerns.
