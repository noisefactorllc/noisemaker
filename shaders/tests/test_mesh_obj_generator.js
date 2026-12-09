/**
 * share/meshes/generate.cjs serializes OBJ assets from the same primitives.js
 * generators the scene graph uses. This test runs the generator into a temp
 * directory and reads the result back through the runtime OBJ parser, so a
 * change to either side that breaks its output fails here.
 *
 * The committed share/meshes/*.obj assets are not that output. Existing
 * programs render them, so they stay byte for byte as they are, and this test
 * pins each one by its digest.
 */
import assert from 'assert'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { spawnSync } from 'child_process'
import { createHash } from 'crypto'

import { parseOBJ } from '../src/runtime/obj-parser.js'
import {
  createSphere,
  createBox,
  createCylinder,
  createTorus,
  createCone,
  createCapsule,
  createIcosphere
} from '../src/geometry/primitives.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const generator = path.join(repoRoot, 'share', 'meshes', 'generate.cjs')

// Every vertex the generator writes is serialized with `%.6f`, so a value that
// round-trips intact still moves by up to half a decimal ULP plus the float32
// step — 5.1e-7 measured across all seven assets. Anything larger is real drift.
const SERIALIZATION_TOLERANCE = 1e-6

/**
 * Compare a parsed attribute against the generator's own de-indexed data.
 * @param {Float32Array} actual - Parsed out of the OBJ file
 * @param {Float32Array} expectedValues - From primitives.js
 * @param {string} label
 */
function assertSameAttribute(actual, expectedValues, label) {
  assert.strictEqual(actual.length, expectedValues.length, `${label}: same length`)
  for (let i = 0; i < expectedValues.length; i++) {
    const delta = Math.abs(actual[i] - expectedValues[i])
    assert.ok(delta <= SERIALIZATION_TOLERANCE,
      `${label}: element ${i} is ${actual[i]}, expected ${expectedValues[i]} (delta ${delta})`)
  }
}

// The committed assets, by sha256. An edit to one of them changes what an
// existing program renders, so it fails here.
const COMMITTED_ASSETS = {
  capsule: 'bccbe621026d07ee2df6cffc8a3202bcfc8b1cbd0298357a26af167ec63b4002',
  cone: 'a5914c57f081d3a7481fae8dc22dfd6c2574495ce0de81368fb9424d1c0fa1ae',
  cube: '67b11dbbf4cb4be31ded12775886a6e550538554d1f18a9227ad52fbd7fde8f7',
  cylinder: 'b6205cc5d31f447258ea029045eb0276224f5f0111ce90264fcdcf5fee846c2c',
  icosphere: '73c1dfdd846fe4852b83d704c9dfb7d5deaa67a349db928ae432b3c928a29694',
  sphere: '77dd8c1b520c3fbfc79557184196f30be32c6a94ea3996aa5b79500bce8fc829',
  torus: 'ceeca04655e0d352365b818edda2b320693a0b023140287cae16f9d805bcac6f'
}

// Mirrors the recipes in generate.cjs; a drift here means the generator no
// longer writes what primitives.js builds.
const expected = {
  cube: createBox({ size: [1, 1, 1] }),
  sphere: createSphere({ radius: 0.5, segments: 32 }),
  torus: createTorus({ radius: 0.35, tube: 0.15, segments: 32, tubeSegments: 16 }),
  cylinder: createCylinder({ radius: 0.4, height: 1, segments: 32 }),
  cone: createCone({ radius: 0.4, height: 1, segments: 32 }),
  capsule: createCapsule({ radius: 0.25, height: 1.1, segments: 32, rings: 8 }),
  icosphere: createIcosphere({ radius: 0.5, subdivisions: 2 })
}

const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noisemaker-meshes-'))

