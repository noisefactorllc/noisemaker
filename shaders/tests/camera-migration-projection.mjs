// The camera migration's framing proof, which the migration's tests and the
// framing corpus check share. Each check projects fixed content points twice:
// through the 1.x shaders' own formulas, with the program's 1.x values, and
// through the program camera's view and projection matrices, with the values
// the migration writes. The two agree within half a pixel at 1024 x 1024 and
// at 1920 x 1080. The billboard renderer's depth terms and the landscape's
// light agree as well.
//
// Points are compared where 1.x draws them on the output or within half the
// output's size of it: far outside, a point next to the near plane is
// magnified past any pixel measure.
//
// A renderer that the report names as not migrating exactly is checked where
// the report says the framing still holds: an orthographic particle renderer
// on a square output only, and a renderer whose report names a folded, clamped
// or bound value not at all. The migration tests check what is written there.
import assert from 'node:assert/strict'
import { lex } from '../src/lang/lexer.js'
import { parse } from '../src/lang/parser.js'
import { migrate } from '../src/lang/migration.js'
import { composeTransform } from '../src/scene/math.js'
import { CAMERA_FIELDS, projectionMatrix, viewMatrix } from '../src/scene/camera-contract.js'

export const OUTPUTS = [{ width: 1024, height: 1024 }, { width: 1920, height: 1080 }]
export const SAMPLES = [0, 0.3, 1]
export const TOLERANCE_PX = 0.5

// The 1.x inputs, as the 1.x renderer definitions declare them.
const ROTATE = { min: 0, max: 6.283185 }
const LEGACY = {
    rotateX: { default: 0.3, ...ROTATE },
    rotateY: { default: 0, ...ROTATE },
    rotateZ: { default: 0, ...ROTATE },
    posX: { default: 0, min: -50, max: 50 },
    posY: { default: 0, min: -50, max: 50 },
    posZ: { default: 0, min: -200, max: 200 },
    viewScale: { default: 0.8, min: 0.1, max: 10 },
    fieldOfView: { default: 60, min: 10, max: 150 },
    zoom: { default: 1, min: 0.25, max: 4 },
    panX: { default: 0, min: -1, max: 1 },
    panY: { default: 0, min: -1, max: 1 },
    focalDistance: { default: 80, min: 1, max: 500 },
    sizeDistance: { default: 0, min: 0, max: 500 },
    brightnessDistance: { default: 0, min: 0, max: 500 },
    aperture: { default: 0, min: 0, max: 20 }
}
// The current inputs' ranges.
const CURRENT = {
    rotation: { min: 0, max: 360 },
    translation: { min: -100, max: 100 },
    zoom: { min: 0.01, max: 100 },
    panX: LEGACY.panX,
    panY: LEGACY.panY,
    focalDistance: { min: 0, max: 12.5 },
    sizeDistance: { min: 0, max: 12.5 },
    brightnessDistance: { min: 0, max: 12.5 },
    aperture: LEGACY.aperture,
    fov: { min: CAMERA_FIELDS.fov.range[0], max: CAMERA_FIELDS.fov.range[1] },
    height: { min: CAMERA_FIELDS.height.range[0], max: CAMERA_FIELDS.height.range[1] }
}
const MESH_LEGACY = {
    scale: { default: 1, min: 0.01, max: 10 },
    offsetX: { default: 0, min: -5, max: 5 },
    offsetY: { default: 0, min: -5, max: 5 },
    offsetZ: { default: 0, min: -5, max: 5 },
    rotateX: { default: 0, min: -180, max: 180 },
    rotateY: { default: 0, min: -180, max: 180 },
    rotateZ: { default: 0, min: -180, max: 180 },
    posX: { default: 0, min: -10, max: 10 },
    posY: { default: 0, min: -10, max: 10 },
    viewScale: { default: 1, min: 0.1, max: 10 }
}
const MESH_CURRENT = {
    scale: MESH_LEGACY.scale,
    offset: { min: -5, max: 5 },
    rotation: { min: -180, max: 180 },
    translation: { min: -100, max: 100 },
    zoom: { min: 0.01, max: 100 }
}
const RENDERERS = new Set(['renderLandscape3d', 'pointsRender', 'pointsBillboardRender', 'meshRender', 'renderLit3d'])
const MODES = ['flat', 'ortho', 'perspective']

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function assertFiniteVec3(vec, fnName, fieldName) {
    if (!Array.isArray(vec) || vec.length !== 3) {
        throw new TypeError(`${fnName} requires a 3-element ${fieldName} array`)
    }
    for (let i = 0; i < 3; i++) {
        if (!Object.hasOwn(vec, i) || typeof vec[i] !== 'number' || !Number.isFinite(vec[i])) {
            throw new RangeError(`${fnName} requires finite ${fieldName} components`)
        }
    }
    return vec
}

