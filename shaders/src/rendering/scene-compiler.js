// shaders/src/rendering/scene-compiler.js
/**
 * Scene compiler: validated DSL chain -> scene IR.
 *
 * The validator emits scene DSL calls as passthrough steps shaped
 * `{ op: '_scene.<name>', args: { _ast }, scene: true }`, preserving the
 * original AST. This module walks that AST and produces the IR consumed by
 * SceneTree.fromIR().
 *
 * The scene renders into SCENE_COLOR_TEXTURE rather than the canvas, so a
 * trailing .write(oN) blits it into the pipeline like any other source.
 */

import diagnostics, { diagnosticLocation } from '../lang/diagnostics.js'
import { visitPlanSteps } from '../lang/seeding.js'
import { stdEnums } from '../lang/std_enums.js'
import { resolveDescriptorEnum, enumAlternatives } from '../lang/descriptorEnums.js'
import { decodeJsonStringLiteralContent } from '../lang/stringLiterals.js'
import { SURFACE } from '../stability.js'
import { CAMERA_FIELDS } from '../scene/camera-contract.js'
import { sceneCameras } from '../scene/hierarchy.js'
import { binderSignal, compileSignal, isAnimationDescriptor, isSceneSignal } from '../scene/signals.js'
import { isSignalCall, isStatefulSignalCall } from '../scene/signal-specs.js'
import { MAX_PRIMITIVE_COUNTS } from '../geometry/primitives.js'
import {
    REPLICATE_CURVES,
    REPLICATE_MODES,
    REPLICATE_VECTORS,
    createReplicationPlan
} from '../scene/replicate.js'
import { FOG_DEFAULTS, FOG_MODES, FOG_DISTANCE_MODES, FOG_KEYWORD_ORDER } from '../scene/fog.js'
import { MAX_SHADOWED_LIGHTS } from '../scene/light.js'
import { GI_DEFAULTS, GI_KEYWORD_ORDER, GI_MODES, countCopies, countGlowing } from '../scene/gi.js'
import { MAX_EMITTERS, isAreaLight } from './gi-emitters.js'
import { DEFORM_MODES } from './deform-shaders.js'
import { echoParameters } from '../scene/echo.js'
import { SCATTER_LAYOUTS } from '../scene/scatter.js'
import { degToRad } from '../scene/math.js'
import { hasRayShape } from './ray-shapes.js'
import { MAX_WORLD_BODIES } from './world-bodies.js'
import { SCENE_BINDING_RANGES } from '../scene/binding-specs.js'
import { MAX_INSTANCES_PER_SCENE, MAX_INSTANCE_NESTING_DEPTH, isInstanceContainer } from './mesh-instancing.js'

export { isAnimationDescriptor }

export { SCENE_COLOR_TEXTURE } from '../runtime/expander.js'

/** Resolve the experimental primitives' defaults before validating coupled dimensions. */
const GEOMETRY_DEFAULTS = {
    cone: { radius: 1, height: 2, segments: 32 },
    capsule: { radius: 0.5, height: 2, segments: 32, rings: 8 },
    icosphere: { radius: 1, subdivisions: 2 },
    grid: { width: 1, height: 1, segX: 1, segY: 1 }
}

const SET_FOR_EACH = Set.prototype.forEach
const SET_ADD = Set.prototype.add
const MAP_GET = Map.prototype.get
const MAP_SET = Map.prototype.set
const MAP_HAS = Map.prototype.has
const SET_HAS = Set.prototype.has
const SET_DELETE = Set.prototype.delete
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get

function hasBinder(binders, name) {
    return binders != null && SET_HAS.call(binders, name)
}

/** Light types the deferred lighting pass understands. */
const LIGHT_TYPES = buildKeySet(['directional', 'point', 'spot'])

/** Keyword args that describe placement rather than geometry. */
const TRANSFORM_KEYS = buildKeySet(['id', 'pos', 'rot', 'scale'])

/**
 * What each call of the scene vocabulary is. The vocabulary itself is the
 * stability registry's: a call it does not list is not scene vocabulary,
 * whatever this table says.
 */
export const SCENE_CALL_KINDS = Object.freeze({
    scene: 'scene',
    camera: 'placement',
    light: 'placement',
    environment: 'sceneLevel',
    fog: 'sceneLevel',
    gi: 'sceneLevel',
    mesh: 'node',
    volume: 'node',
    group: 'node',
    replicate: 'node',
    iterate: 'node',
    billboard: 'node',
    sprite: 'node',
    line: 'node',
    ribbon: 'node',
    scatter: 'node',
    echo: 'node',
    wireframe: 'link',
    deform: 'link',
    material: 'link',
    reflector: 'link',
    solid: 'materialSpec',
    surface: 'materialSpec',
    pbr: 'materialTerm',
    emit: 'materialTerm',
    blend: 'materialTerm'
})

function sceneCallsOfKind(kind) {
    return filterOwnArray(Object.keys(SURFACE.sceneCalls), name => SCENE_CALL_KINDS[name] === kind)
}

/** The only chain links a mesh/volume/group node accepts. */
const NODE_LINKS = buildKeySet(sceneCallsOfKind('link'))
const NON_SOLID_NODES = buildKeySet(filterOwnArray(sceneCallsOfKind('node'), name => SURFACE.sceneCalls[name] === 'scene.nonSolid'))

/** The node kinds a group() nests, named in the diagnostic. */
const NODE_CHILDREN = concatOwnArrays(sceneCallsOfKind('node'), sceneCallsOfKind('placement'))
const NODE_CHILDREN_EXPECTED = joinOwnArray(NODE_CHILDREN, ', ', n => `${n}()`)
const COPY_CHILDREN = buildKeySet(filterOwnArray(sceneCallsOfKind('node'), name => name !== 'volume'))
const COPY_EXPECTED = `accepts only ${joinOwnArray(COPY_CHILDREN, ', ', name => name + '()')} children`

/** Scene children that are legal at scene() level but never inside a group(). */
const SCENE_LEVEL_ONLY = buildKeySet(sceneCallsOfKind('sceneLevel'))
const LEAF_CALLS = buildKeySet(SCENE_LEVEL_ONLY, sceneCallsOfKind('placement'))
const PROJECTION_MODES = buildKeySet(['perspective', 'orthographic'])
const SURFACE_ALLOWED_KEYS = buildKeySet(['tint', 'uvScale', 'uvOffset'])
const SEED_KEYS = buildKeySet(['seed', 'appearanceSeed', 'rotationSeed'])
const EMPTY_KEY_SET = new Set()
let replicateAllowedKeys = null

/**
 * How a positional that is not a node chain is named back to the author.
 *
 * A number, a string or an array in a child position is almost always a
 * setting whose keyword was left off, so the diagnostic quotes what was
 * actually written rather than a node name it does not have.
 */
function describePositional(node) {
    if (node === null || node === undefined) return 'nothing'
    switch (node.type) {
        case 'Number':
        case 'Boolean': return formatValueSafely(node.value)
        case 'String': return `"${formatValueSafely(node.value)}"`
        case 'ArrayLiteral': return '[...]'
        case 'Object': return '{...}'
        case 'Call': return `${formatValueSafely(node.name)}()`
        case 'Chain': return `${formatValueSafely(node.chain?.[0]?.name ?? 'a')}() chain`
        case 'Read': return 'read()'
        case 'Func': return 'a function'
        case 'Oscillator': return 'osc()'
        case 'Midi': return 'midi()'
        case 'Audio': return 'audio()'
        case 'Member': {
            const path = memberPath(node)
            return path.length ? joinOwnArray(path, '.', formatValueSafely) : 'member'
        }
        case 'Color': return 'a hex colour'
        default: return formatValueSafely(node.name ?? node.type)
    }
}

/** The eight global volume atlases the pipeline allocates. */
const VOLUME_REF = /^vol[0-7]$/

/**
 * Keywords each scene node accepts. Anything outside these is a typo: without
 * the check a mistyped keyword is dropped in silence and the node renders with
 * a default in its place.
 */
const CAMERA_KEYS = buildKeySet(Object.keys(CAMERA_FIELDS))
const ENVIRONMENT_KEYS = buildKeySet(['intensity'])
const FOG_KEYS = buildKeySet(FOG_KEYWORD_ORDER)
const FOG_MODE_SET = buildKeySet(FOG_MODES)
const FOG_DISTANCE_SET = buildKeySet(FOG_DISTANCE_MODES)
const GI_KEYS = buildKeySet(GI_KEYWORD_ORDER)
const GI_MODE_SET = buildKeySet(GI_MODES)
const SOLID_KEYS = buildKeySet(['color'])
const PBR_KEYS = buildKeySet(['metallic', 'roughness'])
const EMIT_KEYS = buildKeySet(['strength'])
const BLEND_KEYS = buildKeySet(['mode', 'opacity'])
/**
 * volume() takes placement, the iso level and the marching mode. `threshold`
 * matches the range render3d's own uniform declares (0..1, default 0.5) so a
 * program moved from the marcher to the scene graph keeps its value.
 */
const VOLUME_KEYS = buildKeySet(['id', 'pos', 'rot', 'scale', 'threshold', 'mode'])

/**
 * The two ways a volume() can be marched, mirroring render3d's two branches.
 *
 * `smooth` is its FILTERING == 0 path: trilinear sampling, a sign change in
 * `threshold - density` bracketed by bisection, and a central-difference
 * gradient for the normal. `voxel` is FILTERING == 1: a 3D-DDA walk of the
 * atlas grid that stops at the first cell whose density EXCEEDS the threshold
 * and takes the normal from the cell wall it entered through.
 *
 * A closed set with the members named in the diagnostic. Left open, `mode:
 * "blocky"` fell through to the default and rendered smooth without a word.
 */
const VOLUME_MODES = ['smooth', 'voxel']
const VOLUME_MODES_LIST = joinOwnArray(VOLUME_MODES, ', ')
const DEFAULT_VOLUME_MODE = 'smooth'
const SCENE_SETTING_KEYS = buildKeySet([
    'ambient', 'background', 'exposure', 'ground', 'sky',
    'reflections', 'reflectionProbe', 'reflectionProbeSize',
    'ssao', 'ssaoRadius'
])

/**
 * How each scene() setting is validated, and the value it stands in for when
 * the author leaves it out.
 *
 * These reached the renderer verbatim: `exposure: "bright"` was handed to
 * u_exposure as a string, `ssaoRadius: 0` collapsed the sampling kernel onto
 * the shaded point (the SSAO pass places each sample at `P + TBN · kernel[i] ·
 * ssaoRadius`, so nothing ever occludes), a negative `ambient` drove the
 * hemisphere terms below zero, and an osc() in any of them was stored as a
 * descriptor object. scene.rst has always said these take "plain numbers or
 * vectors — none accepts an automation descriptor".
 *
 * `fallback` mirrors the default scene-renderer applies for an absent setting
 * (sky and ground follow `ambient`, so theirs is ambient's own default); the
 * compiler stores only what the author wrote, so it is never reached here.
 * reflectionProbe and reflectionProbeSize are absent on purpose: they are
 * checked against each other after the loop.
 */
const SCENE_SETTING_SPEC = {
    ambient: { kind: 'number', fallback: 0.1, min: 0, rangeLabel: 'non-negative' },
    exposure: { kind: 'number', fallback: 1, min: 0, rangeLabel: 'non-negative' },
    reflections: { kind: 'number', fallback: 1, min: 0, rangeLabel: 'non-negative' },
    ssao: { kind: 'number', fallback: 1, min: 0, rangeLabel: 'non-negative' },
    ssaoRadius: { kind: 'number', fallback: 0.75, min: 1e-6, rangeLabel: 'greater than zero' },
    sky: { kind: 'vec3', fallback: Object.freeze([0.1, 0.1, 0.1]) },
    ground: { kind: 'vec3', fallback: Object.freeze([0.1, 0.1, 0.1]) },
    background: { kind: 'vec3', fallback: Object.freeze([0, 0, 0]) }
}

/** Light keywords, by light type — `angle`/`penumbra` are spot-only. */
const LIGHT_KEYS = {
    directional: buildKeySet(['type', 'color', 'intensity', 'dir', 'shadow']),
    point: buildKeySet(['type', 'color', 'intensity', 'pos', 'falloff']),
    spot: buildKeySet(['type', 'color', 'intensity', 'pos', 'falloff', 'dir', 'angle', 'penumbra'])
}
/**
 * How each mesh shape parameter is validated. Unchecked, these reach the
 * geometry builders verbatim: `tube: 0` divides by zero and fills the buffer
 * with NaN, and `segments: 100000` asks for ~5e9 vertices on the main thread.
 */
const MESH_PARAM_SPEC = {
    radius: { kind: 'number', min: 1e-6, label: 'greater than zero' },
    tube: { kind: 'number', min: 1e-6, label: 'greater than zero' },
    width: { kind: 'number', min: 1e-6, label: 'greater than zero' },
    height: { kind: 'number', min: 1e-6, label: 'greater than zero' },
    segments: { kind: 'int', min: 3, max: MAX_PRIMITIVE_COUNTS.segments, label: `an integer between 3 and ${MAX_PRIMITIVE_COUNTS.segments}` },
    rings: { kind: 'int', min: 2, max: MAX_PRIMITIVE_COUNTS.rings, label: `an integer between 2 and ${MAX_PRIMITIVE_COUNTS.rings}` },
    subdivisions: { kind: 'int', min: 0, max: MAX_PRIMITIVE_COUNTS.subdivisions, label: `an integer between 0 and ${MAX_PRIMITIVE_COUNTS.subdivisions}` },
    segX: { kind: 'int', min: 1, max: MAX_PRIMITIVE_COUNTS.segX, label: `an integer between 1 and ${MAX_PRIMITIVE_COUNTS.segX}` },
    segY: { kind: 'int', min: 1, max: MAX_PRIMITIVE_COUNTS.segY, label: `an integer between 1 and ${MAX_PRIMITIVE_COUNTS.segY}` },
    tubeSegments: { kind: 'int', min: 3, max: MAX_PRIMITIVE_COUNTS.tubeSegments, label: `an integer between 3 and ${MAX_PRIMITIVE_COUNTS.tubeSegments}` },
    size: { kind: 'vec3', label: 'a vec3 of finite numbers' }
}

/** Shape parameters per mesh type, mirroring geometry/primitives.js. */
const MESH_PARAM_KEYS = {
    sphere: buildKeySet(['radius', 'segments']),
    box: buildKeySet(['size']),
    plane: buildKeySet(['width', 'height']),
    cylinder: buildKeySet(['radius', 'height', 'segments']),
    torus: buildKeySet(['radius', 'tube', 'segments', 'tubeSegments'])
}
{
    const defaultShapes = Object.keys(GEOMETRY_DEFAULTS)
    for (let i = 0; i < defaultShapes.length; i++) {
        const shape = defaultShapes[i]
        MESH_PARAM_KEYS[shape] = buildKeySet(Object.keys(GEOMETRY_DEFAULTS[shape]))
    }
}
const MESH_TYPES = buildKeySet(Object.keys(MESH_PARAM_KEYS))

