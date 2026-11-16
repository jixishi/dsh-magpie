/**
 * Rebuild the candidate list itself, with top-level declarations as the only
 * exclusions.
 *
 * The first scanner treated function parameters as declarations, so a parameter named
 * `t` removed `t` from the list — and the page then called a function nobody supplied.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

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
const page = await load(/plugins\/usage\/page\.js/)
const client = await load(/plugins\/usage\/client\.js/)
const i18n = await load(/plugins\/usage\/i18n\.js/)

const clean = text => text
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
  .replace(/`(?:\\[\s\S]|[^`\\])*`/g, '""')
  .replace(/'(?:\\[\s\S]|[^'\\])*'/g, '""')
  .replace(/"(?:\\[\s\S]|[^"\\])*"/g, '""')

const code = clean(page)

const declared = new Set()
for (const match of code.matchAll(/^(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) declared.add(match[1])
for (const match of code.matchAll(/^window\.([A-Za-z_$][\w$]*)\s*=/gm)) declared.add(match[1])
// names bound by destructuring at top level
for (const match of code.matchAll(/^(?:const|let|var)\s*[{[]([^}\]]{1,300})[}\]]/gm)) {
  for (const part of match[1].split(',')) {
    const name = part.trim().split(/[=:\s}]/).pop()
    if (/^[A-Za-z_$][\w$]*$/.test(name)) declared.add(name)
  }
}

const builtins = new Set(['window', 'document', 'console', 'Math', 'Object', 'Array', 'JSON', 'String', 'Number', 'Boolean', 'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Date', 'Intl', 'RegExp', 'Error', 'TypeError', 'RangeError', 'Node', 'Element', 'HTMLElement', 'Event', 'CustomEvent', 'AbortController', 'AbortSignal', 'URL', 'URLSearchParams', 'FormData', 'Blob', 'File', 'Image', 'fetch', 'localStorage', 'sessionStorage', 'navigator', 'location', 'history', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'MutationObserver', 'ResizeObserver', 'IntersectionObserver', 'structuredClone', 'crypto', 'performance', 'isNaN', 'parseInt', 'parseFloat', 'encodeURIComponent', 'decodeURIComponent', 'escape', 'unescape', 'CSS', 'undefined', 'NaN', 'Infinity', 'arguments', 'globalThis', 'queueMicrotask', 'atob', 'btoa', 'getComputedStyle', 'matchMedia', 'alert', 'confirm', 'prompt', 'addEventListener', 'removeEventListener', 'dispatchEvent', 'innerWidth', 'innerHeight', 'devicePixelRatio', 'scrollTo', 'scrollBy', 'open', 'close', 'focus', 'print', 'self', 'top', 'parent', 'frames', 'name', 'length', 'status', 'origin', 'event'])

const keywords = new Set(['if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue', 'return', 'function', 'const', 'let', 'var', 'new', 'delete', 'typeof', 'instanceof', 'in', 'of', 'try', 'catch', 'finally', 'throw', 'async', 'await', 'yield', 'class', 'extends', 'super', 'this', 'null', 'true', 'false', 'void'])

const used = new Map()
for (const match of code.matchAll(/(^|[^.\w$])([A-Za-z_$][\w$]*)\s*[(\[.]/g)) {
  const name = match[2]
  if (declared.has(name) || builtins.has(name) || keywords.has(name)) continue
  used.set(name, (used.get(name) || 0) + 1)
}
for (const match of code.matchAll(/(^|[^.\w$])([A-Za-z_$][\w$]*)\s*(?:,|\)|\]|\}|=)/g)) {
  const name = match[2]
  if (declared.has(name) || builtins.has(name) || keywords.has(name)) continue
  used.set(name, (used.get(name) || 0) + 1)
}

const list = [...used.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name)
writeFileSync(join('tools', 'page-globals.json'), JSON.stringify(list, null, 2), 'utf8')
console.log('candidates:', list.length)
console.log('has t:', list.includes('t'), '| has web:', list.includes('web'), '| has periodDays:', list.includes('periodDays'))