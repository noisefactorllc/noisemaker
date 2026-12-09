function particleTexture(graph) {
    const textures = [...graph.textures].filter(([id]) => /^global_xyz_(node|id)_/.test(id))
    if (textures.length !== 1) {
        throw new Error('A matched workload must have one scoped particle texture')
    }
    return textures[0]
}

function matchParticleGraph(graph, stateSize) {
    const [, texture] = particleTexture(graph)
    const scope = texture.width?.param
    if (typeof scope !== 'string' || !scope.startsWith('stateSize_') || texture.height?.param !== scope) {
        throw new Error('The particle texture must use the same scoped size on both axes')
    }
    const passes = graph.passes.filter(({ uniforms }) => uniforms && Object.hasOwn(uniforms, scope))
    if (!passes.some(({ uniforms }) => uniforms[scope] === stateSize)) {
        throw new Error('The compiled graph does not contain the authored particle size')
    }
    for (const { uniforms } of passes) {
        uniforms[scope] = stateSize
        if (Object.hasOwn(uniforms, 'stateSize')) uniforms.stateSize = stateSize
    }
}

export function installMatchedParticleWorkload(renderer, stateSize) {
    const createRuntime = renderer._createRuntime
    renderer._createRuntime = async function (dsl, options) {
        matchParticleGraph(options.graph, stateSize)
        const pipeline = await createRuntime.call(this, dsl, options)
        const compilePrograms = pipeline.compilePrograms
        pipeline.compilePrograms = function (graph) {
            if (graph) matchParticleGraph(graph, stateSize)
            return compilePrograms.call(this, graph)
        }
        return pipeline
    }
}

export function readMatchedParticleCount(pipeline, stateSize) {
    const [id] = particleTexture(pipeline.graph)
    const surface = pipeline.surfaces.get(id.slice('global_'.length))
    const texture = pipeline.backend.textures.get(surface?.read)
    if (!texture || texture.width !== stateSize || texture.height !== stateSize) {
        throw new Error(`Expected a ${stateSize}x${stateSize} particle texture, got ${texture?.width}x${texture?.height}`)
    }
    return texture.width * texture.height
}
