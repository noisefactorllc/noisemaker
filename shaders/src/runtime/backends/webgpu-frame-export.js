import { EXPORT_DISPLAY_P3_WGSL } from '../display-p3-conversion.js'

const ALPHA_MODES = Object.freeze([
    'straight',
    'opaque',
    'premultiplied'
])

function alphaModeIndex(mode) {
    for (let i = 0; i < ALPHA_MODES.length; i++) {
        if (ALPHA_MODES[i] === mode) return i
    }
    return -1
}

// The source binding, the fullscreen triangle and the source read, which both
// resolve shaders share.
const RESOLVE_SOURCE = `
@group(0) @binding(0) var sourceTexture: texture_2d<f32>;

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
    let positions = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -1.0),
        vec2<f32>(3.0, -1.0),
        vec2<f32>(-1.0, 3.0)
    );
    var output: VertexOutput;
    output.position = vec4<f32>(positions[vertexIndex], 0.0, 1.0);
    return output;
}

fn loadColor(position: vec4<f32>) -> vec4<f32> {
    // Match the row orientation used when presenting the surface to the canvas.
    let sourceSize = textureDimensions(sourceTexture);
    let sourceCoord = vec2<i32>(i32(position.x), i32(sourceSize.y) - 1 - i32(position.y));
    return textureLoad(sourceTexture, sourceCoord, 0);
}
`

const RESOLVE_SHADER = `${RESOLVE_SOURCE}
@fragment
fn straight_main(input: VertexOutput) -> @location(0) vec4<f32> {
    return loadColor(input.position);
}

@fragment
fn opaque_main(input: VertexOutput) -> @location(0) vec4<f32> {
    let color = loadColor(input.position);
    return vec4<f32>(color.rgb, 1.0);
}

@fragment
fn premultiplied_main(input: VertexOutput) -> @location(0) vec4<f32> {
    let color = loadColor(input.position);
    return vec4<f32>(color.rgb * color.a, color.a);
}
`

// A display-p3 descriptor reads the stored surface value as premultiplied,
// matching canvas presentation: clamped to sRGB first unless the program
// declares `gamut p3` (NM_CLAMP_TO_SRGB false), unpremultiplied for the
// curves, then resolved to straight, premultiplied, or opaque (canvas over
// black).
const DISPLAY_P3_RESOLVE_SHADER = `
override NM_CLAMP_TO_SRGB: bool = true;
${EXPORT_DISPLAY_P3_WGSL}${RESOLVE_SOURCE}
@fragment
fn straight_main(input: VertexOutput) -> @location(0) vec4<f32> {
    return nmExportDisplayP3Straight(loadColor(input.position), NM_CLAMP_TO_SRGB);
}

@fragment
fn opaque_main(input: VertexOutput) -> @location(0) vec4<f32> {
    let premultiplied = nmExportDisplayP3Premultiplied(loadColor(input.position), NM_CLAMP_TO_SRGB);
    return vec4<f32>(premultiplied.rgb, 1.0);
}

@fragment
fn premultiplied_main(input: VertexOutput) -> @location(0) vec4<f32> {
    return nmExportDisplayP3Premultiplied(loadColor(input.position), NM_CLAMP_TO_SRGB);
}
`

// The half-float target retains extended sRGB and Display P3. Keep the
// descriptor's alpha interpretation and the program's input gamut policy.
const FLOAT_RESOLVE_SHADER = `
override NM_DISPLAY_P3: bool = false;
override NM_CLAMP_TO_SRGB: bool = true;
override NM_ALPHA_MODE: u32 = 0u;
${EXPORT_DISPLAY_P3_WGSL}${RESOLVE_SOURCE}
@fragment
fn float_main(input: VertexOutput) -> @location(0) vec4<f32> {
    let color = loadColor(input.position);
    let a = clamp(color.a, 0.0, 1.0);
    var rgb = color.rgb;
    if (NM_DISPLAY_P3) {
        if (NM_CLAMP_TO_SRGB) { rgb = clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)); }
        rgb = nmExtendedP3(rgb, a, NM_ALPHA_MODE == 0u);
    } else if (NM_ALPHA_MODE == 0u && a > 0.0) {
        rgb /= a;
    }
    rgb = clamp(rgb, vec3<f32>(-65504.0), vec3<f32>(65504.0));
    return vec4<f32>(rgb, select(a, 1.0, NM_ALPHA_MODE == 1u));
}
`

