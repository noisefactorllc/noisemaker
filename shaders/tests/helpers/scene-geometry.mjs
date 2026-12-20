// Equivalent asymmetric, front-facing triangles in the two supported loaders.
// The fixtures offset X by 1/256 world unit so no diagonal edge passes
// exactly through sample centers in the full-frame and tiled comparisons.
export const triangleOBJ = [
    'v -1 -0.75 0', 'v 1 -0.75 0', 'v -0.25 1 0',
    'vt 0 0', 'vt 1 0', 'vt 0.375 1', 'vn 0 0 1',
    // parseOBJ reverses the authored face order.
    'f 1/1/1 3/3/1 2/2/1',
].join('\n')

export function triangleGLB() {
    const positions = new Float32Array([-1, -0.75, 0, 1, -0.75, 0, -0.25, 1, 0])
    const uv = new Float32Array([0, 0, 1, 0, 0.375, 1])
    const length = positions.byteLength + uv.byteLength
    const json = JSON.stringify({
        asset: { version: '2.0' },
        scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 } }] }],
        accessors: [
            { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1, -0.75, 0], max: [1, 1, 0] },
            { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' },
        ],
        bufferViews: [
            { buffer: 0, byteLength: positions.byteLength },
            { buffer: 0, byteOffset: positions.byteLength, byteLength: uv.byteLength },
        ],
        buffers: [{ byteLength: length }],
    })
    const header = new TextEncoder().encode(json.padEnd(Math.ceil(json.length / 4) * 4))
    const glb = new ArrayBuffer(28 + header.length + length)
    const view = new DataView(glb)
    for (const [i, value] of [0x46546c67, 2, glb.byteLength, header.length, 0x4e4f534a].entries()) {
        view.setUint32(i * 4, value, true)
    }
    new Uint8Array(glb, 20, header.length).set(header)
    view.setUint32(20 + header.length, length, true)
    view.setUint32(24 + header.length, 0x004e4942, true)
    const vertices = new Float32Array(glb, 28 + header.length)
    vertices.set(positions)
    vertices.set(uv, positions.length)
    return glb
}

const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isRecord(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)

function formatError(value, fallback) {
    if (value === undefined || value === null) return fallback
    try {
        return typeof value === 'symbol' ? Symbol.prototype.toString.call(value) : String(value)
    } catch {
        return '[unprintable]'
    }
}

function isFaceBuffer(value) {
    return Array.isArray(value) || (
        ArrayBuffer.isView(value) &&
        !(value instanceof DataView) &&
        !(value instanceof BigInt64Array) &&
        !(value instanceof BigUint64Array)
    )
}

function assertValidFaceBuffer(value, label, invalidMessage = `${label} must be a face buffer`) {
    if (ArrayBuffer.isView(value) && value.buffer?.detached) {
        throw new TypeError(`${label} must not use a detached ArrayBuffer`)
    }
    if (!isFaceBuffer(value)) {
        throw new TypeError(invalidMessage)
    }
    if (Array.isArray(value)) {
        for (let j = 0; j < value.length; j++) {
            if (!Object.prototype.hasOwnProperty.call(value, j)) {
                throw new RangeError(`${label} must not contain sparse holes`)
            }
        }
    }
}

export async function loadSceneTriangles(renderer) {
    if (!isRecord(renderer) || typeof renderer.loadOBJFromString !== 'function' || typeof renderer.loadGLTFFromString !== 'function') {
        throw new TypeError('loadSceneTriangles requires a renderer with loadOBJFromString and loadGLTFFromString')
    }
    const obj = await renderer.loadOBJFromString(triangleOBJ, 'mesh0')
    const gltf = await renderer.loadGLTFFromString(triangleGLB(), 'mesh7')
    for (const result of [obj, gltf]) {
        if (!ownProp(result, 'success') || ownProp(result, 'vertexCount') !== 3) {
            throw new Error(formatError(ownProp(result, 'error'), 'expected a complete triangle'))
        }
    }
}

