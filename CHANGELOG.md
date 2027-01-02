# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed
- The graph viewer and graph comparisons no longer import the configuration's Python dependencies. Provider cards show an amber warning when a module is not found on the viewer's Python path. Use `pfig validate` to check runtime imports and signatures.
- Unaliased dotted imports follow Python's binding rules: after `import foo.bar`, use `foo.bar.C`. Use `import foo.bar as bar` to refer to `bar.C`.

## [0.2.0] - 2026-12-08

### Added
- Declare multiple runtime inputs on one line, for example `external device, data_dir`. The formatter preserves the group, and the language server indexes each name separately.
- Graph viewer: compact horizontal and vertical layouts, adjustable spacing and appearance, movable output ports in horizontal layouts, and multi-card alignment.
- Graph viewer: save and load layouts as JSON for the same graph and checkout, and export browser-only SVG alongside PNG.

### Changed
- Graph cards now offer Solo and expand/collapse actions in their right-click menus. Image exports frame the graph content and include a compact legend.
- Updated the public documentation for installation, CLI usage, snapshots, and editor integration.

## [0.1.0] - 2026-11-25

### Added
- Floor division (`//`) in config expressions, with the same precedence as `*` and `/`.
- Open-source launch readiness: docs, CI, security hardening, examples, and publish workflows.

### Changed
- Execution and targeted validation require only effective reachable externals; rootless compilation keeps whole-file diagnostics. Fresh overlays no longer require or construct replaced arguments. Snapshot roots are checked before construction, and CLI computed snapshots preserve shared identity with the entrypoint. Scoped snapshots record effective fresh recipes for replay.
- Include aliases now share effective values, providers, and externals. Overrides resolve by inclusion ancestry, not statement order. Duplicate same-file overrides and unresolved sibling overrides fail before construction, even when identical; diamond includes may reuse one authored declaration.
- References must resolve in their authoring file's explicit dependency scope. Parent roots no longer supply ambient sibling names.
- Runtime inputs target canonical bindings. Supply repeated externals once; ordered profiles retain precedence across aliases, while conflicting assignments in one input layer fail. Runtime comparison supports cyclic containers without invoking opaque Python object equality. Repeated override paths within a profile are errors even when identical.
- Snapshot schema is now 2.0. Replay rejects older schemas; use the recorded pfig version for older snapshots. Logs remain readable for inspection.

### Removed
- Mount statements, `--mount`, mount API/settings parameters, and `package://` config discovery. Use explicit filesystem includes and copy/vendor shared `.pfig` files instead.
- Mount mappings in newly generated snapshots and bundles. Bundle format v2 preserves filesystem include trees; filesystem-only v1 bundles remain readable, while mounted v1 bundles must be recreated.

[Unreleased]: https://github.com/pfig-dev/pfig/compare/v0.2.0...main
[0.2.0]: https://github.com/pfig-dev/pfig/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/pfig-dev/pfig/tree/v0.1.0
