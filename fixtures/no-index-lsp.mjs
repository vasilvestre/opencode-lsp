// A PHP server stand-in that never sends "Runtime index ready". With the
// `bridge` argument it prints the symfony-lsp bridge failure instead and never
// answers initialize, so the client can fail fast.
const mode = process.argv[2] ?? 'stuck'

if (mode === 'bridge') {
  process.stderr.write('[error] The project bridge failed with status 1.\n')
} else {
  process.stderr.write('[error] stuck before the runtime index\n')
}

const send = (message) => {
  const body = JSON.stringify(message)
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
}

let buffer = Buffer.alloc(0)

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk])
  for (;;) {
    const at = buffer.indexOf('\r\n\r\n')
    if (at < 0) return
    const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, at).toString())[1])
    if (buffer.length < at + 4 + length) return
    const message = JSON.parse(buffer.subarray(at + 4, at + 4 + length).toString())
    buffer = buffer.subarray(at + 4 + length)
    handle(message)
  }
})

function handle(message) {
  if (mode === 'bridge') return
  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: { capabilities: { textDocumentSync: 1 } } })
    return
  }
  if (message.method === 'textDocument/didOpen') {
    const uri = message.params.textDocument.uri
    send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri, diagnostics: [] } })
    return
  }
  if (message.id !== undefined && message.method) {
    send({ jsonrpc: '2.0', id: message.id, result: null })
  }
}
