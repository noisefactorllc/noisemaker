/**
 * Versioned typed-point attribute layout declaration and payload validation
 * for Portable version 2 effect packages.
 *
 * A version 1 `pointAttributeLayout` describes a typed point resource's kind,
 * backing dimensions, logical capacity, optional header metadata, and ordered
 * RGBA attribute list (built-in attributes plus any unknown caller-declared
 * custom attributes). Each attribute carries its name, RGBA format
 * (`rgba32f` or `rgba8`), role, 4-element `defaultValue` tuple, and optional
 * `assets/*.bin` payload path.
 *
 * All validation functions are pure, deterministic, side-effect-free, and
 * never execute package data or mutate their inputs.
 */

import {
    IDENTIFIER_PATTERN,
    POINT_ATTRIBUTE_ENTRY_KEYS,
    POINT_ATTRIBUTE_FORMATS,
    POINT_ATTRIBUTE_KINDS,
    POINT_ATTRIBUTE_LAYOUT_KEYS,
    POINT_ATTRIBUTE_LAYOUT_VERSION,
    POINT_ATTRIBUTE_ROLES,
    RESERVED_KEYS,
} from './grammar.js'

const IDENTIFIER = new RegExp(IDENTIFIER_PATTERN)
const MAX_OBJECT_ID = 0xFFFFFFFF
const MAX_SAFE_ARRAY_LENGTH = 0xFFFFFFFF
const DEVICE_NAME = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(\.|$)/i
const endianProbe = new Uint32Array(1)
endianProbe[0] = 1
const IS_LITTLE_ENDIAN = new Uint8Array(endianProbe.buffer)[0] === 1
const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag)?.get
const TYPED_ARRAY_BUFFER = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'buffer')?.get
const TYPED_ARRAY_BYTE_OFFSET = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteOffset')?.get
const TYPED_ARRAY_BYTE_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteLength')?.get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length')?.get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at
const ARRAY_BUFFER_DETACHED = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached')?.get
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const MAP_FOR_EACH = Map.prototype.forEach
const SET_HAS = Set.prototype.has
const SET_ADD = Set.prototype.add
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size')?.get

function isBufferDetached(buffer) {
    if (!buffer || typeof buffer !== 'object') return false
    if (ARRAY_BUFFER_DETACHED) {
        try {
            return Boolean(ARRAY_BUFFER_DETACHED.call(buffer))
        } catch {
            return false
        }
    }
    return Boolean(buffer.detached)
}

function inspectTypedArray(value, expectedTag) {
    if (value === null || typeof value !== 'object' || !TYPED_ARRAY_TAG || !TYPED_ARRAY_AT) return { match: false }
    let tag
    try {
        tag = TYPED_ARRAY_TAG.call(value)
    } catch {
        return { match: false }
    }
    if (tag !== expectedTag) return { match: false }
    try {
        TYPED_ARRAY_AT.call(value, 0)
        const buffer = TYPED_ARRAY_BUFFER.call(value)
        if (isBufferDetached(buffer)) return { match: true, detached: true }
        return {
            match: true,
            detached: false,
            buffer,
            byteOffset: TYPED_ARRAY_BYTE_OFFSET.call(value),
            byteLength: TYPED_ARRAY_BYTE_LENGTH.call(value),
            length: TYPED_ARRAY_LENGTH.call(value),
        }
    } catch {
        return { match: true, detached: true }
    }
}

function isMap(value) {
    if (value === null || typeof value !== 'object') return false
    if (value instanceof Map) return true
    if (!MAP_SIZE) return false
    try {
        MAP_SIZE.call(value)
        return true
    } catch {
        return false
    }
}

function isCrossRealmObjectPrototype(proto) {
    if (proto === null || Object.getPrototypeOf(proto) !== null) return false
    const ctorDesc = Object.getOwnPropertyDescriptor(proto, 'constructor')
    return Boolean(
        ctorDesc &&
        Object.hasOwn(ctorDesc, 'value') &&
        typeof ctorDesc.value === 'function' &&
        ctorDesc.value.prototype === proto
    )
}

export const BUILTIN_POINT_ATTRIBUTE_SPECS = /* @__PURE__ */ Object.freeze({
    xyz: Object.freeze({
        format: 'rgba32f',
        role: 'position-liveness',
        required: true,
        requiredForGaussian: true,
        gaussianOnly: false,
        defaultValue: Object.freeze([0, 0, 0, 0]),
    }),
    vel: Object.freeze({
        format: 'rgba32f',
        role: 'velocity',
        required: true,
        requiredForGaussian: true,
        gaussianOnly: false,
        defaultValue: Object.freeze([0, 0, 0, 0]),
    }),
    legacyRgba: Object.freeze({
        format: 'rgba8',
        role: 'legacy-premul-srgb',
        required: true,
        requiredForGaussian: true,
        gaussianOnly: false,
        defaultValue: Object.freeze([0, 0, 0, 0]),
    }),
    ids: Object.freeze({
        format: 'rgba32f',
        role: 'identity-limbs',
        required: true,
        requiredForGaussian: true,
        gaussianOnly: false,
        defaultValue: Object.freeze([0, 0, 0, 0]),
    }),
    linearColor: Object.freeze({
        format: 'rgba32f',
        role: 'straight-linear-color',
        required: false,
        requiredForGaussian: true,
        gaussianOnly: false,
        defaultValue: Object.freeze([0, 0, 0, 0]),
    }),
    scale: Object.freeze({
        format: 'rgba32f',
        role: 'gaussian-scale',
        required: false,
        requiredForGaussian: true,
        gaussianOnly: true,
        defaultValue: Object.freeze([1, 1, 1, 0]),
    }),
    rotation: Object.freeze({
        format: 'rgba32f',
        role: 'gaussian-rotation',
        required: false,
        requiredForGaussian: true,
        gaussianOnly: true,
        defaultValue: Object.freeze([0, 0, 0, 1]),
    }),
})

