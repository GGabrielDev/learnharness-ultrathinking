# Real-host smoke adapter

`smoke:real` is an explicit browser harness, not an installer:

```sh
npm run smoke:real -- \
  --base-url http://127.0.0.1:48327 \
  --browser /usr/bin/chromium \
  --evidence /tmp/ultrathinking-m4.json \
  --plugin-id learnharness-ultrathinking \
  --plan-text "Synthetic objective" \
  --session-id m4-synthetic-chat
```

The caller must first start a disposable LearnHarness instance whose `LH_DATA_DIR`
contains synthetic Learning Path data, a saved Ultrathinking plan, and linked
synthetic Teaching/Practice session metadata. The adapter never guesses an
installation, seeds files, calls plugin handlers directly, or uses production
paths. It health-checks `/api/chats`, verifies the requested plugin is active via
`/api/plugins`, then uses Playwright/Chromium through the real UI to:

- open the plugin view and saved plans;
- discover linked sessions;
- remember and forget an association;
- re-remember and open a verified native session. Pass `--session-id` to assert
  the exact expected synthetic chat rather than any native chat route.

`--browser` is either a Chromium executable path or a CDP endpoint. Playwright is
an optional caller-side dependency; if it is unavailable, the command exits `2`
and writes a blocked evidence record instead of claiming success.

This adapter covers the M0–M4 sidebar/plan/session flow only. It does not yet
assert the 0.9.0 in-session side panel, selection action, plan handoff, direct
practice or M7 experiments, and it has not been run against a live 0.9.0 host
for this change. Do not describe a passing unit or fixture run as a live-host
verification of M5.5, M6 or M7.

Offline testing is adapter-specific. Do not pass `--require-offline` unless the
disposable host has a safe toggle command or equivalent fixture adapter. A future
adapter may pass `--reset-command` for an explicit reset operation; it is never
inferred and is run only after the browser attempt.

Exit codes:

- `0`: all configured host, plugin, and browser assertions passed;
- `2`: blocked/unavailable capability or invalid disposable setup;
- other: unexpected harness failure.

Evidence is JSON and includes assertions, session text, opened URL, timestamps,
and any blocking error. Screenshots can be added by a caller-side Playwright
wrapper; this adapter deliberately avoids silently writing outside `--evidence`.