function assertOutputDims(out, fnName) {
    if (!isPlainRecord(out)) {
        throw new TypeError(`${fnName} requires an output dimensions object`)
    }
    const width = ownProp(out, 'width')
    const height = ownProp(out, 'height')
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0 || typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
        throw new RangeError(`${fnName} requires positive finite output width and height`)
    }
    return { width, height }
}

function assertProjectionInputs(point, v, out, fnName, requireCamera = false) {
    assertFiniteVec3(point, fnName, 'point')
    if (!isPlainRecord(v)) {
        throw new TypeError(`${fnName} requires a values object`)
    }
    if (requireCamera && !isPlainRecord(ownProp(v, 'camera'))) {
        throw new TypeError(`${fnName} requires an own camera object`)
    }
    return assertOutputDims(out, fnName)
}

// ---------------------------------------------------------------- programs

function walk(node, visit) {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { for (const n of node) walk(n, visit); return }
    if (typeof node.type === 'string') visit(node)
    for (const [key, value] of Object.entries(node)) if (key !== 'loc') walk(value, visit)
}

// A program's renderers in text order, its lets, and its camera.
export function readProgram(src) {
    if (typeof src !== 'string' || src.includes('\0')) {
        throw new TypeError('readProgram requires a string source without NUL bytes')
    }
    const ast = parse(lex(src))
    const lets = new Map()
    const renderers = []
    let sceneCamera = null
    let hasScene = false
    walk(ast, node => {
        if (node.type === 'VarAssign') lets.set(node.name, node.expr)
        else if (node.type === 'Call' && RENDERERS.has(node.name)) renderers.push(node)
        else if (node.type === 'Call' && node.name === 'scene') {
            hasScene = true
            walk(node.args, n => { if (n.type === 'Call' && n.name === 'camera' && !sceneCamera) sceneCamera = n })
        }
    })
    renderers.sort((a, b) => a.loc.line - b.loc.line || a.loc.col - b.loc.col)
    const statement = ast.cameraStatements?.[0]?.chain?.[0] ?? null
    return { lets, renderers, camera: hasScene ? (sceneCamera ?? { kwargs: {} }) : statement, hasScene }
}

const isDescriptor = n => n && ['Oscillator', 'Midi', 'Audio'].includes(n.type)

// A value at sample s: every descriptor gives min + s · (max − min), its
// min and max evaluated the same way, so descriptors that share a type, speed,
// offset and seed move together.
function unitAt(node, lets, s, seen = new Set()) {
    if (!isPlainRecord(node)) {
        throw new TypeError('cannot evaluate invalid expression node')
    }
    if (node.type === 'Number') return node.value
    if (node.type === 'Unary') {
        const value = unitAt(node.arg, lets, s, seen)
        return node.op === '+' ? value : -value
    }
    if (node.type === 'Ident' && lets.has(node.name)) {
        if (seen.has(node.name)) {
            throw new RangeError(`cyclic let binding: ${node.name}`)
        }
        seen.add(node.name)
        try {
            return unitAt(lets.get(node.name), lets, s, seen)
        } finally {
            seen.delete(node.name)
        }
    }
    if (isDescriptor(node)) {
        const min = node.min ? unitAt(node.min, lets, s, seen) : 0
        const max = node.max ? unitAt(node.max, lets, s, seen) : 1
        return min + s * (max - min)
    }
    throw new Error(`cannot evaluate a ${node.type}`)
}

function resolved(node, lets) {
    if (node?.type !== 'Ident' || !lets.has(node.name)) return node
    let target = lets.get(node.name)
    const seen = new Set()
    while (target?.type === 'Ident' && lets.has(target.name)) {
        if (seen.has(target.name)) throw new RangeError(`cyclic let binding: ${target.name}`)
        seen.add(target.name)
        target = lets.get(target.name)
    }
    return target
}

// A float input: a literal clamped to its range, or a binding across it.
function floatAt(node, spec, lets, s) {
    const value = resolved(node, lets)
    if (value === undefined) return spec.default
    if (isDescriptor(value)) return spec.min + unitAt(value, lets, s) * (spec.max - spec.min)
    const literal = unitAt(value, lets, s)
    return spec.min === undefined ? literal : Math.min(spec.max, Math.max(spec.min, literal))
}

function vec3At(node, spec, lets, s) {
    const value = resolved(node, lets)
    const parts = value?.type === 'Call' && value.name === 'vec3' ? value.args
        : value?.type === 'ArrayLiteral' ? value.elements : null
    assert.ok(parts && parts.length === 3, 'a vec3 value')
    return parts.map(p => floatAt(p, spec, lets, s))
}

