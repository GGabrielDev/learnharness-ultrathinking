# Third-party sources

- **Learning Path** ([v1.0.0 / `f587c0a5490a82061a0e0bf7a8d6bc7209bab187`][lp]): the unmodified public
  Companion API, reader, and its domain validator are in `vendor/learning-path/`.
  The synthetic `tests/fixtures/velora/path-velora-beads.json` is the upstream
  `fixtures/velora/path/path-velora-beads.json`. The code and fixture are used
  under AGPL-3.0-only; see `vendor/learning-path/LICENSE`.
- **LearnHarness** ([v0.7.0 / `0292b85bcce080cc685f85d174a8cb2cc553a0ad`][lh]):
  the type-only SDK in `vendor/learnharness-sdk/` was generated using the
  upstream `scripts/build-plugin-types.mjs` at that commit, with the upstream
  lockfile. It is not bundled at runtime. See `vendor/learnharness-sdk/LICENSE`
  (AGPL-3.0-only).

Corresponding source for the plugin and its vendored sources:
<https://github.com/GGabrielDev/learnharness-ultrathinking>.

[lp]: https://github.com/kerr-mwv/learning-path-plugin/tree/v1.0.0
[lh]: https://github.com/amosblomqvist/learnharness/tree/0292b85bcce080cc685f85d174a8cb2cc553a0ad