export const CORE_REQUIRED_POINT_ATTRIBUTES = /* @__PURE__ */ Object.freeze(['xyz', 'vel', 'legacyRgba', 'ids'])
export const GAUSSIAN_REQUIRED_POINT_ATTRIBUTES = /* @__PURE__ */ Object.freeze([
    'xyz',
    'vel',
    'legacyRgba',
    'ids',
    'linearColor',
    'scale',
    'rotation',
])

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function safeArrayLength(array) {
    if (!Array.isArray(array)) return -1
    const len = array.length
    return Number.isSafeInteger(len) && len >= 0 && len <= MAX_SAFE_ARRAY_LENGTH ? len : -1
}

function appendOwnArrayItem(target, value) {
    Object.defineProperty(target, target.length, {
        __proto__: null,
        value,
        enumerable: true,
        writable: true,
        configurable: true,
    })
}

function joinOwnStrings(parts, separator) {
    let out = ''
    for (let i = 0; i < parts.length; i++) {
        if (i > 0) out += separator
        out += parts[i]
    }
    return out
}

function containsString(list, needle) {
    for (let i = 0; i < list.length; i++) {
        if (list[i] === needle) return true
    }
    return false
}

export class PointAttributeLayoutError extends Error {
    constructor(diagnostics, message = null) {
        const list = []
        const count = safeArrayLength(diagnostics)
        if (count > 0) {
            for (let i = 0; i < count; i++) {
                if (!Object.hasOwn(diagnostics, i)) continue
                const entry = diagnostics[i]
                const rawCode = ownProp(entry, 'code')
                const rawPath = ownProp(entry, 'path')
                const rawMessage = ownProp(entry, 'message')
                appendOwnArrayItem(list, {
                    code: typeof rawCode === 'string' && rawCode ? rawCode : (rawCode ? formatValue(rawCode) : 'invalid-point-attribute-layout'),
                    path: typeof rawPath === 'string' ? rawPath : '',
                    message: typeof rawMessage === 'string' ? rawMessage : 'invalid point attribute layout',
                })
            }
        }
        if (list.length === 0) {
            appendOwnArrayItem(list, { code: 'invalid-point-attribute-layout', path: 'pointAttributeLayout', message: message || 'invalid point attribute layout' })
        }
        const summaryParts = []
        for (let i = 0; i < list.length; i++) {
            const entry = list[i]
            appendOwnArrayItem(summaryParts, entry.path ? `${entry.message} (${entry.path})` : entry.message)
        }
        const summary = message || `Point attribute layout: ${joinOwnStrings(summaryParts, '; ')}`
        super(summary)
        this.name = 'PointAttributeLayoutError'
        this.code = list[0].code
        this.diagnostics = list
    }
}

function diagnostic(code, path, message) {
    return { code, path, message }
}

function isPlainRecord(value) {
    try {
        if (value === null || typeof value !== 'object' || Array.isArray(value) || ArrayBuffer.isView(value)) return false
        const proto = Object.getPrototypeOf(value)
        return proto === Object.prototype || proto === null || isCrossRealmObjectPrototype(proto)
    } catch {
        return false
    }
}

function formatValue(value) {
    if (typeof value === 'bigint') return `${value}n`
    if (typeof value === 'symbol') return value.toString()
    try {
        const json = JSON.stringify(value)
        if (json !== undefined) return json
    } catch {
        // Fall through to String().
    }
    try {
        return String(value)
    } catch {
        return typeof value
    }
}

function readOwnValue(record, key, path, diagnostics) {
    const desc = Object.getOwnPropertyDescriptor(record, key)
    if (!desc) return { present: false, value: undefined }
    if (!Object.hasOwn(desc, 'value')) {
        appendOwnArrayItem(diagnostics, diagnostic('accessor-value', path, `${path} is an accessor; a point attribute layout holds data only`))
        return { present: true, accessor: true, value: undefined }
    }
    return { present: true, accessor: false, value: desc.value }
}

