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

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return Object.hasOwn(obj, key) ? obj[key] : undefined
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
        for (const texId of Object.values(outputs)) {
            if (typeof texId === 'string' && texId) written.push(texId)
        }
    }
    const storageTextures = ownProp(pass, 'storageTextures')
    if (isRecord(storageTextures)) {
        for (const texId of Object.values(storageTextures)) {
            if (typeof texId === 'string' && texId) written.push(texId)
        }
    }
    return written
}

// Resolve each pass once so aliases, liveness and slot reuse see the same
// textures, even when a caller supplies accessors. Preserve pass indices.
function snapshotPasses(source) {
    const passes = []
    const written = new Set()
    const count = Array.isArray(source) ? source.length : 0
    for (let i = 0; i < count; i++) {
        if (!Object.hasOwn(source, i)) continue
        const pass = source[i]
        if (!isRecord(pass)) continue
        const outputs = passOutputTextures(pass)
        for (const texId of outputs) written.add(texId)
        const inputs = ownProp(pass, 'inputs')
        passes[i] = {
            __proto__: null,
            source: pass,
            outputs,
            inputs: isRecord(inputs) ? Object.values(inputs) : [],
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
        if (!(typeof id === 'string' && id.endsWith('_write_blit')) &&
            outputs.some(tex => /^global_o[0-7]$/.test(tex) || tex.startsWith('feedback_'))) return null
        for (const texId of outputs) {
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

        for (const texId of pass.inputs) {
            if (typeof texId !== 'string') continue
            if (written.has(texId) || aliases.get(i)?.has(texId)) continue
            if (!PIPELINE_COLOR_INPUTS.some(name => texId === `${ownId}_${name}`)) continue

            const upstream = findUpstreamChainTexture(passes, i, nodeId)
            if (upstream) {
                if (!aliases.has(i)) aliases.set(i, new Map())
                aliases.get(i).set(texId, upstream)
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

        if (!lifetime.has(texId)) {
            lifetime.set(texId, { start: index, end: index })
        } else {
            const l = lifetime.get(texId)
            l.start = Math.min(l.start, index)
            l.end = Math.max(l.end, index)
        }
    }

    for (let index = 0; index < passes.length; index++) {
        if (!Object.hasOwn(passes, index)) continue
        const pass = passes[index]
        // Inputs are read at this index, through the texture they actually name
        const local = aliases.get(index)
        for (const tex of pass.inputs) touch(local?.get(tex) ?? tex, index)
        // Outputs (render targets and compute storage targets) are written at this index
        for (const tex of pass.outputs) {
            touch(tex, index)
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
        for (const texId of pass.outputs) {
            if (texId.startsWith('global_')) continue // Globals are pre-allocated
            if (allocations.has(texId)) continue

            // Try to find a free slot
            // A slot is free if it was released in a strictly previous pass (availableAfter < i)
            // Because we are currently AT step i, we can reuse anything that finished BEFORE i.
            const freeIdx = freeList.findIndex(item => item.availableAfter < i)

            if (freeIdx !== -1) {
                // Reuse
                const item = freeList.splice(freeIdx, 1)[0]
                allocations.set(texId, item.id)
            } else {
                // Allocate new
                const id = `phys_${physicalCount++}`
                allocations.set(texId, id)
            }
        }

        // 2. Release textures whose liveness ends at this pass (both resolved
        // inputs and outputs/storageTextures). A pass may touch one texture
        // under several names (lighting's inputTex and heightMap, or both input
        // and output); release it at most once so its slot is never handed to
        // two textures that are live together.
        const touched = new Set()
        const local = aliases.get(i)
        for (const inputId of pass.inputs) {
            const texId = local?.get(inputId) ?? inputId
            if (typeof texId === 'string') touched.add(texId)
        }
        for (const texId of pass.outputs) {
            touched.add(texId)
        }
        for (const texId of touched) {
            if (texId.startsWith('global_')) continue

            const l = lifetime.get(texId)
            // If this pass is the END of the texture's life, release it.
            if (l && l.end === i) {
                const physId = allocations.get(texId)
                if (physId) {
                    // It becomes available AFTER this pass is done.
                    freeList.push({ id: physId, availableAfter: i })
                }
            }
        }
    }

    return allocations
}
