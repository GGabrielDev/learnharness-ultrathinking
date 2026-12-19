# Ultrathinking development roadmap

## Product boundary

Ultrathinking is a companion plugin. Learning Path owns curriculum structure; Ultrathinking owns a practice methodology around that structure.

```text
Learning Path
  paths, modules, nodes, source anchors, child-session links,
  workspace references, error watchpoints, pending pivots

Ultrathinking
  practice plans, retrieval/drill attempts, direct-practice evidence,
  artifact reviews, feedback provenance, experiments, reflections
```

The companion reads Learning Path through Companion Integration API v1 and writes only to its own store.

## Milestone 0 — repository and contracts

**Goal:** establish a buildable, testable companion without product behavior.

- Add API-v1 contract types locally or vendor the minimal public contract from Learning Path.
- Add a strict file-store reader configuration for the sibling `learning-path/data` directory.
- Add manifest, frontend/backend entrypoints, build, typecheck, and test scripts.
- Add fixture-based tests using Learning Path's `fixtures/velora` data.
- Add a capability/version diagnostic view.

**Exit criteria:** the plugin builds, loads, reports the Learning Path API version, and fails clearly when the store is missing, corrupt, or newer than supported.

## Milestone 1 — path and unit browser

**Goal:** make the companion useful as a read-only consumer.

- List Learning Paths.
- Browse modules and nodes.
- Show source anchors, progression, open errors, pending pivots, and linked child-session metadata.
- Open the canonical Learning Path UI through a learner-visible link/action where host navigation permits it.
- Keep companion state separate from path state.

**Exit criteria:** a learner can choose a path/unit and see a trustworthy, bounded context without opening transcripts or source bodies by default.

## Milestone 2 — practice-plan records

**Goal:** add companion-owned methodology state.

Create versioned records such as:

```text
plans/<planId>.json
attempts/<attemptId>.json
settings.json
```

A practice plan should reference stable `pathId` and `nodeId` values and contain:

- Practice objective
- Selected method
- Attempt status
- Evidence requirements
- Feedback source
- Learner reflection

Do not add fields to Learning Path records.

**Exit criteria:** plans survive restart, validate strictly, use atomic writes, and remain readable if Learning Path is temporarily unavailable.

## Milestone 3 — retrieval and drill workflow

**Goal:** make the learner produce answers before receiving help.

- On learner request, generate one to three local template prompts in a saved
  plan: free recall, self-explanation, compare/contrast, or unlabelled transfer.
- Use the unit and goal as context for named formats. Transfer is a learner-made
  case scaffold that does not name the target technique in the prompt. Store
  stable path/unit IDs and a source anchor with every attempt.
- Require every answer and learner-reported evidence before revealing the
  format-specific self-check guide. Store prompts, answers, feedback, and
  evidence in versioned attempt records without updating plan or curriculum
  status. Saved attempts can be reopened and submitted without Learning Path.

This first slice does not call a model or assess correctness. AI-generated
variants and interleaved sets are deferred; any future inference must be an
explicit learner action rather than an automatic background call.

**Exit criteria:** a learner can start, attempt, submit, and review a practice
set with no silent path mutation or mastery claim.

## Milestone 4 — linked native sessions

**Goal:** use LearnHarness Teaching/Practice chats while preserving plugin ownership.

- From a saved plan, explicitly discover Learning Path child-session links
  for its unit, verify existence and kind through host session summaries, and
  open a verified Teaching or Practice chat through the SDK.
- Save or forget Ultrathinking-owned plan/session references. Preserve those
  references when the curriculum provider is unavailable, but do not open an
  unverified link.
- Use a manual handoff through the host sidebar for native chat creation,
  attachment, and return to the plan. The pinned SDK cannot create native
  sessions or navigate into another plugin’s view. A dedicated return action
  and tutor instructions/tools are deferred; this slice neither needs them nor
  makes model calls.

**Exit criteria:** a learner can move between the companion practice plan and a
verified native session without duplicate or ambiguous ownership, and see when
saved links cannot be verified. No native or Learning Path data is modified.

## Milestone 5 — artifact submission and feedback provenance

**Goal:** distinguish AI critique from real-world evidence.

- Capture learner-produced artifacts: code, derivations, explanations, maps, translations, or reports.
- Allow bounded AI critique using a declared rubric.
- Record feedback provenance as one of:
  - `ai`
  - `human`
  - `environment`
  - `audience`
