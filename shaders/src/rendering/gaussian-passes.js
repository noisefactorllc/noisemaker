import { gaussianPasses } from './gaussian-shaders.js'

const vertexGLSL = `#version 300 es
void main() {
    vec2 pos = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
    gl_Position = vec4(pos, 0, 1);
}`

const vertexWGSL = `
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    let pos = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
    return vec4f(pos[i], 0, 1);
}
`

function compileGL(gl, compileShader, spec) {
    const program = gl.createProgram()
    let vs, fs
    try {
        vs = compileShader(gl.VERTEX_SHADER, vertexGLSL)
        fs = compileShader(gl.FRAGMENT_SHADER, spec.glsl)
        gl.attachShader(program, vs)
        gl.attachShader(program, fs)
        gl.linkProgram(program)
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program))
        const location = name => gl.getUniformLocation(program, name)
        return {
            program, inputs: spec.inputs.map(location),
            view: location('objectView'), projection: location('projection'),
            viewport: location('viewport'), capacity: location('capacity'), firstRow: location('firstRow'),
        }
    } catch (error) {
        gl.deleteProgram(program)
        throw error
    } finally {
        if (vs) gl.deleteShader(vs)
        if (fs) gl.deleteShader(fs)
    }
}

function formatValue(value) {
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

const CLEAR_RGBA = new Float32Array(4)

function loadsPreviousRows(name, row) {
    return name === 'over' || row > 0
}

function passTextures(list, length, name, kind) {
    const textures = []
    for (let i = 0; i < length; i++) {
        const texture = Object.hasOwn(list, i) ? list[i] : null
        if (!texture || typeof texture !== 'object' || Array.isArray(texture)) {
            throw new TypeError(`Gaussian pass '${name}' ${kind}[${i}] must be a texture object`)
        }
        textures.push(texture)
    }
    return textures
}

function readPassIO(table, name, inputs, outputs, camera, maxOutputs) {
    if (typeof name !== 'string' || !Object.hasOwn(table, name)) {
        throw new RangeError(`Unknown Gaussian pass: ${formatValue(name)}`)
    }
    if (!Array.isArray(inputs)) {
        throw new TypeError(`Gaussian pass '${name}' requires an inputs array`)
    }
    const inputCount = inputs.length
    let row = 0
    if (camera) {
        const firstRow = typeof camera === 'object' && !Array.isArray(camera) && Object.hasOwn(camera, 'firstRow')
            ? camera.firstRow
            : null
        row = (Array.isArray(firstRow) || ArrayBuffer.isView(firstRow)) && Object.hasOwn(firstRow, 0)
            ? firstRow[0]
            : undefined
        if (!Number.isFinite(row)) {
            throw new TypeError(`Gaussian pass '${name}' requires camera.firstRow with a finite numeric first element`)
        }
        if (inputCount === 0) {
            throw new RangeError(`Gaussian pass '${name}' requires a non-empty inputs array for the camera viewport`)
        }
    }
    const sources = passTextures(inputs, inputCount, name, 'input')
    const outputCount = Array.isArray(outputs) ? outputs.length : 0
    if (outputCount === 0 || (maxOutputs !== undefined && outputCount > maxOutputs)) {
        throw new RangeError(`Gaussian pass '${name}' requires a non-empty outputs array`)
    }
    return { row, inputs: sources, outputs: passTextures(outputs, outputCount, name, 'output') }
}

// Keep projection and accumulation independent of the caller's GL state.
// Only the final scene overlay enables premultiplied source-over blending.
export function createGaussianGL(backend) {
    if (!backend || typeof backend !== 'object' || Array.isArray(backend)) {
        throw new TypeError('createGaussianGL requires a backend object')
    }
    const gl = backend.gl
    if (!gl || typeof gl !== 'object' || Array.isArray(gl)) {
        throw new TypeError('createGaussianGL requires backend.gl')
    }
    const compileShader = backend.compileShader
    if (typeof compileShader !== 'function') {
        throw new TypeError('createGaussianGL requires backend.compileShader')
    }
    const compile = Function.prototype.bind.call(compileShader, backend)
    const programs = {}
    const vao = gl.createVertexArray()
    const fbo = gl.createFramebuffer()
    const flags = [gl.BLEND, gl.CULL_FACE, gl.DEPTH_TEST, gl.SCISSOR_TEST, gl.STENCIL_TEST, gl.RASTERIZER_DISCARD]
    const units = Array.from({ length: Math.max(...Object.values(gaussianPasses).map(spec => spec.inputs.length)) }, (_, i) => i)
    function dispose() {
        for (const { program } of Object.values(programs)) gl.deleteProgram(program)
        gl.deleteVertexArray(vao)
        gl.deleteFramebuffer(fbo)
    }
    try {
        if (!vao || !fbo) throw new Error('Gaussian framebuffer allocation failed')
        for (const [name, spec] of Object.entries(gaussianPasses)) programs[name] = compileGL(gl, compile, spec)
    } catch (error) {
        dispose()
        throw error
    }
    function draw(name, sources, targets, camera) {
        const { row, inputs, outputs } = readPassIO(programs, name, sources, targets, camera, 2)
        const pass = programs[name]
        gl.useProgram(pass.program)
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fbo)
        const { width, height } = outputs[0]
        if (camera) gl.viewport(0, row, width, inputs[0].height)
        else gl.viewport(0, 0, width, height)
        for (const i of [0, 1]) {
            const handle = Object.hasOwn(outputs, i) ? outputs[i]?.handle : null
            gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, handle ?? null, 0)
        }
        gl.drawBuffers(outputs.length === 2 ? [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1] : [gl.COLOR_ATTACHMENT0])
        if (gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
            throw new Error(`Incomplete Gaussian framebuffer for ${name}`)
        }
        if (!loadsPreviousRows(name, row)) {
            for (let i = 0; i < outputs.length; i++) gl.clearBufferfv(gl.COLOR, i, CLEAR_RGBA)
        }
        inputs.forEach((tex, i) => {
            gl.activeTexture(gl.TEXTURE0 + i)
            gl.bindTexture(gl.TEXTURE_2D, tex.handle)
            gl.uniform1i(pass.inputs[i], i)
        })
        if (camera) {
            gl.uniformMatrix4fv(pass.view, false, camera.view)
            gl.uniformMatrix4fv(pass.projection, false, camera.projection)
            gl.uniform4fv(pass.viewport, camera.viewport)
            gl.uniform1i(pass.capacity, camera.capacity[0])
            gl.uniform1i(pass.firstRow, row)
        }
        if (name === 'over') {
            const rgb = gl.getParameter(gl.BLEND_EQUATION_RGB), alpha = gl.getParameter(gl.BLEND_EQUATION_ALPHA)
            const src = gl.getParameter(gl.BLEND_SRC_RGB), dst = gl.getParameter(gl.BLEND_DST_RGB)
            const srcA = gl.getParameter(gl.BLEND_SRC_ALPHA), dstA = gl.getParameter(gl.BLEND_DST_ALPHA)
            try {
                gl.enable(gl.BLEND)
                gl.blendEquation(gl.FUNC_ADD)
                gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
                gl.drawArrays(gl.TRIANGLES, 0, 3)
            } finally {
                gl.disable(gl.BLEND)
                gl.blendEquationSeparate(rgb, alpha)
                gl.blendFuncSeparate(src, dst, srcA, dstA)
            }
        } else {
            gl.drawArrays(gl.TRIANGLES, 0, 3)
        }
        const error = gl.getError()
        if (error !== gl.NO_ERROR) throw new Error(`Gaussian ${name} failed with GL error ${error}`)
    }
    function run(render) {
        if (typeof render !== 'function') {
            throw new TypeError('Gaussian pass runner requires a render callback function')
        }
        const program = gl.getParameter(gl.CURRENT_PROGRAM)
        const array = gl.getParameter(gl.VERTEX_ARRAY_BINDING)
        const drawFbo = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)
        const readFbo = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)
        const viewport = gl.getParameter(gl.VIEWPORT)
        const mask = gl.getParameter(gl.COLOR_WRITEMASK)
        const active = gl.getParameter(gl.ACTIVE_TEXTURE)
        const enabled = flags.filter(flag => gl.isEnabled(flag))
        const bindings = units.map(i => {
            gl.activeTexture(gl.TEXTURE0 + i)
            return [gl.getParameter(gl.TEXTURE_BINDING_2D), gl.getParameter(gl.SAMPLER_BINDING)]
        })
        try {
            for (const flag of enabled) gl.disable(flag)
            for (const i of units) gl.bindSampler(i, null)
            gl.colorMask(true, true, true, true)
            gl.bindVertexArray(vao)
            return render(draw)
        } finally {
            bindings.forEach(([tex, sampler], i) => {
                gl.activeTexture(gl.TEXTURE0 + i)
                gl.bindTexture(gl.TEXTURE_2D, tex)
                gl.bindSampler(i, sampler)
            })
            gl.activeTexture(active)
            for (const flag of enabled) gl.enable(flag)
            gl.colorMask(...mask)
            gl.viewport(...viewport)
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, drawFbo)
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFbo)
            gl.useProgram(program)
            gl.bindVertexArray(array)
        }
    }
    return { run, dispose }
}