function checkedProduct(left, right, message) {
    const value = left * right
    if (!Number.isSafeInteger(value)) throw new RangeError(message)
    return value
}

function ownProp(obj, key) {
    return Object.hasOwn(obj, key) ? obj[key] : undefined
}

function validateDescriptor(descriptor) {
    if (!descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor)) {
        throw new TypeError('Frame export descriptor must be an object')
    }
    const width = ownProp(descriptor, 'width')
    const height = ownProp(descriptor, 'height')
    const format = ownProp(descriptor, 'format')
    const colorSpace = ownProp(descriptor, 'colorSpace')
    const alphaMode = ownProp(descriptor, 'alphaMode')
    const fps = ownProp(descriptor, 'fps')
    if (!Number.isSafeInteger(width) || width <= 0) {
        throw new RangeError('Frame export width must be a positive integer')
    }
    if (!Number.isSafeInteger(height) || height <= 0) {
        throw new RangeError('Frame export height must be a positive integer')
    }
    if (format !== 'rgba8unorm' && format !== 'rgba16float') {
        throw new TypeError("WebGPU frame export format must be 'rgba8unorm' or 'rgba16float'")
    }
    if (colorSpace !== 'srgb' && colorSpace !== 'display-p3') {
        throw new TypeError("WebGPU frame export colorSpace must be 'srgb' or 'display-p3'")
    }
    if (alphaModeIndex(alphaMode) === -1) {
        throw new TypeError("WebGPU frame export alphaMode must be 'opaque', 'straight', or 'premultiplied'")
    }
    if (!Number.isFinite(fps) || fps <= 0) {
        throw new RangeError('Frame export fps must be finite and positive')
    }

    const rowStride = checkedProduct(
        width,
        format === 'rgba16float' ? 8 : 4,
        'Frame export dimensions are too large'
    )
    const alignedRows = Math.ceil(rowStride / 256)
    const bytesPerRow = checkedProduct(
        alignedRows,
        256,
        'Frame export aligned row size is too large'
    )
    const bufferSize = checkedProduct(
        bytesPerRow,
        height,
        'Frame export dimensions are too large'
    )
    const packedSize = checkedProduct(
        rowStride,
        height,
        'Frame export dimensions are too large'
    )

    return { width, height, format, colorSpace, alphaMode, rowStride, bytesPerRow, bufferSize, packedSize }
}

const NO_ERROR = Symbol('no-error')

function firstError(current, error) {
    return current !== NO_ERROR ? current : error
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
            return typeof value
        }
    }
}

export class WebGPUFrameExportAdapter {
    constructor(backend, gpuConstants = globalThis) {
        const device = backend?.device
        const queue = device && backend.queue
        if (!queue || !(backend.textures instanceof Map)) {
            throw new TypeError('WebGPU frame export requires a backend with device, queue, and textures')
        }
        this.backend = backend
        this.device = device
        this.queue = queue
        this.gpuConstants = gpuConstants
        this._shared = null
        this._bindGroups = new WeakMap()
        this._registeredSlots = new WeakSet()
        this._slotCount = 0
    }

