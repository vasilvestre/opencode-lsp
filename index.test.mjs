import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// The client keeps a child process alive, so the test run never exits without
// this.
after(() => disposeAll())
import { fileURLToPath } from 'node:url'

import { PhpLsp, disposeAll, frame, readFrames, formatDiagnostics, languageId } from './client.js'
import plugin, {
  TOOLS,
  checkFile,
  checkSourceFile,
  formatHover,
  hasPhp,
  touchesPhp,
  formatLocations as locations,
  languageFor,
  markerRoot,
  projectRoot,
  serverFor,
  DEFAULT_SERVERS,
} from './index.js'

const here = fileURLToPath(new URL('.', import.meta.url))
const FAKE = join(here, 'fixtures', 'fake-lsp.mjs')
const NO_INDEX = join(here, 'fixtures', 'no-index-lsp.mjs')

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'php-lsp-'))
  writeFileSync(join(dir, 'composer.json'), '{}')
  writeFileSync(join(dir, 'Broken.php'), '<?php\nfinal class Broken {}\n')
  return dir
}

test('frame writes a Content-Length header then the body', () => {
  const out = frame({ jsonrpc: '2.0', id: 1, method: 'x' })
  assert.match(out, /^Content-Length: \d+\r\n\r\n\{/)
  const [, length, body] = /^Content-Length: (\d+)\r\n\r\n([\s\S]+)$/.exec(out)
  assert.equal(Number(length), Buffer.byteLength(body))
})

test('readFrames keeps a partial frame until the rest arrives', () => {
  const state = { buffer: Buffer.alloc(0) }
  const whole = frame({ id: 1, result: 'ok' })
  const cut = whole.length - 6
  assert.deepEqual(readFrames(state, Buffer.from(whole.slice(0, cut))), [])
  assert.deepEqual(readFrames(state, Buffer.from(whole.slice(cut))), [{ id: 1, result: 'ok' }])
})

test('readFrames returns two messages sent in one chunk', () => {
  const state = { buffer: Buffer.alloc(0) }
  const chunk = Buffer.from(frame({ id: 1 }) + frame({ id: 2 }))
  assert.deepEqual(readFrames(state, chunk), [{ id: 1 }, { id: 2 }])
})

test('readFrames survives a frame with no length', () => {
  const state = { buffer: Buffer.alloc(0) }
  const out = readFrames(state, Buffer.from('X-Nope: 1\r\n\r\n' + frame({ id: 3 })))
  assert.deepEqual(out, [{ id: 3 }])
})

test('languageId knows PHP and nothing else', () => {
  assert.equal(languageId('/a/B.php'), 'php')
  assert.equal(languageId('/a/B.PHP'), 'php')
  assert.equal(languageId('/a/B.twig'), null)
  assert.equal(languageId('/a/Makefile'), null)
})

test('formatDiagnostics says when a file is clean', () => {
  assert.equal(formatDiagnostics([], '/a/B.php'), '/a/B.php: no diagnostics')
})

test('formatDiagnostics prints one line per problem', () => {
  const text = formatDiagnostics(
    [
      {
        range: { start: { line: 4, character: 2 } },
        severity: 1,
        source: 'intelephense',
        message: 'Undefined function',
      },
    ],
    '/a/B.php',
  )
  assert.equal(text, '/a/B.php:5:3 error [intelephense]: Undefined function')
})

test('formatHover reads the markdown form', () => {
  assert.equal(formatHover({ contents: { kind: 'markdown', value: 'sig' } }), 'sig')
  assert.equal(formatHover(null), 'no hover information')
})

test('formatLocations prints path:line:column', () => {
  const result = [{ uri: 'file:///a/B.php', range: { start: { line: 2, character: 6 } } }]
  assert.equal(locations(result), '/a/B.php:3:7')
  assert.equal(locations([], 'definition'), 'no definition')
})

test('projectRoot walks up to the nearest composer.json', () => {
  const dir = project()
  try {
    const deep = join(dir, 'src', 'Domain')
    writeFileSync(join(dir, 'x.php'), '')
    assert.equal(projectRoot(join(deep, 'x.php'), '/fallback'), dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('checkFile rejects a missing file and a non-PHP file', () => {
  const dir = project()
  try {
    writeFileSync(join(dir, 'notes.twig'), '')
    assert.throws(() => checkFile(join(dir, 'nope.php')), /no such file/)
    assert.throws(() => checkFile(join(dir, 'notes.twig')), /not a PHP file/)
    assert.equal(checkFile(join(dir, 'Broken.php')), resolve(dir, 'Broken.php'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the client answers a server request instead of hanging', async () => {
  const dir = project()
  const client = new PhpLsp({ command: [process.execPath, FAKE], root: dir, timeoutMs: 5000 })
  try {
    await client.initialize()
    const uri = await client.open(join(dir, 'Broken.php'))
    const diagnostics = await client.waitForDiagnostics(uri, 5000)
    assert.equal(diagnostics.length, 1)
    assert.match(formatDiagnostics(diagnostics, 'x.php'), /Cannot return string/)
  } finally {
    await client.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('definition, references and hover come back through the client', async () => {
  const dir = project()
  const client = new PhpLsp({ command: [process.execPath, FAKE], root: dir, timeoutMs: 5000 })
  try {
    const params = await client.position(join(dir, 'Broken.php'), 21, 10)
    const definition = await client.request('textDocument/definition', params)
    assert.equal(definition.length, 1)
    assert.equal(definition[0].range.start.line, 20)

    const references = await client.request('textDocument/references', params)
    assert.equal(references.length, 2)

    const hover = await client.request('textDocument/hover', params)
    assert.match(formatHover(hover), /setCreatedBy/)
  } finally {
    await client.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('waitForIndex resolves when the runtime index ends', async () => {
  const lsp = new PhpLsp({ root: '/tmp' })
  const waiting = lsp.waitForIndex(5000)
  lsp.handle({ method: '$/progress', params: { value: { message: 'Runtime index ready' } } })
  await waiting
  assert.equal(lsp.indexed, true)
})

test('a fresh wait reads past the cached empty push', async () => {
  const lsp = new PhpLsp({ root: '/tmp' })
  const uri = 'file:///tmp/a.twig'
  lsp.handle({ method: 'textDocument/publishDiagnostics', params: { uri, diagnostics: [] } })
  const waiting = lsp.waitForDiagnostics(uri, 1000, { fresh: true })
  lsp.handle({ method: 'textDocument/publishDiagnostics', params: { uri, diagnostics: [{ message: 'boom' }] } })
  const value = await waiting
  assert.equal(value.length, 1)
})

test('a request to a dead server fails instead of hanging', async () => {
  const dir = project()
  const client = new PhpLsp({ command: [process.execPath, '-e', 'process.exit(1)'], root: dir, timeoutMs: 2000 })
  try {
    await assert.rejects(() => client.initialize(), /exited|timed out/)
  } finally {
    await client.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

const toolName = (t) => (t.options?.namespace ? `${t.options.namespace}_${t.name}` : t.name)

test('setup registers the four tools on the tool draft', async () => {
  const dir = project()
  const added = []
  const ctx = {
    options: { command: [process.execPath, FAKE] },
    directory: dir,
    tool: {
      transform: async (fn) => fn({ add: (tool) => added.push(tool) }),
    },
  }
  try {
    await plugin.setup(ctx)
    assert.deepEqual(added.map(toolName).sort(), Object.keys(TOOLS).sort())
    for (const tool of added) {
      assert.ok(tool.options.namespace)
      assert.notEqual(tool.options.codemode, false)
      assert.ok(tool.input.properties.file)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a project without PHP gets no PHP tool until PHP shows up', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'no-php-'))
  mkdirSync(join(dir, 'node_modules', 'x'), { recursive: true })
  writeFileSync(join(dir, 'node_modules', 'x', 'a.php'), '')
  writeFileSync(join(dir, 'package.json'), '{}')
  const start = async (options = {}) => {
    const state = { names: [], reloads: 0 }
    const run = (fn) => {
      state.names = []
      fn({ add: (tool) => state.names.push(toolName(tool)) })
    }
    await plugin.setup({
      options,
      directory: dir,
      tool: {
        transform: async (fn) => { state.build = fn; run(fn) },
        reload: async () => { state.reloads += 1; run(state.build) },
        hook: async (_name, fn) => { state.after = fn },
      },
    })
    return state
  }
  try {
    const auto = await start()
    assert.deepEqual(auto.names, ['lsp_diagnostics'])
    await auto.after({ input: { path: 'src/a.js' } })
    await auto.after(undefined)
    assert.equal(auto.reloads, 0)
    await auto.after({ input: { path: 'src/A.php' } })
    await auto.after({ input: { path: 'src/B.php' } })
    assert.equal(auto.reloads, 1)
    assert.equal(auto.names.length, 5)
    assert.equal((await start({ php: true })).names.length, 5)
    const never = await start({ php: false })
    assert.deepEqual(never.names, ['lsp_diagnostics'])
    assert.equal(never.after, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('hasPhp reads a nested project and says yes when it cannot finish', () => {
  const dir = mkdtempSync(join(tmpdir(), 'php-scan-'))
  try {
    assert.equal(hasPhp(dir), false)
    assert.equal(hasPhp(join(dir, 'missing')), false)
    mkdirSync(join(dir, 'apps', 'api', 'src'), { recursive: true })
    writeFileSync(join(dir, 'apps', 'api', 'src', 'A.php'), '')
    assert.equal(hasPhp(dir), true)
    const big = join(dir, 'apps', 'big')
    mkdirSync(big)
    for (let i = 0; i < 3001; i += 1) writeFileSync(join(big, `${i}.txt`), '')
    assert.equal(hasPhp(big), true)
    assert.equal(touchesPhp({ command: 'composer require x/y' }), true)
    assert.equal(touchesPhp({ code: 'await tools.read({ file: "src/a.php" })' }), true)
    assert.equal(touchesPhp({ command: 'npm test' }), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('waitForIndex rejects with the stderr tail when the index never arrives', async () => {
  const dir = project()
  const lsp = new PhpLsp({ command: [process.execPath, NO_INDEX], root: dir, timeoutMs: 5000 })
  try {
    await lsp.initialize()
    const started = Date.now()
    await assert.rejects(
      () => lsp.waitForIndex(300),
      /did not finish indexing.*stuck before the runtime index/s,
    )
    assert.ok(Date.now() - started < 3000)
  } finally {
    await lsp.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a project bridge failure on stderr fails before the timeout', async () => {
  const dir = project()
  const lsp = new PhpLsp({ command: [process.execPath, NO_INDEX, 'bridge'], root: dir, timeoutMs: 5000 })
  const started = Date.now()
  try {
    await assert.rejects(() => lsp.initialize(), /project bridge failed/)
    assert.ok(Date.now() - started < 2000)
  } finally {
    await lsp.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a relative path resolves against ctx.location.directory', async () => {
  const dir = project()
  const added = []
  const ctx = {
    options: { command: [process.execPath, FAKE], timeoutMs: 5000 },
    location: { directory: dir },
    tool: { transform: async (fn) => fn({ add: (tool) => added.push(tool) }) },
  }
  try {
    await plugin.setup(ctx)
    const tool = added.find((t) => toolName(t) === 'php_diagnostics')
    const { output } = await tool.execute({ file: 'Broken.php' })
    assert.match(output, /:5:3 error \[phpstan\]/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the log option writes one JSON line per tool call', async () => {
  const dir = project()
  const logFile = join(dir, 'metrics.jsonl')
  const added = []
  const ctx = {
    options: { command: [process.execPath, FAKE], timeoutMs: 5000, log: logFile },
    directory: dir,
    tool: { transform: async (fn) => fn({ add: (tool) => added.push(tool) }) },
  }
  try {
    await plugin.setup(ctx)
    const tool = added.find((t) => toolName(t) === 'php_diagnostics')
    await tool.execute({ file: 'Broken.php' })
    const lines = readFileSync(logFile, 'utf8').trim().split('\n')
    assert.equal(lines.length, 1)
    const entry = JSON.parse(lines[0])
    assert.equal(entry.plugin, 'opencode-lsp')
    assert.equal(entry.event, 'call')
    assert.equal(entry.tool, 'php_diagnostics')
    assert.equal(entry.ok, true)
    assert.equal(entry.branch, 'default')
    assert.equal(entry.server, process.execPath)
    assert.equal(entry.error, null)
    assert.ok(entry.durationMs >= 0)
    assert.ok(entry.ts)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the registered diagnostics tool returns the server errors', async () => {
  const dir = project()
  const added = []
  const ctx = {
    options: { command: [process.execPath, FAKE], timeoutMs: 5000 },
    directory: dir,
    tool: { transform: async (fn) => fn({ add: (tool) => added.push(tool) }) },
  }
  try {
    await plugin.setup(ctx)
    const tool = added.find((t) => toolName(t) === 'php_diagnostics')
    const { output } = await tool.execute({ file: 'Broken.php' })
    assert.match(output, /:5:3 error \[phpstan\]/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('every successful tool returns a visible content block and output', async () => {
  const dir = project()
  const added = []
  writeFileSync(join(dir, 'app.py'), 'x: int = "bad"\n')
  const ctx = {
    options: {
      command: [process.execPath, FAKE],
      timeoutMs: 5000,
      servers: {
        python: { command: [process.execPath, FAKE], extensions: ['.py'], markers: ['pyproject.toml'] },
      },
    },
    directory: dir,
    tool: { transform: async (fn) => fn({ add: (tool) => added.push(tool) }) },
  }
  try {
    await plugin.setup(ctx)
    const calls = [
      ['php_diagnostics', { file: 'Broken.php' }],
      ['php_definition', { file: 'Broken.php', line: 21, column: 10 }],
      ['php_references', { file: 'Broken.php', line: 21, column: 10 }],
      ['php_hover', { file: 'Broken.php', line: 21, column: 10 }],
      ['lsp_diagnostics', { file: 'app.py' }],
    ]
    for (const [name, input] of calls) {
      const tool = added.find((t) => toolName(t) === name)
      const result = await tool.execute(input)
      assert.equal(typeof result.content, 'string', name)
      assert.ok(result.content.length > 0, name)
      assert.equal(result.content, result.output, name)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a bad call throws a readable error', async () => {
  const dir = project()
  const added = []
  const ctx = {
    options: { command: [process.execPath, FAKE], timeoutMs: 5000 },
    directory: dir,
    tool: { transform: async (fn) => fn({ add: (tool) => added.push(tool) }) },
  }
  try {
    await plugin.setup(ctx)
    const tool = added.find((t) => toolName(t) === 'php_diagnostics')
    await assert.rejects(() => tool.execute({ file: 'missing.php' }), /no such file/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('serverFor maps an extension to its language and server', () => {
  assert.equal(serverFor('a/b/app.py', DEFAULT_SERVERS).language, 'python')
  assert.equal(serverFor('main.rs', DEFAULT_SERVERS).command[0], 'rust-analyzer')
  assert.equal(serverFor('main.go', DEFAULT_SERVERS).language, 'go')
  assert.equal(serverFor('page.ts', DEFAULT_SERVERS).language, 'typescript')
  assert.equal(serverFor('page.tsx', DEFAULT_SERVERS).command[0], 'typescript-language-server')
  assert.equal(serverFor('Main.java', DEFAULT_SERVERS), undefined)
})

test('languageFor maps file extensions to LSP language ids', () => {
  const ts = serverFor('app.ts', DEFAULT_SERVERS)
  assert.equal(languageFor(ts, 'src/app.ts'), 'typescript')
  assert.equal(languageFor(ts, 'src/app.mts'), 'typescript')
  assert.equal(languageFor(ts, 'src/app.cts'), 'typescript')
  assert.equal(languageFor(ts, 'src/app.tsx'), 'typescriptreact')
  assert.equal(languageFor(ts, 'src/app.js'), 'javascript')
  assert.equal(languageFor(ts, 'src/app.mjs'), 'javascript')
  assert.equal(languageFor(ts, 'src/app.cjs'), 'javascript')
  assert.equal(languageFor(ts, 'src/app.jsx'), 'javascriptreact')
  assert.equal(languageFor(serverFor('app.py', DEFAULT_SERVERS), 'app.py'), 'python')
  assert.equal(languageFor(serverFor('main.rs', DEFAULT_SERVERS), 'main.rs'), 'rust')
  assert.equal(languageFor(serverFor('main.go', DEFAULT_SERVERS), 'main.go'), 'go')
  assert.equal(languageFor({ language: 'java' }, 'Main.java'), 'java')
})

test('markerRoot walks up to the project file, then falls back', () => {
  const dir = mkdtempSync(join(tmpdir(), 'marker-'))
  const deep = join(dir, 'src', 'pkg')
  mkdirSync(deep, { recursive: true })
  writeFileSync(join(dir, 'pyproject.toml'), '')
  const file = join(deep, 'app.py')
  writeFileSync(file, 'x = 1\n')
  assert.equal(markerRoot(file, ['pyproject.toml'], '/nowhere'), dir)
  assert.equal(markerRoot(file, ['Cargo.toml'], '/nowhere'), '/nowhere')
  rmSync(dir, { recursive: true, force: true })
})

test('markerRoot finds tsconfig.json and package.json for TypeScript', () => {
  const dir = mkdtempSync(join(tmpdir(), 'marker-ts-'))
  const deep = join(dir, 'src')
  mkdirSync(deep, { recursive: true })
  const file = join(deep, 'app.ts')
  writeFileSync(file, 'export const n = 1\n')
  try {
    writeFileSync(join(dir, 'tsconfig.json'), '{}')
    assert.equal(markerRoot(file, DEFAULT_SERVERS.typescript.markers, '/nowhere'), dir)
    rmSync(join(dir, 'tsconfig.json'))
    writeFileSync(join(dir, 'package.json'), '{}')
    assert.equal(markerRoot(file, DEFAULT_SERVERS.typescript.markers, '/nowhere'), dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('checkSourceFile accepts a non-PHP file and rejects a missing one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'src-'))
  const file = join(dir, 'app.py')
  writeFileSync(file, 'x = 1\n')
  assert.equal(checkSourceFile('app.py', dir), file)
  assert.throws(() => checkSourceFile('missing.py', dir), /no such file/)
  rmSync(dir, { recursive: true, force: true })
})
