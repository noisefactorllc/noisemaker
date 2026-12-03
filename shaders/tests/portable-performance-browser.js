// Test-only instrumentation. Counts logical API storage, not driver VRAM or
// framebuffer/compositor overhead. Timer resources are excluded from counts.
const requireValue = (condition, message) => { if (!condition) throw new Error(message) }

/** Fail closed on missing or software WebGPU adapter evidence. */
export function hardwareAdapterInfo(info) {
    const fields = ['vendor', 'architecture', 'device', 'description']
    requireValue(info && info.isFallbackAdapter === false && fields.every(key => typeof info[key] === 'string') &&
        fields.some(key => info[key].trim()) && !/swiftshader|llvmpipe|lavapipe|software/i.test(fields.map(key => info[key]).join(' ')),
    'A verified hardware WebGPU adapter is required')
    return Object.freeze({ ...Object.fromEntries(fields.map(key => [key, info[key]])), isFallbackAdapter: false })
}

/** Observe custom initialization without turning a synchronous hook async. */
export function observeEffectInitialization(effect, basePrototype) {
    const records = []
    for (const [name, configured] of [['onInit', '_configOnInit'], ['asyncInit', '_configAsyncInit']]) {
        const hook = effect[name]
        if (typeof hook !== 'function' || (hook === basePrototype[name] && !effect[configured])) continue
        effect[name] = function (...args) {
            const start = performance.now()
            const record = () => records.push({ hook: name, ms: performance.now() - start })
            try {
                const result = hook.apply(this, args)
                if (result?.then) return Promise.resolve(result).finally(record)
                record()
                return result
            } catch (error) { record(); throw error }
        }
    }
    return records
}

function formatBytes(format) {
    const normalized = { rgba8: 'rgba8unorm', rgba16f: 'rgba16float', rgba32f: 'rgba32float',
        r16f: 'r16float', r32f: 'r32float', rg16f: 'rg16float', rg32f: 'rg32float' }[format] ?? format
    const ordinary = /^(r|rg|rgb|rgba|bgra)(8|16|32)(?:unorm|snorm|uint|sint|float)(?:-srgb)?$/.exec(normalized)
    if (ordinary) return ordinary[1].length * Number(ordinary[2]) / 8
    const packed = { rgb10a2unorm: 4, rgb10a2uint: 4, rg11b10ufloat: 4, rgb9e5ufloat: 4,
        depth16unorm: 2, depth24plus: 4, 'depth24plus-stencil8': 4, depth32float: 4,
        'depth32float-stencil8': 8, stencil8: 1 }
    requireValue(packed[normalized], 'Unknown texture storage format: ' + format)
    return packed[normalized]
}

export function textureStorageBytes({ width, height = 1, depth = 1, dimension = '2d', format, mipLevels = 1, samples = 1 }) {
    requireValue([width, height, depth, mipLevels, samples].every(value => Number.isSafeInteger(value) && value > 0), 'Invalid texture dimensions')
    const bytes = formatBytes(format)
    let total = 0
    for (let level = 0; level < mipLevels; level++) {
        total += Math.max(1, Math.floor(width / 2 ** level)) * Math.max(1, Math.floor(height / 2 ** level)) *
            (dimension === '3d' ? Math.max(1, Math.floor(depth / 2 ** level)) : depth) * bytes * samples
    }
    return total
}

function glFormat(gl, format, type) {
    const names = { R8: 'r8unorm', RG8: 'rg8unorm', RGB8: 'rgb8unorm', RGBA8: 'rgba8unorm', SRGB8_ALPHA8: 'rgba8unorm-srgb',
        R16F: 'r16float', RG16F: 'rg16float', RGB16F: 'rgb16float', RGBA16F: 'rgba16float',
        R32F: 'r32float', RG32F: 'rg32float', RGB32F: 'rgb32float', RGBA32F: 'rgba32float',
        R32UI: 'r32uint', RG32UI: 'rg32uint', RGBA32UI: 'rgba32uint',
        R32I: 'r32sint', RG32I: 'rg32sint', RGBA32I: 'rgba32sint',
        DEPTH_COMPONENT16: 'depth16unorm', DEPTH_COMPONENT24: 'depth24plus', DEPTH_COMPONENT32F: 'depth32float',
        DEPTH24_STENCIL8: 'depth24plus-stencil8', DEPTH32F_STENCIL8: 'depth32float-stencil8', STENCIL_INDEX8: 'stencil8' }
    for (const [constant, name] of Object.entries(names)) if (gl[constant] === format) return name
    for (const [constant, channels] of [['RED', 'r'], ['RG', 'rg'], ['RGB', 'rgb'], ['RGBA', 'rgba']]) {
        if (gl[constant] === format) return channels + (type === gl.FLOAT ? '32float' : type === gl.HALF_FLOAT ? '16float' : '8unorm')
    }
    throw new Error('Unknown GL storage format: ' + format)
}

