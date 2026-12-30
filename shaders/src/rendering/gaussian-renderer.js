import { assertGaussianRenderable } from '../runtime/point-resource.js'
import { alignBytes, computeTextureBytes } from '../runtime/gpu-memory-budget.js'
import { projectionMatrix, toWebGPUClip, validateProgramCamera, viewMatrix } from '../scene/camera-contract.js'
import { mat4 } from '../scene/math.js'
import { createGaussianGL, createGaussianGPU } from './gaussian-passes.js'

let nextView = 0

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag)?.get
const TYPED_ARRAY_BUFFER = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'buffer')?.get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length')?.get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at
const ARRAY_BUFFER_DETACHED = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached')?.get

function isBufferDetached(buffer) {
    if (!buffer || typeof buffer !== 'object') return false
    if (ARRAY_BUFFER_DETACHED) {
        try {
            return Boolean(ARRAY_BUFFER_DETACHED.call(buffer))
        } catch {
            return false
        }
    }
    return Boolean(buffer.detached)
}

function snapshotFiniteMat4(value) {
    if (Array.isArray(value)) {
        if (value.length !== 16) return null
        const out = new Float32Array(16)
        for (let i = 0; i < 16; i++) {
            const desc = Object.getOwnPropertyDescriptor(value, i)
            if (!desc || !Object.hasOwn(desc, 'value')) return null
            const component = desc.value
            if (typeof component !== 'number' || !Number.isFinite(Math.fround(component))) return null
            out[i] = component
        }
        return out
    }
    if (value === null || typeof value !== 'object' || !TYPED_ARRAY_TAG || !TYPED_ARRAY_AT) return null
    let tag
    try {
        tag = TYPED_ARRAY_TAG.call(value)
    } catch {
        return null
    }
    if (!tag || tag === 'BigInt64Array' || tag === 'BigUint64Array') return null
    let length
    try {
        TYPED_ARRAY_AT.call(value, 0)
        if (isBufferDetached(TYPED_ARRAY_BUFFER.call(value))) return null
        length = TYPED_ARRAY_LENGTH.call(value)
    } catch {
        return null
    }
    if (length !== 16) return null
    const out = new Float32Array(16)
    for (let i = 0; i < 16; i++) {
        const component = TYPED_ARRAY_AT.call(value, i)
        if (typeof component !== 'number' || !Number.isFinite(Math.fround(component))) return null
        out[i] = component
    }
    return out
}

function safeArrayLength(list) {
    const length = list.length
    return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : 0
}

function appendOwnArrayItem(list, item) {
    Object.defineProperty(list, list.length, {
        __proto__: null,
        value: item, writable: true, enumerable: true, configurable: true
    })
}

function validateBackend(backend) {
    if (!backend || typeof backend !== 'object' || Array.isArray(backend) || ArrayBuffer.isView(backend)) {
        throw new TypeError('GaussianRenderer requires a backend object')
    }
    const textures = backend.textures
    if (!textures || typeof textures.get !== 'function') {
        throw new TypeError('GaussianRenderer requires backend.textures Map')
    }
    const capabilities = backend.capabilities
    if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities) || ArrayBuffer.isView(capabilities)) {
        throw new TypeError('GaussianRenderer requires backend.capabilities object')
    }
    if (typeof backend.getName !== 'function' || typeof backend.destroyTexture !== 'function') {
        throw new TypeError('GaussianRenderer requires backend.getName() and backend.destroyTexture()')
    }
    const device = backend.device
    if (!device) return 0
    const align = device.limits?.minUniformBufferOffsetAlignment
    if (typeof align !== 'number' || !Number.isSafeInteger(align) || align <= 0) {
        throw new TypeError('GaussianRenderer requires WebGPU device.limits.minUniformBufferOffsetAlignment to be a positive safe integer')
    }
    return align
}

// The last uniform vector holds the live capacity and the object's first row.
function cameraBlock() {
    const bytes = new ArrayBuffer(160)
    return {
        bytes, view: new Float32Array(bytes, 0, 16), projection: new Float32Array(bytes, 64, 16),
        viewport: new Float32Array(bytes, 128, 4), capacity: new Int32Array(bytes, 144, 1),
        firstRow: new Int32Array(bytes, 148, 1), offset: 0,
    }
}

