/**
 * Rays against the triangles of a scene, on the CPU.
 *
 * The triangles are the engine's own: its primitives under its world transforms, with
 * every copy. So a test can ask what a view shows and whether a light arrives, without
 * the renderer.
 */
import { createMeshGeometry } from '../../src/geometry/primitives.js'
import { compile } from '../../src/lang/index.js'
import { composeWorldMatrix } from '../../src/rendering/mesh-instancing.js'
import { MeshRenderer } from '../../src/rendering/mesh-renderer.js'
import { compileScene } from '../../src/rendering/scene-compiler.js'
import { CasterBoxes, ShadowView } from '../../src/rendering/shadow-fit.js'
import { collectBindings, evaluateBindings } from '../../src/scene/bindings.js'
import { mat4 } from '../../src/scene/linalg.js'
import { SceneTree } from '../../src/scene/tree.js'

export const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
export const sub = (a, b) => add(a, b, -1)
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k]
export const unit = a => scale(a, 1 / Math.hypot(...a))

/** The tree of a program at a moment of its loop. */
export function sceneAt(dsl, phase = 0) {
    const tree = SceneTree.fromIR(compileScene(compile(dsl)))
    evaluateBindings(collectBindings(tree), phase)
    tree.signalPhase = phase
    if (tree.hasReplicateNodes) tree.expandReplicatedInstances(phase)
    return tree
}

/** The fit of the map of each shadowed light. */
export function shadowFits(tree) {
    const meshes = new MeshRenderer({ createTexture() {}, uploadMeshData() {} }, 'glsl')
    const boxes = new CasterBoxes()
    boxes.collect(tree.getMeshNodes(), tree.getVolumeNodes(), node => meshes.getBounds(node.meshType, node.meshParams))
    return tree.lights.filter(light => light.shadow).map(light => {
        const view = new ShadowView()
        view.fit(unit(light.worldDirection ?? light.direction), boxes)
        return view
    })
}

/** World triangles of the meshes: corners, the normals that they are lit with, the normal of their winding, and the mesh. */
export function sceneTriangles(tree) {
    const triangles = []
    for (const node of tree.getMeshNodes()) {
        const { positions, normals, indices } = createMeshGeometry(node.meshType, node.meshParams).geo
        const worlds = node.instances
            ? node.instances.map((record, k) => composeWorldMatrix(mat4.create(), node.getWorldMatrix(), record, node.id, [k]))
            : [node.getWorldMatrix()]
        for (const m of worlds) {
            const place = i => [0, 1, 2].map(r => m[r] * positions[i * 3] + m[4 + r] * positions[i * 3 + 1] + m[8 + r] * positions[i * 3 + 2] + m[12 + r])
            const inverse = mat4.create()
            mat4.invert(inverse, m)
            const lean = i => unit([0, 1, 2].map(r => inverse[r * 4] * normals[i * 3] + inverse[r * 4 + 1] * normals[i * 3 + 1] + inverse[r * 4 + 2] * normals[i * 3 + 2]))
            // A mirrored transform turns the winding around. The renderer keeps outer faces outside.
            const turned = dot(cross([m[0], m[1], m[2]], [m[4], m[5], m[6]]), [m[8], m[9], m[10]]) < 0 ? -1 : 1
            for (let i = 0; i < indices.length; i += 3) {
                const corners = [place(indices[i]), place(indices[i + 1]), place(indices[i + 2])]
                const face = scale(cross(sub(corners[1], corners[0]), sub(corners[2], corners[0])), turned)
                if (Math.hypot(...face) > 1e-14) triangles.push({ corners, normals: [lean(indices[i]), lean(indices[i + 1]), lean(indices[i + 2])], normal: unit(face), id: node.id })
            }
        }
    }
    return triangles
}

/** The normal that a triangle is lit with at one of its points. */
export function shadingNormal({ corners: [a, b, c], normals, normal }, point) {
    const area = (p, q) => dot(cross(sub(p, point), sub(q, point)), normal)
    return unit(add(add(scale(normals[0], area(b, c)), normals[1], area(c, a)), normals[2], area(a, b)))
}

