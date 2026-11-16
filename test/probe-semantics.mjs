/**
 * What does a quota window's `remaining` actually mean?
 *
 * The rendered cards show pairs like `500 / 500 · 剩余 80%` and
 * `1566.13 / 2407 · 剩余 97%`, which cannot both be right if `used`/`limit` and
 * a remaining percentage describe the same window. This prints the raw fields
 * for several windows so the semantics can be read off the gateway instead of
 * guessed.
 */
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { homedir } from 'node:os'

const HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const settings = JSON.parse(await readFile(join(HOME, 'storages', 'magpie', 'settings.json'), 'utf8'))
const gateway = (settings.gateways || []).find(row => String(row.apiKey || '') !== '')
if (gateway === undefined) {
  console.log('没有已配置密钥的网关')
  process.exit(0)
}
const base = String(gateway.baseUrl || '').replace(/\/+$/, '').replace(/\/v1$/, '')
const response = await fetch(`${base}/magpie/quotas`, { headers: { authorization: `Bearer ${gateway.apiKey}` } })
const payload = await response.json()

const rows = []
for (const entry of payload.data || []) {
  for (const window of entry.windows || []) {
    rows.push({
      provider: entry.provider,
      user: String(entry.user || '').slice(0, 14),
      name: window.name,
      used: window.used,
      limit: window.limit,
      remaining: window.remaining,
      display: window.display,
      unit: window.unit,
      holdsWhy: window.holdsWhy,
    })
  }
}

console.log('windows:', rows.length)
console.log('\n=== 有 limit 且 used>0 的样本（看 remaining 是百分比还是数量） ===')
for (const row of rows.filter(r => Number(r.limit) > 0 && Number(r.used) > 0).slice(0, 8)) {
  const asAmount = Number(r.limit) - Number(r.used)
  const fitsAmount = Math.abs(asAmount - Number(r.remaining)) <= 0.5
  const looksPercent = Math.abs(Number(r.remaining) - (100 - (Number(r.used) / Number(r.limit)) * 100)) <= 2
  console.log(
    `${r.provider.padEnd(16)} ${String(r.name).padEnd(16)} used=${r.used} limit=${r.limit} remaining=${r.remaining}` +
    ` display="${r.display}" -> limit-used=${asAmount.toFixed(2)} | remaining 像数量:${fitsAmount} 像百分比:${looksPercent}`,
  )
}

console.log('\n=== used=0 的样本 ===')
for (const row of rows.filter(r => Number(r.used) === 0).slice(0, 6)) {
  console.log(`${r.provider.padEnd(16)} ${String(r.name).padEnd(16)} used=${r.used} limit=${r.limit} remaining=${r.remaining} display="${r.display}"`)
}

console.log('\n=== remaining 与用量的关系（全量统计） ===')
let percentLike = 0
let amountLike = 0
let neither = 0
for (const row of rows) {
  const used = Number(row.used)
  const limit = Number(row.limit)
  const remaining = Number(row.remaining)
  if (!Number.isFinite(remaining)) { neither += 1; continue }
  if (!(limit > 0)) { percentLike += remaining <= 100 ? 1 : 0; neither += remaining > 100 ? 1 : 0; continue }
  const asAmount = limit - used
  if (Math.abs(asAmount - remaining) <= 0.5) amountLike += 1
  else if (Math.abs(remaining - (100 - (used / limit) * 100)) <= 2) percentLike += 1
  else neither += 1
}
console.log({ percentLike, amountLike, neither, total: rows.length })