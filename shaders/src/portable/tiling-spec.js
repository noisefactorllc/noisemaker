/**
 * Pure declarative tiling grammar helpers, validation, and pass-level
 * state/history inference for Portable v2 definitions and runtime validation.
 *
 * Kept free of compiler/runtime imports so standalone Portable validators and
 * bundle entry points remain minimal and tree-shakeable.
 */

export const TILING_MODES = /* @__PURE__ */ Object.freeze(['exact', 'overlap', 'none'])
export const RADIUS_PX_KEYS = /* @__PURE__ */ Object.freeze(['px', 'renderScale'])
export const RADIUS_PARAM_KEYS = /* @__PURE__ */ Object.freeze(['param', 'scale', 'add', 'min', 'max', 'abs', 'renderScale'])
export const RADIUS_COMBINE_KEYS = /* @__PURE__ */ Object.freeze(['max', 'sum', 'prod'])

const MAP_GET = Map.prototype.get
const MAP_SET = Map.prototype.set
const MAP_HAS = Map.prototype.has
const SET_HAS = Set.prototype.has
const SET_ADD = Set.prototype.add
const SET_VALUES = Set.prototype.values
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get
const ARRAY_SORT = Array.prototype.sort

function stringSet(keys) {
    const set = new Set()
    for (let i = 0; i < keys.length; i++) {
        if (Object.hasOwn(keys, i)) SET_ADD.call(set, keys[i])
    }
    return set
}

const TILING_MODE_SET = stringSet(TILING_MODES)
const RADIUS_PX_KEY_SET = stringSet(RADIUS_PX_KEYS)
const RADIUS_PARAM_KEY_SET = stringSet(RADIUS_PARAM_KEYS)
const RADIUS_COMBINE_KEY_SET = stringSet(RADIUS_COMBINE_KEYS)

const MAX_SAFE_ARRAY_LENGTH = 0xffffffff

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
        configurable: true
    })
}

function appendOwnArrayItems(target, items) {
    for (let i = 0, count = safeArrayLength(items); i < count; i++) {
        if (Object.hasOwn(items, i)) appendOwnArrayItem(target, items[i])
    }
}

function joinOwnStrings(parts, separator) {
    let out = ''
    for (let i = 0, count = safeArrayLength(parts); i < count; i++) {
        if (i > 0) out += separator
        if (Object.hasOwn(parts, i)) out += parts[i]
    }
    return out
}

function sortedSetStrings(set) {
    const out = []
    for (const item of SET_VALUES.call(set)) {
        appendOwnArrayItem(out, item)
    }
    ARRAY_SORT.call(out)
    return out
}

function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Validate a declarative `samplingRadius` expression against an effect's
 * declared globals. Returns `{ code, path, message }` diagnostics.
 *
 * @param {unknown} spec
 * @param {Record<string, object>|null|undefined} globals
 * @param {string} [basePath='samplingRadius']
 * @param {number} [depth=0]
 * @returns {Array<{code: string, path: string, message: string}>}
 */
