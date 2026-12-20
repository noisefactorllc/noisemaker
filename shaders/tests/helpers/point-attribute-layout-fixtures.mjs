/**
 * Canonical fixtures for versioned typed-point attribute layout tests.
 *
 * - `layout-v1-roundtrip`: version 1 layout with built-in attributes (`xyz`,
 *   `vel`, `legacyRgba`, `ids`) and two unknown custom attributes, one
 *   `rgba32f` (`customSignal`) and one `rgba8` (`customFlags`), each with a
 *   non-zero `defaultValue`, stored as `assets/*.bin` files in a v2 package.
 * - `layout-mismatch`: the same package with exactly one change per variant:
 *   1. `changed-attribute-format`
 *   2. `missing-payload`
 *   3. `wrong-payload-size`
 *   4. `unsupported-layout-version`
 *   5. `duplicate-attribute-name`
 */

import {
    MAX_POINT_BIRTH_ID,
    MAX_POINT_OBJECT_ID,
    encodePointIdLimbs,
} from '../../src/runtime/point-resource.js'
import { encodePointAttributePayload } from '../../src/portable/point-attribute-layout.js'

export const POINT_LAYOUT_GLSL = '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main() { fragColor = vec4(1.0); }\n'
export const POINT_LAYOUT_WGSL = '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }\n'

export const CUSTOM_SIGNAL_DEFAULT = Object.freeze([0.25, -0.5, 1.5, 2.0])
export const CUSTOM_FLAGS_DEFAULT = Object.freeze([17, 34, 51, 255])

const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isRecord(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)
const ownOrDefault = (obj, key, fallback) => {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}
function formatLabel(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return '[unprintable]'
    }
}

function assertTuple4(value, name) {
    if (!Array.isArray(value) || value.length !== 4) {
        throw new TypeError(`${name} must be a 4-element finite numeric array`)
    }
    for (let i = 0; i < 4; i++) {
        if (!Object.prototype.hasOwnProperty.call(value, i) || typeof value[i] !== 'number' || !Number.isFinite(value[i])) {
            throw new TypeError(`${name} must be a 4-element finite numeric array`)
        }
    }
}

function assertByteTuple4(value, name) {
    assertTuple4(value, name)
    for (let i = 0; i < 4; i++) {
        if (!Number.isInteger(value[i]) || value[i] < 0 || value[i] > 255) {
            throw new RangeError(`${name} elements must be integer bytes in [0, 255]`)
        }
    }
}

