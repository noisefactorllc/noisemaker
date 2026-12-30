import { numericViewLength } from '../scene/linalg.js'
import { gaussianPasses } from './gaussian-shaders.js'

const MAX_PROTO_DEPTH = 64
const SET_HAS = Set.prototype.has
const SET_ADD = Set.prototype.add
const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag).get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at
const TYPED_ARRAY_BYTE_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteLength').get
const DATAVIEW_BYTE_LENGTH = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteLength').get
const ARRAY_BUFFER_BYTE_LENGTH = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength').get
const ARRAY_BUFFER_DETACHED = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached')?.get

function isObjectPrototype(proto) {
    if (proto === Object.prototype) return true
    if (proto === null || Object.getPrototypeOf(proto) !== null) return false
    const ctorDesc = Object.getOwnPropertyDescriptor(proto, 'constructor')
    if (!ctorDesc || !('value' in ctorDesc) || typeof ctorDesc.value !== 'function' || ctorDesc.value.prototype !== proto) {
        return false
    }
    const hasOwnDesc = Object.getOwnPropertyDescriptor(proto, 'hasOwnProperty')
    const toStrDesc = Object.getOwnPropertyDescriptor(proto, 'toString')
    return Boolean(
        hasOwnDesc && 'value' in hasOwnDesc && typeof hasOwnDesc.value === 'function' &&
        toStrDesc && 'value' in toStrDesc && typeof toStrDesc.value === 'function'
    )
}

function readObjectProperty(target, key) {
    if (target === null || (typeof target !== 'object' && typeof target !== 'function') || Array.isArray(target)) {
        return undefined
    }
    let current = target
    let seen = null
    for (let depth = 0; current !== null && depth < MAX_PROTO_DEPTH; depth++) {
        if (isObjectPrototype(current)) return undefined
        if (Object.hasOwn(current, key)) return target[key]
        const next = Object.getPrototypeOf(current)
        if (next === null || next === current) return undefined
        if (depth > 0) {
            if (!seen) {
                seen = new Set()
                SET_ADD.call(seen, target)
                SET_ADD.call(seen, current)
            }
            if (SET_HAS.call(seen, next)) return undefined
            SET_ADD.call(seen, next)
        }
        current = next
    }
    return undefined
}

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function appendOwnArrayItem(target, value) {
    Object.defineProperty(target, target.length, { __proto__: null, value, writable: true, enumerable: true, configurable: true })
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key)
        ? obj[key]
        : undefined
}

function safeArrayLength(arr) {
    const length = arr.length
    return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : -1
}

function readFirstNumericElement(value) {
    if (Array.isArray(value)) {
        const length = safeArrayLength(value)
        return length >= 1 && Object.hasOwn(value, 0) ? value[0] : undefined
    }
    if (numericViewLength(value) >= 1) {
        return TYPED_ARRAY_AT.call(value, 0)
    }
    return undefined
}

function liveByteLength(value) {
    if (value === null || typeof value !== 'object') return -1
    if (ArrayBuffer.isView(value)) {
        const tag = TYPED_ARRAY_TAG.call(value)
        if (tag !== undefined) {
            try {
                TYPED_ARRAY_AT.call(value, 0)
                return TYPED_ARRAY_BYTE_LENGTH.call(value)
            } catch {
                return -1
            }
        }
        try {
            return DATAVIEW_BYTE_LENGTH.call(value)
        } catch {
            return -1
        }
    }
    try {
        const len = ARRAY_BUFFER_BYTE_LENGTH.call(value)
        if (ARRAY_BUFFER_DETACHED && ARRAY_BUFFER_DETACHED.call(value)) return -1
        return len
    } catch {
        return -1
    }
}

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
        const inputs = []
        for (let i = 0; i < spec.inputs.length; i++) {
            appendOwnArrayItem(inputs, location(spec.inputs[i]))
        }
        return {
            program, inputs,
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
        if (!isPlainRecord(texture)) {
            throw new TypeError(`Gaussian pass '${name}' ${kind}[${i}] must be a texture object`)
        }
        appendOwnArrayItem(textures, texture)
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
    const inputCount = safeArrayLength(inputs)
    if (inputCount < 0) {
        throw new RangeError(`Gaussian pass '${name}' requires a valid inputs array length`)
    }
    let row = 0
    if (camera) {
        const firstRow = ownProp(camera, 'firstRow')
        row = readFirstNumericElement(firstRow)
        if (!Number.isFinite(row)) {
            throw new TypeError(`Gaussian pass '${name}' requires camera.firstRow with a finite numeric first element`)
        }
        if (inputCount === 0) {
            throw new RangeError(`Gaussian pass '${name}' requires a non-empty inputs array for the camera viewport`)
        }
    }
    const sources = passTextures(inputs, inputCount, name, 'input')
    const outputCount = Array.isArray(outputs) ? safeArrayLength(outputs) : -1
    if (outputCount <= 0 || (maxOutputs !== undefined && outputCount > maxOutputs)) {
        throw new RangeError(`Gaussian pass '${name}' requires a non-empty outputs array`)
    }
    return { row, inputs: sources, outputs: passTextures(outputs, outputCount, name, 'output') }
}

