import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

import {
  computeClampedTileLayout,
  computeProgramOverlap,
  evaluateSamplingRadius,
} from '../src/runtime/tiling.js'
import { SceneTree } from '../src/scene/tree.js'
import { MeshNode } from '../src/scene/mesh-node.js'
import { SceneNode } from '../src/scene/node.js'

function withProtoProps(proto, entries, fn) {
  const previous = new Map()
  for (const [key, desc] of Object.entries(entries)) {
    previous.set(key, Object.getOwnPropertyDescriptor(proto, key))
    Object.defineProperty(proto, key, {
      configurable: true,
      ...desc,
    })
  }
  try {
    return fn()
  } finally {
    for (const [key, prev] of previous) {
      if (prev) Object.defineProperty(proto, key, prev)
      else delete proto[key]
    }
  }
}

function makeInfinityLengthArray(items = []) {
  return new Proxy(items, {
    get(target, prop, receiver) {
      if (prop === 'length') return Number.POSITIVE_INFINITY
      return Reflect.get(target, prop, receiver)
    },
  })
}

function makeCyclicProtoObject() {
  const holder = {}
  const cyclicProto = new Proxy(holder, {
    getPrototypeOf() {
      return cyclicProto
    },
  })
  return Object.create(cyclicProto)
}

test('tiling: isAutomationDescriptor and resolveParamBounds read _ast and type once per automation object', () => {
  let astReads = 0
  let typeReads = 0
  const autoParam = {
    get type() {
      typeReads += 1
      return undefined
    },
    get _ast() {
      astReads += 1
      return astReads === 1 ? { type: 'Oscillator' } : null
    },
    min: 0,
    max: 1,
  }
  const radius = evaluateSamplingRadius(
    { param: 'amount' },
    { amount: autoParam },
    { globals: { amount: { type: 'float', min: 0, max: 10, default: 0 } } }
  )
  assert.equal(radius, 10)
  assert.equal(astReads, 1)
  assert.equal(typeReads, 1)
})

test('tiling: Infinity-length arrays and cyclic dynamic Branch getters terminate safely', () => {
  assert.equal(evaluateSamplingRadius({ max: makeInfinityLengthArray() }), 0)
  assert.equal(evaluateSamplingRadius({ sum: makeInfinityLengthArray() }), 0)
  assert.equal(evaluateSamplingRadius({ prod: makeInfinityLengthArray() }), 0)

  const infRes = computeProgramOverlap({
    diagnostics: makeInfinityLengthArray(),
    plans: makeInfinityLengthArray(),
  })
  assert.equal(infRes.canTile, true)
  assert.equal(infRes.overlap, 0)

  const infChainRes = computeProgramOverlap({
    plans: [{ chain: makeInfinityLengthArray(), write: 'o0' }],
    render: 'o0',
  })
  assert.equal(infChainRes.canTile, false)

  // Cyclic Branch whose then getter returns a fresh array each read must not overflow stack
  const cyclicBranch = { type: 'Branch', cond: { kind: 'var' } }
  Object.defineProperty(cyclicBranch, 'then', {
    enumerable: true,
    configurable: true,
    get() {
      return [cyclicBranch]
    },
  })
  assert.doesNotThrow(() => computeProgramOverlap({ plans: [cyclicBranch] }))
})

test('tiling: computeProgramOverlap protects stepRadii against Object.prototype setters and Array.prototype iterator/push tampering', () => {
  let setterCalls = 0
  let pushCalls = 0
  const compiled = {
    plans: [{ chain: [{ temp: 0, op: 'mock', args: { amount: 3 } }], write: 'o0' }],
    render: 'o0',
  }
  const getEffect = () => ({ tiling: 'overlap', samplingRadius: { param: 'amount', abs: true }, passes: [] })

  withProtoProps(Object.prototype, {
    '0:0': {
      set() { setterCalls += 1 },
      get() { return undefined },
    },
  }, () => {
    withProtoProps(Array.prototype, {
      push: {
        value(...args) {
          pushCalls += 1
          return args.length
        },
        writable: true,
      },
      [Symbol.iterator]: {
        value() {
          throw new Error('tiling must not invoke Array.prototype[Symbol.iterator]')
        },
        writable: true,
      },
    }, () => {
      const res = computeProgramOverlap(compiled, { getEffect })
      assert.equal(res.canTile, true)
      assert.equal(res.overlap, 3)
      assert.equal(Object.hasOwn(res.stepRadii, '0:0'), true)
      assert.equal(res.stepRadii['0:0'], 3)

      const tiles = computeClampedTileLayout(16, 16, 8, 8, 2)
      assert.equal(tiles.length, 4)
    })
  })
  assert.equal(setterCalls, 0)
  assert.equal(pushCalls, 0)
})

