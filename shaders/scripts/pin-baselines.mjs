import crypto from 'node:crypto'
import { validateParityCase } from '../../scripts/lib/shader-parity-attestation.mjs'

// The fields a pin case shares with a parity case, which mean what they mean there.
const PARITY_FIELDS = ['effects', 'dsl', 'surface', 'resolution', 'settleMs', 'tiles', 'textureInputs', 'meshInputs', 'timeline', 'control', 'midiMessages', 'midiInputs']

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const ownProp = (obj, key) => (isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined)

function formatDiagnosticValue(value) {
    if (typeof value === 'symbol') return Symbol.prototype.toString.call(value)
    if (typeof value === 'bigint') return `${value}n`
    try {
        const json = JSON.stringify(value)
        if (json !== undefined) return json
    } catch {
        // Fall through for cyclic objects or throwing toJSON hooks.
    }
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

function sameResolution(left, right) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length === 0 || left.length !== right.length) return false
    for (let i = 0; i < left.length; i++) {
        if (!Object.hasOwn(left, i) || !Object.hasOwn(right, i)) return false
        const leftValue = left[i]
        const rightValue = right[i]
        if (typeof leftValue !== 'number' || typeof rightValue !== 'number') return false
        if (!Number.isFinite(leftValue) || !Number.isFinite(rightValue) || leftValue !== rightValue) return false
    }
    return true
}

/**
 * The problems of a pin case, checked as the attestation checks a parity case:
 * its parity-case fields go through validateParityCase, and its audio must be
 * "ramps" if it is set. A pin reads no control, so a timed case needs none.
 * The file a case comes from (a parity case, a cases file, the wide-gamut
 * corpus) defines the case's other fields, so by default they are left to it.
 * A caller that knows them all names them in otherFields: then any other field
 * is refused, as the validator refuses one, so that a misspelt timeline cannot
 * record an untimed case.
 * @param {object} pinCase - The case
 * @param {string} target - The effect ID the case renders. A pin case outside
 *   a cases file names none, and passes its last effect.
 * @param {string[]|null} [otherFields] - Every field of the case outside the
 *   parity case shape and audio, or null to leave them to the case's file
 * @returns {string[]}
 */
export function pinCaseErrors(pinCase, target, otherFields = null) {
    if (!isRecord(pinCase)) {
        return ['pin case must be a plain object']
    }
    if (otherFields !== null && !Array.isArray(otherFields)) {
        throw new TypeError('pinCaseErrors otherFields must be an array or null')
    }
    let validatedOtherFields = null
    if (otherFields) {
        validatedOtherFields = []
        for (let i = 0; i < otherFields.length; i++) {
            if (!Object.hasOwn(otherFields, i)) {
                throw new TypeError('pinCaseErrors otherFields entries must be non-empty strings without NUL bytes')
            }
            const entry = otherFields[i]
            if (typeof entry !== 'string' || !entry.trim() || entry.includes('\0')) {
                throw new TypeError('pinCaseErrors otherFields entries must be non-empty strings without NUL bytes')
            }
            validatedOtherFields.push(entry)
        }
    }
    const fields = {}
    for (const field of PARITY_FIELDS) {
        if (!Object.hasOwn(pinCase, field)) continue
        const value = pinCase[field]
        if (value !== undefined) {
            Object.defineProperty(fields, field, {
                value,
                writable: true,
                enumerable: true,
                configurable: true,
            })
        }
    }
    const ownControl = Object.hasOwn(fields, 'control') ? fields.control : undefined
    const errors = validateParityCase({ schemaVersion: 1, epsilon: 0, requireColorVariation: true, ...fields }, target)
        .filter((error) => !(ownControl === undefined && error.startsWith('parity case control ')))
    if (validatedOtherFields) {
        const known = new Set([...PARITY_FIELDS, 'schemaVersion', 'epsilon', 'requireColorVariation', 'audio', ...validatedOtherFields])
        for (const key of Object.keys(pinCase)) if (!known.has(key)) errors.push(`pin case has an unknown field ${key}`)
    }
    const hasAudio = Object.hasOwn(pinCase, 'audio')
    const audio = hasAudio ? pinCase.audio : undefined
    if (hasAudio && audio !== undefined && audio !== 'ramps') {
        errors.push(`pin case audio must be "ramps", not ${formatDiagnosticValue(audio)}`)
    }
    return errors
}

/**
 * Pin baselines, keyed by GPU.
 *
 * A pin is a hash of rendered bytes, and two GPUs do not render the same
 * bytes. So a baseline file holds one entry for each GPU it was recorded on,
 * under that GPU's ANGLE renderer string, as shaders/tests/corrective_baselines.js
 * keys its hashes. A GPU with no entry is refused: it gets one by recording it
 * on that machine.
 */

