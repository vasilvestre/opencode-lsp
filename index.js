// Registers four PHP tools backed by a real language server. OpenCode v2 runs
// no language server of its own (anomalyco/opencode#38528), so the plugin
// starts the server itself and answers from it.

import { existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { makeLogger } from '@vasilvestre/opencode-plugin-kit'
import { fileURLToPath } from 'node:url'
import { clientFor, formatDiagnostics, languageId } from './client.js'

// Symfony Language Tools reads routes, services and Twig at runtime, so it sees
// what intelephense cannot: a missing route parameter, a template that does not
// exist, a deprecated config key. The project declares how to boot itself in
// .symfony-lsp.json, which is also how a container is reached. A project
// without that file has not opted in, and booting it anyway would run an
// application the user never configured.
export function symfonyAvailable(root) {
  return typeof root === 'string' && existsSync(`${root}/.symfony-lsp.json`)
}

const twigOrPhp = (file) => (file.endsWith('.twig') ? 'twig' : 'php')

export function projectRoot(file, fallback) {
  let dir = dirname(resolve(file))
  for (;;) {
    if (existsSync(`${dir}/composer.json`) || existsSync(`${dir}/vendor/autoload.php`)) return dir
    const parent = dirname(dir)
    if (parent === dir) return fallback
    dir = parent
  }
}

const PHP_FILE = /\.(php|twig)$/i
const SCAN_DEPTH = 4
const SCAN_LIMIT = 3000

// Whether the project holds PHP. The four PHP tools cost about 500 tokens in
// every request, so a project without PHP does not get them. The scan is
// shallow and bounded. When it stops early the answer is yes: a tool too many
// costs less than a missing one.
export function hasPhp(root) {
  let seen = 0
  let level = [root]
  for (let depth = 0; depth < SCAN_DEPTH && level.length > 0; depth += 1) {
    const next = []
    for (const dir of level) {
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        seen += 1
        if (seen > SCAN_LIMIT) return true
        if (entry.name === 'composer.json' || entry.name === '.symfony-lsp.json') return true
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) next.push(join(dir, entry.name))
        } else if (PHP_FILE.test(entry.name)) return true
      }
    }
    level = next
  }
  return false
}

// A tool call that shows PHP has arrived in the session.
export function touchesPhp(input) {
  if (!input || typeof input !== 'object') return false
  const file = input.filePath ?? input.file_path ?? input.path
  if (typeof file === 'string' && (PHP_FILE.test(file) || file.endsWith('composer.json'))) return true
  if (typeof input.code === 'string' && /\.(php|twig)\b|\bcomposer\b/i.test(input.code)) return true
  return typeof input.command === 'string' && /\.(php|twig)\b|\bcomposer\b/i.test(input.command)
}

// Languages whose server was already installed when this was written. A user
// adds one with `{"servers": {"java": {...}}}`; the rest keep working.
export const DEFAULT_SERVERS = {
  python: {
    command: ['pyright-langserver', '--stdio'],
    extensions: ['.py'],
    markers: ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt'],
  },
  rust: { command: ['rust-analyzer'], extensions: ['.rs'], markers: ['Cargo.toml'] },
  go: { command: ['gopls'], extensions: ['.go'], markers: ['go.mod'] },
  typescript: {
    command: ['typescript-language-server', '--stdio'],
    extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
    markers: ['tsconfig.json', 'jsconfig.json', 'package.json'],
    refresh: 'change',
    languageIds: {
      '.ts': 'typescript',
      '.mts': 'typescript',
      '.cts': 'typescript',
      '.tsx': 'typescriptreact',
      '.js': 'javascript',
      '.mjs': 'javascript',
      '.cjs': 'javascript',
      '.jsx': 'javascriptreact',
    },
  },
}

export function serverFor(file, servers) {
  const extension = extname(file)
  for (const [language, server] of Object.entries(servers)) {
    if (server.extensions.includes(extension)) return { language, ...server }
  }
  return undefined
}

// The language id a server expects for a file. TypeScript tells TypeScript,
// JavaScript and their JSX variants apart by extension; other servers take
// the language name they are keyed by.
export function languageFor(server, file) {
  const extension = extname(file).toLowerCase()
  return server.languageIds?.[extension] ?? server.language ?? null
}

// The server indexes a project, not a file, so the root is the nearest
// directory holding the language's project file, or the repo root.
export function markerRoot(file, markers, fallback) {
  let dir = dirname(resolve(file))
  for (;;) {
    if (markers.some((marker) => existsSync(join(dir, marker)))) return dir
    const parent = dirname(dir)
    if (parent === dir) return fallback
    dir = parent
  }
}

export function checkSourceFile(file, base) {
  if (typeof file !== 'string' || file.length === 0) throw new Error('`file` must be a path')
  const path = resolve(base ?? process.cwd(), file)
  if (!existsSync(path)) throw new Error(`no such file: ${path}`)
  if (!statSync(path).isFile()) throw new Error(`not a file: ${path}`)
  return path
}