// Exercise the instancing renderer using the fixture's authored transforms.
export function instanceGeometry(renderer, includePlane = false) {
    if (!isRecord(renderer) || !isRecord(renderer.sceneTree) || typeof renderer.sceneTree.getMeshNodes !== 'function') {
        throw new TypeError('instanceGeometry requires a renderer with sceneTree.getMeshNodes')
    }
    if (typeof includePlane !== 'boolean') {
        throw new TypeError('instanceGeometry includePlane must be a boolean')
    }
    const shapes = ['cone', 'capsule', 'icosphere', 'grid', 'loaded']
    if (includePlane) shapes.push('plane')
    const rawNodes = renderer.sceneTree.getMeshNodes()
    if (!Array.isArray(rawNodes)) {
        throw new TypeError('instanceGeometry sceneTree.getMeshNodes() must return an array')
    }
    for (let i = 0; i < rawNodes.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(rawNodes, i)) {
            throw new RangeError('instanceGeometry sceneTree.getMeshNodes() must not contain sparse holes')
        }
    }
    const meshes = rawNodes.filter(node => shapes.includes(ownProp(node, 'meshType')))
    const validated = []
    for (const [index, node] of meshes.entries()) {
        if (typeof node.getWorldMatrix !== 'function') {
            throw new TypeError(`instanceGeometry mesh node ${index} requires getWorldMatrix()`)
        }
        const matrix = node.getWorldMatrix()
        assertValidFaceBuffer(
            matrix,
            `instanceGeometry mesh node ${index} worldMatrix`,
            `instanceGeometry mesh node ${index} worldMatrix must be a 16-element numeric buffer`,
        )
        if (matrix.length !== 16) {
            throw new RangeError(`instanceGeometry mesh node ${index} worldMatrix must be a 16-element numeric buffer`)
        }
        for (let j = 0; j < 16; j++) {
            if (typeof matrix[j] !== 'number' || !Number.isFinite(matrix[j])) {
                throw new RangeError(`instanceGeometry mesh node ${index} worldMatrix[${j}] must be a finite number`)
            }
        }
        validated.push([node, new Float32Array(matrix), index])
    }
    for (const [node, worldMatrix, index] of validated) {
        node.instances = [{ worldMatrix, indexPath: [index] }]
    }
    return meshes.length
}