export function buildLayoutV1RoundtripFixture(options = {}) {
    if (!isRecord(options)) {
        throw new TypeError('buildLayoutV1RoundtripFixture options must be a plain object')
    }
    const width = ownOrDefault(options, 'width', 4)
    const height = ownOrDefault(options, 'height', 4)
    if (!Number.isSafeInteger(width) || width < 1) {
        throw new RangeError(`width must be a positive safe integer (got ${formatLabel(width)})`)
    }
    if (!Number.isSafeInteger(height) || height < 1) {
        throw new RangeError(`height must be a positive safe integer (got ${formatLabel(height)})`)
    }
    const slots = width * height
    if (!Number.isSafeInteger(slots) || !Number.isSafeInteger(slots * 4) || slots < 2) {
        throw new RangeError('width * height must provide at least 2 slots within safe buffer bounds')
    }
    const capacity = ownOrDefault(options, 'capacity', Math.max(1, slots - 2))
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > slots) {
        throw new RangeError(`capacity must be a safe integer in [1, ${slots}]`)
    }
    const objectId = ownOrDefault(options, 'objectId', 7)
    if (!Number.isSafeInteger(objectId) || objectId < 0 || objectId > MAX_POINT_OBJECT_ID) {
        throw new RangeError(`objectId must be a safe integer in [0, ${MAX_POINT_OBJECT_ID}]`)
    }
    const centerColor = ownOrDefault(options, 'centerColor', [255, 0, 0, 255])
    assertByteTuple4(centerColor, 'centerColor')
    const func = ownOrDefault(options, 'func', 'pointLayoutRoundtrip')
    if (typeof func !== 'string' || !func.trim() || func.includes('\0')) {
        throw new TypeError('func must be a non-empty string without NUL bytes')
    }
    const space = ownOrDefault(options, 'space', 'agent')
    if (typeof space !== 'string' || !space.trim() || space.includes('\0')) {
        throw new TypeError('space must be a non-empty string without NUL bytes')
    }
    const customSignalDefault = ownOrDefault(options, 'customSignalDefault', [...CUSTOM_SIGNAL_DEFAULT])
    const customFlagsDefault = ownOrDefault(options, 'customFlagsDefault', [...CUSTOM_FLAGS_DEFAULT])
    const customSignalSlot0 = ownOrDefault(options, 'customSignalSlot0', [11.25, -22.5, 33.75, 44.125])
    const customFlagsSlot0 = ownOrDefault(options, 'customFlagsSlot0', [101, 102, 103, 254])
    const customSignalSlot1 = ownOrDefault(options, 'customSignalSlot1', [-7.5, 8.25, -9.125, 10.5])
    const customFlagsSlot1 = ownOrDefault(options, 'customFlagsSlot1', [201, 202, 203, 128])
    for (const [label, tuple] of [
        ['customSignalDefault', customSignalDefault],
        ['customSignalSlot0', customSignalSlot0],
        ['customSignalSlot1', customSignalSlot1],
    ]) {
        assertTuple4(tuple, label)
    }
    for (const [label, tuple] of [
        ['customFlagsDefault', customFlagsDefault],
        ['customFlagsSlot0', customFlagsSlot0],
        ['customFlagsSlot1', customFlagsSlot1],
    ]) {
        assertByteTuple4(tuple, label)
    }
    const centerSlot = ownOrDefault(options, 'centerSlot', 2)
    const secondarySlot = ownOrDefault(options, 'secondarySlot', slots > 5 ? 5 : 1)
    if (!Number.isSafeInteger(centerSlot) || centerSlot < 0 || centerSlot >= slots) {
        throw new RangeError(`centerSlot must be a safe integer in [0, ${slots - 1}]`)
    }
    if (!Number.isSafeInteger(secondarySlot) || secondarySlot < 0 || secondarySlot >= slots) {
        throw new RangeError(`secondarySlot must be a safe integer in [0, ${slots - 1}]`)
    }
    if (centerSlot === secondarySlot) {
        throw new RangeError('centerSlot and secondarySlot must be distinct')
    }

    const xyz = new Float32Array(slots * 4)
    const vel = new Float32Array(slots * 4)
    const legacyRgba = new Uint8Array(slots * 4)
    const ids = new Float32Array(slots * 4)
    const customSignal = new Float32Array(slots * 4)
    const customFlags = new Uint8Array(slots * 4)

    for (let slot = 0; slot < slots; slot++) {
        customSignal.set(customSignalDefault, slot * 4)
        customFlags.set(customFlagsDefault, slot * 4)
    }

    // Slot centerSlot: alive (W = 1), visible at camera center [0, 0, 20]
    xyz.set([0, 0, 20, 1], centerSlot * 4)
    vel.set([1.25, -2.5, 0.375, -0.125], centerSlot * 4)
    legacyRgba.set(centerColor, centerSlot * 4)
    encodePointIdLimbs(objectId, 0, ids, centerSlot * 4)
    customSignal.set(customSignalSlot0, centerSlot * 4)
    customFlags.set(customFlagsSlot0, centerSlot * 4)

    // Slot secondarySlot: respawn-marked (W = 2), offscreen, exercises boundary 32/48-bit IDs
    xyz.set([120, -15, -10, 2], secondarySlot * 4)
    vel.set([-3.5, 4.25, 0.5, 0.75], secondarySlot * 4)
    legacyRgba.set([0, 0, 255, 255], secondarySlot * 4)
    encodePointIdLimbs(MAX_POINT_OBJECT_ID, MAX_POINT_BIRTH_ID, ids, secondarySlot * 4)
    customSignal.set(customSignalSlot1, secondarySlot * 4)
    customFlags.set(customFlagsSlot1, secondarySlot * 4)

    const layout = {
        version: 1,
        kind: 'points',
        width,
        height,
        capacity,
        space,
        localTransform: [
            1, 0, 0, 0,
            0, 1, 0, 0,
            0, 0, 1, 0,
            0, 0, 0, 1,
        ],
        objectId,
        attributes: [
            { name: 'xyz', format: 'rgba32f', role: 'position-liveness', defaultValue: [0, 0, 0, 0], asset: 'assets/points-xyz.bin' },
            { name: 'vel', format: 'rgba32f', role: 'velocity', defaultValue: [0, 0, 0, 0], asset: 'assets/points-vel.bin' },
            { name: 'legacyRgba', format: 'rgba8', role: 'legacy-premul-srgb', defaultValue: [0, 0, 0, 0], asset: 'assets/points-legacyRgba.bin' },
            { name: 'ids', format: 'rgba32f', role: 'identity-limbs', defaultValue: [0, 0, 0, 0], asset: 'assets/points-ids.bin' },
            { name: 'customSignal', format: 'rgba32f', role: 'custom', defaultValue: [...customSignalDefault], asset: 'assets/points-customSignal.bin' },
            { name: 'customFlags', format: 'rgba8', role: 'custom', defaultValue: [...customFlagsDefault], asset: 'assets/points-customFlags.bin' },
        ],
    }

    const definition = {
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'Layout V1 Roundtrip',
        func,
        pointAttributeLayout: layout,
        passes: {
            main: {
                program: 'main',
                inputs: {},
                outputs: { fragColor: 'outputTex' },
            },
        },
    }

    const payloads = {
        'assets/points-xyz.bin': encodePointAttributePayload(xyz, 'rgba32f'),
        'assets/points-vel.bin': encodePointAttributePayload(vel, 'rgba32f'),
        'assets/points-legacyRgba.bin': encodePointAttributePayload(legacyRgba, 'rgba8'),
        'assets/points-ids.bin': encodePointAttributePayload(ids, 'rgba32f'),
        'assets/points-customSignal.bin': encodePointAttributePayload(customSignal, 'rgba32f'),
        'assets/points-customFlags.bin': encodePointAttributePayload(customFlags, 'rgba8'),
    }

    const encoder = new TextEncoder()
    const files = new Map([
        ['definition.json', encoder.encode(`${JSON.stringify(definition, null, 2)}\n`)],
        ['glsl/main.glsl', encoder.encode(POINT_LAYOUT_GLSL)],
        ['wgsl/main.wgsl', encoder.encode(POINT_LAYOUT_WGSL)],
        ...Object.entries(payloads).map(([assetPath, bytes]) => [assetPath, new Uint8Array(bytes)]),
    ])

    return {
        files,
        definition,
        layout,
        payloads,
        buffers: { xyz, vel, legacyRgba, ids, customSignal, customFlags },
        centerSlot,
        secondarySlot,
    }
}

