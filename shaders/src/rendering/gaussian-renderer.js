import { assertGaussianRenderable } from '../runtime/point-resource.js'
import { computeTextureBytes } from '../runtime/gpu-memory-budget.js'
import { projectionMatrix, validateProgramCamera, viewMatrix } from '../scene/camera-contract.js'
import { mat4 } from '../scene/math.js'
import { createGaussianGL, createGaussianGPU } from './gaussian-passes.js'

let nextView = 0

// Two matrices, image dimensions and clipping planes, then capacity rounded
// up to the uniform struct's vec4 alignment.
function cameraBlock() {
    const bytes = new ArrayBuffer(160)
    return {
        bytes, view: new Float32Array(bytes, 0, 16), projection: new Float32Array(bytes, 64, 16),
        viewport: new Float32Array(bytes, 128, 4), capacity: new Int32Array(bytes, 144, 1),
    }
}

/**
 * A single camera's projection of one Gaussian PointResource. The caller owns
 * the resource and supplies a complete program camera on each render. The returned
 * texture is linear premultiplied RGBA32F in image coordinates, valid until
 * the next render or disposal. Views share only the source point textures.
 */
export class GaussianRenderer {
    constructor(backend, resource) {
        assertGaussianRenderable(resource)
        this.backend = backend
        this.resource = resource
        this.budget = resource.budget
        this.owner = `gaussian_${++nextView}`
        this.camera = cameraBlock()
        this.passes = null
        this.storage = null
        this.disposed = false
    }

    _renderView(width, height, render) {
        const old = this.storage
        const { backend, resource, budget, owner } = this
        const resourceWidth = resource.width, resourceHeight = resource.height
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
            records.push({ id, name, spec, category, owner, bytes: computeTextureBytes(spec) })
            if (old) retired.push(old[name])
        }
        if (resizePoints) {
            texture('centers', 'view', resourceWidth, resourceHeight)
            texture('conics', 'view', resourceWidth, resourceHeight)
            texture('mergedOrderA', 'order', resourceWidth, resourceHeight)
            texture('mergedOrderB', 'order', resourceWidth, resourceHeight)
        }
        if (!old && backend.device) {
            records.push({
                id: `${owner}_uniform`, name: 'uniform', category: 'view', owner,
                bytes: this.camera.bytes.byteLength,
            })
        }
        if (resizeImage) texture('color', 'target', width, height)
        const created = []
        const output = budget.transaction(records, {
            context: 'Gaussian view',
            releaseIds: retired,
            allocate: () => {
                if (!old) this.passes = backend.gl ? createGaussianGL(backend) : createGaussianGPU(backend)
                return this.passes.run(draw => {
                    for (const item of records) {
                        if (item.spec) {
                            backend.createTexture(item.id, item.spec)
                            next[item.name] = item.id
                        } else {
                            next.uniform = backend.device.createBuffer({
                                size: item.bytes, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
                            })
                        }
                        created.push(item)
                    }
                    return render(draw, next)
                })
            },
            rollback: () => {
                for (const item of created) {
                    if (item.spec) backend.destroyTexture(item.id)
                    else next.uniform.destroy()
                }
                if (!old) {
                    this.passes?.dispose()
                    this.passes = null
                }
            },
            commit: result => {
                for (const id of retired) backend.destroyTexture(id)
                return result
            },
        })
        for (const item of records) {
            budget.updateHandle(item.id, item.spec ? backend.textures.get(item.id).handle : next.uniform)
        }
        this.storage = next
        return output
    }

    render(camera, { width, height, projection = 'perspective' }) {
        const { resource, backend, camera: block } = this
        if (this.disposed || resource.disposed) throw new Error('Cannot render a disposed Gaussian view or resource')
        validateProgramCamera(camera)
        const name = backend.getName().toLowerCase()
        const limit = backend.capabilities.maxTextureSize
        if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= limit)) {
            throw new RangeError('Invalid Gaussian view dimensions')
        }
        viewMatrix(block.view, camera)
        mat4.multiply(block.view, block.view, resource.localTransform)
        projectionMatrix(block.projection, camera, { width, height }, { projection, backend: name })
        block.viewport.set([width, height, camera.near, camera.far])
        block.capacity[0] = resource.capacity

        const textures = backend.textures
        const attributes = resource.attributes
        const attribute = key => {
            const descriptor = attributes[key]
            const id = descriptor?.textureId
            const tex = textures.get(id)
            // A converted emitter borrows its positions from the pipeline.
            // Only owned textures have records in this resource's budget.
            if (!tex || tex.format !== 'rgba32f' || tex.width !== resource.width || tex.height !== resource.height ||
                (descriptor.owned && resource.budget.get(id)?.handle !== tex.handle)) {
                throw new Error(`Missing Gaussian ${key} texture on ${name}`)
            }
            return tex
        }
        const positions = attribute('xyz')
        const scale = attribute('scale')
        const rotation = attribute('rotation')
        const colors = attribute('linearColor')
        const ids = attribute('ids')
        return this._renderView(width, height, (draw, view) => {
            const centers = textures.get(view.centers)
            const conics = textures.get(view.conics)
            draw('project', [positions, scale, rotation, colors], [centers, conics], block, view.uniform)
            let order = view.mergedOrderA, scratch = view.mergedOrderB
            draw('keys', [centers], [textures.get(order)])
            for (let run = 1; run < resource.width * resource.height; run *= 2) {
                draw('merge', [textures.get(order), ids], [textures.get(scratch)])
                const prior = order
                order = scratch
                scratch = prior
            }
            draw('resolve', [textures.get(order), centers, conics, colors], [textures.get(view.color)])
            return { texture: view.color, centers: view.centers, conics: view.conics, order, revision: resource.revision }
        })
    }

    dispose() {
        if (this.disposed) return
        this.disposed = true
        this.passes?.dispose()
        this.passes = null
        const view = this.storage
        if (view) {
            for (const id of [view.centers, view.conics, view.mergedOrderA, view.mergedOrderB, view.color]) {
                this.backend.destroyTexture(id)
            }
            view.uniform?.destroy()
            this.budget.releaseOwner(this.owner)
            this.storage = null
        }
    }
}
