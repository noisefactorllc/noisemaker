function formatShapeValue(value) {
  if (typeof value === 'symbol') {
    return value.toString()
  }
  try {
    return String(value)
  } catch {
    try {
      return Object.prototype.toString.call(value)
    } catch {
      return '[unformattable value]'
    }
  }
}

export class Tensor {
  constructor(ctx, data, shape) {
    if (!Array.isArray(shape) || shape.length !== 3) {
      throw new Error('Tensor shape must be [height, width, channels]')
    }

    // Validate shape values before processing
    const [rawHeight, rawWidth, rawChannels] = shape
    if (!Number.isFinite(rawHeight) || rawHeight <= 0) {
      throw new Error(`Invalid height in shape: ${formatShapeValue(rawHeight)}. Height must be a positive finite number.`)
    }
    if (!Number.isFinite(rawWidth) || rawWidth <= 0) {
      throw new Error(`Invalid width in shape: ${formatShapeValue(rawWidth)}. Width must be a positive finite number.`)
    }
    if (!Number.isFinite(rawChannels) || rawChannels <= 0) {
      throw new Error(`Invalid channels in shape: ${formatShapeValue(rawChannels)}. Channels must be a positive finite number.`)
    }

    const [height, width, channels] = shape.map((v) => Math.max(1, Math.floor(v)))
    this.ctx = ctx || null
    this.shape = [height, width, channels]
    const count = height * width * channels

    // Additional validation for count
    if (!Number.isSafeInteger(count) || count <= 0) {
      throw new Error(`Invalid tensor size: ${count} (height=${height}, width=${width}, channels=${channels}). Total size must be a positive safe integer.`)
    }

    if (
      (typeof BigInt64Array !== 'undefined' && data instanceof BigInt64Array) ||
      (typeof BigUint64Array !== 'undefined' && data instanceof BigUint64Array)
    ) {
      throw new TypeError('Tensor data cannot be a BigInt typed array')
    }

    if (data instanceof Float32Array && data.length === count) {
      this.data = data.slice()
    } else if (Array.isArray(data) || (ArrayBuffer.isView(data) && !(data instanceof DataView))) {
      const arr = ArrayBuffer.isView(data) ? data : Array.from(data)
      if (arr.length !== count) {
        throw new Error(`Tensor data length ${arr.length} does not match shape (${count})`)
      }
      if (!ArrayBuffer.isView(arr)) {
        for (let i = 0; i < arr.length; i++) {
          if (typeof arr[i] !== 'number') {
            throw new TypeError(`Tensor data element at index ${i} must be a number`)
          }
        }
      }
      this.data = new Float32Array(arr)
    } else if (data == null) {
      this.data = new Float32Array(count)
    } else {
      throw new Error('Tensor data must be null, Float32Array, or array-like')
    }
    this.handle = null
  }

  static storageChannels(channels) {
    if (!Number.isFinite(channels)) {
      return 1
    }
    return Math.max(1, Math.floor(channels))
  }

  static fromArray(ctx, array, shape) {
    return new Tensor(ctx, array, shape)
  }

  read() {
    return this.data.slice()
  }

  readSync() {
    return this.read()
  }
}

export function markPresentationNormalized(tensor, normalized = true) {
  if (!tensor) {
    return tensor
  }
  try {
    tensor._presentationNormalized = Boolean(normalized)
  } catch (_) {
    /* ignore */
  }
  return tensor
}