/**
 * The "(expected: ...)" tail every closed-set diagnostic carries.
 *
 * volume()'s messages named their sets from the start — `(vol0..vol7)`,
 * `(expected: smooth, voxel)` — while the light type, the mesh type and every
 * unknown-keyword error named only what was wrong. A typo is exactly the case
 * these fire on, and the set is what the author needs.
 */
function expected(values) {
    return ` (expected: ${joinOwnArray(values, ', ')})`
}

function locOf(node) {
    const loc = diagnosticLocation(node?.loc ?? node?.position)
    return { line: loc?.line ?? 0, col: loc?.col ?? loc?.column ?? 0 }
}

function formatValueSafely(value) {
    try {
        return String(value)
    } catch {
        try {
            return JSON.stringify(value) ?? '[unprintable]'
        } catch {
            return '[unprintable]'
        }
    }
}

function sceneError(message, node) {
    const { line, col } = locOf(node)
    return new SyntaxError(`${message} at line ${line} col ${col}`)
}

/**
 * Reference nodes — VolRef, OutputRef, GeoRef, MeshRef and friends — carry no
 * `loc` of their own, so an error about one anchors to the enclosing call
 * rather than reporting line 0 col 0. Every error that anchors to a keyword's
 * VALUE, or to a bare positional, routes through here.
 */
function located(node, fallback) {
    return (node?.loc || node?.position) ? node : fallback
}

const BINDER_PROPERTIES = buildKeySet(['index', 'pos', 'count'])
const RESERVED_BINDER_NAMES = buildKeySet(
    // Preserve binder names that predate the corresponding calls.
    filterOwnArray(Object.keys(SURFACE.sceneCalls), name => name !== 'gi' && name !== 'blend' && name !== 'scatter' && name !== 'echo' && name !== 'deform' && SURFACE.sceneCalls[name] !== 'scene.nonSolid'),
    filterOwnArray(Object.keys(SURFACE.sceneValues), name => !isStatefulSignalCall(name)),
    ['vec3', 'Math', 'time', 'true', 'false', 'null']
)
const ITERATE_FORBIDDEN_CALLS = buildKeySet(['volume', 'camera', 'light', 'environment', 'fog', 'gi'])

/**
 * Active lexical binder evaluation state during compileScene().
 * Restored in try/finally so concurrent or re-entrant calls never leak state.
 * @type {?{ declaredBinders: Set<string>, scopeBinders: Set<string>, forbidBindersReason: ?string }}
 */
const EMPTY_SET = Object.freeze(new Set())

let activeEvalContext = null

function withEvalContext(ctx, fn) {
    const prev = activeEvalContext
    activeEvalContext = ctx
    try {
        return fn()
    } finally {
        activeEvalContext = prev
    }
}

function withForbidBinders(reason, fn) {
    if (!activeEvalContext) return fn()
    const prev = activeEvalContext.forbidBindersReason
    activeEvalContext.forbidBindersReason = reason
    try {
        return fn()
    } finally {
        activeEvalContext.forbidBindersReason = prev
    }
}

function collectDeclaredBinders(node, out = new Set(), seen = new Set()) {
    if (!node || typeof node !== 'object' || ArrayBuffer.isView(node) || SET_HAS.call(seen, node)) return out
    SET_ADD.call(seen, node)
    if (Array.isArray(node)) {
        const len = safeArrayLength(node)
        for (let i = 0; i < len; i++) {
            if (Object.hasOwn(node, i)) collectDeclaredBinders(node[i], out, seen)
        }
        return out
    }
    if (ownProperty(node, 'type') === 'Call' && ownProperty(node, 'name') === 'iterate') {
        const rawKwargs = ownProperty(node, 'kwargs')
        const keys = isPlainRecord(rawKwargs) ? Object.keys(rawKwargs) : []
        if (keys.length > 0) SET_ADD.call(out, keys[0])
    }
    const values = Object.values(node)
    for (let i = 0; i < values.length; i++) collectDeclaredBinders(values[i], out, seen)
    return out
}

/**
 * osc(), midi() and audio() are one feature with three sources, so they share
 * every rule: the same argument reader, the same enum resolution, the same
 * [0, 1] clamp on the min/max sub-range, and the same defaults the 2D uniform
 * path applies (see the Oscillator/Midi/Audio branches in lang/validator.js).
 * A midi() call must mean the same thing in a scene transform as in an effect
 * uniform, or the DSL has two dialects.
 */
const DESCRIPTOR_FUNCTION = Object.freeze(Object.assign(Object.create(null), {
    Oscillator: 'osc',
    Midi: 'midi',
    Audio: 'audio'
}))

/** A value source is accepted in a scene only if the stability registry lists it. */
function isSceneValueSource(type) {
    return Object.hasOwn(DESCRIPTOR_FUNCTION, type) && Object.hasOwn(SURFACE.sceneValues, DESCRIPTOR_FUNCTION[type])
}

function descriptorNumber(node, name, fallback, descriptorNode) {
    if (node === undefined) return fallback
    if (node?.type === 'Number') {
        if (typeof node.value === 'number' && Number.isFinite(node.value)) {
            return node.value
        }
        const fn = DESCRIPTOR_FUNCTION[descriptorNode.type]
        throw sceneError(`${fn}() ${name} must be a finite number`, located(node, descriptorNode))
    }
    if (node?.type === 'Boolean') return node.value ? 1 : 0
    const fn = DESCRIPTOR_FUNCTION[descriptorNode.type]
    throw sceneError(`${fn}() ${name} must be a number`, descriptorNode)
}

function descriptorString(node, name, descriptorNode) {
    if (node === undefined) return undefined
    if (node?.type === 'String' && node.value.length > 0) {
        return decodeJsonStringLiteralContent(node.value)
    }
    const fn = DESCRIPTOR_FUNCTION[descriptorNode.type]
    throw sceneError(`${fn}() ${name} requires a non-empty quoted string`, descriptorNode)
}

/**
 * Resolve a descriptor's enum-valued argument (osc() type, midi() mode,
 * audio() band).
 *
 * The three accepted spellings — `oscKind.saw`, `saw`, `2` — are defined once,
 * in lang/descriptorEnums.js, and read from there by the effect-uniform path
 * too, so the same descriptor text cannot mean two things. What is local here
 * is the failure: a scene refuses a value it cannot resolve rather than
 * substituting a default, because a transform quietly falling back to
 * oscKind.sine moves geometry in a way nothing reports.
 */
function descriptorEnum(node, name, enumName, descriptorNode) {
    const resolved = resolveDescriptorEnum(node, enumName)
    if (resolved !== undefined) return resolved
    const fn = DESCRIPTOR_FUNCTION[descriptorNode.type]
    const detail = node?.type === 'Ident' ? `: '${node.name}'. Valid values: ${enumAlternatives(stdEnums[enumName])}` : ''
    throw sceneError(`${fn}() ${name} must be a ${enumName} value${detail}`, descriptorNode)
}

/**
 * Read a descriptor's `min` or `max`.
 *
 * These are a NORMALIZED sub-range of the channel's own range, not a value in
 * it: a rotation binding maps [0, 1] onto 0..360 degrees, and a position or
 * scale binding uses the fraction as it stands. The effect-uniform path folds
 * anything outside [0, 1] onto the edge and carries on, which is its documented
 * leniency; a scene refuses, as it refuses every other out-of-range value.
 * Clamping silently turned `osc(min: 90, max: 270)` into min 1 / max 1 and froze
 * the channel at its maximum with nothing reported.
 */
function descriptorPercentage(node, name, fallback, descriptorNode) {
    const value = descriptorNumber(node, name, fallback, descriptorNode)
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
        const fn = DESCRIPTOR_FUNCTION[descriptorNode.type]
        throw sceneError(
            `${fn}() ${name} must be between 0 and 1: min and max are a normalized ` +
            `sub-range of the channel's own range, not values in it`,
            descriptorNode
        )
    }
    return value
}

function canonicalOscillator(node) {
    return {
        type: 'Oscillator',
        oscType: descriptorEnum(ownProperty(node, 'oscType'), 'type', 'oscKind', node),
        min: descriptorPercentage(ownProperty(node, 'min'), 'min', 0, node),
        max: descriptorPercentage(ownProperty(node, 'max'), 'max', 1, node),
        speed: descriptorNumber(ownProperty(node, 'speed'), 'speed', 1, node),
        offset: descriptorNumber(ownProperty(node, 'offset'), 'offset', 0, node),
        seed: descriptorNumber(ownProperty(node, 'seed'), 'seed', 1, node)
    }
}

function descriptorInteger(node, name, fallback, min, max, descriptorNode) {
    const value = descriptorNumber(node, name, fallback, descriptorNode)
    if (!Number.isInteger(value) || value < min || value > max) {
        throw sceneError(`${DESCRIPTOR_FUNCTION[descriptorNode.type]}() ${name} must be an integer between ${min} and ${max}`, descriptorNode)
    }
    return value
}

function canonicalMidi(node) {
    const rawMode = ownProperty(node, 'mode')
    const mode = rawMode === undefined ? 4 : descriptorEnum(rawMode, 'mode', 'midiMode', node)
    const rawZone = ownProperty(node, 'zone')
    const hasZone = rawZone !== undefined
    const zone = hasZone ? descriptorEnum(rawZone, 'zone', 'midiZone', node) : undefined
    const rawChannel = ownProperty(node, 'channel')
    const rawMembers = ownProperty(node, 'members')
    const rawNrpn = ownProperty(node, 'nrpn')
    const rawCc = ownProperty(node, 'cc')
    const rawName = ownProperty(node, 'name')
    const rawId = ownProperty(node, 'id')
    if (hasZone && zone !== 0 && zone !== 1) throw sceneError('midi() zone must be a midiZone value', node)
    if (hasZone && rawChannel !== undefined) throw sceneError('midi() channel and zone are mutually exclusive', node)
    if (!hasZone && rawMembers !== undefined) throw sceneError('midi() members requires zone', node)
    if (mode === 7 && rawNrpn === undefined) throw sceneError('midi() nrpn mode requires a parameter number', node)
    return {
        type: 'Midi',
        channel: hasZone ? undefined : descriptorInteger(rawChannel, 'channel', 1, 1, 16, node),
        mode,
        ...(rawCc !== undefined || mode === 5 || mode === 6
            ? { cc: descriptorInteger(rawCc, 'cc', 1, 0, mode === 6 ? 31 : 127, node) } : {}),
        ...(rawNrpn !== undefined && { nrpn: descriptorInteger(rawNrpn, 'nrpn', undefined, 0, 16382, node) }),
        ...(hasZone && { zone }),
        ...(rawMembers !== undefined && { members: descriptorInteger(rawMembers, 'members', undefined, 1, 15, node) }),
        min: descriptorPercentage(ownProperty(node, 'min'), 'min', 0, node),
        max: descriptorPercentage(ownProperty(node, 'max'), 'max', 1, node),
        sensitivity: descriptorNumber(ownProperty(node, 'sensitivity'), 'sensitivity', 1, node),
        ...(rawName !== undefined && { name: descriptorString(rawName, 'name', node) }),
        ...(rawId !== undefined && { id: descriptorString(rawId, 'id', node) })
    }
}

function canonicalAudio(node) {
    const rawBand = ownProperty(node, 'band')
    const rawChannel = ownProperty(node, 'channel')
    const rawName = ownProperty(node, 'name')
    const rawId = ownProperty(node, 'id')
    return {
        type: 'Audio',
        band: rawBand === undefined ? 0 : descriptorEnum(rawBand, 'band', 'audioBand', node),
        min: descriptorPercentage(ownProperty(node, 'min'), 'min', 0, node),
        max: descriptorPercentage(ownProperty(node, 'max'), 'max', 1, node),
        ...(rawChannel !== undefined && { channel: descriptorInteger(rawChannel, 'channel', undefined, 1, 32, node) }),
        ...(rawName !== undefined && { name: descriptorString(rawName, 'name', node) }),
        ...(rawId !== undefined && { id: descriptorString(rawId, 'id', node) })
    }
}

/**
 * Evaluate a value AST node to a plain JS value.
 * Canonical osc() nodes become the same descriptors used by effect uniforms.
 *
 * `anchor` is the nearest node known to carry a position; it is what a loc-less
 * value (a reference, an array element) reports against.
 */
function litValue(node, anchor) {
    if (node == null) return undefined
    const here = located(node, anchor)
    if (node.type === 'Binary' || node.type === 'Unary' || (node.type === 'Number' && !Number.isFinite(node.value)) ||
        (node.type === 'Ident' && node.name === 'time') ||
        (node.type === 'Call' && isSignalCall(node.name))) {
        return compileSignal(node, litValue, here)
    }
    switch (node.type) {
        case 'Number':
        case 'String':
        case 'Boolean':
            return node.value
        case 'Member': {
            const path = memberPath(node)
            const root = path.length > 0 ? path[0] : undefined
            const prop = path.length > 1 ? path[1] : undefined
            const ctx = activeEvalContext
            if (hasBinder(ownProperty(node, '_outerBinderNames'), root)) {
                throw sceneError(
                    `Iterate binder '${root}' is not in lexical scope (cannot escape through let binding)`,
                    here
                )
            }
            if (hasBinder(ctx?.scopeBinders, root)) {
                if (ctx.forbidBindersReason) {
                    throw sceneError(
                        `${ctx.forbidBindersReason} cannot reference iterate() binder '${root}'`,
                        here
                    )
                }
                if (path.length !== 2 || !SET_HAS.call(BINDER_PROPERTIES, prop)) {
                    throw sceneError(
                        `Unknown binder property '${joinOwnArray(path, '.')}' on iterate() binder '${root}' (expected: index, pos, count)`,
                        here
                    )
                }
                return binderSignal(root, prop, locOf(here))
            }
            if (hasBinder(ctx?.declaredBinders, root)) {
                throw sceneError(
                    `Iterate binder '${root}' escaped its iterate() scope`,
                    here
                )
            }
            throw sceneError(
                `Unknown iterate() binder '${root}' in '${joinOwnArray(path, '.')}'`,
                here
            )
        }
        case 'Ident': {
            const ctx = activeEvalContext
            if (hasBinder(ownProperty(node, '_outerBinderNames'), node.name)) {
                throw sceneError(
                    `Iterate binder '${node.name}' is not in lexical scope (cannot escape through let binding)`,
                    here
                )
            }
            if (hasBinder(ctx?.scopeBinders, node.name)) {
                if (ctx.forbidBindersReason) {
                    throw sceneError(
                        `${ctx.forbidBindersReason} cannot reference iterate() binder '${node.name}'`,
                        here
                    )
                }
                throw sceneError(
                    `Iterate binder '${node.name}' must be read as '${node.name}.index', '${node.name}.pos' or '${node.name}.count'`,
                    here
                )
            }
            if (hasBinder(ctx?.declaredBinders, node.name)) {
                throw sceneError(
                    `Iterate binder '${node.name}' escaped its iterate() scope`,
                    here
                )
            }
            throw sceneError(`Unknown identifier '${node.name}' in scene()`, here)
        }
        case 'ArrayLiteral': {
            const elements = ownProperty(node, 'elements')
            if (!Array.isArray(elements)) throw sceneError('Expected an array of scene values', here)
            const values = []
            const elementCount = safeArrayLength(elements)
            for (let i = 0; i < elementCount; i++) {
                if (!Object.hasOwn(elements, i)) throw sceneError('Missing scene array component', here)
                appendOwnArrayItem(values, litValue(elements[i], here))
            }
            return values
        }
        case 'Oscillator':
            if (isSceneValueSource(node.type)) return canonicalOscillator(node)
            break
        case 'Midi':
            if (isSceneValueSource(node.type)) return canonicalMidi(node)
            break
        case 'Audio':
            if (isSceneValueSource(node.type)) return canonicalAudio(node)
            break
        case 'Object': {
            const props = ownProperty(node, 'properties')
            if (!isPlainRecord(props)) throw sceneError('Expected a scene object literal', here)
            const out = Object.create(null)
            const keys = Object.keys(props)
            for (let i = 0; i < keys.length; i++) {
                const key = keys[i]
                if (!Object.prototype.propertyIsEnumerable.call(props, key)) continue
                out[key] = litValue(props[key], here)
            }
            if (Object.hasOwn(out, 'type') && out.type === 'SceneSignal') throw sceneError('Use a native scene expression', here)
            const impostor = Object.hasOwn(out, 'type') && typeof out.type === 'string' && Object.hasOwn(DESCRIPTOR_FUNCTION, out.type)
                ? DESCRIPTOR_FUNCTION[out.type]
                : undefined
            if (impostor) {
                throw sceneError(
                    `${out.type} object literals are invalid; use ${impostor}()`,
                    here
                )
            }
            return out
        }
    }
    throw sceneError(`Unsupported scene value '${node.type}'`, here)
}

