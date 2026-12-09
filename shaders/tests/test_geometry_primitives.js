import assert from 'assert'
import { Geometry } from '../src/geometry/geometry.js'
import {
  createSphere,
  createBox,
  createPlane,
  createCylinder,
  createTorus,
  createCone,
  createCapsule,
  createIcosphere
} from '../src/geometry/primitives.js'

function assertGeometry(geo, label) {
  assert.ok(geo instanceof Geometry, `${label}: is Geometry`)
  assert.ok(geo.positions.length > 0, `${label}: has positions`)
  assert.ok(geo.normals.length > 0, `${label}: has normals`)
  assert.ok(geo.uvs.length > 0, `${label}: has uvs`)
  assert.ok(geo.indices.length > 0, `${label}: has indices`)
  assert.strictEqual(geo.positions.length, geo.normals.length,
    `${label}: positions and normals same length`)
  assert.strictEqual(geo.positions.length / 3, geo.uvs.length / 2,
    `${label}: position/uv vertex count match`)
  // all indices in range
  const vertCount = geo.positions.length / 3
  for (let i = 0; i < geo.indices.length; i++) {
    assert.ok(geo.indices[i] < vertCount,
      `${label}: index ${i} (${geo.indices[i]}) < vertCount (${vertCount})`)
  }
  // every component is finite (no NaN/Infinity leaking from trig or normalization)
  for (let i = 0; i < geo.positions.length; i++) {
    assert.ok(Number.isFinite(geo.positions[i]), `${label}: position[${i}] is finite`)
  }
  for (let i = 0; i < geo.normals.length; i++) {
    assert.ok(Number.isFinite(geo.normals[i]), `${label}: normal[${i}] is finite`)
  }
  for (let i = 0; i < geo.uvs.length; i++) {
    assert.ok(Number.isFinite(geo.uvs[i]), `${label}: uv[${i}] is finite`)
  }

  // normals are unit length
  for (let i = 0; i < geo.normals.length; i += 3) {
    const len = Math.sqrt(
      geo.normals[i] ** 2 + geo.normals[i+1] ** 2 + geo.normals[i+2] ** 2
    )
    assert.ok(Math.abs(len - 1.0) < 0.01,
      `${label}: normal at ${i/3} is unit length (got ${len})`)
  }
}

// Sphere
{
  const geo = createSphere({ radius: 1, segments: 16 })
  assertGeometry(geo, 'sphere')
  for (let i = 0; i < geo.positions.length; i += 3) {
    const dist = Math.sqrt(
      geo.positions[i] ** 2 + geo.positions[i+1] ** 2 + geo.positions[i+2] ** 2
    )
    assert.ok(Math.abs(dist - 1.0) < 0.01, `sphere vertex at radius 1`)
  }
}

// Box
{
  const geo = createBox({ size: [2, 3, 4] })
  assertGeometry(geo, 'box')
  assert.strictEqual(geo.indices.length, 36, 'box has 36 indices')
}

// Plane
{
  const geo = createPlane({ width: 10, height: 10 })
  assertGeometry(geo, 'plane')
  assert.strictEqual(geo.indices.length, 6, 'plane has 6 indices (2 tris)')
}

// Cylinder
{
  const geo = createCylinder({ radius: 1, height: 2, segments: 16 })
  assertGeometry(geo, 'cylinder')
}

// Torus
{
  const geo = createTorus({ radius: 1, tube: 0.3, segments: 16, tubeSegments: 12 })
  assertGeometry(geo, 'torus')
}

