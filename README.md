# LearnHarness Ultrathinking

Ultrathinking is a LearnHarness companion for deliberate practice around an
existing Learning Path. Browse the curriculum read-only, then create and edit
manual practice plans in Ultrathinking. The browser uses the documented [Learning Path Companion
API v1](https://github.com/kerr-mwv/learning-path-plugin/blob/v1.0.0/docs/companion-api.md).

## Build and check

Use Node.js 24 or newer. API declarations and the reader are pinned and checked
in, so a clean clone does not need a sibling source checkout or a local SDK.

```sh
npm ci
npm run build
npm run typecheck
npm test
```

See [THIRD-PARTY.md](THIRD-PARTY.md) for provenance and licensing.

## Install and browse

1. Install LearnHarness **0.7.0 or newer** and Learning Path **1.0.0**.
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

## Roadmap

See [ROADMAP.md](ROADMAP.md). Generated prompts, individual attempt records,
and automated feedback are not part of this build.
