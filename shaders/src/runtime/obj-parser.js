/**
 * OBJ File Parser
 *
 * Parses Wavefront OBJ format mesh files into the canonical Geometry shape.
 *
 * Supports:
 * - Vertices (v)
 * - Texture coordinates (vt)
 * - Normals (vn)
 * - Faces (f) with vertex/uv/normal indices
 * - Triangulation of quads and n-gons
 */
import { Geometry } from '../geometry/geometry.js'

const OBJ_FLOAT_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const MAP_FOR_EACH = Map.prototype.forEach

function ownToken(tokens, index) {
    return Object.hasOwn(tokens, index) ? tokens[index] : undefined
}

function parseStrictFiniteFloat(token) {
    if (typeof token !== 'string' || !OBJ_FLOAT_PATTERN.test(token)) return null
    const value = Number(token)
    return Number.isFinite(value) ? value || 0 : null
}

function parseFiniteFloat(token) {
    return parseStrictFiniteFloat(token) ?? 0
}

// Compute face normals from the original coordinates before narrowing for upload.
function finiteCoordinates(values) {
    const coordinates = new Float32Array(values)
    for (let i = 0; i < coordinates.length; i++) {
        if (!Number.isFinite(coordinates[i])) coordinates[i] = 0
    }
    return coordinates
}

/**
 * Parse OBJ file content into geometry.
 *
 * OBJ attributes are indexed per-attribute rather than per-vertex, so faces are
 * expanded to triangle soup while parsing; the returned Geometry carries the
 * identity index buffer over that soup.
 * @param {string} objText - Raw OBJ file content
 * @returns {Geometry}
 */
export function parseOBJ(objText) {
    if (typeof objText !== 'string') {
        throw new TypeError(`parseOBJ: objText must be a string, got ${objText === null ? 'null' : typeof objText}`)
    }
    // Raw data arrays (indexed)
    const rawPositions = []  // vec3[]
    const rawNormals = []    // vec3[]
    const rawUVs = []        // vec2[]

    // Expanded triangle data (de-indexed)
    const positions = []
    const normals = []
    const uvs = []
    const hasExplicitNormal = []
    let needsComputedNormals = false

    const lines = objText.split(/\r\n?|\n/)
    const continued = []

    for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i]
        const commentIdx = rawLine.indexOf('#')
        let line = (commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine).trim()
        // A literal backslash or one inside a comment must not eat the next record.
        const trailingBackslashes = commentIdx < 0 ? line.match(/\\+$/) : null
        if (trailingBackslashes && (trailingBackslashes[0].length % 2 === 1) && i + 1 < lines.length) {
            continued.push(line.slice(0, -1))
            continue
        }
        if (continued.length) {
            continued.push(line)
            line = continued.join(' ').trim()
            continued.length = 0
        }
        if (line.length === 0) continue

        const parts = line.split(/\s+/)
        const cmd = parts[0]

        switch (cmd) {
            case 'v': {
                // Vertex position: v x y z [w]
                const x = parseFiniteFloat(ownToken(parts, 1))
                const y = parseFiniteFloat(ownToken(parts, 2))
                const z = parseFiniteFloat(ownToken(parts, 3))
                rawPositions.push([x, y, z])
                break
            }

            case 'vn': {
                // Vertex normal: vn x y z (normalize to unit length; null if invalid, zero, or non-finite)
                const x = parseStrictFiniteFloat(ownToken(parts, 1))
                const y = parseStrictFiniteFloat(ownToken(parts, 2))
                const z = parseStrictFiniteFloat(ownToken(parts, 3))
                if (x !== null && y !== null && z !== null) {
                    const maxComp = Math.max(Math.abs(x), Math.abs(y), Math.abs(z))
                    if (maxComp > 0) {
                        const sx = x / maxComp
                        const sy = y / maxComp
                        const sz = z / maxComp
                        const len = Math.hypot(sx, sy, sz)
                        if (Number.isFinite(len) && len > 0) {
                            rawNormals.push([sx / len, sy / len, sz / len])
                            break
                        }
                    }
                }
                rawNormals.push(null)
                break
            }

            case 'vt': {
                // Texture coordinate: vt u v [w]
                const u = parseFiniteFloat(ownToken(parts, 1))
                const v = parseFiniteFloat(ownToken(parts, 2))
                rawUVs.push([u, v])
                break
            }

            case 'f': {
                // Face: f v1/vt1/vn1 v2/vt2/vn2 v3/vt3/vn3 ...
                // Can be: f v, f v/vt, f v//vn, f v/vt/vn
                const faceVerts = []

                for (let i = 1; i < parts.length; i++) {
                    const indices = parts[i].split('/')
                    if (indices.length > 3) {
                        faceVerts.push({ vIdx: -1, vtIdx: -1, vnIdx: -1 })
                        continue
                    }

                    // OBJ indices are 1-based when positive, or relative to current count when negative
                    const vIdx = resolveObjIndex(indices[0], rawPositions.length)
                    const vtIdx = resolveObjIndex(ownToken(indices, 1), rawUVs.length)
                    const vnIdx = resolveObjIndex(ownToken(indices, 2), rawNormals.length)

                    faceVerts.push({ vIdx, vtIdx, vnIdx })
                }

                // Triangulate the face (fan triangulation for convex polygons)
                // Reverse winding: OBJ CW to OpenGL CCW
                for (let i = 1; i < faceVerts.length - 1; i++) {
                    const v0 = faceVerts[0]
                    const v1 = faceVerts[i]
                    const v2 = faceVerts[i + 1]

                    addVertex(v0)
                    addVertex(v2)
                    addVertex(v1)
                }
                break
            }
        }
    }

    function resolveObjIndex(token, count) {
        if (!token || !/^-?\d+$/.test(token)) return -1
        const raw = Number(token)
        if (!Number.isSafeInteger(raw) || raw === 0) return -1
        return raw > 0 ? raw - 1 : count + raw
    }

    function addVertex(v) {
        // Position (required)
        if (v.vIdx >= 0 && v.vIdx < rawPositions.length) {
            positions.push(...rawPositions[v.vIdx])
        } else {
            positions.push(0, 0, 0)
        }

        // Normal (optional, computed below when omitted or invalid)
        const explicitNormal = (v.vnIdx >= 0 && v.vnIdx < rawNormals.length) ? rawNormals[v.vnIdx] : null
        if (explicitNormal) {
            normals.push(...explicitNormal)
            hasExplicitNormal.push(true)
        } else {
            // Placeholder - will be replaced by computed face normals
            normals.push(0, 0, 1)
            hasExplicitNormal.push(false)
            needsComputedNormals = true
        }

        // UV (optional)
        if (v.vtIdx >= 0 && v.vtIdx < rawUVs.length) {
            uvs.push(...rawUVs[v.vtIdx])
        } else {
            uvs.push(0, 0)
        }
    }

    const vertexCount = positions.length / 3

    // Fill computed normals for any vertices lacking a valid explicit vn normal
    if (needsComputedNormals && vertexCount > 0) {
        computeFaceNormals(positions, normals, hasExplicitNormal)
    }

    const indices = new Uint32Array(vertexCount)
    for (let i = 0; i < vertexCount; i++) indices[i] = i

    return new Geometry({
        positions: finiteCoordinates(positions),
        normals: new Float32Array(normals),
        uvs: finiteCoordinates(uvs),
        indices
    })
}

