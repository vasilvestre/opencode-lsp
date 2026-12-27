# opencode-lsp

Language-server tools for OpenCode v2. PHP, Twig, TypeScript, Python, Rust and Go get diagnostics from a real language server, and PHP also gets definition, references and hover. OpenCode v2 runs no language server of its own ([#38528](https://github.com/anomalyco/opencode/issues/38528)), so the plugin starts one for you and answers from it.

This project is not built by the OpenCode team and is not affiliated with it in any way.

Only OpenCode v2 is supported. OpenCode v1 is not.

```
php_diagnostics   templates/Admin/Page/_treeWithButtons.html.twig
templates/Admin/Page/_treeWithButtons.html.twig:5:21 error [symfony]: Route "app_page" requires parameter "slug".

php_definition   src/Fixture/PageFixture.php:29:12
/path/to/project/src/Entity/Page.php:48:7
```

## Install

```bash
opencode plugin add @vasilvestre/opencode-lsp
```

```jsonc
{
  "plugins": ["@vasilvestre/opencode-lsp"]
}
```

Requires OpenCode 2. The plugin's one dependency is
`@vasilvestre/opencode-plugin-kit`, installed by npm. The PHP tools also need
`intelephense`, or `symfony-lsp` in a Symfony project; each other language needs
its own server, listed under [Other languages](#other-languages).

```bash
npm install -g intelephense
```

## Tools

| Tool | Server | Answers |
| --- | --- | --- |
| `php_diagnostics` | Symfony Language Tools, else intelephense | Errors and warnings for one PHP or Twig file |
| `php_definition` | intelephense | Where the symbol at this position is declared |
| `php_references` | intelephense | Every use of the symbol across the project |
| `php_hover` | intelephense | Signature and docblock of the symbol |
| `lsp_diagnostics` | pyright, rust-analyzer, gopls, typescript-language-server | Errors and warnings for one TypeScript, Python, Rust or Go file |

The four PHP tools are present only when the project holds PHP: a `composer.json`,
a `.symfony-lsp.json`, or a PHP or Twig file in the first four directory levels.
Without PHP they would cost about 500 tokens in every request. They appear during
a session as soon as a tool call names a PHP or Twig file, or runs `composer`.
Set `"php": true` in the plugin options to keep them always, or `false` to drop them.

## Other languages

OpenCode v2 ships no language server, so `lsp_diagnostics` starts one itself:

| Language | Server | Project file |
| --- | --- | --- |
| Python | `pyright-langserver --stdio` | `pyproject.toml`, `setup.py`, `setup.cfg`, `requirements.txt` |
| Rust | `rust-analyzer` | `Cargo.toml` |
| Go | `gopls` | `go.mod` |
| TypeScript | `typescript-language-server --stdio` | `tsconfig.json`, `jsconfig.json`, `package.json` |

TypeScript covers `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` and
`.cjs`. Each extension gets the LSP language id the server expects, so a
`.tsx` file is not treated as plain TypeScript.

The server indexes the whole project, so the file that marks the project root
also decides which files the server sees. Add another language with a plugin
option; the defaults stay:

```jsonc
{ "plugins": [["/path/to/opencode-lsp", {
  "servers": { "java": { "command": ["jdtls"], "extensions": [".java"], "markers": ["pom.xml"] } }
}]] }
```

`lsp_diagnostics` takes 15 seconds by default. A cold rust-analyzer needs about
20, so a first call may answer "has not answered yet (starting or indexing)":
call it again, the server stays warm. Pass `timeoutMs` to wait longer in one go.

## Symfony projects

`php_diagnostics` switches to `symfony-lsp` when the project root holds a
`.symfony-lsp.json` file. That server reads routes, services and Twig at
runtime, so it reports what intelephense cannot see: a missing route
parameter, a template that does not exist, a deprecated config key.

It boots your application, so the file says how:

```json
{
  "version": 1,
  "phpCommand": ["docker", "compose", "exec", "-T", "php", "php"],
  "containerProjectRoot": "/app"
}
```

Rules that bite:

- `docker compose exec` needs `-T`, or it allocates a tty and the bridge hangs.
- A symlink pointing outside the project breaks discovery. Add it to
  `excludePaths`, for example `[".codegraph"]`.
- `symfony-lsp` must be 0.21 or newer: older builds ignore `.symfony-lsp.json`
  and run the host `php`.
- The first call per project costs about 6 seconds, because the app boots and
  the Twig index is built. The process stays alive afterwards, so every later
  call answers from memory.

`php_diagnostics` waits up to 30 seconds for the runtime index. Set
`symfonyTimeoutMs` in the plugin options to change that limit. When the index
does not arrive, or when `symfony-lsp` prints `project bridge failed` on
stderr, the tool throws an error with the end of the server's stderr, so a
stopped container is reported at once.

## Logging

Tool calls write nothing by default. Turn logging on with the `log` plugin
option or the `OPENCODE_PLUGIN_LOG` environment variable. Set it to `true` or
`1` to write to `~/.local/share/opencode/plugin-metrics.jsonl`, or set a path to
write somewhere else. An empty value turns logging off.

```jsonc
{ "plugins": [["/path/to/opencode-lsp", { "log": true }]] }
```

The plugin appends one JSON line per tool call:

```json
{"ts":"2026-12-15T10:00:00.000Z","plugin":"opencode-lsp","event":"call","tool":"php_diagnostics","server":"intelephense","ok":true,"durationMs":42,"branch":"default","error":null}
```

`branch` is `symfony`, `default` or `none`. `error` is a short message or
`null`. Logging errors never break a tool call.

## Known limits

- The Symfony server answers diagnostics only. Definition, references and hover
  come from intelephense, which does not read Twig.
- The container named in `phpCommand` must be running before the first call.
- One server process per project root, held for the life of the session.
- PHP 8.5 deprecation notices from an older Symfony print on every boot. They
  do not stop the index.

## Test

```bash
npm test
```

The unit tests use a fake language server, so they need no PHP install.
`integration.test.mjs` runs the real `typescript-language-server` through
`lsp_diagnostics`. Run `npm install` first: the TypeScript server is a dev
dependency, so CI runs the test instead of skipping it. The test still skips
when the binary is not on `PATH`.

## License

MIT. See `LICENSE`.