export function validateSamplingRadius(spec, globals = null, basePath = 'samplingRadius', depth = 0) {
    const diagnostics = []
    if (!Number.isInteger(depth) || depth < 0) {
        return [{ code: 'invalid-value', path: basePath, message: `${basePath} requires a non-negative integer nesting depth` }]
    }
    if (depth > 8) {
        appendOwnArrayItem(diagnostics, {
            code: 'invalid-value',
            path: basePath,
            message: `${basePath} exceeds maximum nesting depth`
        })
        return diagnostics
    }
    if (typeof spec === 'number') {
        if (!Number.isFinite(spec) || spec < 0) {
            appendOwnArrayItem(diagnostics, {
                code: 'invalid-value',
                path: basePath,
                message: `${basePath} must be a non-negative finite number`
            })
        }
        return diagnostics
    }
    if (!isRecord(spec)) {
        appendOwnArrayItem(diagnostics, {
            code: 'invalid-value',
            path: basePath,
            message: `${basePath} must be a non-negative number or a radius expression object`
        })
        return diagnostics
    }
    const keys = Object.keys(spec)
    if (keys.length === 0) {
        appendOwnArrayItem(diagnostics, {
            code: 'invalid-value',
            path: basePath,
            message: `${basePath} must not be empty`
        })
        return diagnostics
    }

    const hasPx = Object.prototype.hasOwnProperty.call(spec, 'px')
    const hasParam = Object.prototype.hasOwnProperty.call(spec, 'param')
    let combineKey
    if (!hasPx && !hasParam) {
        for (let i = 0; i < keys.length; i++) {
            if (SET_HAS.call(RADIUS_COMBINE_KEY_SET, keys[i])) {
                combineKey = keys[i]
                break
            }
        }
    }
    const formCount = (hasPx ? 1 : 0) + (hasParam ? 1 : 0) + (combineKey ? 1 : 0)

    if (formCount !== 1) {
        appendOwnArrayItem(diagnostics, {
            code: 'invalid-value',
            path: basePath,
            message: `${basePath} must specify exactly one of px, param, max, sum, or prod`
        })
        return diagnostics
    }

    if (hasPx) {
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i]
            if (!SET_HAS.call(RADIUS_PX_KEY_SET, key)) {
                appendOwnArrayItem(diagnostics, {
                    code: 'unknown-field',
                    path: `${basePath}.${key}`,
                    message: `${basePath}.${key} is not a recognized pixel-radius field`
                })
            }
        }
        const rawPx = ownProp(spec, 'px')
        if (!isFiniteNumber(rawPx) || rawPx < 0) {
            appendOwnArrayItem(diagnostics, {
                code: 'invalid-value',
                path: `${basePath}.px`,
                message: `${basePath}.px must be a non-negative finite number`
            })
        }
        const rawRenderScale = ownProp(spec, 'renderScale')
        if (rawRenderScale !== undefined && typeof rawRenderScale !== 'boolean') {
            appendOwnArrayItem(diagnostics, {
                code: 'invalid-value',
                path: `${basePath}.renderScale`,
                message: `${basePath}.renderScale must be a boolean`
            })
        }
        return diagnostics
    }

    if (hasParam) {
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i]
            if (!SET_HAS.call(RADIUS_PARAM_KEY_SET, key)) {
                appendOwnArrayItem(diagnostics, {
                    code: 'unknown-field',
                    path: `${basePath}.${key}`,
                    message: `${basePath}.${key} is not a recognized parameter-radius field`
                })
            }
        }
        const rawParam = ownProp(spec, 'param')
        if (typeof rawParam !== 'string' || rawParam.length === 0) {
            appendOwnArrayItem(diagnostics, {
                code: 'invalid-value',
                path: `${basePath}.param`,
                message: `${basePath}.param must be a non-empty parameter name`
            })
        } else if (!isRecord(globals) || !Object.prototype.hasOwnProperty.call(globals, rawParam)) {
            appendOwnArrayItem(diagnostics, {
                code: 'unknown-binding',
                path: `${basePath}.param`,
                message: `${basePath}.param names '${rawParam}', which is not declared in globals`
            })
        }
        const numKeys = ['scale', 'add', 'min', 'max']
        const numValues = {}
        for (let i = 0; i < numKeys.length; i++) {
            const numKey = numKeys[i]
            const val = ownProp(spec, numKey)
            numValues[numKey] = val
            if (val !== undefined && !isFiniteNumber(val)) {
                appendOwnArrayItem(diagnostics, {
                    code: 'invalid-value',
                    path: `${basePath}.${numKey}`,
                    message: `${basePath}.${numKey} must be a finite number`
                })
            }
        }
        const rawMin = numValues.min
        const rawMax = numValues.max
        if (isFiniteNumber(rawMin) && rawMin < 0) {
            appendOwnArrayItem(diagnostics, {
                code: 'invalid-value',
                path: `${basePath}.min`,
                message: `${basePath}.min must be non-negative`
            })
        }
        if (isFiniteNumber(rawMax) && rawMax < 0) {
            appendOwnArrayItem(diagnostics, {
                code: 'invalid-value',
                path: `${basePath}.max`,
                message: `${basePath}.max must be non-negative`
            })
        }
        if (isFiniteNumber(rawMin) && isFiniteNumber(rawMax) && rawMin > rawMax) {
            appendOwnArrayItem(diagnostics, {
                code: 'invalid-value',
                path: `${basePath}.min`,
                message: `${basePath}.min (${rawMin}) must not exceed max (${rawMax})`
            })
        }
        const boolKeys = ['abs', 'renderScale']
        for (let i = 0; i < boolKeys.length; i++) {
            const boolKey = boolKeys[i]
            const val = ownProp(spec, boolKey)
            if (val !== undefined && typeof val !== 'boolean') {
                appendOwnArrayItem(diagnostics, {
                    code: 'invalid-value',
                    path: `${basePath}.${boolKey}`,
                    message: `${basePath}.${boolKey} must be a boolean`
                })
            }
        }
        return diagnostics
    }

    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        if (key !== combineKey) {
            appendOwnArrayItem(diagnostics, {
                code: 'unknown-field',
                path: `${basePath}.${key}`,
                message: `${basePath}.${key} is not allowed alongside '${combineKey}'`
            })
        }
    }
    const items = ownProp(spec, combineKey)
    const itemCount = safeArrayLength(items)
    if (itemCount <= 0) {
        appendOwnArrayItem(diagnostics, {
            code: 'invalid-value',
            path: `${basePath}.${combineKey}`,
            message: `${basePath}.${combineKey} must be a non-empty array of radius expressions`
        })
        return diagnostics
    }
    for (let i = 0; i < itemCount; i++) {
        const item = Object.hasOwn(items, i) ? items[i] : undefined
        appendOwnArrayItems(diagnostics, validateSamplingRadius(item, globals, `${basePath}.${combineKey}.${i}`, depth + 1))
    }
    return diagnostics
}

