const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isRecord(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)

function isNumericBuffer(value) {
    return Array.isArray(value) || (
        ArrayBuffer.isView(value) &&
        !(value instanceof DataView) &&
        !(value instanceof BigInt64Array) &&
        !(value instanceof BigUint64Array)
    )
}

function assertFiniteFrame(frame, label, expectedLength = null) {
    if (ArrayBuffer.isView(frame) && frame.buffer?.detached) {
        throw new TypeError(`${label} must not use a detached ArrayBuffer`)
    }
    if (!isNumericBuffer(frame) || frame.length === 0) {
        throw new TypeError(`${label} must be a non-empty pixel buffer`)
    }
    if (expectedLength !== null && frame.length !== expectedLength) {
        throw new RangeError(`${label} length (${frame.length}) does not match reference length (${expectedLength})`)
    }
    const isArray = Array.isArray(frame)
    for (let i = 0; i < frame.length; i++) {
        if ((isArray && !Object.prototype.hasOwnProperty.call(frame, i)) || typeof frame[i] !== 'number' || !Number.isFinite(frame[i])) {
            throw new RangeError(`${label} contains non-finite pixel value at index ${i}`)
        }
    }
}

/** Keep the phase (and the audio bands, if present) fixed while moving the view. */
export async function checkCollectionCamera(renderer, data, reference, draw) {
    if (!isRecord(renderer) || !renderer.camera || typeof renderer.camera.toJSON !== 'function') {
        throw new TypeError('checkCollectionCamera requires a renderer with camera.toJSON()')
    }
    const definition = ownProp(data, 'definition')
    const shaders = ownProp(data, 'shaders')
    if (!isRecord(definition) || !isRecord(shaders)) {
        throw new TypeError('checkCollectionCamera requires data with definition and shaders objects')
    }
    if (typeof draw !== 'function') {
        throw new TypeError('checkCollectionCamera requires a draw function')
    }
    const capabilities = ownProp(definition, 'capabilities')
    if (capabilities !== undefined && !Array.isArray(capabilities)) {
        throw new TypeError('checkCollectionCamera definition.capabilities must be an array')
    }
    let declared = false
    if (Array.isArray(capabilities)) {
        for (let i = 0; i < capabilities.length; i++) {
            if (!Object.prototype.hasOwnProperty.call(capabilities, i)) {
                throw new TypeError('checkCollectionCamera definition.capabilities must not contain sparse holes')
            }
            const c = capabilities[i]
            if (ownProp(c, 'id') === 'noisemaker/program-camera' && ownProp(c, 'version') === 1) {
                declared = true
            }
        }
    }
    const spatial = Object.values(shaders).some(stage => ['glsl', 'wgsl', 'vertex', 'fragment'].some(key => {
        const source = ownProp(stage, key)
        return typeof source === 'string' && source.includes('viewMatrix')
    }))
    if (Boolean(declared) !== spatial) throw new Error('Program camera declaration and shader disagree')
    if (!spatial) return
    assertFiniteFrame(reference, 'reference')

    const original = renderer.camera.toJSON()
    if (!isRecord(original)) {
        throw new TypeError('checkCollectionCamera renderer.camera.toJSON() must return an object')
    }
    try {
        for (const pose of [{ pos: [1.02, 0.58, 4.62], up: [0.12, 1, -0.07] }, { fov: 48 }]) {
            renderer.camera = { ...original, ...pose }
            const moved = await draw(0.31)
            assertFiniteFrame(moved, 'moved frame', reference.length)
            if (!moved.some((value, i) => value !== reference[i])) throw new Error('Camera did not move the image')
        }
    } finally {
        renderer.camera = original
    }
    const restored = await draw(0.31)
    assertFiniteFrame(restored, 'restored frame', reference.length)
    if (restored.some((value, i) => value !== reference[i])) throw new Error('Default shot changed after restoring camera')
}