function keywordNode(call, name) {
    return ownProperty(ownProperty(call, 'kwargs'), name)
}

/** Read a keyword arg off a call node once, returning both its AST node and evaluated value. */
function kwWithNode(call, name) {
    const node = keywordNode(call, name)
    return { node, value: litValue(node, call) }
}

/** Read a keyword arg off a call node, or undefined. */
function kw(call, name) {
    return litValue(keywordNode(call, name), call)
}

function unwrapVecCall(rawNode, length) {
    const vecFn = length === 2 ? 'vec2' : length === 3 ? 'vec3' : null
    if (!vecFn || ownProperty(rawNode, 'type') !== 'Call' || ownProperty(rawNode, 'name') !== vecFn) {
        return rawNode
    }
    if (ownProperty(rawNode, 'kwargs')) return rawNode
    const args = ownProperty(rawNode, 'args')
    const loc = ownProperty(rawNode, 'loc')
    return { type: 'ArrayLiteral', elements: args ?? [], ...(loc && { loc }) }
}

function assertKnownKeywords(call, allowed, extraAllowed = null) {
    const kwargs = ownProperty(call, 'kwargs')
    if (!isPlainRecord(kwargs)) return
    const keys = Object.keys(kwargs)
    for (let i = 0; i < keys.length; i++) {
        const name = keys[i]
        if (!Object.prototype.propertyIsEnumerable.call(kwargs, name)) continue
        if (!SET_HAS.call(allowed, name) && name !== extraAllowed) {
            throw sceneError(
                `Unknown keyword '${name}' for ${call.name}()${expected(allowed)}`,
                located(kwargs[name], call)
            )
        }
    }
}

/**
 * Read a node's `id`: what host code finds the node by.
 *
 * The scene tree compares ids by identity, so a string, a number or a boolean
 * can be found. An empty string is no id: the node takes its default name.
 * Read bare, a list, an object or a descriptor was kept as the id too:
 * `mesh("sphere", id: [1, 2])` compiled and named a node nothing could find.
 */
function nodeId(call) {
    const value = keywordNode(call, 'id')
    if (value === undefined) return undefined
    if (value.type !== 'String' && value.type !== 'Number' && value.type !== 'Boolean') {
        throw sceneError(
            `id must be a string, a number or a boolean; found '${describePositional(value)}'`,
            located(value, call)
        )
    }
    if (value.type === 'Number' && (typeof value.value !== 'number' || !Number.isFinite(value.value))) {
        throw sceneError('id must be a finite number', located(value, call))
    }
    return value.value
}

/**
 * Reject a positional argument on a call that reads keywords only.
 *
 * camera(), light(), solid(), pbr() and emit() never read their positionals,
 * so `pbr(0.7)` compiled clean and left the roughness at its default. The
 * diagnostic quotes what was written and lists the keywords the call takes.
 */
function assertKeywordsOnly(call, allowed) {
    const args = ownProperty(call, 'args')
    if (!Array.isArray(args)) return
    let positional
    const argCount = safeArrayLength(args)
    for (let i = 0; i < argCount; i++) {
        if (Object.hasOwn(args, i)) {
            const arg = args[i]
            if (arg !== undefined) {
                positional = arg
                break
            }
        }
    }
    if (positional === undefined) return
    throw sceneError(
        `${call.name}() takes keyword arguments only; found '${describePositional(positional)}'${expected(allowed)}`,
        located(positional, call)
    )
}

/**
 * Reject what follows the one positional argument a call reads.
 *
 * environment(), surface() and material() read their first positional and
 * nothing after it, so `surface(o2, 5)` compiled clean and dropped the 5.
 */
function assertOnePositional(call, what, args = ownProperty(call, 'args'), argLen = Array.isArray(args) ? safeArrayLength(args) : 0) {
    if (Array.isArray(args) && argLen === 1 && Object.hasOwn(args, 0)) return
    const extra = Array.isArray(args) && Object.hasOwn(args, 1) ? args[1] : undefined
    throw sceneError(`${call.name}() takes one positional argument, ${what}`, located(extra, call))
}

/**
 * The error for an osc(), midi() or audio() written where only a plain value is
 * read.
 *
 * One wording for both readers below: a descriptor is the same mistake in a
 * scalar slot as in a vector one, and "must be a finite number" sent authors
 * hunting for a typo in a perfectly well-formed osc(). Only a node's pos, rot
 * and scale and a light's intensity animate, so the message names them.
 */
function descriptorRejection(call, name, rawNode = keywordNode(call, name)) {
    return sceneError(
        `${call.name}() ${name} does not accept osc(), midi() or audio(); ` +
        `descriptors animate a node's pos, rot and scale, and a light's intensity`,
        located(rawNode, call)
    )
}

function bindableScalarKw(call, name, fallback, { min = -Infinity, max = Infinity, rangeLabel = null, rawNode } = {}) {
    const node = rawNode !== undefined ? rawNode : keywordNode(call, name)
    const value = litValue(node, call)
    if (value === undefined) return fallback
    if (isAnimationDescriptor(value)) return value
    const anchor = located(node, call)
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw sceneError(`${name} must be a finite number or osc(), midi() or audio()`, anchor)
    }
    if (value < min || value > max) {
        const requirement = rangeLabel ?? `between ${min} and ${max}`
        throw sceneError(`${name} must be ${requirement}`, anchor)
    }
    return value
}

function bindableVectorKw(call, name, fallback, length, { nonNegative = false, rawNode: nodeOverride } = {}) {
    const rawNode = nodeOverride !== undefined ? nodeOverride : keywordNode(call, name)
    if (rawNode === undefined) return copyOwnArray(fallback)
    const anchor = located(rawNode, call)
    const source = unwrapVecCall(rawNode, length)
    const value = litValue(source, call)
    if (isAnimationDescriptor(value)) {
        const words = length === 2 ? 'two' : 'three'
        const example = length === 2 ? '[osc(), 0] or vec2(osc(), 0)' : '[0, osc(), 0] or vec3(0, osc(), 0)'
        throw sceneError(
            `${call.name}() ${name} takes ${words} components; bind a component, as in ${example}`,
            anchor
        )
    }
    if (!Array.isArray(value) || value.length !== length) {
        throw sceneError(`${name} must contain exactly ${length} values`, anchor)
    }
    const out = []
    for (let i = 0; i < length; i++) {
        const component = Object.hasOwn(value, i) ? value[i] : undefined
        if (isAnimationDescriptor(component)) {
            appendOwnArrayItem(out, component)
        } else if (typeof component !== 'number' || !Number.isFinite(component)) {
            throw sceneError(`${name} must contain finite numbers or osc(), midi() or audio()`, anchor)
        } else if (nonNegative && component < 0) {
            throw sceneError(`${name} values must be non-negative`, anchor)
        } else {
            appendOwnArrayItem(out, component)
        }
    }
    return out
}

function numberKw(call, name, fallback, { min = -Infinity, max = Infinity, rangeLabel = null } = {}) {
    const rawNode = keywordNode(call, name)
    const value = litValue(rawNode, call)
    if (value === undefined) return fallback
    if (isAnimationDescriptor(value)) throw descriptorRejection(call, name, rawNode)
    const anchor = located(rawNode, call)
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw sceneError(`${name} must be a finite number`, anchor)
    }
    if (value < min || value > max) {
        const requirement = rangeLabel ?? `between ${min} and ${max}`
        throw sceneError(`${name} must be ${requirement}`, anchor)
    }
    return value
}

function validateMeshParam(name, value, node) {
    const spec = MESH_PARAM_SPEC[name]
    if (!spec) return value
    if (spec.kind === 'vec3') {
        if (!Array.isArray(value) || value.length !== 3 ||
            !Object.hasOwn(value, 0) || !Number.isFinite(value[0]) ||
            !Object.hasOwn(value, 1) || !Number.isFinite(value[1]) ||
            !Object.hasOwn(value, 2) || !Number.isFinite(value[2])) {
            throw sceneError(`${name} must be ${spec.label}`, node)
        }
        return value
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw sceneError(`${name} must be ${spec.label}`, node)
    }
    if (spec.kind === 'int' && !Number.isInteger(value)) {
        throw sceneError(`${name} must be ${spec.label}`, node)
    }
    if (value < (spec.min ?? -Infinity) || value > (spec.max ?? Infinity)) {
        throw sceneError(`${name} must be ${spec.label}`, node)
    }
    return value
}

/**
 * A scene child is either a bare Call (`camera(...)`) or a Chain when methods
 * are attached (`mesh(...).material(...)`). Normalize both to
 * { head, links } where head is the first Call and links are the rest.
 */
function asCallChain(node) {
    const nodeType = ownProperty(node, 'type')
    if (nodeType === 'Call') return { head: node, links: [] }
    if (nodeType === 'Chain') {
        const chain = ownProperty(node, 'chain')
        if (!Array.isArray(chain)) return null
        const chainLen = safeArrayLength(chain)
        if (chainLen > 0 && Object.hasOwn(chain, 0)) {
            const head = chain[0]
            const links = []
            for (let i = 1; i < chainLen; i++) {
                if (Object.hasOwn(chain, i)) appendOwnArrayItem(links, chain[i])
            }
            return { head, links }
        }
    }
    return null
}

/** The camera a scene gets when it declares none. Every keyword defaults, so
 *  an absent camera() is not an error — it is this. */
const DEFAULT_CAMERA = Object.freeze({
    fov: 60, near: 0.1, far: 1000,
    position: Object.freeze([0, 0, 5]),
    target: Object.freeze([0, 0, 0])
})

function defaultCamera() {
    return {
        fov: DEFAULT_CAMERA.fov,
        near: DEFAULT_CAMERA.near,
        far: DEFAULT_CAMERA.far,
        position: copyOwnArray(DEFAULT_CAMERA.position),
        target: copyOwnArray(DEFAULT_CAMERA.target)
    }
}

function compileCameraCall(call, { allowProjection = false } = {}) {
    if (!isPlainRecord(call)) {
        throw sceneError('camera() requires a Call AST node', null)
    }
    assertKeywordsOnly(call, CAMERA_KEYS)
    assertKnownKeywords(call, CAMERA_KEYS, allowProjection ? 'projection' : null)
    const fields = {}
    const bound = []
    const kwargs = ownProperty(call, 'kwargs')
    const nodes = Object.create(null)
    const at = (name) => located(nodes[name], call)
    let projection
    if (allowProjection) {
        const projNode = ownProperty(kwargs, 'projection')
        if (projNode !== undefined) {
            const projType = ownProperty(projNode, 'type')
            const projVal = ownProperty(projNode, 'value')
            if (projType !== 'String' || !SET_HAS.call(PROJECTION_MODES, projVal)) {
                throw sceneError('camera() projection must be "perspective" or "orthographic"', located(projNode, call))
            }
            projection = projVal
        }
    }
    const cameraFieldNames = Object.keys(CAMERA_FIELDS)
    for (let fi = 0; fi < cameraFieldNames.length; fi++) {
        const name = cameraFieldNames[fi]
        const spec = CAMERA_FIELDS[name]
        const node = ownProperty(kwargs, name)
        nodes[name] = node
        if (node === undefined) {
            fields[name] = spec.type === 'vec3' ? copyOwnArray(spec.default) : spec.default
            continue
        }
        if (spec.type === 'vec3') {
            const source = unwrapVecCall(node, 3)
            const value = litValue(source, call)
            if (isAnimationDescriptor(value)) {
                throw sceneError(`camera() ${name} takes three components; bind a component, as in vec3(0, osc(), 0)`, at(name))
            }
            if (!Array.isArray(value) || value.length !== 3) {
                throw sceneError(`${name} must contain exactly 3 values`, at(name))
            }
            const components = []
            let animated = false
            for (let i = 0; i < 3; i++) {
                const component = Object.hasOwn(value, i) ? value[i] : undefined
                if (isAnimationDescriptor(component)) animated = true
                else if (!Number.isFinite(component)) {
                    throw sceneError(`${name} must contain finite numbers, or osc(), midi() or audio() components`, at(name))
                }
                appendOwnArrayItem(components, component)
            }
            fields[name] = components
            if (animated) appendOwnArrayItem(bound, name)
        } else {
            const value = litValue(node, call)
            if (isAnimationDescriptor(value)) {
                fields[name] = value
                appendOwnArrayItem(bound, name)
                continue
            }
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                throw sceneError(`${name} must be a finite number`, at(name))
            }
            fields[name] = value
        }
    }
    const literal = (name) => !arrayContains(bound, name)
    if (literal('fov') && !(fields.fov > 0 && fields.fov <= 179)) {
        throw sceneError('fov must be between 0 and 179 degrees', at('fov'))
    }
    if (literal('height') && !(fields.height > 0)) throw sceneError('height must be greater than zero', at('height'))
    if (literal('near') && !(fields.near > 0)) throw sceneError('near must be greater than zero', at('near'))
    if (literal('far') && !(fields.far > 0)) throw sceneError('far must be greater than zero', at('far'))
    if (literal('near') && literal('far') && !(fields.far > fields.near)) {
        throw sceneError('far must be greater than near', at(nodes.far !== undefined ? 'far' : 'near'))
    }
    // Compared at float32, as validateProgramCamera() and lookAtMatrix() do.
    if (literal('pos') && literal('target') &&
        Math.fround(fields.pos[0]) === Math.fround(fields.target[0]) &&
        Math.fround(fields.pos[1]) === Math.fround(fields.target[1]) &&
        Math.fround(fields.pos[2]) === Math.fround(fields.target[2])) {
        throw sceneError('camera() pos must not equal its target', at(nodes.pos !== undefined ? 'pos' : 'target'))
    }
    return {
        fields,
        bound,
        hasUp: nodes.up !== undefined,
        hasHeight: nodes.height !== undefined,
        projection
    }
}