export function modeOf(call, kind) {
    if (!isPlainRecord(call)) {
        throw new TypeError('modeOf requires a call object')
    }
    if (kind === 'mesh') return 'ortho'
    if (kind === 'lit3d') return 'perspective'
    const node = ownProp(ownProp(call, 'kwargs'), 'viewMode')
    if (!node) return kind === 'landscape' ? 'ortho' : 'flat'
    const mode = node.type === 'Ident' ? node.name
        : node.type === 'Member' && Array.isArray(node.path) ? node.path.at(-1)
            : node.type === 'Number' && Number.isInteger(node.value) ? MODES[node.value] : null
    return MODES.includes(mode) ? mode : null
}

export const kindOf = name => name === 'renderLandscape3d' ? 'landscape'
    : name === 'pointsRender' ? 'points'
        : name === 'pointsBillboardRender' ? 'billboard'
            : name === 'meshRender' ? 'mesh'
                : 'lit3d'

export function legacyValues(call, lets, s) {
    if (!isPlainRecord(call)) {
        throw new TypeError('legacyValues requires a call object')
    }
    if (!(lets instanceof Map)) {
        throw new TypeError('legacyValues requires a lets Map')
    }
    if (typeof s !== 'number' || !Number.isFinite(s)) {
        throw new RangeError('legacyValues requires a finite sample s')
    }
    const rawKw = ownProp(call, 'kwargs')
    if (rawKw !== undefined && !isPlainRecord(rawKw)) {
        throw new TypeError('legacyValues requires a call kwargs object')
    }
    const kw = rawKw ?? {}
    const kind = kindOf(ownProp(call, 'name'))
    if (kind === 'mesh') {
        const v = { mode: 'ortho' }
        for (const [name, spec] of Object.entries(MESH_LEGACY)) v[name] = floatAt(ownProp(kw, name), spec, lets, s)
        return v
    }
    if (kind === 'lit3d') {
        const camNode = resolved(ownProp(kw, 'cameraPosition'), lets)
        const cam = camNode ? vec3At(camNode, { min: -1, max: 1 }, lets, s) : [0, 0.1425, 1]
        const lightNode = resolved(ownProp(kw, 'lightDirection'), lets)
        const lightDirection = lightNode ? vec3At(lightNode, {}, lets, s) : [0.5, 0.5, 1]
        return { mode: 'perspective', cameraPosition: cam, lightDirection }
    }
    const v = {}
    for (const [name, spec] of Object.entries(LEGACY)) v[name] = floatAt(ownProp(kw, name), spec, lets, s)
    const light = resolved(ownProp(kw, 'lightDirection'), lets)
    v.lightDirection = light ? vec3At(light, {}, lets, s) : [-0.4, 0.85, 0.6]
    v.mode = modeOf(call, kind)
    return v
}

export function currentValues(call, camera, lets, s) {
    if (!isPlainRecord(call)) {
        throw new TypeError('currentValues requires a call object')
    }
    if (camera !== null && camera !== undefined && !isPlainRecord(camera)) {
        throw new TypeError('currentValues requires a camera object when provided')
    }
    if (!(lets instanceof Map)) {
        throw new TypeError('currentValues requires a lets Map')
    }
    if (typeof s !== 'number' || !Number.isFinite(s)) {
        throw new RangeError('currentValues requires a finite sample s')
    }
    const rawKw = ownProp(call, 'kwargs')
    if (rawKw !== undefined && !isPlainRecord(rawKw)) {
        throw new TypeError('currentValues requires a call kwargs object')
    }
    const kw = rawKw ?? {}
    const callName = ownProp(call, 'name')
    const kind = kindOf(callName)
    for (const name of ['rotation', 'translation', 'zoom']) assert.ok(ownProp(kw, name), `${callName} writes ${name}`)
    const v = {
        rotation: vec3At(ownProp(kw, 'rotation'), kind === 'mesh' ? MESH_CURRENT.rotation : CURRENT.rotation, lets, s),
        translation: vec3At(ownProp(kw, 'translation'), CURRENT.translation, lets, s),
        zoom: floatAt(ownProp(kw, 'zoom'), CURRENT.zoom, lets, s),
        mode: modeOf(call, kind)
    }
    if (kind === 'mesh') {
        assert.ok(ownProp(kw, 'offset'), 'meshRender writes offset')
        v.offset = vec3At(ownProp(kw, 'offset'), MESH_CURRENT.offset, lets, s)
        v.scale = floatAt(ownProp(kw, 'scale'), MESH_CURRENT.scale, lets, s)
    } else {
        for (const name of ['panX', 'panY', 'aperture']) v[name] = floatAt(ownProp(kw, name), { default: 0, ...CURRENT[name] }, lets, s)
        for (const name of ['focalDistance', 'sizeDistance', 'brightnessDistance']) {
            if (kind === 'billboard') assert.ok(ownProp(kw, name), `${callName} writes ${name}`)
            v[name] = ownProp(kw, name) ? floatAt(ownProp(kw, name), CURRENT[name], lets, s) : 0
        }
        if (kind === 'landscape' || kind === 'lit3d') v.lightDirection = vec3At(ownProp(kw, 'lightDirection'), {}, lets, s)
    }
    const rawCkw = camera ? ownProp(camera, 'kwargs') : undefined
    if (rawCkw !== undefined && !isPlainRecord(rawCkw)) {
        throw new TypeError('currentValues requires a camera kwargs object')
    }
    const ckw = rawCkw ?? {}
    const vector = (name) => ownProp(ckw, name) ? vec3At(ownProp(ckw, name), {}, lets, s) : [...CAMERA_FIELDS[name].default]
    v.camera = {
        pos: vector('pos'), target: vector('target'), up: vector('up'),
        fov: ownProp(ckw, 'fov') ? floatAt(ownProp(ckw, 'fov'), CURRENT.fov, lets, s) : CAMERA_FIELDS.fov.default,
        height: ownProp(ckw, 'height') ? floatAt(ownProp(ckw, 'height'), CURRENT.height, lets, s) : CAMERA_FIELDS.height.default,
        near: CAMERA_FIELDS.near.default, far: CAMERA_FIELDS.far.default
    }
    return v
}

