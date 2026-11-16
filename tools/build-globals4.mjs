/**
 * Generate the page's globals: ours always win, and every helper app.js defines but we
 * do not gets a no-op.
 *
 * Two lessons from the tab work: `status` is a window property already (a string), so a
 * "only if undefined" rule skipped our function and the page called a string; and
 * names the static scan missed (`agentMenu`) left the page throwing ReferenceError.
 * So implementations are assigned unconditionally, and app.js's own top-level function
 * names are harvested as no-op fallbacks.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { implementations } from './impl.mjs'
import * as quotaImpl from './quota-impl.mjs'
import * as uiImpl from './ui-impl.mjs'
import * as ledImpl from './led-impl.mjs'
import * as packImpl from './pack-impl.mjs'
import * as quotaTableImpl from './quota-table-impl.mjs'
import { maskModuleSource } from './mask-impl.mjs'

const HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const settings = JSON.parse(readFileSync(join(HOME, 'storages', 'magpie', 'settings.json'), 'utf8'))
const gateway = (settings.gateways || [])[0] || {}
const key = /[?&]k=([^&]+)/.exec(String(gateway.adminUrl || ''))?.[1] || ''
const origin = new URL(String(gateway.adminUrl || 'https://magpie.starss.cc')).origin
const signIn = await fetch(`${origin}/?k=${key}`, { redirect: 'manual' })
const cookie = (signIn.headers.getSetCookie?.() ?? []).map(part => part.split(';')[0]).join('; ')
const html = await (await fetch(`${origin}/`, { headers: { cookie } })).text()
const srcs = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map(m => m[1])
const load = async pattern => {
  const src = srcs.find(item => pattern.test(item))
  return src === undefined ? '' : (await fetch(`${origin}${src.startsWith('/') ? '' : '/'}${src}`, { headers: { cookie } })).text()
}

const app = await load(/app\.js/)
const page = await load(/plugins\/usage\/page\.js/)
const client = await load(/plugins\/usage\/client\.js/)
const i18n = await load(/plugins\/usage\/i18n\.js/)
const kernel = await load(/kernel\.js/)

/** Names the page declares itself: never shadow them. */
const pageOwned = new Set()
for (const code of [page, client, i18n]) {
  for (const match of code.matchAll(/^(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) pageOwned.add(match[1])
}

/** Kernel-owned names. */
const kernelOwned = new Set(['magpie'])
for (const match of kernel.matchAll(/window\.([A-Za-z_$][\w$]*)\s*=/g)) kernelOwned.add(match[1])

/** app.js helpers the page may call: supplied as no-ops unless we implement them. */
const appHelpers = new Set()
for (const match of app.matchAll(/^(?:function|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) appHelpers.add(match[1])

const reserved = new Set(['break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'export', 'extends', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'new', 'return', 'super', 'switch', 'this', 'throw', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'let', 'static', 'await', 'async', 'enum', 'implements', 'interface', 'package', 'private', 'protected', 'public', 'null', 'true', 'false'])

// The allowance cards are written as ordinary functions in their own module.
for (const [name, value] of Object.entries({ ...quotaImpl, ...uiImpl, ...ledImpl, ...packImpl, ...quotaTableImpl })) {
  if (typeof value === 'function') implementations[name] = String(value)
}

const ours = []
const fallbacks = []
const skipped = []

for (const name of Object.keys(implementations)) {
  if (!/^[A-Za-z_$][\w$]*$/.test(name) || reserved.has(name)) {
    skipped.push(name)
    continue
  }
  ours.push('    ' + name + ': ' + implementations[name] + ',')
}

for (const name of appHelpers) {
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) continue
  if (reserved.has(name) || pageOwned.has(name) || kernelOwned.has(name)) continue
  if (implementations[name] !== undefined) continue
  fallbacks.push('    ' + name + ': function () {},')
}

const output = [
  '// Globals the console page expects from its host.',
  '// Our implementations are assigned unconditionally (some, like `status`, already',
  '// exist on window as browser properties); app.js helpers we do not implement are',
  '// supplied as no-ops so a missing helper cannot abort a render.',
  '(function () {',
  '  const ours = {',
  ours.join('\n'),
  '  }',
  '  for (const key of Object.keys(ours)) {',
  '    try { Object.defineProperty(window, key, { value: ours[key], writable: true, configurable: true }) }',
  '    catch (error) { window[key] = ours[key] }',
  '  }',
  '',
  '  const fallbacks = {',
  fallbacks.join('\n'),
  '  }',
  '  for (const key of Object.keys(fallbacks)) {',
  '    if (window[key] === undefined) window[key] = fallbacks[key]',
  '  }',
  '})()',
  '',
  // Masking, ported from the console's own app.js (see tools/mask-impl.mjs).
  maskModuleSource(),
].join('\n')

writeFileSync(join('tools', 'page-globals.js'), output, 'utf8')
console.log('ours:', ours.length, '| no-op fallbacks:', fallbacks.length, '| bytes:', output.length)