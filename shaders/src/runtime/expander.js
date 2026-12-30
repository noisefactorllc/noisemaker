import { getEffect } from './registry.js'
import { stdEnums } from '../lang/std_enums.js'
import { resolveActivePlans } from '../lang/validator.js'
import { expandPalette } from './palette-expansion.js'
import { composePointMotion } from './point-motion.js'
import { isLegacy1xEdition } from './shaders-pragma.js'

export { resolveActivePlans }

// The expander allocates this target. Importing the scene compiler here
// would load the binding evaluator and pipeline before element ids exist.
export const SCENE_COLOR_TEXTURE = 'scene_color'

const SURFACE_REF_PATTERN = /^(?:o|vol|geo|xyz|vel|rgba|mesh)[0-7]$/
const OUTPUT_SURFACE_REF_PATTERN = /^o[0-7]$/
const TEXTURE_ARG_KINDS = new Set().add('temp').add('output').add('source').add('feedback').add('vol').add('geo').add('xyz').add('vel').add('rgba').add('mesh').add('pipeline')
const READ_SURFACE_KINDS = new Set().add('output').add('source').add('xyz').add('vel').add('rgba').add('mesh')
const MAX_ARRAY_LENGTH = 0xFFFFFFFF
const STAGE_KEYS = ['glsl', 'vertex', 'fragment', 'wgsl', 'source']
const AXIS_KEYS = ['width', 'height', 'depth']
const DEFAULT_STORAGE_USAGE = ['render', 'sample', 'copySrc', 'copyDst']
const MAP_FOR_EACH = Map.prototype.forEach
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get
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
        configurable: true
    })
}

function sortOwnStrings(items, compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0)) {
    const out = []
    const len = safeArrayLength(items)
    for (let i = 0; i < len; i++) {
        if (!Object.hasOwn(items, i)) continue
        const item = items[i]
        let pos = out.length
        appendOwnArrayItem(out, item)
        while (pos > 0 && compare(out[pos - 1], item) > 0) {
            out[pos] = out[pos - 1]
            pos -= 1
        }
        out[pos] = item
    }
    return out
}

function hasOwn(obj, key) {
    return (typeof key === 'string' || typeof key === 'number') &&
        isRecord(obj) && Object.hasOwn(obj, key)
}

function safeText(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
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

function ownProp(obj, key) {
    return hasOwn(obj, key) ? obj[key] : undefined
}

// Pin the list boundary before invoking any element getters. Keep step
// identity intact for scene draws and ignore inherited array entries.
function snapshotEntries(list) {
    const entries = []
    const length = safeArrayLength(list)
    if (length <= 0) return entries
    for (let i = 0; i < length; i++) {
        if (Object.hasOwn(list, i)) appendOwnArrayItem(entries, list[i])
    }
    return entries
}

function isSkipped(step) {
    return ownProp(ownProp(step, 'args'), '_skip') === true
}

function defineOwnProp(obj, key, value) {
    Object.defineProperty(obj, key, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true
    })
    return obj
}
// Compiled control-flow plan type -> DSL keyword
const CONTROL_FLOW_KEYWORDS = Object.assign(Object.create(null), {
    Branch: 'if',
    Break: 'break',
    Continue: 'continue',
    Return: 'return'
})

function isTextureArg(arg, globals, name) {
    if (typeof arg === 'string') return ownProp(globals, name)?.type === 'surface'
    return isRecord(arg) && SET_HAS.call(TEXTURE_ARG_KINDS, ownProp(arg, 'kind'))
}

function writeTarget(name, kind) {
    return `${kind === 'feedback' ? 'feedback' : 'global'}_${name}`
}

/**
 * The per-component range of a vec3 parameter, for bound components: a scalar
 * min or max applies to all three components, an array of three gives one per
 * component. A parameter without a finite min and max for every component has
 * no range, and a bound component then takes its 0..1 value as it is.
 */
function vec3UniformRange(def) {
    const components = (bound) => {
        if (Number.isFinite(bound)) return [bound, bound, bound]
        if (safeArrayLength(bound) === 3 &&
            Object.hasOwn(bound, 0) && Object.hasOwn(bound, 1) && Object.hasOwn(bound, 2)) {
            const v0 = bound[0]
            const v1 = Object.hasOwn(bound, 1) ? bound[1] : undefined
            const v2 = Object.hasOwn(bound, 2) ? bound[2] : undefined
            if (Number.isFinite(v0) && Number.isFinite(v1) && Number.isFinite(v2)) {
                return [v0, v1, v2]
            }
        }
        return null
    }
    const min = components(ownProp(def, 'min'))
    const max = components(ownProp(def, 'max'))
    return min && max ? { type: 'vec3', min, max } : null
}

/** Register passthrough outputs for a node that doesn't generate passes */
function registerPassthrough(nodeId, textureMap, currentInput, currentInput3d, currentInputGeo, currentInputXyz, currentInputVel, currentInputRgba) {
    if (currentInput) MAP_SET.call(textureMap, `${nodeId}_out`, currentInput)
    if (currentInput3d) MAP_SET.call(textureMap, `${nodeId}_out3d`, currentInput3d)
    if (currentInputGeo) MAP_SET.call(textureMap, `${nodeId}_outGeo`, currentInputGeo)
    if (currentInputXyz) MAP_SET.call(textureMap, `${nodeId}_outXyz`, currentInputXyz)
    if (currentInputVel) MAP_SET.call(textureMap, `${nodeId}_outVel`, currentInputVel)
    if (currentInputRgba) MAP_SET.call(textureMap, `${nodeId}_outRgba`, currentInputRgba)
}

/** Ensure the blit copy program is registered */
function ensureBlitProgram(programs) {
    if (hasOwn(programs, 'blit')) return
    programs['blit'] = {
        fragment: `#version 300 es
            precision highp float;
            in vec2 v_texCoord;
            uniform sampler2D src;
            out vec4 fragColor;
            void main() {
                fragColor = texture(src, v_texCoord);
            }`,
        wgsl: `
            struct FragmentInput {
                @builtin(position) position: vec4<f32>,
                @location(0) uv: vec2<f32>,
            }

            @group(0) @binding(0) var src: texture_2d<f32>;
            @group(0) @binding(1) var srcSampler: sampler;

            @fragment
            fn main(in: FragmentInput) -> @location(0) vec4<f32> {
                let uv = vec2<f32>(in.uv.x, 1.0 - in.uv.y);
                return textureSample(src, srcSampler, uv);
            }
        `,
        fragmentEntryPoint: 'main'
    }
}

/** Resolve a surface ref string to a global_ prefixed name */
function resolveGlobalSurfaceRef(name) {
    if (name === 'none') return 'none'
    if (name.startsWith('global_')) return name
    if (SURFACE_REF_PATTERN.test(name)) return `global_${name}`
    return name
}

/**
 * Find globals deliberately shared by different effects in a chain.
 * Used only under `shaders 1*` legacy editions, whose 1.x definitions predate
 * explicit `cooperatingGroups` declarations.
 */
function collectGlobalTextureUsers(chain) {
    const users = new Map()
    const effects = new Set()
    const chainLen = safeArrayLength(chain)
    for (let i = 0; i < chainLen; i++) {
        if (!Object.hasOwn(chain, i)) continue
        const step = chain[i]
        if (!isRecord(step) || step.builtin || isSkipped(step)) continue
        const effect = getEffect(step.op)
        if (effect) SET_ADD.call(effects, effect)
    }
    const recordRef = (effect, ref) => {
        if (typeof ref !== 'string' || !ref.startsWith('global_')) return
        let set = MAP_GET.call(users, ref)
        if (!set) {
            set = new Set()
            MAP_SET.call(users, ref, set)
        }
        SET_ADD.call(set, effect)
    }
    SET_FOR_EACH.call(effects, (effect) => {
        if (isRecord(effect.textures)) {
            const keys = Object.keys(effect.textures)
            for (let i = 0; i < keys.length; i++) recordRef(effect, keys[i])
        }
        if (isRecord(effect.textures3d)) {
            const keys = Object.keys(effect.textures3d)
            for (let i = 0; i < keys.length; i++) recordRef(effect, keys[i])
        }
        if (isRecord(effect.globals)) {
            const keys = Object.keys(effect.globals)
            for (let i = 0; i < keys.length; i++) {
                const spec = effect.globals[keys[i]]
                if (spec) recordRef(effect, spec.default)
            }
        }
        recordRef(effect, effect.outputTex)
        recordRef(effect, effect.outputTex3d)
        recordRef(effect, effect.outputGeo)
        recordRef(effect, effect.outputXyz)
        recordRef(effect, effect.outputVel)
        recordRef(effect, effect.outputRgba)
        const passes = snapshotEntries(effect.passes)
        for (let i = 0; i < passes.length; i++) {
            const pass = passes[i]
            if (!isRecord(pass)) continue
            if (isRecord(pass.inputs)) {
                const keys = Object.keys(pass.inputs)
                for (let k = 0; k < keys.length; k++) recordRef(effect, pass.inputs[keys[k]])
            }
            if (isRecord(pass.outputs)) {
                const keys = Object.keys(pass.outputs)
                for (let k = 0; k < keys.length; k++) recordRef(effect, pass.outputs[keys[k]])
            }
        }
    })
    return users
}

const LEGACY_PARTICLE_SHARED_GLOBALS = new Set().add('global_xyz').add('global_vel').add('global_rgba')
const LEGACY_MESH_GLOBAL_RE = /^global_mesh\d+_(positions|normals)$/

/**
 * Resolve cooperating-group declarations for an effect definition.
 *
 * Native 2.x definitions (carrying `cooperatingGroups`, `tiling`, `loopLevel`,
 * or Portable v2 `format`) and user packages use only explicit
 * `cooperatingGroups` declarations so private `global_*` textures stay
 * isolated unless explicitly shared. Legacy 1.x catalog bundles in `points`
 * and `render` predate `cooperatingGroups` and those 2.x fields; when loaded
 * onto a 2.x core without a `shaders 1` pragma, synthesize their three known
 * cooperating families (`particles`, `loop`, `mesh`) while keeping all other
 * `global_*` textures private.
 */
function cooperatingGroupsForEffect(effectDef) {
    if (!isRecord(effectDef)) return null
    if (Array.isArray(effectDef.cooperatingGroups)) return effectDef.cooperatingGroups
    if (
        effectDef.tiling !== undefined ||
        effectDef.loopLevel !== undefined ||
        effectDef.format !== undefined ||
        (effectDef.namespace !== 'points' && effectDef.namespace !== 'render')
    ) {
        return null
    }

    const readGlobals = new Set()
    const writeGlobals = new Set()
    if (isRecord(effectDef.textures)) {
        const keys = Object.keys(effectDef.textures)
        for (let i = 0; i < keys.length; i++) {
            if (keys[i].startsWith('global_')) SET_ADD.call(writeGlobals, keys[i])
        }
    }
    const outNames = [effectDef.outputXyz, effectDef.outputVel, effectDef.outputRgba]
    for (let i = 0; i < outNames.length; i++) {
        const outName = outNames[i]
        if (typeof outName === 'string' && outName.startsWith('global_')) SET_ADD.call(writeGlobals, outName)
    }
    const effectPasses = snapshotEntries(effectDef.passes)
    for (let i = 0; i < effectPasses.length; i++) {
        const pass = effectPasses[i]
        if (!isRecord(pass)) continue
        if (isRecord(pass.inputs)) {
            const keys = Object.keys(pass.inputs)
            for (let k = 0; k < keys.length; k++) {
                const ref = pass.inputs[keys[k]]
                if (typeof ref === 'string' && ref.startsWith('global_')) SET_ADD.call(readGlobals, ref)
            }
        }
        if (isRecord(pass.outputs)) {
            const keys = Object.keys(pass.outputs)
            for (let k = 0; k < keys.length; k++) {
                const ref = pass.outputs[keys[k]]
                if (typeof ref === 'string' && ref.startsWith('global_')) SET_ADD.call(writeGlobals, ref)
            }
        }
    }
    const allGlobals = new Set()
    SET_FOR_EACH.call(readGlobals, (name) => SET_ADD.call(allGlobals, name))
    SET_FOR_EACH.call(writeGlobals, (name) => SET_ADD.call(allGlobals, name))
    const groups = []

    const particleResources = {}
    let particleHasWrite = false
    let particleResourceCount = 0
    SET_FOR_EACH.call(LEGACY_PARTICLE_SHARED_GLOBALS, (name) => {
        if (!SET_HAS.call(allGlobals, name)) return
        const r = SET_HAS.call(readGlobals, name)
        const w = SET_HAS.call(writeGlobals, name)
        if (w) particleHasWrite = true
        particleResources[name] = r && w ? 'read-write' : (w ? 'write' : 'read')
        particleResourceCount += 1
    })
    if (particleResourceCount > 0) {
        const isOwner = Boolean(effectDef.textures && effectDef.textures.global_xyz)
        appendOwnArrayItem(groups, {
            group: 'particles',
            role: isOwner ? 'owner' : (particleHasWrite ? 'reader-writer' : 'reader'),
            resources: particleResources
        })
    }

    if (SET_HAS.call(allGlobals, 'global_accum')) {
        const r = SET_HAS.call(readGlobals, 'global_accum')
        const w = SET_HAS.call(writeGlobals, 'global_accum')
        appendOwnArrayItem(groups, {
            group: 'loop',
            role: w ? (r ? 'reader-writer' : 'writer') : 'reader',
            resources: { global_accum: r && w ? 'read-write' : (w ? 'write' : 'read') }
        })
    }

    const meshResources = {}
    let meshResourceCount = 0
    SET_FOR_EACH.call(allGlobals, (name) => {
        if (!LEGACY_MESH_GLOBAL_RE.test(name)) return
        meshResources[name] = effectDef.externalMesh ? 'host-filled' : 'read'
        meshResourceCount += 1
    })
    if (meshResourceCount > 0) {
        appendOwnArrayItem(groups, {
            group: 'mesh',
            role: effectDef.externalMesh ? 'host-filled' : 'reader',
            resources: meshResources
        })
    }

    return groups.length > 0 ? groups : null
}

/**
 * Look up a declared (or legacy 1.x synthesized) cooperating-group resource
 * entry on an effect definition.
 */
function findCooperatingGroupResource(effectDef, texName) {
    const groups = cooperatingGroupsForEffect(effectDef)
    const groupLen = safeArrayLength(groups)
    if (groupLen <= 0) return null
    for (let i = 0; i < groupLen; i++) {
        if (!Object.hasOwn(groups, i)) continue
        const entry = groups[i]
        if (isRecord(entry) && hasOwn(entry.resources, texName)) {
            return {
                group: entry.group,
                role: entry.role,
                resourceRole: entry.resources[texName]
            }
        }
    }
    return null
}

const GROUP_OWNER_ROLES = new Set().add('owner').add('writer').add('host-filled')
const LEGACY_PARTICLE_TEX_RE = /^global_(xyz|vel|rgba|points_trail|life_data|[a-z]+_base_color)$/

/**
 * Scan a chain to resolve each non-particle cooperating group's scope ID and
 * owner metadata. When the group's owner/writer/host-filled member carries an
 * `_id:`, the group keys its shared state under that element's identity key;
 * otherwise it keeps the chain scope ID.
 */