    createSlot(index, descriptor) {
        const layout = validateDescriptor(descriptor)
        const limits = this.device.limits
        if (layout.bufferSize > limits?.maxBufferSize) {
            throw new RangeError('Frame export staging buffer exceeds maxBufferSize')
        }
        if (Math.max(layout.width, layout.height) > limits?.maxTextureDimension2D) {
            throw new RangeError('Frame export texture exceeds maxTextureDimension2D')
        }
        const constants = this._getConstants()
        const data = new Uint8Array(layout.packedSize)
        const slot = {
            index,
            width: layout.width,
            height: layout.height,
            colorSpace: layout.colorSpace,
            alphaMode: layout.alphaMode,
            rowStride: layout.rowStride,
            bytesPerRow: layout.bytesPerRow,
            bufferSize: layout.bufferSize,
            data,
            frame: {
                width: layout.width,
                height: layout.height,
                rowStride: layout.rowStride,
                data,
                colorSpace: layout.colorSpace
            },
            resolveTexture: null,
            resolveView: null,
            buffer: null,
            state: 'idle',
            error: null,
            mapPromise: null,
            generation: 0,
            destroyed: false,
            registered: false
        }

        try {
            this._ensureShared(constants)
            if (layout.format === 'rgba16float') {
                slot.frame.format = layout.format
                slot.pipelines = this._floatPipelines(slot)
            } else {
                this._ensureBytePipelines()
                if (slot.colorSpace === 'display-p3') this._ensureDisplayP3Pipelines(slot.alphaMode)
            }
            slot.resolveTexture = this.device.createTexture({
                size: {
                    width: slot.width,
                    height: slot.height,
                    depthOrArrayLayers: 1
                },
                format: layout.format,
                usage: constants.GPUTextureUsage.RENDER_ATTACHMENT |
                    constants.GPUTextureUsage.COPY_SRC
            })
            if (!slot.resolveTexture) {
                throw new Error('Failed to create WebGPU frame export resolve texture')
            }
            slot.resolveView = slot.resolveTexture.createView()
            if (!slot.resolveView) {
                throw new Error('Failed to create WebGPU frame export resolve texture view')
            }
            slot.buffer = this.device.createBuffer({
                size: slot.bufferSize,
                usage: constants.GPUBufferUsage.COPY_DST |
                    constants.GPUBufferUsage.MAP_READ
            })
            if (!slot.buffer) {
                throw new Error('Failed to create WebGPU frame export staging buffer')
            }

            this._registeredSlots.add(slot)
            slot.registered = true
            this._slotCount++
            return slot
        } catch (error) {
            try {
                slot.buffer?.destroy()
            } catch {
                // Preserve the original allocation failure.
            }
            try {
                slot.resolveTexture?.destroy()
            } catch {
                // Preserve the original allocation failure.
            }
            if (this._slotCount === 0) this._destroyShared()
            throw error
        }
    }

    begin(slot, textureId) {
        this._assertUsableSlot(slot)
        if (slot.state !== 'idle') {
            throw new Error('WebGPU frame export slot already has a pending map')
        }

        const source = this.backend.textures.get(textureId)
        const handle = source && ownProp(source, 'handle')
        const view = handle && ownProp(source, 'view')
        if (!handle || !view) {
            throw new Error(`WebGPU frame export texture ${formatValue(textureId)} not found`)
        }
        if (ownProp(source, 'cube') || ownProp(source, 'is3D')) {
            throw new TypeError('Frame export requires a 2D texture')
        }
        const sourceWidth = ownProp(source, 'width')
        const sourceHeight = ownProp(source, 'height')
        const { width, height } = slot
        if (sourceWidth !== width || sourceHeight !== height) {
            throw new Error(
                `WebGPU frame export source extent ${formatValue(sourceWidth)}x${formatValue(sourceHeight)} ` +
                `does not match configured extent ${width}x${height}`
            )
        }
        if (typeof handle !== 'object' && typeof handle !== 'function') {
            throw new TypeError('WebGPU frame export source texture identity must be an object')
        }

        const bindGroup = this._getBindGroup(handle, view)
        const encoder = this.device.createCommandEncoder()
        const renderPass = encoder.beginRenderPass({
            colorAttachments: [{
                view: slot.resolveView,
                clearValue: { r: 0, g: 0, b: 0, a: 0 },
                loadOp: 'clear',
                storeOp: 'store'
            }]
        })
        // A display-p3 slot reads the current program's gamut directive, frame by frame.
        const displayP3 = slot.colorSpace === 'display-p3'
        const variant = displayP3 && this.backend.gamutOf?.() === 'p3' ? 'unclamped' : 'clamped'
        const pipelines = slot.pipelines
        const pipeline = pipelines ? pipelines[variant]
            : displayP3 ? this._shared.displayP3[slot.alphaMode][variant] : this._shared.pipelines[slot.alphaMode]
        renderPass.setPipeline(pipeline)
        renderPass.setBindGroup(0, bindGroup)
        renderPass.draw(3, 1, 0, 0)
        renderPass.end()
        encoder.copyTextureToBuffer(
            { texture: slot.resolveTexture },
            {
                buffer: slot.buffer,
                bytesPerRow: slot.bytesPerRow,
                rowsPerImage: height
            },
            {
                width,
                height,
                depthOrArrayLayers: 1
            }
        )
        const commandBuffer = encoder.finish()
        this.queue.submit([commandBuffer])

        const token = ++slot.generation
        slot.state = 'pending'
        slot.error = null
        try {
            const mapPromise = slot.buffer.mapAsync(this._getConstants().GPUMapMode.READ)
            const then = mapPromise?.then
            if (typeof then !== 'function') {
                throw new TypeError('WebGPU frame export mapAsync must return a promise')
            }
            slot.mapPromise = mapPromise
            Reflect.apply(then, mapPromise, [
                () => {
                    if (slot.destroyed || slot.generation !== token || slot.state !== 'pending') return
                    slot.mapPromise = null
                    slot.state = 'ready'
                },
                error => {
                    if (slot.destroyed || slot.generation !== token || slot.state !== 'pending') return
                    slot.mapPromise = null
                    slot.error = error instanceof Error ? error : new Error(formatValue(error))
                    slot.state = 'failed'
                }
            ])
        } catch (error) {
            slot.generation++
            slot.state = 'idle'
            slot.error = null
            slot.mapPromise = null
            throw error
        }
    }

