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

/**
 * Audit all five camera renderers in the catalog.
 */
export function auditCameraCatalog(repoRoot = REPO_ROOT) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string without NUL bytes')
    }
    if (!isDirectory(repoRoot)) {
        throw new Error(`auditCameraCatalog repoRoot must be an existing directory: ${repoRoot}`)
    }
    const results = new Map()
    const failingIds = []
    for (const id of CAMERA_RENDERER_IDS) {
        const dir = path.join(repoRoot, 'shaders/effects', id)
        const defPath = path.join(dir, 'definition.json')
        if (!isRegularFile(defPath)) {
            throw new Error(`Missing or invalid camera renderer definition: ${defPath}`)
        }
        const definition = JSON.parse(fs.readFileSync(defPath, 'utf8'))
        const shaders = readShaderFiles(dir)
        const res = auditCameraRenderer(id, { definition, shaders })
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

/**
 * Reference 1.x meshRender fixture (with 1.x's exact transposed mat3 rotation
 * matrices, posX/posY, viewScale, and fixed viewDir=(0,0,1)) for live GPU
 * verification of the c(x) = -x migration on both WebGL2 and WebGPU.
 */
export function createLegacy1xMeshRenderEffect() {
    const clearGlsl = `#version 300 es
precision highp float;
uniform vec3 bgColor;
uniform float bgAlpha;
out vec4 fragColor;
void main() { fragColor = vec4(bgColor, bgAlpha); }
`
    const clearWgsl = `struct Uniforms { bgColor: vec3<f32>, bgAlpha: f32 };
@group(0) @binding(0) var<uniform> u: Uniforms;
@fragment
fn main() -> @location(0) vec4<f32> { return vec4<f32>(u.bgColor, u.bgAlpha); }
`
    const vertGlsl = `#version 300 es
precision highp float;
uniform sampler2D meshPositions;
uniform sampler2D meshNormals;
uniform vec2 resolution;
uniform float aspect;
uniform float meshScale;
uniform float offsetX;
uniform float offsetY;
uniform float offsetZ;
uniform float rotateX;
uniform float rotateY;
uniform float rotateZ;
uniform float viewScale;
uniform float posX;
uniform float posY;
out vec3 vNormal;
mat3 rotationX(float angle) {
    float c = cos(angle); float s = sin(angle);
    return mat3(1.0, 0.0, 0.0, 0.0, c, -s, 0.0, s, c);
}
mat3 rotationY(float angle) {
    float c = cos(angle); float s = sin(angle);
    return mat3(c, 0.0, s, 0.0, 1.0, 0.0, -s, 0.0, c);
}
mat3 rotationZ(float angle) {
    float c = cos(angle); float s = sin(angle);
    return mat3(c, -s, 0.0, s, c, 0.0, 0.0, 0.0, 1.0);
}
void main() {
    ivec2 texSize = textureSize(meshPositions, 0);
    int x = gl_VertexID % texSize.x;
    int y = gl_VertexID / texSize.x;
    vec3 position = texelFetch(meshPositions, ivec2(x, y), 0).xyz * meshScale + vec3(offsetX, offsetY, offsetZ);
    vec3 normal = texelFetch(meshNormals, ivec2(x, y), 0).xyz;
    float deg2rad = 3.14159265 / 180.0;
    mat3 rot = rotationZ(rotateZ * deg2rad) * rotationY(rotateY * deg2rad) * rotationX(rotateX * deg2rad);
    vec3 rotatedPos = rot * position;
    vec3 rotatedNormal = rot * normal;
    rotatedPos.x += posX;
    rotatedPos.y += posY;
    vec2 clipPos = rotatedPos.xy * viewScale;
    clipPos.x /= aspect;
    float ndcZ = (-rotatedPos.z + 10.0) / 20.0 * 2.0 - 1.0;
    gl_Position = vec4(clipPos, ndcZ, 1.0);
    vNormal = rotatedNormal;
}
`
    const fragGlsl = `#version 300 es
precision highp float;
uniform vec3 lightDirection;
uniform vec3 diffuseColor;
uniform float diffuseIntensity;
uniform vec3 specularColor;
uniform float specularIntensity;
uniform float shininess;
uniform vec3 ambientColor;
uniform float rimIntensity;
uniform float rimPower;
uniform vec3 meshColor;
in vec3 vNormal;
out vec4 fragColor;
void main() {
    vec3 normal = normalize(vNormal);
    vec3 lightDir = normalize(lightDirection);
    vec3 viewDir = vec3(0.0, 0.0, 1.0);
    vec3 ambient = ambientColor * meshColor;
    vec3 diffuse = diffuseColor * max(dot(normal, lightDir), 0.0) * meshColor * diffuseIntensity;
    vec3 halfDir = normalize(lightDir + viewDir);
    vec3 specular = specularColor * pow(max(dot(halfDir, normal), 0.0), shininess) * specularIntensity;
    vec3 rimLight = vec3(pow(1.0 - max(dot(normal, viewDir), 0.0), rimPower)) * rimIntensity;
    vec3 color = pow(ambient + diffuse + specular + rimLight, vec3(1.0 / 2.2));
    fragColor = vec4(color, 1.0);
}
`
    const wgsl = `struct Uniforms {
    resolution: vec2<f32>,
    aspect: f32,
    meshScale: f32,
    offsetX: f32,
    offsetY: f32,
    offsetZ: f32,
    rotateX: f32,
    rotateY: f32,
    rotateZ: f32,
    viewScale: f32,
    posX: f32,
    posY: f32,
    lightDirection: vec3<f32>,
    diffuseColor: vec3<f32>,
    diffuseIntensity: f32,
    specularColor: vec3<f32>,
    specularIntensity: f32,
    shininess: f32,
    ambientColor: vec3<f32>,
    rimIntensity: f32,
    rimPower: f32,
    meshColor: vec3<f32>,
};
struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) @interpolate(perspective, center) normal: vec3<f32>,
};
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var meshPositions: texture_2d<f32>;
@group(0) @binding(2) var meshNormals: texture_2d<f32>;
fn rotationX(angle: f32) -> mat3x3<f32> {
    let c = cos(angle); let s = sin(angle);
    return mat3x3<f32>(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, c, -s), vec3<f32>(0.0, s, c));
}
fn rotationY(angle: f32) -> mat3x3<f32> {
    let c = cos(angle); let s = sin(angle);
    return mat3x3<f32>(vec3<f32>(c, 0.0, s), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(-s, 0.0, c));
}
fn rotationZ(angle: f32) -> mat3x3<f32> {
    let c = cos(angle); let s = sin(angle);
    return mat3x3<f32>(vec3<f32>(c, -s, 0.0), vec3<f32>(s, c, 0.0), vec3<f32>(0.0, 0.0, 1.0));
}
@vertex
fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
    var out: VertexOutput;
    let texSize = textureDimensions(meshPositions, 0);
    let texWidth = i32(texSize.x);
    let vid = i32(vertexIndex);
    let x = vid % texWidth;
    let y = vid / texWidth;
    let position = textureLoad(meshPositions, vec2<i32>(x, y), 0).xyz * u.meshScale + vec3<f32>(u.offsetX, u.offsetY, u.offsetZ);
    let normal = textureLoad(meshNormals, vec2<i32>(x, y), 0).xyz;
    let deg2rad = 3.14159265 / 180.0;
    let rot = rotationZ(u.rotateZ * deg2rad) * rotationY(u.rotateY * deg2rad) * rotationX(u.rotateX * deg2rad);
    var rotatedPos = rot * position;
    let rotatedNormal = rot * normal;
    rotatedPos.x = rotatedPos.x + u.posX;
    rotatedPos.y = rotatedPos.y + u.posY;
    var clipPos = rotatedPos.xy * u.viewScale;
    clipPos.x = clipPos.x / u.aspect;
    clipPos.y = -clipPos.y;
    let ndcZ = (-rotatedPos.z + 10.0) / 20.0;
    out.position = vec4<f32>(clipPos, ndcZ, 1.0);
    out.normal = rotatedNormal;
    return out;
}
@fragment
fn main(in: VertexOutput) -> @location(0) vec4<f32> {
    let normal = normalize(in.normal);
    let lightDir = normalize(u.lightDirection);
    let viewDir = vec3<f32>(0.0, 0.0, 1.0);
    let ambient = u.ambientColor * u.meshColor;
    let diffuse = u.diffuseColor * max(dot(normal, lightDir), 0.0) * u.meshColor * u.diffuseIntensity;
    let halfDir = normalize(lightDir + viewDir);
    let specular = u.specularColor * pow(max(dot(halfDir, normal), 0.0), u.shininess) * u.specularIntensity;
    let rimLight = vec3<f32>(pow(1.0 - max(dot(normal, viewDir), 0.0), u.rimPower)) * u.rimIntensity;
    let color = pow(ambient + diffuse + specular + rimLight, vec3<f32>(1.0 / 2.2));
    return vec4<f32>(color, 1.0);
}
`
    return {
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'Legacy Mesh Render Ref',
        namespace: 'user',
        func: 'legacyMeshRef',
        description: 'Reference 1.x meshRender math for migration equivalence verification',
        globals: {
            scale: { type: 'float', default: 1, min: 0.01, max: 10, uniform: 'meshScale' },
            offsetX: { type: 'float', default: 0, min: -5, max: 5, uniform: 'offsetX' },
            offsetY: { type: 'float', default: 0, min: -5, max: 5, uniform: 'offsetY' },
            offsetZ: { type: 'float', default: 0, min: -5, max: 5, uniform: 'offsetZ' },
            rotateX: { type: 'float', default: 0, min: -180, max: 180, uniform: 'rotateX' },
            rotateY: { type: 'float', default: 0, min: -180, max: 180, uniform: 'rotateY' },
            rotateZ: { type: 'float', default: 0, min: -180, max: 180, uniform: 'rotateZ' },
            viewScale: { type: 'float', default: 1, min: 0.1, max: 10, uniform: 'viewScale' },
            posX: { type: 'float', default: 0, min: -10, max: 10, uniform: 'posX' },
            posY: { type: 'float', default: 0, min: -10, max: 10, uniform: 'posY' },
            lightDirection: { type: 'vec3', default: [0.5, 0.7, 0.5], uniform: 'lightDirection' },
            diffuseColor: { type: 'color', default: [1, 1, 1], uniform: 'diffuseColor' },
            diffuseIntensity: { type: 'float', default: 0.7, uniform: 'diffuseIntensity' },
            specularColor: { type: 'color', default: [1, 1, 1], uniform: 'specularColor' },
            specularIntensity: { type: 'float', default: 0.3, uniform: 'specularIntensity' },
            shininess: { type: 'float', default: 32, uniform: 'shininess' },
            ambientColor: { type: 'color', default: [0.1, 0.1, 0.1], uniform: 'ambientColor' },
            rimIntensity: { type: 'float', default: 0.15, uniform: 'rimIntensity' },
            rimPower: { type: 'float', default: 3, uniform: 'rimPower' },
            meshColor: { type: 'color', default: [0.8, 0.8, 0.8], uniform: 'meshColor' },
            bgColor: { type: 'color', default: [0.1, 0.1, 0.15], uniform: 'bgColor' },
            bgAlpha: { type: 'float', default: 1, uniform: 'bgAlpha' },
        },
        passes: {
            clear: {
                program: 'clear',
                inputs: {},
                uniforms: { bgColor: 'bgColor', bgAlpha: 'bgAlpha' },
                outputs: { fragColor: 'outputTex' },
            },
            render: {
                program: 'render',
                drawMode: 'triangles',
                count: 'input',
                blend: false,
                inputs: {
                    inputTex: 'inputTex',
                    meshPositions: 'global_mesh0_positions',
                    meshNormals: 'global_mesh0_normals',
                },
                uniforms: {
                    meshScale: 'meshScale',
                    offsetX: 'offsetX',
                    offsetY: 'offsetY',
                    offsetZ: 'offsetZ',
                    rotateX: 'rotateX',
                    rotateY: 'rotateY',
                    rotateZ: 'rotateZ',
                    viewScale: 'viewScale',
                    posX: 'posX',
                    posY: 'posY',
                    lightDirection: 'lightDirection',
                    diffuseColor: 'diffuseColor',
                    diffuseIntensity: 'diffuseIntensity',
                    specularColor: 'specularColor',
                    specularIntensity: 'specularIntensity',
                    shininess: 'shininess',
                    ambientColor: 'ambientColor',
                    rimIntensity: 'rimIntensity',
                    rimPower: 'rimPower',
                    meshColor: 'meshColor',
                },
                outputs: { fragColor: 'outputTex' },
            },
        },
        textures: {},
        cooperatingGroups: [
            {
                group: 'mesh',
                role: 'reader',
                resources: {
                    global_mesh0_positions: 'read',
                    global_mesh0_normals: 'read',
                },
            },
        ],
        shaders: {
            clear: { glsl: clearGlsl, wgsl: clearWgsl },
            render: { vertex: vertGlsl, fragment: fragGlsl, wgsl },
        },
    }
}

/**
 * Reference 1.x renderLit3d fixture (with 1.x's exact cameraPosition ray setup,
 * unrotated lightDirection, and orbitSpeed) for live GPU verification of the
 * renderLit3d camera migration on both WebGL2 and WebGPU.
 */
export function createLegacy1xRenderLit3dEffect(repoRoot = REPO_ROOT) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string without NUL bytes')
    }
    if (!isDirectory(repoRoot)) {
        throw new Error(`createLegacy1xRenderLit3dEffect repoRoot must be an existing directory: ${repoRoot}`)
    }
    const dir = path.join(repoRoot, 'shaders/effects/render/renderLit3d')
    const defPath = path.join(dir, 'definition.json')
    const glslPath = path.join(dir, 'glsl/renderLit3d.glsl')
    const wgslPath = path.join(dir, 'wgsl/renderLit3d.wgsl')
    if (!isRegularFile(defPath)) {
        throw new Error(`Missing or invalid renderLit3d definition: ${defPath}`)
    }
    if (!isRegularFile(glslPath)) {
        throw new Error(`Missing or invalid renderLit3d GLSL shader: ${glslPath}`)
    }
    if (!isRegularFile(wgslPath)) {
        throw new Error(`Missing or invalid renderLit3d WGSL shader: ${wgslPath}`)
    }
    const currentDef = JSON.parse(fs.readFileSync(defPath, 'utf8'))
    if (!isPlainObject(currentDef)) {
        throw new Error(`renderLit3d definition.json must be a JSON object: ${defPath}`)
    }
    const currentGlsl = fs.readFileSync(glslPath, 'utf8')
    const currentWgsl = fs.readFileSync(wgslPath, 'utf8')

    const glslStart = currentGlsl.indexOf('const float TAU')
    const glslEnd = currentGlsl.indexOf('// Prevent FMA contraction')
    if (glslStart < 0 || glslEnd <= glslStart) {
        throw new Error('Could not extract shared GLSL raymarcher from render/renderLit3d')
    }
    const glslMiddle = currentGlsl.slice(glslStart, glslEnd)

    const wgslStart = currentWgsl.indexOf('const TAU: f32')
    const wgslEnd = currentWgsl.indexOf('// Prevent FMA contraction')
    if (wgslStart < 0 || wgslEnd <= wgslStart) {
        throw new Error('Could not extract shared WGSL raymarcher from render/renderLit3d')
    }
    const wgslMiddle = currentWgsl.slice(wgslStart, wgslEnd)

    const glsl = `#version 300 es
precision highp float;

uniform vec2 resolution;
uniform vec2 tileOffset;
uniform vec2 fullResolution;
uniform float time;
uniform float threshold;
uniform int invert;
uniform int volumeSize;
uniform int shape;
uniform int orbitSpeed;
uniform vec3 cameraPosition;
uniform vec3 bgColor;
uniform float bgAlpha;
uniform sampler2D volumeCache;
uniform vec3 lightDirection;
uniform vec3 diffuseColor;
uniform float diffuseIntensity;
uniform vec3 specularColor;
uniform float specularIntensity;
uniform float shininess;
uniform vec3 ambientColor;
uniform float rimIntensity;
uniform float rimPower;

layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 geoOut;

${glslMiddle}
void main() {
    vec2 fullRes = fullResolution.x > 0.0 ? fullResolution : resolution;
    if (fullRes.x < 1.0) fullRes = vec2(1024.0, 1024.0);
    vec2 globalCoord = gl_FragCoord.xy + tileOffset;
    vec2 uv = (globalCoord - 0.5 * fullRes) / fullRes.y;
    vec3 ro = cameraPosition * 3.5;
    vec3 forward = length(ro) < 0.001 ? vec3(0.0, 0.0, -1.0) : normalize(-ro);
    vec3 worldUp = vec3(0.0, 1.0, 0.0);
    if (abs(dot(forward, worldUp)) > 0.999) {
        worldUp = vec3(0.0, 0.0, sign(forward.y));
    }
    vec3 right = normalize(cross(forward, worldUp));
    vec3 up = cross(right, forward);
    vec3 rd = normalize(forward + uv.x * right + uv.y * up);
    vec3 worldLightDir = normalize(lightDirection);
    float angle = -time * TAU * float(orbitSpeed);
    float c = cos(angle);
    float s = sin(angle);
    vec3 roVol = vec3(ro.x * c + ro.z * s, ro.y, -ro.x * s + ro.z * c);
    vec3 rdVol = vec3(rd.x * c + rd.z * s, rd.y, -rd.x * s + rd.z * c);
    vec3 color;
    vec3 normal = vec3(0.0, 0.0, 1.0);
    float depth = 1.0;
    float alpha = 1.0;
    IsoHit hit = raymarch(roVol, rdVol);
    if (hit.hit) {
        normal = hit.atBoundary ? calcBoundaryNormal(hit.pos) : calcNormal(hit.pos);
        normal = vec3(normal.x * c - normal.z * s, normal.y, normal.x * s + normal.z * c);
        color = shade(hit.pos, normal, rd, worldLightDir);
        depth = hit.dist / MAX_DIST;
    } else {
        color = bgColor;
        alpha = bgAlpha;
    }
    color = pow(color, vec3(1.0 / 2.2));
    fragColor = vec4(color, alpha);
    geoOut = vec4(normal * 0.5 + 0.5, depth);
}
`

    const wgsl = `struct Uniforms {
    resolution: vec2f,
    tileOffset: vec2f,
    fullResolution: vec2f,
    time: f32,
    threshold: f32,
    volumeSize: i32,
    invert: i32,
    shape: i32,
    orbitSpeed: i32,
    cameraPosition: vec3f,
    bgAlpha: f32,
    bgColor: vec3f,
    diffuseIntensity: f32,
    lightDirection: vec3f,
    specularIntensity: f32,
    diffuseColor: vec3f,
    shininess: f32,
    specularColor: vec3f,
    rimIntensity: f32,
    ambientColor: vec3f,
    rimPower: f32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var volumeCache: texture_2d<f32>;

struct VertexOutput {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
}

@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
    let positions = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
    let pos = positions[vertexIndex];
    var output: VertexOutput;
    output.position = vec4f(pos, 0.0, 1.0);
    output.uv = pos * 0.5 + 0.5;
    return output;
}

struct FragmentOutput {
    @location(0) color: vec4f,
    @location(1) geo: vec4f,
}

${wgslMiddle}
@fragment
fn fragmentMain(input: VertexOutput) -> FragmentOutput {
    var fullRes = select(u.resolution, u.fullResolution, u.fullResolution.x > 0.0);
    if (fullRes.x < 1.0) { fullRes = vec2f(1024.0, 1024.0); }
    let uv = ((input.position.xy + u.tileOffset) - 0.5 * fullRes) / fullRes.y;
    let ro = u.cameraPosition * 3.5;
    var forward: vec3f;
    if (length(ro) < 0.001) { forward = vec3f(0.0, 0.0, -1.0); } else { forward = normalize(-ro); }
    var worldUp = vec3f(0.0, 1.0, 0.0);
    if (abs(dot(forward, worldUp)) > 0.999) { worldUp = vec3f(0.0, 0.0, sign(forward.y)); }
    let right = normalize(cross(forward, worldUp));
    let up = cross(right, forward);
    let rd = normalize(forward + uv.x * right + uv.y * up);
    let worldLightDir = normalize(u.lightDirection);
    let angle = -u.time * TAU * f32(u.orbitSpeed);
    let c = cos(angle);
    let s = sin(angle);
    let roVol = vec3f(ro.x * c + ro.z * s, ro.y, -ro.x * s + ro.z * c);
    let rdVol = vec3f(rd.x * c + rd.z * s, rd.y, -rd.x * s + rd.z * c);
    var color: vec3f;
    var normal = vec3f(0.0, 0.0, 1.0);
    var depth = 1.0;
    var alpha = 1.0;
    let hit = raymarch(roVol, rdVol);
    if (hit.hit) {
        if (hit.atBoundary) { normal = calcBoundaryNormal(hit.pos); } else { normal = calcNormal(hit.pos); }
        normal = vec3f(normal.x * c - normal.z * s, normal.y, normal.x * s + normal.z * c);
        color = shade(hit.pos, normal, rd, worldLightDir);
        depth = hit.dist / MAX_DIST;
    } else {
        color = u.bgColor;
        alpha = u.bgAlpha;
    }
    color = pow(color, vec3f(1.0 / 2.2));
    var out: FragmentOutput;
    out.color = vec4f(color, alpha);
    out.geo = vec4f(normal * 0.5 + 0.5, depth);
    return out;
}
`

    const rawGlobals = ownProp(currentDef, 'globals')
    const globals = isPlainObject(rawGlobals) ? { ...rawGlobals } : {}
    delete globals.rotation
    delete globals.translation
    delete globals.zoom
    globals.cameraPosition = {
        type: 'vec3',
        default: [0, 0.1425, 1],
        min: -1,
        max: 1,
        uniform: 'cameraPosition',
        ui: { label: 'camera pos', control: 'vector3' },
    }
    const rawLightDirection = ownProp(globals, 'lightDirection')
    globals.lightDirection = {
        ...(isPlainObject(rawLightDirection) ? rawLightDirection : {}),
        default: [0.5, 0.5, 1],
    }

    return {
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'Legacy RenderLit3D Ref',
        namespace: 'user',
        func: 'legacyLitRef',
        description: 'Reference 1.x renderLit3d math for migration equivalence verification',
        globals,
        passes: ownProp(currentDef, 'passes'),
        textures: ownProp(currentDef, 'textures'),
        outputTex3d: ownProp(currentDef, 'outputTex3d'),
        outputGeo: ownProp(currentDef, 'outputGeo'),
        shaders: {
            renderLit3d: { glsl, wgsl },
        },
    }
}