test('tiling: scene node inspection in computeProgramOverlap ignores Object.prototype deform/source/surface/environment', () => {
  const compiled = {
    plans: [{
      chain: [{
        temp: 0,
        scene: true,
        op: '_scene.scene',
        args: {
          _ast: {
            type: 'Call',
            name: 'scene',
            args: [
              { type: 'Call', name: 'mesh', args: [{ type: 'String', value: 'box' }], kwargs: {} },
            ],
            kwargs: {},
          },
        },
      }],
      write: 'o0',
    }],
    render: 'o0',
  }
  withProtoProps(Object.prototype, {
    deform: { value: { heightMap: 'o1' }, writable: true },
    source: { value: 'o2', writable: true },
    albedoSurface: { value: 'o3', writable: true },
    environment: { value: { surface: 'o4' }, writable: true },
  }, () => {
    const res = computeProgramOverlap(compiled)
    assert.equal(res.canTile, true, `unexpected blockers: ${JSON.stringify(res.blockers)}`)
    assert.equal(res.overlap, 0)
  })
})

test('tree: snapshotDenseVector3 and replicate vectors use intrinsic TypedArray access (SAB throwing length, detached/BigInt rejection, no Symbol.iterator)', () => {
  const sabPos = new Float32Array(new SharedArrayBuffer(12))
  sabPos.set([2, 3, 4])
  Object.defineProperty(sabPos, 'length', {
    get() { throw new Error('must not read own length getter on TypedArray') },
    configurable: true,
  })
  const sabStep = new Float32Array(new SharedArrayBuffer(12))
  sabStep.set([1, 0, 0])
  Object.defineProperty(sabStep, 'length', {
    get() { throw new Error('must not read own length getter on replicate TypedArray') },
    configurable: true,
  })
  Object.defineProperty(sabStep, Symbol.iterator, {
    value() { throw new Error('must not invoke Symbol.iterator on replicate TypedArray') },
    configurable: true,
  })
  const tree = SceneTree.fromIR({
    camera: { position: sabPos, target: [0, 0, 0], up: [0, 1, 0] },
    nodes: [
      { id: 'rep', type: 'replicate', copies: 2, mode: 'step', curve: 'linear', translation: sabStep, children: [1] },
      { id: 'box', type: 'mesh', meshType: 'box', children: [] },
    ],
  })
  assert.deepEqual(Array.from(tree.camera.pos), [2, 3, 4])
  assert.deepEqual(tree.root.children[0].replication.translation, [1, 0, 0])

  const detached = new Float32Array([5, 6, 7])
  detached.buffer.transfer()
  Object.defineProperty(detached, 'length', { value: 3, configurable: true })
  const treeDetached = SceneTree.fromIR({
    camera: { position: detached, target: [0, 0, 0], up: [0, 1, 0] },
    nodes: [],
  })
  assert.deepEqual(Array.from(treeDetached.camera.pos), [0, 0, 5])

  // Proxy over TypedArray must not throw inside snapshotDenseVector3
  const proxyTyped = new Proxy(new Float32Array([1, 2, 3]), {})
  assert.doesNotThrow(() => SceneTree.fromIR({
    camera: { position: proxyTyped, target: [0, 0, 0], up: [0, 1, 0] },
    nodes: [],
  }))
})

