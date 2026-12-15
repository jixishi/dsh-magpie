/**
 * Reproduce the bundle SyntaxError from the version that broke the app.
 *
 * The commit 11b4088 client.js is extracted to a temp file and parsed in the same forms;
 * whichever form fails names the actual cause instead of guessing.
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const bad = execFileSync('git', ['show', '11b4088:lib/client.js'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
writeFileSync(join(tmpdir(), 'client-11b4088.js'), bad, 'utf8')

const attempts = {
  'bare file': bad,
  'loader wrapper': 'window.__ModuleLoader__.load({ id: "dsh-magpie", factory: (require) => {\n' + bad + '\n} });',
  'followed by another plugin': bad + '(function () { return 1 })();\n',
}

for (const [label, text] of Object.entries(attempts)) {
  try {
    new Function(text)
    console.log('OK   ' + label)
  } catch (error) {
    console.log('FAIL ' + label + ' -> ' + error.message)
  }
}

// where exactly does the bare file fail, if it does?
const lines = bad.split('\n')
console.log('\nlines:', lines.length, '| ends with newline:', bad.endsWith('\n'))
for (const index of [3415, 3416, 3417, 3418, 3419, 3420]) {
  console.log(String(index).padStart(4) + '| ' + (lines[index - 1] || '').slice(0, 140))
}