// Cone
{
  const segments = 16
  const geo = createCone({ radius: 1, height: 2, segments })
  assertGeometry(geo, 'cone')
  // side: (base + apex) per segment boundary; cap: center + ring
  assert.strictEqual(geo.positions.length / 3, 3 * segments + 4, 'cone vertex count')
  // segments side triangles + segments cap triangles
  assert.strictEqual(geo.indices.length, 6 * segments, 'cone index count')

  let apexCount = 0
  for (let i = 0; i < geo.positions.length; i += 3) {
    const [x, y, z] = [geo.positions[i], geo.positions[i + 1], geo.positions[i + 2]]
    assert.ok(y >= -1.0001 && y <= 1.0001, 'cone vertex within height')
    if (Math.abs(y - 1) < 1e-6) {
      apexCount++
      assert.ok(Math.hypot(x, z) < 1e-6, 'cone apex is on the axis')
    } else {
      assert.ok(Math.abs(y + 1) < 1e-6, 'cone non-apex vertex sits on the base plane')
      assert.ok(Math.abs(Math.hypot(x, z) - 1) < 1e-6 || Math.hypot(x, z) < 1e-6,
        'cone base vertex on base ring or cap center')
    }
  }
  assert.strictEqual(apexCount, segments + 1, 'cone has one apex vertex per side segment boundary')
}

// Capsule
{
  const segments = 16
  const rings = 6
  const radius = 0.5
  const height = 2
  const geo = createCapsule({ radius, height, segments, rings })
  assertGeometry(geo, 'capsule')
  // two hemispheres of (rings + 1) rows, each row (segments + 1) wide
  assert.strictEqual(geo.positions.length / 3, 2 * (rings + 1) * (segments + 1), 'capsule vertex count')
  assert.strictEqual(geo.indices.length, 12 * rings * segments, 'capsule index count')

  const halfCyl = height / 2 - radius
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 0; i < geo.positions.length; i += 3) {
    const [x, y, z] = [geo.positions[i], geo.positions[i + 1], geo.positions[i + 2]]
    minY = Math.min(minY, y)
    maxY = Math.max(maxY, y)
    // distance to the capsule's spine segment must equal the radius
    const spineY = Math.max(-halfCyl, Math.min(halfCyl, y))
    const d = Math.hypot(x, y - spineY, z)
    assert.ok(Math.abs(d - radius) < 1e-6, `capsule vertex at radius ${radius} (got ${d})`)
  }
  assert.ok(Math.abs(maxY - height / 2) < 1e-6, 'capsule top pole at +height/2')
  assert.ok(Math.abs(minY + height / 2) < 1e-6, 'capsule bottom pole at -height/2')
}

// Icosphere
{
  const subdivisions = 2
  const geo = createIcosphere({ radius: 1, subdivisions })
  assertGeometry(geo, 'icosphere')
  assert.strictEqual(geo.positions.length / 3, 10 * 4 ** subdivisions + 2, 'icosphere vertex count')
  assert.strictEqual(geo.indices.length, 20 * 4 ** subdivisions * 3, 'icosphere index count')

  for (let i = 0; i < geo.positions.length; i += 3) {
    const dist = Math.hypot(geo.positions[i], geo.positions[i + 1], geo.positions[i + 2])
    assert.ok(Math.abs(dist - 1.0) < 1e-6, `icosphere vertex at radius 1 (got ${dist})`)
  }

  // subdivision 0 is the bare icosahedron
  const base = createIcosphere({ subdivisions: 0 })
  assertGeometry(base, 'icosahedron')
  assert.strictEqual(base.positions.length / 3, 12, 'icosahedron has 12 vertices')
  assert.strictEqual(base.indices.length, 60, 'icosahedron has 20 faces')
}

