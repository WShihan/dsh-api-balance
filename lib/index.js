// api-balance — Host half (dsh composition plugin).
// Provides a same-origin JSON endpoint that reports the DeepSeek API account
// balance, resolved per request through the credentials service (the API key
// never leaves the host process).
//
// The upstream call uses the host's global `fetch` instead of shelling out to
// `curl`: it needs no shell executor, no sandbox policy, and no per-platform
// curl lookup, so it keeps working across dsh upgrades that reshape those
// services (dsh 0.2.x replaced `shell.run()` with `shell.execute()`), and the
// key is never placed in a child process's argv.

const BALANCE_URL = 'https://api.deepseek.com/user/balance'
const TIMEOUT_MS = 20000
const MAX_DETAIL = 300

function describeError(error) {
  if (error && typeof error === 'object') {
    const name = typeof error.name === 'string' ? error.name : ''
    const message = typeof error.message === 'string' ? error.message : String(error)
    if (name === 'TimeoutError') return `request timed out after ${TIMEOUT_MS}ms`
    if (name && message) return `${name}: ${message}`
    if (message) return message
  }
  return String(error)
}

async function fetchBalance(ctx) {
  const credentials = ctx.get('credentials')
  if (!credentials) return { ok: false, step: 'credentials', error: 'credentials service unavailable' }
  const cred = await credentials.resolve('DEEPSEEK_API_KEY')
  if (!cred) return { ok: false, step: 'credential', error: 'DEEPSEEK_API_KEY is not configured' }

  let response
  try {
    response = await fetch(BALANCE_URL, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${cred.value}`,
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (error) {
    return { ok: false, step: 'fetch', error: describeError(error) }
  }

  let text
  try {
    text = await response.text()
  } catch (error) {
    return { ok: false, step: 'body', error: describeError(error) }
  }

  if (!response.ok) {
    const detail = text.trim().slice(0, MAX_DETAIL)
    return {
      ok: false,
      step: 'http',
      error: `HTTP ${response.status}${detail ? ': ' + detail : ''}`,
    }
  }

  let data
  try {
    data = JSON.parse(text)
  } catch (error) {
    return { ok: false, step: 'parse', error: 'unparseable response: ' + text.trim().slice(0, MAX_DETAIL) }
  }

  const balances = Array.isArray(data.balance_infos)
    ? data.balance_infos.map((b) => ({
        currency: String(b.currency ?? ''),
        total: String(b.total_balance ?? ''),
        granted: String(b.granted_balance ?? ''),
        toppedUp: String(b.topped_up_balance ?? ''),
      }))
    : []
  return {
    ok: true,
    isAvailable: data.is_available === true,
    balances,
    fetchedAt: new Date().toISOString(),
  }
}

export default {
  name: 'api-balance',
  inject: ['webServer', 'credentials'],
  apply(ctx) {
    ctx.webServer.register({
      kind: 'exact',
      path: '/api/abal-balance',
      handler: async (req, res) => {
        let payload
        try {
          payload = await fetchBalance(ctx)
        } catch (err) {
          const message = err && err.message ? err.message : String(err)
          console.error('[api-balance] handler failed: ' + message)
          payload = { ok: false, step: 'throw', error: message }
        }
        const body = JSON.stringify(payload)
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(body)
      },
    })
  },
}
