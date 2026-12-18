import crypto from 'node:crypto'
import { validateParityCase } from '../../scripts/lib/shader-parity-attestation.mjs'

// The fields a pin case shares with a parity case, which mean what they mean there.
const PARITY_FIELDS = ['effects', 'dsl', 'surface', 'resolution', 'settleMs', 'tiles', 'textureInputs', 'meshInputs', 'timeline', 'control', 'midiMessages', 'midiInputs']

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
    if (!pinCase || typeof pinCase !== 'object' || Array.isArray(pinCase)) {
        return ['pin case must be a plain object']
    }
    if (otherFields !== null && !Array.isArray(otherFields)) {
        throw new TypeError('pinCaseErrors otherFields must be an array or null')
    }
    if (otherFields && otherFields.some((field) => typeof field !== 'string' || !field.trim())) {
        throw new TypeError('pinCaseErrors otherFields entries must be non-empty strings')
    }
    const fields = Object.fromEntries(
        PARITY_FIELDS
            .filter((field) => Object.hasOwn(pinCase, field) && pinCase[field] !== undefined)
            .map((field) => [field, pinCase[field]])
    )
    const errors = validateParityCase({ schemaVersion: 1, epsilon: 0, requireColorVariation: true, ...fields }, target)
        .filter((error) => !(pinCase.control === undefined && error.startsWith('parity case control ')))
    if (otherFields) {
        const known = new Set([...PARITY_FIELDS, 'schemaVersion', 'epsilon', 'requireColorVariation', 'audio', ...otherFields])
        for (const key of Object.keys(pinCase)) if (!known.has(key)) errors.push(`pin case has an unknown field ${key}`)
    }
    if (Object.hasOwn(pinCase, 'audio') && pinCase.audio !== undefined && pinCase.audio !== 'ramps') {
        errors.push(`pin case audio must be "ramps", not ${JSON.stringify(pinCase.audio)}`)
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
    if (typeof gpu !== 'string' || !gpu) throw new Error('The GPU could not be identified, so no pin baseline applies')
    const baselines = pinFile?.baselines && typeof pinFile.baselines === 'object' && !Array.isArray(pinFile.baselines)
        ? pinFile.baselines
        : null
    const rawBaseline = baselines && Object.hasOwn(baselines, gpu) ? baselines[gpu] : null
    const baseline = rawBaseline && typeof rawBaseline === 'object' && !Array.isArray(rawBaseline) ? rawBaseline : null
    if (!baseline) {
        const listed = Object.keys(baselines ?? {})
        throw new Error(`No pin baseline for this GPU: ${gpu}. ` +
            `The file lists ${listed.length ? listed.join('; ') : 'no GPU'}. ` +
            'Record one on this machine with --out.')
    }
    return baseline
}

export function withGpuBaseline(pinFile, pin) {
    if (pinFile !== null && pinFile !== undefined && (typeof pinFile !== 'object' || Array.isArray(pinFile))) {
        throw new TypeError('withGpuBaseline pinFile must be a plain object or nullish')
    }
    if (!pin || typeof pin !== 'object' || Array.isArray(pin) || typeof pin.gpu !== 'string' || !pin.gpu.trim()) {
        throw new Error('The GPU could not be identified, so no pin baseline can be recorded')
    }
    if (typeof pin.case !== 'string' || !pin.case.trim()) {
        throw new TypeError('withGpuBaseline requires a non-empty pin.case string')
    }
    const sameCase = pinFile?.case === pin.case &&
        JSON.stringify(pinFile?.resolution) === JSON.stringify(pin.resolution)
    const baselines = {}
    if (sameCase && pinFile?.baselines && typeof pinFile.baselines === 'object' && !Array.isArray(pinFile.baselines)) {
        for (const [key, value] of Object.entries(pinFile.baselines)) {
            if (key !== '__proto__') Object.defineProperty(baselines, key, { value, enumerable: true, writable: true, configurable: true })
        }
    }
    if (pin.gpu === '__proto__') {
        throw new Error('Refusing reserved GPU key "__proto__"')
    }
    Object.defineProperty(baselines, pin.gpu, {
        value: { webgl2: pin.webgl2, webgpu: pin.webgpu },
        enumerable: true,
        writable: true,
        configurable: true,
    })
    return {
        case: pin.case,
        resolution: pin.resolution,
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
    if (!Object.hasOwn(LEGACY_READBACK_ORDER, backend)) throw new Error(`Unknown backend ${JSON.stringify(backend)}`)
    if (declared === undefined || declared === null) return LEGACY_READBACK_ORDER[backend]
    if (!READBACK_ORDERS.includes(declared)) {
        throw new Error(`Unknown readback order ${JSON.stringify(declared)} on ${backend}: it is 'top-down' or 'bottom-up'`)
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
    if (!READBACK_ORDERS.includes(from)) {
        throw new Error(`Unknown source readback order ${JSON.stringify(from)}: it is 'top-down' or 'bottom-up'`)
    }
    if (!READBACK_ORDERS.includes(to)) {
        throw new Error(`Unknown target readback order ${JSON.stringify(to)}: it is 'top-down' or 'bottom-up'`)
    }
    if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
        throw new Error(`Invalid frame dimensions ${width} x ${height}`)
    }
    if (!(Array.isArray(data) || (ArrayBuffer.isView(data) && !(data instanceof DataView)))) {
        throw new TypeError('rowsInOrder requires array or typed-array RGBA8 byte data')
    }
    const bytes = data instanceof Uint8Array ? data : Uint8Array.from(data)
    const rowBytes = width * 4
    if (bytes.length !== rowBytes * height) throw new Error(`${bytes.length} bytes are not ${width} x ${height} RGBA8 pixels`)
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
    if (!capture || typeof capture !== 'object' || Array.isArray(capture)) {
        throw new TypeError('compareFrame requires a capture object')
    }
    if (before !== undefined && before !== null && (typeof before !== 'object' || Array.isArray(before))) {
        throw new TypeError('compareFrame before must be an object or nullish')
    }
    const pinnedOrder = readbackOrder(backend, before?.readbackOrder)
    const readOrder = readbackOrder(backend, capture.readbackOrder)
    const bytes = rowsInOrder(capture.data, capture.width, capture.height, readOrder, pinnedOrder)
    const sha256 = digest(bytes)
    const status = before?.sha256 === sha256 ? 'IDENTICAL' : 'CHANGED'
    const rowsReversed = status === 'CHANGED' && before?.sha256 === digest(rowsInOrder(bytes, capture.width, capture.height, 'top-down', 'bottom-up')) &&
        before.width === capture.width && before.height === capture.height &&
        before.nonzeroRgbPixels === capture.nonzeroRgbPixels && before.uniqueColors === capture.uniqueColors
    return { status, sha256, readOrder, pinnedOrder, rowsReversed }
}
