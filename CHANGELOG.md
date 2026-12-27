# Changelog

All notable changes to the `blood-analyzer` extension will be documented in this file.

## [0.1.0] - 2026-12-27

### Added
- LSP client integration via `vscode-languageclient` for `blood lsp`: hover, go to definition, document outline, workspace symbol search, code folding, and diagnostics.
- TextMate grammar (`source.blood`) and language configuration tailored to Blood (line/doc comments, attributes, raw/byte/C/interpolated strings, raw identifiers, effects/services/ownership keywords, folding markers, and breakpoint declaration).
- Official Blood logo file icon (`icons/blood-file.svg`) and Marketplace icon (`icons/blood-icon.png`).
- Auto-completion for enclosing `fn`/`test` parameters and scoped local bindings (`let` destructuring, `for`/`loop` vars, closure parameters, `if`/`while ... is`, `match`/`catch` arms, and `ensures` params), string interpolation (`"$var"` and full `"${...}"` expressions/functions/`.`), same-namespace declarations (including `priv` and unsaved edits), cross-namespace custom symbols (bare-to-qualified and `.` traversal), bare types/enums in the active namespace, Blood keywords (`pub`, `priv`, `fn`, `if`, `match`, `needs`, `fails`, ...), primitive/builtin types (`u8..u64`, `i8..i64`, `f16..f64`, `bool`, `str`, `buf`, `simd`, `NoError`), prelude types/traits, `@` attributes (`@derive`, `@repr`, `@export`, ...), and `.` member completion for standard library (`std.sig`), bundled first-party packages (`pkg.sig`), workspace members, and third-party dependencies (`blood map --sig --json --all`), including enum variants, struct fields, and lightweight local receiver inference.
- Single-file production bundling (`dist/extension.js`) and Marketplace-ready VSIX packaging (`dist/vscode-blood-0.1.0.vsix`).
