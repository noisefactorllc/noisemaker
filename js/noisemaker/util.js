// Miscellaneous utilities: canvas export, logging, seeded random, shape and color helpers.

import { Tensor } from './tensor.js'
import {
  Random,
  getSeed,
  getBaseSeed,
  random,
  randomInt,
  choice,
  uniform,
  normal as rngNormal,
  setSeed as setRNGSeed,
} from './rng.js'
import { setSeed as setSimplexSeed } from './simplex.js'
import { pow32 } from './float32.js'

export function setSeed(s) {
  setRNGSeed(s)
  setSimplexSeed(s)
}

export { Random, getSeed, getBaseSeed, random, randomInt, choice, uniform }
export const normal = (...args) => rngNormal(...args)
export const randomNormal = (mean = 0, stddev = 1) => rngNormal(undefined, mean, stddev)

export function withTensorData(tensor, fn) {
  if (typeof fn !== 'function') {
    throw new TypeError('withTensorData requires a callback function')
  }
  const handle = (t) => {
    const res = t && typeof t.read === 'function' ? t.read() : t
    if (res && typeof res.then === 'function') {
      return res.then(fn)
    }
    return fn(res)
  }

  if (tensor && typeof tensor.then === 'function') {
    return tensor.then(handle)
  }
  return handle(tensor)
}

export function withTensorDatas(tensors, fn) {
  if (typeof fn !== 'function') {
    throw new TypeError('withTensorDatas requires a callback function')
  }
  if (!Array.isArray(tensors)) {
    return fn()
  }
  const reads = tensors.map((t) => {
    if (t && typeof t.then === 'function') {
      return t.then((tt) => (tt && typeof tt.read === 'function' ? tt.read() : tt))
    }
    return t && typeof t.read === 'function' ? t.read() : t
  })
  if (reads.some((r) => r && typeof r.then === 'function')) {
    return Promise.all(reads).then((datas) => fn(...datas))
  }
  return fn(...reads)
}

// --------------------- Logger ---------------------
let _logger = console

export function setLogger(logger) {
  _logger = logger || console
}

function logWith(level, args) {
  if (_logger && typeof _logger[level] === 'function') {
    return _logger[level](...args)
  }
  if (_logger && typeof _logger.log === 'function') {
    return _logger.log(...args)
  }
  return undefined
}

export const logger = {
  debug: (...args) => logWith('debug', args),
  info: (...args) => logWith('info', args),
  warn: (...args) => logWith('warn', args),
  error: (...args) => logWith('error', args),
}

function formatUtilArg(value) {
  if (typeof value === 'symbol') return value.toString()
  try {
    return String(value)
  } catch {
    return '[unformattable value]'
  }
}