function readOwnArrayValues(arr, length, path, diagnostics) {
    const out = new Array(length)
    let ok = true
    for (let i = 0; i < length; i++) {
        const desc = Object.getOwnPropertyDescriptor(arr, i)
        if (!desc) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.${i}`, `${path}.${i} is a hole; arrays must be dense`))
            ok = false
            continue
        }
        if (!Object.hasOwn(desc, 'value')) {
            appendOwnArrayItem(diagnostics, diagnostic('accessor-value', `${path}.${i}`, `${path}.${i} is an accessor; a point attribute layout holds data only`))
            ok = false
            continue
        }
        Object.defineProperty(out, i, {
            __proto__: null,
            value: desc.value,
            enumerable: true,
            writable: true,
            configurable: true,
        })
    }
    return { ok, values: out }
}

function isValidAssetPath(value) {
    if (typeof value !== 'string' || value.length === 0) return false
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(value)) return false
    if (value.normalize('NFC') !== value) return false
    if (value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false
    const segments = value.split('/')
    if (segments.length < 2 || segments[0] !== 'assets') return false
    for (let i = 0; i < segments.length; i++) {
        const segment = segments[i]
        if (segment === '' || segment === '.' || segment === '..') return false
        if (/[. ]$/.test(segment) || /[<>:"|?*]/.test(segment) || DEVICE_NAME.test(segment)) return false
    }
    const leaf = segments[segments.length - 1]
    return leaf.endsWith('.bin') && leaf.length > '.bin'.length
}

/**
 * Exact tight binary payload byte count for one 2D RGBA point attribute buffer.
 * @param {number} width
 * @param {number} height
 * @param {'rgba32f'|'rgba8'} format
 * @returns {number}
 */
export function expectedPointAttributePayloadBytes(width, height, format) {
    if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
        throw new RangeError(`Point attribute dimensions must be positive safe integers, got ${formatValue(width)}x${formatValue(height)}`)
    }
    if (!containsString(POINT_ATTRIBUTE_FORMATS, format)) {
        throw new TypeError(`Point attribute format must be 'rgba32f' or 'rgba8', got ${formatValue(format)}`)
    }
    const bpp = format === 'rgba32f' ? 16 : 4
    if (width > Math.floor(Number.MAX_SAFE_INTEGER / height)) {
        throw new RangeError('Point attribute slot count exceeds Number.MAX_SAFE_INTEGER')
    }
    const slots = width * height
    if (slots > Math.floor(Number.MAX_SAFE_INTEGER / bpp)) {
        throw new RangeError('Point attribute payload bytes exceed Number.MAX_SAFE_INTEGER')
    }
    return slots * bpp
}

/**
 * Validate and normalize a versioned `pointAttributeLayout` declaration.
 * Never throws and never mutates its input.
 *
 * @param {unknown} rawLayout
 * @param {{ basePath?: string }} [options]
 * @returns {{ layout: object|null, diagnostics: Array<{code: string, path: string, message: string}> }}
 */
export function normalizePointAttributeLayout(rawLayout, options = {}) {
    const rawBasePath = ownProp(options, 'basePath')
    const basePath = typeof rawBasePath === 'string' && rawBasePath.length > 0
        ? rawBasePath
        : 'pointAttributeLayout'
    const diagnostics = []

    if (!isPlainRecord(rawLayout)) {
        return {
            layout: null,
            diagnostics: [diagnostic('invalid-value', basePath, `${basePath} must be an object`)],
        }
    }

    const versionProp = readOwnValue(rawLayout, 'version', `${basePath}.version`, diagnostics)
    if (diagnostics.length > 0) return { layout: null, diagnostics }
    if (!versionProp.present || versionProp.value !== POINT_ATTRIBUTE_LAYOUT_VERSION) {
        const message = !versionProp.present || versionProp.value === undefined
            ? `${basePath}.version is required and must be ${POINT_ATTRIBUTE_LAYOUT_VERSION}`
            : `point attribute layout version ${formatValue(versionProp.value)} is not supported; this core reads version ${POINT_ATTRIBUTE_LAYOUT_VERSION}`
        return {
            layout: null,
            diagnostics: [diagnostic('unsupported-layout-version', `${basePath}.version`, message)],
        }
    }

    const rawKeys = Object.keys(rawLayout)
    for (let i = 0; i < rawKeys.length; i++) {
        const key = rawKeys[i]
        if (containsString(RESERVED_KEYS, key)) {
            appendOwnArrayItem(diagnostics, diagnostic('reserved-key', `${basePath}.${key}`, `${basePath}.${key} uses the reserved key ${key}`))
        } else if (!containsString(POINT_ATTRIBUTE_LAYOUT_KEYS, key)) {
            appendOwnArrayItem(diagnostics, diagnostic('unknown-field', `${basePath}.${key}`, `${basePath}.${key} is not a field of a version ${POINT_ATTRIBUTE_LAYOUT_VERSION} point attribute layout`))
        }
    }

    const kindProp = readOwnValue(rawLayout, 'kind', `${basePath}.kind`, diagnostics)
    let kind = null
    if (!kindProp.accessor) {
        if (typeof kindProp.value !== 'string' || !containsString(POINT_ATTRIBUTE_KINDS, kindProp.value)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${basePath}.kind`, `${basePath}.kind must be one of ${joinOwnStrings(POINT_ATTRIBUTE_KINDS, ', ')}`))
        } else {
            kind = kindProp.value
        }
    }

    const widthProp = readOwnValue(rawLayout, 'width', `${basePath}.width`, diagnostics)
    const heightProp = readOwnValue(rawLayout, 'height', `${basePath}.height`, diagnostics)
    let width = null
    let height = null
    if (!widthProp.accessor) {
        if (typeof widthProp.value !== 'number' || !Number.isSafeInteger(widthProp.value) || widthProp.value < 1) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${basePath}.width`, `${basePath}.width must be a positive safe integer`))
        } else {
            width = widthProp.value
        }
    }
    if (!heightProp.accessor) {
        if (typeof heightProp.value !== 'number' || !Number.isSafeInteger(heightProp.value) || heightProp.value < 1) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${basePath}.height`, `${basePath}.height must be a positive safe integer`))
        } else {
            height = heightProp.value
        }
    }

    let storageSlots = null
    if (width !== null && height !== null) {
        if (width > Math.floor(Number.MAX_SAFE_INTEGER / height) || width * height > Math.floor(Number.MAX_SAFE_INTEGER / 16)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', basePath, `${basePath} dimensions ${width}x${height} overflow RGBA32F payload addressing`))
        } else {
            storageSlots = width * height
        }
    }

    const capacityProp = readOwnValue(rawLayout, 'capacity', `${basePath}.capacity`, diagnostics)
    let capacity = null
    if (!capacityProp.accessor) {
        if (typeof capacityProp.value !== 'number' || !Number.isSafeInteger(capacityProp.value) || capacityProp.value < 0) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${basePath}.capacity`, `${basePath}.capacity must be a non-negative safe integer`))
        } else if (storageSlots !== null && capacityProp.value > storageSlots) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${basePath}.capacity`, `${basePath}.capacity (${capacityProp.value}) exceeds backing slot count ${storageSlots}`))
        } else {
            capacity = capacityProp.value
        }
    }

    const spaceProp = readOwnValue(rawLayout, 'space', `${basePath}.space`, diagnostics)
    let space
    if (spaceProp.present && !spaceProp.accessor && spaceProp.value !== undefined) {
        if (typeof spaceProp.value !== 'string' || spaceProp.value.trim().length === 0) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${basePath}.space`, `${basePath}.space must be a non-empty string`))
        } else {
            space = spaceProp.value
        }
    }

    const transformProp = readOwnValue(rawLayout, 'localTransform', `${basePath}.localTransform`, diagnostics)
    let localTransform
    if (transformProp.present && !transformProp.accessor && transformProp.value !== undefined) {
        const transformLength = safeArrayLength(transformProp.value)
        if (transformLength !== 16) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${basePath}.localTransform`, `${basePath}.localTransform must be a 16-element finite number array`))
        } else {
            const items = readOwnArrayValues(transformProp.value, transformLength, `${basePath}.localTransform`, diagnostics)
            if (items.ok) {
                let allFinite = true
                for (let i = 0; i < items.values.length; i++) {
                    const v = items.values[i]
                    if (typeof v !== 'number' || !Number.isFinite(Math.fround(v))) {
                        allFinite = false
                        break
                    }
                }
                if (!allFinite) {
                    appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${basePath}.localTransform`, `${basePath}.localTransform must contain 16 finite float32 values`))
                } else {
                    localTransform = items.values
                }
            }
        }
    }

    const objectIdProp = readOwnValue(rawLayout, 'objectId', `${basePath}.objectId`, diagnostics)
    let objectId
    if (objectIdProp.present && !objectIdProp.accessor && objectIdProp.value !== undefined) {
        if (typeof objectIdProp.value !== 'number' || !Number.isSafeInteger(objectIdProp.value) || objectIdProp.value < 0 || objectIdProp.value > MAX_OBJECT_ID) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${basePath}.objectId`, `${basePath}.objectId must be an integer in [0, ${MAX_OBJECT_ID}]`))
        } else {
            objectId = objectIdProp.value
        }
    }

    const attrsProp = readOwnValue(rawLayout, 'attributes', `${basePath}.attributes`, diagnostics)
    const normalizedAttributes = []
    const seenNames = new Set()
    const seenAssets = new Set()
    let anyAssetDeclared = false
    const omittedAssetIndices = []

    if (!attrsProp.accessor) {
        const attributeCount = safeArrayLength(attrsProp.value)
        if (attributeCount < 1) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${basePath}.attributes`, `${basePath}.attributes must be a non-empty array of attribute declarations`))
        } else {
            const rawEntries = readOwnArrayValues(attrsProp.value, attributeCount, `${basePath}.attributes`, diagnostics)
            for (let index = 0; index < rawEntries.values.length; index++) {
                if (!Object.hasOwn(rawEntries.values, index)) continue
                const entryPath = `${basePath}.attributes.${index}`
                const rawEntry = rawEntries.values[index]
                if (!isPlainRecord(rawEntry)) {
                    appendOwnArrayItem(diagnostics, diagnostic('invalid-value', entryPath, `${entryPath} must be an attribute declaration object`))
                    continue
                }

                const entryKeys = Object.keys(rawEntry)
                for (let k = 0; k < entryKeys.length; k++) {
                    const key = entryKeys[k]
                    if (containsString(RESERVED_KEYS, key)) {
                        appendOwnArrayItem(diagnostics, diagnostic('reserved-key', `${entryPath}.${key}`, `${entryPath}.${key} uses the reserved key ${key}`))
                    } else if (!containsString(POINT_ATTRIBUTE_ENTRY_KEYS, key)) {
                        appendOwnArrayItem(diagnostics, diagnostic('unknown-field', `${entryPath}.${key}`, `${entryPath}.${key} is not a field of a point attribute entry`))
                    }
                }

                const nameProp = readOwnValue(rawEntry, 'name', `${entryPath}.name`, diagnostics)
                let name = null
                let isDuplicateName = false
                if (!nameProp.accessor) {
                    if (typeof nameProp.value !== 'string' || !IDENTIFIER.test(nameProp.value)) {
                        appendOwnArrayItem(diagnostics, diagnostic('invalid-name', `${entryPath}.name`, `${entryPath}.name must be a DSL identifier`))
                    } else if (containsString(RESERVED_KEYS, nameProp.value)) {
                        appendOwnArrayItem(diagnostics, diagnostic('reserved-key', `${entryPath}.name`, `${entryPath}.name uses reserved name ${nameProp.value}`))
                    } else if (SET_HAS.call(seenNames, nameProp.value)) {
                        isDuplicateName = true
                        appendOwnArrayItem(diagnostics, diagnostic('duplicate-attribute-name', `${entryPath}.name`, `${entryPath}.name declares attribute '${nameProp.value}' more than once`))
                    } else {
                        name = nameProp.value
                        SET_ADD.call(seenNames, name)
                    }
                }

                const builtinSpec = name !== null && Object.hasOwn(BUILTIN_POINT_ATTRIBUTE_SPECS, name)
                    ? BUILTIN_POINT_ATTRIBUTE_SPECS[name]
                    : null

                if (builtinSpec && builtinSpec.gaussianOnly && kind === 'points') {
                    appendOwnArrayItem(diagnostics, diagnostic('gaussian-attribute-not-allowed', `${entryPath}.name`,
                        `${entryPath}.name: ordinary point layout cannot declare Gaussian attribute '${name}'`))
                }

                const formatProp = readOwnValue(rawEntry, 'format', `${entryPath}.format`, diagnostics)
                let format = null
                if (!formatProp.accessor) {
                    if (typeof formatProp.value !== 'string' || !containsString(POINT_ATTRIBUTE_FORMATS, formatProp.value)) {
                        appendOwnArrayItem(diagnostics, diagnostic('invalid-attribute-format', `${entryPath}.format`,
                            `${entryPath}.format must be one of ${joinOwnStrings(POINT_ATTRIBUTE_FORMATS, ', ')}, got ${formatValue(formatProp.value)}`))
                    } else if (builtinSpec && formatProp.value !== builtinSpec.format) {
                        appendOwnArrayItem(diagnostics, diagnostic('attribute-format-mismatch', `${entryPath}.format`,
                            `${entryPath}.format: built-in attribute '${name}' requires format '${builtinSpec.format}', got '${formatProp.value}'`))
                    } else {
                        format = formatProp.value
                    }
                }

                const expectedRole = builtinSpec ? builtinSpec.role : 'custom'
                const roleProp = readOwnValue(rawEntry, 'role', `${entryPath}.role`, diagnostics)
                let role = expectedRole
                if (roleProp.present && !roleProp.accessor && roleProp.value !== undefined) {
                    if (typeof roleProp.value !== 'string' || !containsString(POINT_ATTRIBUTE_ROLES, roleProp.value)) {
                        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${entryPath}.role`,
                            `${entryPath}.role must be one of ${joinOwnStrings(POINT_ATTRIBUTE_ROLES, ', ')}`))
                    } else if (!isDuplicateName && name !== null && roleProp.value !== expectedRole) {
                        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${entryPath}.role`,
                            `${entryPath}.role: attribute '${name}' must use role '${expectedRole}', got '${roleProp.value}'`))
                    } else {
                        role = roleProp.value
                    }
                }

                const defaultProp = readOwnValue(rawEntry, 'defaultValue', `${entryPath}.defaultValue`, diagnostics)
                let defaultValue = builtinSpec
                    ? [builtinSpec.defaultValue[0], builtinSpec.defaultValue[1], builtinSpec.defaultValue[2], builtinSpec.defaultValue[3]]
                    : [0, 0, 0, 0]
                if (defaultProp.present && !defaultProp.accessor && defaultProp.value !== undefined) {
                    const tupleLength = safeArrayLength(defaultProp.value)
                    if (tupleLength !== 4) {
                        appendOwnArrayItem(diagnostics, diagnostic('invalid-default-value', `${entryPath}.defaultValue`,
                            `${entryPath}.defaultValue must be a 4-element numeric tuple`))
                    } else if (format !== null) {
                        const tupleItems = readOwnArrayValues(defaultProp.value, tupleLength, `${entryPath}.defaultValue`, diagnostics)
                        let tupleValid = tupleItems.ok
                        if (tupleItems.ok) {
                            for (let c = 0; c < 4; c++) {
                                const v = tupleItems.values[c]
                                if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isFinite(Math.fround(v))) {
                                    appendOwnArrayItem(diagnostics, diagnostic('invalid-default-value', `${entryPath}.defaultValue.${c}`,
                                        `${entryPath}.defaultValue.${c} must be a finite float32 number`))
                                    tupleValid = false
                                } else if (format === 'rgba8' && (!Number.isInteger(v) || v < 0 || v > 255)) {
                                    appendOwnArrayItem(diagnostics, diagnostic('invalid-default-value', `${entryPath}.defaultValue.${c}`,
                                        `${entryPath}.defaultValue.${c} must be an integer in [0, 255] for rgba8`))
                                    tupleValid = false
                                }
                            }
                        }
                        if (tupleValid) defaultValue = tupleItems.values
                    }
                }

                const assetProp = readOwnValue(rawEntry, 'asset', `${entryPath}.asset`, diagnostics)
                let asset
                if (assetProp.present && !assetProp.accessor && assetProp.value !== undefined) {
                    anyAssetDeclared = true
                    if (!isValidAssetPath(assetProp.value)) {
                        appendOwnArrayItem(diagnostics, diagnostic('invalid-attribute-asset', `${entryPath}.asset`,
                            `${entryPath}.asset must be a normalized relative assets/*.bin path`))
                    } else if (SET_HAS.call(seenAssets, assetProp.value)) {
                        appendOwnArrayItem(diagnostics, diagnostic('duplicate-attribute-asset', `${entryPath}.asset`,
                            `${entryPath}.asset references '${assetProp.value}' more than once`))
                    } else {
                        SET_ADD.call(seenAssets, assetProp.value)
                        asset = assetProp.value
                    }
                } else if (!assetProp.accessor) {
                    appendOwnArrayItem(omittedAssetIndices, index)
                }

                if (name !== null && format !== null && !isDuplicateName) {
                    const normalizedEntry = { name, format, role, defaultValue }
                    if (asset !== undefined) normalizedEntry.asset = asset
                    appendOwnArrayItem(normalizedAttributes, normalizedEntry)
                }
            }

            if (kind !== null) {
                const requiredNames = kind === 'gaussians' ? GAUSSIAN_REQUIRED_POINT_ATTRIBUTES : CORE_REQUIRED_POINT_ATTRIBUTES
                for (let i = 0; i < requiredNames.length; i++) {
                    const req = requiredNames[i]
                    if (!SET_HAS.call(seenNames, req)) {
                        appendOwnArrayItem(diagnostics, diagnostic('missing-required-attribute', `${basePath}.attributes`,
                            `${basePath}.attributes is missing required ${kind} attribute '${req}'`))
                    }
                }
            }

            if (anyAssetDeclared && omittedAssetIndices.length > 0) {
                for (let i = 0; i < omittedAssetIndices.length; i++) {
                    const index = omittedAssetIndices[i]
                    appendOwnArrayItem(diagnostics, diagnostic('missing-attribute-payload', `${basePath}.attributes.${index}.asset`,
                        `${basePath}.attributes.${index}.asset is required when any layout attribute carries a payload`))
                }
            }
        }
    }

    if (diagnostics.length > 0) {
        return { layout: null, diagnostics }
    }

    const layout = {
        version: POINT_ATTRIBUTE_LAYOUT_VERSION,
        kind,
        width,
        height,
        capacity,
        ...(space !== undefined ? { space } : {}),
        ...(localTransform !== undefined ? { localTransform } : {}),
        ...(objectId !== undefined ? { objectId } : {}),
        attributes: normalizedAttributes,
    }
    return { layout, diagnostics: [] }
}

/**
 * Validate binary payload assets declared by a normalized `pointAttributeLayout`.
 *
 * @param {object} layout - Normalized pointAttributeLayout
 * @param {Map<string, Uint8Array>} assets - Package asset map
 * @param {{ requireAllPayloads?: boolean, basePath?: string }} [options]
 * @returns {Array<{code: string, path: string, message: string}>}
 */
export function validatePackagePointAttributePayloads(layout, assets, options = {}) {
    const opts = isRecord(options) ? options : {}
    const requireAllPayloads = ownProp(opts, 'requireAllPayloads') === true
    const rawBasePath = ownProp(opts, 'basePath')
    const basePath = typeof rawBasePath === 'string' && rawBasePath.length > 0 ? rawBasePath : 'pointAttributeLayout'
    const diagnostics = []
    const attributes = ownProp(layout, 'attributes')
    const attrCount = safeArrayLength(attributes)
    if (attrCount < 0) {
        return [diagnostic('invalid-value', basePath, `${basePath} must be a normalized point attribute layout`)]
    }
    const hasAssetsMap = isMap(assets)
    let layoutDimsRead = false
    let layoutWidth
    let layoutHeight

    for (let index = 0; index < attrCount; index++) {
        if (!Object.hasOwn(attributes, index)) continue
        const attr = attributes[index]
        if (!isRecord(attr)) continue
        const assetPath = `${basePath}.attributes.${index}.asset`
        const attrAsset = ownProp(attr, 'asset')
        if (attrAsset === undefined) {
            if (requireAllPayloads) {
                const attrName = ownProp(attr, 'name')
                appendOwnArrayItem(diagnostics, diagnostic('missing-attribute-payload', assetPath,
                    `attribute '${attrName}' is missing its binary payload asset declaration`))
            }
            continue
        }
        const attrName = ownProp(attr, 'name')
        const bytes = hasAssetsMap ? MAP_GET.call(assets, attrAsset) : undefined
        const inspected = inspectTypedArray(bytes, 'Uint8Array')
        if (!inspected.match) {
            appendOwnArrayItem(diagnostics, diagnostic('missing-attribute-payload', assetPath,
                `attribute '${attrName}' payload '${attrAsset}' is missing from the package`))
            continue
        }
        if (inspected.detached) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', assetPath,
                `attribute '${attrName}' payload '${attrAsset}' uses a detached buffer`))
            continue
        }
        const { byteLength } = inspected
        if (!layoutDimsRead) {
            layoutWidth = ownProp(layout, 'width')
            layoutHeight = ownProp(layout, 'height')
            layoutDimsRead = true
        }
        const attrFormat = ownProp(attr, 'format')
        let expected
        try {
            expected = expectedPointAttributePayloadBytes(layoutWidth, layoutHeight, attrFormat)
        } catch (error) {
            if (error instanceof RangeError) {
                appendOwnArrayItem(diagnostics, diagnostic('invalid-value', basePath, error.message))
            } else if (error instanceof TypeError) {
                appendOwnArrayItem(diagnostics, diagnostic('invalid-attribute-format', `${basePath}.attributes.${index}.format`, error.message))
            } else {
                throw error
            }
            continue
        }
        if (byteLength !== expected) {
            appendOwnArrayItem(diagnostics, diagnostic('attribute-payload-size-mismatch', assetPath,
                `attribute '${attrName}' payload '${attrAsset}' has ${byteLength} bytes, expected ${expected} bytes for ${layoutWidth}x${layoutHeight} ${attrFormat}`))
        }
    }
    return diagnostics
}