// Keep projection and accumulation independent of the caller's GL state.
// Only the final scene overlay enables premultiplied source-over blending.
export function createGaussianGL(backend) {
    if (!isPlainRecord(backend)) {
        throw new TypeError('createGaussianGL requires a backend object')
    }
    const gl = readObjectProperty(backend, 'gl')
    if (!isPlainRecord(gl)) {
        throw new TypeError('createGaussianGL requires backend.gl')
    }
    const compileShader = readObjectProperty(backend, 'compileShader')
    if (typeof compileShader !== 'function') {
        throw new TypeError('createGaussianGL requires backend.compileShader')
    }
    const compile = Function.prototype.bind.call(compileShader, backend)
    const programs = Object.create(null)
    const vao = gl.createVertexArray()
    const fbo = gl.createFramebuffer()
    const flags = [gl.BLEND, gl.CULL_FACE, gl.DEPTH_TEST, gl.SCISSOR_TEST, gl.STENCIL_TEST, gl.RASTERIZER_DISCARD]
    const passNames = Object.keys(gaussianPasses)
    let maxInputs = 0
    for (let i = 0; i < passNames.length; i++) {
        const count = gaussianPasses[passNames[i]].inputs.length
        if (count > maxInputs) maxInputs = count
    }
    const units = []
    for (let i = 0; i < maxInputs; i++) appendOwnArrayItem(units, i)
    function dispose() {
        const programList = Object.values(programs)
        for (let i = 0; i < programList.length; i++) gl.deleteProgram(programList[i].program)
        gl.deleteVertexArray(vao)
        gl.deleteFramebuffer(fbo)
    }
    try {
        if (!vao || !fbo) throw new Error('Gaussian framebuffer allocation failed')
        for (let i = 0; i < passNames.length; i++) {
            const name = passNames[i]
            programs[name] = compileGL(gl, compile, gaussianPasses[name])
        }
    } catch (error) {
        dispose()
        throw error
    }
    function draw(name, sources, targets, camera) {
        const { row, inputs, outputs } = readPassIO(programs, name, sources, targets, camera, 2)
        let cameraState = null
        if (camera) {
            const capacity = readFirstNumericElement(ownProp(camera, 'capacity'))
            if (!Number.isFinite(capacity)) {
                throw new TypeError(`Gaussian pass '${name}' requires camera.capacity with a finite numeric first element`)
            }
            cameraState = {
                view: ownProp(camera, 'view'),
                projection: ownProp(camera, 'projection'),
                viewport: ownProp(camera, 'viewport'),
                capacity,
            }
        }
        const pass = programs[name]
        gl.useProgram(pass.program)
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fbo)
        const { width, height } = outputs[0]
        if (cameraState) gl.viewport(0, row, width, inputs[0].height)
        else gl.viewport(0, 0, width, height)
        for (let i = 0; i < 2; i++) {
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
        for (let i = 0; i < inputs.length; i++) {
            const tex = inputs[i]
            gl.activeTexture(gl.TEXTURE0 + i)
            gl.bindTexture(gl.TEXTURE_2D, tex.handle)
            gl.uniform1i(pass.inputs[i], i)
        }
        if (cameraState) {
            gl.uniformMatrix4fv(pass.view, false, cameraState.view)
            gl.uniformMatrix4fv(pass.projection, false, cameraState.projection)
            gl.uniform4fv(pass.viewport, cameraState.viewport)
            gl.uniform1i(pass.capacity, cameraState.capacity)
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
        const enabled = []
        for (let i = 0; i < flags.length; i++) {
            if (gl.isEnabled(flags[i])) appendOwnArrayItem(enabled, flags[i])
        }
        const bindings = []
        for (let i = 0; i < units.length; i++) {
            const unit = units[i]
            gl.activeTexture(gl.TEXTURE0 + unit)
            appendOwnArrayItem(bindings, [gl.getParameter(gl.TEXTURE_BINDING_2D), gl.getParameter(gl.SAMPLER_BINDING)])
        }
        try {
            for (let i = 0; i < enabled.length; i++) gl.disable(enabled[i])
            for (let i = 0; i < units.length; i++) gl.bindSampler(units[i], null)
            gl.colorMask(true, true, true, true)
            gl.bindVertexArray(vao)
            return render(draw)
        } finally {
            for (let i = 0; i < bindings.length; i++) {
                const binding = bindings[i]
                gl.activeTexture(gl.TEXTURE0 + i)
                gl.bindTexture(gl.TEXTURE_2D, binding[0])
                gl.bindSampler(i, binding[1])
            }
            gl.activeTexture(active)
            for (let i = 0; i < enabled.length; i++) gl.enable(enabled[i])
            gl.colorMask(mask[0], mask[1], mask[2], mask[3])
            gl.viewport(viewport[0], viewport[1], viewport[2], viewport[3])
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, drawFbo)
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFbo)
            gl.useProgram(program)
            gl.bindVertexArray(array)
        }
    }
    return { run, dispose }
}

