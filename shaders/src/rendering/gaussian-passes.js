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

function compileGL(backend, spec) {
    const gl = backend.gl
    const program = gl.createProgram()
    let vs, fs
    try {
        vs = backend.compileShader(gl.VERTEX_SHADER, vertexGLSL)
        fs = backend.compileShader(gl.FRAGMENT_SHADER, spec.glsl)
        gl.attachShader(program, vs)
        gl.attachShader(program, fs)
        gl.linkProgram(program)
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program))
        const location = name => gl.getUniformLocation(program, name)
        return {
            program, inputs: spec.inputs.map(location),
            view: location('objectView'), projection: location('projection'),
            viewport: location('viewport'), capacity: location('capacity'),
        }
    } catch (error) {
        gl.deleteProgram(program)
        throw error
    } finally {
        if (vs) gl.deleteShader(vs)
        if (fs) gl.deleteShader(fs)
    }
}

// Keep projection and accumulation independent of the caller's GL state.
// No filtered sampling, blending or fixed-function depth test is involved.
export function createGaussianGL(backend) {
    const gl = backend.gl
    const programs = {}
    const vao = gl.createVertexArray()
    const fbo = gl.createFramebuffer()
    const flags = [gl.BLEND, gl.CULL_FACE, gl.DEPTH_TEST, gl.SCISSOR_TEST, gl.STENCIL_TEST, gl.RASTERIZER_DISCARD]
    const units = [0, 1, 2, 3]
    function dispose() {
        for (const { program } of Object.values(programs)) gl.deleteProgram(program)
        gl.deleteVertexArray(vao)
        gl.deleteFramebuffer(fbo)
    }
    try {
        if (!vao || !fbo) throw new Error('Gaussian framebuffer allocation failed')
        for (const [name, spec] of Object.entries(gaussianPasses)) programs[name] = compileGL(backend, spec)
    } catch (error) {
        dispose()
        throw error
    }
    function draw(name, inputs, outputs, camera) {
        const pass = programs[name]
        gl.useProgram(pass.program)
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fbo)
        const { width, height } = outputs[0]
        gl.viewport(0, 0, width, height)
        for (const i of [0, 1]) {
            gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, outputs[i]?.handle ?? null, 0)
        }
        gl.drawBuffers(outputs.length === 2 ? [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1] : [gl.COLOR_ATTACHMENT0])
        if (gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
            throw new Error(`Incomplete Gaussian framebuffer for ${name}`)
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
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        const error = gl.getError()
        if (error !== gl.NO_ERROR) throw new Error(`Gaussian ${name} failed with GL error ${error}`)
    }
    function run(render) {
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
    const { device, queue } = backend
    const pipelines = {}
    for (const [name, spec] of Object.entries(gaussianPasses)) {
        const module = device.createShaderModule({ label: name, code: vertexWGSL + spec.wgsl })
        const entries = spec.inputs.map((_, binding) => ({
            binding, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' },
        }))
        if (name === 'project') {
            entries.push({ binding: entries.length, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } })
        }
        const layout = device.createBindGroupLayout({ entries })
        const targets = [{ format: 'rgba32float' }]
        if (name === 'project') targets.push({ format: 'rgba32float' })
        const pipeline = device.createRenderPipeline({
            label: name,
            layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
            vertex: { module, entryPoint: 'vs' },
            fragment: { module, entryPoint: 'fs', targets },
        })
        pipelines[name] = { layout, pipeline }
    }

    function run(render) {
        const encoder = device.createCommandEncoder({ label: 'Gaussian projection' })
        const output = render((name, inputs, outputs, camera, buffer) => {
            const { pipeline, layout } = pipelines[name]
            const entries = inputs.map((input, binding) => ({ binding, resource: input.renderView }))
            if (camera) {
                queue.writeBuffer(buffer, 0, camera.bytes)
                entries.push({ binding: entries.length, resource: { buffer } })
            }
            const pass = encoder.beginRenderPass({
                label: name,
                colorAttachments: outputs.map(output => ({
                    view: output.renderView, loadOp: 'clear', storeOp: 'store',
                })),
            })
            pass.setPipeline(pipeline)
            pass.setBindGroup(0, device.createBindGroup({ layout, entries }))
            pass.draw(3)
            pass.end()
        })
        queue.submit([encoder.finish()])
        return output
    }
    return { run, dispose() { for (const name of Object.keys(pipelines)) delete pipelines[name] } }
}
