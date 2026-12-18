# Disposable smoke harness

## Fixture/API mode

Run the deterministic M0–M5.5 backend smoke test:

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

It never uses SSH, VPS data, credentials, model inference, or a browser. Every
temporary directory and backend registration is cleaned up in `finally`. A pass
is a deterministic fixture/API result, **not** a live LearnHarness result.

## Explicit real-host boundary

```sh
npm run smoke:real -- \
  --url http://127.0.0.1:48300 \
  --plugin-dist /absolute/path/to/ultrathinking/dist \
  --learning-path-data /absolute/path/to/learning-path/data
```

The real-host command currently exits with status `2` and explains that no
portable host installer/browser adapter is bundled. This is intentional: it
prevents the harness from guessing an installation, copying into production,
using SSH, or falsely claiming a live pass. A future adapter must accept all
paths explicitly, use disposable host data and a loopback URL, and return status
`2` when host/browser dependencies are unavailable.

## Evidence and CI

The fixture command emits JSON evidence to stdout and is run in CI by
`.github/workflows/ci.yml`. It uses no extra dependencies or browser download.