function collectChainCooperatingGroups(chain, chainScopeId) {
    const groups = new Map()
    const chainLen = safeArrayLength(chain)
    for (let s = 0; s < chainLen; s++) {
        if (!Object.hasOwn(chain, s)) continue
        const step = chain[s]
        if (!isRecord(step) || step.builtin || isSkipped(step) || step.scene) continue
        const effectDef = getEffect(step.op)
        const effectGroups = cooperatingGroupsForEffect(effectDef)
        const groupLen = safeArrayLength(effectGroups)
        if (groupLen <= 0) continue
        const stepArgs = ownProp(step, 'args')
        const identity = typeof ownProp(stepArgs, '_id') === 'string' && !step.idDuplicate ? elementIdentity(step) : null
        const stateKey = identity !== null ? elementStateKey(identity, step.op) : null
        for (let g = 0; g < groupLen; g++) {
            if (!Object.hasOwn(effectGroups, g)) continue
            const entry = effectGroups[g]
            if (!isRecord(entry) || entry.group === 'particles') continue
            const existing = MAP_GET.call(groups, entry.group)
            const isOwner = SET_HAS.call(GROUP_OWNER_ROLES, entry.role)
            const resourceKeys = isRecord(entry.resources) ? Object.keys(entry.resources) : []
            if (!existing) {
                const resSet = new Set()
                for (let k = 0; k < resourceKeys.length; k++) SET_ADD.call(resSet, resourceKeys[k])
                MAP_SET.call(groups, entry.group, {
                    group: entry.group,
                    scopeId: isOwner && stateKey ? stateKey : chainScopeId,
                    ownerStep: isOwner ? step.temp : null,
                    ownerOp: isOwner ? step.op : null,
                    ownerIdentity: isOwner ? identity : null,
                    ownerKey: isOwner ? stateKey : null,
                    resources: resSet
                })
            } else {
                for (let k = 0; k < resourceKeys.length; k++) SET_ADD.call(existing.resources, resourceKeys[k])
                if (isOwner && existing.ownerStep === null) {
                    if (stateKey) existing.scopeId = stateKey
                    existing.ownerStep = step.temp
                    existing.ownerOp = step.op
                    existing.ownerIdentity = identity
                    existing.ownerKey = stateKey
                }
            }
        }
    }
    return groups
}

/**
 * Expands the Logical Graph (plans) into a Render Graph (passes).
 *
 * ## Texture Pipeline
 *
 * Effects can use standard 2D textures or 3D volumetric textures:
 *
 * ### 2D Textures (standard pipeline)
 * - `inputTex` - 2D input from previous effect in chain
 * - `outputTex` - 2D output to next effect in chain
 *
 * ### 3D Textures (volumetric pipeline)
 * - `inputTex3d` - 3D volume input from previous effect
 * - `outputTex3d` - 3D volume output to next effect
 *
 * 3D textures can be defined in effect `textures3d` property for true 3D storage:
 * ```javascript
 * textures3d = {
 *   myVolume: { width: 64, height: 64, depth: 64, format: 'rgba16f' }
 * }
 * ```
 *
 * Alternatively, effects can expose an existing internal texture (like a 2D atlas
 * representing 3D volume data) as the 3D output using the `outputTex3d` property:
 * ```javascript
 * // Declare the internal texture that holds 3D volume data
 * outputTex3d = "volumeCache";
 * ```
 *
 * ### Geometry Buffer (geoBuffer pipeline)
 * - `inputGeo` - Geometry buffer input from previous effect (normals + depth)
 * - `outputGeo` - Geometry buffer output to next effect
 *
 * The geometry buffer contains precomputed surface normals and depth from
 * 3D raymarched effects, enabling downstream post-processing without re-raymarching:
 * ```javascript
 * // Expose geoBuffer as the geometry output
 * outputGeo = "geoBuffer";
 * ```
 *
 * Note: WebGL2 can sample 3D textures but cannot render directly to them.
 * For compute-style writes to 3D textures, use WebGPU backend.
 *
 * @param {object} compilationResult { plans, diagnostics, render }
 * @param {object} [options] - Expansion options
 * @param {object} [options.shaderOverrides] - Per-step shader overrides, keyed by step index
 *   Example: { 0: { main: { glsl: '...', wgsl: '...' } } }
 * @returns {object} { passes, errors, programs, textureSpecs, renderSurface, mediaSteps }
 */
/**
 * The key an element with an `_id:` gives its state: its id and its resolved,
 * namespaced op name. Each state texture and size parameter of the element
 * takes it in place of its chain and step position, so a replacement effect
 * under the same id gets new state.
 * @param {string} id - The element's `_id:`
 * @param {string} op - Its resolved op name, such as `synth.reactionDiffusion`
 * @returns {string}
 */
export function elementStateKey(id, op) {
    if (typeof id !== 'string' || typeof op !== 'string') {
        throw new TypeError('elementStateKey requires string id and op')
    }
    return `id_${id}@${op}`
}

// A standalone shader defaults to the authored SDR path. Specialize only
// the program's copy, before the backend builds its source-based cache key.
// Both declarations survive whitespace removal in the bundled shaders.
function specializeColor(stages) {
    const result = { ...stages }
    for (let i = 0; i < STAGE_KEYS.length; i++) {
        const stage = STAGE_KEYS[i]
        const text = result[stage]
        if (typeof text !== 'string' || !text.includes('nmExtendedColor')) continue
        result[stage] = text.replace(/\b(const\s+(?:bool\s+nmExtendedColor|nmExtendedColor\s*:\s*bool)\s*=\s*)false(?=\s*;)/g, '$1true')
    }
    return result
}

/**
 * The pattern of an element's instance identity, the `id` of elementStateKey():
 * its `_id:`, or, inside a part, the `/`-joined key names of its enclosing
 * `use` sites, outermost first, and its own `_id:`. A use's key name can end
 * in `'` (an S010 duplicate), so no instance takes another's identity.
 */
export const ELEMENT_IDENTITY = "[A-Za-z][A-Za-z0-9_]*'*(?:/[A-Za-z][A-Za-z0-9_]*'*)*"

/**
 * The instance identity of a step with an `_id:` (ELEMENT_IDENTITY).
 * @param {object} step - A compiled step whose args hold an `_id:`
 * @returns {string}
 */
export function elementIdentity(step) {
    const args = ownProp(step, 'args')
    const id = ownProp(args, '_id')
    if (typeof id !== 'string') {
        throw new TypeError('elementIdentity requires a step object with a string args._id')
    }
    const idScope = ownProp(step, 'idScope')
    return typeof idScope === 'string' && idScope ? `${idScope}/${id}` : id
}

export function expand(compilationResult, options = {}) {
    return expandScenePlans(compilationResult, null, options)
}