/**
 * Compile one camera() call, the scene's camera node or the program's camera
 * statement, into the program camera.
 *
 * Every field takes its literal value, its binding or its default. pos, target
 * and up are `[x, y, z]` or `vec3(x, y, z)`, each component a number or an
 * osc(), midi() or audio(); fov, height, near and far are a number or one of
 * those. A bound field selects within CAMERA_FIELDS' range for it when it is
 * evaluated, by the effect parameters' rule, and is checked then. What is not
 * bound is checked here, by the Rule column: 0 < fov <= 179, height > 0,
 * 0 < near < far, and pos not equal to target, the default standing in for a
 * field the call does not write.
 * @param {object} call - The camera() Call node, with let names resolved
 * @returns {{fields: object, bound: string[]}} The fields, a bound one
 *   holding its descriptors, and the names of the bound fields
 */
export function compileProgramCameraCall(call) {
    const { fields, bound } = compileCameraCall(call, { allowProjection: false })
    return { fields, bound }
}

function isPlainRecord(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value))
}

function ownProperty(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function safeArrayLength(arr) {
    const length = arr.length
    return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : 0
}

function appendOwnArrayItem(array, value) {
    Object.defineProperty(array, array.length, { __proto__: null, value, writable: true, enumerable: true, configurable: true })
}

function copyOwnArray(source) {
    const out = []
    if (!Array.isArray(source)) return out
    const len = safeArrayLength(source)
    for (let i = 0; i < len; i++) {
        if (Object.hasOwn(source, i)) appendOwnArrayItem(out, source[i])
    }
    return out
}

function joinOwnArray(items, separator, transform = null) {
    let text = ''
    let first = true
    if (Array.isArray(items)) {
        const len = safeArrayLength(items)
        for (let i = 0; i < len; i++) {
            if (!Object.hasOwn(items, i)) continue
            if (!first) text += separator
            first = false
            const raw = items[i]
            const val = transform ? transform(raw) : raw
            if (val != null) text += String(val)
        }
        return text
    }
    if (items instanceof Set) {
        SET_FOR_EACH.call(items, raw => {
            if (!first) text += separator
            first = false
            const val = transform ? transform(raw) : raw
            if (val != null) text += String(val)
        })
    }
    return text
}

function arrayContains(items, target) {
    if (!Array.isArray(items)) return false
    const len = safeArrayLength(items)
    for (let i = 0; i < len; i++) {
        if (Object.hasOwn(items, i) && items[i] === target) return true
    }
    return false
}

function someOwnArray(items, predicate) {
    if (!Array.isArray(items)) return false
    const len = safeArrayLength(items)
    for (let i = 0; i < len; i++) {
        if (Object.hasOwn(items, i) && predicate(items[i], i)) return true
    }
    return false
}

function filterOwnArray(items, predicate) {
    const out = []
    if (!Array.isArray(items)) return out
    const len = safeArrayLength(items)
    for (let i = 0; i < len; i++) {
        if (Object.hasOwn(items, i) && predicate(items[i], i)) appendOwnArrayItem(out, items[i])
    }
    return out
}

function buildKeySet(...sources) {
    const set = new Set()
    for (let i = 0; i < sources.length; i++) {
        const src = sources[i]
        if (typeof src === 'string') {
            SET_ADD.call(set, src)
        } else if (Array.isArray(src)) {
            const len = safeArrayLength(src)
            for (let j = 0; j < len; j++) {
                if (Object.hasOwn(src, j)) SET_ADD.call(set, src[j])
            }
        } else if (src instanceof Set) {
            SET_FOR_EACH.call(src, item => SET_ADD.call(set, item))
        }
    }
    return set
}

function concatOwnArrays(...sources) {
    const out = []
    for (let i = 0; i < sources.length; i++) {
        const src = sources[i]
        if (typeof src === 'string') {
            appendOwnArrayItem(out, src)
        } else if (Array.isArray(src)) {
            const len = safeArrayLength(src)
            for (let j = 0; j < len; j++) {
                if (Object.hasOwn(src, j)) appendOwnArrayItem(out, src[j])
            }
        } else if (src instanceof Set) {
            SET_FOR_EACH.call(src, item => appendOwnArrayItem(out, item))
        }
    }
    return out
}

function memberPath(node) {
    const path = ownProperty(node, 'path')
    const length = Array.isArray(path) ? safeArrayLength(path) : 0
    const parts = []
    for (let i = 0; i < length; i++) {
        if (!Object.hasOwn(path, i)) return []
        appendOwnArrayItem(parts, path[i])
    }
    return parts
}

function appendDiagnostics(sink, items) {
    if (!sink || items.length === 0) return
    const length = sink.length
    if (!Number.isSafeInteger(length) || length < 0 || length + items.length > 0xffffffff) {
        throw new RangeError('Invalid scene diagnostics array length')
    }
    for (let i = 0; i < items.length; i++) {
        Object.defineProperty(sink, length + i, {
            __proto__: null,
            value: items[i],
            writable: true,
            enumerable: true,
            configurable: true
        })
    }
}

function isActiveSceneStep(step) {
    if (!isPlainRecord(step) || !Object.hasOwn(step, 'op') || step.op !== '_scene.scene') return false
    const stepArgs = ownProperty(step, 'args')
    return ownProperty(stepArgs, '_skip') !== true
}

function compiledSceneStepEntries(plans, planOrder = null) {
    if (!Array.isArray(plans)) return []
    const entries = []
    if (planOrder === null || planOrder === undefined) {
        visitPlanSteps(plans, null, (step, planIndex) => {
            if (isActiveSceneStep(step)) {
                appendOwnArrayItem(entries, { step, planIndex })
            }
        })
        return entries
    }
    if (!Array.isArray(planOrder)) {
        throw new TypeError('compileScenes: order must be an array of plan indices')
    }
    const seenOrder = new Set()
    const seenSteps = new Set()
    const planCount = safeArrayLength(plans)
    const orderCount = safeArrayLength(planOrder)
    for (let i = 0; i < orderCount; i++) {
        if (!Object.hasOwn(planOrder, i)) {
            throw new TypeError('compileScenes: order must not contain sparse holes')
        }
        const planIndex = planOrder[i]
        if (!Number.isInteger(planIndex) || planIndex < 0 || planIndex >= planCount) {
            throw new RangeError(`compileScenes: plan index ${formatValueSafely(planIndex)} out of range`)
        }
        if (SET_HAS.call(seenOrder, planIndex)) {
            throw new RangeError(`compileScenes: duplicate plan index ${planIndex}`)
        }
        SET_ADD.call(seenOrder, planIndex)
        if (!Object.hasOwn(plans, planIndex)) continue
        visitPlanSteps([plans[planIndex]], planIndex, (step, idx) => {
            if (isActiveSceneStep(step) && !SET_HAS.call(seenSteps, step)) {
                SET_ADD.call(seenSteps, step)
                appendOwnArrayItem(entries, { step, planIndex: idx })
            }
        })
    }
    return entries
}

function compiledSceneSteps(result) {
    const plans = ownProperty(result, 'plans')
    if (!Array.isArray(plans)) return []
    const entries = compiledSceneStepEntries(plans)
    const steps = []
    for (let i = 0; i < entries.length; i++) {
        appendOwnArrayItem(steps, entries[i].step)
    }
    return steps
}

/**
 * The program's one camera: its camera statement, its scene's camera() node, or
 * the default camera. The validator has already refused a second declaration.
 * @param {object} compilationResult - Output of compile() from lang/index.js
 * @returns {{source: 'statement'|'scene'|'default', fields: object, bound: string[]}}
 */
export function compileProgramCamera(compilationResult) {
    const statement = ownProperty(compilationResult, 'cameraStatement')
    if (isPlainRecord(statement)) return { source: 'statement', ...compileProgramCameraCall(ownProperty(statement, 'call')) }
    const steps = compiledSceneSteps(compilationResult)
    for (let i = 0; i < steps.length; i++) {
        for (const call of sceneCameras(ownProperty(ownProperty(steps[i], 'args'), '_ast'))) {
            const { fields, bound } = compileCameraCall(call, { allowProjection: true })
            return { source: 'scene', fields, bound }
        }
    }
    return { source: 'default', ...compileProgramCameraCall({ type: 'Call', name: 'camera', args: [], kwargs: {} }) }
}

/**
 * The scene IR's camera: the program camera with each bound field at its
 * default, which the renderer replaces each frame with the evaluated value.
 * `up` and `height` are present only when written, so the IR of a scene that
 * writes neither is as it was.
 */
function buildCamera(call) {
    const { fields, bound, hasUp, hasHeight, projection } = compileCameraCall(call, { allowProjection: true })
    const value = (name) => {
        if (!arrayContains(bound, name)) return fields[name]
        const fallback = CAMERA_FIELDS[name].default
        return Array.isArray(fallback) ? copyOwnArray(fallback) : fallback
    }
    const camera = {
        fov: value('fov'),
        near: value('near'),
        far: value('far'),
        position: value('pos'),
        target: value('target')
    }
    if (hasUp) camera.up = value('up')
    if (hasHeight) camera.height = value('height')
    if (projection !== undefined) camera.projection = projection
    return camera
}

/**
 * Read a light's `intensity`: a non-negative number, or a descriptor.
 *
 * This is the one light channel that animates, so osc(), midi() and audio() are
 * returned as they stand — scene/bindings.js hoists the descriptor into a
 * binding and replaces it with the value it starts at. Everything else was
 * returned as it stood too: collectBindings does not recognize `"bright"` or
 * `[1, 2, 3]`, so they travelled untouched into _buildLightingUniforms and were
 * handed to the scalar `u_lights[i].intensity` as a string or an array.
 */
function lightIntensity(call) {
    const rawNode = keywordNode(call, 'intensity')
    const value = litValue(rawNode, call)
    if (value === undefined) return 1
    if (isAnimationDescriptor(value)) return value
    const anchor = located(rawNode, call)
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw sceneError('intensity must be a finite number or osc(), midi() or audio()', anchor)
    }
    if (value < 0) throw sceneError('intensity must be non-negative', anchor)
    return value
}

function assertNonZeroLightDir(dir, call, dirNode) {
    const fx = Math.fround(dir[0])
    const fy = Math.fround(dir[1])
    const fz = Math.fround(dir[2])
    const lenSq = Math.fround(Math.fround(fx * fx) + Math.fround(fy * fy) + Math.fround(fz * fz))
    if (!(Math.fround(Math.hypot(fx, fy, fz)) > 0) || lenSq === 0) {
        throw sceneError('light() dir must have non-zero length', located(dirNode, call))
    }
}

/** Read a light's `shadow`. Whether it has a map is known when the scene compiles, so nothing animates it. */
function lightShadow(call) {
    const node = keywordNode(call, 'shadow')
    if (node === undefined) return { enabled: false, node: undefined }
    if (isAnimationDescriptor(litValue(node, call))) throw descriptorRejection(call, 'shadow', node)
    const nodeType = ownProperty(node, 'type')
    const nodeVal = ownProperty(node, 'value')
    if (nodeType !== 'Boolean' || typeof nodeVal !== 'boolean') {
        throw sceneError(`shadow must be true or false; found '${describePositional(node)}'`, located(node, call))
    }
    return { enabled: nodeVal, node }
}

function buildLight(call) {
    const { node: typeNode, value: rawType } = kwWithNode(call, 'type')
    const type = rawType ?? 'directional'
    if (!SET_HAS.call(LIGHT_TYPES, type)) {
        throw sceneError(
            `Unknown light type '${formatValueSafely(type)}'${expected(LIGHT_TYPES)}`,
            located(typeNode, call)
        )
    }
    assertKeywordsOnly(call, LIGHT_KEYS[type])
    assertKnownKeywords(call, LIGHT_KEYS[type])
    // Vectors and scalars are validated here for the same reason as the camera:
    // an osc() descriptor read bare reached uniform3fv and NaN'd the light.
    // Intensity is the one channel bindings can animate, so it takes a
    // descriptor as well as a number — see lightIntensity.
    const light = {
        type,
        color: bindableVectorKw(call, 'color', [1, 1, 1], 3, { nonNegative: true }),
        intensity: lightIntensity(call)
    }
    let shadowNode
    if (type === 'directional') {
        const dirNode = keywordNode(call, 'dir')
        light.direction = bindableVectorKw(call, 'dir', [0, -1, 0], 3, { rawNode: dirNode })
        if (typeof light.direction[0] === 'number' && typeof light.direction[1] === 'number' && typeof light.direction[2] === 'number') {
            assertNonZeroLightDir(light.direction, call, dirNode)
        }
        const shadow = lightShadow(call)
        if (shadow.enabled) {
            light.shadow = true
            shadowNode = shadow.node
        }
    } else {
        light.position = bindableVectorKw(call, 'pos', [0, 0, 0], 3)
        light.falloff = numberKw(call, 'falloff', 1, {
            min: 0,
            rangeLabel: 'non-negative'
        })
        if (type === 'spot') {
            const dirNode = keywordNode(call, 'dir')
            light.direction = bindableVectorKw(call, 'dir', [0, -1, 0], 3, { rawNode: dirNode })
            if (typeof light.direction[0] === 'number' && typeof light.direction[1] === 'number' && typeof light.direction[2] === 'number') {
                assertNonZeroLightDir(light.direction, call, dirNode)
            }
            light.angle = numberKw(call, 'angle', 45, { min: 0, max: 180, rangeLabel: 'between 0 and 180 degrees' })
            light.penumbra = numberKw(call, 'penumbra', 0.1, { min: 0, max: 1, rangeLabel: 'between 0 and 1' })
        }
    }
    return { light, shadowNode }
}

function buildFog(call) {
    assertKeywordsOnly(call, FOG_KEYS)
    assertKnownKeywords(call, FOG_KEYS)
    const { node: modeNode, value: rawMode } = kwWithNode(call, 'mode')
    const mode = rawMode === undefined ? FOG_DEFAULTS.mode : rawMode
    if (typeof mode !== 'string' || !SET_HAS.call(FOG_MODE_SET, mode)) {
        throw sceneError(
            `Unknown fog mode '${formatValueSafely(mode)}'${expected(FOG_MODE_SET)}`,
            located(modeNode, call)
        )
    }
    const { node: distanceNode, value: rawDistance } = kwWithNode(call, 'distance')
    const distance = rawDistance === undefined ? FOG_DEFAULTS.distance : rawDistance
    if (typeof distance !== 'string' || !SET_HAS.call(FOG_DISTANCE_SET, distance)) {
        throw sceneError(
            `Unknown fog distance '${formatValueSafely(distance)}'${expected(FOG_DISTANCE_SET)}`,
            located(distanceNode, call)
        )
    }
    const color = bindableVectorKw(call, 'color', FOG_DEFAULTS.color, 3, { nonNegative: true })
    const nearNode = keywordNode(call, 'near')
    const near = bindableScalarKw(call, 'near', FOG_DEFAULTS.near, { rawNode: nearNode })
    const farNode = keywordNode(call, 'far')
    const far = bindableScalarKw(call, 'far', FOG_DEFAULTS.far, { rawNode: farNode })
    const density = bindableScalarKw(call, 'density', FOG_DEFAULTS.density, {
        min: 0,
        rangeLabel: 'non-negative'
    })
    if (mode === 'linear' && typeof near === 'number' && typeof far === 'number' && !(far > near)) {
        throw sceneError(
            `fog() far must be greater than near (got near=${near}, far=${far})`,
            located(farNode ?? nearNode, call)
        )
    }
    return { mode, distance, color, near, far, density }
}

