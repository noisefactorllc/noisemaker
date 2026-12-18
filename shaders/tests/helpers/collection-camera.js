function isNumericBuffer(value) {
    return Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView))
}

function assertFiniteFrame(frame, label, expectedLength = null) {
    if (!isNumericBuffer(frame) || frame.length === 0) {
        throw new TypeError(`${label} must be a non-empty pixel buffer`)
    }
    if (expectedLength !== null && frame.length !== expectedLength) {
        throw new RangeError(`${label} length (${frame.length}) does not match reference length (${expectedLength})`)
    }
    for (let i = 0; i < frame.length; i++) {
        if (typeof frame[i] !== 'number' || !Number.isFinite(frame[i])) {
            throw new RangeError(`${label} contains non-finite pixel value at index ${i}`)
        }
    }
}

/** Keep the phase (and the audio bands, if present) fixed while moving the view. */
export async function checkCollectionCamera(renderer, data, reference, draw) {
    if (!renderer || typeof renderer !== 'object' || !renderer.camera || typeof renderer.camera.toJSON !== 'function') {
        throw new TypeError('checkCollectionCamera requires a renderer with camera.toJSON()')
    }
    if (!data || typeof data !== 'object' || !data.definition || typeof data.definition !== 'object' ||
        !data.shaders || typeof data.shaders !== 'object') {
        throw new TypeError('checkCollectionCamera requires data with definition and shaders objects')
    }
    if (typeof draw !== 'function') {
        throw new TypeError('checkCollectionCamera requires a draw function')
    }
    const declared = data.definition.capabilities?.some(c => c.id === 'noisemaker/program-camera' && c.version === 1)
    const spatial = Object.values(data.shaders).some(stage => stage?.glsl?.includes('viewMatrix'))
    if (Boolean(declared) !== spatial) throw new Error('Program camera declaration and shader disagree')
    if (!spatial) return
    assertFiniteFrame(reference, 'reference')

    const original = renderer.camera.toJSON()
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