// Degenerate parameters must still produce finite geometry.
//
// A segment or ring count below the minimum closed cross-section used to divide
// by zero and fill the buffers with NaN — createCapsule({ rings: 0 }) alone
// produced 198 NaN components. The generators clamp instead of trusting the
// caller, so every one of these lands on the floor count.
{
  const sameSize = (a, b, label) => {
    assert.strictEqual(a.positions.length, b.positions.length, `${label}: same vertex count`)
    assert.strictEqual(a.indices.length, b.indices.length, `${label}: same index count`)
  }

  const cone0 = createCone({ segments: 0 })
  assertGeometry(cone0, 'cone-segments-0')
  sameSize(cone0, createCone({ segments: 3 }), 'cone-segments-0 clamps to 3')

  const capsuleRings0 = createCapsule({ rings: 0 })
  assertGeometry(capsuleRings0, 'capsule-rings-0')
  sameSize(capsuleRings0, createCapsule({ rings: 1 }), 'capsule-rings-0 clamps to 1')

  const capsule0 = createCapsule({ segments: 0, rings: 0 })
  assertGeometry(capsule0, 'capsule-segments-rings-0')
  sameSize(capsule0, createCapsule({ segments: 3, rings: 1 }), 'capsule-segments-0 clamps to 3')

  const sphere0 = createSphere({ segments: 0 })
  assertGeometry(sphere0, 'sphere-segments-0')
  sameSize(sphere0, createSphere({ segments: 3 }), 'sphere-segments-0 clamps to 3')

  const cylinder0 = createCylinder({ segments: 0 })
  assertGeometry(cylinder0, 'cylinder-segments-0')
  sameSize(cylinder0, createCylinder({ segments: 3 }), 'cylinder-segments-0 clamps to 3')

  const torus0 = createTorus({ segments: 0, tubeSegments: 0 })
  assertGeometry(torus0, 'torus-segments-0')
  sameSize(torus0, createTorus({ segments: 3, tubeSegments: 3 }), 'torus-segments-0 clamps to 3')

  // A zero-radius tube collapses the surface onto the ring, where the normal
  // direction is undefined; it must not normalize a zero-length vector.
  assertGeometry(createTorus({ tube: 0 }), 'torus-tube-0')

  // Negative and fractional counts land on the same floors
  assertGeometry(createSphere({ segments: -8 }), 'sphere-segments-negative')
  sameSize(createCone({ segments: 8.7 }), createCone({ segments: 8 }), 'cone-segments-fractional')
  sameSize(createTorus({ segments: 8.7, tubeSegments: 6.2 }), createTorus({ segments: 8, tubeSegments: 6 }),
    'torus-segments-fractional')
  sameSize(createCapsule({ segments: 8.7, rings: 3.4 }), createCapsule({ segments: 8, rings: 3 }),
    'capsule-rings-fractional')

  // Subdivision counts below zero or between integers land on whole levels
  const icoNeg = createIcosphere({ subdivisions: -1 })
  assertGeometry(icoNeg, 'icosphere-subdivisions-negative')
  sameSize(icoNeg, createIcosphere({ subdivisions: 0 }), 'icosphere-subdivisions-negative clamps to 0')
  sameSize(createIcosphere({ subdivisions: 2.5 }), createIcosphere({ subdivisions: 2 }),
    'icosphere-subdivisions-fractional')

  // Clamped geometry is still wound correctly
  assertWindingMatchesNormals(cone0, 'cone-segments-0')
  assertWindingMatchesNormals(capsule0, 'capsule-segments-rings-0')
  assertWindingMatchesNormals(sphere0, 'sphere-segments-0')
  assertWindingMatchesNormals(cylinder0, 'cylinder-segments-0')
  assertWindingMatchesNormals(torus0, 'torus-segments-0')
  assertWindingMatchesNormals(icoNeg, 'icosphere-subdivisions-negative')
}

// Default params
{
  const geo = createSphere({})
  assertGeometry(geo, 'sphere-defaults')
  const geo2 = createBox({})
  assertGeometry(geo2, 'box-defaults')
  assertGeometry(createCone({}), 'cone-defaults')
  assertGeometry(createCapsule({}), 'capsule-defaults')
  assertGeometry(createIcosphere({}), 'icosphere-defaults')
}

/**
 * Triangle winding must agree with the vertex normals.
 *
 * The backend renders meshes with gl.frontFace(CCW) and gl.cullFace(BACK), so
 * a triangle whose geometric normal (edge1 x edge2) opposes its vertex normals
 * has its exterior culled — you see the inside of the far surface instead. A
 * torus reads as see-through; a box reads flat and unlit.
 */
