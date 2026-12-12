# Local production baseline

The CLI mounts the shared drama pages. Express serves /api/drama and persists local Markdown and project state. Ship the workflow validators in vendor/workflow-v22. Run pnpm dev from the repository root with Python available.

## First increment

- POST /api/drama/projects/:id/d3/authorize accepts only a boolean authorized field. Enabling requires G7 GO. Recycle revokes consent.
- Before each G8 text dispatch, reload state and require G7 GO, active D3, an unfrozen gate and explicit consent. Reject missing authorization with HTTP 409. Offline packaging and validation require no spending.
- Keep existing numbered packs intact. Route reruns to unique sibling draft directories excluded from active canvas imports. Do not grant active gate credit for a draft. Manual promotion remains outside this increment.
- Verify in a disposable workspace with a sentinel file, repeated packaging, denied generation and an invalid authorization payload. Check repository validator discovery and existing gate tests. Do not contact a paid provider.

Remaining risks include partial first runs, manual draft promotion, placeholder assets, canvas media dispatch and the separate storage of canvas projects.
