import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { simplex } from '../js/noisemaker/simplex.js'
import { spawnSync } from 'child_process'

const USAGE = 'Usage: node scripts/regress.js [--help]'

function formatValue(value) {
  if (typeof value === 'symbol') return Symbol.prototype.toString.call(value)
  if (typeof value === 'bigint') return `${value}n`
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

function extractErrorMessage(error) {
  if (error && (typeof error === 'object' || typeof error === 'function')) {
    try {
      const msg = error.message
      if (typeof msg === 'string' && msg) return msg
    } catch {
      // Fall through to safe formatting.
    }
  }
  return formatValue(error)
}

function extractSpawnErrorMessage(pyError) {
  try {
    const rawErrMsg = pyError instanceof Error ? pyError.message : ownProp(pyError, 'message')
    if (typeof rawErrMsg === 'string' && rawErrMsg) return rawErrMsg
  } catch {
    // Fall through to safe formatting.
  }
  return formatValue(pyError)
}

export function parseArgs(argv = process.argv.slice(2)) {
  if (!Array.isArray(argv)) {
    throw new TypeError('argv must be an array')
  }
  for (let i = 0; i < argv.length; i++) {
    if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
      throw new TypeError('CLI arguments must be strings')
    }
  }
  let help = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      help = true
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return { help }
}

function isNumericBuffer(value) {
  return Array.isArray(value) || (
    ArrayBuffer.isView(value) &&
    !(value instanceof DataView) &&
    !(value instanceof BigInt64Array) &&
    !(value instanceof BigUint64Array)
  )
}

export function compareSimplexValues(jsVals, pyVals, tolerance = 1e-6) {
  if (!isNumericBuffer(jsVals)) {
    throw new TypeError('jsVals must be an array or typed array')
  }
  if (!isNumericBuffer(pyVals)) {
    throw new TypeError('pyVals must be an array or typed array')
  }
  if ((ArrayBuffer.isView(jsVals) && jsVals.buffer?.detached) || (ArrayBuffer.isView(pyVals) && pyVals.buffer?.detached)) {
    throw new TypeError('jsVals and pyVals must use attached buffers')
  }
  if (jsVals.length === 0) {
    throw new Error('jsVals must be a non-empty array-like')
  }
  if (pyVals.length === 0) {
    throw new Error('pyVals must be a non-empty array-like')
  }
  if (jsVals.length !== pyVals.length) {
    throw new Error(`Simplex output length mismatch: js=${jsVals.length} vs py=${pyVals.length}`)
  }
  if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance < 0) {
    throw new Error(`Invalid tolerance: ${formatValue(tolerance)}`)
  }
  const jsIsArray = Array.isArray(jsVals)
  const pyIsArray = Array.isArray(pyVals)
  let diff = 0
  let scale = 1
  for (let i = 0; i < jsVals.length; i++) {
    const jsVal = jsIsArray && !Object.hasOwn(jsVals, i) ? undefined : jsVals[i]
    const pyVal = pyIsArray && !Object.hasOwn(pyVals, i) ? undefined : pyVals[i]
    if (typeof jsVal !== 'number' || !Number.isFinite(jsVal)) {
      throw new Error(`Non-finite JS simplex sample at index ${i}: ${formatValue(jsVal)}`)
    }
    if (typeof pyVal !== 'number' || !Number.isFinite(pyVal)) {
      throw new Error(`Non-finite Python simplex sample at index ${i}: ${formatValue(pyVal)}`)
    }
    const next = diff + Math.abs(jsVal / scale - pyVal / scale)
    if (Number.isFinite(next)) {
      diff = next
    } else {
      // Scale by a power of two to leave room for opposite signs and the whole sum.
      scale = 2 ** (Math.ceil(Math.log2(jsVals.length)) + 1)
      diff = diff / scale + Math.abs(jsVal / scale - pyVal / scale)
    }
  }
  diff = (diff / jsVals.length) * scale
  if (!Number.isFinite(diff) || diff > tolerance) {
    throw new Error(`Regression mismatch: mean absolute diff ${diff} exceeds ${tolerance}`)
  }
  return { meanAbsDiff: diff, count: jsVals.length }
}

const isPlainObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isPlainObject(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)
const ownOrDefault = (obj, key, fallback) => {
  const value = ownProp(obj, key)
  return value === undefined ? fallback : value
}

function decodeStream(value) {
  if (typeof value === 'string') return value
  if (Buffer.isBuffer(value)) return value.buffer?.detached ? null : value.toString('utf8')
  return null
}