function assertWindingMatchesNormals(geo, label) {
  const P = geo.positions
  const N = geo.normals
  const I = geo.indices
  let inverted = 0
  let checked = 0

  for (let t = 0; t < I.length; t += 3) {
    const [i0, i1, i2] = [I[t], I[t + 1], I[t + 2]]
    const p0 = [P[i0 * 3], P[i0 * 3 + 1], P[i0 * 3 + 2]]
    const p1 = [P[i1 * 3], P[i1 * 3 + 1], P[i1 * 3 + 2]]
    const p2 = [P[i2 * 3], P[i2 * 3 + 1], P[i2 * 3 + 2]]

    const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]]
    const e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]]
    const g = [
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0]
    ]
    const gLen = Math.hypot(g[0], g[1], g[2])
    if (gLen < 1e-12) continue // degenerate (cap fans can produce these)

    const vn = [0, 1, 2].map(k => (N[i0 * 3 + k] + N[i1 * 3 + k] + N[i2 * 3 + k]) / 3)
    const dot = (g[0] * vn[0] + g[1] * vn[1] + g[2] * vn[2]) / gLen

    checked++
    if (dot <= 0) inverted++
  }

  assert.ok(checked > 0, `${label}: has non-degenerate triangles`)
  assert.strictEqual(
    inverted, 0,
    `${label}: ${inverted}/${checked} triangles wound against their normals (front faces would be culled)`
  )
}

// Every primitive must be wound counter-clockwise relative to its normals
{
  assertWindingMatchesNormals(createSphere({}), 'sphere')
  assertWindingMatchesNormals(createBox({}), 'box')
  assertWindingMatchesNormals(createPlane({}), 'plane')
  assertWindingMatchesNormals(createCylinder({}), 'cylinder')
  assertWindingMatchesNormals(createTorus({}), 'torus')
  assertWindingMatchesNormals(createCone({}), 'cone')
  assertWindingMatchesNormals(createCapsule({}), 'capsule')
  assertWindingMatchesNormals(createIcosphere({}), 'icosphere')
}

// Non-default parameters must not change winding
{
  assertWindingMatchesNormals(createSphere({ radius: 2, segments: 12 }), 'sphere-params')
  assertWindingMatchesNormals(createBox({ size: [2, 0.5, 3] }), 'box-params')
  assertWindingMatchesNormals(createCylinder({ radius: 2, height: 4, segments: 8 }), 'cylinder-params')
  assertWindingMatchesNormals(createTorus({ radius: 3, tube: 0.2, segments: 8, tubeSegments: 6 }), 'torus-params')
  assertWindingMatchesNormals(createCone({ radius: 0.4, height: 1, segments: 8 }), 'cone-params')
  assertWindingMatchesNormals(createCapsule({ radius: 0.25, height: 1.1, segments: 12, rings: 4 }), 'capsule-params')
  assertWindingMatchesNormals(createIcosphere({ radius: 0.5, subdivisions: 3 }), 'icosphere-params')
}

// surface() samples a mesh at its uv, where u runs to the right of the 2D
// program and v to its top. For each triangle this returns the directions on
// the mesh in which u and v rise, with the triangle's normal.
function textureAxes(geo) {
  const P = i => [geo.positions[i * 3], geo.positions[i * 3 + 1], geo.positions[i * 3 + 2]]
  const N = i => [geo.normals[i * 3], geo.normals[i * 3 + 1], geo.normals[i * 3 + 2]]
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const axes = []
  for (let t = 0; t < geo.indices.length; t += 3) {
    const [a, b, c] = [geo.indices[t], geo.indices[t + 1], geo.indices[t + 2]]
    const [e1, e2] = [sub(P(b), P(a)), sub(P(c), P(a))]
    const [du1, dv1] = [geo.uvs[b * 2] - geo.uvs[a * 2], geo.uvs[b * 2 + 1] - geo.uvs[a * 2 + 1]]
    const [du2, dv2] = [geo.uvs[c * 2] - geo.uvs[a * 2], geo.uvs[c * 2 + 1] - geo.uvs[a * 2 + 1]]
    const det = du1 * dv2 - du2 * dv1
    // A triangle with no area on the mesh or in the texture shows nothing.
    if (Math.hypot(...cross(e1, e2)) < 1e-9 || Math.abs(det) < 1e-9) continue
    const uAxis = e1.map((_, k) => (e1[k] * dv2 - e2[k] * dv1) / det)
    const vAxis = e1.map((_, k) => (e2[k] * du1 - e1[k] * du2) / det)
    const normal = [0, 1, 2].map(k => N(a)[k] + N(b)[k] + N(c)[k])
    const centre = [0, 1, 2].map(k => (P(a)[k] + P(b)[k] + P(c)[k]) / 3)
    axes.push({ uAxis, vAxis, normal, centre, cross })
  }
  assert.ok(axes.length > 0, 'the mesh has textured triangles')
  return axes
}

