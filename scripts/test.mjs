// Runs Vitest (npm test). On Windows, a folder reached as "c:\..." (Git Bash and some VS Code
// terminals do this) makes Vitest load its runner twice, under "c:/" and "C:/", and every test file
// fails with "Cannot read properties of undefined (reading 'config')". Vitest settles its paths before
// reading any config, so the fix has to come first: start it from the upper-case drive letter.
// Usage: node scripts/test.mjs [vitest arguments]   (a single run, unless they start with "watch")
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const cwd = process.cwd().replace(/^[a-z]:/, (d) => d.toUpperCase())
const vitest = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url)).replace(/^[a-z]:/, (d) => d.toUpperCase())
const args = process.argv.slice(2)
const r = spawnSync(process.execPath, [vitest, ...(['run', 'watch', 'dev'].includes(args[0]) ? args : ['run', ...args])], { cwd, stdio: 'inherit' })
process.exit(r.status ?? 1)
