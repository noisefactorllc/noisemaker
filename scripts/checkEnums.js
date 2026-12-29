#!/usr/bin/env node
import { spawnSync } from 'child_process'
import { fileURLToPath, pathToFileURL } from 'url'
import { dirname, resolve } from 'path'
import fs from 'fs'
import { isDeepStrictEqual } from 'node:util'

function formatVal(value) {
  if (typeof value === 'symbol') return value.toString()
  try {
    return String(value)
  } catch {
    try {
      return Object.prototype.toString.call(value)
    } catch {
      return '[unformattable]'
    }
  }
}

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..')

function getPythonEnums() {
  const py = `
import json, enum
import noisemaker.constants as c
result = {}
for name, obj in vars(c).items():
    if name != 'Enum' and isinstance(obj, enum.EnumMeta):
        result[name] = {m.name: m.value for m in obj}
print(json.dumps(result))
`
  const res = spawnSync('python3', ['-c', py], { cwd: repoRoot, encoding: 'utf8' })
  if (res.status !== 0) {
    console.error(res.stderr)
    process.exit(1)
  }
  return JSON.parse(res.stdout)
}

function getPythonMasks() {
  const py = `
import json
from noisemaker.masks import Masks, mask_shape
result = {}
for mask, value in Masks.items():
    if not callable(value):
        result[mask.name] = mask_shape(mask)
print(json.dumps(result))
`
  const res = spawnSync('python3', ['-c', py], { cwd: repoRoot, encoding: 'utf8' })
  if (res.status !== 0) {
    console.error(res.stderr)
    process.exit(1)
  }
  return JSON.parse(res.stdout)
}

async function getJsEnums() {
  const mod = await import(pathToFileURL(resolve(repoRoot, 'js/noisemaker/constants.js')))
  const enums = {}
  for (const [key, value] of Object.entries(mod)) {
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.values(value).every((v) => typeof v === 'number')
    ) {
      enums[key] = value
    }
  }
  return enums
}

async function getJsMasks() {
  const constMod = await import(pathToFileURL(resolve(repoRoot, 'js/noisemaker/constants.js')))
  const { Masks } = await import(pathToFileURL(resolve(repoRoot, 'js/noisemaker/masks.js')))
  const masks = {}
  for (const [name, value] of Object.entries(constMod.ValueMask || {})) {
    const entry = Masks[value]
    if (entry && typeof entry !== 'function') {
      const height = entry.length
      const width = entry[0].length
      const channels = Array.isArray(entry[0][0]) ? entry[0][0].length : 1
      masks[name] = [height, width, channels]
    }
  }
  return masks
}

export function compare(pyEnums, jsEnums) {
  const py = pyEnums && typeof pyEnums === 'object' && !Array.isArray(pyEnums) ? pyEnums : {}
  const js = jsEnums && typeof jsEnums === 'object' && !Array.isArray(jsEnums) ? jsEnums : {}
  const mismatches = []
  for (const [name, pyEnum] of Object.entries(py)) {
    const jsEnum = Object.hasOwn(js, name) ? js[name] : null
    if (!jsEnum || typeof jsEnum !== 'object' || Array.isArray(jsEnum)) {
      mismatches.push(`Missing enum ${name} in JS`)
      continue
    }
    const pyEntries = pyEnum && typeof pyEnum === 'object' && !Array.isArray(pyEnum) ? pyEnum : {}
    for (const [member, value] of Object.entries(pyEntries)) {
      if (!Object.hasOwn(jsEnum, member) || jsEnum[member] !== value) {
        const jsVal = Object.hasOwn(jsEnum, member) ? jsEnum[member] : undefined
        mismatches.push(
          `Enum ${name} differs for ${member}: python=${formatVal(value)} js=${formatVal(jsVal)}`
        )
      }
    }
    for (const member of Object.keys(jsEnum)) {
      if (!Object.hasOwn(pyEntries, member)) {
        mismatches.push(`Extra member ${name}.${member} in JS`)
      }
    }
  }
  for (const name of Object.keys(js)) {
    if (!Object.hasOwn(py, name)) {
      mismatches.push(`Extra enum ${name} in JS`)
    }
  }
  return mismatches
}

