import assert from 'assert'
import { Geometry } from '../src/geometry/geometry.js'
import { marchingCubes } from '../src/geometry/procedural.js'

// Marching cubes with a sphere field (CPU fallback)
{
  const resolution = 16
  const field = new Float32Array(resolution * resolution * resolution)

  // Fill with signed distance to a sphere of radius 0.4 centered at origin (in normalized coords)
  for (let z = 0; z < resolution; z++) {
    for (let y = 0; y < resolution; y++) {
      for (let x = 0; x < resolution; x++) {
        const nx = x / (resolution - 1) - 0.5
        const ny = y / (resolution - 1) - 0.5
        const nz = z / (resolution - 1) - 0.5
        const dist = Math.sqrt(nx*nx + ny*ny + nz*nz)
        field[z * resolution * resolution + y * resolution + x] = dist
      }
    }
  }

  const geo = marchingCubes(field, resolution, resolution, resolution, 0.4)
  assert.ok(geo instanceof Geometry, 'returns Geometry')
  assert.ok(geo.positions.length > 0, 'has vertices')
  assert.ok(geo.indices.length > 0, 'has indices')
  assert.ok(geo.normals.length > 0, 'has normals')
  assert.strictEqual(geo.positions.length, geo.normals.length, 'positions/normals match')

  // Sphere should produce roughly spherical output
  for (let i = 0; i < geo.positions.length; i += 3) {
    const dx = geo.positions[i]
    const dy = geo.positions[i+1]
    const dz = geo.positions[i+2]
    const dist = Math.sqrt(dx*dx + dy*dy + dz*dz)
    assert.ok(dist < 0.6, `vertex within expected bounds: ${dist}`)
    assert.ok(dist > 0.2, `vertex outside expected inner bound: ${dist}`)
  }
}

// Triangle winding must agree with the vertex normals, exactly as it does for
// every primitive in primitives.js.
//
// The mesh G-buffer pass draws with frontFace(CCW) and cullFace(BACK), so a
// triangle whose geometric normal (edge1 x edge2) opposes its vertex normals
// has its exterior culled and the surface renders inside-out or not at all.
// marchingCubes computes its vertex normals from +gradient of the field, which
// points from "inside" (value < threshold) to outside, so both the winding and
// the normals must face away from the enclosed volume.
{
  const resolution = 16
  const field = new Float32Array(resolution * resolution * resolution)
  for (let z = 0; z < resolution; z++) {
    for (let y = 0; y < resolution; y++) {
      for (let x = 0; x < resolution; x++) {
        const nx = x / (resolution - 1) - 0.5
        const ny = y / (resolution - 1) - 0.5
        const nz = z / (resolution - 1) - 0.5
        field[z * resolution * resolution + y * resolution + x] = Math.sqrt(nx*nx + ny*ny + nz*nz)
      }
    }
  }

  const geo = marchingCubes(field, resolution, resolution, resolution, 0.4)
  const P = geo.positions
  const N = geo.normals
  const I = geo.indices

  let checked = 0
  let againstNormals = 0
  let againstOutward = 0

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
    if (gLen < 1e-12) continue

    checked++

    const vn = [0, 1, 2].map(k => (N[i0 * 3 + k] + N[i1 * 3 + k] + N[i2 * 3 + k]) / 3)
    if ((g[0] * vn[0] + g[1] * vn[1] + g[2] * vn[2]) / gLen <= 0) againstNormals++

    // The field is a distance to the origin, so "away from the volume" is
    // simply the direction of the triangle centroid.
    const c = [0, 1, 2].map(k => (p0[k] + p1[k] + p2[k]) / 3)
    if ((g[0] * c[0] + g[1] * c[1] + g[2] * c[2]) / gLen <= 0) againstOutward++
  }

  assert.ok(checked > 0, 'marching cubes has non-degenerate triangles')
  assert.strictEqual(againstNormals, 0,
    `${againstNormals}/${checked} marching cubes triangles wound against their own normals`)
  assert.strictEqual(againstOutward, 0,
    `${againstOutward}/${checked} marching cubes triangles wound into the volume (front faces would be culled)`)
}

// Empty field (all values above threshold) -> empty geometry
{
  const field = new Float32Array(8 * 8 * 8).fill(1.0)
  const geo = marchingCubes(field, 8, 8, 8, 0.5)
  assert.strictEqual(geo.positions.length, 0, 'empty field -> no geometry')
}

