/**
 * Which usage endpoints does a gateway *key* actually reach?
 *
 * The reference console (观测/用量/概览, /请求, /上下文) is served to a signed-in
 * admin session. A key held to a budget may be refused those routes — earlier a
 * plain `/magpie/usage` answered 403 — so before promising any of that data the
 * reachable surface has to be measured rather than assumed.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'

const HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const settings = JSON.parse(await readFile(join(HOME, 'storages', 'magpie', 'settings.json'), 'utf8'))
const gateway = (settings.gateways || []).find(row => String(row.apiKey || '') !== '')
if (gateway === undefined) {
  console.log('没有已配置密钥的网关')
  process.exit(0)
}
const raw = String(gateway.baseUrl || '').replace(/\/+$/, '')
const base = /\/v1$/.test(raw) ? raw : raw + '/v1'
const origin = raw.replace(/\/v1$/, '')

const paths = [
  '/magpie/me',
  '/magpie/limit',
  '/magpie/quotas',
  '/magpie/usage',
  '/magpie/usage/overview',
  '/magpie/usage/requests',
  '/magpie/usage/tokens',
  '/magpie/usage/sessions',
  '/magpie/usage/context',
  '/magpie/usage/summary',
  '/magpie/usage/models',
  '/magpie/usage/agents',
  '/magpie/usage/heatmap',
  '/magpie/usage/series',
  '/magpie/usage/hourly',
  '/magpie/stats',
]

/** Keys of a JSON value, one level deep, to show what a route actually returns. */
function shape(value, depth = 0) {
  if (value === null || value === undefined) return String(value)
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    return `[${value.length}× ${typeof value[0] === 'object' && value[0] !== null ? '{' + Object.keys(value[0]).slice(0, 10).join(',') + '}' : typeof value[0]}]`
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value)
    if (depth >= 1) return '{' + keys.slice(0, 8).join(',') + '}'
    return '{' + keys.map(k => `${k}: ${shape(value[k], depth + 1)}`).slice(0, 8).join(', ') + '}'
  }
  return typeof value
}

for (const path of paths) {
  let line = path.padEnd(26)
  try {
    const response = await fetch(base + path + (path.endsWith('requests') ? '?limit=1' : ''), {
      headers: { authorization: `Bearer ${gateway.apiKey}`, accept: 'application/json' },
    })
    const text = await response.text()
    line += `${String(response.status).padEnd(4)} `
    if (response.ok) {
      try {
        line += shape(JSON.parse(text)).slice(0, 220)
      } catch {
        line += 'not json: ' + text.slice(0, 60)
      }
    } else {
      line += text.slice(0, 90).replace(/\s+/g, ' ')
    }
  } catch (error) {
    line += 'ERR ' + error.message.slice(0, 60)
  }
  console.log(line)
}

// The same key against the admin-session API, in case usage lives there.
console.log('\n=== 管理会话视角（带 ?k= 的地址） ===')
const adminUrl = String(gateway.adminUrl || '')
const key = /[?&]k=([^&]+)/.exec(adminUrl)?.[1]
if (key === undefined) {
  console.log('管理界面 URL 里没有 k 参数，无法测试')
} else {
  for (const path of ['/api/usage/overview', '/api/usage/requests', '/api/overview', '/api/stats']) {
    let line = path.padEnd(26)
    try {
      const response = await fetch(`${origin}${path}?k=${key}`, { headers: { accept: 'application/json' } })
      const text = await response.text()
      line += `${String(response.status).padEnd(4)} ` + (response.ok ? text.slice(0, 180) : text.slice(0, 90))
    } catch (error) {
      line += 'ERR ' + error.message.slice(0, 50)
    }
    console.log(line)
  }
}