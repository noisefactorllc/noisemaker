import { lowerSignalBinary, SIGNAL_GLSL, SIGNAL_WGSL } from '../../src/scene/signal-shaders.js'
import { SIGNAL_GOLDENS } from './scene-signal-reference.mjs'

// Read native float32 values before display conversion, including the integer
// operands that would otherwise exercise integer division in both languages.
function feedback(gl, hash, inputs) {
    const program = gl.createProgram()
    const previous = gl.getParameter(gl.CURRENT_PROGRAM)
    const previousVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING)
    const previousBuffer = gl.getParameter(gl.ARRAY_BUFFER_BINDING)
    const previousFeedback = gl.getParameter(gl.TRANSFORM_FEEDBACK_BINDING)
    const previousTarget = gl.getParameter(gl.TRANSFORM_FEEDBACK_BUFFER_BINDING)
    const discard = gl.isEnabled(gl.RASTERIZER_DISCARD)
    const vao = gl.createVertexArray()
    const target = gl.createTransformFeedback()
    const src = gl.createBuffer()
    const dst = gl.createBuffer()
    const shader = (type, code) => {
        const sh = gl.createShader(type)
        gl.shaderSource(sh, code)
        gl.compileShader(sh)
        gl.attachShader(program, sh)
        gl.deleteShader(sh)
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh))
    }
    try {
        shader(gl.VERTEX_SHADER, `#version 300 es
precision highp float;
precision highp int;
${hash}
${SIGNAL_GLSL}
layout(location=0) in uvec4 sampleBits;
out vec4 answer;
void main() {
    float n = nm_snoise(uintBitsToFloat(sampleBits.xyz), sampleBits.w);
    answer = vec4(n, floor((n + 1.0) * 127.5 + 0.5),
        ${lowerSignalBinary('glsl', '/', '1', '4')}, ${lowerSignalBinary('glsl', '%', '-5', '3')});
    gl_Position = vec4(0.0, 0.0, 0.0, 1.0);
}`)
        shader(gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float; out vec4 c; void main(){ c=vec4(0.0); }')
        gl.transformFeedbackVaryings(program, ['answer'], gl.INTERLEAVED_ATTRIBS)
        gl.linkProgram(program)
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program))
        gl.useProgram(program)
        gl.bindVertexArray(vao)
        gl.bindBuffer(gl.ARRAY_BUFFER, src)
        gl.bufferData(gl.ARRAY_BUFFER, inputs, gl.STATIC_DRAW)
        gl.vertexAttribIPointer(0, 4, gl.UNSIGNED_INT, 0, 0)
        gl.enableVertexAttribArray(0)
        gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, target)
        gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, dst)
        gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, inputs.byteLength, gl.STREAM_READ)
        gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, dst)
        gl.enable(gl.RASTERIZER_DISCARD)
        gl.beginTransformFeedback(gl.POINTS)
        gl.drawArrays(gl.POINTS, 0, SIGNAL_GOLDENS.length)
        gl.endTransformFeedback()
        gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null)
        gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, dst)
        const out = new Float32Array(inputs.length)
        gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, out)
        if (gl.getError() !== gl.NO_ERROR) throw new Error('WebGL2 signal feedback failed')
        return out
    } finally {
        if (!discard) gl.disable(gl.RASTERIZER_DISCARD)
        gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, previousFeedback)
        gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, previousTarget)
        gl.bindVertexArray(previousVao)
        gl.bindBuffer(gl.ARRAY_BUFFER, previousBuffer)
        gl.useProgram(previous)
        gl.deleteTransformFeedback(target)
        gl.deleteVertexArray(vao)
        gl.deleteBuffer(src)
        gl.deleteBuffer(dst)
        gl.deleteProgram(program)
    }
}

