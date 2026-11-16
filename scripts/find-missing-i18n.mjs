/**
 * Lists the `t("…")` keys the vendored pages ask for that the Chinese table does not carry.
 *
 * The console composes a few notes as plain literals instead of going through `t()`, and a
 * few `t()` keys are simply absent from its table; both leave English in a Chinese panel.
 * This prints the absent keys so they can be added.
 */
import { readFileSync } from 'node:fs'

const files = ['src/vendor/usage/page.js', 'src/vendor/usage/client.js', 'src/vendor/context.js', 'src/vendor/app.js']
const table = readFileSync('src/vendor/i18n.js', 'utf8')

const seen = new Map()
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  for (const match of text.matchAll(/\bt\(\s*"((?:[^"\\]|\\.){1,240})"/g)) {
    const key = match[1]
    if (!seen.has(key)) seen.set(key, file)
  }
}

const missing = []
for (const [key] of seen) {
  if (!table.includes(JSON.stringify(key))) missing.push(key)
}

console.log('t() keys seen:', seen.size, '| absent from the table:', missing.length)
for (const key of missing.slice(0, 40)) console.log('-', key)