try {
  const result = spawnSync('node', [generator, '--out', outDir], {
    cwd: repoRoot,
    encoding: 'utf8'
  })
  assert.strictEqual(result.status, 0,
    `generate.cjs exited ${result.status}: ${result.stderr}`)

  for (const [name, geo] of Object.entries(expected)) {
    const file = path.join(outDir, `${name}.obj`)
    assert.ok(fs.existsSync(file), `${name}.obj written`)

    const mesh = parseOBJ(fs.readFileSync(file, 'utf8'))

    // The parser de-indexes: one vertex per index, three per triangle
    assert.strictEqual(mesh.vertexCount, geo.indices.length,
      `${name}: round-trips every triangle from primitives.js`)
    assert.strictEqual(mesh.vertexCount % 3, 0, `${name}: whole triangles`)
    assert.strictEqual(mesh.positions.length, mesh.vertexCount * 3, `${name}: position count`)
    assert.strictEqual(mesh.normals.length, mesh.vertexCount * 3, `${name}: normal count`)
    assert.strictEqual(mesh.uvs.length, mesh.vertexCount * 2, `${name}: uv count`)

    // Vertex for vertex against the recipe above. The generator writes faces in
    // reverse index order and the parser reverses them again on read, so the
    // parsed soup lands in the same order as the recipe's own de-indexed data —
    // and a changed recipe parameter in generate.cjs fails right here instead of
    // passing on a matching triangle count.
    const soup = geo.deindex()
    assertSameAttribute(mesh.positions, soup.positions, `${name}: positions match the recipe`)
    assertSameAttribute(mesh.normals, soup.normals, `${name}: normals match the recipe`)
    assertSameAttribute(mesh.uvs, soup.uvs, `${name}: uvs match the recipe`)

    for (let i = 0; i < mesh.positions.length; i++) {
      assert.ok(Number.isFinite(mesh.positions[i]), `${name}: position[${i}] finite`)
    }
    for (let i = 0; i < mesh.uvs.length; i++) {
      assert.ok(Number.isFinite(mesh.uvs[i]), `${name}: uv[${i}] finite`)
    }
    for (let i = 0; i < mesh.normals.length; i += 3) {
      const len = Math.hypot(mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2])
      assert.ok(Number.isFinite(len) && Math.abs(len - 1) < 0.01,
        `${name}: normal ${i / 3} is unit length (got ${len})`)
    }

    // The dropdown assumes origin-centered shapes of roughly unit size.
    // The capsule is the tallest at 1.1, so 0.55 is the shared bound.
    for (let i = 0; i < mesh.positions.length; i++) {
      assert.ok(Math.abs(mesh.positions[i]) <= 0.55 + 1e-6,
        `${name}: vertex component ${mesh.positions[i]} within origin-centered bounds`)
    }

    // The parser reverses face order on read, so the triangles it hands the
    // backend must come out counter-clockwise against their normals or
    // back-face culling shows the inside of the mesh.
    let inverted = 0
    let checked = 0
    for (let t = 0; t < mesh.vertexCount; t += 3) {
      const at = (o, k) => mesh.positions[(t + o) * 3 + k]
      const e1 = [0, 1, 2].map(k => at(1, k) - at(0, k))
      const e2 = [0, 1, 2].map(k => at(2, k) - at(0, k))
      const g = [
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0]
      ]
      const gLen = Math.hypot(g[0], g[1], g[2])
      if (gLen < 1e-12) continue
      const vn = [0, 1, 2].map(k =>
        (mesh.normals[t * 3 + k] + mesh.normals[(t + 1) * 3 + k] + mesh.normals[(t + 2) * 3 + k]) / 3)
      checked++
      if ((g[0] * vn[0] + g[1] * vn[1] + g[2] * vn[2]) / gLen <= 0) inverted++
    }
    assert.ok(checked > 0, `${name}: has non-degenerate triangles`)
    assert.strictEqual(inverted, 0,
      `${name}: ${inverted}/${checked} parsed triangles wound against their normals`)

    // The committed asset must be the pinned one.
    const committed = path.join(repoRoot, 'share', 'meshes', `${name}.obj`)
    assert.strictEqual(
      createHash('sha256').update(fs.readFileSync(committed)).digest('hex'),
      COMMITTED_ASSETS[name],
      `${name}.obj: the committed asset changed. Existing programs render it, so it must stay as it is`
    )
  }
  assert.deepStrictEqual(Object.keys(COMMITTED_ASSETS).sort(), Object.keys(expected).sort(),
    'every generated mesh has a pinned committed asset')
} finally {
  fs.rmSync(outDir, { recursive: true, force: true })
}

// parseOBJ guards non-finite v/vt tokens and non-string input (GAP-221)
{
  const infPos = parseOBJ('v Infinity -Infinity NaN\nv 1 0 0\nv 0 1 0\nf 1 2 3\n')
  assert.strictEqual(infPos.vertexCount, 3, 'v non-finite produces 3 vertices')
  assert.deepStrictEqual(
    Array.from(infPos.positions),
    [0, 0, 0, 0, 1, 0, 1, 0, 0],
    'non-finite v coordinates fall back to 0'
  )
  for (let i = 0; i < infPos.positions.length; i++) {
    assert.ok(Number.isFinite(infPos.positions[i]), `infPos.positions[${i}] is finite`)
  }
  for (let i = 0; i < infPos.normals.length; i++) {
    assert.ok(Number.isFinite(infPos.normals[i]), `infPos.normals[${i}] is finite`)
  }

  const infUv = parseOBJ('v 0 0 0\nv 1 0 0\nv 0 1 0\nvt Infinity -Infinity\nvt NaN 0.5\nf 1/1 2/2 3/1\n')
  assert.deepStrictEqual(
    Array.from(infUv.uvs),
    [0, 0, 0, 0, 0, 0.5],
    'non-finite vt coordinates fall back to 0'
  )
  for (let i = 0; i < infUv.uvs.length; i++) {
    assert.ok(Number.isFinite(infUv.uvs[i]), `infUv.uvs[${i}] is finite`)
  }

  for (const badInput of [null, undefined, 123, {}]) {
    assert.throws(
      () => parseOBJ(badInput),
      { name: 'TypeError', message: /parseOBJ.*string/ },
      `parseOBJ rejects non-string input (${String(badInput)}) with descriptive TypeError`
    )
  }
}