/**
 * A single camera's projection of Gaussian point resources on a shared budget.
 * The caller owns the objects and supplies the camera on each render. The returned
 * texture is linear premultiplied RGBA32F in image coordinates, valid until
 * the next render or disposal. Views share only the source point textures.
 * Give each owner a distinct object ID in the scene for deterministic ties.
 */
export class GaussianRenderer {
    constructor(backend, resource) {
        const alignment = validateBackend(backend)
        const resources = []
        if (Array.isArray(resource)) {
            const count = safeArrayLength(resource)
            for (let i = 0; i < count; i++) {
                appendOwnArrayItem(resources, Object.hasOwn(resource, i) ? resource[i] : undefined)
            }
        } else {
            appendOwnArrayItem(resources, resource)
        }
        if (!resources.length) throw new RangeError('A Gaussian view requires a point resource')
        assertGaussianRenderable(resources[0])
        const budget = resources[0].budget
        for (let i = 1; i < resources.length; i++) {
            assertGaussianRenderable(resources[i])
            if (resources[i].budget !== budget) throw new Error('Gaussian objects must share a GPU budget')
        }
        this.backend = backend
        this.resource = resources.length === 1 ? resources[0] : null
        this.resources = Object.freeze(resources)
        this.budget = budget
        this.view = mat4.create()
        this.owner = `gaussian_${++nextView}`
        this.camera = cameraBlock()
        this.uniformStride = alignment ? alignBytes(this.camera.bytes.byteLength, alignment) : 0
        this.passes = null
        this.storage = null
        this.disposed = false
    }

    _renderView(width, height, resourceWidth, resourceHeight, render) {
        const old = this.storage
        const { backend, resources, budget, owner } = this
        const resizePoints = old?.resourceWidth !== resourceWidth || old?.resourceHeight !== resourceHeight
        const resizeImage = old?.width !== width || old?.height !== height
        if (!resizePoints && !resizeImage) {
            return this.passes.run(draw => render(draw, old))
        }

        // Replacements of point storage and the viewport are independent.
        // Admit both together when they change in the same frame.
        const next = { ...old, width, height, resourceWidth, resourceHeight, generation: (old?.generation ?? 0) + 1 }
        const records = []
        const retired = []
        function texture(name, category, w, h) {
            const id = `${owner}_${category}_${name}_${next.generation}`
            const spec = { width: w, height: h, format: 'rgba32f', usage: ['render', 'sample', 'copySrc'] }
            appendOwnArrayItem(records, { id, name, spec, category, owner, bytes: computeTextureBytes(spec) })
            if (old) appendOwnArrayItem(retired, old[name])
        }
        if (resizePoints) {
            texture('centers', 'view', resourceWidth, resourceHeight)
            texture('conics', 'view', resourceWidth, resourceHeight)
            if (resources.length > 1) {
                texture('colors', 'view', resourceWidth, resourceHeight)
                texture('mergedOrderIds', 'order', resourceWidth, resourceHeight)
            }
            texture('mergedOrderA', 'order', resourceWidth, resourceHeight)
            texture('mergedOrderB', 'order', resourceWidth, resourceHeight)
        }
        if (!old && backend.device) {
            appendOwnArrayItem(records, {
                id: `${owner}_uniform`, name: 'uniform', category: 'view', owner,
                bytes: (resources.length - 1) * this.uniformStride + this.camera.bytes.byteLength,
            })
        }
        if (resizeImage) texture('color', 'target', width, height)
        const created = []
        const output = budget.transaction(records, {
            context: 'Gaussian view',
            releaseIds: retired,
            allocate: () => {
                if (typeof backend.createTexture !== 'function') {
                    throw new TypeError('GaussianRenderer requires backend.createTexture()')
                }
                if (!old) this.passes = backend.gl ? createGaussianGL(backend) : createGaussianGPU(backend)
                return this.passes.run(draw => {
                    for (let i = 0; i < records.length; i++) {
                        const item = records[i]
                        if (item.spec) {
                            backend.createTexture(item.id, item.spec)
                            next[item.name] = item.id
                        } else {
                            next.uniform = backend.device.createBuffer({
                                size: item.bytes, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
                            })
                        }
                        appendOwnArrayItem(created, item)
                    }
                    return render(draw, next)
                })
            },
            rollback: () => {
                for (let i = 0; i < created.length; i++) {
                    const item = created[i]
                    try {
                        if (item.spec) backend.destroyTexture(item.id)
                        else next.uniform?.destroy()
                    } catch {
                        // Best-effort rollback; preserve original allocation error.
                    }
                }
                if (!old) {
                    try {
                        this.passes?.dispose()
                    } catch {
                        // Best-effort rollback; preserve original allocation error.
                    }
                    this.passes = null
                }
            },
            commit: result => {
                for (let i = 0; i < retired.length; i++) {
                    const id = retired[i]
                    try {
                        backend.destroyTexture(id)
                    } catch {
                        // Best-effort cleanup of retired textures.
                    }
                }
                return result
            },
        })
        for (let i = 0; i < records.length; i++) {
            const item = records[i]
            budget.updateHandle(item.id, item.spec ? backend.textures.get(item.id).handle : next.uniform)
        }
        this.storage = next
        return output
    }

