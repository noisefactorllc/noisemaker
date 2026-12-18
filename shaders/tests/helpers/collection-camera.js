/** Keep the phase (and the audio bands, if present) fixed while moving the view. */
export async function checkCollectionCamera(renderer, data, reference, draw) {
    const declared = data.definition.capabilities?.some(c => c.id === 'noisemaker/program-camera' && c.version === 1)
    const spatial = Object.values(data.shaders).some(stage => stage.glsl?.includes('viewMatrix'))
    if (Boolean(declared) !== spatial) throw new Error('Program camera declaration and shader disagree')
    if (!spatial) return

    const original = renderer.camera.toJSON()
    try {
        for (const pose of [{ pos: [1.02, 0.58, 4.62], up: [0.12, 1, -0.07] }, { fov: 48 }]) {
            renderer.camera = { ...original, ...pose }
            const moved = await draw(0.31)
            if (!moved.some((value, i) => value !== reference[i])) throw new Error('Camera did not move the image')
        }
    } finally {
        renderer.camera = original
    }
    const restored = await draw(0.31)
    if (restored.some((value, i) => value !== reference[i])) throw new Error('Default shot changed after restoring camera')
}
