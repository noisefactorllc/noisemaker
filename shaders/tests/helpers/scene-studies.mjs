function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainObject(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function formatVal(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unprintable]'
        }
    }
}

function isDetachedBuffer(value) {
    return Boolean(ArrayBuffer.isView(value) && value.buffer?.detached)
}

function isNumericBuffer(value) {
    return Array.isArray(value) || (
        ArrayBuffer.isView(value) &&
        !(value instanceof DataView) &&
        !(value instanceof BigInt64Array) &&
        !(value instanceof BigUint64Array)
    )
}

// Frame timings include completion and readback. The backend counters below
// measure mesh work and texture traffic, with no estimate of device time.
export async function sampleStudy(renderer, readPresented, firstFrameMs) {
    if (!isPlainObject(renderer)) {
        throw new TypeError('sampleStudy requires a renderer object')
    }
    if (typeof readPresented !== 'function') {
        throw new TypeError('sampleStudy requires a readPresented function')
    }
    if (firstFrameMs !== null && (typeof firstFrameMs !== 'number' || !Number.isFinite(firstFrameMs) || firstFrameMs < 0)) {
        throw new RangeError(`sampleStudy requires null or a non-negative finite firstFrameMs (got ${formatVal(firstFrameMs)})`)
    }
    const backend = isPlainObject(renderer.sceneRenderer) ? renderer.sceneRenderer.backend : undefined
    if (!isPlainObject(backend) || typeof backend.executePass !== 'function' ||
        typeof backend.uploadDataTexture !== 'function' || !backend.textures || typeof backend.textures.values !== 'function') {
        throw new TypeError('sampleStudy requires renderer.sceneRenderer.backend with executePass, uploadDataTexture, and textures')
    }
    const settings = isPlainObject(renderer.sceneTree) ? renderer.sceneTree.settings : undefined
    if (!isPlainObject(settings)) {
        throw new TypeError('sampleStudy requires renderer.sceneTree.settings')
    }
    if (!isPlainObject(renderer.pipeline) || typeof renderer.pipeline.markEdit !== 'function' || typeof renderer.render !== 'function') {
        throw new TypeError('sampleStudy requires renderer.pipeline.markEdit and renderer.render')
    }
    const passes = backend.executePass
    const upload = backend.uploadDataTexture
    const times = []
    let peakTextureBytes = 0
    let liveTextureBytes = 0
    let draws, vertices, passCount, uploadBytes
    const textureBytes = () => {
        let bytes = 0
        for (const tex of backend.textures.values()) {
            if (!isPlainObject(tex)) throw new TypeError('study texture entry must be an object')
            const fmt = ownProp(tex, 'format')
            const stride = ['rgba32f', 'rgba32float'].includes(fmt) ? 16 :
                ['rgba16f', 'rgba16float'].includes(fmt) ? 8 : 4
            const w = ownProp(tex, 'width') ?? ownProp(tex, 'size')
            const h = ownProp(tex, 'height') ?? ownProp(tex, 'size')
            if (typeof w !== 'number' || !Number.isFinite(w) || w < 0 || typeof h !== 'number' || !Number.isFinite(h) || h < 0) {
                throw new RangeError(`invalid study texture dimensions: width=${formatVal(w)}, height=${formatVal(h)}`)
            }
            const faces = ownProp(tex, 'cube') || ownProp(tex, 'isCube') ? 6 : 1
            bytes += w * h * stride * faces
        }
        if (!Number.isFinite(bytes) || bytes <= 0) throw new Error('missing study texture allocation')
        return bytes
    }
    const ownPass = Object.hasOwn(backend, 'executePass')
    const ownUpload = Object.hasOwn(backend, 'uploadDataTexture')
    const exposure = ownProp(settings, 'exposure')
    if (exposure !== undefined && (typeof exposure !== 'number' || !Number.isFinite(exposure))) {
        throw new RangeError(`sampleStudy requires finite settings.exposure (got ${formatVal(exposure)})`)
    }
    let editMs
    await renderer.render(0)
    const before = await readPresented()
    try {
        const start = performance.now()
        settings.exposure = (exposure ?? 1) * 0.8
        renderer.pipeline.markEdit()
        await renderer.render(0)
        const edited = await readPresented()
        editMs = performance.now() - start
        const beforeData = (typeof ImageData !== 'undefined' && before instanceof ImageData) ? before.data : ownProp(before, 'data')
        const editedData = (typeof ImageData !== 'undefined' && edited instanceof ImageData) ? edited.data : ownProp(edited, 'data')
        if (isDetachedBuffer(beforeData) || isDetachedBuffer(editedData)) {
            throw new TypeError('study edit buffer must not use a detached ArrayBuffer')
        }
        if (!isNumericBuffer(beforeData) || !isNumericBuffer(editedData) || !beforeData.length || beforeData.length !== editedData.length) {
            throw new Error('study edit buffer mismatch')
        }
        const beforeIsArr = Array.isArray(beforeData)
        const editedIsArr = Array.isArray(editedData)
        let identical = true
        for (let i = 0; i < beforeData.length; i++) {
            if ((beforeIsArr && !Object.hasOwn(beforeData, i)) || (editedIsArr && !Object.hasOwn(editedData, i))) {
                throw new RangeError(`missing study pixel sample at index ${i}`)
            }
            const bv = beforeData[i]
            const ev = editedData[i]
            if (typeof bv !== 'number' || !Number.isFinite(bv) || typeof ev !== 'number' || !Number.isFinite(ev)) {
                throw new RangeError(`non-finite study pixel sample at index ${i}`)
            }
            if (bv !== ev) {
                identical = false
            }
        }
        if (identical) throw new Error('study edit was not presented')
    } finally {
        if (exposure === undefined) delete settings.exposure
        else settings.exposure = exposure
        renderer.pipeline.markEdit()
    }
    try {
        backend.executePass = function (pass, ...args) {
            passCount++
            const passInputs = ownProp(pass, 'inputs')
            if (ownProp(passInputs, 'u_positions') && ownProp(pass, 'drawMode') === 'triangles') {
                const count = ownProp(pass, 'count')
                const instanceCount = ownProp(pass, 'instanceCount') ?? 1
                if (typeof count !== 'number' || !Number.isFinite(count) || count < 0 ||
                    typeof instanceCount !== 'number' || !Number.isFinite(instanceCount) || instanceCount < 0) {
                    throw new RangeError(`invalid study draw counts: count=${formatVal(count)}, instanceCount=${formatVal(instanceCount)}`)
                }
                const drawVertices = count * instanceCount
                if (!Number.isFinite(drawVertices) || !Number.isFinite(vertices + drawVertices)) {
                    throw new RangeError('study vertex counter overflowed finite range')
                }
                vertices += drawVertices
                draws++
            }
            return passes.call(this, pass, ...args)
        }
        backend.uploadDataTexture = function (id, data, ...args) {
            const byteLength = data && typeof data === 'object' ? data.byteLength : undefined
            if (typeof byteLength !== 'number' || !Number.isFinite(byteLength) || byteLength < 0) {
                throw new RangeError(`invalid study texture upload byteLength: ${formatVal(byteLength)}`)
            }
            if (!Number.isFinite(uploadBytes + byteLength)) {
                throw new RangeError('study uploadBytes counter overflowed finite range')
            }
            uploadBytes += byteLength
            return upload.call(this, id, data, ...args)
        }
        for (let sample = 0; sample < 20; sample++) {
            draws = vertices = passCount = uploadBytes = 0
            const start = performance.now()
            await renderer.render(sample / 20)
            await readPresented()
            times.push(performance.now() - start)
            liveTextureBytes = textureBytes()
            peakTextureBytes = Math.max(peakTextureBytes, liveTextureBytes)
        }
    } finally {
        if (ownPass) backend.executePass = passes
        else delete backend.executePass
        if (ownUpload) backend.uploadDataTexture = upload
        else delete backend.uploadDataTexture
    }
    if (!(passCount && draws && vertices && Number.isFinite(vertices) && Number.isFinite(uploadBytes))) throw new Error('empty study counters')
    times.sort((a, b) => a - b)
    return { firstFrameMs, editMs, medianMs: (times[9] + times[10]) / 2, p95Ms: times[18],
        draws, vertices, passCount, uploadBytes, liveTextureBytes, peakTextureBytes }
}