// ------------------------------------------------------------ 1.x formulas

// The particle and landscape shaders' rotation: about X, then Y, then Z.
function legacyRotate(p, v) {
    const [cx, sx] = [Math.cos(v.rotateX), Math.sin(v.rotateX)]
    const [cy, sy] = [Math.cos(v.rotateY), Math.sin(v.rotateY)]
    const [cz, sz] = [Math.cos(v.rotateZ), Math.sin(v.rotateZ)]
    p = [p[0], p[1] * cx - p[2] * sx, p[1] * sx + p[2] * cx]
    p = [p[0] * cy + p[2] * sy, p[1], -p[0] * sy + p[2] * cy]
    return [p[0] * cz - p[1] * sz, p[0] * sz + p[1] * cz, p[2]]
}

const legacyFocal = fov => 1 / Math.tan(Math.min(150, Math.max(10, fov)) * 0.00872664626)
const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
const toPixels = (ndc, out) => [(ndc[0] + 1) * out.width / 2, (ndc[1] + 1) * out.height / 2]
const is2D = (p, mode) => mode === 'ortho' && Math.abs(p[2]) < 1 && p[0] >= 0 && p[0] <= 1 && p[1] >= 0 && p[1] <= 1

// The particle vertex shaders: the point's clip position, or null where they
// cull it, and the billboard renderer's depth terms.
export function legacyParticle(p, v, out, billboard) {
    const dims = assertProjectionInputs(p, v, out, 'legacyParticle')
    const flat = is2D(p, v.mode)
    const q = legacyRotate(flat ? [p[0] - 0.5, p[1] - 0.5, 0] : p, v)
    q[0] += v.posX
    q[1] += v.posY
    q[2] += v.posZ
    const depth = 80 - q[2]
    let ndc
    let scale = 1
    if (v.mode === 'perspective') {
        if (depth <= 0.1) return null
        const f = legacyFocal(v.fieldOfView)
        ndc = [q[0] * f * v.viewScale / depth * dims.height / dims.width, q[1] * f * v.viewScale / depth]
        scale = 80 * f * v.viewScale / (1.732050808 * depth)
    } else if (flat) {
        ndc = [q[0] * 3.5 * v.viewScale, q[1] * 3.5 * v.viewScale]
    } else {
        ndc = [q[0] / 40 * v.viewScale, q[1] / 40 * v.viewScale]
    }
    const terms = billboard ? depthTerms(Math.hypot(q[0], q[1], depth), depth, v, 0.1, scale) : null
    return { pixel: toPixels(ndc, dims), terms }
}

function depthTerms(distance, depth, v, floor, scale) {
    return {
        sizeFade: v.sizeDistance > 0 ? 1 - smoothstep(0, v.sizeDistance, distance) : 1,
        brightnessFade: v.brightnessDistance > 0 ? 1 - smoothstep(0, v.brightnessDistance, distance) : 1,
        blur: Math.min(32, v.aperture * Math.abs(depth - v.focalDistance) / Math.max(Math.abs(depth), floor)),
        scale
    }
}