export function compareMasks(pyMasks, jsMasks) {
  const py = pyMasks && typeof pyMasks === 'object' && !Array.isArray(pyMasks) ? pyMasks : {}
  const js = jsMasks && typeof jsMasks === 'object' && !Array.isArray(jsMasks) ? jsMasks : {}
  const mismatches = []
  for (const [name, jsShape] of Object.entries(js)) {
    if (!Object.hasOwn(py, name)) {
      mismatches.push(`Missing mask ${name} in Python`)
      continue
    }
    const pyShape = py[name]
    if (!isDeepStrictEqual(pyShape, jsShape)) {
      mismatches.push(`Mask ${name} shape differs: python=${formatVal(pyShape)} js=${formatVal(jsShape)}`)
    }
  }
  for (const name of Object.keys(py)) {
    if (!Object.hasOwn(js, name)) {
      mismatches.push(`Missing mask ${name} in JS`)
    }
  }
  return mismatches
}

const SAFE_JS_IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const RESERVED_JS_IDENTS = new Set([
  'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false',
  'finally', 'for', 'function', 'if', 'implements', 'import', 'in', 'instanceof',
  'interface', 'let', 'new', 'null', 'package', 'private', 'protected', 'public',
  'return', 'static', 'super', 'switch', 'this', 'throw', 'true', 'try',
  'typeof', 'var', 'void', 'while', 'with', 'yield', '__proto__',
  'eval', 'arguments', 'Object', // Strict bindings and the generated Object.freeze initializer.
])

export function generateEnums(pyEnums) {
  if (!pyEnums || typeof pyEnums !== 'object' || Array.isArray(pyEnums)) {
    throw new TypeError('generateEnums requires a plain object mapping enum names to members')
  }
  const lines = ['// Auto-generated enumeration maps']
  for (const name of Object.keys(pyEnums)) {
    if (!SAFE_JS_IDENT.test(name) || RESERVED_JS_IDENTS.has(name)) {
      throw new Error(`Invalid enum name: ${name}`)
    }
    const members = pyEnums[name]
    if (!members || typeof members !== 'object' || Array.isArray(members)) {
      throw new TypeError(`Enum ${name} members must be a plain object`)
    }
    lines.push(`export const ${name} = Object.freeze({`)
    for (const [k, v] of Object.entries(members)) {
      if (!SAFE_JS_IDENT.test(k) || k === '__proto__') {
        throw new Error(`Invalid enum member ${name}.${k}`)
      }
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new RangeError(`Enum value ${name}.${k} must be a finite number`)
      }
      lines.push(`  ${k}: ${v},`)
    }
    lines.push('});', '')
  }
  return lines.join('\n')
}

export function parseCheckEnumsArgs(argv = []) {
  if (!Array.isArray(argv)) {
    throw new TypeError('parseCheckEnumsArgs requires an argument array')
  }
  for (let i = 0; i < argv.length; i++) {
    if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
      throw new TypeError('CLI arguments must be strings')
    }
  }
  let update = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--update') {
      if (update) {
        throw new Error('Duplicate flag: --update')
      }
      update = true
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return { update }
}

async function main() {
  let update
  try {
    ;({ update } = parseCheckEnumsArgs(process.argv.slice(2)))
  } catch (err) {
    console.error(err?.message || String(err))
    process.exit(2)
  }
  const pyEnums = getPythonEnums()
  const jsEnums = await getJsEnums()
  const pyMasks = getPythonMasks()
  const jsMasks = await getJsMasks()
  const mismatches = [...compare(pyEnums, jsEnums), ...compareMasks(pyMasks, jsMasks)]

  if (mismatches.length) {
    console.error('Enum/mask mismatches:\n' + mismatches.join('\n'))
    if (!update) {
      process.exit(1)
    }
  }

  if (update) {
    const generated = generateEnums(pyEnums)
    const constantsPath = resolve(repoRoot, 'js/noisemaker/constants.js')
    const original = fs.readFileSync(constantsPath, 'utf8')
    const start = original.indexOf('// Auto-generated enumeration maps')
    const end = original.indexOf('export function', start)
    if (start === -1 || end === -1) {
      console.error('Could not locate enumeration section in constants.js')
      process.exit(1)
    }
    const updated = generated + '\n' + original.slice(end)
    fs.writeFileSync(constantsPath, updated)
    console.log('Updated js/noisemaker/constants.js')
  }

  if (!mismatches.length || update) {
    console.log('Enum/mask check passed')
  }
}

export function isDirectEntry(argv1 = process.argv[1]) {
  if (typeof argv1 !== 'string' || !argv1) return false
  try {
    return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return resolve(argv1) === fileURLToPath(import.meta.url)
  }
}

if (isDirectEntry()) {
  await main()
}
