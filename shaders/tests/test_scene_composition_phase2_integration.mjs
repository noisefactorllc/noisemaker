import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compile } from '../src/lang/index.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { DEFAULT_INSTANCE_TEXTURE_ID, INSTANCE_FLOATS_PER_RECORD } from '../src/rendering/mesh-instancing.js'
import { compileProgramCamera, compileScene } from '../src/rendering/scene-compiler.js'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'
import { Backend } from '../src/runtime/backend.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { SimulationClock } from '../src/runtime/simulation-clock.js'
import { collectBindings, evaluateBindings } from '../src/scene/bindings.js'
import { composeTransform } from '../src/scene/math.js'
import { scatterBirth, seedScatterField } from '../src/scene/scatter-birth.js'
import { scatterStream } from '../src/scene/scatter-stream.js'
import { scatterWeighted } from '../src/scene/scatter-weighted.js'
import { SceneSignalClock } from '../src/scene/stateful-signals.js'
import { SceneTree } from '../src/scene/tree.js'

// Record the renderer's actual uploads. The renderer reuses buffers and pass objects.
function recordingBackend() {
  const textures = new Map()
  const programs = new Map()
  const live = new Set()
  const draws = []
  return {
    type: 'webgl2', getName: () => 'WebGL2', textures, programs, live, draws,
    createTexture(id, spec) { textures.set(id, spec) },
    createCubeTexture(id, spec) { textures.set(id, spec) },
    destroyTexture(id) { textures.delete(id) },
    destroyCubeTexture(id) { textures.delete(id) },
    async compileProgram(id, spec) {
      const program = { id, spec }
      programs.set(id, program)
      live.add(program)
      return program
    },
    releaseProgram(program) { live.delete(program) },
    uploadMeshData(id, positions, normals, uvs, width, height, vertexCount) {
      for (const suffix of ['positions', 'normals', 'uvs']) {
        textures.set(`global_${id}_${suffix}`, { width, height, handle: id })
      }
      return { success: true, vertexCount }
    },
    uploadDataTexture(id, data, width, height) {
      textures.set(id, { width, height, data: data.slice() })
    },
    uploadTextureData() {},
    copyTexture() {},
    generateSceneSpecularMipmaps() {},
    clearTexture() {},
    beginFrame() {},
    endFrame() {},
    abortFrame() {},
    executePasses: Backend.prototype.executePasses,
    executePass(pass) {
      if (pass.drawMode === 'triangles') {
        draws.push({
          program: pass.program, stream: pass.inputs.u_instanceData, count: pass.instanceCount,
          offset: pass.uniforms.u_instanceOffset, strength: pass.uniforms.u_deformStrength
        })
      }
    }
  }
}

async function withScene(body, check) {
  const program = compile(`search synth
seed 17
scene(ssao: 0, reflections: 0,
  ${body}
).write(o0)
render(o0)`)
  assert.deepEqual(program.diagnostics, [])
  const tree = SceneTree.fromIR(compileScene(program))
  const backend = recordingBackend()
  const fields = new Map()
  const renderer = new SceneRenderer(backend, { surfaces: new Map(), readScatterSurface: name => fields.get(name) })
  const render = async phase => {
    backend.draws.length = 0
    tree.signalPhase = phase
    tree.updateWorldMatrices()
    await renderer.render(tree, { elapsed: phase }, 'scene_color')
  }
  try {
    await renderer.initialize(64, 64)
    const result = await check({ program, tree, fields, backend, render })
    assert.ok(backend.textures.size > 0 && backend.live.size > 0)
    return result
  } finally {
    renderer.dispose()
    assert.deepEqual([...backend.textures.keys()], [])
    assert.deepEqual([...backend.programs.keys()], [])
    assert.equal(backend.live.size, 0)
  }
}

function emit(step, previous) {
  const field = seedScatterField({
    width: 4, height: 4, depth: 4, recipe: 'points',
    points: [[step % 4, 0, 0], [2, 3, 1], [0, 1, 3]]
  })
  const volume = scatterWeighted({ mode: 'volume', source: field, seed: 17, count: 3 })
  const particles = scatterBirth({
    previous, source: volume, space: 'object', boundary: 'open', seed: 17,
    emitterMatrix: composeTransform([step / 16, 0, 0], [0, step, 0], [1, 1, 1]),
    birthOrdinal: new Uint32Array([Math.floor(step / 7), Math.floor(step / 11), 0])
  })
  return { volume, particles, field }
}