// The landscape shader: the output pixel whose ray reaches a content point at
// w (in the volume's ±40 units), or null where its rays start beyond it.
export function legacyLandscape(w, v, out) {
    const dims = assertProjectionInputs(w, v, out, 'legacyLandscape')
    const aspect = dims.width / dims.height
    let uv
    if (v.mode === 'perspective') {
        const q = legacyRotate(w, v)
        const d = [q[0] + v.posX, q[1] + v.posY, q[2] + v.posZ - 80]
        if (-d[2] <= 0.1) return null
        const f = legacyFocal(v.fieldOfView) * Math.max(v.viewScale, 0.001)
        uv = [f * d[0] / (2 * -d[2]) * v.zoom - v.panX, f * d[1] / (2 * -d[2]) * v.zoom - v.panY]
    } else {
        // The isometric ray origin moves by right · (uv.x + panX) · span and
        // up · (uv.y + panY) · span, over voxels of 80 / size units.
        const right = [0.7071067812, 0, -0.7071067812]
        const up = [-0.4082482905, 0.8164965809, -0.4082482905]
        const span = Math.max(1.6329931619, 1.4142135624 / aspect) * 1.08 / Math.max(v.zoom, 0.001)
        const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
        uv = [dot(right, w) / (80 * span) - v.panX, dot(up, w) / (80 * span) - v.panY]
    }
    // uv is the fragment position from the output's centre over its height.
    return { pixel: [uv[0] * dims.height + dims.width / 2, uv[1] * dims.height + dims.height / 2] }
}

// 1.x meshRender vertex shader: scale + pre-rotation offset, then 1.x's
// column-major-transposed rotationZ * rotationY * rotationX (which equals
// right-handed Rz(-rz) * Ry(-ry) * Rx(-rx)), then posX/posY, then ortho viewScale.
export function legacyMesh(p, v, out) {
    const dims = assertProjectionInputs(p, v, out, 'legacyMesh')
    const deg = Math.PI / 180
    let q = [p[0] * v.scale + v.offsetX, p[1] * v.scale + v.offsetY, p[2] * v.scale + v.offsetZ]
    q = legacyRotate(q, { rotateX: -v.rotateX * deg, rotateY: -v.rotateY * deg, rotateZ: -v.rotateZ * deg })
    q = [q[0] + v.posX, q[1] + v.posY, q[2]]
    const aspect = dims.width / dims.height
    const ndc = [q[0] * v.viewScale / aspect, q[1] * v.viewScale]
    return { pixel: toPixels(ndc, dims) }
}

// 1.x renderLit3d ray setup: camera at ro = cameraPosition * 3.5 looking at
// origin with vertical half-height 0.5 at distance 1.
export function legacyLit3d(p, v, out) {
    const dims = assertProjectionInputs(p, v, out, 'legacyLit3d')
    const cameraPosition = assertFiniteVec3(ownProp(v, 'cameraPosition'), 'legacyLit3d', 'cameraPosition')
    const ro = cameraPosition.map(c => c * 3.5)
    const d = Math.hypot(...ro)
    if (!Number.isFinite(d) || d < 0.001) return null
    const forward = ro.map(c => -c / d)
    const worldUp = Math.abs(forward[1]) > 0.999 ? [0, 0, Math.sign(forward[1])] : [0, 1, 0]
    const right = normalize(cross(forward, worldUp))
    const up = cross(right, forward)
    const rel = [p[0] - ro[0], p[1] - ro[1], p[2] - ro[2]]
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const depth = dot(rel, forward)
    if (depth <= 0.01) return null
    const uv = [dot(rel, right) / depth, dot(rel, up) / depth]
    return { pixel: [uv[0] * dims.height + dims.width / 2, uv[1] * dims.height + dims.height / 2] }
}

export function legacyLit3dLightInView(v) {
    if (!isPlainRecord(v)) {
        throw new TypeError('legacyLit3dLightInView requires a values object')
    }
    const cameraPosition = assertFiniteVec3(ownProp(v, 'cameraPosition'), 'legacyLit3dLightInView', 'cameraPosition')
    const lightDirection = assertFiniteVec3(ownProp(v, 'lightDirection'), 'legacyLit3dLightInView', 'lightDirection')
    const ro = cameraPosition.map(c => c * 3.5)
    const d = Math.hypot(...ro)
    if (!Number.isFinite(d) || d === 0) {
        throw new RangeError('legacyLit3dLightInView requires a non-zero finite cameraPosition')
    }
    const forward = ro.map(c => -c / d)
    const worldUp = Math.abs(forward[1]) > 0.999 ? [0, 0, Math.sign(forward[1])] : [0, 1, 0]
    const right = normalize(cross(forward, worldUp))
    const up = cross(right, forward)
    const back = forward.map(c => -c)
    const f = Math.fround
    const L = lightDirection.map(f)
    const squared = f(f(f(L[0] * L[0]) + f(L[1] * L[1])) + f(L[2] * L[2]))
    const light = squared > f(0.000001) ? normalize(lightDirection) : [0, 1, 0]
    return [right, up, back].map(axis => axis[0] * light[0] + axis[1] * light[1] + axis[2] * light[2])
}