/** Answers rays against a set of triangles. */
export class Tracer {
    constructor(triangles) {
        this.triangles = triangles
        this.root = this._split(triangles.map((_, i) => i))
    }

    _split(list) {
        const low = [Infinity, Infinity, Infinity]
        const high = [-Infinity, -Infinity, -Infinity]
        for (const i of list) {
            for (const corner of this.triangles[i].corners) {
                for (let k = 0; k < 3; k++) {
                    low[k] = Math.min(low[k], corner[k])
                    high[k] = Math.max(high[k], corner[k])
                }
            }
        }
        if (list.length <= 4) return { low, high, list }
        const axis = [0, 1, 2].reduce((best, k) => (high[k] - low[k] > high[best] - low[best] ? k : best), 0)
        const middle = i => this.triangles[i].corners.reduce((sum, corner) => sum + corner[axis], 0)
        list.sort((a, b) => middle(a) - middle(b))
        const half = list.length >> 1
        return { low, high, parts: [this._split(list.slice(0, half)), this._split(list.slice(half))] }
    }

    /**
     * The nearest triangle on a ray, or null.
     * @param {number[]} origin
     * @param {number[]} way
     * @param {{near?: number, front?: boolean, any?: boolean, only?: (triangle: object) => boolean}} [options]
     *   front leaves out triangles that show their back. any returns the first one found.
     */
    hit(origin, way, { near = 0, front = false, any = false, only } = {}) {
        let best = null
        const visit = node => {
            let [from, to] = [near, best ? best.t : Infinity]
            for (let k = 0; k < 3; k++) {
                const [a, b] = [(node.low[k] - 1e-9 - origin[k]) / way[k], (node.high[k] + 1e-9 - origin[k]) / way[k]]
                if (Number.isNaN(a) || Number.isNaN(b)) continue
                from = Math.max(from, Math.min(a, b))
                to = Math.min(to, Math.max(a, b))
            }
            if (from > to || (any && best)) return
            if (node.parts) return node.parts.forEach(visit)
            for (const i of node.list) {
                const triangle = this.triangles[i]
                const facing = dot(triangle.normal, way)
                if (facing === 0 || (front && facing > 0) || (only && !only(triangle))) continue
                const [a, b, c] = triangle.corners
                const t = dot(triangle.normal, sub(a, origin)) / facing
                if (t <= near || (best && t >= best.t)) continue
                const p = add(origin, way, t)
                const sides = [[a, b], [b, c], [c, a]].map(([u, v]) => dot(cross(sub(v, u), sub(p, u)), triangle.normal))
                if (sides.every(side => side >= 0) || sides.every(side => side <= 0)) best = { t, triangle, point: p }
            }
        }
        visit(this.root)
        return best
    }
}

/** The camera keywords of a view. */
export const cameraText = ({ pos, target, fov, height, up, near, far }) => `camera(${[
    height ? `projection: "orthographic", height: ${height}` : `fov: ${fov}`,
    `pos: [${pos}]`, `target: [${target}]`, up && `up: [${up}]`, near && `near: ${near}`, far && `far: ${far}`
].filter(Boolean).join(', ')})`

/** The ray through a pixel, counted from the bottom left. */
export function viewRay({ pos, target, fov, height, up = [0, 1, 0] }, x, y, width, rows) {
    const forward = unit(sub(target, pos))
    const right = unit(cross(forward, up))
    const top = cross(right, forward)
    const half = height ? height / 2 : Math.tan(fov * Math.PI / 360)
    const aside = add(scale(right, ((x + 0.5) / width * 2 - 1) * half * width / rows), top, ((y + 0.5) / rows * 2 - 1) * half)
    return height ? { origin: add(pos, aside), way: forward } : { origin: pos, way: unit(add(forward, aside)) }
}