// Seen from outside, a face shows the program unmirrored: u, v and the
// outward normal are a right-handed frame on every triangle.
function assertTextureUnmirrored(geo, label) {
  const axes = textureAxes(geo)
  const mirrored = axes.filter(({ uAxis, vAxis, normal, cross }) => {
    const out = cross(uAxis, vAxis)
    return out[0] * normal[0] + out[1] * normal[1] + out[2] * normal[2] <= 0
  }).length
  assert.strictEqual(mirrored, 0, `${label}: ${mirrored}/${axes.length} triangles show a texture mirrored`)
}

// A face that stands up shows the program upright: v rises with +Y. A face
// that lies flat shows it as the viewer on the +Z side sees it when looking
// down or up: v rises toward -Z on a face that looks up, toward +Z on one
// that looks down. On a primitive with flat faces v must rise that way more
// than to either side, so a quarter turn fails on every triangle. A sphere
// curves toward its poles, where only the sign of the rise can be asked.
function assertTextureUpright(geo, label, { flatFaces }) {
  const axes = textureAxes(geo)
  const wrong = axes.filter(({ vAxis, normal }) => {
    const ny = normal[1] / Math.hypot(...normal)
    if (!flatFaces) return vAxis[1] <= 0
    if (Math.abs(ny) > 0.5) return !(vAxis[2] * ny < 0 && Math.abs(vAxis[2]) > Math.abs(vAxis[0]))
    return !(vAxis[1] > Math.hypot(vAxis[0], vAxis[2]))
  }).length
  assert.strictEqual(wrong, 0, `${label}: ${wrong}/${axes.length} triangles show a texture turned or upside down`)
}

// Each part of a primitive shows the whole program, not a crop of it: its uvs
// reach from 0 to 1 on both axes. partOf names the part a vertex belongs to,
// from its normal.
function assertTextureWhole(geo, label, partOf = () => 'surface') {
  const parts = new Map()
  for (let i = 0; i < geo.uvs.length / 2; i++) {
    const part = partOf([geo.normals[i * 3], geo.normals[i * 3 + 1], geo.normals[i * 3 + 2]])
    const span = parts.get(part) ?? { u: [Infinity, -Infinity], v: [Infinity, -Infinity] }
    const [u, v] = [geo.uvs[i * 2], geo.uvs[i * 2 + 1]]
    span.u = [Math.min(span.u[0], u), Math.max(span.u[1], u)]
    span.v = [Math.min(span.v[0], v), Math.max(span.v[1], v)]
    parts.set(part, span)
  }
  for (const [part, span] of parts) {
    for (const [axis, [low, high]] of Object.entries(span)) {
      assert.ok(Math.abs(low) < 1e-9 && Math.abs(high - 1) < 1e-9,
        `${label}: the ${part} spans ${axis} from ${low} to ${high}, not from 0 to 1`)
    }
  }
}