// Physical-space gradients stay exact at grid boundaries and across non-cubic
// resolutions on an exact linear plane f(x, y, z) = x + y + z.
{
  const expected = 1 / Math.sqrt(3)
  for (const [xr, yr, zr] of [[8, 8, 8], [32, 8, 8], [8, 24, 12]]) {
    const field = new Float32Array(xr * yr * zr)
    for (let z = 0; z < zr; z++) {
      for (let y = 0; y < yr; y++) {
        for (let x = 0; x < xr; x++) {
          field[z * xr * yr + y * xr + x] =
            (x / (xr - 1) - 0.5) + (y / (yr - 1) - 0.5) + (z / (zr - 1) - 0.5)
        }
      }
    }
    const geo = marchingCubes(field, xr, yr, zr, 0.0)
    assert.ok(geo.vertexCount > 0, `plane ${xr}x${yr}x${zr} emits vertices`)
    for (let i = 0; i < geo.vertexCount; i++) {
      const nx = geo.normals[i * 3]
      const ny = geo.normals[i * 3 + 1]
      const nz = geo.normals[i * 3 + 2]
      const len = Math.hypot(nx, ny, nz)
      assert.ok(Math.abs(len - 1) < 1e-5, `plane ${xr}x${yr}x${zr} v${i}: unit normal length ${len}`)
      const dot = (nx + ny + nz) * expected
      assert.ok(dot > 1 - 1e-5,
        `plane ${xr}x${yr}x${zr} v${i}: expected [${expected.toFixed(4)}], got [${nx.toFixed(4)}, ${ny.toFixed(4)}, ${nz.toFixed(4)}]`)
    }
  }
}

// Zero-gradient vertices fall back to a finite unit normal (triangle geometric
// normal or +Y on degenerate triangles) instead of [0, 0, 0].
{
  const field = new Float32Array(5 * 5 * 5)
  for (let z = 0; z < 5; z++) {
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 5; x++) {
        field[z * 25 + y * 5 + x] = ((x + y + z) % 2 === 0) ? -1 : 1
      }
    }
  }
  const geo = marchingCubes(field, 5, 5, 5, 0.0)
  assert.ok(geo.vertexCount > 0, 'checkerboard field emits vertices')
  for (let i = 0; i < geo.vertexCount; i++) {
    const nx = geo.normals[i * 3]
    const ny = geo.normals[i * 3 + 1]
    const nz = geo.normals[i * 3 + 2]
    assert.ok(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz),
      `checkerboard v${i}: finite normal`)
    const len = Math.hypot(nx, ny, nz)
    assert.ok(Math.abs(len - 1) < 1e-5, `checkerboard v${i}: unit normal length ${len}`)
  }
}

// Validation of field buffer, dimensions, threshold, and non-finite scalar values (GAP-254)
{
  const validField = new Float32Array(8).fill(1)
  assert.throws(() => marchingCubes(null, 2, 2, 2, 0), TypeError, 'null field rejected')
  assert.throws(() => marchingCubes(undefined, 2, 2, 2, 0), TypeError, 'undefined field rejected')
  assert.throws(() => marchingCubes(new Float32Array([-1]), 2, 2, 2, 0), RangeError, 'truncated field rejected')

  for (const badRes of [0, 1, -2, 2.5, NaN, Infinity, -Infinity, Symbol('x'), Object.create(null), { toString() { throw new Error('boom') } }]) {
    assert.throws(() => marchingCubes(validField, badRes, 2, 2, 0), RangeError, 'xRes rejected with RangeError')
    assert.throws(() => marchingCubes(validField, 2, badRes, 2, 0), RangeError, 'yRes rejected with RangeError')
    assert.throws(() => marchingCubes(validField, 2, 2, badRes, 0), RangeError, 'zRes rejected with RangeError')
  }
  for (const badThreshold of [NaN, Infinity, -Infinity, '0', null, Symbol('t'), Object.create(null), { toString() { throw new Error('boom') } }]) {
    assert.throws(() => marchingCubes(validField, 2, 2, 2, badThreshold), RangeError, 'threshold rejected with RangeError')
  }

  // Non-finite scalar values (-Infinity beside +Infinity) must never emit NaN/Infinity positions or normals
  const infField = new Float32Array(8).fill(Infinity)
  infField[0] = -Infinity
  const geoInf = marchingCubes(infField, 2, 2, 2, 0)
  assert.ok(geoInf.vertexCount > 0, 'infinite field emits geometry')
  for (let i = 0; i < geoInf.positions.length; i++) {
    assert.ok(Number.isFinite(geoInf.positions[i]), `geoInf.positions[${i}] must be finite`)
  }
  for (let i = 0; i < geoInf.normals.length; i++) {
    assert.ok(Number.isFinite(geoInf.normals[i]), `geoInf.normals[${i}] must be finite`)
  }
  for (let i = 0; i < geoInf.vertexCount; i++) {
    const len = Math.hypot(geoInf.normals[i * 3], geoInf.normals[i * 3 + 1], geoInf.normals[i * 3 + 2])
    assert.ok(Math.abs(len - 1) < 1e-5, `geoInf normal ${i} must be unit length, got ${len}`)
  }

  // Mixed NaN and finite scalar values must also produce strictly finite output
  const nanField = new Float32Array([-1, 1, NaN, 1, 1, 1, 1, 1])
  const geoNan = marchingCubes(nanField, 2, 2, 2, 0)
  for (let i = 0; i < geoNan.positions.length; i++) {
    assert.ok(Number.isFinite(geoNan.positions[i]), `geoNan.positions[${i}] must be finite`)
  }
  for (let i = 0; i < geoNan.normals.length; i++) {
    assert.ok(Number.isFinite(geoNan.normals[i]), `geoNan.normals[${i}] must be finite`)
  }
}

console.log('Procedural geometry tests passed')