/**
 * The baseline a pin file holds for one GPU.
 * @param {object} pinFile - Parsed baseline file
 * @param {string} gpu - The GPU's ANGLE renderer string
 * @returns {{webgl2: object, webgpu: object}}
 */
export function baselineForGpu(pinFile, gpu) {
    if (typeof gpu !== 'string' || !gpu.trim() || gpu.includes('\0')) throw new Error('The GPU could not be identified, so no pin baseline applies')
    const rawBaselines = ownProp(pinFile, 'baselines')
    const baselines = isRecord(rawBaselines) ? rawBaselines : null
    const rawBaseline = baselines && Object.hasOwn(baselines, gpu) ? baselines[gpu] : null
    const baseline = isRecord(rawBaseline) ? rawBaseline : null
    if (!baseline) {
        const listed = Object.keys(baselines ?? {})
        throw new Error(`No pin baseline for this GPU: ${gpu}. ` +
            `The file lists ${listed.length ? listed.join('; ') : 'no GPU'}. ` +
            'Record one on this machine with --out.')
    }
    return baseline
}

export function withGpuBaseline(pinFile, pin) {
    if (pinFile !== null && pinFile !== undefined && !isRecord(pinFile)) {
        throw new TypeError('withGpuBaseline pinFile must be a plain object or nullish')
    }
    const pinGpu = ownProp(pin, 'gpu')
    if (!isRecord(pin) || typeof pinGpu !== 'string' || !pinGpu.trim() || pinGpu.includes('\0')) {
        throw new Error('The GPU could not be identified, so no pin baseline can be recorded')
    }
    const pinCase = ownProp(pin, 'case')
    if (typeof pinCase !== 'string' || !pinCase.trim() || pinCase.includes('\0')) {
        throw new TypeError('withGpuBaseline requires a non-empty pin.case string without NUL bytes')
    }
    const pinResolution = ownProp(pin, 'resolution')
    const sameCase = ownProp(pinFile, 'case') === pinCase &&
        sameResolution(ownProp(pinFile, 'resolution'), pinResolution)
    const baselines = {}
    const fileBaselines = ownProp(pinFile, 'baselines')
    if (sameCase && isRecord(fileBaselines)) {
        for (const [key, value] of Object.entries(fileBaselines)) {
            if (key !== '__proto__') Object.defineProperty(baselines, key, { value, enumerable: true, writable: true, configurable: true })
        }
    }
    if (pinGpu === '__proto__') {
        throw new Error('Refusing reserved GPU key "__proto__"')
    }
    Object.defineProperty(baselines, pinGpu, {
        value: { webgl2: ownProp(pin, 'webgl2'), webgpu: ownProp(pin, 'webgpu') },
        enumerable: true,
        writable: true,
        configurable: true,
    })
    return {
        case: pinCase,
        resolution: pinResolution,
        baselines,
    }
}

/**
 * Row order.
 *
 * A backend declares the order of the rows its readPixels() returns in its
 * readbackOrder: 'top-down' when row 0 is the top of the image, 'bottom-up'
 * when row 0 is the bottom. A backend that declares none returns them in its
 * legacy order: top-down on WebGL2, and bottom-up on WebGPU, whose surfaces
 * hold their bottom row first.
 *
 * Each frame of a pin records the order it was read in. A frame with no
 * readbackOrder was recorded before the backends declared one, and was read
 * in its backend's legacy order. A check compares a capture in the order of
 * the frame it is checked against, so a pinned frame keeps its bytes as its
 * evidence when a backend changes the order it reads in.
 */
export const READBACK_ORDERS = Object.freeze(['top-down', 'bottom-up'])
export const LEGACY_READBACK_ORDER = Object.freeze({ webgl2: 'top-down', webgpu: 'bottom-up' })

/**
 * The row order of a read-back: the order given, or the backend's legacy
 * order when none is given.
 * @param {string} backend - 'webgl2' or 'webgpu'
 * @param {string|null|undefined} declared - A backend's readbackOrder, or a frame's
 * @returns {'top-down'|'bottom-up'}
 */
export function readbackOrder(backend, declared) {
    if (typeof backend !== 'string' || !Object.hasOwn(LEGACY_READBACK_ORDER, backend)) {
        throw new Error(`Unknown backend ${formatDiagnosticValue(backend)}`)
    }
    if (declared === undefined || declared === null) return LEGACY_READBACK_ORDER[backend]
    if (typeof declared !== 'string' || !READBACK_ORDERS.includes(declared)) {
        throw new Error(`Unknown readback order ${formatDiagnosticValue(declared)} on ${backend}: it is 'top-down' or 'bottom-up'`)
    }
    return declared
}

/**
 * RGBA8 rows read in one row order, in another: the same bytes when the
 * orders agree, and a copy with its rows in reverse order when they differ.
 * @param {ArrayLike<number>} data - width * height * 4 bytes
 * @param {number} width
 * @param {number} height
 * @param {string} from - The order the rows are in
 * @param {string} to - The order wanted
 * @returns {Uint8Array}
 */