export function installPerformanceInstrumentation() {
    const restores = [], textures = new Map(), buffers = new Map(), renderbuffers = new Map(), contexts = new WeakMap()
    const adapters = new WeakMap()
    const counts = { textureAllocations: 0, bufferAllocations: 0, renderbufferAllocations: 0 }
    let internal = false, active = null, gpuTimer = null
    const wrap = (prototype, name, wrapper) => {
        if (!prototype?.[name]) return
        const original = prototype[name]
        prototype[name] = function (...args) { return wrapper.call(this, original, args) }
        restores.push(() => { prototype[name] = original })
    }
    const glState = gl => {
        if (!contexts.has(gl)) contexts.set(gl, { unit: gl.TEXTURE0, textures: new Map(), buffers: new Map(), renderbuffer: null })
        return contexts.get(gl)
    }
    const textureBinding = (gl, target) => {
        const state = glState(gl)
        const bindingTarget = target >= gl.TEXTURE_CUBE_MAP_POSITIVE_X && target <= gl.TEXTURE_CUBE_MAP_NEGATIVE_Z ? gl.TEXTURE_CUBE_MAP : target
        return state.textures.get(state.unit + ':' + bindingTarget)
    }
    const setLevel = (gl, target, level, spec) => {
        const texture = textures.get(textureBinding(gl, target))
        requireValue(texture, 'Texture allocation has no tracked binding')
        texture.levels.set(target + ':' + level, { ...spec, bytes: textureStorageBytes(spec) })
    }
    const glPrototype = globalThis.WebGL2RenderingContext?.prototype
    wrap(glPrototype, 'createTexture', function (original, args) {
        const value = original.apply(this, args)
        if (value) { counts.textureAllocations++; textures.set(value, { levels: new Map() }) }
        return value
    })
    wrap(glPrototype, 'deleteTexture', function (original, args) { textures.delete(args[0]); return original.apply(this, args) })
    wrap(glPrototype, 'activeTexture', function (original, args) { glState(this).unit = args[0]; return original.apply(this, args) })
    wrap(glPrototype, 'bindTexture', function (original, args) {
        const state = glState(this)
        state.textures.set(state.unit + ':' + args[0], args[1])
        return original.apply(this, args)
    })
    wrap(glPrototype, 'texImage2D', function (original, args) {
        const result = original.apply(this, args), source = args[5]
        const explicit = args.length >= 9
        const width = explicit ? args[3] : source?.videoWidth || source?.naturalWidth || source?.width
        const height = explicit ? args[4] : source?.videoHeight || source?.naturalHeight || source?.height
        setLevel(this, args[0], args[1], { width, height, format: glFormat(this, args[2], args[explicit ? 7 : 4]) })
        return result
    })
    wrap(glPrototype, 'texImage3D', function (original, args) {
        const result = original.apply(this, args)
        setLevel(this, args[0], args[1], { width: args[3], height: args[4], depth: args[5], format: glFormat(this, args[2], args[8]) })
        return result
    })
    for (const name of ['texStorage2D', 'texStorage3D']) wrap(glPrototype, name, function (original, args) {
        const result = original.apply(this, args)
        const faces = args[0] === this.TEXTURE_CUBE_MAP ? Array.from({ length: 6 }, (_, i) => this.TEXTURE_CUBE_MAP_POSITIVE_X + i) : [args[0]]
        for (const face of faces) for (let level = 0; level < args[1]; level++) {
            setLevel(this, face, level, { width: Math.max(1, args[3] >> level), height: Math.max(1, args[4] >> level),
                depth: name === 'texStorage3D' ? (args[0] === this.TEXTURE_3D ? Math.max(1, args[5] >> level) : args[5]) : 1,
                format: glFormat(this, args[2]) })
        }
        return result
    })
    wrap(glPrototype, 'generateMipmap', function (original, args) {
        const result = original.apply(this, args), texture = textures.get(textureBinding(this, args[0]))
        requireValue(texture, 'Mipmap generation has no tracked texture')
        for (const [key, spec] of [...texture.levels]) {
            if (!key.endsWith(':0')) continue
            const target = Number(key.split(':')[0])
            const levels = Math.floor(Math.log2(Math.max(spec.width, spec.height, target === this.TEXTURE_3D ? spec.depth ?? 1 : 1))) + 1
            for (let level = 1; level < levels; level++) setLevel(this, target, level, {
                width: Math.max(1, spec.width >> level), height: Math.max(1, spec.height >> level),
                depth: target === this.TEXTURE_3D ? Math.max(1, (spec.depth ?? 1) >> level) : spec.depth ?? 1, format: spec.format })
        }
        return result
    })
    wrap(glPrototype, 'createBuffer', function (original, args) {
        const value = original.apply(this, args)
        if (value) { counts.bufferAllocations++; buffers.set(value, 0) }
        return value
    })
    wrap(glPrototype, 'deleteBuffer', function (original, args) { buffers.delete(args[0]); return original.apply(this, args) })
    wrap(glPrototype, 'bindBuffer', function (original, args) { glState(this).buffers.set(args[0], args[1]); return original.apply(this, args) })
    wrap(glPrototype, 'bufferData', function (original, args) {
        const result = original.apply(this, args), data = args[1], buffer = glState(this).buffers.get(args[0])
        requireValue(buffers.has(buffer), 'Buffer allocation has no tracked binding')
        const bytes = typeof data === 'number' ? data : args.length > 3 ?
            (args[4] || data.length - args[3]) * data.BYTES_PER_ELEMENT : data.byteLength
        buffers.set(buffer, bytes)
        return result
    })
    wrap(glPrototype, 'createRenderbuffer', function (original, args) {
        const value = original.apply(this, args)
        if (value) { counts.renderbufferAllocations++; renderbuffers.set(value, 0) }
        return value
    })
    wrap(glPrototype, 'deleteRenderbuffer', function (original, args) { renderbuffers.delete(args[0]); return original.apply(this, args) })
    wrap(glPrototype, 'bindRenderbuffer', function (original, args) { glState(this).renderbuffer = args[1]; return original.apply(this, args) })
    for (const name of ['renderbufferStorage', 'renderbufferStorageMultisample']) wrap(glPrototype, name, function (original, args) {
        const result = original.apply(this, args), offset = name === 'renderbufferStorageMultisample' ? 1 : 0
        renderbuffers.set(glState(this).renderbuffer, textureStorageBytes({ width: args[2 + offset], height: args[3 + offset],
            format: glFormat(this, args[1 + offset]), samples: offset ? Math.max(1, args[1]) : 1 }))
        return result
    })
    wrap(globalThis.GPUAdapter?.prototype, 'requestDevice', async function (original, args) {
        const info = hardwareAdapterInfo(this.info)
        requireValue(this.features.has('timestamp-query'), 'GPU timestamp queries unavailable')
        const descriptor = args[0] ?? {}
        const device = await original.call(this, { ...descriptor, requiredFeatures: [...new Set([...(descriptor.requiredFeatures ?? []), 'timestamp-query'])] })
        adapters.set(device, info)
        return device
    })
    wrap(globalThis.GPUDevice?.prototype, 'createTexture', function (original, args) {
        const value = original.apply(this, args), spec = args[0], size = spec.size
        if (!internal) {
            counts.textureAllocations++
            textures.set(value, { bytes: textureStorageBytes({ width: size.width ?? size[0], height: size.height ?? size[1] ?? 1,
                depth: size.depthOrArrayLayers ?? size[2] ?? 1, format: spec.format, dimension: spec.dimension,
                mipLevels: spec.mipLevelCount ?? 1, samples: spec.sampleCount ?? 1 }) })
        }
        return value
    })
    wrap(globalThis.GPUTexture?.prototype, 'destroy', function (original, args) { textures.delete(this); return original.apply(this, args) })
    wrap(globalThis.GPUDevice?.prototype, 'createBuffer', function (original, args) {
        const value = original.apply(this, args)
        if (!internal) { counts.bufferAllocations++; buffers.set(value, args[0].size) }
        return value
    })
    wrap(globalThis.GPUBuffer?.prototype, 'destroy', function (original, args) { buffers.delete(this); return original.apply(this, args) })
    for (const name of ['beginRenderPass', 'beginComputePass']) wrap(globalThis.GPUCommandEncoder?.prototype, name, function (original, args) {
        if (!active?.device) return original.apply(this, args)
        requireValue(active.next + 2 <= active.capacity, 'GPU timer query capacity exceeded')
        requireValue(!args[0]?.timestampWrites, 'The engine already owns pass timestamps')
        const index = active.next
        active.next += 2
        return original.call(this, { ...args[0], timestampWrites: { querySet: active.queries,
            beginningOfPassWriteIndex: index, endOfPassWriteIndex: index + 1 } })
    })
    return {
        adapterInfo(device) {
            requireValue(adapters.has(device), 'Measured device has no verified hardware adapter')
            return adapters.get(device)
        },
        snapshot() {
            const sum = values => [...values].reduce((a, b) => a + b, 0)
            return { ...counts, textureBytes: sum([...textures.values()].map(texture => texture.bytes ?? sum([...texture.levels.values()].map(level => level.bytes)))),
                bufferBytes: sum(buffers.values()), renderbufferBytes: sum(renderbuffers.values()),
                liveTextures: textures.size, liveBuffers: buffers.size, liveRenderbuffers: renderbuffers.size }
        },
        beginFrame({ gl, device }) {
            requireValue(!active, 'A GPU timing frame is already active')
            if (gl) {
                const extension = gl.getExtension('EXT_disjoint_timer_query_webgl2')
                requireValue(extension, 'GL timer queries unavailable')
                const query = gl.createQuery()
                active = { gl, extension, query }
                gl.beginQuery(extension.TIME_ELAPSED_EXT, query)
            } else {
                requireValue(device?.features.has('timestamp-query'), 'Device lacks timestamp queries')
                if (!gpuTimer) {
                    internal = true
                    try {
                        const capacity = 4096, bytes = capacity * 8
                        gpuTimer = { device, capacity, queries: device.createQuerySet({ type: 'timestamp', count: capacity }),
                            resolve: device.createBuffer({ size: bytes, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }),
                            read: device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }) }
                    } finally { internal = false }
                }
                requireValue(gpuTimer.device === device, 'GPU timer cannot cross device lifetimes')
                active = { ...gpuTimer, next: 0 }
            }
        },
        async endFrame() {
            const timer = active
            requireValue(timer, 'No active GPU timing frame')
            active = null
            if (timer.gl) {
                const { gl, extension, query } = timer
                try {
                    gl.endQuery(extension.TIME_ELAPSED_EXT)
                    gl.flush()
                    const deadline = performance.now() + 10000
                    while (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) {
                        requireValue(performance.now() < deadline, 'GL timer query deadline exceeded')
                        await new Promise(resolve => setTimeout(resolve, 1))
                    }
                    requireValue(!gl.getParameter(extension.GPU_DISJOINT_EXT), 'GL timer became disjoint')
                    return { available: true, gpuMs: gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6, queries: 1 }
                } finally { gl.deleteQuery(query) }
            }
            requireValue(timer.next > 0, 'No GPU passes were timed')
            const encoder = timer.device.createCommandEncoder(), bytes = timer.next * 8
            encoder.resolveQuerySet(timer.queries, 0, timer.next, timer.resolve, 0)
            encoder.copyBufferToBuffer(timer.resolve, 0, timer.read, 0, bytes)
            timer.device.queue.submit([encoder.finish()])
            await timer.read.mapAsync(GPUMapMode.READ, 0, bytes)
            try {
                const values = new BigUint64Array(timer.read.getMappedRange(0, bytes))
                let nanoseconds = 0n
                for (let i = 0; i < values.length; i += 2) {
                    requireValue(values[i + 1] >= values[i], 'GPU timestamp counter reset')
                    nanoseconds += values[i + 1] - values[i]
                }
                return { available: true, gpuMs: Number(nanoseconds) / 1e6, queries: timer.next / 2 }
            } finally { timer.read.unmap() }
        },
        async dispose() {
            if (active?.gl) {
                active.gl.endQuery(active.extension.TIME_ELAPSED_EXT)
                active.gl.deleteQuery(active.query)
            }
            active = null
            try {
                if (gpuTimer) {
                    await gpuTimer.device.queue.onSubmittedWorkDone()
                    gpuTimer.queries.destroy(); gpuTimer.resolve.destroy(); gpuTimer.read.destroy()
                }
            } finally { for (const restore of restores.reverse()) restore() }
        },
    }
}
