import { listJobs, getJobLogs, stopJob, probeBackend } from './backend.js'
import { errorMessage, validateJobId } from './io.js'

export const PANEL_API_PATH = '/api/dsh-persistent-jobs'

function json(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(body)
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 16384) throw new Error('Request body too large')
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/**
 * Host bridge for the shell.overlay panel. Read routes mirror
 * persistent_list / persistent_logs; stop requires an explicit
 * { confirm: true } body (the panel's two-step confirmation) and
 * only ever stops jobs from this plugin's own registry.
 */
export function registerPanelApi(ctx) {
  const mount = (scope) => {
    scope.effect(() =>
      scope.webServer.register({
        kind: 'prefix',
        path: PANEL_API_PATH,
        async handler(req, res) {
          try {
            // Cordis throws on accessing a service that was not
            // declared via inject, so this must be guarded even
            // though connection is injected below (fallback path
            // mounts on a bare ctx without inject).
            let rejection
            try {
              rejection = scope.connection?.requestRejection?.(req)
            } catch {
              rejection = undefined
            }
            if (typeof rejection === 'number') {
              return json(res, rejection, { error: 'rejected' })
            }
            const url = new URL(req.url, 'http://localhost')
            const rest = url.pathname.slice(PANEL_API_PATH.length)

            if (req.method === 'GET' && rest === '/jobs') {
              const limit = Number(url.searchParams.get('limit')) || 20
              const capabilities = await probeBackend(undefined)
                .catch((e) => ({
                  available: false, reason: errorMessage(e),
                }))
              try {
                const jobs = await listJobs(undefined, limit)
                return json(res, 200, { ...jobs, capabilities })
              } catch (error) {
                // Surface the real reason in the panel instead
                // of an opaque HTTP 500.
                return json(res, 200, {
                  total: 0, returned: 0, jobs: [],
                  capabilities, error: errorMessage(error),
                })
              }
            }

            const logsMatch = rest.match(/^\/jobs\/([^/]+)\/logs$/)
            if (req.method === 'GET' && logsMatch) {
              const id = validateJobId(decodeURIComponent(logsMatch[1]))
              const bytes = Number(url.searchParams.get('bytes')) || 16384
              return json(res, 200, await getJobLogs(id, bytes, undefined))
            }

            const stopMatch = rest.match(/^\/jobs\/([^/]+)\/stop$/)
            if (req.method === 'POST' && stopMatch) {
              const body = await readJsonBody(req)
              if (body.confirm !== true) {
                return json(res, 400, { error: 'confirm:true required' })
              }
              const id = validateJobId(decodeURIComponent(stopMatch[1]))
              return json(res, 200, await stopJob(id, undefined))
            }

            return json(res, 404, { error: 'not found' })
          } catch (error) {
            return json(res, 500, { error: errorMessage(error) })
          }
        },
      }),
    )
  }

  // webServer and connection are optional: CLI/headless profiles
  // have neither and must still mount the tools half. Both must
  // be declared here — accessing scope.connection without
  // injecting it throws ("cannot get property ... without inject").
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer', 'connection'], mount)
  } else {
    let hasWebServer = false
    try {
      hasWebServer = Boolean(ctx.webServer)
    } catch {
      hasWebServer = false
    }
    if (hasWebServer) mount(ctx)
  }
}
