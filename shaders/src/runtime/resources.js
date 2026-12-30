/**
 * Resource Management Module
 * Handles Liveness Analysis and Texture Pooling (Register Allocation).
 */

/**
 * The two names an effect definition may use for the 2D pipeline colour input.
 * The expander treats them as one slot (see the `arg.kind === 'pipeline'` and
 * `defaultVal` branches of expander.js), so this module has to as well.
 */
const PIPELINE_COLOR_INPUTS = ['inputTex', 'inputColor']

/** A node's main 2D output, as the expander names it: `node_<step>_out`. */
const NODE_OUTPUT_PATTERN = /^node_\d+_out$/
const MAX_ARRAY_LENGTH = 0xFFFFFFFF
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has
const SET_FOR_EACH = Set.prototype.forEach

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function safeArrayLength(value) {
    if (!Array.isArray(value)) return -1
    const len = value.length
    return typeof len === 'number' && Number.isSafeInteger(len) && len >= 0 && len <= MAX_ARRAY_LENGTH ? len : -1
}

function appendOwnArrayItem(array, value) {
    Object.defineProperty(array, array.length, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

function defineOwnIndex(array, index, value) {
    Object.defineProperty(array, index, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

/**
 * Every texture id written by a pass, covering both render outputs and
 * compute storage texture targets.
 * @param {object} pass Render or compute pass
 * @returns {string[]} Written texture ids
 */
function passOutputTextures(pass) {
    const written = []
    const outputs = ownProp(pass, 'outputs')
    if (isRecord(outputs)) {
        const keys = Object.keys(outputs)
        for (let i = 0; i < keys.length; i++) {
            const texId = ownProp(outputs, keys[i])
            if (typeof texId === 'string' && texId) appendOwnArrayItem(written, texId)
        }
    }
    const storageTextures = ownProp(pass, 'storageTextures')
    if (isRecord(storageTextures)) {
        const keys = Object.keys(storageTextures)
        for (let i = 0; i < keys.length; i++) {
            const texId = ownProp(storageTextures, keys[i])
            if (typeof texId === 'string' && texId) appendOwnArrayItem(written, texId)
        }
    }
    return written
}

// Resolve each pass once so aliases, liveness and slot reuse see the same
// textures, even when a caller supplies accessors. Preserve pass indices.
function snapshotPasses(source) {
    const passes = []
    const written = new Set()
    const count = safeArrayLength(source)
    if (count > 0) {
        for (let i = 0; i < count; i++) {
            if (!Object.hasOwn(source, i)) continue
            const pass = source[i]
            if (!isRecord(pass)) continue
            const outputs = passOutputTextures(pass)
            for (let j = 0; j < outputs.length; j++) SET_ADD.call(written, outputs[j])
            const inputs = ownProp(pass, 'inputs')
            const inputValues = []
            if (isRecord(inputs)) {
                const keys = Object.keys(inputs)
                for (let k = 0; k < keys.length; k++) appendOwnArrayItem(inputValues, ownProp(inputs, keys[k]))
            }
            defineOwnIndex(passes, i, {
                __proto__: null,
                source: pass,
                outputs,
                inputs: inputValues,
            })
        }
    }
    return { passes, aliases: buildInputAliases(passes, written) }
}

/**
 * The value flowing down the 2D chain into the pass at `index`: the main output
 * of the most recent pass that belongs to a different node.
 * @param {Array} passes List of render passes
 * @param {number} index Index of the reading pass
 * @param {string} nodeId Node id of the reading pass
 * @returns {string|null} Upstream texture id, or null when nothing precedes it
 */
function findUpstreamChainTexture(passes, index, nodeId) {
    if (typeof nodeId !== 'string' || !nodeId) return null
    const ownOutput = `${nodeId}_out`
    for (let i = index - 1; i >= 0; i--) {
        if (!Object.hasOwn(passes, i)) continue
        const pass = passes[i]
        const outputs = pass.outputs
        // A chain can end with a final blit or a direct surface write.
        // Inline writes copy the current input and leave its chain open.
        if (!Object.hasOwn(pass, 'id')) pass.id = ownProp(pass.source, 'id')
        const id = pass.id
        if (typeof id === 'string' && id.startsWith('final_blit_')) return null
        let writesGlobalOutput = false
        for (let j = 0; j < outputs.length; j++) {
            const tex = outputs[j]
            if (/^global_o[0-7]$/.test(tex) || tex.startsWith('feedback_')) {
                writesGlobalOutput = true
                break
            }
        }
        if (!(typeof id === 'string' && id.endsWith('_write_blit')) && writesGlobalOutput) return null
        for (let j = 0; j < outputs.length; j++) {
            const texId = outputs[j]
            if (texId === ownOutput) continue
            if (NODE_OUTPUT_PATTERN.test(texId)) return texId
        }
    }
    return null
}

/**
 * Maps the expander's per-node input aliases back to the textures they read.
 *
 * When an effect declares a pipeline colour input under a name the expander's
 * input mapping does not bind (`inputColor`), the expander falls through to its
 * generic node-prefixed form and emits `node_1_inputColor` rather than the
 * upstream `node_0_out`. No pass ever writes that id, so without this map
 * liveness sees the upstream texture written and never read: its lifetime ends
 * where it starts, it is never released, and its slot is never reused.
 *
 * Only ids that are (a) scoped to the reading pass's own node, (b) named for
 * the 2D pipeline colour input, and (c) written by no pass are treated as
 * aliases. That excludes real node-local textures (which some pass writes) and
 * CPU-uploaded ones such as `node_3_overlayTex` or `imageTex_step_0`.
 * @param {Array} passes List of render passes
 * @param {Set<string>} written Texture ids written by any pass
 * @returns {Map<number, Map<string, string>>} Aliases scoped to each reading pass
 */
function buildInputAliases(passes, written) {
    const aliases = new Map()

    for (let i = 0; i < passes.length; i++) {
        if (!Object.hasOwn(passes, i)) continue
        const pass = passes[i]
        if (!pass.inputs.length) continue
        const nodeId = ownProp(pass.source, 'nodeId')
        if (typeof nodeId !== 'string' || !nodeId) continue
        const ownId = ownProp(pass.source, 'stateId') ?? nodeId
        if (typeof ownId !== 'string' || !ownId) continue

        let localMap
        for (let j = 0; j < pass.inputs.length; j++) {
            const texId = pass.inputs[j]
            if (typeof texId !== 'string') continue
            if (SET_HAS.call(written, texId) || (localMap && MAP_HAS.call(localMap, texId))) continue
            let matchesPipelineInput = false
            for (let p = 0; p < PIPELINE_COLOR_INPUTS.length; p++) {
                if (texId === `${ownId}_${PIPELINE_COLOR_INPUTS[p]}`) {
                    matchesPipelineInput = true
                    break
                }
            }
            if (!matchesPipelineInput) continue

            const upstream = findUpstreamChainTexture(passes, i, nodeId)
            if (upstream) {
                if (!localMap) {
                    localMap = new Map()
                    MAP_SET.call(aliases, i, localMap)
                }
                MAP_SET.call(localMap, texId, upstream)
            }
        }
    }

    return aliases
}

/**
 * Analyzes the lifetime of each virtual texture in the pass list.
 * @param {Array} passes List of render passes
 * @returns {Map} Map<virtualId, {start: number, end: number}>
 */
export function analyzeLiveness(passes) {
    return analyzeSnapshot(snapshotPasses(passes))
}

function analyzeSnapshot({ passes, aliases }) {
    const lifetime = new Map()

    const touch = (texId, index) => {
        if (typeof texId !== 'string' || !texId) return
        // Ignore globals for liveness analysis (they are infinite)
        if (texId.startsWith('global_')) return

        if (!MAP_HAS.call(lifetime, texId)) {
            MAP_SET.call(lifetime, texId, { start: index, end: index })
        } else {
            const l = MAP_GET.call(lifetime, texId)
            l.start = Math.min(l.start, index)
            l.end = Math.max(l.end, index)
        }
    }

    for (let index = 0; index < passes.length; index++) {
        if (!Object.hasOwn(passes, index)) continue
        const pass = passes[index]
        // Inputs are read at this index, through the texture they actually name
        const local = MAP_GET.call(aliases, index)
        for (let j = 0; j < pass.inputs.length; j++) {
            const tex = pass.inputs[j]
            touch(local ? (MAP_GET.call(local, tex) ?? tex) : tex, index)
        }
        // Outputs (render targets and compute storage targets) are written at this index
        for (let j = 0; j < pass.outputs.length; j++) {
            touch(pass.outputs[j], index)
        }
    }

    return lifetime
}

/**
 * Allocates physical texture slots to virtual textures based on liveness.
 * Implements a simple Linear Scan Register Allocation algorithm.
 * @param {Array} source List of render passes
 * @returns {Map} Map<virtualId, physicalId>
 */
export function allocateResources(source) {
    const allocations = new Map()
    const snapshot = snapshotPasses(source)
    const { passes, aliases } = snapshot
    const lifetime = analyzeSnapshot(snapshot)
    // freeList: Array of { id: string, availableAfter: number }
    const freeList = []
    let physicalCount = 0

    // We iterate through passes to simulate the timeline
    for (let i = 0; i < passes.length; i++) {
        if (!Object.hasOwn(passes, i)) continue
        const pass = passes[i]

        // 1. Allocate Outputs (Definitions)
        for (let j = 0; j < pass.outputs.length; j++) {
            const texId = pass.outputs[j]
            if (texId.startsWith('global_')) continue // Globals are pre-allocated
            if (MAP_HAS.call(allocations, texId)) continue

            // Try to find a free slot
            // A slot is free if it was released in a strictly previous pass (availableAfter < i)
            // Because we are currently AT step i, we can reuse anything that finished BEFORE i.
            let freeIdx = -1
            for (let f = 0; f < freeList.length; f++) {
                if (freeList[f].availableAfter < i) {
                    freeIdx = f
                    break
                }
            }

            if (freeIdx !== -1) {
                // Reuse
                const item = freeList[freeIdx]
                const lastIdx = freeList.length - 1
                for (let f = freeIdx; f < lastIdx; f++) {
                    defineOwnIndex(freeList, f, freeList[f + 1])
                }
                freeList.length = lastIdx
                MAP_SET.call(allocations, texId, item.id)
            } else {
                // Allocate new
                const id = `phys_${physicalCount++}`
                MAP_SET.call(allocations, texId, id)
            }
        }

        // 2. Release textures whose liveness ends at this pass (both resolved
        // inputs and outputs/storageTextures). A pass may touch one texture
        // under several names (lighting's inputTex and heightMap, or both input
        // and output); release it at most once so its slot is never handed to
        // two textures that are live together.
        const touched = new Set()
        const local = MAP_GET.call(aliases, i)
        for (let j = 0; j < pass.inputs.length; j++) {
            const inputId = pass.inputs[j]
            const texId = local ? (MAP_GET.call(local, inputId) ?? inputId) : inputId
            if (typeof texId === 'string') SET_ADD.call(touched, texId)
        }
        for (let j = 0; j < pass.outputs.length; j++) {
            SET_ADD.call(touched, pass.outputs[j])
        }
        SET_FOR_EACH.call(touched, (texId) => {
            if (texId.startsWith('global_')) return

            const l = MAP_GET.call(lifetime, texId)
            // If this pass is the END of the texture's life, release it.
            if (l && l.end === i) {
                const physId = MAP_GET.call(allocations, texId)
                if (physId) {
                    // It becomes available AFTER this pass is done.
                    appendOwnArrayItem(freeList, { id: physId, availableAfter: i })
                }
            }
        })
    }

    return allocations
}
