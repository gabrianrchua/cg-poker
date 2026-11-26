import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const host = '127.0.0.1'
const directory = mkdtempSync(join(tmpdir(), 'cg-poker-https-'))
const keyPath = join(directory, 'key.pem')
const certPath = join(directory, 'cert.pem')
let tls
try {
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', keyPath, '-out', certPath,
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  tls = { key: readFileSync(keyPath), cert: readFileSync(certPath) }
} finally {
  rmSync(directory, { recursive: true, force: true })
}

function forward(incoming) {
  return request({
    hostname: host,
    port: 3001,
    path: incoming.url,
    method: incoming.method,
    headers: incoming.headers,
  })
}

const proxy = createServer(tls, (incoming, outgoing) => {
  const upstream = forward(incoming)
  upstream.on('response', (response) => {
    outgoing.writeHead(response.statusCode, response.headers)
    response.pipe(outgoing)
  })
  upstream.on('error', () => {
    if (outgoing.headersSent) outgoing.destroy()
    else outgoing.writeHead(502).end()
  })
  outgoing.on('close', () => {
    if (!outgoing.writableFinished) upstream.destroy()
  })
  incoming.pipe(upstream)
})

proxy.on('upgrade', (incoming, browser, firstBrowserBytes) => {
  const upstream = forward(incoming)
  upstream.on('upgrade', (response, backend, firstBackendBytes) => {
    const headers = []
    for (let index = 0; index < response.rawHeaders.length; index += 2) {
      headers.push(`${response.rawHeaders[index]}: ${response.rawHeaders[index + 1]}`)
    }
    backend.on('error', () => browser.destroy())
    browser.write([`HTTP/1.1 ${response.statusCode} ${response.statusMessage}`, ...headers, '', ''].join('\r\n'))
    if (firstBackendBytes.length) browser.write(firstBackendBytes)
    if (firstBrowserBytes.length) backend.write(firstBrowserBytes)
    browser.pipe(backend).pipe(browser)
  })
  upstream.on('response', (response) => {
    response.resume()
    browser.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
  })
  upstream.on('error', () => browser.destroy())
  browser.on('error', () => upstream.destroy())
  browser.on('close', () => upstream.destroy())
  upstream.end()
})

proxy.listen(3443, host)