/**
 * Validate `tiling`, `tilingReason`, and `samplingRadius` on an effect
 * definition (both structural validity and state/history inference agreement).
 *
 * @param {object} def
 * @returns {Array<{code: string, path: string, message: string}>}
 */
export function validateTilingDeclaration(def) {
    const diagnostics = []
    if (!isRecord(def)) return diagnostics
    const tiling = ownProp(def, 'tiling')
    const tilingReason = ownProp(def, 'tilingReason')
    const samplingRadius = ownProp(def, 'samplingRadius')
    const globals = ownProp(def, 'globals')

    if (tiling === undefined) {
        if (tilingReason !== undefined) {
            appendOwnArrayItem(diagnostics, {
                code: 'invalid-value',
                path: 'tilingReason',
                message: 'tilingReason requires tiling: "none"'
            })
        }
        if (samplingRadius !== undefined) {
            appendOwnArrayItem(diagnostics, {
                code: 'invalid-value',
                path: 'samplingRadius',
                message: 'samplingRadius requires a tiling declaration'
            })
        }
        return diagnostics
    }

    if (typeof tiling !== 'string' || !SET_HAS.call(TILING_MODE_SET, tiling)) {
        appendOwnArrayItem(diagnostics, {
            code: 'invalid-value',
            path: 'tiling',
            message: `tiling must be one of ${joinOwnStrings(TILING_MODES, ', ')}`
        })
        return diagnostics
    }

    if (tiling === 'exact') {
        if (tilingReason !== undefined) {
            appendOwnArrayItem(diagnostics, {
                code: 'invalid-value',
                path: 'tilingReason',
                message: 'tilingReason is only allowed when tiling is "none"'
            })
        }
        if (samplingRadius !== undefined && samplingRadius !== 0) {
            appendOwnArrayItem(diagnostics, {
                code: 'invalid-value',
                path: 'samplingRadius',
                message: 'samplingRadius must be 0 or omitted when tiling is "exact"'
            })
        }
    } else if (tiling === 'overlap') {
        if (tilingReason !== undefined) {
            appendOwnArrayItem(diagnostics, {
                code: 'invalid-value',
                path: 'tilingReason',
                message: 'tilingReason is only allowed when tiling is "none"'
            })
        }
        if (samplingRadius === undefined) {
            appendOwnArrayItem(diagnostics, {
                code: 'missing-field',
                path: 'samplingRadius',
                message: 'samplingRadius is required when tiling is "overlap"'
            })
        } else {
            appendOwnArrayItems(diagnostics, validateSamplingRadius(samplingRadius, globals, 'samplingRadius'))
        }
    } else if (tiling === 'none') {
        if (typeof tilingReason !== 'string' || tilingReason.trim().length === 0) {
            appendOwnArrayItem(diagnostics, {
                code: tilingReason === undefined ? 'missing-field' : 'invalid-value',
                path: 'tilingReason',
                message: 'tilingReason must be a non-empty string when tiling is "none"'
            })
        }
        if (samplingRadius !== undefined) {
            appendOwnArrayItem(diagnostics, {
                code: 'invalid-value',
                path: 'samplingRadius',
                message: 'samplingRadius must be omitted when tiling is "none"'
            })
        }
    }

    // State/history inference contradiction check
    if (tiling === 'exact' || tiling === 'overlap') {
        const inferred = inferEffectTilingRestrictions(def)
        if (inferred.requiresNone) {
            appendOwnArrayItem(diagnostics, {
                code: 'invalid-value',
                path: 'tiling',
                message: `tiling "${tiling}" contradicts effect state/history: ${joinOwnStrings(inferred.reasons, '; ')}`
            })
        }
    }

    return diagnostics
}