- Store critique separately from learner evidence.
- Require explicit learner interpretation; do not mark a path node consolidated automatically.

The first slice saves plain-text work and a learner-reported evidence note on a
saved plan, with a separate feedback record. A learner can record one item per
manual provenance and request one AI critique using a visible fixed rubric and
the host's configured model. A successful AI critique remains pending until
interpreted. No artifact is executed or treated as verified performance. Before
saving a new artifact or invoking AI critique, the backend re-reads the plan's
referenced path and node through the read-only Learning Path provider. If the
reference is missing or the provider is unavailable, the submission or critique
is rejected with a distinct status, and no artifact is written and no model
request is sent. Existing saved artifacts, artifact listing, manual feedback,
and critique interpretation remain available when Learning Path is offline;
this slice does not modify Learning Path.

**Exit criteria:** each review identifies who/what supplied feedback and the UI avoids equating AI approval with performance.

## Milestone 5.5 — v0.9.0 SDK upgrade and in-session companion

**Goal:** adopt LearnHarness 0.9.0 frontend companion primitives so learners can use their practice plan beside linked native sessions, without changing companion ownership boundaries.

- Refresh the vendored SDK (`vendor/learnharness-sdk`) from LearnHarness 0.9.0 (`apiVersion: 1`), set `minAppVersion` to `0.9.0` (or explicitly feature-detect 0.9.0 hooks if older-host compatibility is retained), and add a Lucide kebab-case `icon` to `manifest.json`.
- Register a restorable in-session right-hand side panel (`ctx.registerSidePanel`) with a `top-bar` action on Teaching and Practice sessions (`iconOnly: true`, optional declarative `shortcut` accepting `placement: "keyboard"`):
  - Show linked practice-plan context for the active session (objective, method, unit/source anchor, evidence requirements, and a one-click jump back to Ultrathinking's saved plan via `ctx.app.openView`).
  - Keep all state plugin-owned and reload authoritative records on mount and `onResync` (the host restores layout intent only, never panel content or drafts, and `context.view` is a detached mount-time snapshot).
  - Degrade cleanly for unlinked sessions or when Learning Path is unavailable, keeping the manual sidebar workflow intact.
- Add an explicit tutor-text selection action (`ctx.registerSelectionAction`) alongside native Cite and Ask in Teaching and Practice sessions to capture detached excerpts into companion-owned records (e.g., as a retrieval/drill seed, artifact feedback note with `ai` provenance, or session observation) without DOM scraping, transcript dumps, or automatic model calls.
- Introduce shared helpers around 0.9.0 host-controlled UI widgets (`mountButton`, `mountSelect`, `mountInput`, `mountTextarea`, `mountCheckbox`, `mountDisclosure`, `mountBadge`, `mountMarkdown`, `highlightCode`, `openPopover`) scoped to per-mount signals so M6 and M7 build natively on host UI controls while older raw-HTML views can be migrated incrementally.
- Preserve M4/M5 boundaries: 0.9.0 still does not provide native session creation, cross-plugin view navigation to Learning Path, or core/graph writes.

**Exit criteria:** the plugin builds, typechecks, and passes tests against the 0.9.0 SDK; a learner inside a linked Teaching or Practice session can open and restore the Ultrathinking side panel, jump back to the plan in one click, and explicitly capture selected tutor text with clear provenance — with no native chat or Learning Path mutation.

## Milestone 6 — direct-practice and transfer evidence

**Goal:** connect chat practice to real performance.

- Add checklists for external attempts, built with host-controlled checkboxes (`ctx.ui.mountCheckbox`) and structured inputs (`mountInput`, `mountTextarea`, `mountSelect`) backed by plugin-owned records.
- Capture a learner-written account of what was attempted.
- Capture observed errors, environmental constraints, and external feedback (`human`, `environment`, `audience`), visually distinguished from AI critique via presentation-only `ctx.ui.mountBadge` labels and rendered with `ctx.ui.mountMarkdown` / `ctx.ui.highlightCode` where useful.
- Add transfer tasks that do not reveal the target technique, using collapsible `ctx.ui.mountDisclosure` sections so technique hints, rubrics, and post-attempt debriefs stay hidden until explicitly opened after the attempt.
- Surface the active plan's external-practice checklist and quick evidence capture inside the M5.5 in-session side panel, and allow capturing selected tutor text (`ctx.registerSelectionAction`) as a clearly chat-derived observation or transfer seed rather than real-world verification.
- Link evidence to stable `pathId`/`nodeId` IDs in versioned, atomic companion-owned records that remain readable when Learning Path is unavailable.

The first slice offers a three-step checklist and two local transfer tasks
(changed constraint or new audience) in saved plans and the session panel.
It stores one active checklist and up to 20 learner reports per plan. Each
report supports one attributed item per external source. Review guidance is
created on submission and starts collapsed on each open. Tutor observations
and transfer seeds remain separate excerpts. Saved history works offline.
Writes require a current unit and panel writes also recheck the session link.

**Exit criteria:** the companion can represent real-world evidence through host-controlled UI and in-session companion access without pretending it verified the external event.

## Milestone 7 — experimentation and method comparison

**Goal:** test whether an intervention helps.

Track:

- Practice method
- Target unit
- Attempt count
- Error categories before/after
- Learner confidence versus independent performance evidence, using LearnHarness's six-stop `ctx.ui.mountConfidencePicker` (`0 | 30 | 50 | 70 | 90 | 100`) for pre-check/pre-feedback confidence capture and `ctx.ui.mountConfidenceReadout` for historical comparison (presentation only, never a mastery or grading verdict)
- Feedback provenance (`ai`, `human`, `environment`, `audience`)
- Learner reflection

Provide simple, transparent comparisons using host-controlled UI (`mountSegmentedControl` / `mountSelect` to slice by method, provenance, or unit; `mountBadge` for provenance labels; `mountDisclosure` for per-attempt and evidence breakdowns; `openPopover` for compact metric explanations), not pseudo-scientific scores. The system should help the learner decide whether a method helped rather than declare a universal winner.

**Exit criteria:** experiments are reproducible, exportable, clearly separated from Learning Path progression, and compare learner confidence against independent evidence without claiming mastery.

## Milestone 8 — future host service migration

**Goal:** replace file discovery when LearnHarness supports first-party plugin services (still unavailable in LearnHarness 0.9.0).

- Detect a host-mediated Learning Path service by capability and API version.
- Prefer the service over sibling-directory discovery.
- Keep the file-store reader as a compatibility fallback only if safe and documented.
- Add activation-order, missing-provider, disabled-provider, and version-mismatch handling.
- Avoid changing consumer-owned records during migration.

**Exit criteria:** the same companion data works with either transport, and the transport choice is observable in diagnostics.

## Cross-cutting engineering rules

- Validate every external record at the boundary.
- Bound all list, search, and content responses.
- Treat Learning Path snapshots as staleable; re-read before consequential actions.
- Do not treat graph presence, repeated mention, confidence ratings, or AI fluency as mastery.
- Use live host events only as invalidation hints; refetch authoritative state.
- Scope host-controlled widgets, side panels, popovers, and selection-action effects to per-mount signals and exact opaque `surfaceTarget`s; re-read companion state on panel restoration and `onResync`, and treat badges/confidence readouts as presentation only.
- Keep prompts and source text out of logs.
- Test missing, corrupt, newer-schema, deleted-path, deleted-node, and stale-link cases.
- Preserve learner control: no silent scheduling, path mutation, or automatic consolidation.

## Dependency order

```text
M0 contracts/build
  → M1 browser
    → M2 companion state
      → M3 retrieval/drills
        → M4 native sessions
          → M5 artifact review
            → M5.5 v0.9.0 SDK & in-session companion
              → M6 direct practice
                → M7 experiments

M8 host-service migration can begin once LearnHarness exposes the service API.
```

## First implementation slice

Implement M0 and M1 first, then one narrow M3 workflow:

1. Choose a Learning Path and node.
2. Generate one retrieval prompt.
3. Require an attempt.
4. Provide bounded feedback.
5. Save the attempt in Ultrathinking-owned storage.
6. Offer a link back to the selected path/node.

This proves the architecture before adding sessions, workers, scheduling, or broad analytics.

## Release strategy

- Keep the first releases experimental.
- Pin Companion API v1 and supported Learning Path store schema versions.
- Align the vendored LearnHarness SDK, `minAppVersion`, and real-host smoke test instance to `0.9.0` when landing M5.5 (currently `0.7.0` for M0–M5).
- Ship fixture-backed tests and an exportable companion record format.
- Do not require a Learning Path runtime patch for the first companion release.
- Add host service support only after LearnHarness publishes a stable plugin-to-plugin contract.