export function registerStudyOps(registerOp, registerStarterOps, read) {
    if (typeof registerOp !== 'function' || typeof registerStarterOps !== 'function' || typeof read !== 'function') {
        throw new TypeError('registerStudyOps requires registerOp, registerStarterOps, and read functions')
    }
    for (const id of ['synth3d/noise3d', 'synth/gradient', 'synth/cell', 'filter/halftone', 'filter/scatter', 'filter/smooth']) {
        const def = read(id)
        if (!isPlainObject(def)) {
            throw new TypeError(`registerStudyOps read(${id}) must return an object`)
        }
        const namespace = ownProp(def, 'namespace')
        const func = ownProp(def, 'func')
        const globals = ownProp(def, 'globals')
        if (typeof namespace !== 'string' || !namespace.trim() || namespace.includes('\0') ||
            typeof func !== 'string' || !func.trim() || func.includes('\0') || !isPlainObject(globals)) {
            throw new TypeError(`registerStudyOps read(${id}) requires own non-empty namespace, func, and globals`)
        }
        const args = Object.entries(globals).map(([name, spec]) => {
            if (!isPlainObject(spec)) {
                throw new TypeError(`registerStudyOps ${id} global ${name} must be an object`)
            }
            return { ...spec, name }
        })
        registerOp(namespace + '.' + func, { name: func, args })
        if (namespace !== 'filter') registerStarterOps([func, namespace + '.' + func])
    }
}

