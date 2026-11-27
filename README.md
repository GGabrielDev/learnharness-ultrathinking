# LearnHarness Ultrathinking

A companion plugin for LearnHarness that turns a Learning Path into a deliberate, evidence-oriented practice workflow.

The repository starts intentionally small. It is designed to consume Learning Path through its versioned, read-only Companion Integration API rather than importing Learning Path internals or modifying its data.

## Current foundation

- LearnHarness host: plugin API v1 / desktop 0.7.x.
- Learning Path: stable release 1.0.0.
- Learning Path Companion API: v1.
- Current integration transport: companion-side read-only file-store reader, using the Learning Path plugin data directory.
- Future integration transport: host-mediated plugin service discovery when LearnHarness exposes it.

The companion must keep its own state in its own plugin data directory. It must never write Learning Path records, native chats, or Knowledge Graph files directly.

## Roadmap

See [`ROADMAP.md`](./ROADMAP.md).

## Initial non-goals

- No changes to Learning Path's pedagogy.
- No direct writes to Learning Path storage.
- No native folder scraping or DOM compatibility adapters.
- No calendar/reminder system in the first implementation.
- No claim that AI evaluation proves mastery.