// Internal scene scheduling uses indices into the resolved, active plans.
// The public expander always follows the authored order.
export function expandScenePlans(compilationResult, order, options = {}) {
    const opts = isRecord(options) ? options : {}
    const rawShaderOverrides = ownProp(opts, 'shaderOverrides')
    const shaderOverrides = isRecord(rawShaderOverrides) ? rawShaderOverrides : {}
    const passes = []
    const errors = []
    const programs = {}
    const textureSpecs = {} // nodeId_texName -> { width, height, format, is3D?, depth? }
    // id -> { op, key, state: { name: keyed name } } for each element keyed by its `_id:`
    const elementKeys = {}
    // step index -> { op, state: { name: key }, shared?: { name: binding } }:
    // each element's own state and references to shared cooperating-group owners
    const stepStateKeys = {}
    const cooperatingBindings = []
    const textureMap = new Map() // logical_id -> virtual_texture_id
    const writtenVolumes = new Map() // exported volume -> source sizing uniform
    const readVolumes = new Map() // reader sizing scope -> volume and preceding writer
    const exportedTextures = new Map() // exported atlas -> source texture
    const recordExport = (target, source) => {
        // Keep the producer visible at the copy. Only forward reads need
        // to follow the surface name after another writer replaces it.
        MAP_SET.call(exportedTextures, target, MAP_GET.call(exportedTextures, source) ?? source)
        if (textureSpecs[source]) textureSpecs[target] = { ...textureSpecs[source] }
    }
    // Media steps bound to per-step external textures (imageTex_step_N, where
    // N is the step's node index, or `<key>_imageTex` for an element keyed by
    // its `_id:`). One entry per distinct texture id so hosts can upload
    // sources and publish imageSize without reproducing the numbering
    // themselves (issue #308).
    const mediaSteps = []
    const mediaStepIds = new Set()
    // A dependency can run before an earlier statement without changing
    // which authored write supplies the implicit render surface.
    let lastWrittenSurface = null
    let lastWritePlan = -1
    function recordWrite(planIndex, surface) {
        if (planIndex < lastWritePlan) return
        lastWritePlan = planIndex
        lastWrittenSurface = surface
    }

    if (!isRecord(compilationResult)) {
        appendOwnArrayItem(errors, { message: 'Invalid compilation result: expected an object' })
        return {
            passes,
            errors,
            programs,
            textureSpecs,
            renderSurface: null,
            mediaSteps,
            elementKeys,
            stepStateKeys,
            cooperatingBindings
        }
    }

    const legacy1x = isLegacy1xEdition(compilationResult)
    const extendedColor = !legacy1x && ownProp(compilationResult, 'gamut') === 'p3'

    // Helper to resolve enum paths
    const resolveEnum = (path) => {
        if (typeof path !== 'string') return null
        const parts = path.split('.')
        let node = stdEnums
        for (let i = 0; i < parts.length; i++) {
            const part = parts[i]
            if (isRecord(node) && Object.hasOwn(node, part) && node[part]) {
                node = node[part]
            } else {
                return null
            }
        }
        return isRecord(node) && Object.hasOwn(node, 'value') && node.value !== undefined
            ? node.value
            : null
    }

    // 1. Expand each plan into passes
    const rawPlans = snapshotEntries(ownProp(compilationResult, 'plans'))
    const plans = resolveActivePlans(rawPlans)
    const planCount = Math.max(0, safeArrayLength(plans))
    const executionOrder = order === null ? null : []
    const sceneDraws = order === null ? null : []
    if (order !== null) {
        if (safeArrayLength(order) !== planCount) {
            throw new RangeError('Scene plan order must cover all active plans')
        }
        const seen = new Set()
        for (let i = 0; i < planCount; i++) {
            const index = Object.hasOwn(order, i) ? order[i] : undefined
            if (!Number.isInteger(index) || index < 0 || index >= planCount || SET_HAS.call(seen, index)) {
                throw new RangeError('Invalid or repeated index in scene plan order')
            }
            SET_ADD.call(seen, index)
            appendOwnArrayItem(executionOrder, index)
        }
    }
    for (let position = 0; position < planCount; position++) {
        const planIndex = executionOrder === null ? position : executionOrder[position]
        const plan = Object.hasOwn(plans, planIndex) ? plans[planIndex] : undefined
        if (!isRecord(plan)) {
            appendOwnArrayItem(errors, { message: 'Invalid plan entry: expected an object' })
            continue
        }
        // Branch, Break, Continue and Return plans have no chain. The parser
        // and validator accept them, but the runtime does not execute them.
        const sourceChain = ownProp(plan, 'chain')
        if (!Array.isArray(sourceChain)) {
            const type = ownProp(plan, 'type')
            const keyword = (typeof type === 'string' && Object.hasOwn(CONTROL_FLOW_KEYWORDS, type))
                ? CONTROL_FLOW_KEYWORDS[type]
                : safeText(type)
            appendOwnArrayItem(errors, { message: `The runtime does not yet execute control flow ('${keyword}')` })
            continue
        }
        const chain = snapshotEntries(sourceChain)
        // Storage passes look ahead to the inline write. Resolve its target
        // once so the write itself uses the same surface and feedback mode.
        const writeTargets = new Map()
        const inlineTarget = (step) => {
            if (!MAP_HAS.call(writeTargets, step)) {
                const tex = ownProp(ownProp(step, 'args'), 'tex')
                MAP_SET.call(writeTargets, step, tex && { name: ownProp(tex, 'name'), kind: ownProp(tex, 'kind') })
            }
            return MAP_GET.call(writeTargets, step)
        }
        // Each plan is a chain of effects
        // We need to track the "current" output texture as we traverse the chain
        let currentInput = null      // 2D pipeline texture
        let currentInput3d = null    // 3D pipeline texture (for volumetric effects)
        let currentInputGeo = null   // Geometry buffer texture (normals + depth)
        let currentInputXyz = null   // Agent position texture (for particle effects)
        let currentInputVel = null   // Agent velocity texture (for particle effects)
        let currentInputRgba = null  // Agent color texture (for particle effects)
        let lastInlineWriteTarget = null  // Track the last inline write target to avoid redundant final blit

        // Resolve the plan's write once for feedback, storage, render passes and the final blit.
        const write = ownProp(plan, 'write')
        const outName = typeof write === 'string' ? write : ownProp(write, 'name')
        const outKind = ownProp(write, 'kind')
        const planTarget = typeof outName === 'string' && outName.length > 0 && outName !== 'none'
            ? writeTarget(outName, outKind)
            : null

        // Track the current particle pipeline scope. When an effect creates particle
        // textures (declares `particles` owner / outputXyz), it becomes the scope owner.
        // Shared particle surfaces (`global_xyz`, `global_vel`, `global_rgba`) suffix
        // with this ID; behavior and renderer private textures keep their own instance scope.
        let currentParticlePipelineId = null
        let particleWriter = null
        let currentParticleOwner = null
        // Forwarded particle pipeline surfaces set on the owning emitter (render/pointsEmit).
        // Inherited by downstream behaviors unless a behavior explicitly overrides the surface;
        // reset whenever a new emitter starts a particle pipeline so earlier emitters never leak.
        let currentParticleHeightTex = null
        let currentParticleDiffuseTex = null
        let currentParticleFieldActive = 0
        let currentParticleDiffuseActive = 0

        // Pipeline uniforms accumulate from upstream effects for downstream consumption
        // Example: noise3d sets volumeSize, cellularAutomata3d uses it without declaring it
        let pipelineUniforms = Object.create(null)
        const chainScopeId = `chain_${planIndex}`
        const volumeSizeParam = `volumeSize_${chainScopeId}`
        let currentVolumeSizeParam = volumeSizeParam
        const chainCooperatingGroups = legacy1x ? new Map() : collectChainCooperatingGroups(chain, chainScopeId)
        const globalTextureUsers = legacy1x ? collectGlobalTextureUsers(chain) : null
        const seenEffects = legacy1x ? new Set() : null
        const seenPrivateGlobals = new Map() // private global_* name -> first nodeId that claimed chainScopeId
        MAP_FOR_EACH.call(chainCooperatingGroups, (groupInfo) => {
            if (groupInfo.scopeId === chainScopeId && groupInfo.resources) {
                SET_FOR_EACH.call(groupInfo.resources, (res) => {
                    MAP_SET.call(seenPrivateGlobals, res, `group:${groupInfo.group}`)
                })
            }
        })
        const sizeParamOwners = new Map() // chain-scoped sizing param -> first node that sizes from it
        const stepStates = new Map() // step.temp -> per-step snapshot of channels, scopes, and pipelineUniforms
        const snapshotStepState = () => ({
            currentInput,
            currentInput3d,
            currentInputGeo,
            currentInputXyz,
            currentInputVel,
            currentInputRgba,
            currentParticlePipelineId,
            particleWriter,
            currentParticleOwner,
            currentParticleHeightTex,
            currentParticleDiffuseTex,
            currentParticleFieldActive,
            currentParticleDiffuseActive,
            currentVolumeSizeParam,
            pipelineUniforms: Object.assign(Object.create(null), pipelineUniforms)
        })
        const restoreStepState = (fromTemp) => {
            const saved = fromTemp !== null && fromTemp !== undefined ? MAP_GET.call(stepStates, fromTemp) : null
            if (saved) {
                currentInput = saved.currentInput
                currentInput3d = saved.currentInput3d
                currentInputGeo = saved.currentInputGeo
                currentInputXyz = saved.currentInputXyz
                currentInputVel = saved.currentInputVel
                currentInputRgba = saved.currentInputRgba
                currentParticlePipelineId = saved.currentParticlePipelineId
                particleWriter = saved.particleWriter
                currentParticleOwner = saved.currentParticleOwner
                currentParticleHeightTex = saved.currentParticleHeightTex
                currentParticleDiffuseTex = saved.currentParticleDiffuseTex
                currentParticleFieldActive = saved.currentParticleFieldActive
                currentParticleDiffuseActive = saved.currentParticleDiffuseActive
                currentVolumeSizeParam = saved.currentVolumeSizeParam
                pipelineUniforms = Object.assign(Object.create(null), saved.pipelineUniforms)
            } else if (fromTemp === null) {
                currentInput = null
                currentInput3d = null
                currentInputGeo = null
                currentInputXyz = null
                currentInputVel = null
                currentInputRgba = null
                currentParticlePipelineId = null
                particleWriter = null
                currentParticleOwner = null
                currentParticleHeightTex = null
                currentParticleDiffuseTex = null
                currentParticleFieldActive = 0
                currentParticleDiffuseActive = 0
                currentVolumeSizeParam = volumeSizeParam
                pipelineUniforms = Object.create(null)
            }
        }

        const chainLength = chain.length
        for (let stepIndex = 0; stepIndex < chainLength; stepIndex++) {
            const step = chain[stepIndex]
            if (!isRecord(step)) continue
            restoreStepState(step.from)
            // Handle builtin read operations - these just set the current input
            if (step.builtin && step.op === '_read') {
                if (isSkipped(step)) {
                    if (step.from !== null && step.from !== undefined) {
                        registerPassthrough(`node_${step.temp}`, textureMap, currentInput, currentInput3d, currentInputGeo, currentInputXyz, currentInputVel, currentInputRgba)
                    } else {
                        currentInput = null
                    }
                    MAP_SET.call(stepStates, step.temp, snapshotStepState())
                    continue
                }
                const tex = ownProp(ownProp(step, 'args'), 'tex')
                const texKind = ownProp(tex, 'kind')
                const texName = ownProp(tex, 'name')
                if (tex && SET_HAS.call(READ_SURFACE_KINDS, texKind) && typeof texName === 'string' && texName.length > 0 && texName !== 'none') {
                    currentInput = `global_${texName}`  // e.g., 'global_o0', 'global_xyz0', 'global_mesh0'
                }
                // Register the read output so subsequent steps can find it via step.from
                const nodeId = `node_${step.temp}`
                if (currentInput) MAP_SET.call(textureMap, `${nodeId}_out`, currentInput)
                MAP_SET.call(stepStates, step.temp, snapshotStepState())
                continue
            }
            if (step.builtin && step.op === '_read3d') {
                if (isSkipped(step)) {
                    if (step.from !== null && step.from !== undefined) {
                        registerPassthrough(`node_${step.temp}`, textureMap, currentInput, currentInput3d, currentInputGeo, currentInputXyz, currentInputVel, currentInputRgba)
                    } else {
                        currentInput3d = null
                        currentInputGeo = null
                    }
                    MAP_SET.call(stepStates, step.temp, snapshotStepState())
                    continue
                }
                const args = ownProp(step, 'args')
                const tex3d = ownProp(args, 'tex3d')
                const geo = ownProp(args, 'geo')
                if (tex3d) {
                    const tex3dName = typeof tex3d === 'string' ? tex3d : ownProp(tex3d, 'name')
                    if (typeof tex3dName === 'string' && tex3dName.length > 0 && tex3dName !== 'none') {
                        // Handle VolRef (vol0-vol7) or plain name
                        if (ownProp(tex3d, 'kind') === 'vol' || ownProp(tex3d, 'type') === 'VolRef') {
                            currentInput3d = `global_${tex3dName}`  // e.g., 'global_vol0'
                        } else {
                            currentInput3d = tex3dName
                        }
                    }
                }
                if (geo) {
                    const geoName = typeof geo === 'string' ? geo : ownProp(geo, 'name')
                    if (typeof geoName === 'string' && geoName.length > 0 && geoName !== 'none') {
                        // Handle GeoRef (geo0-geo7) or plain name
                        if (ownProp(geo, 'kind') === 'geo' || ownProp(geo, 'type') === 'GeoRef') {
                            currentInputGeo = `global_${geoName}`  // e.g., 'global_geo0'
                        } else {
                            currentInputGeo = geoName
                        }
                    }
                }
                // Resolve the producer scope after all plans have been expanded:
                // readers may precede writers to consume the previous frame.
                const nodeId = `node_${step.temp}`
                const volume = MAP_GET.call(writtenVolumes, currentInput3d)
                if (currentInput3d) {
                    // Preserve the writer visible at this read. A later filter
                    // may rewrite the same surface without becoming its size owner.
                    const existingOwner = MAP_GET.call(sizeParamOwners, volumeSizeParam)
                    currentVolumeSizeParam = (existingOwner !== undefined && existingOwner !== nodeId)
                        ? `${volumeSizeParam}_${nodeId}`
                        : volumeSizeParam
                    MAP_SET.call(sizeParamOwners, currentVolumeSizeParam, nodeId)
                    MAP_SET.call(readVolumes, currentVolumeSizeParam, { surface: currentInput3d, writer: volume })
                    pipelineUniforms.volumeSize = volume?.value ?? 64
                    pipelineUniforms[currentVolumeSizeParam] = pipelineUniforms.volumeSize
                }
                // Register the read3d output so subsequent steps can find it via step.from
                if (currentInput3d) MAP_SET.call(textureMap, `${nodeId}_out3d`, currentInput3d)
                if (currentInputGeo) MAP_SET.call(textureMap, `${nodeId}_outGeo`, currentInputGeo)
                MAP_SET.call(stepStates, step.temp, snapshotStepState())
                continue
            }

            // Handle builtin write operations - these output to a surface AND pass through
            // This makes write() chainable: noise().write(o0).blur() works
            if (step.builtin && step.op === '_write') {
                const tex = inlineTarget(step)
                if (tex && currentInput) {
                    const texName = ownProp(tex, 'name')
                    // Skip blit if target is missing/non-string or "none" - just pass through
                    if (typeof texName === 'string' && texName.length > 0 && texName !== 'none') {
                        const targetSurface = writeTarget(texName, tex.kind)

                        // Track last written surface and inline write target even when
                        // currentInput is already targetSurface (e.g. read(o0).write(o0))
                        recordWrite(planIndex, texName)
                        lastInlineWriteTarget = { kind: tex.kind, name: texName, input: currentInput }

                        // Only add blit if the current input is not already the target surface
                        if (currentInput !== targetSurface) {
                            const nodeId = `node_${step.temp}`
                            const blitPass = {
                                id: `${nodeId}_write_blit`,
                                program: 'blit',
                                type: 'render',
                                inputs: { src: currentInput },
                                outputs: { color: targetSurface },
                                uniforms: {},
                                nodeId: nodeId,
                                stepIndex: step.temp
                            }
                            appendOwnArrayItem(passes, blitPass)

                            ensureBlitProgram(programs)
                        }
                    }

                    // Pass through: the output of write() is the same texture that was written
                    // This allows chaining: noise().write(o0).blur() - blur receives the texture
                    const nodeId = `node_${step.temp}`
                    MAP_SET.call(textureMap, `${nodeId}_out`, currentInput)
                    // currentInput stays the same - we pass through the input texture
                }
                MAP_SET.call(stepStates, step.temp, snapshotStepState())
                continue
            }

            // Handle builtin write3d operations - write 3D volume and geometry to global surfaces
            // This makes write3d() chainable: noise3d().write3d(vol0, geo0).render3d() works
            if (step.builtin && step.op === '_write3d') {
                const args = ownProp(step, 'args')
                const tex3d = ownProp(args, 'tex3d')
                const geo = ownProp(args, 'geo')
                const nodeId = `node_${step.temp}`

                // Blit 3D volume to target global surface (skip if missing/non-string or "none")
                const tex3dName = ownProp(tex3d, 'name')
                if (typeof tex3dName === 'string' && tex3dName.length > 0 && tex3dName !== 'none' && currentInput3d) {
                    const targetVol = `global_${tex3dName}`
                    recordExport(targetVol, currentInput3d)
                    if (pipelineUniforms.volumeSize !== undefined) {
                        MAP_SET.call(writtenVolumes, targetVol, { param: currentVolumeSizeParam, value: pipelineUniforms.volumeSize })
                    }

                    // Only add blit if the current input is not already the target
                    if (currentInput3d !== targetVol) {
                        const blitPass = {
                            id: `${nodeId}_write3d_vol_blit`,
                            program: 'blit',
                            type: 'render',
                            inputs: { src: currentInput3d },
                            outputs: { color: targetVol },
                            uniforms: {},
                            nodeId: nodeId,
                            stepIndex: step.temp
                        }
                        appendOwnArrayItem(passes, blitPass)

                        ensureBlitProgram(programs)
                    }
                }

                // Blit geometry buffer to target global surface (skip if missing/non-string or "none")
                const geoName = ownProp(geo, 'name')
                if (typeof geoName === 'string' && geoName.length > 0 && geoName !== 'none' && currentInputGeo) {
                    const targetGeo = `global_${geoName}`
                    recordExport(targetGeo, currentInputGeo)

                    // Only add blit if the current input is not already the target
                    if (currentInputGeo !== targetGeo) {
                        const geoBlitPass = {
                            id: `${nodeId}_write3d_geo_blit`,
                            program: 'blit',
                            type: 'render',
                            inputs: { src: currentInputGeo },
                            outputs: { color: targetGeo },
                            uniforms: {},
                            nodeId: nodeId,
                            stepIndex: step.temp
                        }
                        appendOwnArrayItem(passes, geoBlitPass)

                        ensureBlitProgram(programs)
                    }
                }

                // Pass through: the outputs of write3d() are the same textures that were written
                MAP_SET.call(textureMap, `${nodeId}_out`, currentInput)
                MAP_SET.call(textureMap, `${nodeId}_out3d`, currentInput3d)
                MAP_SET.call(textureMap, `${nodeId}_outGeo`, currentInputGeo)
                // currentInput3d and currentInputGeo stay the same - we pass through
                MAP_SET.call(stepStates, step.temp, snapshotStepState())
                continue
            }

            // Handle subchain begin/end markers - these are metadata nodes that pass through
            // They don't generate any passes, just maintain chain continuity and carry metadata
            if (step.builtin && step.op === '_subchain_begin') {
                registerPassthrough(`node_${step.temp}`, textureMap, currentInput, currentInput3d, currentInputGeo, currentInputXyz, currentInputVel, currentInputRgba)
                MAP_SET.call(stepStates, step.temp, snapshotStepState())
                continue
            }

            if (step.builtin && step.op === '_subchain_end') {
                registerPassthrough(`node_${step.temp}`, textureMap, currentInput, currentInput3d, currentInputGeo, currentInputXyz, currentInputVel, currentInputRgba)
                MAP_SET.call(stepStates, step.temp, snapshotStepState())
                continue
            }

            // Clear lastInlineWriteTarget if we process any non-write step
            // (since the chain continued after the write, we need the final blit)
            lastInlineWriteTarget = null

            // Handle _skip flag - skip this effect in the pipeline
            // When an effect is skipped, we pass through its upstream step.from inputs unchanged.
            // A skipped starter (step.from === null) has no upstream chain input.
            if (isSkipped(step)) {
                if (step.from !== null && step.from !== undefined) {
                    registerPassthrough(`node_${step.temp}`, textureMap, currentInput, currentInput3d, currentInputGeo, currentInputXyz, currentInputVel, currentInputRgba)
                }
                MAP_SET.call(stepStates, step.temp, snapshotStepState())
                continue
            }

            // Scene steps expand to no passes: SceneRenderer draws the scene
            // into SCENE_COLOR_TEXTURE outside the pipeline. Seeding
            // currentInput lets a trailing .write(oN) blit that result into a
            // surface like any other source, so 2D effects can consume it.
            if (step.scene) {
                if (step.op === '_scene.scene') {
                    // Draw immediately before this chain consumes the shared
                    // target. The next scene can reuse it after these passes.
                    if (sceneDraws) appendOwnArrayItem(sceneDraws, { step, planIndex, passIndex: passes.length })
                    currentInput = SCENE_COLOR_TEXTURE
                    textureSpecs[SCENE_COLOR_TEXTURE] = {
                        width: 'screen',
                        height: 'screen',
                        format: 'rgba16f'
                    }
                }
                registerPassthrough(`node_${step.temp}`, textureMap, currentInput, currentInput3d, currentInputGeo, currentInputXyz, currentInputVel, currentInputRgba)
                MAP_SET.call(stepStates, step.temp, snapshotStepState())
                continue
            }

            const effectName = step.op
            const effectDef = getEffect(effectName)

            if (!effectDef) {
                appendOwnArrayItem(errors, { message: `Effect '${safeText(effectName)}' not found`, step })
                restoreStepState(null)
                continue
            }

            const tempKey = (typeof step.temp === 'string' || typeof step.temp === 'number')
                ? step.temp
                : safeText(step.temp)
            const nodeId = `node_${tempKey}`
            // Legacy editions preserve `_id:` in source and key state by position.
            // A native element with an `_id:` keys its own state by its instance
            // identity and its resolved op name (elementStateKey), in place of
            // its chain and step position. Inside a part, the identity holds the
            // key names of the enclosing `use` sites, so each use of the part
            // has its own state. An S010 duplicate keeps its position key.
            const identity = !legacy1x && typeof ownProp(ownProp(step, 'args'), '_id') === 'string' && !step.idDuplicate ? elementIdentity(step) : null
            const stateKey = identity !== null ? elementStateKey(identity, step.op) : null
            const stateId = stateKey ?? nodeId
            let elementState = null
            if (stateKey) {
                const record = { op: step.op, key: stateKey, state: {} }
                defineOwnProp(elementKeys, identity, record)
                elementState = record.state
            }
            // Each element's own state names, keyed or by position, for a host
            // that moves an element's state as it names it (stateKeysOf()).
            const stepRecord = { op: step.op, state: {} }
            defineOwnProp(stepStateKeys, tempKey, stepRecord)
            const ownState = stepRecord.state
            const recordState = (name, keyed, own) => {
                if (own) defineOwnProp(ownState, name, keyed)
                if (elementState && keyed.includes(stateKey)) defineOwnProp(elementState, name, keyed)
            }
            const recordSharedBinding = (texName, groupMeta, virtualTexId) => {
                if (!stepRecord.shared) stepRecord.shared = {}
                if (!hasOwn(stepRecord.shared, texName)) {
                    const entry = {
                        step: step.temp,
                        op: step.op,
                        identity,
                        group: groupMeta.group,
                        role: groupMeta.role,
                        resource: texName,
                        resourceRole: groupMeta.resourceRole,
                        ownerStep: groupMeta.ownerStep ?? null,
                        ownerOp: groupMeta.ownerOp ?? null,
                        ownerIdentity: groupMeta.ownerIdentity ?? null,
                        ownerKey: groupMeta.ownerKey ?? null,
                        key: virtualTexId
                    }
                    defineOwnProp(stepRecord.shared, texName, entry)
                    appendOwnArrayItem(cooperatingBindings, entry)
                }
            }

            // Check if this effect CREATES particle textures (declares `particles` owner
            // or declares global_xyz in textures). Only the creator starts a new particle scope.
            const createsParticleTextures = Boolean(effectDef.textures && effectDef.textures.global_xyz)
            if (createsParticleTextures) {
                currentParticlePipelineId = stateId
                particleWriter = null
                currentParticleOwner = {
                    ownerStep: step.temp,
                    ownerOp: step.op,
                    ownerIdentity: identity,
                    ownerKey: stateKey
                }
                // Reset particle input variables - new pipeline starts fresh
                currentInputXyz = null
                currentInputVel = null
                currentInputRgba = null
                const uniformKeys = Object.keys(pipelineUniforms)
                for (let k = 0; k < uniformKeys.length; k++) {
                    if (uniformKeys[k].startsWith('stateSize_')) delete pipelineUniforms[uniformKeys[k]]
                }
            }

            // Resolve a private global_* texture's scope for this node. Name matching
            // alone never shares state: the first node to claim a private global_* name
            // in a chain keeps the legacy chain scope (unless keyed by `_id:`), and any
            // later node — of the same or another effect — gets its own isolated scope.
            const nodePrivateScopes = new Map()
            const privateGlobalScope = (texName) => {
                if (stateKey) return stateKey
                if (MAP_HAS.call(nodePrivateScopes, texName)) return MAP_GET.call(nodePrivateScopes, texName)
                const claimant = MAP_GET.call(seenPrivateGlobals, texName)
                let scope
                if (claimant === undefined || claimant === nodeId) {
                    MAP_SET.call(seenPrivateGlobals, texName, nodeId)
                    scope = chainScopeId
                } else {
                    scope = `${chainScopeId}_${nodeId}`
                }
                MAP_SET.call(nodePrivateScopes, texName, scope)
                return scope
            }

            // Under shaders 1* legacy editions, definitions predate explicit cooperatingGroups;
            // keep 1.x shared-global and particle-pipeline texture scoping intact.
            const legacyInstanceScopeId = legacy1x
                ? (SET_HAS.call(seenEffects, effectDef) ? `${chainScopeId}_${nodeId}` : chainScopeId)
                : null
            if (legacy1x) SET_ADD.call(seenEffects, effectDef)
            let legacyOwnedTextures = null
            if (legacy1x) {
                legacyOwnedTextures = new Set()
                if (isRecord(effectDef.textures)) {
                    const keys = Object.keys(effectDef.textures)
                    for (let k = 0; k < keys.length; k++) SET_ADD.call(legacyOwnedTextures, keys[k])
                }
                if (isRecord(effectDef.textures3d)) {
                    const keys = Object.keys(effectDef.textures3d)
                    for (let k = 0; k < keys.length; k++) SET_ADD.call(legacyOwnedTextures, keys[k])
                }
                const defPasses = snapshotEntries(effectDef.passes)
                for (let p = 0; p < defPasses.length; p++) {
                    const pass = defPasses[p]
                    if (!isRecord(pass) || !isRecord(pass.outputs)) continue
                    const keys = Object.keys(pass.outputs)
                    for (let k = 0; k < keys.length; k++) SET_ADD.call(legacyOwnedTextures, pass.outputs[keys[k]])
                }
            }

            const isDeclaredSharedGlobal = (texName) => findCooperatingGroupResource(effectDef, texName) !== null
            const isPrivateGlobal = (texName) => {
                if (!legacy1x) return !isDeclaredSharedGlobal(texName)
                if (!SET_HAS.call(legacyOwnedTextures, texName)) return false
                const users = MAP_GET.call(globalTextureUsers, texName)
                return users !== undefined && SET_SIZE.call(users) === 1
            }

            // The first node to size private state from a param keeps the legacy
            // chain-scoped name; any other node, of the same or another effect, gets its own.
            const claimSizeParam = (scopedParam, isPrivate) => {
                const owner = MAP_GET.call(sizeParamOwners, scopedParam)
                if (owner === undefined) MAP_SET.call(sizeParamOwners, scopedParam, nodeId)
                return isPrivate && owner !== undefined && owner !== nodeId
                    ? `${scopedParam}_${nodeId}` : scopedParam
            }

            // Resolve a global_* texture name using explicit cooperatingGroups on 2.x,
            // or 1.x shared-global + particle-pipeline scoping under `shaders 1*`.
            const resolveGlobalTex = (texName) => {
                if (legacy1x) {
                    if (currentParticlePipelineId && LEGACY_PARTICLE_TEX_RE.test(texName)) {
                        return `${texName}_${currentParticlePipelineId}`
                    }
                    const scope = isPrivateGlobal(texName) ? legacyInstanceScopeId : chainScopeId
                    return `${texName}_${scope}`
                }
                const groupDecl = findCooperatingGroupResource(effectDef, texName)
                if (groupDecl) {
                    if (groupDecl.group === 'particles') {
                        const scopeId = currentParticlePipelineId || privateGlobalScope(texName)
                        const virtualTexId = `${texName}_${scopeId}`
                        const isOwner = groupDecl.role === 'owner' || Boolean(createsParticleTextures) || !currentParticlePipelineId
                        recordState(texName, virtualTexId, isOwner)
                        if (!isOwner && currentParticleOwner) {
                            recordSharedBinding(texName, { ...groupDecl, ...currentParticleOwner }, virtualTexId)
                        }
                        return virtualTexId
                    }
                    const groupInfo = MAP_GET.call(chainCooperatingGroups, groupDecl.group)
                    const scopeId = groupInfo?.scopeId ?? chainScopeId
                    const virtualTexId = `${texName}_${scopeId}`
                    const isOwner = SET_HAS.call(GROUP_OWNER_ROLES, groupDecl.role)
                    recordState(texName, virtualTexId, isOwner)
                    if (!isOwner) {
                        recordSharedBinding(texName, {
                            ...groupDecl,
                            ownerStep: groupInfo?.ownerStep ?? null,
                            ownerOp: groupInfo?.ownerOp ?? null,
                            ownerIdentity: groupInfo?.ownerIdentity ?? null,
                            ownerKey: groupInfo?.ownerKey ?? null
                        }, virtualTexId)
                    }
                    return virtualTexId
                }
                const virtualTexId = `${texName}_${privateGlobalScope(texName)}`
                recordState(texName, virtualTexId, true)
                return virtualTexId
            }

            const scopeChainTex = (texName) => {
                if (texName.startsWith('global_')) {
                    return resolveGlobalTex(texName)
                }
                return texName
            }

            // Inline starter input binding: when a starter appears inline
            // after an upstream step, the received image fills its first unset input of
            // matching kind (surface / volume / geometry) in definition order without
            // overriding authored arguments.
            const inlineBoundInputs = new Map()
            let inlineBoundVolume = false
            let inlineBoundGeo = false
            if (!legacy1x && step.inlineStarter && step.from !== null) {
                const prevNodeId = `node_${step.from}`
                const upstream2d = MAP_GET.call(textureMap, `${prevNodeId}_out`) ?? currentInput
                const upstream3d = MAP_GET.call(textureMap, `${prevNodeId}_out3d`) ?? currentInput3d
                const upstreamGeo = MAP_GET.call(textureMap, `${prevNodeId}_outGeo`) ?? currentInputGeo
                const authoredEntries = snapshotEntries(ownProp(step, 'authoredInputs'))
                const authoredSet = new Set()
                for (let k = 0; k < authoredEntries.length; k++) SET_ADD.call(authoredSet, authoredEntries[k])
                let bound2d = false
                if (isRecord(effectDef.globals)) {
                    const globalKeys = Object.keys(effectDef.globals)
                    for (let k = 0; k < globalKeys.length; k++) {
                        const globalName = globalKeys[k]
                        const def = effectDef.globals[globalName]
                        if (!def || SET_HAS.call(authoredSet, globalName)) continue
                        if (def.type === 'surface' && !bound2d && upstream2d) {
                            MAP_SET.call(inlineBoundInputs, globalName, upstream2d)
                            bound2d = true
                        } else if (def.type === 'volume' && !inlineBoundVolume && upstream3d) {
                            MAP_SET.call(inlineBoundInputs, globalName, upstream3d)
                            inlineBoundVolume = true
                        } else if (def.type === 'geometry' && !inlineBoundGeo && upstreamGeo) {
                            MAP_SET.call(inlineBoundInputs, globalName, upstreamGeo)
                            inlineBoundGeo = true
                        }
                    }
                }
            }

            // Determine whether this step owns its own volumeSize scope (3D producer /
            // inline 3D starter that is not inheriting an upstream 3D chain).
            const declaresVolumeSize = Boolean(ownProp(effectDef.globals, 'volumeSize'))
            const inheritsUpstreamVolumeSize = Boolean(
                declaresVolumeSize &&
                step.from !== null &&
                currentInput3d &&
                !step.inlineStarter &&
                hasOwn(pipelineUniforms, 'volumeSize') &&
                pipelineUniforms['volumeSize'] !== undefined
            )
            const ownsVolumeSize = Boolean(declaresVolumeSize && !inheritsUpstreamVolumeSize)
            let stepVolumeSizeParam = currentVolumeSizeParam
            if (ownsVolumeSize) {
                const uniformKeys = Object.keys(pipelineUniforms)
                for (let k = 0; k < uniformKeys.length; k++) {
                    if (uniformKeys[k].startsWith('volumeSize_')) delete pipelineUniforms[uniformKeys[k]]
                }
                if (stateKey) {
                    stepVolumeSizeParam = `volumeSize_${stateKey}`
                } else {
                    stepVolumeSizeParam = claimSizeParam(volumeSizeParam, true)
                }
                currentVolumeSizeParam = stepVolumeSizeParam
            }

            // Track scoped params for this node's textures
            // Maps original param names to scoped names (e.g., 'stateSize' -> 'stateSize_node_1')
            const scopedParamMap = new Map()
            // Depth is shared like the state size, but does not size a texture.
            // Carry its owner key on the participating passes for live edits.
            if (currentParticlePipelineId && findCooperatingGroupResource(effectDef, 'global_xyz') &&
                (createsParticleTextures ? effectDef.globals?.depth?.uniform === 'particleDepth'
                    : hasOwn(pipelineUniforms, 'particleDepth'))) {
                MAP_SET.call(scopedParamMap, 'particleDepth', `particleDepth_${currentParticlePipelineId}`)
                // Local solvers may own their own resetState. Give the emitter's
                // reset a distinct downstream name even through those solvers.
                const resetKey = `particleReset_${currentParticlePipelineId}`
                if (createsParticleTextures && effectDef.globals?.resetState?.uniform === 'resetState') {
                    MAP_SET.call(scopedParamMap, 'resetState', resetKey)
                } else if (hasOwn(pipelineUniforms, resetKey)) {
                    MAP_SET.call(scopedParamMap, 'particleReset', resetKey)
                }
            }

            const resolveSurfaceArg = (arg) => {
                if (arg == null) return null
                const kind = ownProp(arg, 'kind')
                if (kind === 'temp') {
                    const index = ownProp(arg, 'index')
                    return index === undefined ? null : (MAP_GET.call(textureMap, `node_${index}_out`) ?? null)
                }
                const name = ownProp(arg, 'name')
                if (kind === 'pipeline' && (name === 'inputTex' || name === 'inputColor')) {
                    return currentInput || name
                }
                if (kind === 'output' || kind === 'source' || kind === 'vol' ||
                    kind === 'geo' || kind === 'xyz' || kind === 'vel' || kind === 'rgba' || kind === 'mesh') {
                    return typeof name === 'string' && name !== 'none' ? `global_${name}` : null
                }
                if (typeof arg === 'string') {
                    return arg === 'none' ? null : resolveGlobalSurfaceRef(arg)
                }
                return null
            }
            if (createsParticleTextures) {
                // Reset forwarded emitter surfaces and active flags so earlier emitters cannot leak
                currentParticleHeightTex = null
                currentParticleDiffuseTex = null
                currentParticleFieldActive = 0
                currentParticleDiffuseActive = 0
                delete pipelineUniforms.fieldActive
                delete pipelineUniforms.diffuseActive
                delete pipelineUniforms.resetState
                const heightResolved = MAP_GET.call(inlineBoundInputs, 'heightTex') ??
                    (step.args && Object.prototype.hasOwnProperty.call(step.args, 'heightTex')
                        ? resolveSurfaceArg(step.args.heightTex)
                        : null)
                if (heightResolved) {
                    currentParticleHeightTex = heightResolved
                    currentParticleFieldActive = 1
                }
                const diffuseResolved = MAP_GET.call(inlineBoundInputs, 'diffuseTex') ??
                    (step.args && Object.prototype.hasOwnProperty.call(step.args, 'diffuseTex')
                        ? resolveSurfaceArg(step.args.diffuseTex)
                        : null)
                if (diffuseResolved) {
                    currentParticleDiffuseTex = diffuseResolved
                    currentParticleDiffuseActive = 1
                }
            }
            // Compile-time defines: globals declared with `define: 'MACRO_NAME'` become
            // preprocessor #defines (GLSL) / module-scope const (WGSL) instead of runtime
            // uniforms. Their value is baked into the shader source at compile time, and
            // the program cache key incorporates the value so each variant gets its own
            // compiled program. See synth/noise for the canonical example: changing
            // noiseType triggers a one-shot recompile of the new variant.
            const compileTimeDefines = Object.create(null)
            if (isRecord(effectDef.globals)) {
                const sortedGlobalNames = sortOwnStrings(Object.keys(effectDef.globals))
                for (let k = 0; k < sortedGlobalNames.length; k++) {
                    const globalName = sortedGlobalNames[k]
                    const def = effectDef.globals[globalName]
                    if (!def || !def.define) continue
                    let value = def.default
                    if (hasOwn(step.args, globalName)) {
                        const argVal = step.args[globalName]
                        value = (isRecord(argVal) && Object.hasOwn(argVal, 'value')) ? argVal.value : argVal
                    }
                    if (def.type === 'member' && typeof value === 'string') {
                        const resolved = resolveEnum(value)
                        if (resolved !== null) value = resolved
                    }
                    if (value !== undefined && value !== null) {
                        compileTimeDefines[def.define] = value
                    }
                }
            }
            // Build a deterministic suffix for the program cache key. Sorted entries so
            // the suffix is stable regardless of insertion order.
            let programDefineSuffix = ''
            const compileDefineKeys = Object.keys(compileTimeDefines)
            for (let k = 0; k < compileDefineKeys.length; k++) {
                const key = compileDefineKeys[k]
                programDefineSuffix += `__${key}_${safeText(compileTimeDefines[key])}`
            }

            // Collect programs - check for per-step shader overrides first
            // Overrides are keyed by step.temp (the unique step index) and
            // may contain only a subset of a multi-pass effect's programs.
            const stepOverrides = ownProp(shaderOverrides, step.temp)
            const shadersSource = (isRecord(stepOverrides) && isRecord(effectDef.shaders))
                ? { ...effectDef.shaders, ...stepOverrides }
                : (isRecord(stepOverrides) ? stepOverrides : effectDef.shaders)

            if (isRecord(shadersSource)) {
                const progNames = Object.keys(shadersSource)
                for (let k = 0; k < progNames.length; k++) {
                    const progName = progNames[k]
                    const shaders = shadersSource[progName]
                    // Use nodeId prefix for ALL programs to prevent collisions between effects
                    // (e.g., both physarum and flow have an "agent" program with different outputs)
                    // Append compile-time-define suffix so each variant has its own cache entry.
                    const uniqueProgName = `${nodeId}_${progName}${programDefineSuffix}`

                    if (!hasOwn(programs, uniqueProgName)) {
                        // Support both per-program layouts (uniformLayouts) and legacy single layout (uniformLayout)
                        // Per-program layouts take precedence
                        const programLayout = ownProp(effectDef.uniformLayouts, progName) || effectDef.uniformLayout
                        programs[uniqueProgName] = {
                            ...(extendedColor ? specializeColor(shaders) : shaders),
                            uniformLayout: programLayout,
                            // Pass defines to the backend's compileProgram, which forwards them
                            // to injectDefines() to bake them into the shader source.
                            defines: { ...compileTimeDefines }
                        }
                    }
                }
            }

            // Collect texture specs from effect definition
            // Textures starting with 'global_' are shared within a pipeline segment.
            // Particle textures (global_xyz, global_vel, global_rgba, global_points_trail, global_life_data,
            // and each behavior's global_<behavior>_base_color) get scoped to the current particle
            // pipeline to allow multiple pipelines to coexist, and are sized by its stateSize.
            const dimReferencesParam = (dim) =>
                typeof dim === 'object' && dim !== null &&
                (dim.param !== undefined || dim.screenDivide !== undefined)

            const scopeTextureDimensions = (texName, spec, { shouldScopeAsParticle, shouldScopeAsChain, includeDepth = false }) => {
                const hasParamRef = dimReferencesParam(spec.width) ||
                    dimReferencesParam(spec.height) ||
                    (includeDepth && dimReferencesParam(spec.depth))
                const resolvedSpec = { ...spec }
                // Preserve signed RGB between passes. Byte masks and simulation
                // fields (notably smooth edges and DLA reach) stay byte data.
                if (extendedColor && (spec.format === 'rgba8' || spec.format === 'rgba8unorm')) {
                    if (shouldScopeAsParticle && texName === 'global_rgba') {
                        resolvedSpec.format = 'rgba32f'
                    } else if ((effectDef.namespace === 'points' && texName.endsWith('_base_color')) ||
                        (effectDef.namespace === 'filter' && texName !== '_smoothEdges')) {
                        resolvedSpec.format = 'rgba16f'
                    }
                }
                const shouldScopeParams = shouldScopeAsParticle || shouldScopeAsChain ||
                    (currentParticlePipelineId && hasParamRef) ||
                    hasParamRef
                if (shouldScopeParams) {
                    const scopeSuffix = shouldScopeAsParticle ? currentParticlePipelineId : chainScopeId
                    const isPrivateTex = !texName.startsWith('global_') || isPrivateGlobal(texName)
                    const chainSizeParam = (scopedParam) => shouldScopeAsParticle
                        ? scopedParam : claimSizeParam(scopedParam, isPrivateTex)
                    // Helper to scope a dimension spec's param reference to this pipeline/chain
                    // and track the mapping for uniform propagation
                    const scopeDimSpec = (dimSpec) => {
                        if (typeof dimSpec === 'object' && dimSpec !== null && dimSpec.param !== undefined) {
                            const originalParam = dimSpec.param
                            // Downstream particle effects always inherit stateSize from the
                            // upstream emitter while keeping private textures (e.g.
                            // global_flow_base_color, global_life_data, global_zState,
                            // depthOrderA/B) under their own texture ownership.
                            const inheritsEmitterStateSize = Boolean(
                                originalParam === 'stateSize' &&
                                currentParticlePipelineId &&
                                !createsParticleTextures
                            )
                            const scopedParam = originalParam === 'volumeSize' ? stepVolumeSizeParam
                                : inheritsEmitterStateSize
                                    ? `${originalParam}_${currentParticlePipelineId}`
                                    : stateKey && isPrivateTex && !shouldScopeAsParticle
                                        ? `${originalParam}_${stateKey}`
                                        : chainSizeParam(`${originalParam}_${scopeSuffix}`)
                            const particleScoped = shouldScopeAsParticle || inheritsEmitterStateSize
                            const ownsThisParam = originalParam === 'volumeSize'
                                ? ownsVolumeSize
                                : (particleScoped ? Boolean(createsParticleTextures) : isPrivateTex)
                            recordState(originalParam, scopedParam, ownsThisParam)
                            // Track this mapping so we can copy uniform values later.
                            // Downstream particle effects always inherit stateSize from the
                            // emitter and never write their own default over it.
                            if (!inheritsEmitterStateSize) MAP_SET.call(scopedParamMap, originalParam, scopedParam)
                            return {
                                ...dimSpec,
                                param: scopedParam
                            }
                        }
                        if (typeof dimSpec === 'object' && dimSpec !== null && dimSpec.screenDivide !== undefined) {
                            const originalParam = dimSpec.screenDivide
                            const scopedParam = stateKey && isPrivateTex && !shouldScopeAsParticle
                                ? `${originalParam}_${stateKey}`
                                : chainSizeParam(`${originalParam}_${scopeSuffix}`)
                            recordState(originalParam, scopedParam, shouldScopeAsParticle ? Boolean(createsParticleTextures) : isPrivateTex)
                            MAP_SET.call(scopedParamMap, originalParam, scopedParam)
                            return {
                                ...dimSpec,
                                screenDivide: scopedParam
                            }
                        }
                        return dimSpec
                    }
                    resolvedSpec.width = scopeDimSpec(spec.width)
                    resolvedSpec.height = scopeDimSpec(spec.height)
                    if (includeDepth && spec.depth !== undefined) {
                        resolvedSpec.depth = scopeDimSpec(spec.depth)
                    }
                }
                return resolvedSpec
            }

            if (isRecord(effectDef.textures)) {
                const texKeys = Object.keys(effectDef.textures)
                for (let k = 0; k < texKeys.length; k++) {
                    const texName = texKeys[k]
                    const spec = effectDef.textures[texName]
                    let virtualTexId
                    const groupDecl = !legacy1x && texName.startsWith('global_')
                        ? findCooperatingGroupResource(effectDef, texName)
                        : null
                    const isSharedParticleTex = legacy1x
                        ? LEGACY_PARTICLE_TEX_RE.test(texName)
                        : Boolean(groupDecl && groupDecl.group === 'particles')
                    const shouldScopeAsParticle = isSharedParticleTex && currentParticlePipelineId
                    const shouldScopeAsChain = texName.startsWith('global_') && !isSharedParticleTex

                    if (texName.startsWith('global_')) {
                        virtualTexId = scopeChainTex(texName)
                        if (legacy1x) {
                            recordState(texName, virtualTexId,
                                shouldScopeAsParticle ? Boolean(createsParticleTextures) : isPrivateGlobal(texName))
                        }
                    } else {
                        // Node-local texture - add node prefix
                        virtualTexId = `${stateId}_${texName}`
                        recordState(texName, virtualTexId, true)
                    }

                    textureSpecs[virtualTexId] = scopeTextureDimensions(texName, spec, {
                        shouldScopeAsParticle,
                        shouldScopeAsChain
                    })
                }
            }

            // Collect 3D texture specs from effect definition
            if (isRecord(effectDef.textures3d)) {
                const tex3dKeys = Object.keys(effectDef.textures3d)
                for (let k = 0; k < tex3dKeys.length; k++) {
                    const texName = tex3dKeys[k]
                    const spec = effectDef.textures3d[texName]
                    let virtualTexId
                    const shouldScopeAsChain = texName.startsWith('global_')
                    if (shouldScopeAsChain) {
                        virtualTexId = scopeChainTex(texName)
                        if (legacy1x) {
                            recordState(texName, virtualTexId, isPrivateGlobal(texName))
                        }
                    } else {
                        virtualTexId = `${stateId}_${texName}`
                        recordState(texName, virtualTexId, true)
                    }
                    const resolvedSpec = scopeTextureDimensions(texName, spec, {
                        shouldScopeAsParticle: false,
                        shouldScopeAsChain,
                        includeDepth: true
                    })
                    textureSpecs[virtualTexId] = { ...resolvedSpec, is3D: true }
                }
            }

            // Resolve inputs
            // If step.from is null, it's a generator (no input).
            // If step.from is a number, it refers to a previous temp output.
            if (step.from !== null) {
                // Find the output texture of the previous node
                const prevNodeId = `node_${step.from}`
                // The output of the previous node is usually its 'outputTex'
                // We need to track what the "main" output of a node is.
                // For now, assume 'outputTex' is the main output.
                currentInput = MAP_GET.call(textureMap, `${prevNodeId}_out`)
            }

            // Track uniforms controlled by colorModeUniform so we don't overwrite them
            const colorModeControlledUniforms = new Set()

            // Per-step colorModeUniform overrides (e.g. fieldActive, diffuseActive).
            // Kept per-step for particle-pipeline surfaces so a downstream behavior's own
            // heightTex/diffuseTex override does not leak into later behaviors in the same pipeline.
            const stepColorModeUniforms = {}
            const isParticleForwardedFlag = (globalName, uniformName) =>
                Boolean(currentParticlePipelineId) &&
                ((globalName === 'heightTex' && uniformName === 'fieldActive') ||
                 (globalName === 'diffuseTex' && uniformName === 'diffuseActive'))

            // The validator populates step.args with every declared parameter's default.
            // Distinguish an authored per-behavior surface override (via inline starter binding,
            // rawKwargs, an alias in rawKwargs, or a non-default positional/let value) from an
            // omitted parameter that should inherit from the owning particle emitter (render/pointsEmit).
            const isExplicitSurfaceArg = (paramName) => {
                if (MAP_HAS.call(inlineBoundInputs, paramName)) return true
                if (!hasOwn(step.args, paramName)) return false
                const rawKw = step.rawKwargs
                if (hasOwn(rawKw, paramName)) return true
                if (isRecord(rawKw) && isRecord(effectDef.paramAliases)) {
                    const aliasKeys = Object.keys(effectDef.paramAliases)
                    for (let k = 0; k < aliasKeys.length; k++) {
                        const alias = aliasKeys[k]
                        if (effectDef.paramAliases[alias] === paramName && Object.hasOwn(rawKw, alias)) return true
                    }
                }
                const globalDef = ownProp(effectDef.globals, paramName)
                const arg = step.args[paramName]
                const defVal = globalDef?.default
                if (defVal === 'none') {
                    return !(arg === 'none' || ownProp(arg, 'name') === 'none')
                }
                if (defVal === 'inputTex' || defVal === 'inputColor') {
                    return !(arg === defVal || (ownProp(arg, 'kind') === 'pipeline' && ownProp(arg, 'name') === defVal))
                }
                return true
            }

            const shouldInheritParticleSurface = (paramName) =>
                Boolean(currentParticlePipelineId) &&
                !createsParticleTextures &&
                (paramName === 'heightTex' || paramName === 'diffuseTex') &&
                ownProp(effectDef.globals, paramName)?.type === 'surface' &&
                !isExplicitSurfaceArg(paramName)

            const inheritsUpstreamStateSize = Boolean(
                currentParticlePipelineId &&
                !createsParticleTextures &&
                hasOwn(pipelineUniforms, 'stateSize') &&
                pipelineUniforms['stateSize'] !== undefined
            )

            // Process globals BEFORE passes loop to ensure downstream effects can use
            // uniforms like volumeSize that are set by upstream 3D generators.
            // Only set defaults if the uniform isn't already set from upstream.
            if (isRecord(effectDef.globals)) {
                const globalKeys = Object.keys(effectDef.globals)
                for (let k = 0; k < globalKeys.length; k++) {
                    const globalName = globalKeys[k]
                    const def = effectDef.globals[globalName]
                    if (def.uniform && def.default !== undefined) {
                        // A 3D starter that owns its own volumeSize, or a particle emitter
                        // starting its own particle pipeline, starts from its own default
                        // instead of inheriting a stale upstream size.
                        const resetOwnVolumeSize = def.uniform === 'volumeSize' && ownsVolumeSize
                        const resetOwnStateSize = def.uniform === 'stateSize' && Boolean(createsParticleTextures)
                        // Skip if already set from upstream (preserve pipeline inheritance)
                        if (!resetOwnVolumeSize && !resetOwnStateSize && hasOwn(pipelineUniforms, def.uniform) && pipelineUniforms[def.uniform] !== undefined) {
                            continue
                        }
                        let val = def.default
                        if (def.type === 'member' && typeof val === 'string') {
                            const resolved = resolveEnum(val)
                            if (resolved !== null) val = resolved
                        }
                        // Accumulate for downstream effects
                        pipelineUniforms[def.uniform] = val
                    }

                    // For surface-type globals with colorModeUniform, set colorMode based on default
                    // or inherit forwarded particle-emitter flags when omitted on downstream behaviors.
                    if (def.type === 'surface' && def.colorModeUniform) {
                        if (MAP_HAS.call(inlineBoundInputs, globalName)) {
                            stepColorModeUniforms[def.colorModeUniform] = 1
                            if (!isParticleForwardedFlag(globalName, def.colorModeUniform)) {
                                pipelineUniforms[def.colorModeUniform] = 1
                            }
                            SET_ADD.call(colorModeControlledUniforms, def.colorModeUniform)
                        } else if (shouldInheritParticleSurface(globalName)) {
                            if (globalName === 'heightTex' && def.colorModeUniform === 'fieldActive') {
                                stepColorModeUniforms.fieldActive = currentParticleFieldActive
                            } else if (globalName === 'diffuseTex' && def.colorModeUniform === 'diffuseActive') {
                                stepColorModeUniforms.diffuseActive = currentParticleDiffuseActive
                            }
                        } else if (!hasOwn(step.args, globalName)) {
                            // Use default: 'none' means colorMode=0, anything else means colorMode=1
                            const isNone = def.default === 'none'
                            const activeVal = isNone ? 0 : 1
                            stepColorModeUniforms[def.colorModeUniform] = activeVal
                            if (!isParticleForwardedFlag(globalName, def.colorModeUniform)) {
                                pipelineUniforms[def.colorModeUniform] = activeVal
                            }
                        }
                    }
                }
            }

            // FIRST PASS: Process surface args to populate colorModeControlledUniforms
            // This must happen before other args are processed to prevent colorMode from
            // being set to its default before we know if a surface is provided
            if (isRecord(step.args)) {
                const argNames = Object.keys(step.args)
                for (let k = 0; k < argNames.length; k++) {
                    const argName = argNames[k]
                    const arg = step.args[argName]
                    if (shouldInheritParticleSurface(argName)) {
                        const globalDef = ownProp(effectDef.globals, argName)
                        if (globalDef?.colorModeUniform) {
                            SET_ADD.call(colorModeControlledUniforms, globalDef.colorModeUniform)
                        }
                        continue
                    }
                    // Handle surface arguments that may resolve to 'none'
                    // If the global has a colorModeUniform, set it based on whether surface is 'none'
                    if (isTextureArg(arg, effectDef.globals, argName)) {
                        // Check if this global has a colorModeUniform property
                        const globalDef = ownProp(effectDef.globals, argName)
                        if (globalDef?.colorModeUniform) {
                            // Set colorMode: 0 if surface is 'none' (or a skipped starter arg), 1 otherwise
                            const argKind = ownProp(arg, 'kind')
                            const argRefName = ownProp(arg, 'name')
                            const isNone = !MAP_HAS.call(inlineBoundInputs, argName) && (
                                arg === 'none' ||
                                argRefName === 'none' ||
                                (argKind === 'temp' && MAP_GET.call(textureMap, `node_${ownProp(arg, 'index')}_out`) == null) ||
                                ((argKind === 'output' || argKind === 'source' || argKind === 'vol' ||
                                  argKind === 'geo' || argKind === 'xyz' || argKind === 'vel' || argKind === 'rgba' || argKind === 'mesh') &&
                                 typeof argRefName !== 'string')
                            )
                            const activeVal = isNone ? 0 : 1
                            stepColorModeUniforms[globalDef.colorModeUniform] = activeVal
                            if (!isParticleForwardedFlag(argName, globalDef.colorModeUniform)) {
                                pipelineUniforms[globalDef.colorModeUniform] = activeVal
                            }
                            SET_ADD.call(colorModeControlledUniforms, globalDef.colorModeUniform)
                        }
                    }
                }
            }

            // SECOND PASS: Process non-surface args
            if (isRecord(step.args)) {
                const argNames = Object.keys(step.args)
                for (let k = 0; k < argNames.length; k++) {
                    const argName = argNames[k]
                    const arg = step.args[argName]
                    const isObjectArg = isRecord(arg)

                    // The element id names the element and _seed/_drawOp control draws; none is a uniform
                    if (argName === '_id' || argName === '_seed' || argName === '_drawOp') continue

                    // Skip surface arguments (already processed in first pass)
                    if (isTextureArg(arg, effectDef.globals, argName)) {
                        continue
                    }

                    // Resolve uniform name from globals
                    let uniformName = argName
                    const argGlobalDef = ownProp(effectDef.globals, argName)
                    if (argGlobalDef && argGlobalDef.uniform) {
                        uniformName = argGlobalDef.uniform
                    }

                    // Skip if this uniform is controlled by a surface's colorModeUniform
                    if (SET_HAS.call(colorModeControlledUniforms, uniformName)) {
                        continue
                    }

                    // If this effect has a 3D input from upstream, inherit volumeSize
                    // rather than using the local arg value
                    if (uniformName === 'volumeSize' && inheritsUpstreamVolumeSize) {
                        continue
                    }

                    // Downstream particle effects always inherit stateSize from the
                    // upstream emitter rather than overwriting it with a hidden default.
                    if (uniformName === 'stateSize' && inheritsUpstreamStateSize) {
                        continue
                    }

                    // Extract value
                    let resolvedValue
                    if (isObjectArg && Object.hasOwn(arg, 'value') && arg.value !== undefined) {
                        resolvedValue = arg.value
                    } else {
                        resolvedValue = arg
                    }
                    pipelineUniforms[uniformName] = resolvedValue
                }
            }

            // Expand passes
            const effectPasses = snapshotEntries(ownProp(effectDef, 'passes'))
            const passCount = effectPasses.length
            const passConditions = []
            const conditionalUniforms = new Set()
            for (let p = 0; p < passCount; p++) {
                const passDef = effectPasses[p]
                const conditions = ownProp(passDef, 'conditions')
                appendOwnArrayItem(passConditions, conditions)
                const runIf = snapshotEntries(ownProp(conditions, 'runIf'))
                for (let c = 0; c < runIf.length; c++) {
                    if (isRecord(runIf[c])) SET_ADD.call(conditionalUniforms, runIf[c].uniform)
                }
                const skipIf = snapshotEntries(ownProp(conditions, 'skipIf'))
                for (let c = 0; c < skipIf.length; c++) {
                    if (isRecord(skipIf[c])) SET_ADD.call(conditionalUniforms, skipIf[c].uniform)
                }
            }
            for (let i = 0; i < passCount; i++) {
                const passDef = effectPasses[i]
                const defines = ownProp(passDef, 'defines')
                const storageTextures = ownProp(passDef, 'storageTextures')
                const outputs = ownProp(passDef, 'outputs')
                const inputs = ownProp(passDef, 'inputs')
                const uniforms = ownProp(passDef, 'uniforms')
                const passId = `${nodeId}_pass_${i}`

                // Use nodeId prefix for program name to match program collection above.
                // Append the same compile-time-define suffix so passes reference the
                // variant-specific program entry.
                let programName = `${nodeId}_${ownProp(passDef, 'program')}${programDefineSuffix}`
                if (isRecord(defines)) {
                    // Conditional passes can select precompiled variants without
                    // freezing an animated selector into a global define.
                    const baseProgram = ownProp(programs, programName)
                    const defineKeys = sortOwnStrings(Object.keys(defines), (a, b) => a.localeCompare(b))
                    let passDefineSuffix = ''
                    for (let k = 0; k < defineKeys.length; k++) {
                        const key = defineKeys[k]
                        passDefineSuffix += `__${key}_${defines[key]}`
                    }
                    programName += passDefineSuffix
                    if (baseProgram && !hasOwn(programs, programName)) {
                        programs[programName] = {
                            ...baseProgram,
                            defines: { ...compileTimeDefines, ...defines }
                        }
                    }
                }

                const pass = {
                    id: passId,
                    program: programName,
                    entryPoint: ownProp(passDef, 'entryPoint'),  // For multi-entry-point compute shaders
                    drawMode: ownProp(passDef, 'drawMode'),
                    drawBuffers: ownProp(passDef, 'drawBuffers'),  // For MRT (Multiple Render Targets)
                    count: ownProp(passDef, 'count'),
                    countUniform: ownProp(passDef, 'countUniform'),  // For dynamic vertex count from uniforms
                    repeat: ownProp(passDef, 'repeat'),  // Number of iterations per frame
                    blend: ownProp(passDef, 'blend'),
                    conditions: passConditions[i],
                    workgroups: ownProp(passDef, 'workgroups'),
                    storageBuffers: ownProp(passDef, 'storageBuffers'),
                    storageTextures: storageTextures ? {} : undefined,
                    // Pass labels and per-pass execution controls are
                    // copied verbatim. `name`/`type` stay queryable metadata
                    // (backend shader-kind dispatch remains source-derived);
                    // `viewport` is resolved to backend x/y/w/h numbers by
                    // Pipeline.resolvePassViewport(); `clear` clears render-pass
                    // colour output attachments to transparent black on both
                    // WebGL2 and WebGPU; `samplerTypes` selects per-binding
                    // samplers in the WebGPU backend.
                    name: ownProp(passDef, 'name'),
                    type: ownProp(passDef, 'type'),
                    clear: ownProp(passDef, 'clear'),
                    viewport: ownProp(passDef, 'viewport'),
                    samplerTypes: ownProp(passDef, 'samplerTypes'),
                    inputs: {},
                    outputs: {},
                    uniforms: {}
                }

                // Attach metadata so downstream consumers can map passes back to their effect definitions
                pass.effectKey = effectName
                pass.effectFunc = effectDef.func || effectName
                pass.effectNamespace = effectDef.namespace || null
                pass.nodeId = nodeId
                // The id the element's own textures carry, when it is keyed by its `_id:`
                if (stateKey) pass.stateId = stateKey
                pass.stepIndex = step.temp  // Track which step this pass belongs to

                // Mark consumer passes that inherit volumeSize from upstream. Mirrors
                // the existing inherit guard in args processing
                // (`currentInput3d && pipelineUniforms['volumeSize'] !== undefined`):
                // when an effect reads inputTex3d from upstream, the volume's size
                // is dictated by the source emitter, not by this effect's own arg
                // or default. Runtime UI paths (canvas.applyStep*, ProgramState.
                // _applyToPipeline) check this flag and skip writing volumeSize so
                // they don't reintroduce a stale local default into the chain-scoped
                // variant.
                if (inheritsUpstreamVolumeSize) {
                    pass.inheritsVolumeSize = true
                }
                if (inheritsUpstreamStateSize) {
                    pass.inheritsStateSize = true
                }

                // Start with pipeline uniforms inherited from upstream effects
                // This allows downstream effects to use uniforms like volumeSize without redeclaring them
                pass.uniforms = { ...pipelineUniforms, ...stepColorModeUniforms }

                // Initialize uniforms with defaults only if not already set from upstream
                // This preserves pipeline inheritance (e.g., volumeSize from noise3d to cellularAutomata3d)
                if (isRecord(effectDef.globals)) {
                    const globalKeys = Object.keys(effectDef.globals)
                    for (let k = 0; k < globalKeys.length; k++) {
                        const def = effectDef.globals[globalKeys[k]]
                        if (def.uniform && def.default !== undefined) {
                            // Skip if already set from upstream (preserve pipeline inheritance)
                            if (hasOwn(pass.uniforms, def.uniform) && pass.uniforms[def.uniform] !== undefined) {
                                continue
                            }
                            let val = def.default
                            if (def.type === 'member' && typeof val === 'string') {
                                const resolved = resolveEnum(val)
                                if (resolved !== null) val = resolved
                            }
                            pass.uniforms[def.uniform] = val
                            // Accumulate for downstream effects
                            pipelineUniforms[def.uniform] = val
                        }
                    }
                }

                // Build uniformSpecs for percentage-based automation scaling
                // Maps uniform names to their consumer parameter's declared range
                if (isRecord(effectDef.globals)) {
                    pass.uniformSpecs = {}
                    const globalKeys = Object.keys(effectDef.globals)
                    for (let k = 0; k < globalKeys.length; k++) {
                        const argName = globalKeys[k]
                        const def = effectDef.globals[argName]
                        const defType = ownProp(def, 'type')
                        const defChoices = ownProp(def, 'choices')
                        const uniformName = ownProp(def, 'uniform') || argName
                        if ((defType === 'float' || defType === 'int') && !defChoices) {
                            const min = ownProp(def, 'min')
                            const max = ownProp(def, 'max')
                            pass.uniformSpecs[uniformName] = {
                                type: defType,
                                min: min ?? 0,
                                max: max ?? 100
                            }
                        } else if (defType === 'int' && defChoices) {
                            const isConditional = SET_HAS.call(conditionalUniforms, uniformName)
                            if (!legacy1x || isConditional) {
                                // Integer selectors must resolve to whole numbers in
                                // every shader pass and in CPU-side pass selection.
                                // Under 1.x editions, only selectors read by pass
                                // conditions carry a uniformSpec, matching 1.x behavior.
                                pass.uniformSpecs[uniformName] = {
                                    type: 'int',
                                    ...(isConditional ? { legacyRound: true } : {})
                                }
                                const min = ownProp(def, 'min')
                                const max = ownProp(def, 'max')
                                if (Number.isFinite(min) && Number.isFinite(max)) {
                                    pass.uniformSpecs[uniformName].min = min
                                    pass.uniformSpecs[uniformName].max = max
                                }
                            }
                        } else if (defType === 'vec3') {
                            // A bound vec3 component selects within its own
                            // component's range: a scalar bound applies to all
                            // three, an array gives one per component.
                            const range = vec3UniformRange(def)
                            if (range) pass.uniformSpecs[uniformName] = range
                        }
                    }
                }

                // Map Uniforms
                if (isRecord(step.args)) {
                    const argNames = Object.keys(step.args)
                    for (let k = 0; k < argNames.length; k++) {
                        const argName = argNames[k]
                        const arg = step.args[argName]
                        const isObjectArg = isRecord(arg)

                        // The element id names the element and _seed/_drawOp control draws; none is a uniform
                        if (argName === '_id' || argName === '_seed' || argName === '_drawOp') continue

                        // Skip texture arguments (handled in inputs)
                        if (isTextureArg(arg, effectDef.globals, argName)) {
                            continue
                        }

                        // Resolve uniform name from globals
                        let uniformName = argName
                        const passArgGlobalDef = ownProp(effectDef.globals, argName)
                        if (passArgGlobalDef && passArgGlobalDef.uniform) {
                            uniformName = passArgGlobalDef.uniform
                        }

                        // Skip colorMode uniforms that are controlled by a surface's colorModeUniform
                        // These are set earlier based on whether the surface resolves to 'none'
                        if (isRecord(effectDef.globals)) {
                            let isControlled = false
                            const globalKeys = Object.keys(effectDef.globals)
                            for (let g = 0; g < globalKeys.length; g++) {
                                const globalDef = effectDef.globals[globalKeys[g]]
                                if (globalDef.colorModeUniform === uniformName) {
                                    isControlled = true
                                    break
                                }
                            }
                            if (isControlled) {
                                continue
                            }
                        }

                        // If this effect inherits volumeSize from an upstream 3D chain,
                        // keep the inherited value rather than overwriting with local args.
                        if (uniformName === 'volumeSize' && inheritsUpstreamVolumeSize) {
                            continue
                        }

                        // Downstream particle effects always inherit stateSize from
                        // the upstream emitter rather than overwriting with local defaults.
                        if (uniformName === 'stateSize' && inheritsUpstreamStateSize) {
                            continue
                        }

                        // Extract value
                        let resolvedValue
                        if (isObjectArg && Object.hasOwn(arg, 'value') && arg.value !== undefined) {
                            resolvedValue = arg.value
                        } else {
                            resolvedValue = arg
                        }
                        pass.uniforms[uniformName] = resolvedValue
                        // Accumulate for downstream effects
                        pipelineUniforms[uniformName] = resolvedValue
                    }
                }

                // Map pass-level uniforms from effect definition
                // Pattern: uniforms: { uniformName: "globalParamName" }
                // This ensures specific passes get the uniforms they need from globals
                if (isRecord(uniforms)) {
                    const uniformNames = Object.keys(uniforms)
                    for (let k = 0; k < uniformNames.length; k++) {
                        const uniformName = uniformNames[k]
                        const globalRef = uniforms[uniformName]
                        // Constants specialize draws that share a program,
                        // without exposing internal pass selection as DSL args.
                        if (typeof globalRef === 'number') {
                            pass.uniforms[uniformName] = globalRef
                            continue
                        }
                        let globalDef = ownProp(effectDef.globals, globalRef)
                        if (!globalDef && isRecord(effectDef.globals)) {
                            const globalKeys = Object.keys(effectDef.globals)
                            for (let g = 0; g < globalKeys.length; g++) {
                                const def = effectDef.globals[globalKeys[g]]
                                if (def && def.uniform === globalRef) {
                                    globalDef = def
                                    break
                                }
                            }
                        }
                        const resolvedUniformName = globalDef?.uniform || globalRef
                        // globalRef is the name of the global parameter (or its uniform).
                        // Record a renamed mapping so runtime parameter
                        // updates reach this shader uniform too
                        // (runtime/uniform-aliases.js).
                        if (globalRef !== uniformName) {
                            if (!pass.uniformAliases) pass.uniformAliases = {}
                            pass.uniformAliases[uniformName] = globalRef
                            // A renamed uniform keeps its parameter's declared
                            // range so bound/automated values scale as they do
                            // under the parameter's own name.
                            const existingSpec = ownProp(pass.uniformSpecs, resolvedUniformName) ?? ownProp(pass.uniformSpecs, globalRef)
                            if (existingSpec && (globalDef?.type === 'vec3' || ((globalDef?.type === 'int' || globalDef?.type === 'float') && !hasOwn(pass.uniformSpecs, uniformName)))) {
                                pass.uniformSpecs[uniformName] = existingSpec
                            }
                        }
                        // Resolve from this pass's own uniform / globalRef before falling back
                        // to global defaults so an unrelated upstream pipelineUniform with the
                        // shader alias name cannot shadow this step's parameter value.
                        if (hasOwn(pass.uniforms, resolvedUniformName) && pass.uniforms[resolvedUniformName] !== undefined) {
                            pass.uniforms[uniformName] = pass.uniforms[resolvedUniformName]
                        } else if (hasOwn(pass.uniforms, globalRef) && pass.uniforms[globalRef] !== undefined) {
                            pass.uniforms[uniformName] = pass.uniforms[globalRef]
                        } else if (hasOwn(pipelineUniforms, resolvedUniformName) && pipelineUniforms[resolvedUniformName] !== undefined) {
                            pass.uniforms[uniformName] = pipelineUniforms[resolvedUniformName]
                        } else if (hasOwn(pipelineUniforms, globalRef) && pipelineUniforms[globalRef] !== undefined) {
                            // Value stored under param name (e.g. "mix") not shader var (e.g. "mixAmt")
                            pass.uniforms[uniformName] = pipelineUniforms[globalRef]
                        } else if (globalDef && globalDef.default !== undefined) {
                            let val = globalDef.default
                            if (globalDef.type === 'member' && typeof val === 'string') {
                                const resolved = resolveEnum(val)
                                if (resolved !== null) val = resolved
                            }
                            pass.uniforms[uniformName] = val
                        }
                    }
                }

                // Expand classicNoisedeck palette index into the dependent
                // paletteOffset/Amp/Freq/Phase/Mode uniforms so the first frame
                // renders with the correct palette. Without this, consumers that
                // skip ProgramState (e.g. polymorphic, embeds) would see the
                // default cosine palette until the next setUniform/applyStep
                // call rebuilt the expansion.
                if (isRecord(effectDef.globals)) {
                    const globalKeys = Object.keys(effectDef.globals)
                    for (let k = 0; k < globalKeys.length; k++) {
                        const argName = globalKeys[k]
                        const globalDef = effectDef.globals[argName]
                        if (globalDef.type !== 'palette') continue
                        const uniformName = globalDef.uniform || argName
                        const index = ownProp(pass.uniforms, uniformName)
                        if (typeof index !== 'number') continue
                        const expanded = expandPalette(index)
                        if (!isRecord(expanded)) continue
                        const expandedKeys = Object.keys(expanded)
                        for (let e = 0; e < expandedKeys.length; e++) {
                            const uName = expandedKeys[e]
                            const uValue = expanded[uName]
                            if (hasOwn(pass.uniforms, uName)) {
                                pass.uniforms[uName] = Array.isArray(uValue) ? snapshotEntries(uValue) : uValue
                                pipelineUniforms[uName] = pass.uniforms[uName]
                            }
                        }
                    }
                }

                // Map Inputs
                if (isRecord(inputs)) {
                    const inputNames = Object.keys(inputs)
                    for (let k = 0; k < inputNames.length; k++) {
                        const uniformName = inputNames[k]
                        const texRef = inputs[uniformName]
                        // Handle standard and legacy pipeline inputs (2D)
                        const isPipelineInput =
                            texRef === 'inputTex' ||
                            texRef === 'inputColor' ||
                            OUTPUT_SURFACE_REF_PATTERN.test(texRef)

                        // Handle 3D pipeline input
                        const isPipelineInput3d = texRef === 'inputTex3d'

                        // Handle geometry buffer pipeline input
                        const isPipelineInputGeo = texRef === 'inputGeo'

                        // Handle agent state pipeline inputs
                        const isPipelineInputXyz = texRef === 'inputXyz'
                        const isPipelineInputVel = texRef === 'inputVel'
                        const isPipelineInputRgba = texRef === 'inputRgba'

                        if (isPipelineInput) {
                            pass.inputs[uniformName] = currentInput || texRef
                        } else if (isPipelineInput3d) {
                            // 3D pipeline input - look for 3D output from previous node
                            pass.inputs[uniformName] = currentInput3d || texRef
                        } else if (isPipelineInputGeo) {
                            // Geometry buffer pipeline input - look for geo output from previous node
                            pass.inputs[uniformName] = currentInputGeo || texRef
                        } else if (isPipelineInputXyz) {
                            // Agent position pipeline input
                            pass.inputs[uniformName] = currentInputXyz || texRef
                        } else if (isPipelineInputVel) {
                            // Agent velocity pipeline input
                            pass.inputs[uniformName] = currentInputVel || texRef
                        } else if (isPipelineInputRgba) {
                            // Agent color pipeline input
                            pass.inputs[uniformName] = currentInputRgba || texRef
                        } else if (texRef === 'noise') {
                            pass.inputs[uniformName] = 'global_noise'
                        } else if (texRef === 'midiNoteGrid') {
                            pass.inputs[uniformName] = 'midiNoteGrid'
                        } else if (texRef === 'feedback' || texRef === 'selfTex') {
                            // Handle feedback texture (selfTex is an alias for feedback)
                            // Read from the surface we're writing to for this chain
                            if (planTarget) {
                                pass.inputs[uniformName] = planTarget
                            } else {
                                // No explicit write target
                                pass.inputs[uniformName] = currentInput || 'global_inputTex'
                            }
                        } else if (effectDef.externalTexture && texRef === effectDef.externalTexture) {
                            // External texture input (e.g., camera/video) - use per-step texture ID
                            // Each media effect instance gets its own texture (imageTex_step_0, imageTex_step_1, etc.)
                            // An element keyed by its `_id:` binds `<key>_<texRef>` instead, so a
                            // host's upload stays bound when other elements are edited.
                            // The texture will be created/updated via updateTextureFromSource()
                            const texId = stateKey ? `${stateKey}_${texRef}` : `${texRef}_step_${step.temp}`
                            recordState(texRef, texId, true)
                            pass.inputs[uniformName] = texId
                            // Record the binding so hosts can enumerate media
                            // texture ids via renderer.getMediaSteps().
                            if (!SET_HAS.call(mediaStepIds, texId)) {
                                SET_ADD.call(mediaStepIds, texId)
                                appendOwnArrayItem(mediaSteps, {
                                    textureId: texId,
                                    uniform: uniformName,
                                    stepIndex: step.temp,
                                    effect: effectName
                                })
                            }
                        } else if (MAP_HAS.call(inlineBoundInputs, texRef)) {
                            pass.inputs[uniformName] = MAP_GET.call(inlineBoundInputs, texRef)
                        } else if (shouldInheritParticleSurface(texRef) &&
                                   ((texRef === 'heightTex' && currentParticleHeightTex) ||
                                    (texRef === 'diffuseTex' && currentParticleDiffuseTex))) {
                            pass.inputs[uniformName] = texRef === 'heightTex'
                                ? currentParticleHeightTex
                                : currentParticleDiffuseTex
                        } else if (hasOwn(step.args, texRef)) {
                            // Reference to an argument (e.g. blend(tex: ...))
                            const arg = step.args[texRef]

                            // Null/undefined arguments indicate intentionally unbound inputs
                            if (arg == null) {
                                continue
                            }

                            const argKind = ownProp(arg, 'kind')
                            const argName = ownProp(arg, 'name')
                            if (argKind === 'temp') {
                                const resolvedTemp = MAP_GET.call(textureMap, `node_${ownProp(arg, 'index')}_out`)
                                pass.inputs[uniformName] = resolvedTemp !== undefined ? resolvedTemp : 'none'
                            } else if (argKind === 'pipeline' && (argName === 'inputTex' || argName === 'inputColor')) {
                                pass.inputs[uniformName] = currentInput || argName
                            } else if (argKind === 'output' || argKind === 'source' || argKind === 'vol' ||
                                       argKind === 'geo' || argKind === 'xyz' || argKind === 'vel' || argKind === 'rgba' || argKind === 'mesh') {
                                pass.inputs[uniformName] = typeof argName === 'string' && argName !== 'none' ? `global_${argName}` : 'none'
                            } else if (typeof arg === 'string') {
                                // "none" binds to blank/default texture
                                pass.inputs[uniformName] = resolveGlobalSurfaceRef(arg)
                            }
                        } else if (hasOwn(effectDef.globals, texRef) && effectDef.globals[texRef] && effectDef.globals[texRef].default !== undefined) {
                            // Parameter with default value - resolve the default
                            const defaultVal = effectDef.globals[texRef].default
                            // "none" binds to blank/default texture
                            if (defaultVal === 'none') {
                                pass.inputs[uniformName] = 'none'
                            } else if (defaultVal === 'inputTex' || defaultVal === 'inputColor') {
                                pass.inputs[uniformName] = currentInput || defaultVal
                            } else if (SURFACE_REF_PATTERN.test(defaultVal)) {
                                pass.inputs[uniformName] = `global_${defaultVal}`
                            } else if (defaultVal.startsWith('global_')) {
                                pass.inputs[uniformName] = scopeChainTex(defaultVal)
                            } else {
                                pass.inputs[uniformName] = defaultVal
                            }
                        } else if (texRef.startsWith('global_')) {
                            // Explicit global reference - scope to chain/particle
                            pass.inputs[uniformName] = scopeChainTex(texRef)
                        } else if (texRef.startsWith('feedback_') && !hasOwn(effectDef.textures, texRef) && !hasOwn(effectDef.textures3d, texRef)) {
                            pass.inputs[uniformName] = texRef
                        } else if (texRef === 'outputTex') {
                            // Reference to this node's main output (e.g., in feedback passes)
                            pass.inputs[uniformName] = `${nodeId}_out`
                        } else {
                            // Internal texture or explicit reference - node-prefix it
                            pass.inputs[uniformName] = `${stateId}_${texRef}`
                        }
                    }
                }

                // Map storage texture targets into the same virtual namespace as
                // sampled inputs and render outputs. Portable definitions name
                // effect-local textures, while backends consume scoped IDs.
                if (isRecord(storageTextures)) {
                    const storageBindings = Object.keys(storageTextures)
                    for (let k = 0; k < storageBindings.length; k++) {
                        const binding = storageBindings[k]
                        const texRef = storageTextures[binding]
                        if (typeof texRef !== 'string' || !texRef) continue
                        if (texRef === 'outputTex') {
                            const isLastStep = stepIndex === chainLength - 1
                            const isLastPass = i === passCount - 1
                            const nextStep = chain[stepIndex + 1]
                            const inlineWrite = isLastPass && nextStep?.builtin && nextStep.op === '_write'
                                ? inlineTarget(nextStep) : null
                            const inlineWriteName = ownProp(inlineWrite, 'name')
                            if (typeof inlineWriteName === 'string' && inlineWriteName.length > 0 && inlineWriteName !== 'none') {
                                const prefix = ownProp(inlineWrite, 'kind') === 'feedback' ? 'feedback' : 'global'
                                pass.storageTextures[binding] = `${prefix}_${inlineWriteName}`
                                recordWrite(planIndex, inlineWriteName)
                            } else if (isLastStep && isLastPass && planTarget) {
                                pass.storageTextures[binding] = planTarget
                                recordWrite(planIndex, outName)
                            } else {
                                pass.storageTextures[binding] = `${nodeId}_out`
                            }
                            MAP_SET.call(textureMap, `${nodeId}_out`, pass.storageTextures[binding])
                        } else if (texRef.startsWith('global_')) {
                            pass.storageTextures[binding] = scopeChainTex(texRef)
                        } else if (texRef.startsWith('feedback_') && !hasOwn(effectDef.textures, texRef) && !hasOwn(effectDef.textures3d, texRef)) {
                            pass.storageTextures[binding] = texRef
                        } else {
                            pass.storageTextures[binding] = `${stateId}_${texRef}`
                            const storageSpec = textureSpecs[pass.storageTextures[binding]]
                            if (storageSpec) {
                                const baseUsage = Array.isArray(storageSpec.usage)
                                    ? snapshotEntries(storageSpec.usage)
                                    : DEFAULT_STORAGE_USAGE
                                const usageSeen = new Set()
                                const nextUsage = []
                                for (let u = 0; u < baseUsage.length; u++) {
                                    const entry = baseUsage[u]
                                    if (!SET_HAS.call(usageSeen, entry)) {
                                        SET_ADD.call(usageSeen, entry)
                                        appendOwnArrayItem(nextUsage, entry)
                                    }
                                }
                                if (!SET_HAS.call(usageSeen, 'storage')) {
                                    appendOwnArrayItem(nextUsage, 'storage')
                                }
                                storageSpec.usage = nextUsage
                            }
                        }
                    }
                    // Pipeline allocation falls back from render outputs to
                    // storage outputs. Do not mask the latter with the empty
                    // render-output map created for every pass.
                    if (!outputs) delete pass.outputs
                }

                // Map Outputs
                if (isRecord(outputs)) {
                    const attachmentNames = Object.keys(outputs)
                    for (let k = 0; k < attachmentNames.length; k++) {
                        const attachment = attachmentNames[k]
                        const texRef = outputs[attachment]
                        if (typeof texRef !== 'string' || !texRef) continue
                        let virtualTex
                        if (texRef === 'outputTex') {
                            // This is the main 2D output of this node
                            // OPTIMIZATION: If this is the last step and last pass, write directly to global output
                            const isLastStep = stepIndex === chainLength - 1
                            const isLastPass = i === passCount - 1

                            if (isLastStep && isLastPass && planTarget) {
                                virtualTex = planTarget

                                // Track this as the last written surface (for render surface determination)
                                recordWrite(planIndex, outName)
                            } else {
                                virtualTex = `${nodeId}_out`
                            }
                            MAP_SET.call(textureMap, virtualTex, virtualTex) // Register
                            MAP_SET.call(textureMap, `${nodeId}_out`, virtualTex) // Also register as node output
                        } else if (texRef === 'outputTex3d') {
                            // This is the main 3D output of this node (for volumetric effects)
                            virtualTex = `${nodeId}_out3d`
                            MAP_SET.call(textureMap, `${nodeId}_out3d`, virtualTex) // Register 3D output
                        } else if (texRef === 'outputXyz') {
                            // Agent position output for this node
                            virtualTex = `${nodeId}_outXyz`
                            MAP_SET.call(textureMap, `${nodeId}_outXyz`, virtualTex)
                        } else if (texRef === 'outputVel') {
                            // Agent velocity output for this node
                            virtualTex = `${nodeId}_outVel`
                            MAP_SET.call(textureMap, `${nodeId}_outVel`, virtualTex)
                        } else if (texRef === 'outputRgba') {
                            // Agent color output for this node
                            virtualTex = `${nodeId}_outRgba`
                            MAP_SET.call(textureMap, `${nodeId}_outRgba`, virtualTex)
                        } else if (texRef === 'inputTex3d') {
                            // Pipeline reference - write back to the 3D texture we received
                            virtualTex = currentInput3d || `${nodeId}_inputTex3d`
                        } else if (texRef === 'inputGeo') {
                            // Pipeline reference - write back to the geo texture we received
                            virtualTex = currentInputGeo || `${nodeId}_inputGeo`
                        } else if (texRef === 'inputXyz') {
                            // Pipeline reference - write back to the agent position texture we received
                            virtualTex = currentInputXyz || `${nodeId}_inputXyz`
                        } else if (texRef === 'inputVel') {
                            // Pipeline reference - write back to the agent velocity texture we received
                            virtualTex = currentInputVel || `${nodeId}_inputVel`
                        } else if (texRef === 'inputRgba') {
                            // Pipeline reference - write back to the agent color texture we received
                            virtualTex = currentInputRgba || `${nodeId}_inputRgba`
                        } else if (texRef.startsWith('global_')) {
                            virtualTex = scopeChainTex(texRef)
                        } else if (texRef.startsWith('feedback_') && !hasOwn(effectDef.textures, texRef) && !hasOwn(effectDef.textures3d, texRef)) {
                            virtualTex = texRef
                        } else {
                            // Node-local texture - add node prefix
                            virtualTex = `${stateId}_${texRef}`
                        }
                        pass.outputs[attachment] = virtualTex
                    }
                }

                // Propagate scoped param uniforms for texture sizing
                // When textures are scoped (e.g., global_xyz_node_1, global_rd_state_chain_0),
                // their param references are also scoped (e.g., 'stateSize' -> 'stateSize_node_1',
                // 'zoom' -> 'zoom_chain_0'). We need to copy the uniform value to the scoped
                // name so resolveDimension() can find it.
                MAP_FOR_EACH.call(scopedParamMap, (scopedParam, originalParam) => {
                    if (originalParam === 'particleReset') pass.uniforms.particleReset = pipelineUniforms[scopedParam]
                    if (hasOwn(pass.uniforms, originalParam) && pass.uniforms[originalParam] !== undefined) {
                        pass.uniforms[scopedParam] = pass.uniforms[originalParam]
                        pipelineUniforms[scopedParam] = pass.uniforms[originalParam]
                    }
                })

                // A force modifier following an integrator applies only the
                // change in displacement. Birth itself never advances a slot.
                // Placements can keep their native units for a direct camera
                // draw. A downstream solver needs normalized positions and
                // velocities, including on the next tick's feedback path.
                if (currentParticlePipelineId && !createsParticleTextures) {
                    if (outputs?.outXYZ === 'global_xyz') {
                        pass.uniforms.particleAdvanced = particleWriter ? 1 : 0
                        const grid = pass.effectKey === 'points.heightGrid'
                        const placement = grid || pass.effectKey === 'points.attractor'
                        // The final output also feeds the first solver on the next tick.
                        // All placement writers and their readers share one frame per emitter.
                        const frame = particleWriter?.frame ?? { normalized: false, placements: [], readers: [] }
                        if (!placement && !frame.normalized) {
                            frame.normalized = true
                            for (let i = 0; i < frame.placements.length; i++) frame.placements[i].particleNormalize = 1
                            for (let i = 0; i < frame.readers.length; i++) frame.readers[i].particleCoordMode = 1
                        }
                        if (placement) {
                            pass.uniforms.particleNormalize = frame.normalized ? 1 : 0
                            if (!frame.normalized) appendOwnArrayItem(frame.placements, pass.uniforms)
                        }
                        particleWriter = { grid, frame }
                    } else if (findCooperatingGroupResource(effectDef, 'global_xyz')) {
                        const frame = particleWriter?.frame
                        pass.uniforms.particleCoordMode = !frame ? 0 : frame.normalized ? 1 : 2
                        pass.uniforms.particleGrid = particleWriter?.grid ? 1 : 0
                        if (frame && !frame.normalized) appendOwnArrayItem(frame.readers, pass.uniforms)
                    }
                }

                // Store scoped param mappings on pass so runtime updates
                // (e.g., applyStepParameterValues) can propagate to scoped names
                if (MAP_SIZE.call(scopedParamMap) > 0) {
                    const scopedObj = {}
                    MAP_FOR_EACH.call(scopedParamMap, (val, key) => defineOwnProp(scopedObj, key, val))
                    pass.scopedParams = scopedObj
                }
                if (MAP_SIZE.call(inlineBoundInputs) > 0) {
                    const inlineObj = {}
                    MAP_FOR_EACH.call(inlineBoundInputs, (val, key) => defineOwnProp(inlineObj, key, val))
                    pass.inlineInputs = inlineObj
                }

                appendOwnArrayItem(passes, pass)
            }

            // When an inline starter replaces the chain image without consuming or
            // producing 3D, geometry, or particle channels, clear stale upstream channels.
            if (step.inlineStarter) {
                if (!inlineBoundVolume && !effectDef.outputTex3d && !MAP_GET.call(textureMap, `${nodeId}_out3d`)) {
                    currentInput3d = null
                }
                if (!inlineBoundGeo && !effectDef.outputGeo) {
                    currentInputGeo = null
                }
                if (!createsParticleTextures && !effectDef.outputXyz && !MAP_GET.call(textureMap, `${nodeId}_outXyz`) &&
                    !findCooperatingGroupResource(effectDef, 'global_xyz')) {
                    currentInputXyz = null
                    currentInputVel = null
                    currentInputRgba = null
                    currentParticlePipelineId = null
                    particleWriter = null
                    currentParticleOwner = null
                }
            }

            // Update currentInput for the next step in the chain
            currentInput = MAP_GET.call(textureMap, `${nodeId}_out`)

            // Check if the effect definition declares an explicit outputTex property.
            // This allows effects to pass through the 2D chain without producing new output.
            // Same pattern as outputTex3d: "inputTex3d" for 3D passthrough.
            if (effectDef.outputTex && !currentInput) {
                const internalTexName = effectDef.outputTex
                // If outputTex is "inputTex", pass through the 2D texture from previous node
                if (internalTexName === 'inputTex') {
                    // currentInput from step.from already points to the input texture
                    // Restore it from the previous node's output
                    if (step.from !== null) {
                        const prevNodeId = `node_${step.from}`
                        const prevOutput = MAP_GET.call(textureMap, `${prevNodeId}_out`)
                        if (prevOutput) {
                            MAP_SET.call(textureMap, `${nodeId}_out`, prevOutput)
                            currentInput = prevOutput
                        }
                    }
                } else {
                    // Map an internal texture to the 2D pipeline
                    // global_ prefix = chain-scoped; everything else = node-local
                    const virtualTexId = internalTexName.startsWith('global_')
                        ? scopeChainTex(internalTexName)
                        : `${stateId}_${internalTexName}`
                    MAP_SET.call(textureMap, `${nodeId}_out`, virtualTexId)
                    currentInput = virtualTexId
                }
            }

            // Update currentInput3d if this node produced a 3D output
            const out3d = MAP_GET.call(textureMap, `${nodeId}_out3d`)
            if (out3d) {
                currentInput3d = out3d
            }
            // Update agent state pipeline textures if this node produced them
            const outXyz = MAP_GET.call(textureMap, `${nodeId}_outXyz`)
            if (outXyz) {
                currentInputXyz = outXyz
            }
            const outVel = MAP_GET.call(textureMap, `${nodeId}_outVel`)
            if (outVel) {
                currentInputVel = outVel
            }
            const outRgba = MAP_GET.call(textureMap, `${nodeId}_outRgba`)
            if (outRgba) {
                currentInputRgba = outRgba
            }

            // Check if the effect definition declares an explicit outputTex3d property.
            // This allows effects to expose an internal texture (like a volume cache) as
            // the 3D output without requiring a separate render pass.
            if (effectDef.outputTex3d && !out3d) {
                const internalTexName = effectDef.outputTex3d
                // If outputTex3d is "inputTex3d", it means this effect passes through the input 3D texture
                // (possibly after modifying it in-place). Don't create a new texture name.
                if (internalTexName === 'inputTex3d') {
                    // currentInput3d already points to the 3D texture from the previous node
                    // Just ensure downstream effects can find it
                    if (currentInput3d) {
                        MAP_SET.call(textureMap, `${nodeId}_out3d`, currentInput3d)
                    }
                } else {
                    // Map the internal texture to the 3D pipeline
                    // global_ prefix = chain-scoped; everything else = node-local
                    const virtualTexId = internalTexName.startsWith('global_')
                        ? scopeChainTex(internalTexName)
                        : `${stateId}_${internalTexName}`
                    MAP_SET.call(textureMap, `${nodeId}_out3d`, virtualTexId)
                    currentInput3d = virtualTexId
                }
            }

            // Check if the effect definition declares an explicit outputGeo property.
            // This allows effects to expose a geometry buffer (normals + depth) as
            // a pipeline output for downstream post-processing effects.
            if (effectDef.outputGeo) {
                const geoTexName = effectDef.outputGeo
                // If outputGeo is "inputGeo", it means this effect passes through the input geo texture
                if (geoTexName === 'inputGeo') {
                    if (currentInputGeo) {
                        MAP_SET.call(textureMap, `${nodeId}_outGeo`, currentInputGeo)
                    }
                } else {
                    const virtualGeoId = geoTexName.startsWith('global_')
                        ? scopeChainTex(geoTexName)
                        : `${stateId}_${geoTexName}`
                    MAP_SET.call(textureMap, `${nodeId}_outGeo`, virtualGeoId)
                    currentInputGeo = virtualGeoId
                }
            }

            // Check if the effect definition declares explicit agent state output properties.
            // This allows effects to expose internal textures as agent state outputs.
            if (effectDef.outputXyz && !outXyz) {
                const texName = effectDef.outputXyz
                if (texName === 'inputXyz') {
                    if (currentInputXyz) {
                        MAP_SET.call(textureMap, `${nodeId}_outXyz`, currentInputXyz)
                    }
                } else {
                    const virtualId = texName.startsWith('global_')
                        ? scopeChainTex(texName)
                        : `${stateId}_${texName}`
                    MAP_SET.call(textureMap, `${nodeId}_outXyz`, virtualId)
                    currentInputXyz = virtualId
                }
            }
            if (effectDef.outputVel && !outVel) {
                const texName = effectDef.outputVel
                if (texName === 'inputVel') {
                    if (currentInputVel) {
                        MAP_SET.call(textureMap, `${nodeId}_outVel`, currentInputVel)
                    }
                } else {
                    const virtualId = texName.startsWith('global_')
                        ? scopeChainTex(texName)
                        : `${stateId}_${texName}`
                    MAP_SET.call(textureMap, `${nodeId}_outVel`, virtualId)
                    currentInputVel = virtualId
                }
            }
            if (effectDef.outputRgba && !outRgba) {
                const texName = effectDef.outputRgba
                if (texName === 'inputRgba') {
                    if (currentInputRgba) {
                        MAP_SET.call(textureMap, `${nodeId}_outRgba`, currentInputRgba)
                    }
                } else {
                    const virtualId = texName.startsWith('global_')
                        ? scopeChainTex(texName)
                        : `${stateId}_${texName}`
                    MAP_SET.call(textureMap, `${nodeId}_outRgba`, virtualId)
                    currentInputRgba = virtualId
                }
            }
            MAP_SET.call(stepStates, step.temp, snapshotStepState())
        }

        // Handle the final output of the chain (.write(o0))
        if (planTarget && currentInput) {
            recordWrite(planIndex, outName)

            // Skip the final blit if the last step was an inline write to the same surface
            // This avoids redundant blits when write() is at the end of the chain
            const alreadyWritten = lastInlineWriteTarget &&
                lastInlineWriteTarget.input === currentInput &&
                lastInlineWriteTarget.name === outName &&
                (lastInlineWriteTarget.kind === 'feedback') === (outKind === 'feedback')
            if (alreadyWritten) {
                continue
            }

            const targetSurface = planTarget

            // Only add blit if the current input is not already the target surface
            if (currentInput !== targetSurface) {
                const blitPass = {
                    id: `final_blit_${outName}`,
                    program: 'blit',
                    type: 'render',
                    inputs: { src: currentInput },
                    outputs: { color: targetSurface },
                    uniforms: {}
                }
                appendOwnArrayItem(passes, blitPass)

                ensureBlitProgram(programs)
            }
        }
    }

    if (!legacy1x && !errors.length) composePointMotion(passes, programs, textureSpecs, sceneDraws)

    // Follow volume handoffs after expansion so ordering and re-export do not
    // change atlas dimensions. Cycles without a producer retain their defaults.
    const resolveVolume = (param, visited = new Set()) => {
        if (SET_HAS.call(visited, param)) return null
        SET_ADD.call(visited, param)
        const read = MAP_GET.call(readVolumes, param)
        const writer = read?.writer || MAP_GET.call(writtenVolumes, read?.surface)
        if (!writer || writer.param === param) return null
        return resolveVolume(writer.param, visited) || writer
    }
    const resolvedVolumes = new Map()
    MAP_FOR_EACH.call(readVolumes, (_read, param) => {
        const source = resolveVolume(param)
        if (source) MAP_SET.call(resolvedVolumes, param, source)
    })
    const resolveExport = (id, visited = new Set()) => {
        if (SET_HAS.call(visited, id)) return textureSpecs[id]
        SET_ADD.call(visited, id)
        const source = MAP_GET.call(exportedTextures, id)
        if (!source || source === id) return textureSpecs[id]
        const spec = resolveExport(source, visited)
        if (spec) textureSpecs[id] = { ...spec }
        return textureSpecs[id]
    }
    MAP_FOR_EACH.call(exportedTextures, (_src, id) => resolveExport(id))
    const specKeys = Object.keys(textureSpecs)
    for (let s = 0; s < specKeys.length; s++) {
        const spec = textureSpecs[specKeys[s]]
        for (let a = 0; a < AXIS_KEYS.length; a++) {
            const axis = AXIS_KEYS[a]
            const source = MAP_GET.call(resolvedVolumes, spec[axis]?.param)
            if (source) spec[axis] = { ...spec[axis], param: source.param }
        }
    }
    for (let p = 0; p < passes.length; p++) {
        const pass = passes[p]
        MAP_FOR_EACH.call(resolvedVolumes, (source, param) => {
            if (!hasOwn(pass.uniforms, param)) return
            delete pass.uniforms[param]
            pass.uniforms[source.param] = source.value
            pass.uniforms.volumeSize = source.value
            if (pass.scopedParams?.volumeSize === param) pass.scopedParams.volumeSize = source.param
        })
    }

    // Determine the render surface:
    // 1. Explicit render() directive takes precedence
    // 2. Fall back to the last surface written to in the program
    // 3. Error if no surface was written
    let renderSurface
    const render = ownProp(compilationResult, 'render')
    if (render) {
        renderSurface = render
    } else if (lastWrittenSurface) {
        renderSurface = lastWrittenSurface
    } else {
        appendOwnArrayItem(errors, { message: 'No render surface specified and no write() found - add render(oN) or write(oN)' })
        renderSurface = null
    }

    return {
        passes,
        errors,
        programs,
        textureSpecs,
        renderSurface,
        mediaSteps,
        elementKeys,
        stepStateKeys,
        ...(sceneDraws && { sceneDraws }),
        cooperatingBindings
    }
}
