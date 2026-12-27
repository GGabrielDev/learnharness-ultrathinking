# LearnHarness Ultrathinking

Ultrathinking is a LearnHarness companion for deliberate practice around an
existing Learning Path. Browse the curriculum read-only, then create and edit
manual practice plans, run retrieval drills, record external attempts, compare
practice methods, and review artifacts in Ultrathinking. The browser uses the
documented [Learning Path Companion
API v1](https://github.com/kerr-mwv/learning-path-plugin/blob/v1.0.0/docs/companion-api.md).

## Build and check

Use Node.js 24 or newer. API declarations and the reader are pinned and checked
in, so a clean clone does not need a sibling source checkout or a local SDK.

```sh
npm ci
npm run build
npm run typecheck
npm test
npm run smoke:fixture
```

See [THIRD-PARTY.md](THIRD-PARTY.md) for provenance and licensing.

## Install and browse

1. Install LearnHarness **0.9.0 or newer** and Learning Path **1.0.0**.
2. In LearnHarness's **Settings → Community plugins**, locate the plugins
   directory. Copy the built `dist/` to
   `<plugins-directory>/learnharness-ultrathinking/dist/`, next to
   `<plugins-directory>/learning-path/`. Preserve any sibling `data/` if updating.
3. Refresh and enable **Ultrathinking**, then open it from the sidebar. Restart
   LearnHarness when replacing already-loaded code.
4. Select a saved Learning Path, then a module and unit. The browser shows
   the unit goal, source anchor, recorded progression, open watchpoints, pending
   advisory pivots, and linked Teaching and Practice session metadata. It does
   not read transcripts or source bodies.
5. **Check connection** opens the original diagnostics view with the Companion
   API version, capabilities, and saved path count. If no paths are found, create
   one in Learning Path and reload the browser. An incompatible schema or invalid
   path record is reported without changing or exposing the record.

Diagnostics only verify the readable store and its path records. It does not
validate workspace content or infer whether the Learning Path plugin is enabled;
a readable store can remain on disk after the plugin is disabled. It never
sends learning content to a model or writes either plugin's data. There are no
host-mediated cross-plugin calls yet; only the backend adapter knows about
sibling-store discovery.

## Interaction-left, static-details-right layout

The main Ultrathinking views use two side-by-side panes on wide host windows.
The **left pane contains every control**: path, module and unit selection;
linked lesson/session actions with minimal target labels; saved-plan selection
and the plan editor; retrieval, artifact, direct-practice and experiment forms,
filters, disclosure toggles, save/reload/export actions and other interactive
host widgets. The **right pane shows read-only data**: the selected lesson's
goal, source anchor, progression, watchpoints, pivots and linked-session
metadata; saved plan summaries; attempt results; artifact content and feedback;
direct-practice accounts and review guidance; experiment details, evidence,
comparisons and export snapshots. Linked-session labels, kinds, dates,
availability, remembered-association details and page counts stay in the
right pane; the left actions identify their target and use stable session IDs.
The right pane never contains buttons, inputs, selects, form fields, disclosure
toggles, filters or popovers. Selecting or saving updates the matching static
detail in place, including when those updates arrive through an authoritative
reload.

The panes use one shared grid so controls and details line up across each module.
On narrower plugin surfaces (container or viewport width at most 58rem) the
panes stack in document order, with the interactive controls first and the static
details below. Read-only disclosure content (saved-attempt review guides,
declaration details and independent-evidence excerpts) belongs to a left-side
disclosure toggle and is rendered as static detail on the right; expanding,
collapsing or unmounting that disclosure clears and disposes the corresponding
static content. Disclosure toggles that edit form fields keep their inputs on
the left. Keyboard focus stays on the disclosure control in the left pane. This is a presentation
change only: record schemas, provenance labels, offline behavior, RPC bounds,
per-mount cleanup and the read-only Learning Path/native-session contract are
unchanged.

## Browser limits and navigation

- Lists display up to 50 choices per page and unit details preview up to 12
  entries of each kind. These caps bound the RPC payload, not the pinned
  upstream reader's file I/O. Learning Path data may change between reads;
  use **Reload paths** to refresh and reset the selection.
- **Open session** uses LearnHarness's public native session navigation. A
  saved link may point to a session that no longer exists. No session is opened
  unless you click the button.
- LearnHarness plugin API v1 cannot open another plugin's view. To see the
  full curriculum or manage your path, open **Learning Path** from the host
  sidebar. Ultrathinking does not use private routes or write to Learning Path.

## Practice plans

1. Select a unit and click **Create practice plan**. Fill in an objective,
   method, attempt status, feedback source, and optionally evidence requirements
   and a learner reflection. Click **Save practice plan** to create the record.
2. Use **Saved practice plans** to open or edit an existing plan. This works
   even if Learning Path is missing or temporarily unreadable. New plans
   require a unit that Learning Path can still resolve at save time.

Plans are linked by stable path and unit IDs. They keep a snapshot of the unit
label so they remain recognizable away from the curriculum. Attempt status is
self-reported; it does not update Learning Path progression. No model is called.

Records live in `plans/<planId>.json` under Ultrathinking's own `data/`. Each
record is schema-versioned and replaced atomically; invalid and newer records
are reported, not migrated or rewritten. Concurrent edits from the same backend
are checked against the revision the editor read. Keep `data/` when updating.

## Retrieval and drills

From a saved practice plan, choose **Free recall**, **Self-explanation**,
**Compare and contrast**, or **Unlabelled transfer**, then pick one to three
prompts and click **Generate prompts**. Prompts use local deterministic
scaffolds for the selected unit, not AI; the transfer scaffold asks you to
supply a new case without naming the target concept in the question. Repeat
generation with the same inputs yields the same prompts in a new attempt.

Fill in every response and note what you produced or checked. **Submit attempt
and show self-check** saves the responses and evidence and reveals a guide for
checking your own work. The guide does not grade your answers or establish
mastery. Submitting does not change the manual plan status or Learning Path.

**View saved attempts** opens pending and submitted work. Prompts are saved
when generated; unsent answer text is not saved. Starting a new attempt
rechecks the plan revision and current Learning Path unit. You can reopen or
submit a saved attempt even if that unit or the provider becomes unavailable.

Up to 100 attempts per plan are stored atomically in Ultrathinking's own
`data/attempts/<planId>/<attemptId>.json`, with path/unit IDs and a source-anchor
snapshot. There are no model calls, background jobs, schedules, or writes to
Learning Path or native sessions. See the [fixture smoke harness](scripts/smoke/README.md)
for the M0–M7 checks and live-verification limits.

## Native sessions from a saved practice plan

Open a saved plan and click **Find linked sessions**. This lists the Teaching
and Practice sessions Learning Path linked to the plan’s unit. Ultrathinking
checks IDs and session kinds against the host’s read-only `learning.listSessions()`
summaries; it does not request transcripts. **Open session** rechecks the link
and the native session before calling `app.openSession()`. This action neither
creates a chat nor sends a message.

Use **Remember for this plan** to keep a reference in Ultrathinking’s own
`data/sessions/<planId>.json` (up to 20 per plan). This does not change the
Learning Path link. Missing, unlinked, changed-kind, or unverified sessions
cannot be opened from the saved plan. Remembered references remain visible and
can be forgotten when Learning Path is unavailable. **Forget association**
removes only the Ultrathinking reference. Discovery displays other links in
pages of 25; this bounds the projection, not the SDK’s full summary read.
The companion and host reads are separate snapshots: a link can still change
after verification.

The pinned LearnHarness v0.9.0 SDK still does not expose native-session
creation or cross-plugin navigation to Learning Path. To create or attach a
chat, open **Learning Path** in the host sidebar and use the controls for the
plan’s unit. Inside a saved Teaching or Practice session, use the
**Ultrathinking** top-bar action described below to open the companion panel and
jump back to a linked saved plan. Manual sidebar navigation remains available.
There are no native chat writes, tutor instructions, or automatic tool calls.

## Artifacts and feedback

In a saved plan, choose **New text artifact** under **Artifacts and feedback**.
Paste your work (up to 8,000 characters) and describe what you produced, tried,
or observed. The evidence note is your account, not an independent verification.
**View saved artifacts** reopens submissions, even when Learning Path is offline.
Saved submissions are immutable; use a new submission for a revised version.
**New text artifact** re-reads the plan's path and node in Learning Path before
saving. A missing reference is rejected as stale and an unavailable or
unreadable Learning Path provider as unavailable, without saving an artifact;
create a plan from a current unit to submit after a reference is deleted, or
restore Learning Path and try again when the provider is unavailable.

- **Record non-AI feedback** lets you enter one item each from a human, an
  environment (such as a test runner), and an audience. Name the source of the
  feedback and provide your interpretation before saving. Ultrathinking does not
  verify the source or run the work itself.
- For AI critique, read the displayed rubric, then **Check configured model**
  to look up the LearnHarness conversation default without calling a model.
  Only **Request AI critique with …** sends the saved artifact text and rubric
  instructions to that model and may incur cost. Immediately before sending,
  Ultrathinking re-reads the plan's path and node through the read-only Learning
  Path provider; a stale reference or unavailable provider blocks the request
  before any model call. The evidence note, plan, and other feedback are not
  sent. Don't request critique for sensitive text. There is no fallback model,
  tool use, or automatic retry. Only a complete, usable response is saved, once
  per artifact. After reading it, use **Save AI critique interpretation** to
  finish the review. Recording manual feedback and saving an interpretation use
  only saved Ultrathinking records and remain available offline. A saved
  response without interpretation is marked pending, including after restart.

Ultrathinking keeps up to 25 artifact submissions per plan in
`data/artifacts/<planId>/<artifactId>.json` and stores feedback and its provenance
separately in `data/artifact-feedback/<planId>/<artifactId>.json`. Both records
are versioned and written atomically. A critique is not performance evidence
or a mastery judgment. Artifact actions do not change the plan's attempt
status, Learning Path progression, or native sessions.

Existing saved artifacts, artifact listing, manual feedback, and AI critique
interpretation remain available when Learning Path is offline or the referenced
path or node has been removed. New artifact submissions and AI critique
requests are distinct: they re-read the plan's referenced path and node first,
reject a deleted reference as stale or an unavailable/unreadable provider as
unavailable, and do not write an artifact or invoke a model on rejection. These
actions never modify Learning Path.

## In-session companion (LearnHarness 0.9.0)

Ultrathinking requires LearnHarness **0.9.0** (`apiVersion: 1`) and declares the
Lucide `brain` icon. In a saved Teaching or Practice session, the host shows an
icon-only **Open Ultrathinking companion** top-bar action (also available from
Keyboard Settings; no default chord is assigned). It opens a restorable
right-hand side panel; the host remembers layout intent only, so the panel
reloads authoritative state on mount and on `onResync`. Live host events are
only invalidation hints and their payloads are never trusted as data.

The panel resolves saved plans linked to the active session using the bounded
scan of at most 100 saved plans and returns at most 25 candidates. It
distinguishes verified links, multiple plans (you choose explicitly), no linked
plan, missing host session, changed session type, stale or unlinked Learning
Path units, unverified links when host summaries or Learning Path are
unavailable, unavailable Learning Path, corrupt records, and newer schemas.
For the selected plan it shows the objective, method, attempt status, unit and
source anchor when Learning Path still resolves it, and evidence requirements.
Records are read-only snapshots; the panel never writes plans, sessions, or
Learning Path.

**Open saved practice plan** jumps to the selected plan in the existing Saved
practice plans view. Because `openView` accepts only this plugin’s view ID,
selection uses a bounded in-memory per-window handoff: one plan ID, 30-second
lifetime, consumed once by the destination mount. No plan ID or learner text
is persisted globally or written to storage. If the handoff expires or the
window reloads, Saved practice plans opens normally without selecting a plan.

### Explicit tutor-text excerpts

In a Teaching or Practice transcript, select persisted tutor text and choose
**Tutor text (AI)** **Save tutor excerpt** from the selection toolbar (alongside
native Cite and Ask). The action opens the companion panel at the exact
captured session page and adds a pending capture form. Nothing is saved until
you explicitly choose:

- a linked saved plan or **No linked plan** (an explicit session observation;
  the recorded native session source is still checked); ambiguous links require
  a choice and zero links show that no plan is attached;
- learner intent: retrieval or drill seed, feedback note, session observation, or chat-derived transfer seed;
- an optional bounded label and note; and
- the provenance acknowledgement that selected tutor text is AI/tutor text, not
  human feedback or verified performance evidence.

Unsaved capture fields stay in window-local plugin memory for repeated panel
mounts and aborts, bounded to 3 pending selections per session and 12 per window.
Saving first re-reads the live native session summary through the public
`learning.listSessions()` reader (summaries only, never transcripts): a missing
session, changed session type, or unavailable host rejects the save with a
distinct result and writes nothing. Any excerpt records the native session ID
and type, so this source check applies to **No linked plan** observations too.
A chosen plan must also resolve its current Learning Path path and node at save
time: unlinked, stale or deleted path/node, corrupt or newer saved plan or
provider record, changed-kind links, and an unavailable or unreadable Learning
Path provider are rejected with their matching result and write nothing.
Remembered associations are display-only when Learning Path is unavailable and
are never accepted as plan-link verification. Saved excerpts live atomically and versioned in
`data/excerpts/<sessionId>/<excerptId>.json` (schema version 1, at most 25 per
session). Each record keeps the exact selected text (up to 4,000 characters),
session ID/kind, source message ID and UTF-16 selector offsets with bounded
prefix/suffix, learner intent, optional label/note, timestamp, and a fixed
`tutor_text` provenance marker. This provenance is distinct from M5 artifact AI
critique (which records the configured model and fixed rubric) and from human,
environment, or audience feedback; it never claims real-world verification.
The excerpt action uses detached host selection data, not DOM scraping, does
not dump the transcript, does not call a model, and does not write native chat
or Learning Path records.

The panel lists saved excerpts for the session in a host-controlled disclosure,
renders the bounded excerpt with the host Markdown widget, and exposes source
metadata in an anchored popover. Saved excerpts remain readable when Learning
Path is unavailable; corrupt and newer-schema files are reported as unread by
the list and are never rewritten. Unsaved pending selections are not persisted
across app restarts. The panel does not create native sessions, open other
plugins’ views, or mutate curriculum/session data.

## Direct practice and transfer

Open **External practice and transfer** in a saved plan or in the companion
panel beside a linked Teaching or Practice session. Choose **Direct practice**
or a transfer task with a changed constraint or a new audience. The two local
transfer prompts leave the choice of technique to you. Changing tasks resets
the three checks. **Save checklist** keeps the selected task and checkmarks
for this plan. You can reopen them from either place.

After trying the task outside chat, check all three steps and write your own
account (up to 2,000 characters). Open **Errors, constraints and external
feedback** to add observed errors or environmental constraints (800 characters
each). You can record one item each from a human, the environment or an
audience. Include a source (120 characters) and feedback (800 characters)
for each item you use. **Save external attempt** moves the checklist and
account into history. Reopen a saved attempt to read it. Transfer attempts
have separate **Technique hint**, **Rubric** and **Post-attempt debrief**
controls. Each starts closed and reveals its content only when you open it.

These are learner reports. Ultrathinking cannot verify the event or attribution.
Badges identify the reported source. The host Markdown widget renders prose.
There is no dedicated learner code field, so this workflow does not call
`highlightCode`. Tutor observations and transfer seeds stay in the separate
`tutor_text` excerpt store. They never fill an account, a prompt or external
feedback automatically. Artifact feedback and AI critique remain separate.

Each saved plan has room for one active checklist and 20 completed attempts in
`data/direct-practice/<planId>.json` (schema v1, 1 MiB maximum). Atomic saves
check the plan and journal revisions. The journal keeps stable path and unit
IDs, timestamps and, for panel submissions, session ID and kind. Invalid and
newer journals are left unchanged. The checklist and history remain readable
from the saved plan without Learning Path. Both save actions recheck the path
and unit. A deleted unit or path blocks saving, as does an unreadable provider.
Panel saves also require a matching current native session and Learning Path
link. The plugin never changes plan status, curriculum, chat or graph data,
calls a model, schedules practice or awards mastery in this workflow.

**Save checklist** leaves unsaved text in window memory. Reopening the section
reloads saved records and restores pending input. Use **Discard local evidence
draft** to return to the saved checklist. Restarting the app clears unsaved
input. Use the saved-plan view for offline history if the panel cannot find a link.

## Experiments and method comparison

Open **Experiments and method comparison** in a saved plan and click **Load
experiments**. Start by creating an experiment with the question or
intervention you want to test. The record keeps the plan's stable path and unit
IDs and its unit title snapshot; it does not update Learning Path.

Choose a phase (**Before intervention** or **After intervention**) and a
practice method (Retrieval, Drill, Direct practice or Other), and choose a
confidence rating with the six-stop control (0, 30, 50, 70, 90, 100). Confidence
is captured when you click **Start attempt**. Starting writes a **pending**
attempt containing the phase, method, confidence, plan revision, start time,
and a snapshot of the plan's objective and evidence requirements, taken from
the authoritative saved plan. Later plan edits do not rewrite that snapshot.
No learner performance evidence, independent evidence, error categories,
feedback or reflection is accepted or stored at that point, and completion
cannot change the confidence or task snapshot. This keeps pre-feedback
confidence and the task context separate from later evidence.

After trying the task, finish the pending attempt with:

- your own account of what you actually did and observed as **performance
evidence** (up to 1,200 characters). This is learner-reported and is not
independently verified;
- optional **independent performance evidence** transcribed by the learner from
an external source: choose Human, Environment (such as a test runner) or
Audience (AI is not accepted as an independent source), then enter a required
source attribution (120 characters) and observation or result (1,200
characters). This is separate from your own performance account and from AI
feedback, and is recorded only after the pending confidence snapshot. The
learner supplies the attribution and result; Ultrathinking does not verify the
source, run any check, fetch anything or authenticate the observation. Leave
**No independent evidence recorded** when none exists; absence is not treated as
success or failure;
- optional comma-separated **error categories** (up to six unique categories,
80 characters each), used for before/after counts in comparisons;
- optional **feedback** recorded once each for AI, Human, Environment and
Audience provenance: source (120 characters) and feedback text (800
characters). These are learner-recorded labels; AI feedback is never treated as
performance evidence or as an independent-evidence source; and
- a required **learner reflection** (up to 1,000 characters) about whether the
method seems to have helped.

**Discard unfinished attempt** removes a pending attempt when you do not want to
complete it. Reopening a pending or saved attempt shows the task-context
snapshot captured when it started. A saved attempt also shows its confidence
readout, any independent-evidence source badge, learner-recorded attribution
and observation, learner performance evidence, error categories, feedback
badges and reflection in host-controlled disclosures. Missing independent
evidence is stated explicitly and is not a success or failure result. Legacy
records without the field are never backfilled from the current plan. The
confidence readout is presentation only and never a mastery or grading verdict.
No code-highlighting widget is called because this workflow has no dedicated
code field and uses the host Markdown widget for prose.

**Compare experiments** shows simple counts of completed attempts across saved
plans: attempt and phase counts, error categories before/after, confidence
counts per stop and the latest rating per phase, and feedback provenance counts.
For each phase it reports how many matching attempts recorded independent
performance evidence and how many did not, then lists the latest bounded
observations with their source, attribution, method, phase and pre-feedback
confidence. The latest 24 recorded observations are shown; counts cover all
matching attempts and truncation is reported. Absence is not a success or
failure, and legacy attempts are never backfilled. A segmented control filters
by practice method and selects filter by feedback provenance and target unit;
the feedback provenance slice applies to feedback, not independent evidence.
The explanation popover documents that there is no average, composite score,
significance test or universal winning method; the learner decides from counts,
performance evidence, independent evidence and reflection. Pending attempts do
not enter comparisons. The scan is bounded to 24 saved plans and reports
truncation and corrupt, newer, unavailable or stale journals without rewriting
them. A bounded error-category table is capped at 40 categories.

**Export this experiment (JSON)** prepares a read-only, deterministic snapshot
(format version 3) of the selected experiment record, including each attempt's
task-context snapshot, independent performance evidence and observation, plus
its comparison counts. It shows the filename and byte size and offers download
or copy when the host window supports it; the read-only export snapshot text
remains available otherwise. Existing records remain readable and exportable when
Learning Path or its store is missing, deleted or unavailable. Creating
experiments, starting/completing/discarding attempts and other new writes first
re-read the saved plan revision and the referenced path and node in Learning
Path. A deleted unit or path rejects the write as stale and an unreadable
provider rejects it as unavailable; nothing is written. Plan and journal
revisions reject concurrent changes as conflicts.

Records live atomically and versioned in `data/experiments/<planId>.json`
(schema v3, 1 MiB maximum): up to 8 experiments per plan, 20 attempts per
experiment and 40 attempts per plan. Each experiment and attempt has a stable
ID, timestamps, the plan revision context, the unit snapshot and, for schema-v3
attempts, the task-context snapshot. Completed schema-v3 attempts also store
`independentEvidence` (or `null` when the learner explicitly recorded none);
pending attempts accept confidence and task context only, before any
external-source observation exists. Invalid, malformed, tampered and newer
journals are left unchanged. Schema-v1 and schema-v2 journals remain readable
and exportable without rewriting: legacy completed attempts expose
`independentEvidence: null`; v1 attempts also expose `taskContext: null`, while
v2 attempts preserve recorded task context. Legacy pending attempts have no
independent-evidence field. Nothing is fabricated from the current plan or
from learner notes or feedback. The next explicit write upgrades a legacy
journal to schema v3 while preserving those recorded values and `null`
snapshots. Export format version 3 normalizes legacy completed attempts with
`independentEvidence: null` (and v1 `taskContext: null`) rather than inventing
values; pending attempts keep no independent-evidence field. M7 never writes
Learning Path, native sessions, chats or progression and never calls a model,
runs code, or schedules background work. M6 direct-practice journals and M5 artifact feedback
remain separate, unchanged records; nothing is imported automatically or
reinterpreted as experiment evidence. Unsaved completion fields (including
independent-evidence inputs) stay in window memory while the plan view is
mounted and are restored across resync. A resync received while a load or save
is still in flight is queued and triggers one authoritative reload after that
work settles, whether it succeeds or fails. Leaving the plan view or
restarting the app clears unsaved input.

All confidence, segmented-control, select, badge, disclosure, popover, input,
textarea and Markdown controls in this workflow are scoped to the per-mount
signal and disposed on re-render or unmount. Late asynchronous responses after
filter changes or unmount cannot overwrite visible state.

## Keyboard navigation, shortcuts, and dictation

LearnHarness disables browser Tab traversal, so Ultrathinking views provide
plugin-owned keyboard traversal. In the Browse Learning Paths view, Saved
practice plans view (including attempts, artifacts, sessions, direct practice
and experiments), Diagnostics, and the in-session companion:

- **Arrow keys** move focus to the previous/next visible enabled control. Left/Up
  and Right/Down are equivalent for directional-pad friendliness, with wrap at
  the ends. **Home/End** jump to the first/last control.
- Text inputs, textareas, selects, contenteditable fields, range/radio/slider/
  menu/combobox widgets and IME composition keep their native arrow keys.
  Checkboxes participate in traversal; Space toggles them natively.
- Enter and Space activate focused native controls; custom `role="button"`
  controls receive the same activation from this view.
- **Escape** is left to LearnHarness's layered escape ownership unless a local
  inline panel has an explicit cancel action (currently the Create practice
  plan panel returns to its opener).
- Every interactive control has a visible `:focus-visible` ring. In-view
  updates restore the previously focused control or its stable replacement and
  never steal focus when the view did not own it; asynchronous list, plan,
  attempt, artifact, and model responses check ownership again when they land.

Declarative app-wide action shortcuts:

- **Alt+U** — open Ultrathinking (Browse Learning Paths)
- **Alt+Shift+P** — open Saved practice plans
- **Alt+Shift+U** — open the in-session Ultrathinking companion (eligible in
  teaching and practice sessions)

Native dictation uses one `ctx.ui.mountDictation` control per view, mounted only
when the host exposes that public capability. The control stays disabled until at
least one bound text field exists in the view, and re-disables when all bound
fields leave; an active recording is cancelled if its last destination
disappears, so speech is never accepted without a destination. Speech appends
to the most recently focused multiline field (or the first bound field when none
was focused yet), in
the Browse plan form, Saved practice plan form, attempt answers and completion
evidence, artifact response fields, direct-practice evidence fields, experiment
evidence/feedback/reflection textareas, and the companion learner note. Draft
values are updated through the existing controlled handlers (or raw form values
where those forms are uncontrolled), respect field character limits, preserve
existing text, and the attempt, artifact, experiment, plan and companion save
paths wait for active dictation delivery. Direct-practice evidence keeps its
existing immediate save semantics. Only one recording owner is active per
window; the host reports a competing start rather than silently replacing a
recording. Older hosts without `mountDictation` keep the views and their
keyboard accessibility fully usable.

## Roadmap

See [ROADMAP.md](ROADMAP.md). Model-generated drill variants and interleaved
sets across units are not part of this build.

A real-host, live-browser smoke run for the 0.9.0 in-session panel, selection
action, direct practice and experiments was not executed in this environment;
fixture and SDK-double tests cover the plugin’s public API plumbing and storage
behavior, not live host rendering.