// computeFaceNormals preserves true unit normals on large finite triangles and avoids Infinity rounding key collisions
{
  const unitXZ = parseOBJ('v 0 0 0\nv 0 0 1\nv 1 0 0\nf 1 2 3\n')
  const hugeXZ = parseOBJ('v 0 0 0\nv 0 0 1e200\nv 1e200 0 0\nf 1 2 3\n')
  assert.deepStrictEqual(
    Array.from(hugeXZ.normals),
    Array.from(unitXZ.normals),
    '1e200 XZ triangle should produce the same [0, -1, 0] normals as unit XZ triangle'
  )

  const extremeTri = parseOBJ('v -1e305 0 0\nv -1e305 0 1e305\nv 1e305 0 0\nf 1 2 3\n')
  assert.deepStrictEqual(
    Array.from(extremeTri.normals),
    [0, -1, 0, 0, -1, 0, 0, -1, 0],
    'extreme 1e305 triangle should rescale edges without overflow'
  )

  // Two distinct vertices at x=1e305 and x=2e305 belonging to opposite-facing triangles must not
  // collapse onto the same Infinity rounding key in posToNormal
  const sepOBJ = [
    'v 1e305 0 0',
    'v 1e305 0 1e305',
    'v 1.5e305 0 0',
    'v 2e305 0 0',
    'v 2.5e305 0 0',
    'v 2e305 0 1e305',
    'f 1 2 3', // normal [0, -1, 0]
    'f 4 5 6'  // opposite winding -> normal [0, 1, 0]
  ].join('\n') + '\n'
  const sep = parseOBJ(sepOBJ)
  assert.deepStrictEqual(
    Array.from(sep.normals.slice(0, 3)),
    [0, -1, 0],
    'first triangle vertex at x=1e305 keeps [0, -1, 0] without colliding with x=2e305'
  )
  assert.deepStrictEqual(
    Array.from(sep.normals.slice(9, 12)),
    [0, 1, 0],
    'second triangle vertex at x=2e305 keeps [0, 1, 0] without colliding with x=1e305'
  )
}

// Small-scale triangle normals, zero-weight degenerate triangles, and large finite explicit vn vectors (GAP-353)
{
  const smallYZ = parseOBJ('v 0 0 0\nv 0 0 1e-7\nv 0 1e-7 0\nf 1 2 3\n')
  assert.deepStrictEqual(
    Array.from(smallYZ.normals),
    [1, 0, 0, 1, 0, 0, 1, 0, 0],
    '1e-7 YZ triangle preserves true [1, 0, 0] normal instead of collapsing to [0, 0, 1]'
  )

  const withDegen = parseOBJ('v 0 0 0\nv 0 0 1\nv 0 1 0\nv 0 0 0\nf 1 2 3\nf 1 4 2\n')
  assert.deepStrictEqual(
    Array.from(withDegen.normals.slice(0, 9)),
    [1, 0, 0, 1, 0, 0, 1, 0, 0],
    'degenerate triangle must not pollute adjacent valid vertex smooth normals with [0, 0, 1]'
  )

  const onlyDegen = parseOBJ('v 0 0 0\nv 1 0 0\nv 2 0 0\nf 1 2 3\n')
  assert.deepStrictEqual(
    Array.from(onlyDegen.normals),
    [0, 0, 1, 0, 0, 1, 0, 0, 1],
    'vertices belonging only to degenerate triangles still fall back to [0, 0, 1]'
  )

  const largeVn = parseOBJ('v 0 0 0\nv 1 0 0\nv 0 1 0\nvn 1.5e308 0 1.5e308\nf 1//1 2//1 3//1\n')
  const expectedDiag = Math.SQRT1_2
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(largeVn.normals[i * 3] - expectedDiag) < 1e-5, `large vn x[${i}]`)
    assert.ok(Math.abs(largeVn.normals[i * 3 + 1]) < 1e-5, `large vn y[${i}]`)
    assert.ok(Math.abs(largeVn.normals[i * 3 + 2] - expectedDiag) < 1e-5, `large vn z[${i}]`)
  }
}

console.log('Mesh OBJ generator tests passed')
