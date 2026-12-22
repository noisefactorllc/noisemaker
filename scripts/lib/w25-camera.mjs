import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { readShaderFiles } from './portable-catalog.mjs'
import { CAMERA_RENDERER_IDS, W25_WAVES_RELATIVE, evaluateCheckResults, readW25Waves } from './w25-waves.mjs'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

export const PROGRAM_CAMERA_CAPABILITY = Object.freeze({
    id: 'noisemaker/program-camera',
    version: 1,
})

const COMMON_REMOVED_CAMERA_KEYS = [
    'rotateX', 'rotateY', 'rotateZ',
    'posX', 'posY', 'posZ',
    'viewScale', 'fieldOfView',
]

export const CAMERA_RENDERER_SPECS = Object.freeze({
    'render/meshRender': Object.freeze({
        projections: Object.freeze(['orthographic']),
        requiredVec3: Object.freeze(['offset', 'rotation', 'translation', 'lightDirection']),
        requiredFloats: Object.freeze(['zoom']),
        forbiddenLegacy: Object.freeze([...COMMON_REMOVED_CAMERA_KEYS, 'offsetX', 'offsetY', 'offsetZ', 'cameraPosition']),
        rotationRange: Object.freeze([-180, 180]),
        requiredViewGlobals: Object.freeze(['viewMatrix', 'projectionMatrix', 'viewOrthoHeight', 'viewNear', 'viewFar', 'viewTanHalfFov']),
    }),
    'render/renderLit3d': Object.freeze({
        projections: Object.freeze(['perspective']),
        requiredVec3: Object.freeze(['rotation', 'translation', 'lightDirection']),
        requiredFloats: Object.freeze(['zoom']),
        requiredInts: Object.freeze(['orbitSpeed']),
        forbiddenLegacy: Object.freeze([...COMMON_REMOVED_CAMERA_KEYS, 'cameraPosition']),
        rotationRange: Object.freeze([0, 360]),
        requiredViewGlobals: Object.freeze(['viewMatrix', 'viewPosition', 'viewTanHalfFov']),
    }),
    'render/renderLandscape3d': Object.freeze({
        projections: Object.freeze(['orthographic', 'perspective']),
        requiredVec3: Object.freeze(['rotation', 'translation', 'lightDirection']),
        requiredFloats: Object.freeze(['zoom']),
        forbiddenLegacy: Object.freeze([...COMMON_REMOVED_CAMERA_KEYS, 'cameraPosition']),
        rotationRange: Object.freeze([0, 360]),
        requiredViewGlobals: Object.freeze(['viewMatrix', 'viewPosition', 'viewTanHalfFov', 'viewOrthoHeight']),
    }),
    'render/pointsRender': Object.freeze({
        projections: Object.freeze(['orthographic', 'perspective']),
        requiredVec3: Object.freeze(['rotation', 'translation']),
        requiredFloats: Object.freeze(['zoom']),
        forbiddenLegacy: Object.freeze([...COMMON_REMOVED_CAMERA_KEYS, 'cameraPosition']),
        rotationRange: Object.freeze([0, 360]),
        requiredViewGlobals: Object.freeze(['viewMatrix', 'projectionMatrix', 'viewTanHalfFov', 'viewOrthoHeight']),
    }),
    'render/pointsBillboardRender': Object.freeze({
        projections: Object.freeze(['orthographic', 'perspective']),
        requiredVec3: Object.freeze(['rotation', 'translation']),
        requiredFloats: Object.freeze(['zoom']),
        forbiddenLegacy: Object.freeze([...COMMON_REMOVED_CAMERA_KEYS, 'cameraPosition']),
        rotationRange: Object.freeze([0, 360]),
        requiredViewGlobals: Object.freeze(['viewMatrix', 'projectionMatrix', 'viewTanHalfFov', 'viewOrthoHeight']),
    }),
})