function publish(fields, { field, particles }) {
  const atlas = new Float32Array(field.data.length * 4)
  field.data.forEach((value, i) => { atlas[4 * i] = value })
  fields.set('vol1', { width: field.width, height: field.height * field.depth, data: atlas })
  const xyz = new Float32Array(particles.life.length * 4)
  particles.life.forEach((life, i) => {
    xyz.set(particles.position.subarray(3 * i, 3 * i + 3), i * 4)
    xyz[i * 4 + 3] = life
  })
  fields.set('xyz0', { width: particles.life.length, height: 1, data: xyz })
}

const scatter = `scatter(layout: "volume", source: vol1, count: 3, mesh("box")),
  scatter(layout: "points", source: xyz0, space: "world", count: 3, mesh("plane"))`

function replay(fps) {
  return withScene(scatter, async ({ tree, fields, backend, render }) => {
    const clock = new SimulationClock(1)
    const trace = []
    let state
    for (let frame = 0; frame <= fps; frame++) {
      const phase = frame % fps / fps
      for (const step of clock.advance(phase).steps) {
        const previous = state?.particles
        state = emit(step, previous)
        if (previous) {
          // Only a reborn slot may follow the emitter.
          for (let slot = 0; slot < previous.life.length; slot++) {
            const before = previous.position.subarray(slot * 3, slot * 3 + 3)
            const moved = before.some((x, i) => x !== state.particles.position[slot * 3 + i])
            assert.equal(moved, previous.birthOrdinal[slot] !== state.particles.birthOrdinal[slot])
          }
        }
      }
      publish(fields, state)
      const points = scatterStream({
        source: state.particles, space: 'world', owner: 'stream', boundary: 'open', velocityMode: 'controls'
      })
      await render(phase)
      assert.deepEqual(tree.scatterDiagnostics, [])
      assert.deepEqual(backend.draws.map(d => [d.stream, d.offset, d.count]), [
        [DEFAULT_INSTANCE_TEXTURE_ID, 0, 3], [DEFAULT_INSTANCE_TEXTURE_ID, 3, 3]
      ])
      const packed = backend.textures.get(DEFAULT_INSTANCE_TEXTURE_ID).data
      const expected = [...state.volume, ...points.instances]
      assert.equal(expected.length, 6)
      for (const [i, row] of expected.entries()) {
        const start = i * INSTANCE_FLOATS_PER_RECORD
        // Multiplication by the identity can change the sign of zero.
        assert.ok(row.worldMatrix.every((x, j) => x === packed[start + j]), `world matrix ${i}`)
        assert.ok(row.normalMatrix.every((x, j) => x === packed[start + 16 + j]), `normal matrix ${i}`)
      }
      // Compare complete records at shared presentation times, including the wrap.
      if (frame % (fps / 6) === 0) trace.push(packed.slice(0, expected.length * INSTANCE_FLOATS_PER_RECORD))
    }
    assert.equal(clock.lastStep, 60)
    assert.notDeepEqual(trace.at(-1), trace[0])
    return trace
  })
}

test('moving births and weighted volumes pack identical records across display rates', async () => {
  const reference = await replay(60)
  assert.deepEqual(await replay(24), reference)
  assert.deepEqual(await replay(30), reference)
})

const signals = `camera(fov: 50 + 300 * time),
  group(id: "rig", pos: [
    smooth(interp(-1, 1, time, curve: "quadIn", _id: "sweep"), tau: 0.1, _id: "slide"),
    inertia(time, stiffness: 8, damping: 3, _id: "spring"),
    integrate(0.25, min: 0, max: 1, wrap: true, _id: "drift")
  ], rot: [
    select(counter(pulse(sin(time * 12), _id: "beat"), max: 2, wrap: true, _id: "count"), [0, 45, 90], _id: "angle"),
    hold(180 * time, sin(time * 6), _id: "tilt"), 0
  ],
    mesh("grid").deform(mode: "wave", strength: 0.25, frequency: 4),
    mesh("box").wireframe(width: 0.03),
    line(points: [[0, 0, 0], [1, 1, 0]], width: 0.1),
    sprite().material(solid().blend(mode: "add")),
    ribbon(points: [[0, 0, 0], [0, 1, 1]]),
    echo(copies: 3, step: 0.125,
      billboard(pos: [time, 0, 0]).material(solid().blend(mode: "alpha", opacity: 0.6))
    )
  ),
  ${scatter}`