export function createGaussianGPU(backend) {
    if (!backend || typeof backend !== 'object' || Array.isArray(backend)) {
        throw new TypeError('createGaussianGPU requires a backend object')
    }
    const device = backend.device
    if (!device || typeof device !== 'object' || Array.isArray(device)) {
        throw new TypeError('createGaussianGPU requires backend.device')
    }
    const queue = backend.queue
    if (!queue || typeof queue !== 'object' || Array.isArray(queue)) {
        throw new TypeError('createGaussianGPU requires backend.queue')
    }
    const pipelines = {}
    for (const [name, spec] of Object.entries(gaussianPasses)) {
        const module = device.createShaderModule({ label: name, code: vertexWGSL + spec.wgsl })
        const entries = spec.inputs.map((_, binding) => ({
            binding, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' },
        }))
        const perObject = name === 'project' || name === 'pack'
        if (perObject) {
            entries.push({ binding: entries.length, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } })
        }
        const layout = device.createBindGroupLayout({ entries })
        const over = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
        const targets = name === 'over'
            ? [{ format: 'rgba16float', blend: { color: over, alpha: over } }]
            : [{ format: 'rgba32float' }]
        if (perObject) targets.push({ format: 'rgba32float' })
        const pipeline = device.createRenderPipeline({
            label: name,
            layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
            vertex: { module, entryPoint: 'vs' },
            fragment: { module, entryPoint: 'fs', targets },
        })
        pipelines[name] = { layout, pipeline }
    }

    function run(render) {
        if (typeof render !== 'function') {
            throw new TypeError('Gaussian pass runner requires a render callback function')
        }
        // Scene lighting and depth are still in the open frame's command encoder.
        const frameEncoder = backend.commandEncoder
        const encoder = frameEncoder ?? device.createCommandEncoder({ label: 'Gaussian projection' })
        const output = render((name, sources, targets, camera, buffer) => {
            const { row, inputs, outputs } = readPassIO(pipelines, name, sources, targets, camera)
            const { pipeline, layout } = pipelines[name]
            const entries = inputs.map((input, binding) => ({ binding, resource: input.renderView }))
            if (camera) {
                const { offset, bytes } = camera
                if (name === 'project') queue.writeBuffer(buffer, offset, bytes)
                entries.push({ binding: entries.length, resource: { buffer, offset, size: bytes.byteLength } })
            }
            const pass = encoder.beginRenderPass({
                label: name,
                colorAttachments: outputs.map(output => ({
                    view: output.renderView, storeOp: 'store',
                    loadOp: loadsPreviousRows(name, row) ? 'load' : 'clear',
                })),
            })
            try {
                if (camera) pass.setViewport(0, row, outputs[0].width, inputs[0].height, 0, 1)
                pass.setPipeline(pipeline)
                pass.setBindGroup(0, device.createBindGroup({ layout, entries }))
                pass.draw(3)
            } finally {
                pass.end()
            }
        })
        if (frameEncoder == null) queue.submit([encoder.finish()])
        return output
    }
    return { run, dispose() { for (const name of Object.keys(pipelines)) delete pipelines[name] } }
}