    poll(slot) {
        this._assertUsableSlot(slot)
        if (slot.state === 'pending') return false
        if (slot.state === 'ready') return true
        if (slot.state === 'failed') {
            const error = slot.error || new Error('WebGPU frame export mapping failed')
            slot.error = null
            slot.mapPromise = null
            slot.state = 'idle'
            throw error
        }
        throw new Error('WebGPU frame export slot has no pending map')
    }

    read(slot) {
        this._assertUsableSlot(slot)
        if (slot.state !== 'ready') {
            throw new Error('WebGPU frame export slot is not ready after a completed map')
        }

        try {
            const mappedRange = slot.buffer.getMappedRange()
            if (mappedRange.byteLength !== slot.bufferSize) {
                throw new RangeError('WebGPU frame export mapped size does not match the staging buffer')
            }
            const { bytesPerRow, rowStride } = slot
            if (bytesPerRow === rowStride) {
                slot.data.set(new Uint8Array(mappedRange))
            } else {
                // Both pixel formats are word-aligned. Copy into the packed
                // frame without writing to MAP_READ or creating per-row views.
                const source = new Uint32Array(mappedRange)
                const packed = new Uint32Array(slot.data.buffer)
                const stride = bytesPerRow / 4
                const width = rowStride / 4
                const height = slot.height
                let dest = 0
                for (let row = 0; row < height; row++) {
                    const start = row * stride
                    for (let i = 0; i < width; i++) packed[dest++] = source[start + i]
                }
            }
            return slot.frame
        } finally {
            try {
                slot.buffer.unmap()
            } finally {
                slot.generation++
                slot.mapPromise = null
                slot.error = null
                slot.state = 'idle'
            }
        }
    }

    destroySlot(slot) {
        if (!slot || slot.destroyed) return
        this._assertUsableSlot(slot)

        slot.destroyed = true
        slot.generation++
        const previousState = slot.state
        slot.state = 'destroyed'
        slot.pipelines = null
        slot.error = null
        slot.mapPromise = null
        let error = NO_ERROR

        if (previousState === 'pending' || previousState === 'ready') {
            try {
                slot.buffer?.unmap()
            } catch (unmapError) {
                error = firstError(error, unmapError)
            }
        }
        try {
            slot.resolveTexture?.destroy()
        } catch (textureError) {
            error = firstError(error, textureError)
        }
        try {
            slot.buffer?.destroy()
        } catch (bufferError) {
            error = firstError(error, bufferError)
        }

        this._registeredSlots.delete(slot)
        slot.registered = false
        this._slotCount--
        if (this._slotCount === 0) this._destroyShared()
        if (error !== NO_ERROR) throw error
    }

    _assertUsableSlot(slot) {
        if (!this._registeredSlots.has(slot) || slot.destroyed) {
            throw new Error('WebGPU frame export slot is not usable')
        }
    }

    _getConstants() {
        const constants = this.gpuConstants
        if (!constants?.GPUTextureUsage ||
            !constants?.GPUBufferUsage ||
            !constants?.GPUMapMode ||
            !constants?.GPUShaderStage) {
            throw new Error('WebGPU frame export constants are unavailable')
        }
        return constants
    }

