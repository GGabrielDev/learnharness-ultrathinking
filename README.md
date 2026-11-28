# LearnHarness Ultrathinking

Ultrathinking is a LearnHarness companion for deliberate practice around an
existing Learning Path. This first milestone is a **read-only compatibility
check**, not a practice interface. It uses the documented [Learning Path Companion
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

## Install and try the diagnostics

1. Install LearnHarness **0.7.0 or newer** and Learning Path **1.0.0**.
2. In LearnHarness's **Settings → Community plugins**, locate the plugins
   directory. Copy the built `dist/` to
   `<plugins-directory>/learnharness-ultrathinking/dist/`, next to
   `<plugins-directory>/learning-path/`. Preserve any sibling `data/` if updating.
3. Refresh and enable **Ultrathinking**, then open it from the sidebar. Restart
   LearnHarness when replacing already-loaded code.
4. The view shows the Companion API version, capabilities, and saved path
   count. If no paths are found, create one in Learning Path, then select
   **Check Learning Path**. An incompatible schema or invalid path record is
   reported without changing or exposing the record.

This check only verifies the readable store and its path records. It does not
validate workspace content or infer whether the Learning Path plugin is enabled;
a readable store can remain on disk after the plugin is disabled. It never
sends learning content to a model or writes either plugin's data. There are no
host-mediated cross-plugin calls yet; only the backend adapter knows about
sibling-store discovery.

## Roadmap

See [ROADMAP.md](ROADMAP.md). Path and node browsing (M1), practice plans, and
other learner workflows are not part of this milestone.