// --------------------- Seeded random utilities ---------------------
export function shuffle(arr) {
  if (!arr || typeof arr !== 'object' || typeof arr.length !== 'number') {
    return arr
  }
  if (!Number.isSafeInteger(arr.length) || arr.length < 0) {
    throw new RangeError(`shuffle requires a non-negative safe integer length, got ${formatUtilArg(arr.length)}`)
  }
  for (let i = arr.length - 1; i > 0; --i) {
    const j = Math.floor(random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

// --------------------- Shape helpers ---------------------
export function shapeFromParams(width, height, colorSpace = 'rgb', withAlpha = false) {
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
    throw new RangeError(`shapeFromParams requires positive integer dimensions, got ${formatUtilArg(width)}x${formatUtilArg(height)}`)
  }
  const channels = colorSpace === 'grayscale' ? 1 : 3
  return [height, width, withAlpha ? channels + 1 : channels]
}

function validateTensor3dShape(tensor, fnName, { requirePositive = false, maxChannels = Infinity } = {}) {
  if (!tensor || typeof tensor !== 'object' || !Array.isArray(tensor.shape)) {
    throw new TypeError(`${fnName} requires a Tensor with a valid [height, width, channels] shape`)
  }
  if (tensor.shape.length !== 3) {
    throw new RangeError(`${fnName} requires a 3D [height, width, channels] shape, got length ${tensor.shape.length}`)
  }
  if (![0, 1, 2].every(i => Object.hasOwn(tensor.shape, i))) {
    throw new RangeError(`${fnName} requires a dense [height, width, channels] shape`)
  }
  const [h, w, c] = tensor.shape
  const minDim = requirePositive ? 1 : 0
  if (!Number.isSafeInteger(h) || h < minDim || !Number.isSafeInteger(w) || w < minDim) {
    throw new RangeError(`${fnName} requires valid integer height and width, got [${formatUtilArg(h)}, ${formatUtilArg(w)}, ${formatUtilArg(c)}]`)
  }
  if (!Number.isSafeInteger(c) || c < 1 || c > maxChannels) {
    throw new RangeError(`${fnName} requires valid channel count, got ${formatUtilArg(c)}`)
  }
  const expectedLength = h * w * c
  if (!Number.isSafeInteger(expectedLength) || expectedLength < 0) {
    throw new RangeError(`${fnName} tensor shape [${formatUtilArg(h)}, ${formatUtilArg(w)}, ${formatUtilArg(c)}] exceeds safe integer element count`)
  }
  return [h, w, c]
}

// --------------------- Canvas/Tensor helpers ---------------------
export function tensorFromImage(image) {
  if (typeof document === 'undefined') {
    throw new Error('tensorFromImage requires a browser environment')
  }
  if (!image || typeof image !== 'object') {
    throw new TypeError('tensorFromImage requires an image object')
  }
  const width = image.width
  const height = image.height
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
    throw new RangeError(`tensorFromImage requires positive integer image dimensions, got ${formatUtilArg(width)}x${formatUtilArg(height)}`)
  }
  if (!Number.isSafeInteger(width * height * 4)) {
    throw new RangeError(`tensorFromImage image dimensions ${width}x${height} exceed safe integer RGBA size`)
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx2d = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx2d) {
    throw new Error('tensorFromImage failed to acquire a 2D canvas context')
  }
  ctx2d.drawImage(image, 0, 0)
  const imgData = ctx2d.getImageData(0, 0, canvas.width, canvas.height).data
  const arr = new Float32Array(canvas.width * canvas.height * 4)
  for (let i = 0; i < imgData.length; ++i) {
    arr[i] = imgData[i] / 255
  }
  return Tensor.fromArray(null, arr, [canvas.height, canvas.width, 4])
}

export function savePNG(tensor, filename = 'image.png') {
  if (tensor && typeof tensor.then === 'function') {
    return tensor.then((resolved) => savePNG(resolved, filename))
  }
  if (typeof document === 'undefined') {
    throw new Error('savePNG requires a browser environment')
  }
  const [h, w, c] = validateTensor3dShape(tensor, 'savePNG', { requirePositive: true, maxChannels: 4 })
  const expectedLength = h * w * c
  const draw = (data) => {
    if (!data || typeof data.length !== 'number' || data.length < expectedLength) {
      throw new RangeError(`savePNG tensor data length ${data?.length} is smaller than required ${expectedLength}`)
    }
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx2d = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx2d) {
      throw new Error('savePNG failed to acquire a 2D canvas context')
    }
    const imgData = ctx2d.createImageData(w, h)
    const grayscale = c === 1 || c === 2
    let useAlpha = false
    if (c > 3) {
      for (let i = 0; i < h * w; ++i) {
        if (data[i * c + 3] > 0) {
          useAlpha = true
          break
        }
      }
    }
    for (let i = 0; i < h * w; ++i) {
      const idx = i * 4
      const src = i * c
      const red = Math.round((data[src] || 0) * 255)
      imgData.data[idx] = red
      imgData.data[idx + 1] = grayscale ? red : Math.round((data[src + 1] || 0) * 255)
      imgData.data[idx + 2] = grayscale ? red : Math.round((data[src + 2] || 0) * 255)
      const rawAlpha = c === 2 ? data[src + 1] : useAlpha ? data[src + 3] : 1
      const alpha = Number.isFinite(rawAlpha) ? rawAlpha : 1
      imgData.data[idx + 3] = Math.round(alpha * 255)
    }
    ctx2d.putImageData(imgData, 0, 0)
    const link = document.createElement('a')
    link.download = filename
    link.href = canvas.toDataURL('image/png')
    link.click()
    return link.href
  }
  return withTensorData(tensor, draw)
}

