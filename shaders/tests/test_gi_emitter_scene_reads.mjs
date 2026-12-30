import test from 'node:test'
import assert from 'node:assert/strict'
import { EmitterSet, MAX_EMITTERS } from '../src/rendering/gi-emitters.js'
import { mat4 } from '../src/scene/linalg.js'
import { countCopies, countGlowing } from '../src/scene/gi.js'

function once(obj, key, value) {
    let reads = 0
    Object.defineProperty(obj, key, { get() {
        assert.equal(++reads, 1, key)
        return value
    } })
    return obj
}

const mesh = () => ({ type: 'mesh', meshType: 'box', material: 'm' })

test('mesh counting and ancestry share the read of the mesh type', () => {
    const node = once(mesh(), 'type', 'mesh')
    assert.equal(countCopies({ nodes: [node] }, () => true), 1)
})

test('sibling meshes share the enclosing instance count', () => {
    const group = once({ type: 'replicate', children: [1, 2] }, 'copies', 3)
    assert.equal(countCopies({ nodes: [group, mesh(), mesh()] }, () => true), 6)
})

test('glowing siblings use one read of a shared material', () => {
    const materials = once({}, 'm', once({}, 'emission', 1))
    assert.equal(countGlowing({ nodes: [mesh(), mesh()], materials }, () => true), 2)
})

function instanced() {
    return {
        id: 'node',
        materialId: 'm',
        meshType: 'box',
        getWorldMatrix() { return mat4.create() },
        instances: [{ worldMatrix: mat4.create() }, { worldMatrix: mat4.create() }],
    }
}

test('instance diagnostics use the same node ID throughout a collection', () => {
    const node = once(instanced(), 'id', 'node')
    assert.equal(new EmitterSet().collect([node], { m: { emission: 1 } }, [0, 0, 0]).count, 2)
})

test('emitting instances share one mesh shape lookup', () => {
    const node = once(instanced(), 'meshParams', { size: [1, 1, 1] })
    assert.equal(new EmitterSet().collect([node], { m: { emission: 1 } }, [0, 0, 0]).count, 2)
})

test('an inherited diagnostic path cannot override a record index', () => {
    const node = instanced()
    Object.setPrototypeOf(node.instances[0], { get indexPath() { throw new Error('inherited indexPath') } })
    assert.equal(new EmitterSet().collect([node], { m: { emission: 1 } }, [0, 0, 0]).count, 2)
})

test('material emission is resolved lazily once per collection', () => {
    const node = instanced()
    const material = once({}, 'emission', 2)
    assert.equal(new EmitterSet().collect([node], { m: material }, [0, 0, 0]).count, 2)
})

test('instance overrides do not read unused defaults and a new frame gets a fresh material', () => {
    const node = instanced()
    for (const record of node.instances) {
        record.baseColor = [0, 1, 0]
        record.emission = 1
    }
    const material = {
        get emission() { throw new Error('unused emission') },
        get baseColor() { throw new Error('unused color') },
    }
    const set = new EmitterSet().collect([node], { m: material }, [0, 0, 0])
    const color = MAX_EMITTERS * 4
    assert.deepEqual([...set.data.slice(color, color + 3)], [0, 1, 0])
    delete node.instances[0].baseColor
    delete node.instances[0].emission
    set.collect([node], { m: { emission: 2, baseColor: [1, 0, 0] } }, [0, 0, 0])
    assert.deepEqual([...set.data.slice(color, color + 3)], [2, 0, 0])
    assert.deepEqual([...set.data.slice(color + 4, color + 7)], [0, 1, 0])
})

test('material color and surface reads are shared across copies', () => {
    const node = instanced()
    const material = { emission: 1 }
    once(material, 'baseColor', once([1, 0, 0], 0, 1))
    once(material, 'albedoSurface', 'o1')
    once(material, 'previousFrame', false)
    once(material, 'uvScale', once([1, 1], 0, 1))
    once(material, 'uvOffset', [0, 0])
    const set = new EmitterSet().collect([node], { m: material }, [0, 0, 0])
    assert.equal(set.count, 2)
    assert.equal(set.textureCount, 1)
})

test('the inherited world matrix method runs once per emitting mesh with its receiver', () => {
    const node = instanced()
    delete node.getWorldMatrix
    let calls = 0
    Object.setPrototypeOf(node, { getWorldMatrix() {
        assert.equal(this, node)
        calls++
        return mat4.create()
    } })
    const set = new EmitterSet().collect([node], { m: { emission: 0 } }, [0, 0, 0])
    assert.equal(calls, 0)
    set.collect([node], { m: { emission: 1 } }, [0, 0, 0])
    assert.equal(calls, 1)
})

test('numeric and string IDs read the same material property once', () => {
    const a = instanced()
    const b = instanced()
    a.materialId = 0
    b.materialId = '0'
    const materials = once({}, '0', { emission: 1 })
    assert.equal(new EmitterSet().collect([a, b], materials, [0, 0, 0]).count, 4)
})

test('distinct texture columns have independent copies of material coordinates', () => {
    const node = instanced()
    node.instances[0].albedoSurface = 'o1'
    node.instances[1].albedoSurface = 'o2'
    const material = { emission: 1, uvScale: [2, 3], uvOffset: [0.5, 0] }
    const set = new EmitterSet().collect([node], { m: material }, [0, 0, 0])
    assert.equal(set.textureCount, 2)
    set.textures[0].uvScale[0] = 77
    set.textures[0].uvOffset[1] = 1
    assert.deepEqual(set.textures[1].uvScale, [2, 3])
    assert.deepEqual(set.textures[1].uvOffset, [0.5, 0])
})