export function createGaussianGPU(backend) {
    if (!isPlainRecord(backend)) {
        throw new TypeError('createGaussianGPU requires a backend object')
    }
    const device = readObjectProperty(backend, 'device')
    if (!isPlainRecord(device)) {
        throw new TypeError('createGaussianGPU requires backend.device')
    }
    const queue = readObjectProperty(backend, 'queue')
    if (!isPlainRecord(queue)) {
        throw new TypeError('createGaussianGPU requires backend.queue')
    }
    const pipelines = Object.create(null)
    const passNames = Object.keys(gaussianPasses)
    for (let pi = 0; pi < passNames.length; pi++) {
        const name = passNames[pi]
        const spec = gaussianPasses[name]
        const module = device.createShaderModule({ label: name, code: vertexWGSL + spec.wgsl })
        const entries = []
        for (let binding = 0; binding < spec.inputs.length; binding++) {
            appendOwnArrayItem(entries, {
                binding, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' },
            })
        }
        const perObject = name === 'project' || name === 'pack'
        if (perObject) {
            appendOwnArrayItem(entries, { binding: entries.length, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } })
        }
        const layout = device.createBindGroupLayout({ entries })
        const over = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
        const targets = name === 'over'
            ? [{ format: 'rgba16float', blend: { color: over, alpha: over } }]
            : [{ format: 'rgba32float' }]
        if (perObject) appendOwnArrayItem(targets, { format: 'rgba32float' })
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
        const frameEncoder = readObjectProperty(backend, 'commandEncoder')
        const encoder = frameEncoder ?? device.createCommandEncoder({ label: 'Gaussian projection' })
        const output = render((name, sources, targets, camera, buffer) => {
            const { row, inputs, outputs } = readPassIO(pipelines, name, sources, targets, camera)
            let cameraState = null
            if (camera) {
                const offset = ownProp(camera, 'offset')
                const bytes = ownProp(camera, 'bytes')
                const byteSize = liveByteLength(bytes)
                if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
                    throw new TypeError(`Gaussian pass '${name}' requires a non-negative integer camera.offset`)
                }
                if (byteSize < 0) {
                    throw new TypeError(`Gaussian pass '${name}' requires a valid live camera.bytes buffer`)
                }
                cameraState = { offset, bytes, byteSize }
            }
            const { pipeline, layout } = pipelines[name]
            const entries = []
            for (let binding = 0; binding < inputs.length; binding++) {
                appendOwnArrayItem(entries, { binding, resource: inputs[binding].renderView })
            }
            if (cameraState) {
                const { offset, bytes, byteSize } = cameraState
                if (name === 'project') queue.writeBuffer(buffer, offset, bytes)
                appendOwnArrayItem(entries, { binding: entries.length, resource: { buffer, offset, size: byteSize } })
            }
            const colorAttachments = []
            const loadOp = loadsPreviousRows(name, row) ? 'load' : 'clear'
            for (let i = 0; i < outputs.length; i++) {
                appendOwnArrayItem(colorAttachments, {
                    view: outputs[i].renderView, storeOp: 'store', loadOp,
                })
            }
            const pass = encoder.beginRenderPass({
                label: name,
                colorAttachments,
            })
            try {
                if (cameraState) pass.setViewport(0, row, outputs[0].width, inputs[0].height, 0, 1)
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
    return {
        run,
        dispose() {
            const names = Object.keys(pipelines)
            for (let i = 0; i < names.length; i++) delete pipelines[names[i]]
        },
    }
}