function playback({ program, tree, fields, backend, render }) {
  // Keep the opaque scatter stream live alongside the animated forward stream.
  publish(fields, emit(0))
  const camera = compileProgramCamera(program)
  const bindings = collectBindings(tree, 1, camera)
  const clock = bindings.signalClock
  assert.ok(clock instanceof SceneSignalClock)
  const canvas = new CanvasRenderer()
  canvas._pipeline = Object.create(Pipeline.prototype)
  canvas._commitProgramCamera(camera, bindings)
  const preflight = phase => canvas._preflightCamera(phase, bindings)
  const rig = tree.getById('rig')
  const meshes = tree.getMeshNodes()
  assert.deepEqual(meshes.map(m => m.meshType), [
    'grid', 'box', 'line', 'sprite', 'ribbon', 'billboard', 'box', 'plane'
  ])
  assert.equal(meshes[1].meshParams.wireframe, 0.03)
  const trail = meshes.find(mesh => mesh.meshType === 'billboard')
  const ids = ['sweep', 'slide', 'spring', 'drift', 'beat', 'count', 'angle', 'tilt']
  const snapshot = () => ({
    values: Object.fromEntries(ids.map(id => [id, clock.get(id)])),
    fov: canvas.camera.fov, phase: tree.signalPhase,
    position: [...rig.position], rotation: [...rig.rotation],
    copies: trail.instances.map(row => row.worldMatrix.slice()),
    opaque: backend.textures.get(DEFAULT_INSTANCE_TEXTURE_ID).data.slice(),
    packed: backend.textures.get(backend.draws.at(-1).stream).data.slice()
  })
  const draw = async phase => {
    assert.equal(preflight(phase), null)
    evaluateBindings(bindings, phase)
    await render(phase)
    const { draws } = backend
    assert.equal(draws.length, meshes.length)
    assert.equal(draws[0].strength, 0.25)
    assert.equal(draws.filter(d => d.stream === DEFAULT_INSTANCE_TEXTURE_ID).length, 2)
    assert.match(draws.at(-2).program, /forward_add/)
    assert.match(draws.at(-1).program, /forward_alpha/)
    assert.notEqual(draws.at(-1).stream, DEFAULT_INSTANCE_TEXTURE_ID)
    assert.equal(draws.at(-1).count, 3)
    const sample = snapshot()
    assert.equal(sample.fov, 50 + 300 * phase)
    const { values, position, rotation, copies, packed } = sample
    assert.ok(Object.values(values).every(Number.isFinite))
    assert.deepEqual(position, [values.slide, values.spring, values.drift])
    assert.deepEqual(rotation, [values.angle, values.tilt, 0])
    assert.deepEqual(trail.instances.map(row => row.indexPath), [[2], [1], [0]])
    const parent = rig.getWorldMatrix()
    copies.forEach((matrix, i) => {
      const lag = (phase + 1 - (2 - i) * 0.125) % 1
      for (let axis = 0; axis < 3; axis++) {
        const expected = parent[12 + axis] + lag * parent[axis]
        assert.ok(Math.abs(matrix[12 + axis] - expected) < 1e-6)
      }
      const start = i * INSTANCE_FLOATS_PER_RECORD
      assert.deepEqual(packed.subarray(start, start + 16), matrix)
    })
    return sample
  }
  return { clock, draw, preflight, snapshot }
}

test('pause, resume, seek and reset keep the live rig separate from echo samples', async () => {
  await withScene(signals, async context => {
    const { clock, draw } = playback(context)
    const first = await draw(0)
    const next = await draw(1 / 60)
    assert.equal(next.values.beat, 1)
    assert.equal(next.values.count, 1)
    assert.equal(next.values.angle, 45)
    assert.equal(next.values.tilt, 3)
    assert.notDeepEqual(next.position, first.position)
    assert.deepEqual(await draw(1 / 60), next)
    const resumed = await draw(2 / 60)
    assert.ok(resumed.values.drift > next.values.drift)
    assert.deepEqual(resumed.opaque, first.opaque)
    assert.notDeepEqual(resumed.packed, first.packed)
    clock.seek(0.25)
    const sought = await draw(0.25)
    assert.deepEqual(sought.values, resumed.values)
    assert.notDeepEqual(sought.copies, resumed.copies)
    clock.reset()
    assert.deepEqual(await draw(0), first)
    assert.deepEqual(await draw(1 / 60), next)
  })
})

test('a refused camera sample rolls back signal history and leaves the last frame intact', async () => {
  const run = refuse => withScene(signals, async context => {
    const { draw, preflight, snapshot } = playback(context)
    await draw(0)
    const before = await draw(0.25)
    if (refuse) {
      assert.equal(preflight(0.5).code, 'ERR_CAMERA_REFUSED')
      assert.deepEqual(snapshot(), before)
    }
    return draw(16 / 60)
  })
  assert.deepEqual(await run(true), await run(false))
})