function buildGi(call) {
    assertKeywordsOnly(call, GI_KEYS)
    assertKnownKeywords(call, GI_KEYS)
    const { node: modeNode, value: rawMode } = kwWithNode(call, 'mode')
    const mode = rawMode ?? GI_DEFAULTS.mode
    if (typeof mode !== 'string' || !SET_HAS.call(GI_MODE_SET, mode)) {
        throw sceneError(
            `Unknown gi mode '${formatValueSafely(mode)}'${expected(GI_MODE_SET)}`,
            located(modeNode, call)
        )
    }
    return {
        mode,
        intensity: bindableScalarKw(call, 'intensity', GI_DEFAULTS.intensity, SCENE_BINDING_RANGES.gi.intensity),
        radius: bindableScalarKw(call, 'radius', GI_DEFAULTS.radius, SCENE_BINDING_RANGES.gi.radius)
    }
}

function referenceName(ref, type, pattern) {
    const name = ownProperty(ref, 'name')
    return ownProperty(ref, 'type') === type && typeof name === 'string' && pattern.test(name) ? name : undefined
}

function surfaceInput(call, field) {
    const args = ownProperty(call, 'args')
    const argCount = Array.isArray(args) ? safeArrayLength(args) : 0
    const arg = argCount > 0 && Object.hasOwn(args, 0) ? args[0] : undefined
    const previous = ownProperty(arg, 'type') === 'Call' && ownProperty(arg, 'name') === 'previous'
    const inputs = previous ? ownProperty(arg, 'args') : undefined
    const inputCount = Array.isArray(inputs) ? safeArrayLength(inputs) : 0
    const ref = previous ? (inputCount === 1 && Object.hasOwn(inputs, 0) ? inputs[0] : undefined) : arg
    const name = referenceName(ref, 'OutputRef', /^o[0-7]$/)
    if (previous) {
        if (!activeEvalContext?.multiple) {
            throw sceneError('previous() requires multiple active scenes', arg)
        }
        const argKwargs = ownProperty(arg, 'kwargs')
        const hasArgKwargs = isPlainRecord(argKwargs) && Object.keys(argKwargs).length > 0
        if (!name || hasArgKwargs) {
            throw sceneError('previous() expects one output reference (o0..o7)', arg)
        }
    } else if (!name) {
        throw sceneError(`${call.name}() expects a surface reference (o0..o7)`, located(arg, call))
    }
    assertOnePositional(call, 'the surface reference', args, argCount)
    return previous ? { [field]: name, previousFrame: true } : { [field]: name }
}

function buildEnvironment(call) {
    const input = surfaceInput(call, 'surface')
    assertKnownKeywords(call, ENVIRONMENT_KEYS)
    return {
        ...input,
        intensity: bindableScalarKw(call, 'intensity', 1, { min: 0, rangeLabel: 'non-negative' })
    }
}

/**
 * Read volume()'s positional argument: one of the eight global volume atlases.
 * The lexer accepts any `vol<digits>`, so the index is range-checked here for
 * the same reason read3d() checks it — `vol9` names no allocated surface.
 */
function volumeReference(call) {
    const rawArgs = ownProperty(call, 'args')
    const args = Array.isArray(rawArgs) ? rawArgs : []
    const argLen = safeArrayLength(args)
    if (argLen > 1) {
        throw sceneError(
            'volume() takes one positional argument, the volume reference',
            located(Object.hasOwn(args, 1) ? args[1] : undefined, call)
        )
    }
    const arg = argLen > 0 && Object.hasOwn(args, 0) ? args[0] : undefined
    const name = referenceName(arg, 'VolRef', VOLUME_REF)
    if (!name) {
        throw sceneError('volume() expects a volume reference (vol0..vol7)', located(arg, call))
    }
    return name
}

/**
 * Read volume()'s `mode` keyword against the closed set of marching modes.
 *
 * Anchored at the keyword's VALUE (falling back to the call) for the same
 * reason every other volume diagnostic is: a value node without a `loc` would
 * otherwise report line 0 col 0. A non-string value is the same mistake as a
 * misspelled one and gets the same message — the set is what the author needs
 * to see, not the JavaScript type of what they wrote.
 */
function volumeMode(call) {
    const { node: modeNode, value } = kwWithNode(call, 'mode')
    if (value === undefined) return DEFAULT_VOLUME_MODE
    if (typeof value !== 'string' || !arrayContains(VOLUME_MODES, value)) {
        throw sceneError(
            `Unknown volume mode '${formatValueSafely(value)}' (expected: ${VOLUME_MODES_LIST})`,
            located(modeNode, call)
        )
    }
    return value
}

/**
 * Resolve an inline `.material(...)` link into a plain material record.
 */
function resolveMaterialSpec(materialCall) {
    const matArgs = ownProperty(materialCall, 'args')
    const isArr = Array.isArray(matArgs)
    const matArgLen = isArr ? safeArrayLength(matArgs) : 0
    const hasFirstArg = isArr && Object.hasOwn(matArgs, 0)
    if (isArr && matArgLen === 1 && !hasFirstArg) {
        assertOnePositional(materialCall, 'the material source', matArgs, matArgLen)
    }
    const firstArg = hasFirstArg ? matArgs[0] : undefined
    const spec = asCallChain(firstArg)
    if (!spec) {
        throw sceneError(
            'material() expects one material source (solid() or surface())',
            located(firstArg, materialCall)
        )
    }
    if (matArgLen !== 1) {
        assertOnePositional(materialCall, 'the material source', matArgs, matArgLen)
    }
    // material() has no keyword of its own: every value belongs to a term.
    const matKwargs = ownProperty(materialCall, 'kwargs')
    if (isPlainRecord(matKwargs)) {
        const keyword = Object.keys(matKwargs)[0]
        if (keyword !== undefined) {
            throw sceneError(
                `material() takes no keyword arguments; found '${keyword}'`,
                located(matKwargs[keyword], materialCall)
            )
        }
    }

    const material = {
        baseColor: [1, 1, 1],
        uvScale: [1, 1],
        uvOffset: [0, 0],
        pbr: { metallic: 0, roughness: 1 },
        emission: 0
    }
    let sourceSeen = null

    const specChain = [spec.head]
    for (let i = 0; i < spec.links.length; i++) {
        appendOwnArrayItem(specChain, spec.links[i])
    }
    for (let li = 0; li < specChain.length; li++) {
        const link = specChain[li]
        if (link.name === 'solid' || link.name === 'surface') {
            if (sourceSeen) {
                throw sceneError(
                    `A material takes one material source; found '${sourceSeen}' and '${link.name}'`,
                    link
                )
            }
            sourceSeen = link.name
            if (link.name === 'solid') {
                assertKeywordsOnly(link, SOLID_KEYS)
                assertKnownKeywords(link, SOLID_KEYS)
                material.baseColor = bindableVectorKw(link, 'color', material.baseColor, 3, {
                    nonNegative: true
                })
            } else {
                assertKnownKeywords(link, SURFACE_ALLOWED_KEYS)
                Object.assign(material, surfaceInput(link, 'albedoSurface'))
                material.baseColor = bindableVectorKw(link, 'tint', material.baseColor, 3, {
                    nonNegative: true
                })
                material.uvScale = bindableVectorKw(link, 'uvScale', material.uvScale, 2)
                material.uvOffset = bindableVectorKw(link, 'uvOffset', material.uvOffset, 2)
            }
        } else if (link.name === 'pbr') {
            assertKeywordsOnly(link, PBR_KEYS)
            assertKnownKeywords(link, PBR_KEYS)
            material.pbr.metallic = bindableScalarKw(link, 'metallic', material.pbr.metallic, {
                min: 0,
                max: 1
            })
            material.pbr.roughness = bindableScalarKw(link, 'roughness', material.pbr.roughness, {
                min: 0,
                max: 1
            })
        } else if (link.name === 'blend') {
            if (!sourceSeen) throw sceneError('blend() must follow solid() or surface()', link)
            if (Object.hasOwn(material, 'blend')) throw sceneError('A material accepts only one blend()', link)
            assertKeywordsOnly(link, BLEND_KEYS)
            assertKnownKeywords(link, BLEND_KEYS)
            const { node: modeNode, value: mode } = kwWithNode(link, 'mode')
            if (mode !== undefined && mode !== 'alpha' && mode !== 'add') {
                throw sceneError('blend() mode must be "alpha" or "add"', located(modeNode, link))
            }
            material.blend = {
                mode: mode ?? 'alpha',
                opacity: bindableScalarKw(link, 'opacity', 1, SCENE_BINDING_RANGES.material.opacity)
            }
        } else if (link.name === 'emit') {
            assertKeywordsOnly(link, EMIT_KEYS)
            assertKnownKeywords(link, EMIT_KEYS)
            material.emission = bindableScalarKw(link, 'strength', 1, {
                min: 0,
                rangeLabel: 'non-negative'
            })
        } else {
            throw sceneError(`Unknown material term '${link.name}'`, link)
        }
    }

    if (!sourceSeen) {
        throw sceneError(
            'material() expects one material source (solid() or surface())',
            spec.head
        )
    }

    return material
}

/**
 * Resolve an inline `.material(...)` link into a material record, interning it
 * under a generated key. Returns the key, or undefined when absent.
 */
function internMaterial(materialCall, materials) {
    const material = resolveMaterialSpec(materialCall)
    const key = `mat_${Object.keys(materials).length}`
    materials[key] = material
    return key
}

function buildTransform(call) {
    const transform = {}
    const readVector = (name) => {
        // `vec3(a, b, c)` is accepted beside `[a, b, c]`, with the same
        // components: numbers, or osc(), midi() and audio() under the scene's
        // own binding rule. Only a node's pos, rot and scale take it; every
        // other scene value still refuses a call.
        const node = keywordNode(call, name)
        const source = unwrapVecCall(node, 3)
        const value = litValue(source, call)
        if (value === undefined) return undefined
        if (!Array.isArray(value) || value.length !== 3) {
            throw sceneError(`${name} must contain exactly 3 values`, located(node, call))
        }
        for (let i = 0; i < 3; i++) {
            const component = Object.hasOwn(value, i) ? value[i] : undefined
            const number = typeof component === 'number' && Number.isFinite(component)
            if (!number && !isAnimationDescriptor(component)) {
                throw sceneError(
                    `${name} values must be finite numbers or osc(), midi() or audio()`,
                    located(node, call)
                )
            }
        }
        return value
    }
    const position = readVector('pos')
    const rotation = readVector('rot')
    const scale = readVector('scale')
    if (position !== undefined) transform.position = position
    if (rotation !== undefined) transform.rotation = rotation
    if (scale !== undefined) transform.scale = scale
    return transform
}

function buildReplicate(call) {
    replicateAllowedKeys ??= buildKeySet('id', 'copies', REPLICATE_VECTORS, 'curve', 'mode')
    assertKnownKeywords(call, replicateAllowedKeys)
    const { copies, curve, mode } = withForbidBinders('replicate() copies, curve, or mode', () => ({
        copies: kw(call, 'copies') ?? 1,
        curve: kw(call, 'curve') ?? 'linear',
        mode: kw(call, 'mode') ?? 'lerp'
    }))
    if (!Number.isInteger(copies) || copies < 1 || copies > MAX_INSTANCES_PER_SCENE) {
        throw sceneError(`replicate() copies must be a compile-time integer from 1 to ${MAX_INSTANCES_PER_SCENE}`, call)
    }
    if (typeof curve !== 'string' || !Object.hasOwn(REPLICATE_CURVES, curve)) {
        throw sceneError(`Unknown replicate() curve${expected(Object.keys(REPLICATE_CURVES))}`, call)
    }
    if (!arrayContains(REPLICATE_MODES, mode)) throw sceneError('replicate() mode must be "lerp" or "step"', call)
    const repArgs = ownProperty(call, 'args')
    if (!Array.isArray(repArgs) || safeArrayLength(repArgs) === 0) throw sceneError('replicate() requires a mesh, group, replicate or iterate child', call)
    const result = { copies, curve, mode }
    for (let i = 0; i < REPLICATE_VECTORS.length; i++) {
        const key = REPLICATE_VECTORS[i]
        const scale = key === 'scale'
        const rawNode = keywordNode(call, key)
        const maybeScalar = scale && rawNode !== undefined &&
            rawNode.type !== 'ArrayLiteral' &&
            !(rawNode.type === 'Call' && rawNode.name === 'vec3')
        if (maybeScalar) {
            const evaluated = litValue(rawNode, call)
            if ((typeof evaluated === 'number' && Number.isFinite(evaluated)) || isSceneSignal(evaluated)) {
                result[key] = [evaluated, evaluated, evaluated]
                continue
            }
        }
        result[key] = bindableVectorKw(call, key, scale ? [1, 1, 1] : [0, 0, 0], 3, { rawNode })
    }
    return result
}

function addPlacement(ir, call, parent) {
    const camera = call.name === 'camera'
    if (camera && ir.camera) throw sceneError('Only one camera() per scene is supported', call)
    const built = camera ? null : buildLight(call)
    const item = camera ? buildCamera(call) : built.light
    if (parent !== null) {
        for (let index = parent; index !== null; index = ir.nodes[index].parent) {
            if (someOwnArray(ir.nodes[index].transform.scale, s => typeof s === 'number' && Math.fround(s) === 0)) {
                throw sceneError('Singular camera or light parent transform', call)
            }
        }
        item.parent = parent
    }
    if (camera) {
        ir.camera = item
        return
    }
    if (item.shadow) {
        let shadowedCount = 0
        for (let i = 0; i < ir.lights.length; i++) {
            if (ir.lights[i].shadow) shadowedCount++
        }
        if (shadowedCount === MAX_SHADOWED_LIGHTS) {
            throw sceneError(
                `At most ${MAX_SHADOWED_LIGHTS} lights of a scene can cast shadows`,
                located(built.shadowNode, call)
            )
        }
    }
    appendOwnArrayItem(ir.lights, item)
}

