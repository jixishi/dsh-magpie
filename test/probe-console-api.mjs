/**
 * Find the console's real HTTP API.
 *
 * The reference dashboard is served to an admin session (`?k=<token>`), and the
 * gateway key's `/v1/magpie/*` routes only expose a fraction of what it draws.
 * Rather than guess endpoint names, read the console's own bundle and list the
 * paths it actually calls — that is the ground truth.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'

const HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const settings = JSON.parse(await readFile(join(HOME, 'storages', 'magpie', 'settings.json'), 'utf8'))
const gateway = (settings.gateways || []).find(row => String(row.apiKey || '') !== '')
const adminUrl = String(gateway?.adminUrl || '')
const token = /[?&]k=([^&]+)/.exec(adminUrl)?.[1]
const origin = new URL(/^https?:\/\//.test(adminUrl) ? adminUrl : 'https://' + adminUrl).origin

console.log('origin:', origin, '| admin token present:', token !== undefined)

const page = await fetch(`${origin}/?k=${token}`)
const html = await page.text()
console.log('page status:', page.status, '| bytes:', html.length)

// Every script the page loads, absolute.
const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map(m => m[1])
const styles = [...html.matchAll(/<link[^>]+href="([^"]+\.css)"/g)].map(m => m[1])
console.log('scripts:', scripts.length, '| styles:', styles.length)
for (const src of scripts.slice(0, 8)) console.log('  script', src)

const cache = []
for (const src of scripts) {
  const url = src.startsWith('http') ? src : `${origin}${src.startsWith('/') ? '' : '/'}${src}`
  try {
    const response = await fetch(url)
    if (!response.ok) {
      console.log('  skip', url, response.status)
      continue
    }
    cache.push({ url, text: await response.text() })
  } catch (error) {
    console.log('  fail', url, error.message.slice(0, 40))
  }
}
console.log('bundles fetched:', cache.length, '| total bytes:', cache.reduce((n, c) => n + c.text.length, 0))

// Paths that look like an API call in any fetched bundle.
const paths = new Map()
for (const bundle of cache) {
  for (const match of bundle.text.matchAll(/["'`](\/(?:api|v1)\/[A-Za-z0-9_\-./${}[\]]*)["'`]/g)) {
    const path = match[1]
    if (path.length > 60) continue
    paths.set(path, (paths.get(path) || 0) + 1)
  }
}
console.log('\n=== 前端调用过的路径（去重） ===')
for (const [path, count] of [...paths.entries()].sort()) console.log(String(count).padStart(3), path)

// How the token travels: look for its query/header name near those paths.
console.log('\n=== token 以什么形式传递 ===')
for (const bundle of cache) {
  for (const match of bundle.text.matchAll(/["'`]([A-Za-z0-9_-]{1,20})["'`]\s*[,)]?\s*[:=]?\s*(?:searchParams|params)\.(?:get|append|set)\(\s*["'`]([^"'`]+)["'`]/g)) {
    console.log(' ', match[2], '<-', match[1])
  }
  for (const match of bundle.text.matchAll(/(?:Authorization|authorization)["'`]?\s*[:=]\s*([^,;}]{0,40})/g)) {
    console.log('  header:', match[1].trim().slice(0, 40))
  }
  if (/x-magpie|X-Magpie/.test(bundle.text)) console.log('  bundle mentions x-magpie*')
  if (/[?&]k=/.test(bundle.text)) console.log('  bundle builds "?k=" links')
}

await writeFile(join(tmpdir(), 'magpie-console-endpoints.txt'), [...paths.keys()].sort().join('\n'), 'utf8')
console.log('\npaths written to', join(tmpdir(), 'magpie-console-endpoints.txt'))