function stripComments(source) {
    return String(source || '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '')
}

function collectBackendSources(shaders) {
    const glsl = []
    const wgsl = []
    if (!shaders || typeof shaders !== 'object' || Array.isArray(shaders)) {
        return { glsl: '', wgsl: '' }
    }
    for (const entry of Object.values(shaders)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
        for (const [k, v] of Object.entries(entry)) {
            if (typeof v !== 'string') continue
            if (k === 'wgsl' || k.endsWith('Wgsl') || k.endsWith('WGSL')) wgsl.push(stripComments(v))
            else glsl.push(stripComments(v))
        }
    }
    return { glsl: glsl.join('\n'), wgsl: wgsl.join('\n') }
}

const isPlainObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const isValidSpecKey = (value) => typeof value === 'string' && value.trim().length > 0 && !value.includes('\0')
const isRegularFile = (targetPath) => {
    try {
        return fs.statSync(targetPath).isFile()
    } catch {
        return false
    }
}
const isDirectory = (targetPath) => {
    try {
        return fs.statSync(targetPath).isDirectory()
    } catch {
        return false
    }
}
const ownProp = (obj, key) => (isPlainObject(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)
const ownOrDefault = (obj, key, fallback) => {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}
const ownArrayElements = (arr) => {
    if (!Array.isArray(arr)) return []
    const out = []
    for (let i = 0; i < arr.length; i++) {
        if (Object.hasOwn(arr, i)) out.push(arr[i])
    }
    return out
}
const formatValue = (value) => {
    if (typeof value === 'symbol') return value.toString()
    if (typeof value === 'bigint') return `${value}n`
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
const formatControl = (value) => {
    if (typeof value === 'symbol') return value.toString()
    if (typeof value === 'bigint') return `${value}n`
    try {
        const serialized = JSON.stringify(value)
        if (serialized !== undefined) return serialized
    } catch {
        // Fall through for circular objects or throwing toJSON getters
    }
    return formatValue(value)
}

/**
 * Audit a single camera renderer definition and its GLSL/WGSL shaders against
 * the program camera contract.
 *
 * @param {string} effectId
 * @param {{ definition: object, shaders: object, spec?: object }} input
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function auditCameraRenderer(effectId, input = {}) {
    if (typeof effectId !== 'string' || !effectId.trim() || effectId.includes('\0')) {
        throw new TypeError('effectId must be a non-empty string without NUL bytes')
    }
    const defaultSpec = Object.hasOwn(CAMERA_RENDERER_SPECS, effectId)
        ? CAMERA_RENDERER_SPECS[effectId]
        : undefined
    const opts = isPlainObject(input) ? input : {}
    const definition = ownProp(opts, 'definition')
    const shaders = ownProp(opts, 'shaders')
    const spec = ownOrDefault(opts, 'spec', defaultSpec)
    const problems = []
    if (!isPlainObject(definition)) {
        return { ok: false, problems: [`${effectId}: missing definition`] }
    }
    if (spec !== undefined && spec !== null && !isPlainObject(spec)) {
        return { ok: false, problems: [`${effectId}: invalid camera spec`] }
    }
    const rules = spec ?? {
        requiredVec3: ['rotation', 'translation'],
        requiredFloats: ['zoom'],
        forbiddenLegacy: [...COMMON_REMOVED_CAMERA_KEYS, 'cameraPosition'],
        rotationRange: [0, 360],
        requiredViewGlobals: ['viewMatrix'],
    }
    const listRule = (name) => {
        const value = ownProp(rules, name)
        if (value === undefined || value === null) return []
        if (!Array.isArray(value)) {
            problems.push(`${effectId}: spec.${name} must be an array`)
            return []
        }
        return ownArrayElements(value)
    }

    const rawCaps = ownProp(definition, 'capabilities')
    const caps = ownArrayElements(rawCaps)
    const hasCameraCap = caps.some(c => isPlainObject(c) && ownProp(c, 'id') === PROGRAM_CAMERA_CAPABILITY.id && ownProp(c, 'version') === PROGRAM_CAMERA_CAPABILITY.version)
    if (!hasCameraCap) {
        problems.push(`${effectId}: missing capability ${PROGRAM_CAMERA_CAPABILITY.id}@${PROGRAM_CAMERA_CAPABILITY.version}`)
    }

    const rawGlobals = ownProp(definition, 'globals')
    const globals = isPlainObject(rawGlobals) ? rawGlobals : {}
    for (const key of listRule('forbiddenLegacy')) {
        if (!isValidSpecKey(key)) {
            problems.push(`${effectId}: spec.forbiddenLegacy entries must be non-empty strings without NUL bytes`)
            continue
        }
        if (Object.hasOwn(globals, key)) {
            problems.push(`${effectId}: legacy camera control '${key}' must be removed`)
        }
    }

    for (const key of listRule('requiredVec3')) {
        if (!isValidSpecKey(key)) {
            problems.push(`${effectId}: spec.requiredVec3 entries must be non-empty strings without NUL bytes`)
            continue
        }
        const g = ownProp(globals, key)
        if (!isPlainObject(g) || ownProp(g, 'type') !== 'vec3') {
            problems.push(`${effectId}: missing vec3 parameter '${key}'`)
            continue
        }
        const ui = ownProp(g, 'ui')
        const control = isPlainObject(ui) ? ownProp(ui, 'control') : undefined
        if (control !== 'vector3') {
            problems.push(`${effectId}: vec3 parameter '${key}' must use ui.control "vector3" (got ${formatControl(control)})`)
        }
    }

    for (const key of listRule('requiredFloats')) {
        if (!isValidSpecKey(key)) {
            problems.push(`${effectId}: spec.requiredFloats entries must be non-empty strings without NUL bytes`)
            continue
        }
        const g = ownProp(globals, key)
        if (!isPlainObject(g) || ownProp(g, 'type') !== 'float') {
            problems.push(`${effectId}: missing float parameter '${key}'`)
        }
    }

    for (const key of listRule('requiredInts')) {
        if (!isValidSpecKey(key)) {
            problems.push(`${effectId}: spec.requiredInts entries must be non-empty strings without NUL bytes`)
            continue
        }
        const g = ownProp(globals, key)
        if (!isPlainObject(g) || ownProp(g, 'type') !== 'int') {
            problems.push(`${effectId}: missing int parameter '${key}'`)
        }
    }

    const rotationRange = ownProp(rules, 'rotationRange')
    if (rotationRange !== undefined && rotationRange !== null) {
        const validRange = Array.isArray(rotationRange) &&
            rotationRange.length === 2 &&
            Object.hasOwn(rotationRange, 0) &&
            Object.hasOwn(rotationRange, 1) &&
            typeof rotationRange[0] === 'number' &&
            typeof rotationRange[1] === 'number' &&
            Number.isFinite(rotationRange[0]) &&
            Number.isFinite(rotationRange[1]) &&
            rotationRange[0] < rotationRange[1]
        if (!validRange) {
            problems.push(`${effectId}: spec.rotationRange must be a [min, max] pair of finite numbers with min < max`)
        } else {
            const rotGlobal = ownProp(globals, 'rotation')
            if (isPlainObject(rotGlobal)) {
                const [min, max] = rotationRange
                const rotMin = ownProp(rotGlobal, 'min')
                const rotMax = ownProp(rotGlobal, 'max')
                if (rotMin !== min || rotMax !== max) {
                    problems.push(`${effectId}: rotation range must be [${min}, ${max}] (got [${formatValue(rotMin)}, ${formatValue(rotMax)}])`)
                }
            }
        }
    }

    const { glsl, wgsl } = collectBackendSources(shaders)
    if (!glsl) problems.push(`${effectId}: missing GLSL shader sources`)
    if (!wgsl) problems.push(`${effectId}: missing WGSL shader sources`)

    for (const uniform of listRule('requiredViewGlobals')) {
        if (!isValidSpecKey(uniform)) {
            problems.push(`${effectId}: spec.requiredViewGlobals entries must be non-empty strings without NUL bytes`)
            continue
        }
        const escaped = uniform.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const re = new RegExp(`\\b${escaped}\\b`)
        if (glsl && !re.test(glsl)) problems.push(`${effectId}: GLSL shader does not reference VIEW_GLOBALS uniform '${uniform}'`)
        if (wgsl && !re.test(wgsl)) problems.push(`${effectId}: WGSL shader does not reference VIEW_GLOBALS uniform '${uniform}'`)
    }

    if (wgsl && /\bclipPos\.y\s*=\s*-\s*clipPos\.y\b/.test(wgsl)) {
        problems.push(`${effectId}: WGSL shader contains a manual clipPos.y flip instead of runtime clip conversion`)
    }

    return { ok: problems.length === 0, problems }
}

export function readCameraRenderer(id, repoRoot = REPO_ROOT) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string without NUL bytes')
    }
    if (!isDirectory(repoRoot)) {
        throw new Error(`readCameraRenderer repoRoot must be an existing directory: ${repoRoot}`)
    }
    if (!CAMERA_RENDERER_IDS.includes(id)) throw new TypeError('Expected a catalog camera renderer')
    const dir = path.join(repoRoot, 'shaders/effects', id)
    const defPath = path.join(dir, 'definition.json')
    if (!isRegularFile(defPath)) {
        throw new Error(`Missing or invalid camera renderer definition: ${defPath}`)
    }
    if (id === 'render/renderLit3d') {
        for (const lang of ['glsl', 'wgsl']) {
            const shader = path.join(dir, lang, `renderLit3d.${lang}`)
            if (!isRegularFile(shader)) {
                throw new Error(`Missing or invalid renderLit3d ${lang.toUpperCase()} shader: ${shader}`)
            }
        }
    }
    const source = JSON.parse(fs.readFileSync(defPath, 'utf8'))
    if (!isPlainObject(source)) throw new Error(`${id} definition.json must be a JSON object: ${defPath}`)
    return { definition: { __proto__: null, ...source }, shaders: readShaderFiles(dir) }
}

export function auditCameraCatalog(repoRoot = REPO_ROOT) {
    const results = new Map()
    const failingIds = []
    for (const id of CAMERA_RENDERER_IDS) {
        const res = auditCameraRenderer(id, readCameraRenderer(id, repoRoot))
        results.set(id, res)
        if (!res.ok) failingIds.push(id)
    }
    failingIds.sort()
    return { ok: failingIds.length === 0, failingIds, results }
}

/**
 * Evaluate observed camera check failures against waves.json expectedFailures.camera.
 */
export function evaluateCameraFailures(failingIds, repoRoot = REPO_ROOT, waveFileOverride = null) {
    if (failingIds != null && (typeof failingIds === 'string' || typeof failingIds[Symbol.iterator] !== 'function')) {
        throw new TypeError('failingIds must be an iterable of effect IDs')
    }
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string without NUL bytes')
    }
    if (waveFileOverride !== null && waveFileOverride !== undefined && (typeof waveFileOverride !== 'object' || Array.isArray(waveFileOverride))) {
        throw new TypeError('waveFileOverride must be a plain object')
    }
    const collected = []
    if (Array.isArray(failingIds)) {
        for (let i = 0; i < failingIds.length; i++) {
            if (!Object.hasOwn(failingIds, i) || typeof failingIds[i] !== 'string' || !failingIds[i].trim() || failingIds[i].includes('\0')) {
                throw new TypeError('failingIds entries must be non-empty strings without NUL bytes')
            }
            collected.push(failingIds[i])
        }
    } else {
        for (const id of failingIds ?? []) {
            if (typeof id !== 'string' || !id.trim() || id.includes('\0')) {
                throw new TypeError('failingIds entries must be non-empty strings without NUL bytes')
            }
            collected.push(id)
        }
    }
    if (waveFileOverride === null && !isDirectory(repoRoot)) {
        throw new Error(`evaluateCameraFailures requires an existing repoRoot directory: ${repoRoot}`)
    }
    const waveFile = waveFileOverride ?? readW25Waves(repoRoot, W25_WAVES_RELATIVE)
    if (waveFile !== null && !isPlainObject(waveFile)) {
        throw new Error('evaluateCameraFailures wave file must be a JSON object')
    }
    const sorted = [...new Set(collected)].sort()
    const expectedFailures = ownProp(waveFile, 'expectedFailures')
    if (expectedFailures !== undefined && expectedFailures !== null && !isPlainObject(expectedFailures)) {
        throw new TypeError('evaluateCameraFailures waveFile.expectedFailures must be a plain object')
    }
    const rawExpectedCamera = ownProp(expectedFailures, 'camera')
    if (rawExpectedCamera !== undefined && rawExpectedCamera !== null && !Array.isArray(rawExpectedCamera)) {
        throw new TypeError('evaluateCameraFailures waveFile.expectedFailures.camera must be an array')
    }
    const expectedList = Array.isArray(rawExpectedCamera) ? ownArrayElements(rawExpectedCamera) : []
    for (const id of expectedList) {
        if (!isValidSpecKey(id)) {
            throw new TypeError('evaluateCameraFailures waveFile.expectedFailures.camera entries must be non-empty strings without NUL bytes')
        }
    }
    const expectedSet = new Set(expectedList)
    const unexpected = sorted.filter(id => !expectedSet.has(id))
    const expected = sorted.filter(id => expectedSet.has(id))
    const problems = waveFile
        ? evaluateCheckResults({ expectedFailures: { camera: expectedList } }, { camera: sorted })
        : unexpected.map(id => `camera: ${id} failed`)
    return { ok: problems.length === 0, unexpected, expected, problems }
}

/**
 * Mutation fixture: a flat Portable renderer that ignores the program camera
 * (declares no noisemaker/program-camera capability, reads no VIEW_GLOBALS,
 * and projects a world marker through its own fixed hardcoded camera).
 * Both the static camera audit and the dual-backend GPU camera check must
 * reject this fixture.
 */
export function createOwnCameraMutationEffect() {
    const glsl = `#version 300 es
precision highp float;
uniform vec2 resolution;
uniform vec3 markerPos;
out vec4 fragColor;
void main() {
    vec2 uv = (gl_FragCoord.xy - 0.5 * resolution) / resolution.y;
    // Own hardcoded camera at (0, 0, 3) looking down -Z with fov 60 deg.
    vec3 rel = markerPos - vec3(0.0, 0.0, 3.0);
    float tanHalf = 0.57735027;
    vec2 proj = rel.xy / (-rel.z * 2.0 * tanHalf);
    float dist = length(uv - proj);
    float lit = dist < 0.04 ? 1.0 : 0.0;
    fragColor = vec4(vec3(lit), 1.0);
}
`
    const wgsl = `struct Uniforms {
    resolution: vec2f,
    markerPos: vec3f,
}
@group(0) @binding(0) var<uniform> u: Uniforms;

@fragment
fn main(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let uv = (pos.xy - 0.5 * u.resolution) / u.resolution.y;
    let rel = u.markerPos - vec3f(0.0, 0.0, 3.0);
    let tanHalf = 0.57735027;
    let proj = rel.xy / (-rel.z * 2.0 * tanHalf);
    let dist = length(uv - proj);
    let lit = select(0.0, 1.0, dist < 0.04);
    return vec4f(vec3f(lit), 1.0);
}
`
    return {
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'Own Camera Mutation',
        namespace: 'user',
        func: 'ownCameraMutation',
        description: 'Mutation probe that reads its own fixed camera instead of the program camera',
        globals: {
            markerPos: {
                type: 'vec3',
                default: [0.3, 0.2, -0.25],
                uniform: 'markerPos',
                ui: { label: 'marker pos', control: 'vector3' },
            },
        },
        passes: {
            main: {
                program: 'main',
                inputs: {},
                uniforms: { markerPos: 'markerPos' },
                outputs: { fragColor: 'outputTex' },
            },
        },
        textures: {},
        shaders: {
            main: { glsl, wgsl },
        },
    }
}