function findForbiddenInPart(partDecl, partsMap, seen = new Set()) {
    if (!partDecl || typeof partDecl !== 'object' || SET_HAS.call(seen, partDecl)) return null
    SET_ADD.call(seen, partDecl)
    const walkSeen = new Set()
    const walkAst = (node) => {
        if (!node || typeof node !== 'object' || SET_HAS.call(walkSeen, node)) return null
        SET_ADD.call(walkSeen, node)
        if (Array.isArray(node)) {
            const len = safeArrayLength(node)
            for (let i = 0; i < len; i++) {
                if (!Object.hasOwn(node, i)) continue
                const hit = walkAst(node[i])
                if (hit) return hit
            }
            return null
        }
        const nodeType = ownProperty(node, 'type')
        if (nodeType === 'Use') {
            const target = ownProperty(node, 'target')
            const targetName = ownProperty(target, 'type') === 'Ident' ? ownProperty(target, 'name') : null
            if (targetName && partsMap != null && MAP_HAS.call(partsMap, targetName)) {
                return findForbiddenInPart(MAP_GET.call(partsMap, targetName), partsMap, seen)
            }
            return null
        }
        if (nodeType === 'Call') {
            const callName = ownProperty(node, 'name')
            if (SET_HAS.call(ITERATE_FORBIDDEN_CALLS, callName) || callName === 'reflector') {
                return node
            }
        }
        const values = Object.values(node)
        for (let i = 0; i < values.length; i++) {
            const hit = walkAst(values[i])
            if (hit) return hit
        }
        return null
    }
    return walkAst(partDecl.body)
}

function parseIterateHeader(head, links, scopeBinders) {
    if (links.length > 0) {
        const firstLink = links[0]
        if (firstLink.name === 'reflector') {
            throw sceneError('reflector() is not allowed inside replicate()/iterate()', located(firstLink, head))
        }
        throw sceneError(
            `Unknown link '${firstLink.name}()' on iterate(); iterate() takes no links`,
            located(firstLink, head)
        )
    }
    const duplicate = ownProperty(head, '_duplicateBinderKey')
    if (duplicate) {
        throw sceneError(
            `Cannot reassign iterate() binder '${duplicate.key}'`,
            duplicate
        )
    }
    const positional = ownProperty(head, '_positionalBeforeBinder')
    if (positional) {
        throw sceneError(
            'iterate() binder keyword must be the first argument (e.g. iterate(i: 4, ...))',
            located(positional, head)
        )
    }
    const rawKwargs = ownProperty(head, 'kwargs')
    const kwKeys = isPlainRecord(rawKwargs) ? Object.keys(rawKwargs) : []
    if (kwKeys.length === 0) {
        throw sceneError(
            'iterate() requires a binder keyword as its first argument (e.g. iterate(i: 4, ...))',
            head
        )
    }
    if (kwKeys.length > 1) {
        const extraKey = kwKeys[1]
        const extraVal = rawKwargs[extraKey]
        throw sceneError(
            `iterate() accepts only one binder keyword; unexpected keyword '${extraKey}'`,
            located(extraVal, head)
        )
    }
    const binderName = kwKeys[0]
    const countAst = rawKwargs[binderName]
    const countAnchor = located(countAst, head)
    if (SET_HAS.call(RESERVED_BINDER_NAMES, binderName)) {
        throw sceneError(`Invalid iterate() binder name '${binderName}'`, countAnchor)
    }
    if (SET_HAS.call(scopeBinders, binderName)) {
        throw sceneError(
            `Iterate binder '${binderName}' shadows outer binder '${binderName}'`,
            countAnchor
        )
    }
    const countVal = withForbidBinders('iterate() count', () => litValue(countAst, head))
    if (isAnimationDescriptor(countVal)) {
        throw sceneError(
            `iterate() count for binder '${binderName}' must be a compile-time integer between 1 and ${MAX_INSTANCES_PER_SCENE}`,
            countAnchor
        )
    }
    if (typeof countVal !== 'number' || !Number.isInteger(countVal) || countVal < 1 || countVal > MAX_INSTANCES_PER_SCENE) {
        throw sceneError(
            `iterate() count for binder '${binderName}' must be an integer between 1 and ${MAX_INSTANCES_PER_SCENE}`,
            countAnchor
        )
    }
    return { binderName, count: countVal }
}

function parseMeshHeader(head, { forbidBinders = false } = {}) {
    // mesh() takes exactly one positional, the type. Anything after it was
    // read past and ignored, so `mesh("box", "sphere")` compiled clean;
    // with none at all the type read as undefined and the author was told
    // "Unknown mesh type 'undefined'", naming a type they never wrote
    // instead of the argument they left out.
    const args = ownProperty(head, 'args')
    const meshArgs = Array.isArray(args) ? args : []
    if (safeArrayLength(meshArgs) !== 1 || !Object.hasOwn(meshArgs, 0)) {
        throw sceneError(
            'mesh() takes one positional argument, the mesh type',
            located(Object.hasOwn(meshArgs, 1) ? meshArgs[1] : undefined, head)
        )
    }
    const firstArg = meshArgs[0]
    const loaded = ownProperty(firstArg, 'type') === 'MeshRef'
    const meshType = loaded
        ? 'loaded'
        : (forbidBinders ? withForbidBinders('mesh() type', () => litValue(firstArg, head)) : litValue(firstArg, head))
    const meshRef = loaded ? referenceName(firstArg, 'MeshRef', /^mesh[0-7]$/) : undefined
    if (loaded) {
        if (!meshRef) {
            throw sceneError('Expected a mesh reference (mesh0..mesh7)', located(firstArg, head))
        }
    } else if (!SET_HAS.call(MESH_TYPES, meshType)) {
        throw sceneError(
            `Unknown mesh type '${formatValueSafely(meshType)}'${expected(MESH_TYPES)}`,
            located(firstArg, head)
        )
    }
    const meshParams = { ...GEOMETRY_DEFAULTS[meshType] }
    const shapeKeys = loaded ? EMPTY_KEY_SET : MESH_PARAM_KEYS[meshType]
    const rawMeshKwargs = ownProperty(head, 'kwargs')
    let heightNode
    if (isPlainRecord(rawMeshKwargs)) {
        const meshKeys = Object.keys(rawMeshKwargs)
        for (let i = 0; i < meshKeys.length; i++) {
            const key = meshKeys[i]
            if (!Object.prototype.propertyIsEnumerable.call(rawMeshKwargs, key)) continue
            if (SET_HAS.call(TRANSFORM_KEYS, key)) continue
            const val = rawMeshKwargs[key]
            if (key === 'height') heightNode = val
            const anchor = located(val, head)
            if (!SET_HAS.call(shapeKeys, key)) {
                throw sceneError(
                    `Unknown keyword '${key}' for mesh(${loaded ? meshRef : JSON.stringify(meshType)})` +
                    expected(buildKeySet(TRANSFORM_KEYS, shapeKeys)),
                    anchor
                )
            }
            const paramVal = forbidBinders
                ? withForbidBinders(`mesh() geometry parameter '${key}'`, () => litValue(val, head))
                : litValue(val, head)
            meshParams[key] = validateMeshParam(key, paramVal, anchor)
        }
    }
    if (meshType === 'capsule' && meshParams.height < 2 * meshParams.radius) {
        throw sceneError('capsule height must be at least twice its radius', located(heightNode, head))
    }
    return { meshType, meshParams, ...(meshRef !== undefined && { meshRef }) }
}

const QUAD_KEYS = buildKeySet(TRANSFORM_KEYS, 'width', 'height')
const LINE_KEYS = buildKeySet(TRANSFORM_KEYS, 'width', 'points', 'closed')
const RIBBON_KEYS = buildKeySet(LINE_KEYS, 'widths', 'twist')
const WIRE_KEYS = buildKeySet('width')

function nonSolidDimension(value, key, anchor) {
    const number = validateMeshParam(key, value, anchor)
    if (!Number.isFinite(Math.fround(number))) throw sceneError(`${key} must fit a finite float`, anchor)
    return number
}

function parseNonSolid(head) {
    const quad = head.name === 'billboard' || head.name === 'sprite'
    const keys = quad ? QUAD_KEYS : head.name === 'line' ? LINE_KEYS : RIBBON_KEYS
    assertKeywordsOnly(head, keys)
    assertKnownKeywords(head, keys)
    const dimension = key => {
        const { node, value } = kwWithNode(head, key)
        return nonSolidDimension(value ?? 1, key, located(node, head))
    }
    const width = dimension('width')
    if (quad) return { width, height: dimension('height') }

    const { node: pointsNode, value: points } = kwWithNode(head, 'points')
    const pointsAnchor = located(pointsNode, head)
    const pointElements = ownProperty(pointsNode, 'elements')
    if (!Array.isArray(points) || points.length < 2) throw sceneError(`${head.name}() requires at least two points`, pointsAnchor)
    const pointCount = safeArrayLength(points)
    if (pointCount < 2) throw sceneError(`${head.name}() requires at least two points`, pointsAnchor)
    for (let i = 0; i < pointCount; i++) {
        const point = Object.hasOwn(points, i) ? points[i] : undefined
        if (!Array.isArray(point) || point.length !== 3 ||
            !Object.hasOwn(point, 0) || typeof point[0] !== 'number' || !Number.isFinite(Math.fround(point[0])) ||
            !Object.hasOwn(point, 1) || typeof point[1] !== 'number' || !Number.isFinite(Math.fround(point[1])) ||
            !Object.hasOwn(point, 2) || typeof point[2] !== 'number' || !Number.isFinite(Math.fround(point[2]))) {
            const elemAnchor = Array.isArray(pointElements) && Object.hasOwn(pointElements, i) ? pointElements[i] : undefined
            throw sceneError('Each point must be a finite [x, y, z] triple', located(elemAnchor, pointsAnchor))
        }
    }
    const p0x = Math.fround(points[0][0])
    const p0y = Math.fround(points[0][1])
    const p0z = Math.fround(points[0][2])
    let hasDistinct = false
    for (let i = 1; i < pointCount; i++) {
        const p = points[i]
        if (Math.fround(p[0]) !== p0x || Math.fround(p[1]) !== p0y || Math.fround(p[2]) !== p0z) {
            hasDistinct = true
            break
        }
    }
    if (!hasDistinct) {
        throw sceneError('A path needs distinct points', pointsAnchor)
    }
    const { node: closedNode, value: rawClosed } = kwWithNode(head, 'closed')
    const closed = rawClosed ?? false
    if (typeof closed !== 'boolean') throw sceneError('closed must be true or false', located(closedNode, head))
    const params = { points, width, closed }
    if (head.name === 'ribbon') {
        const { node: widthsNode, value: widths } = kwWithNode(head, 'widths')
        const widthsAnchor = located(widthsNode, head)
        const widthElements = ownProperty(widthsNode, 'elements')
        if (widths !== undefined) {
            if (!Array.isArray(widths) || safeArrayLength(widths) !== pointCount) {
                throw sceneError('widths must have one value per point', widthsAnchor)
            }
            const parsedWidths = []
            for (let i = 0; i < pointCount; i++) {
                const v = Object.hasOwn(widths, i) ? widths[i] : undefined
                const elemAnchor = Array.isArray(widthElements) && Object.hasOwn(widthElements, i) ? widthElements[i] : undefined
                appendOwnArrayItem(parsedWidths, nonSolidDimension(v, 'width', located(elemAnchor, widthsAnchor)))
            }
            params.widths = parsedWidths
        }
        const { node: twistNode, value: rawTwist } = kwWithNode(head, 'twist')
        const twist = rawTwist ?? 0
        if (!Number.isFinite(twist)) throw sceneError('twist must be a finite angle in degrees', located(twistNode, head))
        params.twist = degToRad(twist)
    }
    return params
}

function buildDeform(call) {
    const { node: modeNode, value: mode } = kwWithNode(call, 'mode')
    if (typeof mode !== 'string' || !Object.hasOwn(DEFORM_MODES, mode)) {
        throw sceneError(`Unknown deform() mode${expected(Object.keys(DEFORM_MODES))}`, located(modeNode, call))
    }
    const modeParams = DEFORM_MODES[mode]
    const allowed = buildKeySet('mode', 'strength', modeParams)
    assertKeywordsOnly(call, allowed)
    assertKnownKeywords(call, allowed)
    const deform = { mode }
    const paramNames = ['strength']
    for (let i = 0; i < modeParams.length; i++) {
        appendOwnArrayItem(paramNames, modeParams[i])
    }
    for (let i = 0; i < paramNames.length; i++) {
        const name = paramNames[i]
        const arg = keywordNode(call, name)
        const anchor = located(arg, call)
        if (name === 'heightMap') {
            const surface = referenceName(arg, 'OutputRef', /^o[0-7]$/)
            if (!surface) {
                throw sceneError('deform() heightMap expects a surface reference (o0..o7)', anchor)
            }
            deform.heightMap = surface
            continue
        }
        const value = arg === undefined && name !== 'strength' ? (name === 'frequency' ? 1 : 0) : litValue(arg, call)
        if (name === 'seed' && (!Number.isInteger(value) || value < 0 || value > 0xffffffff)) {
            throw sceneError('deform() noise seed must be an unsigned 32-bit integer', anchor)
        }
        if (typeof value !== 'number' || !Number.isFinite(Math.fround(value))) {
            throw sceneError(`deform() ${name} requires a finite constant`, anchor)
        }
        deform[name] = value
    }
    return deform
}

const ECHO_KEYS = buildKeySet(['copies', 'step', 'span', 'boundary', 'order', 'curve', 'opacity', 'scale', 'id'])

function buildEcho(call) {
    assertKnownKeywords(call, ECHO_KEYS)
    const echoArgs = ownProperty(call, 'args')
    if (!Array.isArray(echoArgs) || safeArrayLength(echoArgs) === 0) throw sceneError('echo() requires a mesh or group template', call)
    const settings = {}
    const echoKwargs = ownProperty(call, 'kwargs')
    if (isPlainRecord(echoKwargs)) {
        SET_FOR_EACH.call(ECHO_KEYS, key => {
            if (key !== 'id' && Object.prototype.propertyIsEnumerable.call(echoKwargs, key)) {
                settings[key] = litValue(echoKwargs[key], call)
            }
        })
    }
    try {
        echoParameters(settings)
        const { copies = 1, ...options } = settings
        return { copies, options }
    } catch (error) {
        throw sceneError(error.message, call)
    }
}

function externalBinding(value, seen = new Set()) {
    if (!value || typeof value !== 'object' || SET_HAS.call(seen, value)) return false
    SET_ADD.call(seen, value)
    if (isSceneSignal(value) && value.op === 'stateful') {
        throw sceneError('echo() cannot seek a stateful signal', value)
    }
    if (value.type === 'Midi' || value.type === 'Audio') return true
    return someOwnArray(Object.values(value), item => externalBinding(item, seen))
}

const SCATTER_KEYS = [
    'layout', 'count', 'id', 'seed', 'rotationSeed', 'appearanceSeed',
    'center', 'scale', 'rotation', 'scaleVariation', 'rotationVariation'
]

const WEIGHT_KEYS = ['source', 'channel', 'threshold', 'curve', 'power', 'extent', 'offset', 'jitter', 'normalOffset']
const SOURCE_LAYOUTS = {
    mask: WEIGHT_KEYS,
    height: concatOwnArrays(WEIGHT_KEYS, 'heightScale'),
    volume: WEIGHT_KEYS,
    points: ['source', 'space', 'extent', 'pivot', 'boundary']
}
const SCATTER_LAYOUT_LIST = joinOwnArray(concatOwnArrays(Object.keys(SCATTER_LAYOUTS), Object.keys(SOURCE_LAYOUTS)), ', ')