function substitute(source, before, after) {
    if (!source.includes(before)) throw new Error('missing study control ' + before)
    return source.replaceAll(before, after)
}

export function printViews(source) {
    if (typeof source !== 'string') {
        throw new TypeError('printViews requires a DSL string')
    }
    const splitIdx = source.indexOf('// Keep both ends')
    if (splitIdx < 0) throw new Error('missing print study template')
    const row = Array.from({ length: 5 }, (_, i) => [-1.5 + 0.75 * i, -1.4375, 0])
    const ring = Array.from({ length: 9 }, (_, i) => {
        const a = 2 * Math.PI * i / 9
        return [Math.cos(a), 0.45 + Math.sin(a), 40 * i]
    })
    const boxes = [...row, ...ring].map(([x, y, angle]) =>
        `mesh("box", size: [0.46, 0.46, 0.22], pos: [${x}, ${y}, 0], rot: [0, 0, ${angle}])
            .material(surface(o2, tint: [0.9, 0.65, 0.35]).pbr(metallic: 0, roughness: 0.7))`)
    const head = source.slice(0, splitIdx)
    const variant = (name, before, after) => ({ name: 'print-' + name, print: true, dsl: substitute(source, before, after) })
    const sphere = variant('sphere', '"box", size: [0.46, 0.46, 0.22]', '"icosphere", radius: 0.23, subdivisions: 3')
    // Rotate the UV seam to the camera and compare the opposite meridian.
    // Two repeats map the two meridians to the same point in the print.
    const meridian = angle => ({
        name: 'print-meridian-' + angle, print: true,
        dsl: substitute(sphere.dsl, 'id: "line-print",', 'id: "line-print", rot: [0, ' + angle + ', 0],')
            .replaceAll('surface(o2, tint:', 'surface(o2, uvScale: [2, 1], uvOffset: [0.5, 0], tint:')
    })
    return [
        { name: 'print-explicit', print: true, dsl: head + boxes.join(',\n') + '\n).write(o0)\nrender(o0)' },
        variant('grazing', 'dir: [0.4, -0.6, -1]', 'dir: [1, -0.2, -0.08]'),
        variant('palette', '[0.9, 0.65, 0.35]', '[0.35, 0.65, 0.9]'),
        variant('fine', 'frequency: 12', 'frequency: 4'),
        sphere, meridian(90), meridian(-90),
        variant('turned', 'pos: [-1.5 + 3 * row.pos, -1.4375, 0]', 'pos: [-1.5 + 3 * row.pos, -1.4375, 0], rot: [0, 0, 180]')
    ]
}