export function checkFile(file, base) {
  if (typeof file !== 'string' || file.length === 0) throw new Error('`file` must be a path')
  const path = resolve(base ?? process.cwd(), file)
  if (!existsSync(path)) throw new Error(`no such file: ${path}`)
  if (!statSync(path).isFile()) throw new Error(`not a file: ${path}`)
  if (!languageId(path)) throw new Error(`not a PHP file: ${path}`)
  return path
}

// Diagnostics accept Twig, because Symfony Language Tools reads it and
// intelephense cannot.
export function checkAnyFile(file, base) {
  if (typeof file !== 'string' || file.length === 0) throw new Error('`file` must be a path')
  const path = resolve(base ?? process.cwd(), file)
  if (!existsSync(path)) throw new Error(`no such file: ${path}`)
  if (!statSync(path).isFile()) throw new Error(`not a file: ${path}`)
  return path
}

export function formatLocations(result, label) {
  const list = Array.isArray(result) ? result : result ? [result] : []
  if (list.length === 0) return `no ${label}`
  return list
    .map((item) => {
      const file = fileURLToPath(item.uri)
      const line = item.range.start.line + 1
      const column = item.range.start.character + 1
      return `${file}:${line}:${column}`
    })
    .join('\n')
}

export function formatHover(result) {
  if (!result?.contents) return 'no hover information'
  const contents = result.contents
  if (typeof contents === 'string') return contents
  if (Array.isArray(contents)) {
    return contents.map((part) => (typeof part === 'string' ? part : part.value ?? '')).join('\n')
  }
  return contents.value ?? 'no hover information'
}

const POSITION_SCHEMA = {
  type: 'object',
  properties: {
    file: { type: 'string', description: 'PHP file, absolute or relative to the project' },
    line: { type: 'number', description: 'One-based line number' },
    column: { type: 'number', description: 'One-based column number' },
  },
  required: ['file', 'line', 'column'],
  additionalProperties: false,
}

// V2 rejects a result carrying an `output` key unless the tool declares what
// that output is. Every tool here answers with one block of text.
const TEXT_OUTPUT = { type: 'string' }

const FILE_SCHEMA = {
  type: 'object',
  properties: {
    file: { type: 'string', description: 'PHP file, absolute or relative to the project' },
  },
  required: ['file'],
  additionalProperties: false,
}

export const TOOLS = {
  php_diagnostics: {
    namespace: 'php',
    name: 'diagnostics',
    description:
      'Errors and warnings for one PHP or Twig file. In a Symfony project with a .symfony-lsp.json file, it also reports missing route parameters, missing templates and deprecated config keys. Use it before running a build or a test suite.',
    input: FILE_SCHEMA,
    output: TEXT_OUTPUT,
  },
  php_definition: {
    namespace: 'php',
    name: 'definition',
    description: 'Where the symbol at this position is declared.',
    input: POSITION_SCHEMA,
    output: TEXT_OUTPUT,
  },
  php_references: {
    namespace: 'php',
    name: 'references',
    description: 'Every place the symbol at this position is used across the project.',
    input: POSITION_SCHEMA,
    output: TEXT_OUTPUT,
  },
  php_hover: {
    namespace: 'php',
    name: 'hover',
    description: 'Signature and docblock of the symbol at this position.',
    input: POSITION_SCHEMA,
    output: TEXT_OUTPUT,
  },
  lsp_diagnostics: {
    namespace: 'lsp',
    name: 'diagnostics',
    description:
      'Errors and warnings for one TypeScript, Python, Rust or Go file, from that language server. Use it after an edit, before running a build or a test suite. PHP and Twig go to php_diagnostics.',
    input: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Source file, absolute or relative to the project' },
        timeoutMs: { type: 'number', description: 'How long to wait for the server, default 15000' },
      },
      required: ['file'],
      additionalProperties: false,
    },
    output: TEXT_OUTPUT,
  },
}

// Opt-in metrics: one JSON line per tool call. An absent or empty setting is a
// no-op, so the plugin writes nothing unless asked.
const shortError = (error) => String(error?.message ?? error).split('\n')[0].slice(0, 200)
// `content` is the visible result block; `output` stays for the declared schema.
const reply = (text) => ({ content: text, output: text })