function clonePackageFiles(files) {
    const out = new Map()
    for (const [key, bytes] of files) {
        if (typeof key !== 'string' || !key.trim() || key.includes('\0')) {
            throw new TypeError('package file keys must be non-empty strings without NUL bytes')
        }
        if (ArrayBuffer.isView(bytes) && bytes.buffer?.detached) {
            throw new TypeError(`package file ${key} must not use a detached ArrayBuffer`)
        }
        if (!(bytes instanceof Uint8Array)) {
            throw new TypeError(`package file ${key} must be a Uint8Array`)
        }
        out.set(key, new Uint8Array(bytes))
    }
    return out
}

function mutateDefinition(files, mutator) {
    const next = clonePackageFiles(files)
    const def = JSON.parse(new TextDecoder().decode(next.get('definition.json')))
    mutator(def)
    next.set('definition.json', new TextEncoder().encode(`${JSON.stringify(def, null, 2)}\n`))
    return next
}

/**
 * Build the five canonical single-change `layout-mismatch` variants from a
 * `layout-v1-roundtrip` package file map.
 */
export function buildLayoutMismatchVariants(baseFiles) {
    if (!(baseFiles instanceof Map)) {
        throw new TypeError('buildLayoutMismatchVariants requires a Map of package files')
    }
    for (const required of ['definition.json', 'assets/points-customFlags.bin']) {
        if (!baseFiles.has(required)) {
            throw new Error(`buildLayoutMismatchVariants missing required package file: ${required}`)
        }
    }
    return [
        {
            name: 'changed-attribute-format',
            expectedCode: 'attribute-format-mismatch',
            expectedPath: 'pointAttributeLayout.attributes.2.format',
            files: mutateDefinition(baseFiles, (def) => {
                def.pointAttributeLayout.attributes[2].format = 'rgba32f'
            }),
        },
        {
            name: 'missing-payload',
            expectedCode: 'missing-attribute-payload',
            expectedPath: 'pointAttributeLayout.attributes.4.asset',
            files: (() => {
                const next = clonePackageFiles(baseFiles)
                next.delete('assets/points-customSignal.bin')
                return next
            })(),
        },
        {
            name: 'wrong-payload-size',
            expectedCode: 'attribute-payload-size-mismatch',
            expectedPath: 'pointAttributeLayout.attributes.5.asset',
            files: (() => {
                const next = clonePackageFiles(baseFiles)
                const orig = next.get('assets/points-customFlags.bin')
                if (orig.byteLength < 4) {
                    throw new RangeError('assets/points-customFlags.bin must contain at least 4 bytes')
                }
                next.set('assets/points-customFlags.bin', orig.slice(0, orig.byteLength - 4))
                return next
            })(),
        },
        {
            name: 'unsupported-layout-version',
            expectedCode: 'unsupported-layout-version',
            expectedPath: 'pointAttributeLayout.version',
            files: mutateDefinition(baseFiles, (def) => {
                def.pointAttributeLayout.version = 2
            }),
        },
        {
            name: 'duplicate-attribute-name',
            expectedCode: 'duplicate-attribute-name',
            expectedPath: 'pointAttributeLayout.attributes.5.name',
            files: mutateDefinition(baseFiles, (def) => {
                def.pointAttributeLayout.attributes[5].name = 'customSignal'
            }),
        },
    ]
}

