# Engineering standards

- Preserve observable behavior. Characterize untested behavior before refactoring it.
- Treat performance as a first-class requirement: aim for above-average latency, throughput, and memory efficiency, and accept extra implementation care when it produces a material gain. Measure hot paths and avoid speculative micro-optimization that harms clarity or maintainability.
- Prefer the simplest cohesive solution that meets the current need (YAGNI). Remove meaningful duplication, but do not abstract coincidentally similar code.
- Give each module one clear owner and lifecycle. Keep dependencies explicit and directed from orchestration toward capabilities.
- Apply SOLID principles and design patterns only when they make ownership, testing, or future changes simpler.
- Aim for files near 1,000 lines. Split at responsibility boundaries, never solely to satisfy a line count.
- Comment constraints, implicit assumptions, compatibility workarounds, and non-obvious tradeoffs—not self-explanatory mechanics.
- Remove dead paths and stale references. Avoid unnecessary I/O, queries, allocations, DOM work, and unbounded collections, especially in hot paths.

## Backend

- Write idiomatic Go with contextual errors and explicit resource ownership.
- Keep executable wiring in `cmd/vylk`, application/HTTP orchestration in `internal/server`, and reusable capabilities in focused `internal` packages.
- Capability packages must not import `internal/server`. Define interfaces only at demonstrated test or integration seams.

## Frontend

- Group browser modules by responsibility under `internal/web/static/js/{core,editor,sync,ui}`; keep `app.js` as composition and event wiring.
- Inject side effects at module boundaries. Prefer small pure helpers for policy and transformation logic.
- Release owned timers, listeners, observers, workers, and DOM references. Use `WeakMap` for element metadata and bound long-lived caches, queues, sets, maps, and histories.
- Edit SCSS in `frontend/styles`; regenerate `internal/web/static/style.css` rather than editing it directly.

## Verification

- Add focused unit tests for isolated policy and characterization tests for cross-module behavior.
- When a behavior changes on purpose, change or delete its tests in the same commit. A test that fails after an intended change is outdated, not a reason to keep the old behavior.
- Write UI tests as jsdom tests in `test/*.behavior.test.js`, against the real server when they cross the API (`test/app-session.js`). Assert what a person observes; before asserting that something did not happen, wait until it would have.
- There is no browser suite. A design rule the stylesheet can express is a stylelint rule (`frontend/stylelint-ui-contracts.js`, listed in `frontend/styles/DESIGN.md`); anything else is a jsdom test. Prove each new test or rule fails when the line it guards breaks.
- Before handoff, run formatting, linting, generated-CSS verification, Go tests/vet/Staticcheck, and frontend tests.

## Documentation

- `docs/` is the only source of user, CLI, and API documentation. Update the page in `docs/llms/` (or `docs/api/`) in the same change as any user-visible behavior, UI label, setting, startup message, or endpoint. The pages directly in `docs/` are for people: change them only when they say something that is no longer true, and keep them short. Follow `docs/README.md`.

## Pre-push checks

- Before every push, run the entire test suite against the final changes being pushed: `go test ./...` and `bun run test:frontend`.
- Formatting, linting, generated-CSS verification, `go vet ./...`, and `go tool staticcheck ./...` must also pass before pushing.
- Focused tests and results from another branch do not replace the full suite. If changes are made after validation, rerun the checks against the final version.
- Do not push if any test or required check fails, is skipped, cannot run, or has not finished. Report the failure or verification gap, fix it, and rerun the full checks before pushing. Treat flaky failures as failures; do not ignore or suppress them to push.