/**
 * Check whether a candidate point attribute layout is compatible with an
 * existing live PointResource layout before replacement.
 *
 * @param {object} currentLayout - Existing live PointResource layout
 * @param {object} candidateLayout - Candidate normalized layout
 * @param {{ requireMatchingDimensions?: boolean, basePath?: string }} [options]
 * @returns {{ ok: boolean, diagnostics: Array<{code: string, path: string, message: string}> }}
 */
export function checkPointAttributeLayoutCompatibility(currentLayout, candidateLayout, options = {}) {
    const opts = isRecord(options) ? options : {}
    const rawBasePath = ownProp(opts, 'basePath')
    const basePath = typeof rawBasePath === 'string' && rawBasePath.length > 0 ? rawBasePath : 'pointAttributeLayout'
    const diagnostics = []

    const currentAttributes = ownProp(currentLayout, 'attributes')
    const currentCount = safeArrayLength(currentAttributes)
    if (currentCount < 0) {
        return {
            ok: false,
            diagnostics: [diagnostic('invalid-value', basePath, 'current point attribute layout is invalid')],
        }
    }
    const candidateAttributes = ownProp(candidateLayout, 'attributes')
    const candidateCount = safeArrayLength(candidateAttributes)
    if (candidateCount < 0) {
        return {
            ok: false,
            diagnostics: [diagnostic('invalid-value', basePath, 'candidate point attribute layout is invalid')],
        }
    }

    const candidateVersion = ownProp(candidateLayout, 'version')
    if (candidateVersion !== POINT_ATTRIBUTE_LAYOUT_VERSION) {
        appendOwnArrayItem(diagnostics, diagnostic('unsupported-layout-version', `${basePath}.version`,
            `point attribute layout version ${formatValue(candidateVersion)} is not supported; expected ${POINT_ATTRIBUTE_LAYOUT_VERSION}`))
        return { ok: false, diagnostics }
    }
    const currentKind = ownProp(currentLayout, 'kind')
    const candidateKind = ownProp(candidateLayout, 'kind')
    if (candidateKind !== currentKind) {
        appendOwnArrayItem(diagnostics, diagnostic('layout-kind-mismatch', `${basePath}.kind`,
            `cannot replace '${currentKind}' point resource with '${candidateKind}' layout`))
    }
    if (ownProp(opts, 'requireMatchingDimensions') === true) {
        const currentWidth = ownProp(currentLayout, 'width')
        const currentHeight = ownProp(currentLayout, 'height')
        const candidateWidth = ownProp(candidateLayout, 'width')
        const candidateHeight = ownProp(candidateLayout, 'height')
        if (candidateWidth !== currentWidth || candidateHeight !== currentHeight) {
            appendOwnArrayItem(diagnostics, diagnostic('layout-dimensions-mismatch', basePath,
                `replacement layout dimensions ${candidateWidth}x${candidateHeight} must match attached resource ${currentWidth}x${currentHeight}`))
        }
    }

    const currentByName = new Map()
    for (let index = 0; index < currentCount; index++) {
        if (!Object.hasOwn(currentAttributes, index)) continue
        const attr = currentAttributes[index]
        if (!isRecord(attr)) continue
        const attrName = ownProp(attr, 'name')
        if (typeof attrName !== 'string' || attrName.length === 0) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${basePath}.attributes.${index}.name`,
                `current layout attribute at index ${index} must have a non-empty string name`))
            continue
        }
        MAP_SET.call(currentByName, attrName, { name: attrName, format: ownProp(attr, 'format') })
    }
    const candidateByName = new Map()
    const candidateEntries = []
    for (let index = 0; index < candidateCount; index++) {
        if (!Object.hasOwn(candidateAttributes, index)) continue
        const attr = candidateAttributes[index]
        if (!isRecord(attr)) continue
        const attrName = ownProp(attr, 'name')
        if (typeof attrName !== 'string' || attrName.length === 0) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${basePath}.attributes.${index}.name`,
                `candidate layout attribute at index ${index} must have a non-empty string name`))
            continue
        }
        const entry = { index, name: attrName, format: ownProp(attr, 'format') }
        MAP_SET.call(candidateByName, attrName, entry)
        appendOwnArrayItem(candidateEntries, entry)
    }
    MAP_FOR_EACH.call(currentByName, existing => {
        if (!MAP_HAS.call(candidateByName, existing.name)) {
            appendOwnArrayItem(diagnostics, diagnostic('missing-live-attribute', `${basePath}.attributes`,
                `replacement layout is missing live attribute '${existing.name}' (${existing.format})`))
        }
    })
    for (let i = 0; i < candidateEntries.length; i++) {
        const entry = candidateEntries[i]
        const existing = MAP_GET.call(currentByName, entry.name)
        if (existing && existing.format !== entry.format) {
            appendOwnArrayItem(diagnostics, diagnostic('attribute-format-mismatch', `${basePath}.attributes.${entry.index}.format`,
                `attribute '${entry.name}' format '${entry.format}' does not match live resource format '${existing.format}'`))
        }
    }

    return { ok: diagnostics.length === 0, diagnostics }
}

