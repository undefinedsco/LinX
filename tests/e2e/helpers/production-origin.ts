import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { tmpdir } from 'node:os'
import path from 'node:path'

export const PRODUCTION_ORIGIN = 'https://linx.undefineds.cn'
/** Fixed because Chrome's resolver rules are set before the server starts. */
const PORT = 38443

/** Sends the production address to this machine, and lets nothing reach the real services. */
export const PRODUCTION_ORIGIN_ARGS = [
  `--host-resolver-rules=MAP linx.undefineds.cn:443 127.0.0.1:${PORT}, MAP *.undefineds.cn ~NOTFOUND, MAP *.undefineds.co ~NOTFOUND`,
]

/**
 * Serves the LinX under test at its production address. xpod treats LinX as a
 * first-party client only there, with the client ID that belongs to that address.
 */
export async function serveAtProductionOrigin(target: string): Promise<{ stop: () => Promise<void> }> {
  const dir = mkdtempSync(path.join(tmpdir(), 'linx-e2e-tls-'))
  const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')]
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=linx.undefineds.cn', '-keyout', key, '-out', cert], { stdio: 'ignore' })
  const tls = { key: readFileSync(key), cert: readFileSync(cert) }
  rmSync(dir, { recursive: true, force: true })

  const { hostname, port, host } = new URL(target)
  const server = https.createServer(tls, (request, response) => {
    const upstream = http.request(
      { hostname, port, path: request.url, method: request.method, headers: { ...request.headers, host } },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers)
        answer.pipe(response)
      },
    )
    upstream.on('error', () => response.destroy())
    request.pipe(upstream)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(PORT, '127.0.0.1', () => resolve())
  })
  return {
    stop: () => new Promise((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
}