export function waveViews(source) {
    if (typeof source !== 'string') {
        throw new TypeError('waveViews requires a DSL string')
    }
    const start = source.indexOf('  iterate(i: 24,')
    const end = source.indexOf('  group(scale:')
    if (start < 0 || end <= start) throw new Error('missing wave template')
    const swap = template => source.slice(0, start) + template + ',\n' + source.slice(end)
    const ordinary = swap(`  mesh("box", size: [0.8, 0.12, 0.15], pos: [1.7, 0, 0],
      scale: [1 + 0.4 * sin(2 * Math.PI * time), 1, 1])
      .material(solid(color: hsl(h: 0, s: 0.8, l: 0.55))
        .pbr(metallic: 0.25, roughness: 0.5 + 0.3 * cos(2 * Math.PI * time)))`)
    const lattice = swap(`  iterate(i: 6, iterate(j: 4,
    mesh("box", size: [0.44, 0.19, 0.1], id: "cell",
      pos: [-1.8 + 3.6 * i.pos, -1.6 + 3.2 * j.pos, -0.4],
      scale: [1, 1 + 0.4 * sin(2 * Math.PI * (time + i.index / i.count - j.index / j.count)), 1])
      .material(solid(color: hsl(h: i.index / i.count, s: 0.8, l: 0.4 + 0.25 * j.pos))
        .pbr(roughness: 0.5 + 0.3 * cos(2 * Math.PI * (time - j.index / j.count))))))`)
    const angle = '2 * Math.PI * (time - i.index / i.count)'
    const height = '1 + 0.4 * sin(' + angle + ')'
    const noise = 'snoise(0.25 + cos(' + angle + '), y: 0.5 + sin(' + angle + '), seed: 17)'
    return Object.entries({
        ordinary,
        single: substitute(source, 'i: 24', 'i: 1'),
        sparse: substitute(source, 'i: 24', 'i: 12'),
        occluded: substitute(source, '  group(scale:', `  mesh("box", size: [3.6, 3.6, 0.1], pos: [0, 0, 1])
    .material(solid(color: [0.15, 0.2, 0.27]).pbr(metallic: 1)),
  group(scale:`),
        uniform: substitute(source, '0.5 + 0.3 * cos(' + angle + ')', '0.4'),
        noise: substitute(source, height, '1 + 0.4 * ' + noise),
        base: substitute(source, height, '1'),
        zero: substitute(source, height, '1 + 0 * ' + noise),
        lattice
    }).map(([name, dsl]) => ({ name: 'wave-' + name, wave: true, dsl }))
}

export function reliefViews(source) {
    if (typeof source !== 'string') {
        throw new TypeError('reliefViews requires a DSL string')
    }
    const variant = (name, before, after, relief = 'smooth') => {
        if (!source.includes(before)) throw new Error('missing camera relief control ' + before)
        return { name: 'relief-' + name, dsl: source.replace(before, after), relief }
    }
    return [
        variant('voxel', 'mode: "smooth"', 'mode: "voxel"', 'voxel'),
        variant('clear', '0.06 + 0.04 * sin(2 * Math.PI * time)', '0'),
        variant('orbit', '40 * sin(2 * Math.PI * time)', '-36'),
        variant('mirror', 'dir: [0.3, -0.4, -1]', 'dir: [-0.3, -0.4, -1]'),
        variant('edge', '0.75, 0.125, -0.25', '1.25, -0.375, -0.25'),
        variant('perspective', 'projection: "orthographic", height: 4', 'projection: "perspective", fov: 48')
    ]
}

