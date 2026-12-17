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

## Milestone 6 — direct-practice and transfer evidence

**Goal:** connect chat practice to real performance.

- Add checklists for external attempts.
- Capture a learner-written account of what was attempted.
- Capture observed errors, environmental constraints, and feedback.
- Add transfer tasks that do not reveal the target technique.
- Link evidence to stable path/unit IDs while keeping all content companion-owned.

**Exit criteria:** the companion can represent real-world evidence without pretending it verified the event.

## Milestone 7 — experimentation and method comparison

**Goal:** test whether an intervention helps.

Track:

- Practice method
- Target unit
- Attempt count
- Error categories before/after
- Independent performance evidence
- Feedback provenance
- Learner reflection

Provide simple comparisons, not pseudo-scientific scores. The system should help the learner decide whether a method helped rather than declare a universal winner.

**Exit criteria:** experiments are reproducible, exportable, and clearly separated from Learning Path progression.

## Milestone 8 — future host service migration

**Goal:** replace file discovery when LearnHarness supports first-party plugin services.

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
- Do not treat graph presence, repeated mention, or AI fluency as mastery.
- Use live host events only as invalidation hints; refetch authoritative state.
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
- Ship fixture-backed tests and an exportable companion record format.
- Do not require a Learning Path runtime patch for the first companion release.
- Add host service support only after LearnHarness publishes a stable plugin-to-plugin contract.
