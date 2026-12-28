// shaders/tests/test_scene_tree.js
import assert from 'assert'
import { SceneNode } from '../src/scene/node.js'
import { CameraNode } from '../src/scene/camera.js'
import { ProgramCamera, viewMatrix, projectionMatrix } from '../src/scene/camera-contract.js'
import { LightNode } from '../src/scene/light.js'
import { MeshNode } from '../src/scene/mesh-node.js'
import { VolumeNode } from '../src/scene/volume-node.js'
import { SceneTree } from '../src/scene/tree.js'
import { compile } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

function approx(a, b, eps = 1e-4) {
  assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`)
}

// SceneNode basics
{
  const node = new SceneNode({ id: 'test' })
  assert.strictEqual(node.id, 'test')
  assert.strictEqual(node.parent, null)
  assert.strictEqual(node.children.length, 0)
  const wm = node.getWorldMatrix()
  approx(wm[0], 1); approx(wm[5], 1); approx(wm[10], 1); approx(wm[15], 1)
}

// Parent-child hierarchy
{
  const parent = new SceneNode({ id: 'parent' })
  const child = new SceneNode({ id: 'child' })
  parent.addChild(child)
  assert.strictEqual(child.parent, parent)
  assert.strictEqual(parent.children.length, 1)
  assert.strictEqual(parent.children[0], child)
}

// Transform propagation
{
  const parent = new SceneNode({ id: 'p' })
  parent.position = [10, 0, 0]
  const child = new SceneNode({ id: 'c' })
  child.position = [0, 5, 0]
  parent.addChild(child)

  const wm = child.getWorldMatrix()
  approx(wm[12], 10)
  approx(wm[13], 5)
  approx(wm[14], 0)
}

// Dirty flag propagation
{
  const parent = new SceneNode({ id: 'p' })
  const child = new SceneNode({ id: 'c' })
  parent.addChild(child)
  child.getWorldMatrix()
  assert.ok(!child._dirty, 'clean after getWorldMatrix')
  parent.position = [1, 0, 0]
  assert.ok(child._dirty, 'child dirty after parent move')
}

// Remove child
{
  const parent = new SceneNode({ id: 'p' })
  const child = new SceneNode({ id: 'c' })
  parent.addChild(child)
  parent.removeChild(child)
  assert.strictEqual(parent.children.length, 0)
  assert.strictEqual(child.parent, null)
}

// translate
{
  const node = new SceneNode({ id: 'n' })
  node.translate(1, 2, 3)
  approx(node.position[0], 1)
  approx(node.position[1], 2)
  approx(node.position[2], 3)
  node.translate(1, 0, 0)
  approx(node.position[0], 2)
}

// CameraNode
{
  const cam = new CameraNode({
    fov: 60, near: 0.1, far: 100,
    position: [0, 2, -5], target: [0, 0, 0]
  })
  const view = cam.getViewMatrix()
  assert.strictEqual(view.length, 16)
  const proj = cam.getProjectionMatrix(16/9)
  assert.strictEqual(proj.length, 16)
}

// LightNode
{
  const light = new LightNode({
    type: 'point', position: [0, 3, 0],
    color: [1, 0.8, 0.6], intensity: 2
  })
  assert.strictEqual(light.lightType, 'point')
  assert.strictEqual(light.intensity, 2)
}

// MeshNode
{
  const mesh = new MeshNode({
    meshType: 'sphere',
    meshParams: { radius: 1 },
    material: 'mat_0',
    planarReflection: true
  })
  assert.strictEqual(mesh.meshType, 'sphere')
  assert.strictEqual(mesh.materialId, 'mat_0')
  assert.strictEqual(mesh.planarReflection, true)
}

// SceneTree.fromIR
{
  const ir = {
    camera: { fov: 60, near: 0.1, far: 100, position: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0] },
    lights: [{ type: 'directional', direction: [1, -1, 0], color: [1, 1, 1], intensity: 1 }],
    nodes: [
      { id: 'root', type: 'group', parent: null, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, children: [1] },
      { id: 'obj', type: 'mesh', parent: 0, meshType: 'sphere', meshParams: { radius: 1 }, material: 'mat_0', planarReflection: true }
    ],
    sdfs: [],
    procedurals: [],
    settings: { background: [0, 0, 0], ambient: 0.1 }
  }
  const tree = SceneTree.fromIR(ir)
  assert.ok(tree.camera instanceof ProgramCamera, 'the tree holds the program camera')
  assert.deepStrictEqual(tree.camera.toJSON(),
    { pos: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2, near: 0.1, far: 100 },
    'the camera() fields become the program camera; height keeps its default')
  assert.strictEqual(tree.lights.length, 1)
  // tree.root is a synthetic root node; IR nodes are children of it
  const rootGroup = tree.root.children[0]
  assert.strictEqual(rootGroup.id, 'root')
  assert.strictEqual(rootGroup.children.length, 1)
  const obj = tree.getById('obj')
  assert.ok(obj !== null)
  assert.strictEqual(obj.meshType, 'sphere')
  assert.strictEqual(obj.planarReflection, true)
  assert.strictEqual(tree.getPlanarReflector(), obj)
}

// SceneTree traversal
{
  const ir = {
    camera: { fov: 60, near: 0.1, far: 100, position: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0] },
    lights: [],
    nodes: [
      { id: 'a', type: 'group', parent: null, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, children: [1, 2] },
      { id: 'b', type: 'mesh', parent: 0, meshType: 'box', meshParams: {}, material: null },
      { id: 'c', type: 'mesh', parent: 0, meshType: 'sphere', meshParams: {}, material: null }
    ],
    sdfs: [],
    procedurals: [],
    settings: {}
  }
  const tree = SceneTree.fromIR(ir)
  const meshes = tree.getMeshNodes()
  assert.strictEqual(meshes.length, 2)
}

// rotateX/Y/Z
{
  const node = new SceneNode({ id: 'r' })
  node.rotateX(45)
  approx(node.rotation[0], 45)
  node.rotateY(90)
  approx(node.rotation[1], 90)
  node.rotateZ(30)
  approx(node.rotation[2], 30)
  // Incremental
  node.rotateX(10)
  approx(node.rotation[0], 55)
  assert.ok(node._dirty, 'dirty after rotation')
}

// lookAt
{
  const node = new SceneNode({ id: 'l', position: [0, 0, 0] })
  // Looking straight ahead along +Z
  node.lookAt([0, 0, 10])
  approx(node.rotation[0], 0)
  approx(node.rotation[1], 0)
  approx(node.rotation[2], 0)
  // Looking along +X
  node.lookAt([10, 0, 0])
  approx(node.rotation[0], 0)
  approx(node.rotation[1], 90)
  // Looking up at 45 degrees along +Z
  node.lookAt([0, 10, 10])
  approx(node.rotation[0], -45)
  approx(node.rotation[1], 0)

  // A finite diagonal can have an unrepresentable horizontal length.
  for (const distance of [Number.MAX_VALUE, Number.MIN_VALUE]) {
    for (const sign of [1, -1]) {
      node.lookAt([distance, sign * distance, -distance])
      const forward = node.getWorldMatrix().subarray(8, 11)
      approx(forward[0], 1 / Math.sqrt(3))
      approx(forward[1], sign / Math.sqrt(3))
      approx(forward[2], -1 / Math.sqrt(3))
    }
  }
  node.position = [3, -2, 1]
  node.rotation = [0, 0, 30]
  node.lookAt([4, -1, 2])
  approx(node.rotation[0], -Math.atan2(1, Math.sqrt(2)) * 180 / Math.PI)
  approx(node.rotation[1], 45)
  approx(node.rotation[2], 0)
  node.lookAt([Infinity, -2, 1])
  approx(node.rotation[0], 0)
  approx(node.rotation[1], 90)
  assert.ok(node.getWorldMatrix().every(Number.isFinite))
}

// A light follows a moved group, even when the old and new parents have equal matrix versions.
{
  const left = new SceneNode({ position: [-3, 0, 0] })
  const right = new SceneNode({ position: [4, 0, 0], scale: [-2, 1, 1] })
  const group = new SceneNode({ position: [1, 0, 0] })
  const light = new LightNode({ position: [1, 2, 3], direction: [1, 0, 0] })
  light.group = group
  left.addChild(group)
  assert.deepStrictEqual(light.worldPosition, [-1, 2, 3])
  right.getWorldMatrix()
  right.addChild(group)
  assert.deepStrictEqual(left.children, [])
  assert.deepStrictEqual(light.worldPosition, [0, 2, 3])
  approx(light.worldDirection[0], -1)
  right.position[0] = 7
  assert.deepStrictEqual(light.worldPosition, [3, 2, 3])
  right.removeChild(group)
  assert.deepStrictEqual(light.worldPosition, [2, 2, 3])
  approx(light.worldDirection[0], 1)
  assert.deepStrictEqual(light.position, [1, 2, 3])
}

// CameraNode with custom id
{
  const cam = new CameraNode({ id: 'mycam', fov: 90 })
  assert.strictEqual(cam.id, 'mycam')
}

// removeChild clears the removed node's inherited transform
{
  const parent = new SceneNode({ id: 'p', position: [10, 0, 0] })
  const child = new SceneNode({ id: 'c', position: [0, 5, 0] })
  parent.addChild(child)

  const attached = child.getWorldMatrix()
  approx(attached[12], 10)
  approx(attached[13], 5)

  parent.removeChild(child)
  const detached = child.getWorldMatrix()
  approx(detached[12], 0, 1e-4)
  approx(detached[13], 5)
}

// LightNode spot angle default is in DEGREES, matching the DSL compiler's
// buildLight() default of 45 and scene-renderer's degrees-to-radians convert.
{
  const light = new LightNode({ type: 'spot' })
  assert.strictEqual(light.angle, 45)
  // An explicit angle is passed through untouched (still degrees).
  const explicit = new LightNode({ type: 'spot', angle: 30 })
  assert.strictEqual(explicit.angle, 30)
}

// CameraNode ignores scene-graph parenting: warn once when a camera is
// parented under a transform that would otherwise have moved it.
{
  const warnings = []
  const realWarn = console.warn
  console.warn = (...args) => { warnings.push(args.join(' ')) }
  try {
    const moving = new SceneNode({ id: 'rig', position: [10, 0, 0] })
    const cam = new CameraNode({ position: [0, 0, 5], target: [0, 0, 0] })
    moving.addChild(cam)
    cam.getViewMatrix()
    cam.getViewMatrix()
    assert.strictEqual(warnings.length, 1, 'warns exactly once')
    assert.ok(/parent/i.test(warnings[0]), warnings[0])

    // An identity-transform parent changes nothing, so it stays quiet.
    const still = new SceneNode({ id: 'still' })
    const cam2 = new CameraNode({ position: [0, 0, 5] })
    still.addChild(cam2)
    cam2.getViewMatrix()
    assert.strictEqual(warnings.length, 1, 'identity parent does not warn')

    // An unparented camera stays quiet too.
    const cam3 = new CameraNode({ position: [0, 0, 5] })
    cam3.getViewMatrix()
    assert.strictEqual(warnings.length, 1, 'unparented camera does not warn')
  } finally {
    console.warn = realWarn
  }
}

// VolumeNode
{
  const volume = new VolumeNode({
    surface: 'vol2',
    threshold: 0.25,
    material: 'mat_1',
    position: [0, 1, 0]
  })
  assert.strictEqual(volume.surface, 'vol2')
  assert.strictEqual(volume.threshold, 0.25)
  assert.strictEqual(volume.materialId, 'mat_1')
  assert.deepStrictEqual(volume.position, [0, 1, 0])
  assert.ok(volume instanceof SceneNode, 'volumes are scene nodes')
  assert.ok(!(volume instanceof MeshNode), 'volumes are not meshes')
}

// Volume nodes build from IR, inherit group transforms, and are collected
// separately from meshes — the mesh renderer must never see one.
{
  const ir = {
    camera: { fov: 60, near: 0.1, far: 100, position: [0, 0, 5], target: [0, 0, 0] },
    lights: [],
    nodes: [
      { id: 'rig', type: 'group', parent: null, transform: { position: [10, 0, 0] }, children: [1, 2] },
      { id: 'cloud', type: 'volume', parent: 0, surface: 'vol0', threshold: 0.4, material: 'mat_0', transform: { position: [0, 5, 0] }, children: [] },
      { id: 'floor', type: 'mesh', parent: 0, meshType: 'plane', meshParams: {}, transform: {}, children: [] }
    ],
    settings: {},
    materials: { mat_0: {} }
  }
  const tree = SceneTree.fromIR(ir)
  const volumes = tree.getVolumeNodes()
  assert.strictEqual(volumes.length, 1, 'one volume collected')
  assert.strictEqual(volumes[0].surface, 'vol0', 'vol surface carried through')
  assert.strictEqual(volumes[0].threshold, 0.4, 'threshold carried through')
  assert.strictEqual(volumes[0].materialId, 'mat_0', 'material id carried through')

  assert.strictEqual(tree.getMeshNodes().length, 1, 'volumes are not mesh nodes')
  assert.strictEqual(tree.getMeshNodes()[0].id, 'floor', 'the mesh is the plane')

  // Parent transforms compose, and the dirty flag propagates, exactly as for
  // a mesh — the volume pass reads getWorldMatrix() the same way.
  const world = volumes[0].getWorldMatrix()
  approx(world[12], 10)
  approx(world[13], 5)
  assert.ok(!volumes[0]._dirty, 'clean after getWorldMatrix')
  tree.getById('rig').position = [0, 0, 0]
  assert.ok(volumes[0]._dirty, 'dirty after the parent moves')

  assert.strictEqual(tree.getPlanarReflector(), null, 'a volume is never a planar reflector')
}

// ---------------------------------------------------------------------------
// Index assignment on a transform array.
//
// `position` returns the live internal array, so `node.position[0] = 2` and
// `node.position[1] += dt` — the two most common host patterns — bypass the
// setter and never reach _markDirty. The cached matrices stayed composed from
// the old values and the frame did not change, while reading `node.position`
// back showed the new one. getWorldMatrix() detects the change by value.
// ---------------------------------------------------------------------------
{
  const parent = new SceneNode({ id: 'p' })
  const child = new SceneNode({ id: 'c', position: [0, 0, 1] })
  parent.addChild(child)

  // Prime both caches so nothing is left dirty.
  approx(parent.getWorldMatrix()[12], 0)
  approx(child.getWorldMatrix()[12], 0)
  assert.ok(!parent._dirty && !child._dirty, 'both clean after the first compute')

  parent.position[0] = 7
  const parentWorld = parent.getWorldMatrix()
  approx(parentWorld[12], 7)

  const childWorld = child.getWorldMatrix()
  approx(childWorld[12], 7)
  approx(childWorld[14], 1)

  // += on a component, the other common form.
  parent.position[1] += 3
  approx(parent.getWorldMatrix()[13], 3)
  approx(child.getWorldMatrix()[13], 3)

  // Rotation and scale too, and the child follows both.
  parent.rotation[1] = 90
  approx(child.getWorldMatrix()[12], 8)     // parent [7,3,0] + Ry(90) * [0,0,1]
  approx(child.getWorldMatrix()[14], 0)

  parent.scale[2] = 4
  approx(child.getWorldMatrix()[12], 11)    // Ry(90) * [0,0,4] = [4,0,0]

  // The node's own components, not just an ancestor's.
  child.position[1] = 5
  approx(child.getWorldMatrix()[13], 8)
}

// A clean node does not recompute, so the value check costs nothing per frame.
{
  const node = new SceneNode({ id: 'n', position: [1, 2, 3] })
  const first = node.getWorldMatrix()
  const version = node._worldVersion
  node.getWorldMatrix()
  node.getWorldMatrix()
  assert.strictEqual(node._worldVersion, version, 'a clean node recomposes no further')
  approx(first[12], 1)
}

// The setters and _markDirty still work — bindings.js writes through them.
{
  const parent = new SceneNode({ id: 'p' })
  const child = new SceneNode({ id: 'c' })
  parent.addChild(child)
  child.getWorldMatrix()
  parent.rotation = [0, 0, 90]
  assert.ok(child._dirty, '_markDirty still reaches children')
  parent._position[0] = 2
  parent._markDirty()
  approx(child.getWorldMatrix()[12], 2)
}

// A node keeps the id it is given: 0 and false are ids, as any other number
// and true are. Only an absent or empty id takes the default name.
{
  assert.strictEqual(new SceneNode({ id: 0 }).id, 0)
  assert.strictEqual(new SceneNode({ id: false }).id, false)
  assert.strictEqual(new SceneNode({ id: '' }).id, null, 'an empty id is no id')
  assert.strictEqual(new SceneNode().id, null)
  assert.strictEqual(new MeshNode({ meshType: 'sphere', id: 0 }).id, 0)
  assert.strictEqual(new MeshNode({ meshType: 'sphere', id: '' }).id, 'mesh_sphere')
  assert.strictEqual(new MeshNode({ meshType: 'sphere' }).id, 'mesh_sphere')
  assert.strictEqual(new VolumeNode({ surface: 'vol0', id: false }).id, false)
  assert.strictEqual(new VolumeNode({ surface: 'vol0', id: '' }).id, 'volume_vol0')

  assert.strictEqual(new CameraNode({ id: 0 }).id, 0)
  assert.strictEqual(new CameraNode({ id: false }).id, false)
  assert.strictEqual(new CameraNode({ id: '' }).id, 'camera')
  assert.strictEqual(new CameraNode().id, 'camera')

  // No lookup can match NaN, so it is no id either.
  assert.strictEqual(new SceneNode({ id: NaN }).id, null)
  assert.strictEqual(new CameraNode({ id: NaN }).id, 'camera')
  assert.strictEqual(new MeshNode({ meshType: 'box', id: NaN }).id, 'mesh_box')
  assert.strictEqual(new VolumeNode({ surface: 'vol0', id: NaN }).id, 'volume_vol0')

  const tree = SceneTree.fromIR(compileScene(compile(`search synth
scene(
  camera(),
  mesh("sphere", id: 0),
  group(id: false, mesh("box", id: 5)),
  volume(vol0, id: true),
  mesh("torus", id: "")
).write(o0)`)))
  assert.strictEqual(tree.getById(0)?.meshType, 'sphere', 'a host finds a node by the id 0')
  assert.strictEqual(tree.getById(false)?.children[0].meshType, 'box', 'and by the id false')
  assert.strictEqual(tree.getById(5)?.meshType, 'box')
  assert.strictEqual(tree.getById(true)?.surface, 'vol0')
  assert.strictEqual(tree.getById('mesh_torus')?.meshType, 'torus', 'an empty id takes the default name')
  assert.strictEqual(tree.getById(''), null)
}

// A host moving a named mesh must not move the synthetic root and its other children.
{
  const tree = SceneTree.fromIR(compileScene(compile(`search synth
scene(group(mesh("sphere", id: "__root__")), mesh("box", id: "other")).write(o0)`)))
  const sphere = tree.getById('__root__')
  assert.strictEqual(sphere.meshType, 'sphere')
  sphere.position = [3, 0, 0]
  assert.strictEqual(sphere.getWorldMatrix()[12], 3)
  assert.strictEqual(tree.getById('other').getWorldMatrix()[12], 0)
  sphere.parent.removeChild(sphere)
  assert.strictEqual(tree.getById('__root__'), tree.root)
}

// The program camera of a camera() statement: omitted fields take the
// program camera's defaults, and a camera whose target equals its position
// takes the identity view it shows today.
{
  const omitted = SceneTree.fromIR({ camera: { fov: 45 } })
  assert.deepStrictEqual(omitted.camera.toJSON(),
    { pos: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 45, height: 2, near: 0.1, far: 1000 })

  const degenerate = SceneTree.fromIR({ camera: { fov: 60, near: 0.1, far: 1000, position: [2, 1, 3], target: [2, 1, 3] } })
  assert.deepStrictEqual(degenerate.camera.pos, [0, 0, 0])
  assert.deepStrictEqual(degenerate.camera.target, [0, 0, -1])

  // The identity view whatever the IR's up: the old camera's view of equal
  // points was the identity, and an up of +X would roll it.
  const rolled = SceneTree.fromIR({ camera: { fov: 60, near: 0.1, far: 1000, position: [2, 1, 3], target: [2, 1, 3], up: [1, 0, 0] } })
  assert.deepStrictEqual(rolled.camera.up, [0, 1, 0])
  // + 0 folds -0 into 0: a view from the origin translates by -0.
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  assert.deepStrictEqual(Array.from(viewMatrix(new Float32Array(16), rolled.camera), v => v + 0), identity)
  const oldView = new CameraNode({ position: [2, 1, 3], target: [2, 1, 3], up: [1, 0, 0] }).getViewMatrix()
  assert.deepStrictEqual(Array.from(oldView, v => v + 0), identity)
}

// SceneNode.addChild rejects invalid arguments, self-parenting, and ancestor cycles
// without mutating existing parent/child links.
{
  const a = new SceneNode({ id: 'a' })
  const b = new SceneNode({ id: 'b' })
  const c = new SceneNode({ id: 'c' })
  a.addChild(b)
  b.addChild(c)

  assert.throws(() => a.addChild(null), TypeError)
  assert.throws(() => a.addChild({}), TypeError)
  assert.throws(() => a.addChild(a), RangeError)
  assert.throws(() => b.addChild(a), RangeError)
  assert.throws(() => c.addChild(a), RangeError)

  assert.strictEqual(a.parent, null, 'rejected cycle must not attach parent to root')
  assert.deepStrictEqual(a.children, [b], 'rejected cycle must preserve root children')
  assert.strictEqual(b.parent, a, 'rejected cycle must preserve middle parent')
  assert.deepStrictEqual(b.children, [c], 'rejected cycle must preserve middle children')
  assert.strictEqual(c.parent, b, 'rejected cycle must preserve leaf parent')
  assert.deepStrictEqual(c.children, [], 'rejected cycle must leave leaf childless')
}

// SceneTree.fromIR validates child indices and rejects cyclic IR cleanly.
{
  assert.throws(() => SceneTree.fromIR({
    nodes: [
      { id: 'p', type: 'group', parent: null, children: [99] }
    ]
  }), RangeError)
  assert.throws(() => SceneTree.fromIR({
    nodes: [
      { id: 'p', type: 'group', parent: null, children: [-1] }
    ]
  }), RangeError)
  assert.throws(() => SceneTree.fromIR({
    nodes: [
      { id: 'p', type: 'group', parent: null, children: [0.5] }
    ]
  }), RangeError)
  assert.throws(() => SceneTree.fromIR({
    nodes: [
      { id: 'a', type: 'group', parent: 1, children: [1] },
      { id: 'b', type: 'group', parent: 0, children: [0] }
    ]
  }), RangeError)
  assert.throws(() => SceneTree.fromIR({
    nodes: [
      { id: 'self', type: 'group', parent: 0, children: [0] }
    ]
  }), RangeError)
}

// SceneTree.fromIR preserves parent-child links wired via desc.children even when
// child IR entries omit desc.parent, attaching only parentless nodes to tree.root.
{
  const tree = SceneTree.fromIR({
    nodes: [
      { id: 'p', type: 'group', transform: { position: [3, 0, 0] }, children: [1] },
      { id: 'c', type: 'group', transform: { position: [0, 2, 0] }, children: [2] },
      { id: 'gc', type: 'mesh', meshType: 'box', transform: { position: [0, 0, 1] } },
      { id: 's', type: 'mesh', meshType: 'sphere' }
    ]
  })
  const p = tree.getById('p')
  const c = tree.getById('c')
  const gc = tree.getById('gc')
  const s = tree.getById('s')
  assert.deepStrictEqual(tree.root.children.map(n => n.id), ['p', 's'], 'only parentless nodes attach to root')
  assert.strictEqual(s.parent, tree.root, 'top-level sibling attaches to synthetic root')
  assert.strictEqual(c.parent, p, 'child wired via desc.children stays attached to parent when desc.parent is omitted')
  assert.strictEqual(gc.parent, c, 'grandchild wired via desc.children stays attached to parent')
  assert.deepStrictEqual(p.children.map(n => n.id), ['c'])
  assert.deepStrictEqual(c.children.map(n => n.id), ['gc'])
  const world = gc.getWorldMatrix()
  assert.deepStrictEqual([world[12], world[13], world[14]], [3, 2, 1], 'grandchild inherits ancestor translations')

  const explicit = SceneTree.fromIR({
    nodes: [
      { id: 'p2', type: 'group', parent: null, children: [1] },
      { id: 'c2', type: 'group', parent: 0 }
    ]
  })
  assert.deepStrictEqual(explicit.root.children.map(n => n.id), ['p2'])
  assert.strictEqual(explicit.getById('c2').parent, explicit.getById('p2'))
}

// GAP-275: null IR/options/projectionMatrix guards, explicit vector TypeErrors, and LightNode/CameraNode array isolation
{
  const emptyTree = SceneTree.fromIR(null)
  assert.strictEqual(emptyTree.camera, null)
  assert.deepStrictEqual(emptyTree.lights, [])
  assert.deepStrictEqual(emptyTree.root.children, [])

  const nullCamPos = SceneTree.fromIR({ camera: { position: null, target: null, up: null } })
  assert.deepStrictEqual(nullCamPos.camera.pos, [0, 0, 5])
  assert.deepStrictEqual(nullCamPos.camera.target, [0, 0, 0])
  assert.deepStrictEqual(nullCamPos.camera.up, [0, 1, 0])

  const nullNodes = SceneTree.fromIR({ nodes: [null, { id: 'ok', type: 'group' }] })
  assert.deepStrictEqual(nullNodes.root.children.map(n => n.id), ['ok'])

  const nullSceneNode = new SceneNode(null)
  assert.strictEqual(nullSceneNode.id, null)
  assert.deepStrictEqual(nullSceneNode.position, [0, 0, 0])
  assert.deepStrictEqual(nullSceneNode.scale, [1, 1, 1])

  assert.throws(() => { nullSceneNode.position = null }, /3-element vector/)
  assert.throws(() => { nullSceneNode.rotation = null }, /3-element vector/)
  assert.throws(() => { nullSceneNode.scale = [1, 2] }, /3-element vector/)
  assert.throws(() => nullSceneNode.lookAt(null), /3-element vector/)
  assert.throws(() => nullSceneNode.lookAt([1, 2]), /3-element vector/)

  const nullLight = new LightNode(null)
  assert.strictEqual(nullLight.lightType, 'point')
  assert.deepStrictEqual(nullLight.color, [1, 1, 1])
  assert.deepStrictEqual(nullLight.direction, [0, -1, 0])

  const nullCamera = new CameraNode(null)
  assert.strictEqual(nullCamera.id, 'camera')
  assert.deepStrictEqual(nullCamera.target, [0, 0, 0])
  assert.deepStrictEqual(nullCamera.up, [0, 1, 0])

  const nullMesh = new MeshNode(null)
  assert.strictEqual(nullMesh.meshType, undefined)
  const nullVol = new VolumeNode(null)
  assert.strictEqual(nullVol.surface, undefined)

  // LightNode and CameraNode must isolate caller arrays
  const color = [1, 0, 0]
  const direction = [0, -1, 0]
  const light = new LightNode({ color, direction })
  color[0] = 9
  direction[1] = 9
  assert.deepStrictEqual(light.color, [1, 0, 0], 'LightNode.color must not alias caller array')
  assert.deepStrictEqual(light.direction, [0, -1, 0], 'LightNode.direction must not alias caller array')

  const target = [1, 2, 3]
  const up = [0, 1, 0]
  const cam = new CameraNode({ target, up })
  target[0] = 9
  up[1] = 9
  assert.deepStrictEqual(cam.target, [1, 2, 3], 'CameraNode.target must not alias caller array')
  assert.deepStrictEqual(cam.up, [0, 1, 0], 'CameraNode.up must not alias caller array')

  // projectionMatrix normalizes null options cleanly
  const outNull = projectionMatrix(new Float32Array(16), new ProgramCamera(), { width: 100, height: 100 }, null)
  const outDefault = projectionMatrix(new Float32Array(16), new ProgramCamera(), { width: 100, height: 100 })
  assert.deepStrictEqual(Array.from(outNull), Array.from(outDefault))

  // SceneTree.fromIR ignores DataView camera vectors without throwing and keeps TypedArray vectors working
  const dv = new DataView(new ArrayBuffer(12))
  const dvTree = SceneTree.fromIR({ camera: { position: dv, target: dv, up: dv } })
  assert.deepStrictEqual(dvTree.camera.pos, [0, 0, 5])
  assert.deepStrictEqual(dvTree.camera.target, [0, 0, 0])
  assert.deepStrictEqual(dvTree.camera.up, [0, 1, 0])

  const taTree = SceneTree.fromIR({ camera: { position: new Float32Array([1, 2, 3]) } })
  assert.deepStrictEqual(taTree.camera.pos, [1, 2, 3])

  // SceneTree.fromIR formats Symbol, null-prototype, and unformattable node types and child indices cleanly
  const nullProto = Object.create(null)
  const unformattable = Object.create(null)
  Object.defineProperty(unformattable, Symbol.toStringTag, { get() { throw new Error('no tag') } })

  for (const [bad, pattern] of [
    [Symbol('x'), /Symbol\(x\)/],
    [nullProto, /\[object Object\]/],
    [unformattable, /\[unformattable\]/],
  ]) {
    assert.throws(
      () => SceneTree.fromIR({ nodes: [{ type: bad }] }),
      (err) => err instanceof Error && !(err instanceof TypeError) && /Unknown scene node type/.test(err.message) && pattern.test(err.message)
    )
    assert.throws(
      () => SceneTree.fromIR({ nodes: [{ type: 'group', children: [bad] }] }),
      (err) => err instanceof RangeError && /child index/.test(err.message) && pattern.test(err.message)
    )
  }
}

// GAP-332: MeshNode and VolumeNode format non-string default IDs safely without TypeError
{
  const nullProtoMesh = new MeshNode({ meshType: Object.create(null) })
  assert.strictEqual(typeof nullProtoMesh.id, 'string')
  assert.ok(nullProtoMesh.id.startsWith('mesh_'))

  const symMesh = new MeshNode({ meshType: Symbol('box') })
  assert.strictEqual(symMesh.id, 'mesh_Symbol(box)')

  const nullProtoVol = new VolumeNode({ surface: Object.create(null) })
  assert.strictEqual(typeof nullProtoVol.id, 'string')
  assert.ok(nullProtoVol.id.startsWith('volume_'))

  const symVol = new VolumeNode({ surface: Symbol('vol0') })
  assert.strictEqual(symVol.id, 'volume_Symbol(vol0)')
}

// GAP-346: projectionMatrix atomic option validation, bounded ProgramCamera vec3 copy,
// and safe Symbol/null-prototype identifier formatting in CameraNode and LightNode.
{
  const toxic = Object.create(null)
  Object.defineProperty(toxic, Symbol.toStringTag, {
    get() { throw new Error('tag boom') }
  })
  const cam = new ProgramCamera()

  // 1. Invalid backend must not mutate out before throwing RangeError
  const sentinel = new Float32Array(16).fill(42)
  assert.throws(
    () => projectionMatrix(sentinel, cam, { width: 100, height: 100 }, { backend: 'invalid' }),
    RangeError
  )
  assert.deepStrictEqual(Array.from(sentinel), new Array(16).fill(42), 'invalid backend must leave out untouched')

  // 2. Symbol, null-prototype, and toxic projection/backend options throw RangeError without coercion TypeError
  for (const badOpt of [Symbol('opt'), Object.create(null), toxic]) {
    const bufA = new Float32Array(16).fill(7)
    assert.throws(
      () => projectionMatrix(bufA, cam, { width: 100, height: 100 }, { projection: badOpt }),
      RangeError
    )
    assert.deepStrictEqual(Array.from(bufA), new Array(16).fill(7))

    const bufB = new Float32Array(16).fill(9)
    assert.throws(
      () => projectionMatrix(bufB, cam, { width: 100, height: 100 }, { backend: badOpt }),
      RangeError
    )
    assert.deepStrictEqual(Array.from(bufB), new Array(16).fill(9))
  }

  // 3. ProgramCamera rejects huge fake array-like length with TypeError without unbounded Array.from allocation
  assert.throws(
    () => new ProgramCamera({ pos: { length: 1e12 } }),
    (err) => err instanceof TypeError && /camera\.pos/.test(err.message)
  )
  assert.throws(
    () => new ProgramCamera({ target: { length: 1e12 } }),
    (err) => err instanceof TypeError && /camera\.target/.test(err.message)
  )
  assert.throws(
    () => new ProgramCamera({ up: { length: 1e12 } }),
    (err) => err instanceof TypeError && /camera\.up/.test(err.message)
  )

  // 4. CameraNode.getViewMatrix warns safely and returns the matrix for Symbol, null-prototype, and toxic IDs
  const origWarn = console.warn
  const warnings = []
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    for (const badId of [Symbol('cam'), Object.create(null), toxic]) {
      const parent = new SceneNode({ position: [1, 2, 3] })
      const cameraNode = new CameraNode({ id: badId })
      parent.addChild(cameraNode)
      const mat = cameraNode.getViewMatrix()
      assert.strictEqual(mat.length, 16)
      assert.ok(mat.every(Number.isFinite))
    }
  } finally {
    console.warn = origWarn
  }
  assert.strictEqual(warnings.length, 3)

  // 5. LightNode constructs default IDs safely for Symbol, null-prototype, and toxic type values
  for (const badType of [Symbol('spot'), Object.create(null), toxic]) {
    const light = new LightNode({ type: badType })
    assert.strictEqual(typeof light.id, 'string')
    assert.ok(light.id.startsWith('light_'))
  }
}

// GAP-302: SceneNode.lookAt overflow-safe pitch and DataView vector guards
{
  const huge = new SceneNode()
  huge.lookAt([1e200, 1e200, 0])
  const unit = new SceneNode()
  unit.lookAt([1, 1, 0])
  assert.deepStrictEqual(huge.rotation, [-45, 90, 0])
  assert.deepStrictEqual(huge.rotation, unit.rotation)

  const dv = new DataView(new ArrayBuffer(12))
  const dvNode = new SceneNode({ position: dv, rotation: dv, scale: dv })
  assert.deepStrictEqual(dvNode.position, [0, 0, 0])
  assert.deepStrictEqual(dvNode.rotation, [0, 0, 0])
  assert.deepStrictEqual(dvNode.scale, [1, 1, 1])
  assert.throws(() => dvNode.lookAt(dv), TypeError)

  const dvCam = new CameraNode({ position: dv, target: dv, up: dv })
  assert.deepStrictEqual(dvCam.position, [0, 0, 0])
  assert.deepStrictEqual(dvCam.target, [0, 0, 0])
  assert.deepStrictEqual(dvCam.up, [0, 1, 0])

  const dvLight = new LightNode({ position: dv, color: dv, direction: dv })
  assert.deepStrictEqual(dvLight.position, [0, 0, 0])
  assert.deepStrictEqual(dvLight.color, [1, 1, 1])
  assert.deepStrictEqual(dvLight.direction, [0, -1, 0])

  // TypedArrays remain accepted and isolated
  const ta = new Float32Array([2, 3, 4])
  const taNode = new SceneNode({ position: ta })
  assert.deepStrictEqual(taNode.position, [2, 3, 4])
}

// SceneNode constructor and setters reject DataView inputs cleanly
{
  const dv = new DataView(new ArrayBuffer(16))
  const fromCtor = new SceneNode({ position: dv, rotation: dv, scale: dv })
  assert.deepStrictEqual(fromCtor.position, [0, 0, 0])
  assert.deepStrictEqual(fromCtor.rotation, [0, 0, 0])
  assert.deepStrictEqual(fromCtor.scale, [1, 1, 1])

  const node = new SceneNode()
  assert.throws(() => { node.position = dv }, TypeError)
  assert.throws(() => { node.rotation = dv }, TypeError)
  assert.throws(() => { node.scale = dv }, TypeError)
  assert.deepStrictEqual(node.position, [0, 0, 0])
  assert.deepStrictEqual(node.rotation, [0, 0, 0])
  assert.deepStrictEqual(node.scale, [1, 1, 1])

  // TypedArrays remain accepted
  node.position = new Float32Array([1, 2, 3])
  assert.deepStrictEqual(node.position, [1, 2, 3])
}

// GAP-355: SceneTree.fromIR handles BigInt64Array, Symbol, null-prototype, and oversized camera vectors without TypeError
{
  const defaultCam = new ProgramCamera()
  const badCamVectors = [
    new BigInt64Array([1n, 2n, 3n]),
    new BigUint64Array([1n, 2n, 3n]),
    [Symbol('x'), 0, 0],
    [Object.create(null), 0, 0],
    new Float32Array(1000)
  ]
  for (const vec of badCamVectors) {
    const t = SceneTree.fromIR({ camera: { position: vec } })
    assert.deepStrictEqual(t.camera.pos, defaultCam.pos)
    assert.deepStrictEqual(t.camera.target, defaultCam.target)
    assert.deepStrictEqual(t.camera.up, defaultCam.up)
  }
}

// GAP-632: SceneNode short/BigInt vector guards and SceneTree.fromIR parent, loadedMeshes, meshRef, and prototype guards
{
  const shortNode = new SceneNode({ position: [1], rotation: [2, 3], scale: [] })
  assert.deepStrictEqual(shortNode.position, [0, 0, 0])
  assert.deepStrictEqual(shortNode.rotation, [0, 0, 0])
  assert.deepStrictEqual(shortNode.scale, [1, 1, 1])

  const bigNode = new SceneNode({
    position: new BigInt64Array([1n, 2n, 3n]),
    rotation: new BigUint64Array([4n, 5n, 6n]),
    scale: new BigInt64Array([1n, 1n, 1n])
  })
  assert.deepStrictEqual(bigNode.position, [0, 0, 0])
  assert.deepStrictEqual(bigNode.rotation, [0, 0, 0])
  assert.deepStrictEqual(bigNode.scale, [1, 1, 1])
  assert.strictEqual(bigNode.getWorldMatrix().length, 16)
  assert.throws(() => { bigNode.position = new BigInt64Array([1n, 2n, 3n]) }, TypeError)

  const longNode = new SceneNode({ position: new Float32Array([4, 5, 6, 7, 8]) })
  assert.deepStrictEqual(longNode.position, [4, 5, 6])

  assert.throws(
    () => SceneTree.fromIR({ camera: { parent: 0 }, nodes: [] }),
    RangeError
  )
  assert.throws(
    () => SceneTree.fromIR({ lights: [{ type: 'point', parent: 0 }] }),
    RangeError
  )
  assert.throws(
    () => SceneTree.fromIR({ nodes: [{ type: 'mesh', meshType: 'loaded', meshRef: 'hero' }] }, {}),
    (err) => err instanceof Error && !(err instanceof TypeError) && /Mesh hero is not loaded/.test(err.message)
  )
  assert.throws(
    () => SceneTree.fromIR({ nodes: [{ type: 'mesh', meshType: 'loaded', meshRef: Symbol('hero') }] }),
    (err) => err instanceof Error && !(err instanceof TypeError) && /Symbol\(hero\)/.test(err.message)
  )

  const hostileSettings = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":1},"ambient":0.25}')
  const hostileMaterials = JSON.parse('{"__proto__":{"polluted":true},"mat0":{"__proto__":{"bad":1},"pbr":{"__proto__":{"bad":2},"metallic":0.5}}}')
  const safeTree = SceneTree.fromIR({ settings: hostileSettings, materials: hostileMaterials })
  assert.strictEqual(safeTree.settings.ambient, 0.25)
  assert.strictEqual(safeTree.settings.polluted, undefined)
  assert.strictEqual(Object.hasOwn(safeTree.settings, 'constructor'), false)
  assert.strictEqual(safeTree.materials.polluted, undefined)
  assert.strictEqual(safeTree.materials.mat0.bad, undefined)
  assert.strictEqual(safeTree.materials.mat0.pbr.bad, undefined)
  assert.strictEqual(safeTree.materials.mat0.pbr.metallic, 0.5)
}

// GAP-636: CameraNode.getViewMatrix and LightNode.worldPosition/worldDirection guard non-node parents/groups
{
  const cam = new CameraNode({ position: [0, 0, 5], target: [0, 0, 0] })
  cam.parent = {}
  const view = cam.getViewMatrix()
  assert.strictEqual(view.length, 16)
  cam.parent = { getWorldMatrix: () => null }
  assert.strictEqual(cam.getViewMatrix().length, 16)

  const light = new LightNode({ position: [1, 2, 3], direction: [0, -1, 0] })
  light.group = {}
  assert.deepStrictEqual(light.worldPosition, [1, 2, 3])
  assert.deepStrictEqual(light.worldDirection, [0, -1, 0])
}

// GAP-745: SceneNode.lookAt rescales difference vector when target - position overflows
{
  const wideYaw = new SceneNode({ position: [-0.5e308, 0, -1e308] })
  wideYaw.lookAt([0.5e308, 0, 1e308])
  const unitYaw = new SceneNode({ position: [-0.5, 0, -1] })
  unitYaw.lookAt([0.5, 0, 1])
  assert.deepStrictEqual(wideYaw.rotation, unitYaw.rotation)

  const widePitch = new SceneNode({ position: [-0.5e308, -1e308, 0] })
  widePitch.lookAt([0.5e308, 1e308, 0])
  const unitPitch = new SceneNode({ position: [-0.5, -1, 0] })
  unitPitch.lookAt([0.5, 1, 0])
  assert.deepStrictEqual(widePitch.rotation, unitPitch.rotation)
}

{
  const hostile = Object.defineProperty(Object.create(null), Symbol.toStringTag, {
    get() { throw new Error('invalid tag') }
  })
  const warnings = []
  const realWarn = console.warn
  console.warn = message => warnings.push(message)
  try {
    for (const [value, text] of [
      [Symbol('spot'), 'Symbol(spot)'],
      [Object.create(null), '[object Object]'],
      [hostile, '[unprintable object]']
    ]) {
      const parent = new SceneNode({ position: [1, 2, 3] })
      const camera = new CameraNode({ id: value })
      parent.addChild(camera)
      const before = warnings.length
      const view = camera.getViewMatrix()
      assert.strictEqual(view.length, 16)
      assert.ok(view.every(Number.isFinite))
      camera.getViewMatrix()
      assert.strictEqual(warnings.length, before + 1)
      assert.ok(warnings[before].includes(text))
      assert.strictEqual(camera.id, value)

      const light = new LightNode({ type: value })
      assert.strictEqual(light.id, `light_${text}`)
      assert.strictEqual(light.lightType, value)
    }
  } finally {
    console.warn = realWarn
  }
  assert.strictEqual(new LightNode({ type: 'point' }).id, 'light_point')
}

console.log('Scene tree tests passed')