// The landscape shader's light: normalized, or (0, 1, 0) for a vector whose
// squared length is at most 1e-6 in binary32. In perspective it lights in the
// view frame; in the isometric view, in the content frame, viewed along
// (1, 1, 1) with up (-1, 2, -1).
export function legacyLightInView(v) {
    if (!isPlainRecord(v)) {
        throw new TypeError('legacyLightInView requires a values object')
    }
    const lightDirection = assertFiniteVec3(ownProp(v, 'lightDirection'), 'legacyLightInView', 'lightDirection')
    const f = Math.fround
    const L = lightDirection.map(f)
    const squared = f(f(f(L[0] * L[0]) + f(L[1] * L[1])) + f(L[2] * L[2]))
    const light = squared > f(0.000001) ? normalize(lightDirection) : [0, 1, 0]
    if (ownProp(v, 'mode') === 'perspective') return light
    const back = normalize([1, 1, 1])
    const up = normalize([-1, 2, -1])
    const right = cross(up, back)
    return [right, up, back].map(axis => axis[0] * light[0] + axis[1] * light[1] + axis[2] * light[2])
}

// ---------------------------------------------------- the program camera

const normalize = a => {
    if (!Array.isArray(a) || a.length === 0) {
        throw new TypeError('normalize requires a non-empty numeric vector')
    }
    for (let i = 0; i < a.length; i++) {
        if (!Object.hasOwn(a, i) || typeof a[i] !== 'number' || !Number.isFinite(a[i])) {
            throw new RangeError(`normalize requires finite vector components (index ${i})`)
        }
    }
    const l = Math.hypot(...a)
    if (!Number.isFinite(l) || l === 0) {
        throw new RangeError('normalize requires a non-zero finite vector')
    }
    return a.map(c => c / l)
}
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

function transformPoint(m, p) {
    return [0, 1, 2, 3].map(r => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r] * (p[3] ?? 1))
}

// The view-space position of a content point under the written rotation,
// translation and camera. Content in 1.x units maps to world by 1/40.
function viewPosition(p, v) {
    const model = composeTransform(v.translation, v.rotation, [1 / 40, 1 / 40, 1 / 40])
    const view = viewMatrix(new Float32Array(16), v.camera)
    return transformPoint(view, transformPoint(model, p)).slice(0, 3)
}

function projectView(view, v, out, projection) {
    const clip = transformPoint(projectionMatrix(new Float32Array(16), v.camera, out, { projection }), [...view, 1])
    return [clip[0] / clip[3] * v.zoom, clip[1] / clip[3] * v.zoom]
}

export function currentParticle(p, v, out, billboard) {
    const dims = assertProjectionInputs(p, v, out, 'currentParticle', true)
    const flat = is2D(p, v.mode)
    const view = viewPosition(flat ? [p[0] - 0.5, p[1] - 0.5, 0] : p, v)
    const depth = -view[2]
    let ndc
    let scale = 1
    if (v.mode === 'perspective') {
        if (depth <= 0.0025) return null
        ndc = projectView(view, v, dims, 'perspective')
        scale = 2 * (1 / Math.tan(v.camera.fov * Math.PI / 360)) * v.zoom / (1.732050808 * depth)
    } else if (flat) {
        ndc = projectView([140 * view[0], 140 * view[1], view[2]], v, dims, 'orthographic')
    } else {
        ndc = projectView(view, v, dims, 'orthographic')
    }
    const terms = billboard ? depthTerms(Math.hypot(...view), depth, v, 0.0025, scale) : null
    return { pixel: toPixels(ndc, dims), terms }
}

export function currentLandscape(w, v, out) {
    const dims = assertProjectionInputs(w, v, out, 'currentLandscape', true)
    const view = viewPosition(w, v)
    if (v.mode === 'perspective' && -view[2] <= 0.0025) return null
    const ndc = projectView(view, v, dims, v.mode === 'perspective' ? 'perspective' : 'orthographic')
    const aspect = dims.width / dims.height
    // (uv + pan) = zoom · ndc ⊙ (aspect, 1) / 2, the zoom already in ndc.
    const uv = [ndc[0] * aspect / 2 - v.panX, ndc[1] / 2 - v.panY]
    return { pixel: [uv[0] * dims.height + dims.width / 2, uv[1] * dims.height + dims.height / 2] }
}