// The scene's mesh primitives show a surface() texture as it was authored
{
  assertTextureUnmirrored(createSphere({}), 'sphere')
  assertTextureUnmirrored(createBox({}), 'box')
  assertTextureUnmirrored(createPlane({}), 'plane')
  assertTextureUnmirrored(createCylinder({}), 'cylinder')
  assertTextureUnmirrored(createTorus({}), 'torus')
  assertTextureUnmirrored(createCone({}), 'cone')
  assertTextureUnmirrored(createCapsule({}), 'capsule')
  assertTextureUnmirrored(createSphere({ radius: 2, segments: 12 }), 'sphere-params')
  assertTextureUnmirrored(createBox({ size: [2, 0.5, 3] }), 'box-params')
  assertTextureUnmirrored(createCylinder({ radius: 2, height: 4, segments: 8 }), 'cylinder-params')
  assertTextureUnmirrored(createTorus({ radius: 3, tube: 0.2, segments: 8, tubeSegments: 6 }), 'torus-params')
  assertTextureUnmirrored(createCone({ radius: 2, height: 3, segments: 8 }), 'cone-params')
  assertTextureUnmirrored(createCapsule({ radius: 0.5, height: 3, segments: 8, rings: 4 }), 'capsule-params')

  assertTextureUpright(createSphere({}), 'sphere', { flatFaces: false })
  assertTextureUpright(createBox({}), 'box', { flatFaces: true })
  assertTextureUpright(createPlane({}), 'plane', { flatFaces: true })
  assertTextureUpright(createCylinder({}), 'cylinder', { flatFaces: true })
  assertTextureUpright(createCone({}), 'cone', { flatFaces: true })
  assertTextureUpright(createCapsule({}), 'capsule', { flatFaces: false })

  const lyingOrStanding = normal => (normal[1] > 0.5 ? 'top' : normal[1] < -0.5 ? 'bottom' : 'side')
  assertTextureWhole(createSphere({}), 'sphere')
  assertTextureWhole(createBox({}), 'box', normal => `face ${normal.join(' ')}`)
  assertTextureWhole(createPlane({}), 'plane')
  // A cap reaches an edge of the program only where a rim vertex lies on an
  // axis, which the default segment count gives it: a multiple of four.
  assertTextureWhole(createCylinder({}), 'cylinder', lyingOrStanding)
  assertTextureWhole(createTorus({}), 'torus')
  assertTextureWhole(createCapsule({}), 'capsule')

  // Icosphere shares vertices across the u wrap seam, so check all non-seam triangles.
  const ico = createIcosphere({})
  let icoNonSeam = 0
  for (let t = 0; t < ico.indices.length; t += 3) {
    const [a, b, c] = [ico.indices[t], ico.indices[t + 1], ico.indices[t + 2]]
    const us = [ico.uvs[a * 2], ico.uvs[b * 2], ico.uvs[c * 2]]
    if (Math.max(...us) - Math.min(...us) >= 0.5) continue
    const P = i => [ico.positions[i * 3], ico.positions[i * 3 + 1], ico.positions[i * 3 + 2]]
    const N = i => [ico.normals[i * 3], ico.normals[i * 3 + 1], ico.normals[i * 3 + 2]]
    const sub = (x, y) => [x[0] - y[0], x[1] - y[1], x[2] - y[2]]
    const cross = (x, y) => [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]]
    const e1 = sub(P(b), P(a))
    const e2 = sub(P(c), P(a))
    const du1 = ico.uvs[b * 2] - ico.uvs[a * 2]
    const dv1 = ico.uvs[b * 2 + 1] - ico.uvs[a * 2 + 1]
    const du2 = ico.uvs[c * 2] - ico.uvs[a * 2]
    const dv2 = ico.uvs[c * 2 + 1] - ico.uvs[a * 2 + 1]
    const det = du1 * dv2 - du2 * dv1
    if (Math.hypot(...cross(e1, e2)) < 1e-9 || Math.abs(det) < 1e-9) continue
    const uAxis = e1.map((_, k) => (e1[k] * dv2 - e2[k] * dv1) / det)
    const vAxis = e1.map((_, k) => (e2[k] * du1 - e1[k] * du2) / det)
    const normal = [0, 1, 2].map(k => N(a)[k] + N(b)[k] + N(c)[k])
    const out = cross(uAxis, vAxis)
    assert.ok(out[0] * normal[0] + out[1] * normal[1] + out[2] * normal[2] > 0, `icosphere triangle ${t / 3} mirrored`)
    assert.ok(vAxis[1] > 0, `icosphere triangle ${t / 3} upside down`)
    icoNonSeam++
  }
  assert.ok(icoNonSeam > 0, 'icosphere must have non-seam triangles checked')

  // A torus wraps the program around its tube, so only the wall that faces
  // away from the ring's axis is upright; the wall that faces the hole shows
  // it half-turned.
  const walls = textureAxes(createTorus({})).filter(({ normal }) => Math.abs(normal[1]) < 0.5 * Math.hypot(...normal))
  const facesAway = ({ normal, centre }) => normal[0] * centre[0] + normal[2] * centre[2] > 0
  const outer = walls.filter(facesAway)
  const inner = walls.filter(wall => !facesAway(wall))
  assert.ok(outer.length > 0 && inner.length > 0, 'torus: has an outer and an inner wall')
  assert.ok(outer.every(({ vAxis }) => vAxis[1] > 0), 'torus: the wall facing away from the axis shows a texture upright')
  assert.ok(inner.every(({ vAxis }) => vAxis[1] < 0), 'torus: the wall facing the hole shows a texture half-turned')
}