function buildScatter(call) {
    const { node: layoutNode, value: rawLayout } = kwWithNode(call, 'layout')
    const layout = rawLayout ?? 'grid'
    const dynamic = typeof layout === 'string' && Object.hasOwn(SOURCE_LAYOUTS, layout)
    if (!dynamic && (typeof layout !== 'string' || !Object.hasOwn(SCATTER_LAYOUTS, layout))) {
        throw sceneError(`Unknown scatter() layout (expected: ${SCATTER_LAYOUT_LIST})`, located(layoutNode, call))
    }
    const common = dynamic ? filterOwnArray(SCATTER_KEYS, k => k !== 'center' && (layout !== 'points' || k !== 'rotation')) : SCATTER_KEYS
    assertKnownKeywords(call, buildKeySet(common, dynamic ? SOURCE_LAYOUTS[layout] : SCATTER_LAYOUTS[layout].keys))
    let source
    if (dynamic) {
        const ref = keywordNode(call, 'source')
        const refType = layout === 'volume' ? 'VolRef' : layout === 'points' ? 'XyzRef' : 'OutputRef'
        const pattern = layout === 'volume' ? VOLUME_REF : layout === 'points' ? /^xyz[0-7]$/ : /^o[0-7]$/
        const names = layout === 'volume' ? 'vol0..vol7' : layout === 'points' ? 'xyz0..xyz7' : 'o0..o7'
        source = referenceName(ref, refType, pattern)
        if (!source) {
            throw sceneError(`scatter() ${layout} requires source: ${names}`, located(ref, call))
        }
    }
    const { node: countNode, value: rawCount } = kwWithNode(call, 'count')
    const count = rawCount ?? 1
    if (!Number.isInteger(count) || count < 1 || count > MAX_INSTANCES_PER_SCENE) {
        throw sceneError(`scatter() count must be an integer from 1 to ${MAX_INSTANCES_PER_SCENE}`, located(countNode, call))
    }
    const scatterArgs = ownProperty(call, 'args')
    if (!Array.isArray(scatterArgs) || safeArrayLength(scatterArgs) === 0) throw sceneError('scatter() requires a mesh or group template', call)
    const options = { seed: activeEvalContext.programSeed, occurrence: activeEvalContext.scatterOrdinal++ }
    const scatterKwargs = ownProperty(call, 'kwargs')
    let pointsNode
    if (isPlainRecord(scatterKwargs)) {
        const scatterKeys = Object.keys(scatterKwargs)
        for (let i = 0; i < scatterKeys.length; i++) {
            const key = scatterKeys[i]
            if (!Object.prototype.propertyIsEnumerable.call(scatterKwargs, key)) continue
            if (key === 'id' || key === 'layout' || key === 'count' || key === 'source') continue
            const rawNode = scatterKwargs[key]
            if (key === 'points') pointsNode = rawNode
            const value = litValue(rawNode, call)
            const anchor = located(rawNode, call)
            if (SET_HAS.call(SEED_KEYS, key) &&
                (!Number.isInteger(value) || value < 0 || value > 0xffffffff)) {
                throw sceneError(`scatter() ${key} must be an unsigned 32-bit integer`, anchor)
            }
            if (key === 'closed' && typeof value !== 'boolean') throw sceneError('scatter() closed must be boolean', anchor)
            if (key === 'cells' && !Array.isArray(value)) throw sceneError('scatter() cells must be an XYZ vector', anchor)
            if (key === 'phase' || key === 'sweep') {
                if (!Number.isFinite(value)) throw sceneError(`scatter() ${key} must be a finite angle`, anchor)
                options[key] = degToRad(value)
            } else {
                options[key] = value
            }
        }
    }
    if (layout === 'path' && (!Array.isArray(options.points) || options.points.length < 2)) {
        throw sceneError('scatter() path requires at least two points', located(pointsNode, call))
    }
    return dynamic ? { layout, count, options, source } : { layout, count, options }
}

/**
 * Flatten a scene child into the node array,
 * returning its index. Nodes are pushed before recursing so parent indices
 * stay stable.
 */
function walkNode(
    child,
    parentIndex,
    ir,
    inheritedMaterial = undefined,
    reflectorState = { seen: false },
    parentCall = null,
    replicationDepth = 0,
    scopeBinders = EMPTY_SET,
    partsMap = null,
    inScatter = false,
    echo = null,
    preResolved = null
) {
    const { nodes, materials } = ir
    const container = echo ? 'echo()' : inScatter ? 'scatter()' : 'replicate()/iterate()'
    if (replicationDepth > 0 && child?.type === 'Use') {
        const targetName = child.target?.type === 'Ident' ? child.target.name : null
        const partDecl = targetName && partsMap != null ? MAP_GET.call(partsMap, targetName) : null
        const forbidden = findForbiddenInPart(partDecl, partsMap)
        if (forbidden) {
            throw sceneError(
                `${forbidden.name}() is not allowed inside ${container} (expanded via part '${targetName}')`,
                located(forbidden, child)
            )
        }
        throw sceneError(
            `use() is not allowed inside ${container}; ${container} ${COPY_EXPECTED}`,
            located(child, parentCall)
        )
    }
    const resolved = preResolved ?? asCallChain(child)
    // A positional that is not a call chain names no node at all. Returning
    // null dropped it in silence, so `group("oops", mesh("box"))` compiled
    // clean and rendered only the box.
    if (!resolved) {
        throw sceneError(
            `Unknown group() child '${describePositional(child)}'; ` +
            `group() accepts only ${NODE_CHILDREN_EXPECTED} children`,
            located(child, parentCall)
        )
    }

    const { head, links } = resolved
    if (replicationDepth > 0) {
        if (echo && (head.name === 'echo' || head.name === 'volume')) {
            throw sceneError(head.name + '() is not allowed inside echo()', head)
        }
        if (head.name === 'volume') {
            throw sceneError(inScatter ? 'scatter() does not support volume()' : 'replicate()/iterate() does not support volume() in Phase 1', head)
        }
        if (!SET_HAS.call(COPY_CHILDREN, head.name)) {
            const detail = SET_HAS.call(ITERATE_FORBIDDEN_CALLS, head.name)
                ? `${head.name}() is not allowed inside ${container}; ${container} ${COPY_EXPECTED}`
                : `${container} ${COPY_EXPECTED}`
            throw sceneError(detail, head)
        }
    }
    if (isInstanceContainer(head.name) && ++replicationDepth > MAX_INSTANCE_NESTING_DEPTH) {
        throw sceneError(
            `Instancing nesting depth ${replicationDepth} exceeds the maximum of ${MAX_INSTANCE_NESTING_DEPTH}`,
            head
        )
    }
    if (head.name === 'camera' || head.name === 'light') {
        if (links.length) throw sceneError(`${head.name}() takes no links`, located(links[0], head))
        addPlacement(ir, head, parentIndex)
        return null
    }
    if (SCENE_CALL_KINDS[head.name] !== 'node') {
        const placement = SET_HAS.call(SCENE_LEVEL_ONLY, head.name)
            ? `; ${head.name}() belongs at scene() level`
            : ''
        throw sceneError(
            `Unknown group() child '${head.name}()'; ` +
            `group() accepts only ${NODE_CHILDREN_EXPECTED} children${placement}`,
            head
        )
    }

    // group() takes only placement keywords; its positionals are its children.
    // Unchecked, a mistyped keyword was dropped in silence and the group
    // rendered at the origin with nothing reporting why.
    if (head.name === 'group') assertKnownKeywords(head, TRANSFORM_KEYS)

    let iterSpec = null
    if (head.name === 'iterate') {
        iterSpec = parseIterateHeader(head, links, scopeBinders)
    }

    // Catch misplaced transforms. Previously, `mesh("sphere")
    // .pos([0, 0, -4])` compiled clean and left the mesh at the origin.
    for (let li = 0; li < links.length; li++) {
        const link = links[li]
        if (!SET_HAS.call(NODE_LINKS, link.name)) {
            throw sceneError(
                `Unknown link '${link.name}()' on ${head.name}(); ` +
                `a scene node accepts .material(), .reflector(), .wireframe() or .deform()`,
                located(link, head)
            )
        }
    }

    const materialLinks = filterOwnArray(links, link => link.name === 'material')
    if (materialLinks.length > 1) {
        throw sceneError('A node accepts only one material()', materialLinks[1])
    }
    const ownMaterial = materialLinks.length > 0
        ? internMaterial(materialLinks[0], materials)
        : undefined
    const material = ownMaterial ?? inheritedMaterial
    const reflectorLinks = filterOwnArray(links, link => link.name === 'reflector')
    if (material && materials[material].blend && (head.name === 'volume' || reflectorLinks.length)) {
        throw sceneError('blend() requires a mesh without a reflector()', reflectorLinks[0] ?? head)
    }
    if (reflectorLinks.length > 0 && replicationDepth > 0) {
        throw sceneError(`reflector() is not allowed inside ${head.name === 'scatter' ? 'scatter()' : container}`, located(reflectorLinks[0], head))
    }
    if (reflectorLinks.length > 1 || (reflectorLinks.length === 1 && reflectorState.seen)) {
        throw sceneError('Only one reflector() is supported per scene', reflectorLinks[reflectorLinks.length - 1])
    }

    const isContainer = isInstanceContainer(head.name)
    const node = {
        id: head.name === 'iterate' ? undefined : nodeId(head),
        type: SET_HAS.call(NON_SOLID_NODES, head.name) ? 'mesh' : head.name,
        transform: isContainer ? {} : buildTransform(head),
        children: [],
        parent: parentIndex
    }

    if (head.name === 'replicate') Object.assign(node, buildReplicate(head))
    if (head.name === 'echo') {
        Object.assign(node, withForbidBinders('echo() settings', () => buildEcho(head)))
        echo = node
    }
    if (head.name === 'scatter') {
        Object.assign(node, withForbidBinders('scatter() layout', () => buildScatter(head)))
        Object.defineProperty(node, 'scatterLoc', { __proto__: null, value: locOf(head) })
    }
    if (head.name === 'iterate') {
        node.binder = iterSpec.binderName
        node.count = iterSpec.count
    }
    if (head.name === 'mesh') {
        const meshHeader = parseMeshHeader(head, { forbidBinders: SET_SIZE.call(scopeBinders) > 0 })
        node.meshType = meshHeader.meshType
        node.meshParams = meshHeader.meshParams
        if (meshHeader.meshRef !== undefined) node.meshRef = meshHeader.meshRef
    } else if (SET_HAS.call(NON_SOLID_NODES, head.name)) {
        node.meshType = head.name
        node.meshParams = withForbidBinders(`${head.name}() geometry`, () => parseNonSolid(head))
    }
    const deformation = filterOwnArray(links, link => link.name === 'deform')
    if (deformation.length) {
        if (deformation.length > 1) throw sceneError('A mesh accepts only one deform()', deformation[1])
        if (head.name !== 'mesh' || reflectorLinks.length) {
            throw sceneError('deform() requires a mesh without a reflector()', deformation[0])
        }
        node.deform = withForbidBinders('deform()', () => buildDeform(deformation[0]))
    }
    const wire = filterOwnArray(links, link => link.name === 'wireframe')
    if (wire.length) {
        if (wire.length > 1) throw sceneError('A mesh accepts only one wireframe()', wire[1])
        const link = wire[0]
        if (head.name !== 'mesh' || reflectorLinks.length) {
            throw sceneError('wireframe() requires a mesh without a reflector()', link)
        }
        assertKeywordsOnly(link, WIRE_KEYS)
        assertKnownKeywords(link, WIRE_KEYS)
        const { node: wireWidthNode, value: wireWidth } = kwWithNode(link, 'width')
        node.meshParams.wireframe = nonSolidDimension(wireWidth ?? 1, 'width', located(wireWidthNode, link))
    }
    if (head.name === 'volume') {
        assertKnownKeywords(head, VOLUME_KEYS)
        node.surface = volumeReference(head)
        node.threshold = bindableScalarKw(head, 'threshold', 0.5, { min: 0, max: 1 })
        node.mode = volumeMode(head)
        // A raymarched isosurface has no UVs, so surface() has nothing to map
        // onto it. Rejecting here beats binding an albedo texture the volume
        // pass would silently ignore. An inherited material is rejected too,
        // and reported at the volume rather than at the group that declares it.
        if (material !== undefined && materials[material].albedoSurface !== undefined) {
            throw sceneError(
                'volume() cannot take a surface() material; an isosurface has no UVs',
                ownMaterial !== undefined ? materialLinks[0] : head
            )
        }
    }
    if (reflectorLinks.length === 1) {
        const reflector = reflectorLinks[0]
        const reflectorArgs = ownProperty(reflector, 'args')
        const reflectorKwargs = ownProperty(reflector, 'kwargs')
        if ((Array.isArray(reflectorArgs) && safeArrayLength(reflectorArgs) > 0) ||
            (isPlainRecord(reflectorKwargs) && Object.keys(reflectorKwargs).length > 0)) {
            throw sceneError('reflector() takes no arguments', reflector)
        }
        // Two distinct rejections. A volume or a group is not "not a plane" —
        // it is a node kind planar reflection does not apply to at all, and
        // naming the plane constraint there sent authors hunting for a mesh
        // keyword that was never the problem.
        if (head.name !== 'mesh') {
            throw sceneError(
                `reflector() is not supported on ${head.name}() nodes; ` +
                `planar reflection applies to a plane mesh`,
                located(reflector, head)
            )
        }
        if (node.meshType !== 'plane') {
            throw sceneError('reflector() requires a plane mesh', located(reflector, head))
        }
        node.planarReflection = true
        reflectorState.seen = true
    }
    if (material !== undefined) node.material = material
    if (echo) {
        const mat = material === undefined ? null : materials[material]
        if (externalBinding(node) || externalBinding(mat)) {
            throw sceneError('echo() requires deterministic bindings without audio() or midi()', head)
        }
        if (node.type === 'mesh' && someOwnArray(echo.options.opacity, v => v !== 1) && !mat?.blend) {
            throw sceneError('echo() opacity decay requires a blend() material', head)
        }
    }

    const index = nodes.length
    appendOwnArrayItem(nodes, node)

    if (head.name === 'group' || isContainer) {
        const childBinders = head.name === 'iterate'
            ? buildKeySet(scopeBinders, iterSpec.binderName)
            : scopeBinders
        const prevScopeBinders = activeEvalContext?.scopeBinders
        if (activeEvalContext) activeEvalContext.scopeBinders = childBinders
        try {
            const rawGroupArgs = ownProperty(head, 'args')
            const groupArgs = Array.isArray(rawGroupArgs) ? rawGroupArgs : []
            const groupArgCount = safeArrayLength(groupArgs)
            for (let i = 0; i < groupArgCount; i++) {
                if (!Object.hasOwn(groupArgs, i)) continue
                const grandchild = groupArgs[i]
                const childIndex = walkNode(
                    grandchild,
                    index,
                    ir,
                    material,
                    reflectorState,
                    head,
                    replicationDepth,
                    childBinders,
                    partsMap,
                    inScatter || head.name === 'scatter',
                    echo
                )
                if (childIndex !== null) appendOwnArrayItem(node.children, childIndex)
            }
        } finally {
            if (activeEvalContext) activeEvalContext.scopeBinders = prevScopeBinders
        }
    }

    return index
}

