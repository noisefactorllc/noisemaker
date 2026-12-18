import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// shaders/ and js/ are separate implementations. Nothing under shaders/ may
// import, read or run anything under js/.
const shadersRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const jsRoot = path.resolve(shadersRoot, '..', 'js')
const SOURCE = /\.(?:m?js|cjs|ts)$/
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(['"`])([^'"`]+)\1/g
const PATH_LITERAL = /(['"`])((?:\.\.\/)+js(?:\/[^'"`]*)?)\1/g

function* sources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* sources(full)
    else if (entry.isFile() && SOURCE.test(entry.name)) yield full
  }
}

const insideJs = target => target === jsRoot || target.startsWith(jsRoot + path.sep)

test('nothing under shaders/ imports, reads or runs anything under js/', () => {
  const found = []
  for (const file of sources(shadersRoot)) {
    const text = readFileSync(file, 'utf8')
    for (const pattern of [SPECIFIER, PATH_LITERAL]) {
      pattern.lastIndex = 0
      for (const match of text.matchAll(pattern)) {
        const spec = match[2]
        if (!spec.startsWith('.')) continue
        if (insideJs(path.resolve(path.dirname(file), spec))) found.push(`${path.relative(shadersRoot, file)}: ${spec}`)
      }
    }
  }
  assert.deepEqual(found, [])
})