export function rowsInOrder(data, width, height, from, to) {
    if (typeof from !== 'string' || !READBACK_ORDERS.includes(from)) {
        throw new Error(`Unknown source readback order ${formatDiagnosticValue(from)}: it is 'top-down' or 'bottom-up'`)
    }
    if (typeof to !== 'string' || !READBACK_ORDERS.includes(to)) {
        throw new Error(`Unknown target readback order ${formatDiagnosticValue(to)}: it is 'top-down' or 'bottom-up'`)
    }
    if (
        !Number.isSafeInteger(width) ||
        width < 1 ||
        !Number.isSafeInteger(height) ||
        height < 1 ||
        width > Math.floor(Number.MAX_SAFE_INTEGER / 4) ||
        height > Math.floor(Number.MAX_SAFE_INTEGER / (width * 4))
    ) {
        throw new Error(`Invalid frame dimensions ${formatDiagnosticValue(width)} x ${formatDiagnosticValue(height)}`)
    }
    const isByteView = data instanceof Uint8Array || data instanceof Uint8ClampedArray
    if (!(Array.isArray(data) || isByteView)) {
        throw new TypeError('rowsInOrder requires array or Uint8Array/Uint8ClampedArray RGBA8 byte data')
    }
    if (isByteView && data.buffer?.detached) {
        throw new TypeError('rowsInOrder requires attached RGBA8 byte data')
    }
    const rowBytes = width * 4
    const expectedBytes = rowBytes * height
    if (data.length !== expectedBytes) {
        throw new Error(`${data.length} bytes are not ${width} x ${height} RGBA8 pixels`)
    }
    let bytes
    if (Array.isArray(data)) {
        bytes = new Uint8Array(expectedBytes)
        for (let i = 0; i < expectedBytes; i++) {
            if (!Object.hasOwn(data, i)) {
                throw new TypeError('rowsInOrder data array must not contain sparse holes')
            }
            const value = data[i]
            if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 255) {
                throw new TypeError('rowsInOrder data array elements must be byte integers in 0..255')
            }
            bytes[i] = value
        }
    } else {
        bytes = data instanceof Uint8Array ? data : Uint8Array.from(data)
    }
    if (from === to) return bytes
    const reversed = new Uint8Array(bytes.length)
    for (let y = 0; y < height; y++) reversed.set(bytes.subarray((height - 1 - y) * rowBytes, (height - y) * rowBytes), y * rowBytes)
    return reversed
}

const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')

/**
 * A captured frame against its pinned frame, compared in the pinned frame's
 * row order.
 * @param {string} backend - 'webgl2' or 'webgpu'
 * @param {object|undefined} before - The pinned frame
 * @param {{width: number, height: number, nonzeroRgbPixels: number, uniqueColors: number,
 *   data: ArrayLike<number>, readbackOrder?: string}} capture - The frame read now,
 *   with the order it was read in
 * @returns {{status: 'IDENTICAL'|'CHANGED', sha256: string, readOrder: string,
 *   pinnedOrder: string, rowsReversed: boolean}} sha256 is the capture's digest
 *   in the pinned order. rowsReversed tells a changed frame that is the pinned
 *   image upside down, at the pinned size and counts. It still fails.
 */
export function compareFrame(backend, before, capture) {
    if (!isRecord(capture)) {
        throw new TypeError('compareFrame requires a capture object')
    }
    if (before !== undefined && before !== null && !isRecord(before)) {
        throw new TypeError('compareFrame before must be an object or nullish')
    }
    const pinnedOrder = readbackOrder(backend, ownProp(before, 'readbackOrder'))
    const readOrder = readbackOrder(backend, ownProp(capture, 'readbackOrder'))
    const captureData = ownProp(capture, 'data')
    const captureWidth = ownProp(capture, 'width')
    const captureHeight = ownProp(capture, 'height')
    const bytes = rowsInOrder(captureData, captureWidth, captureHeight, readOrder, pinnedOrder)
    const sha256 = digest(bytes)
    const beforeSha256 = ownProp(before, 'sha256')
    const status = beforeSha256 === sha256 ? 'IDENTICAL' : 'CHANGED'
    const rowsReversed = status === 'CHANGED' && beforeSha256 === digest(rowsInOrder(bytes, captureWidth, captureHeight, 'top-down', 'bottom-up')) &&
        ownProp(before, 'width') === captureWidth && ownProp(before, 'height') === captureHeight &&
        ownProp(before, 'nonzeroRgbPixels') === ownProp(capture, 'nonzeroRgbPixels') && ownProp(before, 'uniqueColors') === ownProp(capture, 'uniqueColors')
    return { status, sha256, readOrder, pinnedOrder, rowsReversed }
}