// Non-finite counts and dimensions fall back to finite defaults without empty meshes, NaN buffers, or infinite loops.
{
  // Check NaN cases first so unpatched code fails fast instead of hanging on Infinity loops.
  const nanCases = [
    ['sphere-segments-NaN', () => createSphere({ segments: Number.NaN })],
    ['sphere-radius-NaN', () => createSphere({ radius: Number.NaN })],
    ['sphere-radius-Inf', () => createSphere({ radius: Number.POSITIVE_INFINITY })],
    ['box-size-NaN', () => createBox({ size: [Number.NaN, 1, 1] })],
    ['box-size-Inf', () => createBox({ size: [1, Number.NEGATIVE_INFINITY, 2] })],
    ['box-size-invalid', () => createBox({ size: null })],
    ['plane-width-NaN', () => createPlane({ width: Number.NaN, height: Number.POSITIVE_INFINITY })],
    ['cylinder-segments-NaN', () => createCylinder({ segments: Number.NaN })],
    ['cylinder-dims-NaN', () => createCylinder({ radius: Number.NaN, height: Number.POSITIVE_INFINITY })],
    ['torus-segments-NaN', () => createTorus({ segments: Number.NaN, tubeSegments: Number.NaN })],
    ['torus-dims-NaN', () => createTorus({ radius: Number.NaN, tube: Number.POSITIVE_INFINITY })],
    ['cone-segments-NaN', () => createCone({ segments: Number.NaN })],
    ['cone-dims-NaN', () => createCone({ radius: Number.NaN, height: Number.NEGATIVE_INFINITY })],
    ['capsule-rings-NaN', () => createCapsule({ segments: Number.NaN, rings: Number.NaN })],
    ['capsule-dims-NaN', () => createCapsule({ radius: Number.NaN, height: Number.POSITIVE_INFINITY })],
    ['icosphere-subdivisions-NaN', () => createIcosphere({ subdivisions: Number.NaN })],
    ['icosphere-radius-NaN', () => createIcosphere({ radius: Number.NaN })]
  ]
  for (const [label, build] of nanCases) {
    const geo = build()
    assertGeometry(geo, label)
    assert.ok(geo.indices.length > 0, `${label}: indices must be non-empty`)
  }

  // Verify Infinity / -Infinity counts terminate and produce finite non-empty geometry.
  const infCountCases = [
    ['sphere-segments-Inf', () => createSphere({ segments: Number.POSITIVE_INFINITY })],
    ['sphere-segments-NegInf', () => createSphere({ segments: Number.NEGATIVE_INFINITY })],
    ['cylinder-segments-Inf', () => createCylinder({ segments: Number.POSITIVE_INFINITY })],
    ['torus-segments-Inf', () => createTorus({ segments: Number.POSITIVE_INFINITY, tubeSegments: Number.POSITIVE_INFINITY })],
    ['cone-segments-Inf', () => createCone({ segments: Number.POSITIVE_INFINITY })],
    ['capsule-Inf', () => createCapsule({ segments: Number.POSITIVE_INFINITY, rings: Number.POSITIVE_INFINITY })],
    ['icosphere-subdivisions-Inf', () => createIcosphere({ subdivisions: Number.POSITIVE_INFINITY })],
    ['icosphere-subdivisions-NegInf', () => createIcosphere({ subdivisions: Number.NEGATIVE_INFINITY })]
  ]
  for (const [label, build] of infCountCases) {
    const geo = build()
    assertGeometry(geo, label)
    assert.ok(geo.indices.length > 0, `${label}: indices must be non-empty`)
  }

  // Verify null options normalize to defaults across all primitive builders.
  const nullOptionCases = [
    ['sphere-null', () => createSphere(null)],
    ['box-null', () => createBox(null)],
    ['plane-null', () => createPlane(null)],
    ['cylinder-null', () => createCylinder(null)],
    ['torus-null', () => createTorus(null)],
    ['cone-null', () => createCone(null)],
    ['capsule-null', () => createCapsule(null)],
    ['icosphere-null', () => createIcosphere(null)]
  ]
  for (const [label, build] of nullOptionCases) {
    const geo = build()
    assertGeometry(geo, label)
    assert.ok(geo.indices.length > 0, `${label}: indices must be non-empty`)
  }

  // Verify createTorus emits unit-length normals at large finite scales where
  // nx*nx + ny*ny + nz*nz overflows float64.
  const hugeTorus = createTorus({ radius: 1e200, tube: 1e200, segments: 4, tubeSegments: 4 })
  assert.ok(hugeTorus.normals.length > 0, 'huge-torus: normals must be non-empty')
  for (let i = 0; i < hugeTorus.normals.length; i += 3) {
    const nx = hugeTorus.normals[i]
    const ny = hugeTorus.normals[i + 1]
    const nz = hugeTorus.normals[i + 2]
    assert.ok(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz), 'huge-torus: normals must be finite')
    const mag = Math.hypot(nx, ny, nz)
    assert.ok(Math.abs(mag - 1) < 1e-4, `huge-torus: normal ${i / 3} must be unit-length, got ${mag}`)
  }

  // Verify createTorus preserves analytical normals across extreme radius/tube ratios
  // and overflowing radius+tube sums without Float64 cancellation (GAP-353).
  const refTorus = createTorus({ radius: 1, tube: 0.4, segments: 4, tubeSegments: 4 })
  for (const [label, opts] of [
    ['high-ratio-torus', { radius: 1e16, tube: 0.4, segments: 4, tubeSegments: 4 }],
    ['overflow-sum-torus', { radius: 1.5e308, tube: 1.5e308, segments: 4, tubeSegments: 4 }]
  ]) {
    const geo = createTorus(opts)
    assert.strictEqual(geo.normals.length, refTorus.normals.length, `${label}: matching normal count`)
    for (let i = 0; i < refTorus.normals.length; i++) {
      assert.ok(
        Math.abs(geo.normals[i] - refTorus.normals[i]) < 1e-5,
        `${label}: normal[${i}] = ${geo.normals[i]}, expected ${refTorus.normals[i]}`
      )
    }
  }
  const negTubeTorus = createTorus({ radius: 1e16, tube: -0.4, segments: 4, tubeSegments: 4 })
  for (let i = 0; i < refTorus.normals.length; i++) {
    assert.ok(
      Math.abs(negTubeTorus.normals[i] + refTorus.normals[i]) < 1e-5,
      `neg-tube-torus: normal[${i}] = ${negTubeTorus.normals[i]}, expected ${-refTorus.normals[i]}`
    )
  }

  // Verify createCone rescales large finite (radius, height) so Math.hypot never overflows to zero normals (GAP-353).
  const refCone = createCone({ radius: 1, height: 1, segments: 4 })
  const hugeCone = createCone({ radius: 1.5e308, height: 1.5e308, segments: 4 })
  assert.strictEqual(hugeCone.normals.length, refCone.normals.length, 'huge-cone: matching normal count')
  for (let i = 0; i < refCone.normals.length; i++) {
    assert.ok(
      Math.abs(hugeCone.normals[i] - refCone.normals[i]) < 1e-5,
      `huge-cone: normal[${i}] = ${hugeCone.normals[i]}, expected ${refCone.normals[i]}`
    )
  }
}

console.log('Geometry primitives tests passed')
