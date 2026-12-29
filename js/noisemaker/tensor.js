const typedArrayToStringTag = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
)?.get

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
    const rawHeight = Object.hasOwn(shape, 0) ? shape[0] : undefined
    const rawWidth = Object.hasOwn(shape, 1) ? shape[1] : undefined
    const rawChannels = Object.hasOwn(shape, 2) ? shape[2] : undefined
    if (!Number.isFinite(rawHeight) || rawHeight <= 0) {
      throw new Error(`Invalid height in shape: ${formatShapeValue(rawHeight)}. Height must be a positive finite number.`)
    }
    if (!Number.isFinite(rawWidth) || rawWidth <= 0) {
      throw new Error(`Invalid width in shape: ${formatShapeValue(rawWidth)}. Width must be a positive finite number.`)
    }
    if (!Number.isFinite(rawChannels) || rawChannels <= 0) {
      throw new Error(`Invalid channels in shape: ${formatShapeValue(rawChannels)}. Channels must be a positive finite number.`)
    }

    const height = Math.max(1, Math.floor(rawHeight))
    const width = Math.max(1, Math.floor(rawWidth))
    const channels = Math.max(1, Math.floor(rawChannels))
    this.ctx = ctx || null
    this.shape = [height, width, channels]
    const count = height * width * channels

    // Additional validation for count
    if (!Number.isSafeInteger(count) || count <= 0) {
      throw new Error(`Invalid tensor size: ${count} (height=${height}, width=${width}, channels=${channels}). Total size must be a positive safe integer.`)
    }

    const typedTag =
      ArrayBuffer.isView(data) && typedArrayToStringTag
        ? typedArrayToStringTag.call(data)
        : undefined
    if (typedTag === 'BigInt64Array' || typedTag === 'BigUint64Array') {
      throw new TypeError('Tensor data cannot be a BigInt typed array')
    }
    if (typedTag !== undefined && data.buffer?.detached) {
      throw new TypeError('Tensor data buffer is detached')
    }

    if (typedTag === 'Float32Array' && data.length === count) {
      this.data = new Float32Array(data)
    } else if (Array.isArray(data)) {
      if (data.length !== count) {
        throw new Error(`Tensor data length ${data.length} does not match shape (${count})`)
      }
      const out = new Float32Array(count)
      for (let i = 0; i < count; i++) {
        const value = Object.hasOwn(data, i) ? data[i] : undefined
        if (typeof value !== 'number') {
          throw new TypeError(`Tensor data element at index ${i} must be a number`)
        }
        out[i] = value
      }
      this.data = out
    } else if (typedTag !== undefined) {
      if (data.length !== count) {
        throw new Error(`Tensor data length ${data.length} does not match shape (${count})`)
      }
      this.data = new Float32Array(data)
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
