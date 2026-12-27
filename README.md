# blood-analyzer

VS Code language support extension for the [Blood](https://blood-lang.org) programming language, only powered by `vscode-languageclient` and `blood lsp`.

## Features

- **Syntax highlighting**: TextMate grammar (`source.blood`) covering Blood declarations, control flow, effects/services (`needs`, `fails`, `provide`, `service`, `layer`, `bundle`), ownership modifiers (`mut`, `move`, `view`, `linear`), attributes (`@derive`, `@repr`, `@export`, ...), raw/byte/C/interpolated strings, raw identifiers (`r#ident`), numeric suffixes, and doc comments (`///`).
- **Code folding**: Provided by `blood lsp` (`textDocument/foldingRange`), plus `// #region` / `// #endregion` marker fallback in `language-configuration.json`.
- **Breakpoints**: Declares breakpoint support (`contributes.breakpoints`) for `.blood` files.
- **Workspace symbol search**: Provided by `blood lsp` (`workspace/symbol`).
- **Hover**: Type signatures and documentation on hover via `blood lsp` (`textDocument/hover`).
- **Go to Definition**: Same-file and cross-file symbol navigation via `blood lsp` (`textDocument/definition`).
- **Document outline**: File symbols and breadcrumbs via `blood lsp` (`textDocument/documentSymbol`).
- **File icon**: Uses the official Blood logo (`icons/blood-file.svg` from `blood-lang.org`, full badge in `icons/blood-logo.svg`) as the default language icon for `.blood` files via `contributes.languages[].icon`.
- **Auto-completion**: Suggests enclosing `fn`/`test` parameters and scoped local bindings (`let` including tuple/struct/`let ... else` destructuring, `for`/`loop` vars, closure parameters, `if`/`while ... is`, `match`/`catch` arm bindings, and `ensures` params), string interpolation (`"$var"` for in-scope vars/consts and full expression/function/`.` completion inside `"${...}"`, ignoring `$$`, `r#"..."#`, `b"..."`, and `c"..."`), same-namespace declarations (including `priv` and unsaved edits), cross-namespace qualified symbols (both bare-to-qualified like `nsdemo.net.fetch_user` and step-by-step `.` traversal), bare types/enums inside the active namespace, Blood keywords (`pub`, `priv`, `fn`, `struct`, `enum`, `if`, `match`, `for`, `loop`, `needs`, `fails`, `provide`, `defer`, `mut`, `move`, `view`, `linear`, ...), primitive/builtin types (`u8..u64`, `i8..i64`, `f16..f64`, `bool`, `str`, `buf`, `simd`, `NoError`), prelude types/traits (`Vec`, `Option`, `Result`, `Map`, `Set`, `Eq`, `Ord`, `Show`, ...), `@` attributes (`@derive`, `@repr`, `@export`, ...), plus `.` member completion for the standard library (`std`, `bind`, `cli`, `ws` from `<toolchain>/share/skill/std.sig`), bundled first-party packages (`pkg.sig`), workspace members, and third-party dependencies (`blood map --sig --json --all`), including enum variants, struct fields, and lightweight local-variable receiver inference (`let b = std.bytes.Bytes.new(); b.`).
- **Diagnostics**: Live compiler diagnostics via `textDocument/publishDiagnostics`.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `blood.lsp.enabled` | `true` | Enable or disable the Blood language server. |
| `blood.lsp.path` | `"blood"` | Path to the `blood` executable (falls back to `~/.blood/bin/blood` when not on `PATH`). |
| `blood.lsp.args` | `["lsp"]` | Arguments passed to the `blood` executable. |
| `blood.trace.server` | `"off"` | Trace LSP traffic (`"off"`, `"messages"`, `"verbose"`). |
| `blood.completion.enabled` | `true` | Enable `.` auto-completion for stdlib, first-party packages, and third-party libraries. |
| `blood.completion.includeFirstPartyPackages` | `true` | Include bundled first-party package signatures (`pkg.sig`) in `.` auto-completion. |

## Commands

- **Blood: Restart Language Server** (`blood.restartServer`)

## Development & Packaging

```bash
npm install
npm run typecheck  # Type-check with TypeScript
npm run build      # Type-check and production bundle -> dist/extension.js
npm run build:dev  # Dev bundle with sourcemap -> dist/extension.js
npm run watch      # Incremental dev bundle
npm test           # Compile tests, bundle, and run unit/integration tests
npm run package    # Clean build and package VSIX -> dist/vscode-blood-<version>.vsix
npm run clean      # Remove dist/ and out/
```

Press `F5` in VS Code to launch an Extension Development Host with this extension loaded.