export function runRegression(options = {}) {
  if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
    throw new TypeError('runRegression options must be a plain object')
  }
  const opts = isPlainObject(options) ? options : {}
  const spawn = ownOrDefault(opts, 'spawn', spawnSync)
  const python = ownOrDefault(opts, 'python', 'python3')
  const shape = ownOrDefault(opts, 'shape', [16, 16])
  const time = ownOrDefault(opts, 'time', 0.25)
  const seed = ownOrDefault(opts, 'seed', 12345)
  const speed = ownOrDefault(opts, 'speed', 1.0)
  const tolerance = ownOrDefault(opts, 'tolerance', 1e-6)
  if (typeof spawn !== 'function') {
    throw new TypeError('runRegression spawn must be a function')
  }
  if (typeof python !== 'string' || !python.trim() || python.includes('\0')) {
    throw new TypeError('runRegression python must be a non-empty string without NUL bytes')
  }
  if (!Array.isArray(shape) || shape.length !== 2) {
    throw new TypeError('runRegression shape must be a 2-element array')
  }
  const shape0 = Object.hasOwn(shape, 0) ? shape[0] : undefined
  const shape1 = Object.hasOwn(shape, 1) ? shape[1] : undefined
  if (
    !Number.isSafeInteger(shape0) || shape0 < 1 ||
    !Number.isSafeInteger(shape1) || shape1 < 1 ||
    shape0 > Math.floor(Number.MAX_SAFE_INTEGER / shape1)
  ) {
    throw new RangeError(`runRegression shape dimensions must be positive safe integers: [${formatValue(shape0)}, ${formatValue(shape1)}]`)
  }
  for (const [name, value] of [['time', time], ['seed', seed], ['speed', speed]]) {
    if (typeof value !== 'number') {
      throw new TypeError(`runRegression ${name} must be a number`)
    }
    if (!Number.isFinite(value)) {
      throw new RangeError(`runRegression ${name} must be finite: ${value}`)
    }
  }
  if (typeof tolerance !== 'number') {
    throw new TypeError('runRegression tolerance must be a number')
  }
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    throw new RangeError(`Invalid tolerance: ${tolerance}`)
  }
  // 16 by 16 reaches every 3D gradient, so a change to any entry of the
  // JavaScript gradient table fails the comparison.
  const js = simplex([shape0, shape1], { time, seed, speed })
  const jsVals = Array.from(js.read()).slice(0, shape0 * shape1)

  const pyCode = `
from noisemaker.simplex import simplex
import json
data=simplex([${shape0}, ${shape1}], time=${time}, seed=${seed}, speed=${speed}, as_np=True)
print(json.dumps(data[:, :, 0].tolist()))
`
  const py = spawn(python, ['-'], { input: pyCode, encoding: 'utf8' })
  if (!isPlainObject(py)) {
    throw new Error('Python simplex subprocess returned no result')
  }
  const pyError = ownProp(py, 'error')
  const pyStatus = ownProp(py, 'status')
  const pySignal = ownProp(py, 'signal')
  const pyStderr = decodeStream(ownProp(py, 'stderr'))
  const pyStdout = decodeStream(ownProp(py, 'stdout'))
  if (pyError || pyStatus !== 0) {
    const exitCode = typeof pyStatus === 'number' && Number.isSafeInteger(pyStatus) && pyStatus !== 0 ? pyStatus : 1
    let detail
    if (pyError) {
      detail = extractSpawnErrorMessage(pyError)
    } else {
      detail = (pyStderr || '').trim() || (pySignal ? `terminated by signal ${formatValue(pySignal)}` : `exited with status ${formatValue(pyStatus)}`)
    }
    const error = new Error(detail)
    error.exitCode = exitCode
    throw error
  }
  if (pyStdout === null) {
    throw new Error('Python simplex output must be a JSON string')
  }
  const parsed = JSON.parse(pyStdout.trim())
  if (!Array.isArray(parsed)) {
    throw new Error('Python simplex output must be a JSON array')
  }
  const pyVals = parsed.flat()
  return compareSimplexValues(jsVals, pyVals, tolerance)
}

export function isDirectEntry(argv1 = process.argv[1]) {
  if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
  const selfPath = fileURLToPath(import.meta.url)
  const entryPath = path.resolve(argv1)
  if (entryPath === selfPath) return true
  try {
    return fs.realpathSync(entryPath) === fs.realpathSync(selfPath)
  } catch {
    return false
  }
}

if (isDirectEntry()) {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(extractErrorMessage(error))
    console.error(USAGE)
    process.exit(2)
  }
  if (options.help) {
    console.log(USAGE)
    process.exit(0)
  }
  try {
    const { meanAbsDiff } = runRegression()
    console.log('mean absolute diff', meanAbsDiff)
    console.log('Regression tests passed')
  } catch (error) {
    console.error(extractErrorMessage(error))
    process.exit(typeof error?.exitCode === 'number' && error.exitCode !== 0 ? error.exitCode : 1)
  }
}
