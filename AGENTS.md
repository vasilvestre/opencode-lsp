# AGENTS.md

## What this repo ships

One OpenCode v2 plugin. It starts a language server and answers five tools from
it, because OpenCode v2 runs no language server of its own
([#38528](https://github.com/anomalyco/opencode/issues/38528)). PHP and Twig use
intelephense or Symfony Language Tools; Python, Rust, Go and TypeScript use
their own server.

## Layout

| File | Role |
| --- | --- |
| `index.js` | The plugin: tools, schemas, `DEFAULT_SERVERS`, the Symfony switch |
| `client.js` | LSP client over stdio, one process per project root |
| `index.test.mjs` | Unit tests, `node --test` |
| `integration.test.mjs` | Runs the real `typescript-language-server`, skips when missing |
| `fixtures/fake-lsp.mjs` | A fake server, so the unit tests need no PHP |

## Hard rules

- A tool must return a readable sentence on failure, never throw a stack trace
  at the agent. A dead server, a missing file and a bad path all have a message.
- One process per project root, keyed by root and command. Starting a second
  one doubles the cost for no benefit.
- `php_definition`, `php_references` and `php_hover` stay on intelephense.
  `symfony-lsp` answers `null` for all three; do not route them there.
- The plugin reads `.symfony-lsp.json` only to decide which server to use. The
  server reads it itself. Do not parse its contents here.
- The PHP tools follow the project: `hasPhp()` decides at setup, `touchesPhp()`
  brings them back mid-session. When the scan is unsure, it answers yes.
- Diagnostics arrive two ways. pyright, gopls and symfony-lsp push them;
  rust-analyzer only answers `textDocument/diagnostic`, and only after it has
  indexed. `client.check()` picks the mode from `capabilities.diagnosticProvider`,
  so a new server needs no special case.
- A tool returns `{ content: string, output: string }` and declares `output` in
  its schema. `content` is the visible result in the web UI; `output` is the
  structured value. A bare string crashes the runtime and `output` alone shows
  an empty result.
- `lsp_diagnostics` maps the file extension to the LSP language id via
  `languageFor(server, file)`. TypeScript needs `typescript` for `.ts`, `.mts`
  and `.cts`, `typescriptreact` for `.tsx`, `javascript` for `.js`, `.mjs` and
  `.cjs`, and `javascriptreact` for `.jsx`. Python, Rust and Go keep their
  server's language name. The client calls the resolver per file, so a cached
  client stays correct when the next file has a different extension.
- `typescript-language-server` publishes an empty diagnostics list when a file
  closes, so its server config sets `refresh: 'change'` and the client sends a
  full-text `didChange` instead of closing and reopening the document.
- The only runtime dependency is `@vasilvestre/opencode-plugin-kit`; everything
  else uses `node:` builtins.

## The Symfony path

`php_diagnostics` uses `symfony-lsp` when the project root holds a
`.symfony-lsp.json`. That server publishes an empty diagnostics list before it
boots the application, then publishes again once its runtime index is ready.
`waitForIndex()` waits for the `Runtime index ready` progress event, and the
`fresh` flag of `waitForDiagnostics()` reads past the cached empty push. Remove
either and the tool answers "no diagnostics" in 200 ms, which is false.

## Before you commit

```bash
npm test
node --check index.js
node --check client.js
node --check index.test.mjs
node --check integration.test.mjs
```

## Release

The `Release` workflow publishes when the `package.json` version is absent
from npm. Bump first, push second.

```bash
npm version patch --no-git-tag-version
git add -A && git commit -m "chore: release X.Y.Z"
git push origin main
```

## Commits

Imperative subject, 72 characters or fewer, no trailing period.