    _ensureShared(constants) {
        if (this._shared) return

        const bindGroupLayout = this.device.createBindGroupLayout({
            entries: [{
                binding: 0,
                visibility: constants.GPUShaderStage.FRAGMENT,
                texture: {
                    sampleType: 'unfilterable-float',
                    viewDimension: '2d',
                    multisampled: false
                }
            }]
        })
        const pipelineLayout = this.device.createPipelineLayout({
            bindGroupLayouts: [bindGroupLayout]
        })
        this._shared = {
            bindGroupLayout, pipelineLayout, pipelines: null,
            displayP3Module: null, displayP3: {}, floatModule: null, floatPipelines: {}
        }
    }

    _floatPipelines(slot) {
        const shared = this._shared
        const key = `${slot.colorSpace}/${slot.alphaMode}`
        if (shared.floatPipelines[key]) return shared.floatPipelines[key]
        shared.floatModule ??= this.device.createShaderModule({ code: FLOAT_RESOLVE_SHADER })
        const displayP3 = slot.colorSpace === 'display-p3'
        const pipeline = clampToSrgb => this.device.createRenderPipeline({
            layout: shared.pipelineLayout,
            vertex: { module: shared.floatModule, entryPoint: 'vs_main' },
            fragment: {
                module: shared.floatModule,
                entryPoint: 'float_main',
                constants: {
                    NM_DISPLAY_P3: displayP3 ? 1 : 0,
                    NM_CLAMP_TO_SRGB: clampToSrgb ? 1 : 0,
                    NM_ALPHA_MODE: alphaModeIndex(slot.alphaMode)
                },
                targets: [{ format: 'rgba16float' }]
            },
            primitive: { topology: 'triangle-list' }
        })
        const clamped = pipeline(displayP3)
        const pair = { clamped, unclamped: displayP3 ? pipeline(false) : clamped }
        shared.floatPipelines[key] = pair
        return pair
    }

    _ensureBytePipelines() {
        if (this._shared.pipelines) return
        const { pipelineLayout } = this._shared
        const shaderModule = this.device.createShaderModule({ code: RESOLVE_SHADER })
        const pipelines = {}
        for (let i = 0; i < ALPHA_MODES.length; i++) {
            const alphaMode = ALPHA_MODES[i]
            pipelines[alphaMode] = this.device.createRenderPipeline({
                layout: pipelineLayout,
                vertex: {
                    module: shaderModule,
                    entryPoint: 'vs_main'
                },
                fragment: {
                    module: shaderModule,
                    entryPoint: `${alphaMode}_main`,
                    targets: [{ format: 'rgba8unorm' }]
                },
                primitive: { topology: 'triangle-list' }
            })
        }
        this._shared.pipelines = pipelines
    }

    // The display-p3 pipelines of one alpha mode, clamped and unclamped, made
    // with the first display-p3 slot that uses it.
    _ensureDisplayP3Pipelines(alphaMode) {
        const shared = this._shared
        if (shared.displayP3[alphaMode]) return
        shared.displayP3Module ??= this.device.createShaderModule({ code: DISPLAY_P3_RESOLVE_SHADER })
        const pipeline = clampToSrgb => this.device.createRenderPipeline({
            layout: shared.pipelineLayout,
            vertex: {
                module: shared.displayP3Module,
                entryPoint: 'vs_main'
            },
            fragment: {
                module: shared.displayP3Module,
                entryPoint: `${alphaMode}_main`,
                constants: { NM_CLAMP_TO_SRGB: clampToSrgb ? 1 : 0 },
                targets: [{ format: 'rgba8unorm' }]
            },
            primitive: { topology: 'triangle-list' }
        })
        shared.displayP3[alphaMode] = { clamped: pipeline(true), unclamped: pipeline(false) }
    }

    _getBindGroup(handle, view) {
        let bindGroup = this._bindGroups.get(handle)
        if (!bindGroup) {
            bindGroup = this.device.createBindGroup({
                layout: this._shared.bindGroupLayout,
                entries: [{ binding: 0, resource: view }]
            })
            this._bindGroups.set(handle, bindGroup)
        }
        return bindGroup
    }

    _destroyShared() {
        this._shared = null
        this._bindGroups = new WeakMap()
    }
}