function normalizePassesArray(def) {
    const rawPasses = ownProp(def, 'passes')
    if (Array.isArray(rawPasses)) {
        const count = safeArrayLength(rawPasses)
        if (count <= 0) return []
        const out = []
        for (let i = 0; i < count; i++) {
            if (Object.hasOwn(rawPasses, i)) appendOwnArrayItem(out, rawPasses[i])
        }
        return out
    }
    if (isRecord(rawPasses)) {
        const out = []
        const names = Object.keys(rawPasses)
        for (let i = 0; i < names.length; i++) {
            const name = names[i]
            const pass = rawPasses[name]
            if (isRecord(pass)) appendOwnArrayItem(out, { name, ...pass })
        }
        return out
    }
    return []
}

function cloneDimSpec(value, seen = new WeakMap()) {
    if (!isRecord(value)) return value
    if (seen.has(value)) return seen.get(value)
    const copy = Object.create(null)
    seen.set(value, copy)
    const keys = Object.keys(value)
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        if (!Object.prototype.propertyIsEnumerable.call(value, key)) continue
        const val = value[key]
        if (val !== undefined) copy[key] = cloneDimSpec(val, seen)
    }
    return copy
}

function dimSpecsEqual(a, b, seen = new WeakMap()) {
    if (Array.isArray(a) || Array.isArray(b) || ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) return false
    if (typeof a === 'number') return Number.isFinite(a) && a === b
    const norm = v => (v === 'full' || v === '100%') ? 'screen' : v
    if (!isRecord(a) || !isRecord(b)) return norm(a) === norm(b)
    let paired = seen.get(a)
    if (paired && paired.has(b)) return true
    if (!paired) {
        paired = new WeakSet()
        seen.set(a, paired)
    }
    paired.add(b)
    const ka = ARRAY_SORT.call(Object.keys(a))
    const kb = ARRAY_SORT.call(Object.keys(b))
    if (ka.length !== kb.length) return false
    for (let i = 0; i < ka.length; i++) {
        if (ka[i] !== kb[i] || !dimSpecsEqual(a[ka[i]], b[kb[i]], seen)) return false
    }
    return true
}

