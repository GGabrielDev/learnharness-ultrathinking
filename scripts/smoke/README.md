# Disposable smoke harness

## Fixture/API mode

Run the deterministic M0–M7 backend smoke test:

```sh
npm run smoke:fixture
```

The script uses the real `src/backend.ts` activation, a temporary directory,
and the checked-in synthetic Velora fixture. It asserts:

- M0 diagnostics: Companion API v1, capabilities, and path count.
- M1 projections: path/module/node data, progression, watchpoint, pending pivot,
  and linked synthetic session metadata.
- M2 plans: create, edit, stale-revision conflict, restart reload, Learning Path
  removal/offline edit, corrupt-record refusal, and newer-schema refusal.
- M3 attempts: source-linked prompts, no feedback before a complete submission,
  recovery of a pending attempt after reactivation and Learning Path removal,
  and persisted answers, self-check feedback, and evidence after submission.
- M4 sessions: match a unit link to an SDK session-summary double, remember
  it, refuse navigation when it disappears, and keep the association visible
  but unverified after reactivation with Learning Path removed.
- M5 artifacts: reject missing evidence, persist the artifact and evidence
  apart from learner-interpreted non-AI feedback, reject manually supplied AI
  provenance, reject new submissions and critique with an unavailable provider
  without writing artifacts or accessing inference, and reopen saved artifacts
  and lists and record manual feedback while Learning Path is unavailable.
  AI boundary and offline interpretation behavior are covered by SDK doubles in
  unit tests, not live inference.
- M5.5 companion: resolve a linked saved plan for a synthetic native session,
  reject forged provenance and missing-session saves, persist an explicit
  bounded tutor excerpt across restart, reject plan-linked saves without a
  current verifiable path/node when Learning Path is offline (while explicit
  no-plan capture still works), keep remembered links visible but unverified
  when Learning Path is offline, and report corrupt or newer-schema excerpt
  files without rewriting them. Side-panel, selection-action, resync, host-UI
  widget (including mount-scoped `highlightCode`), and bounded plan-handoff
  behavior are covered by SDK-double tests, not a live host or browser.
- M6 direct practice persists a neutral transfer checklist across restart,
  rejects a blank account, saves all three attributed feedback sources, checks
  stable unit IDs and an unchanged Learning Path, rejects a deleted path and
  missing native session, then reads offline and refuses an offline write.
  The UI tests use SDK doubles for controlled widgets, disclosure gating,
  resync, draft restoration and disposal.
- M7 experiments reject blank questions, create a versioned per-plan journal,
  save a pending attempt containing pre-feedback confidence and an objective
  and evidence-requirements snapshot from the authoritative plan without
  accepting independent evidence yet, reject a second pending attempt, then
  complete attempts with separate learner performance evidence, optional
  attributed external-source independent evidence (human, environment or
  audience only; AI rejected without writing), error categories, feedback provenance and
  reflection. They verify before/after comparison counts, confidence-aligned
  independent-evidence counts and listed observations, bounded filters that
  apply to feedback provenance rather than independent evidence, deterministic
  export preserving task snapshots and independent evidence, restart
  persistence, offline reads/export, an unchanged Learning Path, and offline
  write refusal. Saved-plan UI, host-controlled confidence/segmented widgets,
  metric popover, independent-evidence draft retention and capture, source
  badges and observation disclosures, queued authoritative reloads after
  resync during active loads or saves, stale-response prevention and disposal
  are covered by SDK-double tests, not a live host or browser. Plan-edit
  snapshot preservation, schema-v1/v2 legacy normalization without backfilling
  independent evidence, malformed or oversize evidence rejection, bounded
  observation excerpts and truncation, and corrupted snapshot rejection are
  covered by unit tests.

It never uses SSH, VPS data, credentials, model inference, or a browser. Every
temporary directory and backend registration is cleaned up in `finally`. A pass
is a deterministic fixture/API result, **not** a live LearnHarness result.

## Explicit real-host boundary

The [explicit browser adapter](README-real.md) requires a caller-supplied
synthetic instance and covers M0–M4 only. It does not exercise M5.5, M6 or M7.
No shared host or live browser is used by the fixture check.

## Evidence and CI

The fixture command emits JSON evidence to stdout and is run in CI by
`.github/workflows/ci.yml`. It uses no extra dependencies or browser download.