// Change the backing slot between faces, before the visible -Z face. The
// compiled scene must retain its snapshot until the next successful compile.
export async function replaceDuringExport(renderer, fixture, prepare, original) {
    if (!isRecord(renderer) || !isRecord(renderer.sceneRenderer) || typeof renderer.sceneRenderer.renderCubemapFace !== 'function') {
        throw new TypeError('replaceDuringExport requires a renderer with sceneRenderer.renderCubemapFace')
    }
    if (typeof prepare !== 'function') {
        throw new TypeError('replaceDuringExport requires a prepare function')
    }
    if (!Array.isArray(original) || original.length !== 6) {
        throw new TypeError('replaceDuringExport requires original to be a 6-face array')
    }
    for (let i = 0; i < 6; i++) {
        if (!Object.prototype.hasOwnProperty.call(original, i)) {
            throw new TypeError(`replaceDuringExport requires original[${i}] to be a face buffer`)
        }
        assertValidFaceBuffer(
            original[i],
            `replaceDuringExport original[${i}]`,
            `replaceDuringExport requires original[${i}] to be a face buffer`,
        )
    }
    if (typeof renderer.renderCubemap !== 'function') {
        throw new TypeError('replaceDuringExport requires renderer.renderCubemap()')
    }
    const sr = renderer.sceneRenderer
    const hadOwnDrawFace = Object.prototype.hasOwnProperty.call(sr, 'renderCubemapFace')
    const drawFace = sr.renderCubemapFace
    let draws = 0
    const read = async () => {
        if (typeof renderer.render !== 'function') {
            throw new TypeError('replaceDuringExport requires renderer.render()')
        }
        if (!isRecord(sr.backend) || typeof sr.backend.readPixels !== 'function') {
            throw new TypeError('replaceDuringExport requires sceneRenderer.backend.readPixels()')
        }
        await renderer.render(0.25)
        const pixelResult = await sr.backend.readPixels('scene_color')
        const data = ownProp(pixelResult, 'data')
        assertValidFaceBuffer(data, 'replaceDuringExport readPixels data')
        return data
    }
    const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])
    try {
        sr.renderCubemapFace = async function (...args) {
            if (++draws === 2) {
                const changed = triangleOBJ.replace('-0.25 1 0', '-0.25 -0.25 0')
                const result = await renderer.loadOBJFromString(changed, 'mesh0')
                if (!ownProp(result, 'success')) throw new Error(formatError(ownProp(result, 'error'), 'mesh replacement failed'))
            }
            return drawFace.apply(this, args)
        }
        const frames = await renderer.renderCubemap({ size: 64, time: 0.25 })
        if (!Array.isArray(frames) || frames.length !== 6) {
            throw new Error('loaded mesh changed within a cubemap')
        }
        for (let i = 0; i < 6; i++) {
            if (!Object.prototype.hasOwnProperty.call(frames, i)) {
                throw new TypeError(`replaceDuringExport cubemap frames[${i}] must not be sparse`)
            }
            assertValidFaceBuffer(ownProp(frames[i], 'data'), `replaceDuringExport cubemap frames[${i}].data`)
        }
        if (draws !== 6 || frames.some((frame, i) => !same(frame.data, original[i]))) {
            throw new Error('loaded mesh changed within a cubemap')
        }
    } finally {
        if (hadOwnDrawFace) sr.renderCubemapFace = drawFace
        else delete sr.renderCubemapFace
    }
    const frozen = new Uint8Array(await read())
    await prepare(fixture)
    const changed = await read()
    if (same(frozen, changed) || !changed.some((v, i) => i % 4 === 0 && v > 30)) {
        throw new Error('recompile failed to show the replacement')
    }
    const result = await renderer.loadOBJFromString(triangleOBJ, 'mesh0')
    if (!ownProp(result, 'success')) throw new Error(formatError(ownProp(result, 'error'), 'mesh restore failed'))
    await prepare(fixture)
    if (!same(frozen, await read())) throw new Error('recompiled original lost its pixels')
}

// The icosphere is invariant under a half turn about Y. An even number of
// stripes gives the seam and the opposite meridian the same expected pixels.
export function geometryViews() {
    const cases = []
    const add = (name, texture, child, light = '') => cases.push({
        name, geometryProbe: true,
        dsl: `search synth
migration 10
${texture}
scene(ambient: 0, ssao: 0, reflections: 0,
  camera(projection: "orthographic", height: 4),
  ${light}
  ${child}).write(o0)
render(o0)`,
    })
    for (const sign of [1, -1]) {
        const texture = 'gradient(type: fourCorners, color1: #ff0000, color2: #00ff00, color3: #0000ff, color4: #ffff00).write(o1)'
        const tail = `width: 2, height: 2, scale: [${sign}, 1, 1]).material(surface(o1).emit(strength: 1))`
        add('grid-uv-' + sign, texture, 'mesh("grid", segX: 4, segY: 4, ' + tail)
        add('plane-uv-' + sign, texture, 'mesh("plane", rot: [90, 0, 0], ' + tail)
        const sphere = `mesh("icosphere", subdivisions: 3, rot: [0, ${90 * sign}, 0])`
        add('wrap-' + sign,
            'gradient(type: linear, rotation: 90, colorCount: 2, color1: #ff0000, color2: #0000ff).write(o1)',
            sphere + '.material(surface(o1, uvScale: [4, 1], uvOffset: [osc(type: sine, min: 0.5, max: 0.515625, speed: 1), 0]).emit(strength: 1))')
        add('highlight-' + sign, '', sphere + '.material(solid(color: [0.8, 0.6, 0.3]).pbr(roughness: 0.4))',
            'light(type: "directional", dir: [osc(type: sine, min: 0.25, max: 0.75, speed: 1), -0.2, -1], intensity: 3),')
    }
    return cases
}