function viewportCoversOutputs(viewport, outputs, textures) {
    if (!viewport) return true
    if (typeof viewport === 'string') return viewport === 'screen' || viewport === 'full' || viewport === '100%'
    if (!isRecord(viewport)) return false
    const vx = ownProp(viewport, 'x') ?? 0
    const vy = ownProp(viewport, 'y') ?? 0
    if (vx !== 0 || vy !== 0) return false
    const widthSpec = cloneDimSpec(ownProp(viewport, 'width') ?? ownProp(viewport, 'w'))
    const heightSpec = cloneDimSpec(ownProp(viewport, 'height') ?? ownProp(viewport, 'h'))
    for (let e = 0; e < 2; e++) {
        const extent = e === 0 ? widthSpec : heightSpec
        const validNumber = typeof extent === 'number' && Number.isFinite(extent) && extent > 0
        const validString = typeof extent === 'string' && extent.trim().length > 0
        const validRecord = isRecord(extent) && Object.keys(extent).length > 0
        if (!validNumber && !validString && !validRecord) return false
    }
    if (outputs.length === 0) return false
    const checkedTextures = new Map()
    for (let i = 0; i < outputs.length; i++) {
        const id = outputs[i]
        if (typeof id !== 'string') return false
        if (MAP_HAS.call(checkedTextures, id)) {
            if (!MAP_GET.call(checkedTextures, id)) return false
            continue
        }
        const spec = Object.hasOwn(textures, id) ? textures[id] : undefined
        let covered
        if (!isRecord(spec)) {
            covered = dimSpecsEqual(widthSpec, 'screen') && dimSpecsEqual(heightSpec, 'screen')
        } else {
            const rawSpecWidth = ownProp(spec, 'width')
            const rawSpecHeight = ownProp(spec, 'height')
            const specWidth = rawSpecWidth === undefined ? 'screen' : cloneDimSpec(rawSpecWidth)
            const specHeight = rawSpecHeight === undefined ? 'screen' : cloneDimSpec(rawSpecHeight)
            covered = dimSpecsEqual(specWidth, widthSpec) && dimSpecsEqual(specHeight, heightSpec)
        }
        MAP_SET.call(checkedTextures, id, covered)
        if (!covered) return false
    }
    return true
}

/**
 * Infer whether an effect definition reads previous-frame state, shared state,
 * or scatters geometry across the full frame, which forbids `tiling: "exact"`
 * and `tiling: "overlap"`.
 *
 * @param {object} effectDef
 * @returns {{ requiresNone: boolean, reasons: string[] }}
 */