    render(camera, options) {
        if (this.disposed) throw new Error('Cannot render a disposed Gaussian view')
        if (!options || typeof options !== 'object' || Array.isArray(options) || ArrayBuffer.isView(options)) {
            throw new TypeError('GaussianRenderer.render requires a viewport options object')
        }
        const width = Object.hasOwn(options, 'width') ? options.width : undefined
        const height = Object.hasOwn(options, 'height') ? options.height : undefined
        const rawProjection = Object.hasOwn(options, 'projection') ? options.projection : undefined
        const projection = rawProjection === undefined ? 'perspective' : rawProjection
        validateProgramCamera(camera)
        const { camera: block, backend } = this
        viewMatrix(this.view, camera)
        projectionMatrix(block.projection, camera, { width, height }, { projection, backend: backend.getName().toLowerCase() })
        return this._draw(camera, width, height, null)
    }

    // Use exactly the latched mesh matrices, including the tile sub-frustum.
    renderScene(camera, width, height) {
        if (this.disposed) throw new Error('Cannot render a disposed Gaussian view')
        const getView = camera && typeof camera === 'object' && !Array.isArray(camera) ? camera.getViewMatrix : undefined
        const getProjection = typeof getView === 'function' ? camera.getProjectionMatrix : undefined
        if (typeof getProjection !== 'function') {
            throw new TypeError('GaussianRenderer.renderScene requires a camera with getViewMatrix() and getProjectionMatrix()')
        }
        const { near, far } = camera
        if (typeof near !== 'number' || typeof far !== 'number' ||
            !(Math.fround(near) > 0) || !Number.isFinite(Math.fround(far)) ||
            !(Math.fround(far) > Math.fround(near))) {
            throw new RangeError('GaussianRenderer.renderScene requires finite 0 < camera.near < camera.far')
        }
        if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
            throw new RangeError('Invalid Gaussian view dimensions')
        }
        const { backend, camera: block } = this
        const depth = backend.textures.get('scene_gbuf_depth')
        const color = backend.textures.get('scene_lit_color')
        if (!depth || !color || depth.width !== width || depth.height !== height ||
            color.width !== width || color.height !== height) throw new Error('Missing Gaussian scene targets')
        const view = snapshotFiniteMat4(Reflect.apply(getView, camera, []))
        const proj = snapshotFiniteMat4(Reflect.apply(getProjection, camera, [width / height]))
        if (!view || !proj) {
            throw new TypeError('GaussianRenderer.renderScene requires 16-element finite view and projection matrices')
        }
        this.view.set(view)
        block.projection.set(proj)
        if (backend.device) toWebGPUClip(block.projection)
        return this._draw({ near, far }, width, height, { depth, color })
    }

    _draw(camera, width, height, scene) {
        const { resources, backend, camera: block } = this
        if (this.disposed) throw new Error('Cannot render a disposed Gaussian view')
        const limit = backend.capabilities?.maxTextureSize
        if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit <= 0) {
            throw new RangeError('Invalid backend maxTextureSize capability')
        }
        let resourceWidth = 0, resourceHeight = 0
        for (let i = 0; i < resources.length; i++) {
            const resource = resources[i]
            if (resource.disposed) throw new Error('Cannot render a disposed Gaussian resource')
            resourceWidth = Math.max(resourceWidth, resource.width)
            resourceHeight += resource.height
        }
        const validDim = n => Number.isSafeInteger(n) && n > 0 && n <= limit
        if (!validDim(width) || !validDim(height) || !validDim(resourceWidth) || !validDim(resourceHeight)) {
            throw new RangeError('Invalid Gaussian view dimensions')
        }
        block.viewport[0] = width
        block.viewport[1] = height
        block.viewport[2] = camera.near
        block.viewport[3] = camera.far
        const { textures } = backend
        const inputs = []
        for (let i = 0; i < resources.length; i++) {
            const resource = resources[i]
            const attributes = resource.attributes
            if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) {
                throw new Error(`Missing Gaussian attributes on ${backend.getName()}`)
            }
            const attribute = key => {
                const descriptor = attributes[key]
                const id = descriptor?.textureId
                const tex = textures.get(id)
                // Converted emitters borrow positions from their pipeline.
                if (!tex || tex.format !== 'rgba32f' || tex.width !== resource.width || tex.height !== resource.height ||
                    (descriptor.owned && resource.budget.get(id)?.handle !== tex.handle)) {
                    throw new Error(`Missing Gaussian ${key} texture on ${backend.getName()}`)
                }
                return tex
            }
            appendOwnArrayItem(inputs, {
                project: [attribute('xyz'), attribute('scale'), attribute('rotation'), attribute('linearColor')],
                ids: attribute('ids'),
            })
        }
        return this._renderView(width, height, resourceWidth, resourceHeight, (draw, view) => {
            const centers = textures.get(view.centers)
            const conics = textures.get(view.conics)
            const merged = resources.length > 1
            const colors = merged ? textures.get(view.colors) : inputs[0].project[3]
            const ids = merged ? textures.get(view.mergedOrderIds) : inputs[0].ids
            block.firstRow[0] = 0
            for (let i = 0; i < resources.length; i++) {
                const resource = resources[i]
                mat4.multiply(block.view, this.view, resource.localTransform)
                block.capacity[0] = resource.capacity
                block.offset = i * this.uniformStride
                draw('project', inputs[i].project, [centers, conics], block, view.uniform)
                if (merged) draw('pack', [inputs[i].ids, inputs[i].project[3]], [ids, colors], block, view.uniform)
                block.firstRow[0] += resource.height
            }

            let order = view.mergedOrderA, scratch = view.mergedOrderB
            draw('keys', [centers], [textures.get(order)])
            for (let run = 1; run < resourceWidth * resourceHeight; run *= 2) {
                draw('merge', [textures.get(order), ids], [textures.get(scratch)])
                const prior = order
                order = scratch
                scratch = prior
            }
            const layer = textures.get(view.color)
            const orderTex = textures.get(order)
            const sorted = [orderTex, centers, conics, colors]
            if (scene) {
                draw('visible', [orderTex, centers, conics, colors, scene.depth], [layer])
                draw('over', [layer], [scene.color])
            } else {
                draw('resolve', sorted, [layer])
            }
            let revision
            if (merged) {
                revision = []
                for (let i = 0; i < resources.length; i++) {
                    appendOwnArrayItem(revision, resources[i].revision)
                }
            } else {
                revision = resources[0].revision
            }
            return {
                texture: view.color, centers: view.centers, conics: view.conics, order,
                ids: view.mergedOrderIds ?? resources[0].getAttributeTextureId('ids'),
                revision,
            }
        })
    }

    dispose() {
        if (this.disposed) return
        this.disposed = true
        const passes = this.passes
        this.passes = null
        try {
            passes?.dispose()
        } catch {
            // Best-effort cleanup during disposal.
        }
        const view = this.storage
        this.storage = null
        if (view) {
            const viewTextureIds = [view.centers, view.conics, view.mergedOrderIds, view.colors, view.mergedOrderA, view.mergedOrderB, view.color]
            for (let i = 0; i < viewTextureIds.length; i++) {
                const id = viewTextureIds[i]
                if (id) {
                    try {
                        this.backend.destroyTexture(id)
                    } catch {
                        // Best-effort cleanup during disposal.
                    }
                }
            }
            try {
                view.uniform?.destroy()
            } catch {
                // Best-effort cleanup during disposal.
            }
        }
        this.budget.releaseOwner(this.owner)
    }
}