test('tree: fromIR ignores cross-realm/cyclic Object.prototype.get on loadedMeshes, bounds Infinity lengths, and survives Array.prototype[0] setter pollution', () => {
  const crossLoaded = vm.runInNewContext(`
    Object.prototype.get = () => ({ snapshot: { meshId: 'leaked', vertexCount: 3, texWidth: 1 } });
    ({});
  `)
  assert.throws(
    () => SceneTree.fromIR({
      nodes: [{ id: 'm', type: 'mesh', meshType: 'loaded', meshRef: 'hero', children: [] }],
    }, crossLoaded),
    /is not loaded/
  )

  const cyclicLoaded = makeCyclicProtoObject()
  assert.throws(
    () => SceneTree.fromIR({
      nodes: [{ id: 'm', type: 'mesh', meshType: 'loaded', meshRef: 'hero', children: [] }],
    }, cyclicLoaded),
    /is not loaded/
  )

  // Infinity-length ir arrays must not hang or throw RangeError
  assert.doesNotThrow(() => SceneTree.fromIR({
    lights: makeInfinityLengthArray(),
    nodes: makeInfinityLengthArray(),
  }))

  let setterCalls = 0
  let builtTree
  withProtoProps(Array.prototype, {
    0: {
      set() { setterCalls += 1 },
      get() { return undefined },
    },
  }, () => {
    builtTree = SceneTree.fromIR({
      settings: { tags: ['a', 'b'] },
      materials: { m0: { baseColor: [0.1, 0.2, 0.3] } },
      lights: [{ lightType: 'directional', direction: [0, -1, 0], parent: 0 }],
      nodes: [
        { id: 'grp', type: 'group', children: [1] },
        { id: 'box', type: 'mesh', meshType: 'box', children: [] },
      ],
    })
    assert.equal(builtTree.lights.length, 1)
    assert.equal(builtTree.lights[0].group?.id, 'grp')
    assert.equal(builtTree.getMeshNodes().length, 1)
  })
  assert.equal(setterCalls, 0)

  let pushCalls = 0
  withProtoProps(Array.prototype, {
    push: {
      value(...args) {
        pushCalls += 1
        return args.length
      },
      writable: true,
    },
  }, () => {
    assert.equal(builtTree.getMeshNodes().length, 1)
    assert.equal(builtTree.getVolumeNodes().length, 0)
  })
  assert.equal(pushCalls, 0)
})

test('tree: _traverse and _dfs bound live children length, break cycles, handle Infinity children, and ignore Object.prototype id/planarReflection', () => {
  const tree = new SceneTree()
  const a = new MeshNode({ id: 'a', meshType: 'box' })
  const b = new MeshNode({ id: 'b', meshType: 'box' })
  tree.root.addChild(a)
  a.addChild(b)

  const visited = []
  tree._traverse(tree.root, (node) => {
    visited.push(node.id)
    if (node === a && a.children.length < 3) {
      a.children.push(new SceneNode({ id: 'appended' }))
    }
  })
  assert.deepEqual(visited, ['__root__', 'a', 'b'])

  // Cyclic graph must not stack overflow in _traverse, _dfs, or getById
  b.children.push(a)
  const cycleVisited = []
  assert.doesNotThrow(() => tree._traverse(tree.root, (node) => cycleVisited.push(node.id)))
  assert.equal(cycleVisited.includes('a'), true)
  assert.equal(tree.getById('missing'), null)

  // Infinity-length children Proxy must not hang
  const infNode = new SceneNode({ id: 'inf' })
  const infTree = new SceneTree()
  infTree.root.addChild(infNode)
  infNode.children = makeInfinityLengthArray()
  assert.equal(infTree.getById('inf'), infNode)
  assert.equal(infTree.getById('nope'), null)

  // Object.prototype.planarReflection and Object.prototype.id must not match
  withProtoProps(Object.prototype, {
    planarReflection: { value: true, writable: true },
    id: { value: 'polluted', writable: true },
  }, () => {
    const plainMesh = new MeshNode({ id: 'plain', meshType: 'box' })
    delete plainMesh.planarReflection
    const tree2 = new SceneTree()
    tree2.root.addChild(plainMesh)
    assert.equal(tree2.getPlanarReflector(), null)

    const nameless = new SceneNode({})
    delete nameless.id
    tree2.root.addChild(nameless)
    assert.equal(tree2.getById('polluted'), null)
  })
})