// --------------------- Colour helpers ---------------------
// Float32 operations of the reference's from_srgb.
export function srgbToLin(v) {
  if (typeof v !== 'number') {
    throw new TypeError(`srgbToLin requires a number, got ${formatUtilArg(v)}`)
  }
  const f32 = Math.fround
  const value = f32(v)
  if (value < f32(0.04045)) {
    return f32(value / f32(12.92))
  }
  return pow32(f32(f32(value + f32(0.055)) / f32(1.055)), 2.4)
}

// Float32 operations of the reference's from_linear_rgb.
export function linToSRGB(v) {
  if (typeof v !== 'number') {
    throw new TypeError(`linToSRGB requires a number, got ${formatUtilArg(v)}`)
  }
  const f32 = Math.fround
  const value = f32(v)
  const threshold = f32(0.0031308)
  if (value < threshold) {
    return f32(f32(value) * f32(12.92))
  }
  const pow = pow32(value, 1 / 2.4)
  return f32(f32(f32(1.055) * pow) - f32(0.055))
}

export function fromSRGB(tensor) {
  if (tensor && typeof tensor.then === 'function') {
    return tensor.then(fromSRGB)
  }
  const [h, w, c] = validateTensor3dShape(tensor, 'fromSRGB', { requirePositive: true })
  const expectedLength = h * w * c
  return withTensorData(tensor, (data) => {
    if (!data || typeof data.length !== 'number' || data.length < expectedLength) {
      throw new RangeError(`fromSRGB tensor data length ${data?.length} is smaller than required ${expectedLength}`)
    }
    const out = new Float32Array(expectedLength)
    const channels = c === 2 ? 1 : Math.min(c, 3)
    for (let i = 0; i < h * w; i++) {
      const base = i * c
      for (let ch = 0; ch < channels; ch++) {
        out[base + ch] = srgbToLin(data[base + ch])
      }
      for (let ch = channels; ch < c; ch++) {
        out[base + ch] = data[base + ch]
      }
    }
    return Tensor.fromArray(tensor.ctx, out, [h, w, c])
  })
}

export function toSRGB(tensor) {
  if (tensor && typeof tensor.then === 'function') {
    return tensor.then(toSRGB)
  }
  const [h, w, c] = validateTensor3dShape(tensor, 'toSRGB', { requirePositive: true })
  const expectedLength = h * w * c
  return withTensorData(tensor, (data) => {
    if (!data || typeof data.length !== 'number' || data.length < expectedLength) {
      throw new RangeError(`toSRGB tensor data length ${data?.length} is smaller than required ${expectedLength}`)
    }
    const out = new Float32Array(expectedLength)
    const channels = c === 2 ? 1 : Math.min(c, 3)
    for (let i = 0; i < h * w; i++) {
      const base = i * c
      for (let ch = 0; ch < channels; ch++) {
        out[base + ch] = linToSRGB(data[base + ch])
      }
      for (let ch = channels; ch < c; ch++) {
        out[base + ch] = data[base + ch]
      }
    }
    return Tensor.fromArray(tensor.ctx, out, [h, w, c])
  })
}

export const color = { srgbToLin, linToSRGB, fromSRGB, toSRGB }