export function inferEffectTilingRestrictions(effectDef) {
    const reasons = []
    if (!isRecord(effectDef)) return { requiresNone: false, reasons }

    const rawTextures = ownProp(effectDef, 'textures')
    const rawTextures3d = ownProp(effectDef, 'textures3d')
    const textures = isRecord(rawTextures) ? rawTextures : {}
    const textures3d = isRecord(rawTextures3d) ? rawTextures3d : {}
    const passes = normalizePassesArray(effectDef)

    const persistentNames = new Set()
    const globalRefs = new Set()
    const allTextures = Object.create(null)
    for (let m = 0; m < 2; m++) {
        const map = m === 0 ? textures : textures3d
        const texNames = Object.keys(map)
        for (let i = 0; i < texNames.length; i++) {
            const texName = texNames[i]
            const spec = map[texName]
            allTextures[texName] = spec
            if (texName.startsWith('global_')) SET_ADD.call(globalRefs, texName)
            if (isRecord(spec) && ownProp(spec, 'persistent') === true && !SET_HAS.call(persistentNames, texName)) {
                SET_ADD.call(persistentNames, texName)
                appendOwnArrayItem(reasons, `declares persistent texture '${texName}'`)
            }
        }
    }

    const externalMesh = ownProp(effectDef, 'externalMesh')
    if (typeof externalMesh === 'string' && externalMesh.length > 0) {
        appendOwnArrayItem(reasons, `reads host-filled mesh geometry ('${externalMesh}')`)
    }

    const feedbackInputs = new Set()
    const scatterDrawModes = new Set()
    const reads = []
    const writes = []
    const definite = []
    for (let p = 0; p < passes.length; p++) {
        const pass = passes[p]
        if (!isRecord(pass)) {
            appendOwnArrayItem(reads, new Set())
            appendOwnArrayItem(writes, [])
            appendOwnArrayItem(definite, true)
            continue
        }
        const drawMode = ownProp(pass, 'drawMode')
        if (typeof drawMode === 'string' && drawMode.length > 0 && drawMode !== 'quad') {
            SET_ADD.call(scatterDrawModes, drawMode)
        }
        const passInputs = new Set()
        const inputs = ownProp(pass, 'inputs')
        if (isRecord(inputs)) {
            const inKeys = Object.keys(inputs)
            for (let i = 0; i < inKeys.length; i++) {
                const ref = inputs[inKeys[i]]
                if (typeof ref !== 'string') continue
                SET_ADD.call(passInputs, ref)
                if (ref.startsWith('global_')) SET_ADD.call(globalRefs, ref)
                if (ref === 'feedback' || ref === 'selfTex' || (ref.startsWith('feedback_') && ref.length > 'feedback_'.length)) {
                    SET_ADD.call(feedbackInputs, ref)
                }
            }
        }
        const passOutputs = []
        const allPassOutputs = []
        const seenOut = new Set()
        const rawOutputs = ownProp(pass, 'outputs')
        const rawStorageTextures = ownProp(pass, 'storageTextures')
        for (let m = 0; m < 2; m++) {
            const map = m === 0 ? rawOutputs : rawStorageTextures
            if (!isRecord(map)) continue
            const outKeys = Object.keys(map)
            for (let i = 0; i < outKeys.length; i++) {
                const ref = map[outKeys[i]]
                appendOwnArrayItem(allPassOutputs, ref)
                if (typeof ref !== 'string') continue
                if (ref.startsWith('global_')) SET_ADD.call(globalRefs, ref)
                if (ref.startsWith('feedback_')) SET_ADD.call(feedbackInputs, ref)
                if (!SET_HAS.call(seenOut, ref)) {
                    SET_ADD.call(seenOut, ref)
                    appendOwnArrayItem(passOutputs, ref)
                }
            }
        }
        const viewport = ownProp(pass, 'viewport')
        const clear = ownProp(pass, 'clear')
        const blend = ownProp(pass, 'blend')
        const conditions = ownProp(pass, 'conditions')
        const partialViewport = Boolean(viewport && !clear && !viewportCoversOutputs(viewport, allPassOutputs, allTextures))
        const partial = Boolean((drawMode && drawMode !== 'quad') || blend || partialViewport)
        if (partial) {
            for (let i = 0; i < passOutputs.length; i++) SET_ADD.call(passInputs, passOutputs[i])
        }
        appendOwnArrayItem(reads, passInputs)
        appendOwnArrayItem(writes, passOutputs)
        appendOwnArrayItem(definite, !conditions && !partial)
    }

    if (SET_SIZE.call(globalRefs) > 0) {
        appendOwnArrayItem(reasons, `uses shared global state (${joinOwnStrings(sortedSetStrings(globalRefs), ', ')})`)
    }
    if (SET_SIZE.call(feedbackInputs) > 0) {
        appendOwnArrayItem(reasons, `reads previous-frame feedback (${joinOwnStrings(sortedSetStrings(feedbackInputs), ', ')})`)
    }
    if (SET_SIZE.call(scatterDrawModes) > 0) {
        appendOwnArrayItem(reasons, `uses full-frame geometry draw mode (${joinOwnStrings(sortedSetStrings(scatterDrawModes), ', ')})`)
    }

    const definitelyWritten = new Set()
    const written = new Set()
    const readBeforeWrite = new Set()
    for (let i = 0; i < passes.length; i++) {
        for (const key of SET_VALUES.call(reads[i])) {
            if (SET_HAS.call(definitelyWritten, key)) continue
            SET_ADD.call(readBeforeWrite, key)
        }
        const passWrites = writes[i]
        for (let j = 0; j < passWrites.length; j++) {
            const key = passWrites[j]
            SET_ADD.call(written, key)
            if (definite[i]) SET_ADD.call(definitelyWritten, key)
        }
    }

    const frameHistoryKeys = []
    for (const key of SET_VALUES.call(readBeforeWrite)) {
        if (SET_HAS.call(written, key) && !key.startsWith('global_') && key !== 'outputTex') {
            appendOwnArrayItem(frameHistoryKeys, key)
        }
    }
    ARRAY_SORT.call(frameHistoryKeys)
    if (frameHistoryKeys.length > 0) {
        appendOwnArrayItem(reasons, `reads previous-frame internal state (${joinOwnStrings(frameHistoryKeys, ', ')})`)
    }

    return {
        requiresNone: reasons.length > 0,
        reasons
    }
}