/**
 * Additional single-change and replacement-boundary negative fixtures:
 * - unknown top-level field still fails `unknown-field`
 * - custom attribute format changed to a disallowed non-RGBA format (`rgba16f`)
 * - standalone-valid package whose custom attribute `customFlags` changed from
 *   `rgba8` to `rgba32f` (with a matching `rgba32f` payload) so standalone load
 *   passes while replacement against a live `rgba8` resource refuses with
 *   `attribute-format-mismatch`.
 */
export function buildExtraLayoutNegativeVariants(baseFiles, width, height) {
    if (!(baseFiles instanceof Map)) {
        throw new TypeError('buildExtraLayoutNegativeVariants requires a Map of package files')
    }
    if (!baseFiles.has('definition.json')) {
        throw new Error('buildExtraLayoutNegativeVariants missing required package file: definition.json')
    }
    if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1 ||
        !Number.isSafeInteger(width * height) || !Number.isSafeInteger(width * height * 4)) {
        throw new RangeError('buildExtraLayoutNegativeVariants requires positive safe-integer width and height')
    }
    const unknownTopLevel = mutateDefinition(baseFiles, (def) => {
        def.outputIds = 'global_ids'
    })

    const disallowedFormat = mutateDefinition(baseFiles, (def) => {
        def.pointAttributeLayout.attributes[4].format = 'rgba16f'
    })

    const customFormatSingleChange = mutateDefinition(baseFiles, (def) => {
        def.pointAttributeLayout.attributes[5].format = 'rgba32f'
    })

    const customFormatStandaloneValid = mutateDefinition(baseFiles, (def) => {
        def.pointAttributeLayout.attributes[5].format = 'rgba32f'
    })
    customFormatStandaloneValid.set(
        'assets/points-customFlags.bin',
        encodePointAttributePayload(new Float32Array(width * height * 4), 'rgba32f')
    )

    return {
        unknownTopLevel,
        disallowedFormat,
        customFormatSingleChange,
        customFormatStandaloneValid,
    }
}
