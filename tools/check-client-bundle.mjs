/**
 * Parse the client the way the app does, not just as a bare file.
 *
 * The crash reported a SyntaxError inside the combined plugin bundle, while a bare
 * `node --check` on lib/client.js passed — so the check has to include the loader wrapper
 * and the case where another plugin's code follows ours without a separating newline.
 */
import { readFileSync } from 'node:fs'

const source = readFileSync('lib/client.js', 'utf8')

const attempts = {
  'bare file': source,
  'loader wrapper': 'window.__ModuleLoader__.load({ id: "dsh-magpie", factory: (require) => {\n' + source + '\n} });',
  'loader wrapper, no trailing newline': 'window.__ModuleLoader__.load({ id: "dsh-magpie", factory: (require) => {\n' + source.replace(/\n+$/, '') + '\n} });',
  'followed by another plugin': source + '(function () { return 1 })();\n',
  'followed, no trailing newline': source.replace(/\n+$/, '') + '(function () { return 1 })();\n',
}

let failed = 0
for (const [label, text] of Object.entries(attempts)) {
  try {
    new Function(text)
    console.log('OK   ' + label)
  } catch (error) {
    failed += 1
    console.log('FAIL ' + label + ' -> ' + error.message)
  }
}

console.log('\nfile ends with newline:', source.endsWith('\n'), '| lines:', source.split('\n').length)
process.exit(failed === 0 ? 0 : 1)
