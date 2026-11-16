/**
 * Call one host op on a running instance and print a compact summary.
 * usage: node tools/call-op.mjs <port> <op> [json-args]
 */
const [portArg, op, argsArg] = process.argv.slice(2)
const port = Number(portArg)
const args = argsArg ? JSON.parse(argsArg) : {}

const response = await fetch(`http://127.0.0.1:${port}/dsh-magpie/api`, {
  method: 'POST',
  headers: { 'x-dsh-plugin': 'dsh-magpie', 'content-type': 'application/json' },
  body: JSON.stringify({ op, args }),
})
const text = await response.text()
let payload = null
try {
  payload = JSON.parse(text)
} catch {
  console.log('non-JSON response:', response.status, text.slice(0, 200))
  process.exit(1)
}
if (payload.ok !== true) {
  console.log('op failed:', payload.error)
  process.exit(1)
}
const value = payload.value || {}
const summary = {}
for (const [key, item] of Object.entries(value)) {
  if (typeof item === 'string') summary[key] = item.length + ' chars'
  else if (item && typeof item === 'object') summary[key] = Array.isArray(item) ? 'array(' + item.length + ')' : 'keys(' + Object.keys(item).length + ')'
  else summary[key] = item
}
console.log(JSON.stringify(summary, null, 2))
if (value.strings) {
  console.log('sample:', JSON.stringify({ Overview: value.strings.Overview, Today: value.strings.Today }))
}