const SCENE_CHILDREN = concatOwnArrays(['camera', 'light', 'environment', 'fog', 'gi', 'mesh', 'volume', 'group', 'replicate', 'iterate'], NON_SOLID_NODES, ['scatter', 'echo'])
const SCENE_CHILDREN_LIST = joinOwnArray(SCENE_CHILDREN, ', ')

function buildPartsMap(compilationResult) {
    const partsMap = new Map()
    const rawParts = ownProperty(compilationResult, 'parts')
    if (!Array.isArray(rawParts)) return partsMap
    const partCount = safeArrayLength(rawParts)
    for (let i = 0; i < partCount; i++) {
        if (!Object.hasOwn(rawParts, i)) continue
        const p = rawParts[i]
        const name = ownProperty(p, 'name')
        if (typeof name === 'string') {
            MAP_SET.call(partsMap, name, p)
        }
    }
    return partsMap
}

function resolveDiagnosticsSink(compilationResult, options) {
    const opts = isPlainRecord(options) ? options : {}
    const customSink = ownProperty(opts, 'diagnostics')
    if (Array.isArray(customSink)) return customSink
    if (ownProperty(opts, 'emitDiagnostics') === false) return null
    const resultDiagnostics = ownProperty(compilationResult, 'diagnostics')
    return Array.isArray(resultDiagnostics) ? resultDiagnostics : null
}

function compileSceneStepCore(step, compilationResult, partsMap, multiple = false) {
    if (!isPlainRecord(step) || !Object.hasOwn(step, 'op') || step.op !== '_scene.scene') {
        throw sceneError('scene() step is missing its AST', null)
    }
    const stepArgs = ownProperty(step, 'args')
    const sceneAst = ownProperty(stepArgs, '_ast')
    if (!isPlainRecord(sceneAst)) {
        throw sceneError('scene() step is missing its AST', null)
    }
    const visited = new Set()
    function checkLiteralLimit(node) {
        if (!node || typeof node !== 'object' || ArrayBuffer.isView(node)) return
        if (SET_HAS.call(visited, node)) {
            throw sceneError('Cyclic AST node encountered in scene()', node)
        }
        SET_ADD.call(visited, node)
        try {
            const nodeType = ownProperty(node, 'type')
            const limitLoc = ownProperty(node, '_sceneLiteralLimit')
            if ((nodeType === 'ArrayLiteral' || nodeType === 'Object') && limitLoc) {
                throw sceneError(
                    'Array too large for scene(): the lets it names hold more than 4096 nodes',
                    { loc: limitLoc }
                )
            }
            if (Array.isArray(node)) {
                const len = safeArrayLength(node)
                for (let i = 0; i < len; i++) {
                    if (Object.hasOwn(node, i)) checkLiteralLimit(node[i])
                }
            } else {
                const values = Object.values(node)
                for (let i = 0; i < values.length; i++) checkLiteralLimit(values[i])
            }
        } finally {
            SET_DELETE.call(visited, node)
        }
    }
    checkLiteralLimit(sceneAst)

    const evalCtx = {
        multiple,
        scatterOrdinal: 0,
        programSeed: ownProperty(compilationResult, 'seed') ?? 0,
        declaredBinders: collectDeclaredBinders(sceneAst),
        scopeBinders: EMPTY_SET,
        forbidBindersReason: null
    }
    const sceneDiagnostics = []

    const ir = withEvalContext(evalCtx, () => {
        const settings = {}
        const kwargs = ownProperty(sceneAst, 'kwargs')
        const sceneKwargs = isPlainRecord(kwargs) ? kwargs : null
        const sceneKwargNodes = Object.create(null)
        if (sceneKwargs) {
            const sceneKeys = Object.keys(sceneKwargs)
            for (let i = 0; i < sceneKeys.length; i++) {
                const key = sceneKeys[i]
                if (!Object.prototype.propertyIsEnumerable.call(sceneKwargs, key)) continue
                const val = sceneKwargs[key]
                sceneKwargNodes[key] = val
                if (!SET_HAS.call(SCENE_SETTING_KEYS, key)) {
                    throw sceneError(
                        `Unknown keyword '${key}' for scene()${expected(SCENE_SETTING_KEYS)}`,
                        located(val, sceneAst)
                    )
                }
                const spec = SCENE_SETTING_SPEC[key]
                if (!spec) {
                    // The two probe settings, checked against each other below.
                    settings[key] = litValue(val, sceneAst)
                } else if (spec.kind === 'vec3') {
                    settings[key] = bindableVectorKw(sceneAst, key, spec.fallback, 3, { nonNegative: true, rawNode: val })
                } else {
                    settings[key] = bindableScalarKw(sceneAst, key, spec.fallback, {
                        min: spec.min,
                        rangeLabel: spec.rangeLabel,
                        rawNode: val
                    })
                }
            }
        }
        const reflectionProbe = settings.reflectionProbe
        const reflectionProbeNode = located(sceneKwargNodes.reflectionProbe, sceneAst)
        if (reflectionProbe !== undefined) {
            let validProbe = Array.isArray(reflectionProbe) && reflectionProbe.length === 3
            if (validProbe) {
                for (let i = 0; i < 3; i++) {
                    if (!Object.hasOwn(reflectionProbe, i)) {
                        validProbe = false
                        break
                    }
                    const comp = reflectionProbe[i]
                    if (typeof comp !== 'number' || !Number.isFinite(comp)) {
                        validProbe = false
                        break
                    }
                }
            }
            if (!validProbe) {
                throw sceneError('reflectionProbe must be a finite vec3', reflectionProbeNode)
            }
        }
        if (settings.reflectionProbeSize !== undefined) {
            if (reflectionProbe === undefined) {
                throw sceneError(
                    'reflectionProbeSize requires reflectionProbe',
                    located(sceneKwargNodes.reflectionProbeSize, sceneAst)
                )
            }
            const size = settings.reflectionProbeSize
            if (!Number.isInteger(size) || size < 16 || size > 512) {
                throw sceneError(
                    'reflectionProbeSize must be an integer between 16 and 512',
                    located(sceneKwargNodes.reflectionProbeSize, sceneAst)
                )
            }
        }

        const ir = {
            camera: null,
            lights: [],
            settings,
            materials: {},
            nodes: [],
            environment: null,
            fog: null
        }
        const reflectorState = { seen: false }
        let giCall = null

        const args = ownProperty(sceneAst, 'args')
        const sceneArgs = Array.isArray(args) ? args : []
        const sceneArgCount = safeArrayLength(sceneArgs)
        for (let argIdx = 0; argIdx < sceneArgCount; argIdx++) {
            if (!Object.hasOwn(sceneArgs, argIdx)) continue
            const child = sceneArgs[argIdx]
            const resolved = asCallChain(child)
            // Children are calls; settings are keywords. A bare positional is
            // neither — most often a setting whose name the author left off — and
            // skipping it dropped `scene(0.15, camera())` in silence.
            if (!resolved) {
                throw sceneError(
                    `Unknown scene child '${describePositional(child)}'; ` +
                    `scene() takes node chains as positional arguments ` +
                    `(${SCENE_CHILDREN_LIST}) and settings as keyword arguments`,
                    located(child, sceneAst)
                )
            }

            // camera(), light() and environment() take no link. One written
            // there was dropped with its arguments, so
            // `light(type: "point").emit(strength: 5)` compiled clean.
            if (SET_HAS.call(LEAF_CALLS, resolved.head.name) && resolved.links.length > 0) {
                const link = resolved.links[0]
                throw sceneError(
                    `Unknown link '${link.name}()' on ${resolved.head.name}(); ` +
                    `${resolved.head.name}() takes no links`,
                    located(link, resolved.head)
                )
            }

            switch (resolved.head.name) {
                case 'camera':
                case 'light':
                    addPlacement(ir, resolved.head, null)
                    break
                case 'environment':
                    // A scene lights from one environment map. A second call used
                    // to replace the first in silence, so the surface the author
                    // could see in the frame was not the one they had wired last.
                    if (ir.environment) {
                        throw sceneError(
                            'Only one environment() per scene is supported',
                            resolved.head
                        )
                    }
                    ir.environment = buildEnvironment(resolved.head)
                    break
                case 'fog':
                    if (ir.fog) {
                        throw sceneError(
                            'Only one fog() per scene is supported',
                            resolved.head
                        )
                    }
                    ir.fog = buildFog(resolved.head)
                    break
                case 'gi':
                    if (ir.gi) {
                        throw sceneError(
                            'Only one gi() per scene is supported',
                            resolved.head
                        )
                    }
                    ir.gi = buildGi(resolved.head)
                    giCall = resolved.head
                    break
                case 'billboard':
                case 'sprite':
                case 'line':
                case 'ribbon':
                case 'mesh':
                case 'volume':
                case 'group':
                case 'echo':
                case 'scatter':
                case 'replicate':
                case 'iterate':
                    walkNode(child, null, ir, undefined, reflectorState, sceneAst, 0, EMPTY_SET, partsMap, false, null, resolved)
                    break
                default:
                    throw sceneError(
                        `Unknown scene child '${formatValueSafely(resolved.head.name)}' (allowed: ${SCENE_CHILDREN_LIST})`,
                        resolved.head
                    )
            }
        }

        // A scene may legitimately declare no camera — every camera keyword has a
        // default, so the node as a whole is optional too. Filling it in here keeps
        // the renderer's contract simple: ir.camera is always present. Leaving it
        // null made mesh-renderer dereference it once per frame, which surfaced as
        // a black canvas and a console.error inside the render loop.
        if (!ir.camera) ir.camera = defaultCamera()
        if (someOwnArray(ir.nodes, node => isInstanceContainer(node.type))) {
            try {
                createReplicationPlan(ir)
            } catch (error) {
                throw sceneError(error.message, error?.location ? { loc: error.location } : sceneAst)
            }
        }
        if (giCall && ir.gi.mode !== 'screen') {
            const bodies = countCopies(ir, hasRayShape)
            if (bodies > MAX_WORLD_BODIES) {
                throw sceneError(
                    `gi() with mode "${ir.gi.mode}" takes at most ${MAX_WORLD_BODIES} meshes and copies, but this scene has ${bodies}`,
                    giCall
                )
            }
            const unseen = filterOwnArray(ir.nodes, node => node.type === 'volume' ||
                (node.type === 'mesh' && (Object.hasOwn(node.meshParams, 'wireframe') || !hasRayShape(node.meshType))))
            if (unseen.length) {
                const subjects = someOwnArray(unseen, n => SET_HAS.call(NON_SOLID_NODES, n.meshType) || n.meshParams?.wireframe)
                    ? 'volumes, loaded meshes and non-solid geometry'
                    : 'volumes and loaded meshes'
                const { line, col } = locOf(giCall)
                appendOwnArrayItem(sceneDiagnostics, {
                    code: 'S018',
                    message: `gi() at line ${line} col ${col} with mode "${ir.gi.mode}" lights ${subjects}, ` +
                        `but they send and stop no world light. This scene has ${unseen.length}`,
                    severity: diagnostics.S018.severity,
                    location: { line, column: col }
                })
            }
        }
        if (giCall) {
            const glowing = countGlowing(ir, isAreaLight)
            if (glowing > MAX_EMITTERS) {
                const { line, col } = locOf(giCall)
                appendOwnArrayItem(sceneDiagnostics, {
                    code: 'S017',
                    message: `gi() at line ${line} col ${col} has ${MAX_EMITTERS} area lights, but ${glowing} meshes can glow. ` +
                        `The last ${glowing - MAX_EMITTERS} only add to the bounced light`,
                    severity: diagnostics.S017.severity,
                    location: { line, column: col }
                })
            }
        }

        return ir
    })

    return { ir, diagnostics: sceneDiagnostics }
}

/**
 * Compile ordered active scene steps of a validated program into isolated
 * per-step IR. Retains exact step identity and original plan indices without
 * mutating plans, steps, or temp IDs. Internal multi-scene compiler entry
 * point; compileScene() retains the single-scene admission guard until
 * runtime integration.
 * @param {object} compilationResult - Output of compile() from lang/index.js
 * @param {object} [options] - Optional { plans, order, emitDiagnostics, diagnostics }
 * @returns {Array<{step: object, planIndex: number, sceneIndex: number, ir: object, diagnostics: Array<object>}>}
 */
export function compileScenes(compilationResult, options = {}) {
    if (!isPlainRecord(compilationResult)) return []
    const opts = isPlainRecord(options) ? options : {}
    const explicitOrder = ownProperty(opts, 'order')
    const explicitPlans = ownProperty(opts, 'plans')
    if (explicitPlans !== undefined && !Array.isArray(explicitPlans)) {
        throw new TypeError('compileScenes: plans must be an array')
    }
    const sourcePlans = explicitPlans !== undefined ? explicitPlans : ownProperty(compilationResult, 'plans')
    const stepEntries = compiledSceneStepEntries(sourcePlans, explicitOrder ?? null)
    if (stepEntries.length === 0) return []

    const partsMap = buildPartsMap(compilationResult)
    const compiled = []
    for (let sceneIndex = 0; sceneIndex < stepEntries.length; sceneIndex++) {
        const { step, planIndex } = stepEntries[sceneIndex]
        const { ir, diagnostics: sceneDiagnostics } = compileSceneStepCore(step, compilationResult, partsMap, stepEntries.length > 1)
        appendOwnArrayItem(compiled, { step, planIndex, sceneIndex, ir, diagnostics: sceneDiagnostics })
    }

    const sink = resolveDiagnosticsSink(compilationResult, opts)
    if (sink) {
        for (let i = 0; i < compiled.length; i++) {
            const entry = compiled[i]
            if (entry.diagnostics.length > 0) appendDiagnostics(sink, entry.diagnostics)
        }
    }

    return compiled
}

/**
 * Compile a validated program into scene IR.
 * @param {object} compilationResult - Output of compile() from lang/index.js
 * @returns {object|null} Scene IR, or null when the program has no scene()
 */
export function compileScene(compilationResult) {
    if (!isPlainRecord(compilationResult)) {
        return null
    }
    const sceneSteps = compiledSceneSteps(compilationResult)
    if (sceneSteps.length === 0) return null
    if (sceneSteps.length > 1) {
        throw sceneError(
            'Only one scene() per program is supported',
            ownProperty(ownProperty(sceneSteps[1], 'args'), '_ast')
        )
    }
    const { ir, diagnostics: sceneDiagnostics } = compileSceneStepCore(
        sceneSteps[0],
        compilationResult,
        buildPartsMap(compilationResult)
    )
    const sink = resolveDiagnosticsSink(compilationResult, null)
    if (sink && sceneDiagnostics.length > 0) appendDiagnostics(sink, sceneDiagnostics)
    return ir
}