export default {
  id: 'vasilvestre.opencode-lsp',

  async setup(ctx) {
    const options = ctx?.options ?? {}
    const command = options.command ?? ['intelephense', '--stdio']
    const timeoutMs = options.timeoutMs ?? 30000
    const symfonyTimeoutMs = options.symfonyTimeoutMs ?? 30000
    const fallback =
      ctx?.location?.directory ?? ctx?.location?.project?.directory ?? ctx?.directory ?? process.cwd()
    const servers = { ...DEFAULT_SERVERS, ...(options.servers ?? {}) }
    const log = makeLogger('opencode-lsp', options)

    // resolve() against the worktree, so a relative path from the agent lands
    // where the agent thinks it does.
    const target = (file) => checkFile(file, fallback)
    const client = (file) => clientFor({ root: projectRoot(file, fallback), command, timeoutMs })

    const handlers = {
      async php_diagnostics({ file }, meta) {
        const path = checkAnyFile(file, fallback)
        const root = projectRoot(path, fallback)
        const symfony = symfonyAvailable(root)
        if (!symfony && !languageId(path)) throw new Error(`not a PHP file: ${path}`)
        meta.branch = symfony ? 'symfony' : 'default'
        meta.server = symfony ? 'symfony-lsp' : command[0]
        const lsp = symfony
          ? clientFor({
              root,
              command: ['symfony-lsp'],
              timeoutMs: symfonyTimeoutMs,
              initializationOptions: { workspaceTrust: true },
              language: twigOrPhp,
            })
          : client(path)
        const uri = await lsp.open(path)
        if (symfony) {
          await lsp.waitForIndex(symfonyTimeoutMs)
          // The push that follows the index is the real answer; the earlier
          // empty one is cached, so read past it.
          const fresh = await lsp.waitForDiagnostics(uri, 15000, { fresh: true })
          if (fresh !== null) return reply(formatDiagnostics(fresh, path))
        }
        const diagnostics = await lsp.waitForDiagnostics(uri, timeoutMs)
        if (diagnostics === null) return reply(`${path}: no diagnostics arrived within ${timeoutMs}ms`)
        return reply(formatDiagnostics(diagnostics, path))
      },
      async php_definition(input, meta) {
        const path = target(input.file)
        meta.branch = 'default'
        meta.server = command[0]
        const lsp = client(path)
        const result = await lsp.request('textDocument/definition', await lsp.position(path, input.line, input.column))
        return reply(formatLocations(result, 'definition'))
      },
      async php_references(input, meta) {
        const path = target(input.file)
        meta.branch = 'default'
        meta.server = command[0]
        const lsp = client(path)
        const params = await lsp.position(path, input.line, input.column)
        const result = await lsp.request('textDocument/references', {
          ...params,
          context: { includeDeclaration: true },
        })
        return reply(formatLocations(result, 'references'))
      },
      async php_hover(input, meta) {
        const path = target(input.file)
        meta.branch = 'default'
        meta.server = command[0]
        const lsp = client(path)
        const result = await lsp.request('textDocument/hover', await lsp.position(path, input.line, input.column))
        return reply(formatHover(result))
      },
      async lsp_diagnostics({ file, timeoutMs: wait }, meta) {
        const path = checkSourceFile(file, fallback)
        const server = serverFor(path, servers)
        if (!server) throw new Error(`no language server configured for ${extname(path)}`)
        meta.branch = 'default'
        meta.server = server.command[0]
        // A cold rust-analyzer indexes for a minute; blocking the agent that
        // long costs more than asking it to call again.
        const deadline = wait ?? 15000
        const lsp = clientFor({
          root: markerRoot(path, [...server.markers, '.git'], fallback),
          command: server.command,
          timeoutMs,
          language: (opened) => languageFor(server, opened),
          refresh: server.refresh,
        })
        const diagnostics = await lsp.check(path, deadline)
        if (diagnostics === null)
          return reply(`${path}: ${server.command[0]} has not answered yet (starting or indexing). Call again in a few seconds.`)
        return reply(formatDiagnostics(diagnostics, path))
      },
    }

    // `php` option: true always adds the PHP tools, false never does. By default
    // they follow the project.
    let php = typeof options.php === 'boolean' ? options.php : hasPhp(fallback)
    if (!php && options.php !== false && typeof ctx.tool.hook === 'function') {
      await ctx.tool.hook('execute.after', async (event) => {
        // A throwing hook breaks the tool call. Never let it out.
        try {
          if (php || !touchesPhp(event?.input)) return
          php = true
          await ctx.tool.reload?.()
        } catch {
          // the tools stay as they were
        }
      })
    }

    await ctx.tool.transform((editor) => {
      for (const tool of Object.values(TOOLS)) {
        const fullName = `${tool.namespace}_${tool.name}`
        if (!php && fullName.startsWith('php_')) continue
        editor.add({
          ...tool,
          options: { namespace: tool.namespace },
          execute: async (input) => {
            const meta = { branch: 'none', server: 'none' }
            const started = Date.now()
            try {
              const result = await handlers[fullName](input ?? {}, meta)
              log('call', {
                tool: fullName,
                server: meta.server,
                ok: true,
                durationMs: Date.now() - started,
                branch: meta.branch,
                error: null,
              })
              return result
            } catch (error) {
              log('call', {
                tool: fullName,
                server: meta.server,
                ok: false,
                durationMs: Date.now() - started,
                branch: meta.branch,
                error: shortError(error),
              })
              throw error
            }
          },
        })
      }
    })
  },
}