/**
 * Encode a typed attribute buffer into tight little-endian binary asset bytes.
 * @param {Float32Array|Uint8Array} data
 * @param {'rgba32f'|'rgba8'} format
 * @returns {Uint8Array}
 */
export function encodePointAttributePayload(data, format) {
    if (!containsString(POINT_ATTRIBUTE_FORMATS, format)) {
        throw new TypeError(`encodePointAttributePayload: format must be 'rgba32f' or 'rgba8', got ${formatValue(format)}`)
    }
    if (format === 'rgba8') {
        const inspected = inspectTypedArray(data, 'Uint8Array')
        if (!inspected.match) {
            throw new TypeError('encodePointAttributePayload(rgba8) requires a Uint8Array')
        }
        if (inspected.detached) {
            throw new TypeError('encodePointAttributePayload(rgba8) cannot read a detached buffer')
        }
        if (inspected.length % 4 !== 0) {
            throw new RangeError(`encodePointAttributePayload(rgba8) requires a multiple of 4 channels, got ${inspected.length}`)
        }
        return new Uint8Array(new Uint8Array(inspected.buffer, inspected.byteOffset, inspected.byteLength))
    }
    const inspected = inspectTypedArray(data, 'Float32Array')
    if (!inspected.match) {
        throw new TypeError('encodePointAttributePayload(rgba32f) requires a Float32Array')
    }
    if (inspected.detached) {
        throw new TypeError('encodePointAttributePayload(rgba32f) cannot read a detached buffer')
    }
    if (inspected.length % 4 !== 0) {
        throw new RangeError(`encodePointAttributePayload(rgba32f) requires a multiple of 4 channels, got ${inspected.length}`)
    }
    const raw = new Uint8Array(inspected.buffer, inspected.byteOffset, inspected.byteLength)
    if (IS_LITTLE_ENDIAN) {
        return new Uint8Array(raw)
    }
    const out = new Uint8Array(raw.byteLength)
    for (let i = 0; i < raw.length; i += 4) {
        out[i] = raw[i + 3]
        out[i + 1] = raw[i + 2]
        out[i + 2] = raw[i + 1]
        out[i + 3] = raw[i]
    }
    return out
}