async function compute(device, hash, inputs) {
    const size = inputs.byteLength
    const buffer = usage => device.createBuffer({ size, usage })
    const src = buffer(GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST)
    const dst = buffer(GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC)
    const readback = buffer(GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ)
    try {
        const module = device.createShaderModule({ code: `
${hash}
${SIGNAL_WGSL}
@group(0) @binding(0) var<storage, read> samples: array<vec4u>;
@group(0) @binding(1) var<storage, read_write> results: array<vec4f>;
@compute @workgroup_size(1)
fn main(@builtin(global_invocation_id) id: vec3u) {
    let bits = samples[id.x];
    let n = nm_snoise(bitcast<vec3f>(bits.xyz), bits.w);
    results[id.x] = vec4f(n, floor((n + 1.0) * 127.5 + 0.5),
        ${lowerSignalBinary('wgsl', '/', '1', '4')}, ${lowerSignalBinary('wgsl', '%', '-5', '3')});
}` })
        const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } })
        device.queue.writeBuffer(src, 0, inputs)
        const group = device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [src, dst].map((buffer, binding) => ({ binding, resource: { buffer } }))
        })
        const encoder = device.createCommandEncoder()
        const pass = encoder.beginComputePass()
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group)
        pass.dispatchWorkgroups(SIGNAL_GOLDENS.length)
        pass.end()
        encoder.copyBufferToBuffer(dst, 0, readback, 0, size)
        device.queue.submit([encoder.finish()])
        await readback.mapAsync(GPUMapMode.READ)
        const out = new Float32Array(readback.getMappedRange().slice(0))
        readback.unmap()
        return out
    } finally {
        src.destroy()
        dst.destroy()
        readback.destroy()
    }
}

function formatVal(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return '[unprintable]'
    }
}

export async function verifySignalVectors(backend) {
    if (!backend || typeof backend !== 'object' || Array.isArray(backend) || typeof backend.getName !== 'function') {
        throw new TypeError('verifySignalVectors requires a backend with getName()')
    }
    const rawName = backend.getName()
    const normalized = typeof rawName === 'string' ? rawName.toLowerCase() : null
    if (normalized !== 'webgl2' && normalized !== 'webgpu') {
        throw new RangeError(`verifySignalVectors backend.getName() must return webgl2 or webgpu (got ${formatVal(rawName)})`)
    }
    const webgpu = normalized === 'webgpu'
    if (webgpu) {
        if (!Object.hasOwn(backend, 'device') || !backend.device || typeof backend.device !== 'object' || Array.isArray(backend.device)) {
            throw new TypeError('verifySignalVectors requires a webgpu backend with an own device object')
        }
    } else if (!Object.hasOwn(backend, 'gl') || !backend.gl || typeof backend.gl !== 'object' || Array.isArray(backend.gl)) {
        throw new TypeError('verifySignalVectors requires a webgl2 backend with an own gl object')
    }
    const response = await fetch('/shaders/shared/hash.' + (webgpu ? 'wgsl' : 'glsl'))
    if (!response.ok) throw new Error('Cannot load shared shader hash')
    const hash = await response.text()
    const values = new Float32Array(SIGNAL_GOLDENS.length * 4)
    const bits = new Uint32Array(values.buffer)
    SIGNAL_GOLDENS.forEach(([x, y, z, seed], i) => {
        values.set([x, y, z], 4 * i)
        bits[4 * i + 3] = seed
    })
    const out = webgpu ? await compute(backend.device, hash, bits) : feedback(backend.gl, hash, bits)
    let maxError = 0
    SIGNAL_GOLDENS.forEach(([, , , , expected, pin], i) => {
        const [n, byte, division, remainder] = out.subarray(i * 4, i * 4 + 4)
        const error = Math.abs(n - expected)
        if (!(error <= 1e-6) || byte !== pin || division !== 0.25 || remainder !== -2) {
            throw new Error(`Scene signal vector ${i}: ${n}, ${byte}, ${division}, ${remainder}, expected ${expected}, ${pin}, 0.25, -2`)
        }
        maxError = Math.max(maxError, error)
    })
    return { vectors: SIGNAL_GOLDENS.length, maxError }
}
