import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { disposeAll } from './client.js'
import plugin from './index.js'

// One server process stays alive per project root, so the test run never
// exits without this.
after(() => disposeAll())

const probe = spawnSync('typescript-language-server', ['--version'], { encoding: 'utf8' })
const skip =
  probe.error || probe.status !== 0 ? 'typescript-language-server is not installed' : false

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'ts-lsp-'))
  // typescript-language-server resolves typescript from the workspace, not
  // from its own node_modules, so link the devDependency into the temp project.
  const typescript = dirname(fileURLToPath(import.meta.resolve('typescript/package.json')))
  mkdirSync(join(dir, 'node_modules'), { recursive: true })
  symlinkSync(typescript, join(dir, 'node_modules', 'typescript'), 'dir')
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'ts-lsp-test', private: true }))
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ['index.ts'] }),
  )
  writeFileSync(join(dir, 'index.ts'), 'const count: number = "not a number"\nexport { count }\n')
  return dir
}

test(
  'lsp_diagnostics reports a TypeScript error from the real server',
  { skip, timeout: 35000 },
  async () => {
    const dir = project()
    const added = []
    const ctx = {
      options: { timeoutMs: 20000 },
      directory: dir,
      tool: { transform: async (fn) => fn({ add: (tool) => added.push(tool) }) },
    }
    try {
      await plugin.setup(ctx)
      const tool = added.find((item) => (item.options?.namespace ? `${item.options.namespace}_${item.name}` : item.name) === 'lsp_diagnostics')
      let output = ''
      // A cold tsserver can publish an empty syntax pass before the semantic
      // error; a second call sees the loaded project.
      for (let attempt = 0; attempt < 3 && !/not assignable|TS2322/.test(output); attempt += 1) {
        const result = await tool.execute({ file: 'index.ts', timeoutMs: 10000 })
        assert.equal(result.content, result.output)
        output = result.output
      }
      assert.match(output, /not assignable|TS2322/)
    } finally {
      disposeAll()
      // dispose() kills the child on a 300 ms timer; wait for it to fire.
      await new Promise((resolve) => setTimeout(resolve, 400))
      rmSync(dir, { recursive: true, force: true })
    }
  },
)