export function currentMesh(p, v, out) {
    const dims = assertProjectionInputs(p, v, out, 'currentMesh', true)
    const pre = [p[0] * v.scale + v.offset[0], p[1] * v.scale + v.offset[1], p[2] * v.scale + v.offset[2]]
    const deg = Math.PI / 180
    const rot = legacyRotate(pre, { rotateX: v.rotation[0] * deg, rotateY: v.rotation[1] * deg, rotateZ: v.rotation[2] * deg })
    const world = [rot[0] + v.translation[0], rot[1] + v.translation[1], rot[2] + v.translation[2]]
    const view = transformPoint(viewMatrix(new Float32Array(16), v.camera), [...world, 1]).slice(0, 3)
    const ndc = projectView(view, v, dims, 'orthographic')
    return { pixel: toPixels(ndc, dims) }
}

export function currentLit3d(p, v, out) {
    const dims = assertProjectionInputs(p, v, out, 'currentLit3d', true)
    const deg = Math.PI / 180
    const rot = legacyRotate(p, { rotateX: v.rotation[0] * deg, rotateY: v.rotation[1] * deg, rotateZ: v.rotation[2] * deg })
    const world = [rot[0] + v.translation[0], rot[1] + v.translation[1], rot[2] + v.translation[2]]
    const view = transformPoint(viewMatrix(new Float32Array(16), v.camera), [...world, 1]).slice(0, 3)
    if (-view[2] <= 0.01) return null
    const ndc = projectView(view, v, dims, 'perspective')
    const aspect = dims.width / dims.height
    const uv = [ndc[0] * aspect / 2, ndc[1] / 2]
    return { pixel: [uv[0] * dims.height + dims.width / 2, uv[1] * dims.height + dims.height / 2] }
}

export const MESH_POINTS = []
for (const x of [-0.5, 0, 0.5]) for (const y of [-0.5, 0, 0.5]) for (const z of [-0.5, 0, 0.5]) MESH_POINTS.push([x, y, z])
export const LIT3D_POINTS = []
for (const x of [-0.8, 0, 0.8]) for (const y of [-0.8, 0, 0.8]) for (const z of [-0.8, 0, 0.8]) LIT3D_POINTS.push([x, y, z])

// The written light in the camera's view frame.
export function currentLightInView(v) {
    if (!isPlainRecord(v)) {
        throw new TypeError('currentLightInView requires a values object')
    }
    const cam = ownProp(v, 'camera')
    if (!isPlainRecord(cam)) {
        throw new TypeError('currentLightInView requires an own camera object')
    }
    const view = viewMatrix(new Float32Array(16), cam)
    const L = normalize(ownProp(v, 'lightDirection'))
    return [0, 1, 2].map(r => view[r] * L[0] + view[4 + r] * L[1] + view[8 + r] * L[2])
}

// ------------------------------------------------------------- the points

export const ATTRACTOR = []
for (const x of [-35, 0, 35]) for (const y of [-35, 0, 35]) for (const z of [-35, 0, 35]) ATTRACTOR.push([x, y, z])
ATTRACTOR.push([12.5, -7.25, 30.1], [-22, 18, -3.3], [39, 39, 39], [-39, -39, -39])
export const PLANE = [[0.1, 0.2, 0], [0.9, 0.7, 0.5], [0.5, 0.5, -0.9], [0, 1, 0.25], [0.33, 0.66, 0]]
export const VOLUME = ATTRACTOR

// ------------------------------------------------------------- the proof

export const nearOutput = (px, out) => {
    if (!Array.isArray(px) || px.length < 2 || !Object.hasOwn(px, 0) || !Object.hasOwn(px, 1) || typeof px[0] !== 'number' || typeof px[1] !== 'number') {
        throw new TypeError('nearOutput requires a numeric [x, y] point array')
    }
    if (!Number.isFinite(px[0]) || !Number.isFinite(px[1])) {
        throw new RangeError('nearOutput requires finite [x, y] pixel coordinates')
    }
    const { width, height } = assertOutputDims(out, 'nearOutput')
    return px[0] >= -width / 2 && px[0] <= width * 1.5 &&
        px[1] >= -height / 2 && px[1] <= height * 1.5
}