/**
 * Compute smooth vertex normals by averaging face normals of adjacent triangles.
 * Vertices sharing the same position get the same averaged normal for smooth shading.
 * @param {number[]} positions - Flat array of xyz positions
 * @param {number[]} normals - Flat array to fill with normals (modified in place)
 */
function computeFaceNormals(positions, normals, hasExplicitNormal = null) {
    const NORMAL_EPSILON = 1e-12
    const vertexCount = positions.length / 3
    const triangleCount = vertexCount / 3

    // Step 1: Compute face normals for each triangle
    const faceNormals = new Float32Array(triangleCount * 3)
    for (let tri = 0; tri < triangleCount; tri++) {
        const i0 = tri * 9       // v0
        const i1 = i0 + 3        // v2 (second vertex in reversed order)
        const i2 = i0 + 6        // v1 (third vertex in reversed order)

        // Get triangle vertices (a=v0, b=v2, c=v1 in reversed order)
        const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2]
        const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2]
        const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2]

        // Edge vectors for CCW winding: (v2-v0) × (v1-v0) = (b-a) × (c-a)
        let e1x = bx - ax, e1y = by - ay, e1z = bz - az
        let e2x = cx - ax, e2y = cy - ay, e2z = cz - az
        if (!Number.isFinite(e1x) || !Number.isFinite(e1y) || !Number.isFinite(e1z) ||
            !Number.isFinite(e2x) || !Number.isFinite(e2y) || !Number.isFinite(e2z)) {
            const cScale = Math.max(
                Math.abs(ax), Math.abs(ay), Math.abs(az),
                Math.abs(bx), Math.abs(by), Math.abs(bz),
                Math.abs(cx), Math.abs(cy), Math.abs(cz)
            )
            if (cScale > 0) {
                e1x = (bx / cScale) - (ax / cScale)
                e1y = (by / cScale) - (ay / cScale)
                e1z = (bz / cScale) - (az / cScale)
                e2x = (cx / cScale) - (ax / cScale)
                e2y = (cy / cScale) - (ay / cScale)
                e2z = (cz / cScale) - (az / cScale)
            }
        }
        const eMax1 = Math.max(Math.abs(e1x), Math.abs(e1y), Math.abs(e1z))
        const eMax2 = Math.max(Math.abs(e2x), Math.abs(e2y), Math.abs(e2z))
        if (eMax1 > 0) { e1x /= eMax1; e1y /= eMax1; e1z /= eMax1 }
        if (eMax2 > 0) { e2x /= eMax2; e2y /= eMax2; e2z /= eMax2 }

        // Cross product: e1 × e2 gives outward normal for CCW
        let nx = e1y * e2z - e1z * e2y
        let ny = e1z * e2x - e1x * e2z
        let nz = e1x * e2y - e1y * e2x

        // Normalize; degenerate faces record zero weight so they do not pollute
        // smooth normals of adjacent valid faces (isolated degenerate vertices
        // still fall back to [0, 0, 1] in Step 3).
        const len = Math.hypot(nx, ny, nz)
        if (Number.isFinite(len) && len > NORMAL_EPSILON) {
            nx /= len
            ny /= len
            nz /= len
        } else {
            nx = 0
            ny = 0
            nz = 0
        }

        faceNormals[tri * 3] = nx
        faceNormals[tri * 3 + 1] = ny
        faceNormals[tri * 3 + 2] = nz
    }

    // Step 2: Build position → accumulated normal map
    // Use a string key for position (rounded to avoid float precision issues;
    // skip * 10000 scaling for large magnitudes where float64 ULP exceeds 1e-4
    // or multiplying would overflow to Infinity)
    const posToNormal = new Map()
    const round = (v) => (!Number.isFinite(v) || Math.abs(v) >= 1e11 ? v : Math.round(v * 10000) / 10000)

    for (let v = 0; v < vertexCount; v++) {
        const px = positions[v * 3]
        const py = positions[v * 3 + 1]
        const pz = positions[v * 3 + 2]
        const key = `${round(px)},${round(py)},${round(pz)}`

        const triIdx = Math.floor(v / 3)
        const fnx = faceNormals[triIdx * 3]
        const fny = faceNormals[triIdx * 3 + 1]
        const fnz = faceNormals[triIdx * 3 + 2]

        if (!MAP_HAS.call(posToNormal, key)) {
            MAP_SET.call(posToNormal, key, { nx: 0, ny: 0, nz: 0, count: 0 })
        }
        const acc = MAP_GET.call(posToNormal, key)
        acc.nx += fnx
        acc.ny += fny
        acc.nz += fnz
        acc.count++
    }

    // Step 3: Normalize accumulated normals
    MAP_FOR_EACH.call(posToNormal, (acc) => {
        const len = Math.hypot(acc.nx, acc.ny, acc.nz)
        if (Number.isFinite(len) && len > NORMAL_EPSILON) {
            acc.nx /= len
            acc.ny /= len
            acc.nz /= len
        } else {
            acc.nx = 0
            acc.ny = 0
            acc.nz = 1
        }
    })

    // Step 4: Assign averaged normals to each vertex lacking a valid explicit normal
    for (let v = 0; v < vertexCount; v++) {
        if (hasExplicitNormal && hasExplicitNormal[v]) continue
        const px = positions[v * 3]
        const py = positions[v * 3 + 1]
        const pz = positions[v * 3 + 2]
        const key = `${round(px)},${round(py)},${round(pz)}`

        const acc = MAP_GET.call(posToNormal, key)
        normals[v * 3] = acc.nx
        normals[v * 3 + 1] = acc.ny
        normals[v * 3 + 2] = acc.nz
    }
}

/**
 * Load and parse OBJ file from URL
 * @param {string} url - URL to OBJ file
 * @returns {Promise<Geometry>}
 */
export async function loadOBJ(url) {
    if (typeof url !== 'string' || !url.trim()) {
        throw new TypeError(`loadOBJ: url must be a non-empty string, got ${url === null ? 'null' : typeof url}`)
    }
    const response = await fetch(url)
    if (!response.ok) {
        throw new Error(`Failed to load OBJ: ${response.status} ${response.statusText}`)
    }
    const text = await response.text()
    return parseOBJ(text)
}
