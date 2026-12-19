import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createReplicationPlan } from '../src/scene/replicate.js'
import { SceneInstancingError } from '../src/rendering/mesh-instancing.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const REPLICATE_URL = pathToFileURL(path.join(REPO_ROOT, 'shaders/src/scene/replicate.js')).href

function validReplicateIR(overrides = {}, meshOverrides = {}) {
    return {
        settings: {},
        materials: {},
        nodes: [
            {
                id: 'rep',
                type: 'replicate',
                parent: null,
                copies: 3,
                mode: 'range',
                curve: 'linear',
                origin: [0, 0, 0],
                translation: [1, 0, 0],
                rotation: [0, 0, 0],
                orientation: [0, 0, 0],
                scale: [1, 1, 1],
                children: [1],
                ...overrides,
            },
            {
                id: 'box',
                type: 'mesh',
                parent: 0,
                meshType: 'box',
                meshParams: {},
                transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
                children: [],
                ...meshOverrides,
            },
        ],
    }
}

test('createReplicationPlan rejects malformed ir, ir.nodes, and nodes upfront', () => {
    assert.throws(() => createReplicationPlan(null), /ir|object/i)
    assert.throws(() => createReplicationPlan([]), /ir|object/i)
    assert.throws(() => createReplicationPlan({}), /nodes|array/i)
    assert.throws(() => createReplicationPlan({ nodes: 'bad' }), /nodes|array/i)
    assert.throws(() => createReplicationPlan({ nodes: [null] }), /node|object/i)
    assert.throws(() => createReplicationPlan(validReplicateIR(), 'bad-nodes'), /nodes|array/i)
    assert.throws(
        () => createReplicationPlan(validReplicateIR(), [{}, { meshParams: {} }]),
        /replication|object/i
    )
})

test('createReplicationPlan rejects parent cycles and out-of-bounds parent indices', () => {
    // Out-of-bounds and non-integer parent references
    assert.throws(
        () => createReplicationPlan(validReplicateIR({}, { parent: 99 })),
        RangeError
    )
    assert.throws(
        () => createReplicationPlan(validReplicateIR({}, { parent: -1 })),
        RangeError
    )
    assert.throws(
        () => createReplicationPlan(validReplicateIR({}, { parent: '0' })),
        RangeError
    )

    // Cycle check in bounded subprocess so unfixed infinite loop fails fast instead of hanging
    const cycleScript = `
      import { createReplicationPlan } from ${JSON.stringify(REPLICATE_URL)};
      const ir = {
        settings: {},
        materials: {},
        nodes: [
          { id: 'r', type: 'replicate', parent: 1, copies: 2, mode: 'range', curve: 'linear',
            origin: [0,0,0], translation: [1,0,0], rotation: [0,0,0], orientation: [0,0,0], scale: [1,1,1] },
          { id: 'm', type: 'mesh', parent: 0, meshType: 'box', meshParams: {},
            transform: { position: [0,0,0], rotation: [0,0,0], scale: [1,1,1] } },
        ],
      };
      try {
        createReplicationPlan(ir);
        process.exit(2);
      } catch (err) {
        if (err instanceof RangeError && /cycle/i.test(err.message)) process.exit(0);
        console.error(err);
        process.exit(3);
      }
    `
    const probe = spawnSync(process.execPath, ['--input-type=module', '-e', cycleScript], {
        encoding: 'utf8',
        timeout: 1500,
    })
    assert.equal(probe.signal, null, `cycle detection must not hang (signal=${probe.signal})`)
    assert.equal(probe.status, 0, `expected cycle RangeError (status=${probe.status}): ${probe.stderr}`)
})

test('createReplicationPlan rejects prototype-polluted curves, invalid mode/copies/vectors, and formats Symbol nodeId', () => {
    assert.throws(() => createReplicationPlan(validReplicateIR({ curve: 'toString' })), /curve/i)
    assert.throws(() => createReplicationPlan(validReplicateIR({ curve: 'unknownCurve' })), /curve/i)
    assert.throws(() => createReplicationPlan(validReplicateIR({ mode: 'bogus' })), /mode/i)
    assert.throws(() => createReplicationPlan(validReplicateIR({ copies: 0 })), /copies/i)
    assert.throws(() => createReplicationPlan(validReplicateIR({ copies: 1.5 })), /copies/i)
    assert.throws(() => createReplicationPlan(validReplicateIR({ copies: Number.NaN })), /copies/i)
    assert.throws(() => createReplicationPlan(validReplicateIR({ translation: null })), /translation/i)
    assert.throws(() => createReplicationPlan(validReplicateIR({ scale: [1, 1] })), /scale/i)

    assert.throws(
        () => createReplicationPlan(validReplicateIR({ scale: [0, 1, 1] }, { id: Symbol('symMesh') })),
        (err) => err instanceof SceneInstancingError && err.message.includes('Symbol(symMesh)')
    )
})