// Which renderers a report allows the proof to check, and on which outputs.
export function provable(report, line) {
    if (!Array.isArray(report)) {
        throw new TypeError('provable requires a migration report array')
    }
    if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1) {
        throw new RangeError('provable requires a positive safe integer line number')
    }
    const own = []
    for (let i = 0; i < report.length; i++) {
        if (!Object.hasOwn(report, i)) continue
        const entry = report[i]
        if (isPlainRecord(entry) && ownProp(entry, 'line') === line) own.push(entry)
    }
    if (own.some(e => ownProp(e, 'kind') === 'unsupported' || ownProp(e, 'kind') === 'skipped')) return []
    const cases = new Set(own.filter(e => ownProp(e, 'kind') === 'case').map(e => ownProp(e, 'case')))
    if ([3, 4, 5, 6, 9].some(c => cases.has(c))) return []
    return cases.has(1) ? OUTPUTS.filter(o => o.width === o.height) : OUTPUTS
}

export function proveProgram(name, src) {
    if (typeof name !== 'string' || !name.trim() || name.includes('\0')) {
        throw new TypeError('proveProgram requires a non-empty string name without NUL bytes')
    }
    if (typeof src !== 'string' || src.includes('\0')) {
        throw new TypeError('proveProgram requires a string source without NUL bytes')
    }
    const result = migrate(src)
    const before = readProgram(src)
    const after = readProgram(result.source)
    assert.equal(after.renderers.length, before.renderers.length, `${name}: the renderers`)
    let checked = 0
    for (let k = 0; k < before.renderers.length; k++) {
        const old = before.renderers[k]
        const now = after.renderers[k]
        const kind = kindOf(old.name)
        const outputs = provable(result.report, old.loc.line)
        if (!outputs.length) continue
        if (modeOf(old, kind) === null || (kind !== 'landscape' && modeOf(old, kind) === 'flat')) continue
        for (const s of SAMPLES) {
            const v1 = legacyValues(old, before.lets, s)
            const v2 = currentValues(now, after.camera, after.lets, s)
            const where = `${name}, ${old.name} on line ${old.loc.line}, sample ${s}`
            if (kind === 'landscape' || kind === 'lit3d') {
                const a = kind === 'landscape' ? legacyLightInView(v1) : legacyLit3dLightInView(v1)
                const b = currentLightInView(v2)
                for (let c = 0; c < 3; c++) assert.ok(Math.abs(a[c] - b[c]) < 2e-5, `${where}: light ${a} against ${b}`)
            }
            const pts = kind === 'landscape' ? VOLUME
                : kind === 'mesh' ? MESH_POINTS
                    : kind === 'lit3d' ? LIT3D_POINTS
                        : [...ATTRACTOR, ...PLANE]
            for (const out of outputs) {
                for (const p of pts) {
                    const a = kind === 'landscape' ? legacyLandscape(p, v1, out)
                        : kind === 'mesh' ? legacyMesh(p, v1, out)
                            : kind === 'lit3d' ? legacyLit3d(p, v1, out)
                                : legacyParticle(p, v1, out, kind === 'billboard')
                    const b = kind === 'landscape' ? currentLandscape(p, v2, out)
                        : kind === 'mesh' ? currentMesh(p, v2, out)
                            : kind === 'lit3d' ? currentLit3d(p, v2, out)
                                : currentParticle(p, v2, out, kind === 'billboard')
                    const at = `${where}, ${out.width}x${out.height}, point ${p}`
                    assert.equal(b === null, a === null, `${at}: culled in one and not the other`)
                    if (!a || !nearOutput(a.pixel, out)) continue
                    assert.ok(b.pixel.every(Number.isFinite), `${at}: non-finite projected pixel ${b.pixel}`)
                    const error = Math.hypot(a.pixel[0] - b.pixel[0], a.pixel[1] - b.pixel[1])
                    assert.ok(Number.isFinite(error) && error <= TOLERANCE_PX, `${at}: ${a.pixel} against ${b.pixel}, ${error.toFixed(4)} px`)
                    if (a.terms) {
                        for (const term of ['sizeFade', 'brightnessFade', 'blur']) {
                            assert.ok(Number.isFinite(a.terms[term]) && Number.isFinite(b.terms[term]) && Math.abs(a.terms[term] - b.terms[term]) < 1e-4, `${at}: ${term} ${a.terms[term]} against ${b.terms[term]}`)
                        }
                        assert.ok(Number.isFinite(a.terms.scale) && Number.isFinite(b.terms.scale) && b.terms.scale !== 0 && Math.abs(a.terms.scale / b.terms.scale - 1) < 1e-5, `${at}: point scale ${a.terms.scale} against ${b.terms.scale}`)
                    }
                    checked++
                }
            }
        }
    }
    assert.ok(checked > 0, `${name}: no projected points checked`)
    return checked
}