// The mixed study uses metallic 0 for the mesh and 0.5 for the density hit.
// Read the depth-tested material before fog and lighting.
export function reliefMask(depth, albedo) {
    if (isDetachedBuffer(depth) || isDetachedBuffer(albedo)) {
        throw new TypeError('reliefMask buffers must not use a detached ArrayBuffer')
    }
    if (!isNumericBuffer(depth) || !isNumericBuffer(albedo)) {
        throw new TypeError('reliefMask requires array or typed-array buffers')
    }
    if (!depth.length || depth.length !== albedo.length || depth.length % 4) throw new Error('missing relief buffers')
    const depthIsArr = Array.isArray(depth)
    const albedoIsArr = Array.isArray(albedo)
    const mask = new Uint8Array(depth.length / 4)
    for (let i = 0; i < mask.length; i++) {
        const depthIdx = 4 * i
        if (depthIsArr && !Object.hasOwn(depth, depthIdx)) {
            throw new RangeError('missing relief depth sample at ' + i)
        }
        const d = depth[depthIdx]
        if (typeof d !== 'number' || !Number.isFinite(d)) {
            throw new RangeError('non-finite relief depth sample at ' + i)
        }
        if (!d) continue
        const albedoIdx = 4 * i + 3
        if (albedoIsArr && !Object.hasOwn(albedo, albedoIdx)) {
            throw new RangeError('missing relief albedo sample at ' + i)
        }
        const id = albedo[albedoIdx]
        if (typeof id !== 'number' || !Number.isFinite(id)) {
            throw new RangeError('non-finite relief albedo sample at ' + i)
        }
        if (id !== 0 && Math.abs(id - 127.5) > 0.5) throw new Error('unknown relief material at ' + i)
        mask[i] = id === 0 ? 1 : 2
    }
    return mask
}

export function compareRelief(ref, cur, mode) {
    if (!isPlainObject(ref) || !isPlainObject(cur)) {
        throw new TypeError('compareRelief requires ref and cur objects')
    }
    const names = ['background', 'mesh', mode]
    if (!['smooth', 'voxel'].includes(mode)) throw new Error('unknown volume mode')
    const ceiling = [6, 6, mode === 'smooth' ? 8 : 7]
    const counts = [0, 0, 0]
    const refMask = ownProp(ref, 'mask')
    const curMask = ownProp(cur, 'mask')
    const refData = ownProp(ref, 'data')
    const curData = ownProp(cur, 'data')
    if (isDetachedBuffer(refMask) || isDetachedBuffer(curMask) || isDetachedBuffer(refData) || isDetachedBuffer(curData)) {
        throw new TypeError('compareRelief buffers must not use a detached ArrayBuffer')
    }
    const n = isNumericBuffer(refMask) ? refMask.length : 0
    if (!n || !isNumericBuffer(curMask) || curMask.length !== n ||
        !isNumericBuffer(refData) || refData.length !== 4 * n ||
        !isNumericBuffer(curData) || curData.length !== 4 * n) {
        throw new Error('missing or invalid hit mask')
    }
    const refMaskIsArr = Array.isArray(refMask)
    const curMaskIsArr = Array.isArray(curMask)
    const refDataIsArr = Array.isArray(refData)
    const curDataIsArr = Array.isArray(curData)
    for (let i = 0; i < n; i++) {
        if ((refMaskIsArr && !Object.hasOwn(refMask, i)) || (curMaskIsArr && !Object.hasOwn(curMask, i))) {
            throw new RangeError('missing hit mask sample at ' + i)
        }
        const winner = refMask[i]
        if (![0, 1, 2].includes(winner) || winner !== curMask[i]) throw new Error('hit mask mismatch at ' + i)
        counts[winner]++
    }
    if (counts.includes(0)) throw new Error('empty ' + names[counts.indexOf(0)] + ' region')
    const maxima = [0, 0, 0]
    let diffPixels = 0
    for (let i = 0; i < n; i++) {
        const winner = refMask[i]
        let delta = 0
        for (let c = i * 4; c < i * 4 + 4; c++) {
            if ((refDataIsArr && !Object.hasOwn(refData, c)) || (curDataIsArr && !Object.hasOwn(curData, c))) {
                throw new RangeError('missing relief pixel sample at ' + c)
            }
            const rv = refData[c]
            const cv = curData[c]
            if (typeof rv !== 'number' || !Number.isFinite(rv) || typeof cv !== 'number' || !Number.isFinite(cv)) {
                throw new RangeError('non-finite relief pixel sample at ' + c)
            }
            const channelDelta = Math.abs(rv - cv)
            if (!Number.isFinite(channelDelta)) {
                throw new RangeError('non-finite relief pixel delta at ' + c)
            }
            delta = Math.max(delta, channelDelta)
        }
        if (!(delta <= ceiling[winner])) throw new Error(names[winner] + ' delta ' + delta + ' at pixel ' + i)
        if (delta) diffPixels++
        maxima[winner] = Math.max(maxima[winner], delta)
    }
    return { maxDelta: Math.max(...maxima), diffPixels, counts, maxima, ceiling }
}
