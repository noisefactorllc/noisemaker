function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function formatValue(value) {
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

function assertPositiveSafeInt(value, name) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
        throw new RangeError(`${name} must be a positive safe integer (got ${formatValue(value)})`)
    }
    if (!Number.isSafeInteger(value * value)) {
        throw new RangeError(`${name}*${name} exceeds safe integer range (got ${formatValue(value)})`)
    }
}

function particleTexture(graph) {
    if (!graph || typeof graph !== 'object' || Array.isArray(graph)) {
        throw new TypeError('matched particle workload requires a graph object')
    }
    const graphTextures = ownProp(graph, 'textures')
    if (!graphTextures || typeof graphTextures === 'string' || typeof graphTextures[Symbol.iterator] !== 'function') {
        throw new TypeError('matched particle workload requires an iterable graph.textures collection')
    }
    const textures = []
    const collect = (entry) => {
        if (!Array.isArray(entry) || entry.length < 2 || !Object.hasOwn(entry, 0) || !Object.hasOwn(entry, 1)) return
        const [id, texture] = entry
        if (typeof id === 'string' && !id.includes('\0') && /^global_xyz_(node|id)_/.test(id)) {
            textures.push([id, texture])
        }
    }
    if (Array.isArray(graphTextures)) {
        for (let i = 0; i < graphTextures.length; i++) {
            if (Object.hasOwn(graphTextures, i)) collect(graphTextures[i])
        }
    } else {
        for (const entry of graphTextures) collect(entry)
    }
    if (textures.length !== 1) {
        throw new Error('A matched workload must have one scoped particle texture')
    }
    return textures[0]
}

function matchParticleGraph(graph, stateSize) {
    assertPositiveSafeInt(stateSize, 'stateSize')
    const [, texture] = particleTexture(graph)
    if (!isPlainRecord(texture)) {
        throw new TypeError('The scoped particle texture metadata must be an object')
    }
    const scope = ownProp(ownProp(texture, 'width'), 'param')
    if (typeof scope !== 'string' || !scope.startsWith('stateSize_') || scope.includes('\0') || ownProp(ownProp(texture, 'height'), 'param') !== scope) {
        throw new Error('The particle texture must use the same scoped size on both axes')
    }
    const graphPasses = ownProp(graph, 'passes')
    if (!Array.isArray(graphPasses)) {
        throw new TypeError('matched particle workload requires a graph.passes array')
    }
    for (let i = 0; i < graphPasses.length; i++) {
        if (!Object.hasOwn(graphPasses, i) || !isPlainRecord(graphPasses[i])) {
            throw new TypeError('matched particle workload graph.passes entries must be objects')
        }
    }
    const passes = graphPasses.filter((pass) => {
        const uniforms = ownProp(pass, 'uniforms')
        return isPlainRecord(uniforms) && Object.hasOwn(uniforms, scope)
    })
    if (!passes.some(({ uniforms }) => uniforms[scope] === stateSize)) {
        throw new Error('The compiled graph does not contain the authored particle size')
    }
    for (const { uniforms } of passes) {
        uniforms[scope] = stateSize
        if (Object.hasOwn(uniforms, 'stateSize')) uniforms.stateSize = stateSize
    }
}

export function installMatchedParticleWorkload(renderer, stateSize) {
    if (!isPlainRecord(renderer) || typeof renderer._createRuntime !== 'function') {
        throw new TypeError('installMatchedParticleWorkload requires a renderer with _createRuntime()')
    }
    assertPositiveSafeInt(stateSize, 'stateSize')
    const createRuntime = renderer._createRuntime
    renderer._createRuntime = async function (dsl, options) {
        const graph = ownProp(options, 'graph')
        if (!isPlainRecord(graph)) {
            throw new TypeError('installMatchedParticleWorkload requires options.graph')
        }
        matchParticleGraph(graph, stateSize)
        const pipeline = await createRuntime.call(this, dsl, options)
        if (!isPlainRecord(pipeline) || typeof pipeline.compilePrograms !== 'function') {
            throw new TypeError('installMatchedParticleWorkload requires pipeline.compilePrograms()')
        }
        const compilePrograms = pipeline.compilePrograms
        pipeline.compilePrograms = function (nextGraph, ...args) {
            if (nextGraph !== undefined) matchParticleGraph(nextGraph, stateSize)
            return compilePrograms.call(this, nextGraph, ...args)
        }
        return pipeline
    }
}

export function readMatchedParticleCount(pipeline, stateSize) {
    assertPositiveSafeInt(stateSize, 'stateSize')
    if (
        !isPlainRecord(pipeline) ||
        !pipeline.surfaces ||
        typeof pipeline.surfaces.get !== 'function' ||
        !isPlainRecord(pipeline.backend) ||
        !pipeline.backend.textures ||
        typeof pipeline.backend.textures.get !== 'function'
    ) {
        throw new TypeError('readMatchedParticleCount requires a pipeline with graph, surfaces, and backend.textures')
    }
    const [id] = particleTexture(pipeline.graph)
    const surface = pipeline.surfaces.get(id.slice('global_'.length))
    const readId = ownProp(surface, 'read')
    const texture = typeof readId === 'string' && readId.length > 0 && !readId.includes('\0')
        ? pipeline.backend.textures.get(readId)
        : undefined
    const texWidth = ownProp(texture, 'width')
    const texHeight = ownProp(texture, 'height')
    if (!isPlainRecord(texture) || texWidth !== stateSize || texHeight !== stateSize) {
        throw new Error(`Expected a ${stateSize}x${stateSize} particle texture, got ${formatValue(texWidth)}x${formatValue(texHeight)}`)
    }
    return texWidth * texHeight
}
