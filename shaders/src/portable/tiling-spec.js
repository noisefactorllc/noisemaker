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

const TILING_MODE_SET = new Set(TILING_MODES)
const RADIUS_PX_KEY_SET = new Set(RADIUS_PX_KEYS)
const RADIUS_PARAM_KEY_SET = new Set(RADIUS_PARAM_KEYS)
const RADIUS_COMBINE_KEY_SET = new Set(RADIUS_COMBINE_KEYS)

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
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
        diagnostics.push({
            code: 'invalid-value',
            path: basePath,
            message: `${basePath} exceeds maximum nesting depth`
        })
        return diagnostics
    }
    if (typeof spec === 'number') {
        if (!Number.isFinite(spec) || spec < 0) {
            diagnostics.push({
                code: 'invalid-value',
                path: basePath,
                message: `${basePath} must be a non-negative finite number`
            })
        }
        return diagnostics
    }
    if (!isRecord(spec)) {
        diagnostics.push({
            code: 'invalid-value',
            path: basePath,
            message: `${basePath} must be a non-negative number or a radius expression object`
        })
        return diagnostics
    }
    const keys = Object.keys(spec)
    if (keys.length === 0) {
        diagnostics.push({
            code: 'invalid-value',
            path: basePath,
            message: `${basePath} must not be empty`
        })
        return diagnostics
    }

    const hasPx = Object.prototype.hasOwnProperty.call(spec, 'px')
    const hasParam = Object.prototype.hasOwnProperty.call(spec, 'param')
    const combineKey = !hasPx && !hasParam
        ? keys.find(k => RADIUS_COMBINE_KEY_SET.has(k))
        : undefined
    const formCount = (hasPx ? 1 : 0) + (hasParam ? 1 : 0) + (combineKey ? 1 : 0)

    if (formCount !== 1) {
        diagnostics.push({
            code: 'invalid-value',
            path: basePath,
            message: `${basePath} must specify exactly one of px, param, max, sum, or prod`
        })
        return diagnostics
    }

    if (hasPx) {
        for (const key of keys) {
            if (!RADIUS_PX_KEY_SET.has(key)) {
                diagnostics.push({
                    code: 'unknown-field',
                    path: `${basePath}.${key}`,
                    message: `${basePath}.${key} is not a recognized pixel-radius field`
                })
            }
        }
        if (!isFiniteNumber(spec.px) || spec.px < 0) {
            diagnostics.push({
                code: 'invalid-value',
                path: `${basePath}.px`,
                message: `${basePath}.px must be a non-negative finite number`
            })
        }
        const rawRenderScale = ownProp(spec, 'renderScale')
        if (rawRenderScale !== undefined && typeof rawRenderScale !== 'boolean') {
            diagnostics.push({
                code: 'invalid-value',
                path: `${basePath}.renderScale`,
                message: `${basePath}.renderScale must be a boolean`
            })
        }
        return diagnostics
    }

    if (hasParam) {
        for (const key of keys) {
            if (!RADIUS_PARAM_KEY_SET.has(key)) {
                diagnostics.push({
                    code: 'unknown-field',
                    path: `${basePath}.${key}`,
                    message: `${basePath}.${key} is not a recognized parameter-radius field`
                })
            }
        }
        if (typeof spec.param !== 'string' || spec.param.length === 0) {
            diagnostics.push({
                code: 'invalid-value',
                path: `${basePath}.param`,
                message: `${basePath}.param must be a non-empty parameter name`
            })
        } else if (!isRecord(globals) || !Object.prototype.hasOwnProperty.call(globals, spec.param)) {
            diagnostics.push({
                code: 'unknown-binding',
                path: `${basePath}.param`,
                message: `${basePath}.param names '${spec.param}', which is not declared in globals`
            })
        }
        for (const numKey of ['scale', 'add', 'min', 'max']) {
            const val = ownProp(spec, numKey)
            if (val !== undefined && !isFiniteNumber(val)) {
                diagnostics.push({
                    code: 'invalid-value',
                    path: `${basePath}.${numKey}`,
                    message: `${basePath}.${numKey} must be a finite number`
                })
            }
        }
        const rawMin = ownProp(spec, 'min')
        const rawMax = ownProp(spec, 'max')
        if (isFiniteNumber(rawMin) && rawMin < 0) {
            diagnostics.push({
                code: 'invalid-value',
                path: `${basePath}.min`,
                message: `${basePath}.min must be non-negative`
            })
        }
        if (isFiniteNumber(rawMax) && rawMax < 0) {
            diagnostics.push({
                code: 'invalid-value',
                path: `${basePath}.max`,
                message: `${basePath}.max must be non-negative`
            })
        }
        if (isFiniteNumber(rawMin) && isFiniteNumber(rawMax) && rawMin > rawMax) {
            diagnostics.push({
                code: 'invalid-value',
                path: `${basePath}.min`,
                message: `${basePath}.min (${rawMin}) must not exceed max (${rawMax})`
            })
        }
        for (const boolKey of ['abs', 'renderScale']) {
            const val = ownProp(spec, boolKey)
            if (val !== undefined && typeof val !== 'boolean') {
                diagnostics.push({
                    code: 'invalid-value',
                    path: `${basePath}.${boolKey}`,
                    message: `${basePath}.${boolKey} must be a boolean`
                })
            }
        }
        return diagnostics
    }

    for (const key of keys) {
        if (key !== combineKey) {
            diagnostics.push({
                code: 'unknown-field',
                path: `${basePath}.${key}`,
                message: `${basePath}.${key} is not allowed alongside '${combineKey}'`
            })
        }
    }
    const items = spec[combineKey]
    if (!Array.isArray(items) || items.length === 0) {
        diagnostics.push({
            code: 'invalid-value',
            path: `${basePath}.${combineKey}`,
            message: `${basePath}.${combineKey} must be a non-empty array of radius expressions`
        })
        return diagnostics
    }
    for (let i = 0; i < items.length; i++) {
        const item = Object.hasOwn(items, i) ? items[i] : undefined
        diagnostics.push(...validateSamplingRadius(item, globals, `${basePath}.${combineKey}.${i}`, depth + 1))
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
            diagnostics.push({
                code: 'invalid-value',
                path: 'tilingReason',
                message: 'tilingReason requires tiling: "none"'
            })
        }
        if (samplingRadius !== undefined) {
            diagnostics.push({
                code: 'invalid-value',
                path: 'samplingRadius',
                message: 'samplingRadius requires a tiling declaration'
            })
        }
        return diagnostics
    }

    if (typeof tiling !== 'string' || !TILING_MODE_SET.has(tiling)) {
        diagnostics.push({
            code: 'invalid-value',
            path: 'tiling',
            message: `tiling must be one of ${TILING_MODES.join(', ')}`
        })
        return diagnostics
    }

    if (tiling === 'exact') {
        if (tilingReason !== undefined) {
            diagnostics.push({
                code: 'invalid-value',
                path: 'tilingReason',
                message: 'tilingReason is only allowed when tiling is "none"'
            })
        }
        if (samplingRadius !== undefined && samplingRadius !== 0) {
            diagnostics.push({
                code: 'invalid-value',
                path: 'samplingRadius',
                message: 'samplingRadius must be 0 or omitted when tiling is "exact"'
            })
        }
    } else if (tiling === 'overlap') {
        if (tilingReason !== undefined) {
            diagnostics.push({
                code: 'invalid-value',
                path: 'tilingReason',
                message: 'tilingReason is only allowed when tiling is "none"'
            })
        }
        if (samplingRadius === undefined) {
            diagnostics.push({
                code: 'missing-field',
                path: 'samplingRadius',
                message: 'samplingRadius is required when tiling is "overlap"'
            })
        } else {
            diagnostics.push(...validateSamplingRadius(samplingRadius, globals, 'samplingRadius'))
        }
    } else if (tiling === 'none') {
        if (typeof tilingReason !== 'string' || tilingReason.trim().length === 0) {
            diagnostics.push({
                code: tilingReason === undefined ? 'missing-field' : 'invalid-value',
                path: 'tilingReason',
                message: 'tilingReason must be a non-empty string when tiling is "none"'
            })
        }
        if (samplingRadius !== undefined) {
            diagnostics.push({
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
            diagnostics.push({
                code: 'invalid-value',
                path: 'tiling',
                message: `tiling "${tiling}" contradicts effect state/history: ${inferred.reasons.join('; ')}`
            })
        }
    }

    return diagnostics
}

function normalizePassesArray(def) {
    const rawPasses = ownProp(def, 'passes')
    if (Array.isArray(rawPasses)) {
        const out = []
        for (let i = 0; i < rawPasses.length; i++) {
            if (Object.hasOwn(rawPasses, i)) out.push(rawPasses[i])
        }
        return out
    }
    if (isRecord(rawPasses)) {
        const out = []
        for (const [name, pass] of Object.entries(rawPasses)) {
            if (isRecord(pass)) out.push({ name, ...pass })
        }
        return out
    }
    return []
}

function dimSpecsEqual(a, b, seen = new WeakMap()) {
    if (Array.isArray(a) || Array.isArray(b)) return false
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
    const ka = Object.keys(a).filter(k => a[k] !== undefined).sort()
    const kb = Object.keys(b).filter(k => b[k] !== undefined).sort()
    if (ka.length !== kb.length) return false
    return ka.every((k, i) => k === kb[i] && dimSpecsEqual(a[k], b[k], seen))
}

function viewportCoversOutputs(pass, textures) {
    const viewport = ownProp(pass, 'viewport')
    if (!viewport) return true
    if (typeof viewport === 'string') return viewport === 'screen' || viewport === 'full' || viewport === '100%'
    if (!isRecord(viewport)) return false
    const vx = ownProp(viewport, 'x') ?? 0
    const vy = ownProp(viewport, 'y') ?? 0
    if (vx !== 0 || vy !== 0) return false
    const widthSpec = ownProp(viewport, 'width') ?? ownProp(viewport, 'w')
    const heightSpec = ownProp(viewport, 'height') ?? ownProp(viewport, 'h')
    for (const extent of [widthSpec, heightSpec]) {
        const validNumber = typeof extent === 'number' && Number.isFinite(extent) && extent > 0
        const validString = typeof extent === 'string' && extent.trim().length > 0
        const validRecord = isRecord(extent) && Object.keys(extent).some(k => extent[k] !== undefined)
        if (!validNumber && !validString && !validRecord) return false
    }
    const passOutputsMap = ownProp(pass, 'outputs')
    const passStorageMap = ownProp(pass, 'storageTextures')
    const outputs = [
        ...(isRecord(passOutputsMap) ? Object.values(passOutputsMap) : []),
        ...(isRecord(passStorageMap) ? Object.values(passStorageMap) : [])
    ]
    if (outputs.length === 0) return false
    return outputs.every(id => {
        if (typeof id !== 'string') return false
        const spec = Object.hasOwn(textures, id) ? textures[id] : undefined
        if (!isRecord(spec)) {
            return dimSpecsEqual(widthSpec, 'screen') && dimSpecsEqual(heightSpec, 'screen')
        }
        const rawSpecWidth = ownProp(spec, 'width')
        const rawSpecHeight = ownProp(spec, 'height')
        const specWidth = rawSpecWidth === undefined ? 'screen' : rawSpecWidth
        const specHeight = rawSpecHeight === undefined ? 'screen' : rawSpecHeight
        return dimSpecsEqual(specWidth, widthSpec) && dimSpecsEqual(specHeight, heightSpec)
    })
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
    for (const map of [textures, textures3d]) {
        for (const [texName, spec] of Object.entries(map)) {
            if (isRecord(spec) && ownProp(spec, 'persistent') === true && !persistentNames.has(texName)) {
                persistentNames.add(texName)
                reasons.push(`declares persistent texture '${texName}'`)
            }
        }
    }

    const externalMesh = ownProp(effectDef, 'externalMesh')
    if (typeof externalMesh === 'string' && externalMesh.length > 0) {
        reasons.push(`reads host-filled mesh geometry ('${externalMesh}')`)
    }

    const globalRefs = new Set()
    for (const texName of [...Object.keys(textures), ...Object.keys(textures3d)]) {
        if (texName.startsWith('global_')) globalRefs.add(texName)
    }
    for (const pass of passes) {
        if (!isRecord(pass)) continue
        for (const map of [ownProp(pass, 'inputs'), ownProp(pass, 'outputs'), ownProp(pass, 'storageTextures')]) {
            if (!isRecord(map)) continue
            for (const ref of Object.values(map)) {
                if (typeof ref === 'string' && ref.startsWith('global_')) {
                    globalRefs.add(ref)
                }
            }
        }
    }
    if (globalRefs.size > 0) {
        reasons.push(`uses shared global state (${[...globalRefs].sort().join(', ')})`)
    }

    const feedbackInputs = new Set()
    const scatterDrawModes = new Set()
    for (const pass of passes) {
        if (!isRecord(pass)) continue
        const drawMode = ownProp(pass, 'drawMode')
        if (typeof drawMode === 'string' && drawMode.length > 0 && drawMode !== 'quad') {
            scatterDrawModes.add(drawMode)
        }
        const inputs = ownProp(pass, 'inputs')
        if (isRecord(inputs)) {
            for (const ref of Object.values(inputs)) {
                if (ref === 'feedback' || ref === 'selfTex' || (typeof ref === 'string' && ref.startsWith('feedback_') && ref.length > 'feedback_'.length)) {
                    feedbackInputs.add(ref)
                }
            }
        }
        for (const map of [ownProp(pass, 'outputs'), ownProp(pass, 'storageTextures')]) {
            if (!isRecord(map)) continue
            for (const ref of Object.values(map)) {
                if (typeof ref === 'string' && ref.startsWith('feedback_')) {
                    feedbackInputs.add(ref)
                }
            }
        }
    }
    if (feedbackInputs.size > 0) {
        reasons.push(`reads previous-frame feedback (${[...feedbackInputs].sort().join(', ')})`)
    }
    if (scatterDrawModes.size > 0) {
        reasons.push(`uses full-frame geometry draw mode (${[...scatterDrawModes].sort().join(', ')})`)
    }

    const reads = []
    const writes = []
    const definite = []
    for (const pass of passes) {
        if (!isRecord(pass)) {
            reads.push(new Set())
            writes.push([])
            definite.push(true)
            continue
        }
        const passOutputs = []
        const seenOut = new Set()
        for (const map of [ownProp(pass, 'outputs'), ownProp(pass, 'storageTextures')]) {
            if (!isRecord(map)) continue
            for (const ref of Object.values(map)) {
                if (typeof ref === 'string' && !seenOut.has(ref)) {
                    seenOut.add(ref)
                    passOutputs.push(ref)
                }
            }
        }
        const passInputs = new Set()
        const inputs = ownProp(pass, 'inputs')
        if (isRecord(inputs)) {
            for (const ref of Object.values(inputs)) {
                if (typeof ref === 'string') passInputs.add(ref)
            }
        }
        const viewport = ownProp(pass, 'viewport')
        const clear = ownProp(pass, 'clear')
        const drawMode = ownProp(pass, 'drawMode')
        const blend = ownProp(pass, 'blend')
        const conditions = ownProp(pass, 'conditions')
        const partialViewport = Boolean(viewport && !clear && !viewportCoversOutputs(pass, { ...textures, ...textures3d }))
        const partial = Boolean((drawMode && drawMode !== 'quad') || blend || partialViewport)
        if (partial) {
            for (const key of passOutputs) passInputs.add(key)
        }
        reads.push(passInputs)
        writes.push(passOutputs)
        definite.push(!conditions && !partial)
    }

    const definitelyWritten = new Set()
    const written = new Set()
    const readBeforeWrite = new Set()
    for (let i = 0; i < passes.length; i++) {
        for (const key of reads[i]) {
            if (definitelyWritten.has(key)) continue
            readBeforeWrite.add(key)
        }
        for (const key of writes[i]) {
            written.add(key)
            if (definite[i]) definitelyWritten.add(key)
        }
    }

    const frameHistoryKeys = [...readBeforeWrite]
        .filter(key => written.has(key) && !key.startsWith('global_') && key !== 'outputTex')
        .sort()
    if (frameHistoryKeys.length > 0) {
        reasons.push(`reads previous-frame internal state (${frameHistoryKeys.join(', ')})`)
    }

    return {
        requiresNone: reasons.length > 0,
        reasons
    }
}