/**
 * Decode tight little-endian binary asset bytes into an owned Float32Array or Uint8Array.
 * @param {Uint8Array} bytes
 * @param {'rgba32f'|'rgba8'} format
 * @param {number} width
 * @param {number} height
 * @returns {Float32Array|Uint8Array}
 */
export function decodePointAttributePayload(bytes, format, width, height) {
    const inspected = inspectTypedArray(bytes, 'Uint8Array')
    if (!inspected.match) {
        throw new TypeError('decodePointAttributePayload requires a Uint8Array')
    }
    if (inspected.detached) {
        throw new TypeError('decodePointAttributePayload cannot read a detached buffer')
    }
    const { byteLength } = inspected
    const expected = expectedPointAttributePayloadBytes(width, height, format)
    if (byteLength !== expected) {
        throw new RangeError(`Point attribute payload length ${byteLength} does not match expected ${expected} bytes for ${width}x${height} ${format}`)
    }
    const view = new Uint8Array(inspected.buffer, inspected.byteOffset, byteLength)
    if (format === 'rgba8') {
        return new Uint8Array(view)
    }
    if (IS_LITTLE_ENDIAN) {
        const copy = new Uint8Array(byteLength)
        copy.set(view)
        return new Float32Array(copy.buffer)
    }
    const copy = new Uint8Array(byteLength)
    for (let i = 0; i < byteLength; i += 4) {
        copy[i] = view[i + 3]
        copy[i + 1] = view[i + 2]
        copy[i + 2] = view[i + 1]
        copy[i + 3] = view[i]
    }
    return new Float32Array(copy.buffer)
}
