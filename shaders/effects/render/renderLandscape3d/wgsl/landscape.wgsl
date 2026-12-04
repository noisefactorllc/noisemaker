struct Uniforms {
    resolution: vec2f,
    tileOffset: vec2f,
    fullResolution: vec2f,
    volumeSize: i32,
    threshold: f32,
    zoom: f32,
    panX: f32,
    panY: f32,
    ambient: f32,
    lightDirection: vec3f,
    diffuseIntensity: f32,
    bgColor: vec3f,
    specularIntensity: f32,
    bgAlpha: f32,
    // The content's rotation in radians. The host converts the parameter's degrees.
    rotation: vec3f,
    translation: vec3f,
    // The program camera's view globals (VIEW_GLOBALS).
    viewPosition: vec3f,
    viewTanHalfFov: f32,
    viewOrthoHeight: f32,
    viewMatrix: mat4x4f,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var volumeCache: texture_2d<f32>;
@group(0) @binding(2) var analyticalGeo: texture_2d<f32>;

struct FragmentOutput {
    @location(0) fragColor: vec4f,
    @location(1) geoOut: vec4f,
}

fn lighting(color: vec3f, normal: vec3f, viewDirection: vec3f) -> vec3f {
    var light = vec3f(0.0, 1.0, 0.0);
    if (dot(u.lightDirection, u.lightDirection) > 0.000001) { light = normalize(u.lightDirection); }
    let halfVector = light + viewDirection;
    var specular = 0.0;
    if (dot(halfVector, halfVector) > 0.000001) {
        specular = pow(max(dot(normal, normalize(halfVector)), 0.0), 32.0) * u.specularIntensity;
    }
    return color * (u.ambient + max(dot(normal, light), 0.0) * u.diffuseIntensity) + specular;
}

// Filter voxel-center coordinates explicitly, avoiding unrelated atlas rows.
fn sampleAtlasTexel(atlas: texture_2d<f32>, p: vec3i, material: bool) -> vec4f {
    let coord = vec2i(p.x, p.y + p.z * u.volumeSize);
    let value = textureLoad(atlas, coord, 0);
    if (material) {
        // Geometry defines empty samples. Volume alpha can hold unrelated data.
        let present = select(0.0, 1.0, textureLoad(analyticalGeo, coord, 0).a > 0.0);
        return vec4f(value.rgb * present, present);
    }
    return value;
}

// Preserve constant fields exactly so flat surfaces have zero tangential gradient.
fn interpolateAtlas(a: vec4f, b: vec4f, weight: f32) -> vec4f {
    return pin4(a + pin4(pin4(b - a) * weight));
}

struct AtlasCoords {
    lo: vec3i,
    fraction: vec3f,
}

fn atlasCoords(p: vec3f) -> AtlasCoords {
    let texel = clamp(p - 0.5, vec3f(0.0), vec3f(f32(u.volumeSize - 1)));
    return AtlasCoords(vec3i(floor(texel)), fract(texel));
}

fn sampleAtlasCoords(atlas: texture_2d<f32>, coords: AtlasCoords, material: bool) -> vec4f {
    let lo = coords.lo;
    let hi = min(lo + 1, vec3i(u.volumeSize - 1));
    let f = coords.fraction;
    let c00 = interpolateAtlas(sampleAtlasTexel(atlas, vec3i(lo.x, lo.y, lo.z), material),
                  sampleAtlasTexel(atlas, vec3i(hi.x, lo.y, lo.z), material), f.x);
    let c10 = interpolateAtlas(sampleAtlasTexel(atlas, vec3i(lo.x, hi.y, lo.z), material),
                  sampleAtlasTexel(atlas, vec3i(hi.x, hi.y, lo.z), material), f.x);
    let c01 = interpolateAtlas(sampleAtlasTexel(atlas, vec3i(lo.x, lo.y, hi.z), material),
                  sampleAtlasTexel(atlas, vec3i(hi.x, lo.y, hi.z), material), f.x);
    let c11 = interpolateAtlas(sampleAtlasTexel(atlas, vec3i(lo.x, hi.y, hi.z), material),
                  sampleAtlasTexel(atlas, vec3i(hi.x, hi.y, hi.z), material), f.x);
    let value = interpolateAtlas(interpolateAtlas(c00, c10, f.y), interpolateAtlas(c01, c11, f.y), f.z);
    if (material && value.a > 0.0) { return vec4f(value.rgb / value.a, value.a); }
    return value;
}

fn sampleAtlas(atlas: texture_2d<f32>, p: vec3f, material: bool) -> vec4f {
    return sampleAtlasCoords(atlas, atlasCoords(p), material);
}

fn isSolid(coords: AtlasCoords) -> bool {
    let density = sampleAtlasCoords(analyticalGeo, coords, false).a;
    return density > 0.0 && density >= u.threshold;
}

struct IsoHit {
    distance: f32,
    position: vec3f,
    coords: AtlasCoords,
}

fn traceIsosurface(origin: vec3f, direction: vec3f, start: f32, leave: f32) -> IsoHit {
    var position = pin3(origin + pin3(direction * start));
    var coords = atlasCoords(position);
    if (isSolid(coords)) { return IsoHit(start, position, coords); }
    // Half-voxel steps cover the entire box, including long diagonal rays.
    let stepSize = divRound(0.5, length(direction));
    var previous = start;
    for (var step = 0; step < u.volumeSize * 4; step++) {
        let distance = min(pin(previous + stepSize), leave);
        position = pin3(origin + pin3(direction * distance));
        coords = atlasCoords(position);
        if (isSolid(coords)) {
            var lo = previous;
            var hi = distance;
            for (var refine = 0; refine < 8; refine++) {
                let mid = pin(pin(lo + hi) * 0.5);
                let candidate = pin3(origin + pin3(direction * mid));
                let candidateCoords = atlasCoords(candidate);
                if (isSolid(candidateCoords)) {
                    hi = mid;
                    position = candidate;
                    coords = candidateCoords;
                } else { lo = mid; }
            }
            // Reuse the tested interpolation coordinates for material sampling.
            // Recomputing them from position can round onto the empty boundary.
            return IsoHit(hi, position, coords);
        }
        if (distance >= leave) { break; }
        previous = distance;
    }
    return IsoHit(-1.0, vec3f(0.0), AtlasCoords(vec3i(0), vec3f(0.0)));
}

fn isosurfaceNormal(p: vec3f, fallback: vec3f) -> vec3f {
    let gradient = vec3f(
        sampleAtlas(analyticalGeo, p - vec3f(0.5, 0.0, 0.0), false).a - sampleAtlas(analyticalGeo, p + vec3f(0.5, 0.0, 0.0), false).a,
        sampleAtlas(analyticalGeo, p - vec3f(0.0, 0.5, 0.0), false).a - sampleAtlas(analyticalGeo, p + vec3f(0.0, 0.5, 0.0), false).a,
        sampleAtlas(analyticalGeo, p - vec3f(0.0, 0.0, 0.5), false).a - sampleAtlas(analyticalGeo, p + vec3f(0.0, 0.0, 0.5), false).a);
    if (dot(gradient, gradient) > 1e-12) { return normalize(gradient); }
    return fallback;
}

// A voxel that stops the voxel ray. Cells outside the volume are empty.
fn voxelOccupied(cell: vec3i) -> bool {
    if (any(cell < vec3i(0)) || any(cell >= vec3i(u.volumeSize))) { return false; }
    let density = textureLoad(analyticalGeo, vec2i(cell.x, cell.y + cell.z * u.volumeSize), 0).a;
    return density > 0.0 && density >= u.threshold;
}

// A ray through a voxel edge crosses two boundaries at one distance and enters
// the cell beyond the edge, where two of its faces meet. Rounding decides
// whether the crossings compare equal. Where a neighboring voxel covers one of
// those faces, the rays on either side of the edge show the other one, so the
// cell shows the first face that its neighbors leave exposed. `toward` is the
// ray's step along each axis, and `normal` the face of the first crossed axis
// in y, x, z order.
fn exposedFace(cell: vec3i, crossed: vec3<bool>, toward: vec3i, normal: vec3f) -> vec3f {
    if (i32(crossed.x) + i32(crossed.y) + i32(crossed.z) < 2) { return normal; }
    if (crossed.y && !voxelOccupied(cell - vec3i(0, toward.y, 0))) { return vec3f(0.0, -f32(toward.y), 0.0); }
    if (crossed.x && !voxelOccupied(cell - vec3i(toward.x, 0, 0))) { return vec3f(-f32(toward.x), 0.0, 0.0); }
    if (crossed.z && !voxelOccupied(cell - vec3i(0, 0, toward.z))) { return vec3f(0.0, 0.0, -f32(toward.z)); }
    return normal;
}

// Prevent FMA contraction and algebraic reassociation across backends.
fn pin(x: f32) -> f32 {
    let bound = 1e30 * u.resolution.x;
    return min(max(x, -bound), bound);
}

fn pin3(v: vec3f) -> vec3f {
    let bound = vec3f(1e30 * u.resolution.x);
    return min(max(v, -bound), bound);
}

fn pin4(v: vec4f) -> vec4f {
    let bound = vec4f(1e30 * u.resolution.x);
    return min(max(v, -bound), bound);
}

// Error of the product a * b against its rounded value p (Dekker).
fn productError(a: f32, b: f32, p: f32) -> f32 {
    let sa = pin(4097.0 * a);
    let ah = pin(sa - pin(sa - a));
    let al = a - ah;
    let sb = pin(4097.0 * b);
    let bh = pin(sb - pin(sb - b));
    let bl = b - bh;
    return pin(pin(pin(pin(ah * bh) - p) + pin(ah * bl)) + pin(al * bh)) + pin(al * bl);
}

// Correctly rounded binary32 division, matching across GLSL and WGSL backends.
fn divRound(a: f32, b: f32) -> f32 {
    let q = pin(a / b);
    let p = pin(q * b);
    let r = pin(pin(a - p) - productError(q, b, p));
    return pin(q + pin(r / b));
}

// The sine and cosine of an angle in degrees, from additions and
// multiplications alone, each pinned: the same binary32 bits on every backend,
// where the built-in sin() and cos() can differ by an ulp between shader
// compilers and move an edge-grazing ray across a tie. The angle is reduced by
// whole quarter turns, and Cephes' sinf and cosf polynomials take the rest,
// within [-45, 45] degrees. Returns (sin, cos).
fn sinCosDegrees(degrees: f32) -> vec2f {
    let q = floor(pin(degrees * 0.011111111111111112) + 0.5);
    let x = pin(pin(degrees - pin(q * 90.0)) * 0.017453292519943295);
    let z = pin(x * x);
    var p = pin(pin(-1.9515295891e-4 * z) + 8.3321608736e-3);
    p = pin(pin(p * z) - 1.6666654611e-1);
    let s = pin(pin(p * pin(z * x)) + x);
    p = pin(pin(2.443315711809948e-5 * z) - 1.388731625493765e-3);
    p = pin(pin(p * z) + 4.166664568298827e-2);
    let c = pin(pin(pin(p * pin(z * z)) - pin(0.5 * z)) + 1.0);
    let quarter = i32(q) - 4 * i32(floor(q * 0.25));
    if (quarter == 1) { return vec2f(c, -s); }
    if (quarter == 2) { return vec2f(-s, -c); }
    if (quarter == 3) { return vec2f(-c, s); }
    return vec2f(s, c);
}

// The content's rotation about X, then Y, then Z (R = Rz * Ry * Rx). One pinned
// multiply turns each radian component back into degrees for sinCosDegrees.
fn forwardRotation(input: vec3f) -> vec3f {
    let ax = sinCosDegrees(pin(u.rotation.x * 57.29577951308232));
    let ay = sinCosDegrees(pin(u.rotation.y * 57.29577951308232));
    let az = sinCosDegrees(pin(u.rotation.z * 57.29577951308232));
    let s = vec3f(ax.x, ay.x, az.x);
    let c = vec3f(ax.y, ay.y, az.y);
    var p = pin3(vec3f(input.x, pin(input.y * c.x) - pin(input.z * s.x), pin(input.y * s.x) + pin(input.z * c.x)));
    p = pin3(vec3f(pin(p.x * c.y) + pin(p.z * s.y), p.y, pin(p.z * c.y) - pin(p.x * s.y)));
    return pin3(vec3f(pin(p.x * c.z) - pin(p.y * s.z), pin(p.x * s.z) + pin(p.y * c.z), p.z));
}

fn inverseRotation(input: vec3f) -> vec3f {
    let ax = sinCosDegrees(pin(u.rotation.x * 57.29577951308232));
    let ay = sinCosDegrees(pin(u.rotation.y * 57.29577951308232));
    let az = sinCosDegrees(pin(u.rotation.z * 57.29577951308232));
    let s = vec3f(ax.x, ay.x, az.x);
    let c = vec3f(ax.y, ay.y, az.y);
    var p = pin3(vec3f(pin(input.x * c.z) + pin(input.y * s.z), pin(input.y * c.z) - pin(input.x * s.z), input.z));
    p = pin3(vec3f(pin(p.x * c.y) - pin(p.z * s.y), p.y, pin(p.x * s.y) + pin(p.z * c.y)));
    return pin3(vec3f(p.x, pin(p.y * c.x) + pin(p.z * s.x), pin(p.z * c.x) - pin(p.y * s.x)));
}

// A view-space vector in world space: the transpose of the view matrix's rotation.
fn viewToWorld(v: vec3f) -> vec3f {
    let m = u.viewMatrix;
    return pin3(vec3f(
        pin(pin(m[0][0] * v.x) + pin(m[0][1] * v.y)) + pin(m[0][2] * v.z),
        pin(pin(m[1][0] * v.x) + pin(m[1][1] * v.y)) + pin(m[1][2] * v.z),
        pin(pin(m[2][0] * v.x) + pin(m[2][1] * v.y)) + pin(m[2][2] * v.z)));
}

// Rays start at a view depth of 0.0025 world units and have no far plane. The
// ray parameter counts the content's units, 40 to the world unit, so the start
// is 0.1, as in 1.x.
const RAY_START: f32 = 0.1;

// The landscape on the program camera (the view globals). The content's
// [-40, 40] units are the world cube [-1, 1]^3, with atlas x as X, the row
// within a slice as Y and the slice index as Z. The content is rotated about
// its centre, then translated. The ray parameter is the view depth in the
// content's units, forty times the depth in world units, in both projections.
fn renderView(uv: vec2f) -> FragmentOutput {
    var out: FragmentOutput;
    out.fragColor = vec4f(u.bgColor * u.bgAlpha, u.bgAlpha);
    out.geoOut = vec4f(0.5, 0.5, 1.0, 1.0);
    let size = f32(u.volumeSize);
    let scale = max(u.zoom, 0.0001);
    let framed = vec2f(divRound(pin(uv.x + u.panX), scale), divRound(pin(uv.y + u.panY), scale));
    var viewRay = vec3f(0.0, 0.0, -1.0);
    var worldOrigin = pin3(u.viewPosition + viewToWorld(vec3f(pin(framed.x * u.viewOrthoHeight), pin(framed.y * u.viewOrthoHeight), 0.0)));
    // VIEW_MODE is a module constant; the compiler removes the inactive path.
    if (VIEW_MODE == 2) {
        viewRay = vec3f(pin(framed.x * pin(2.0 * u.viewTanHalfFov)), pin(framed.y * pin(2.0 * u.viewTanHalfFov)), -1.0);
        worldOrigin = u.viewPosition;
    }
    let worldRay = viewToWorld(viewRay);
    let origin = pin3(pin3(pin3(inverseRotation(pin3(worldOrigin - u.translation)) * 0.5) + 0.5) * size);
    let objectRay = inverseRotation(worldRay);
    let direction = pin3(objectRay * (size / 80.0));
    // The same direction in cells per world unit of view depth. A component
    // under 1e-8 of those is parallel to its axis.
    let worldDirection = pin3(objectRay * (0.5 * size));
    var nearT = vec3f(-1e30);
    var farT = vec3f(1e30);
    var delta = vec3f(1e30);
    var stepDir = vec3i(0);
    for (var axis = 0; axis < 3; axis++) {
        if (abs(worldDirection[axis]) < 1e-8) {
            if (origin[axis] < 0.0 || origin[axis] >= size) { return out; }
        } else {
            let a = divRound(-origin[axis], direction[axis]);
            let b = divRound(pin(size - origin[axis]), direction[axis]);
            nearT[axis] = min(a, b);
            farT[axis] = max(a, b);
            delta[axis] = divRound(1.0, abs(direction[axis]));
            stepDir[axis] = select(-1, 1, direction[axis] > 0.0);
        }
    }
    let enter = max(max(nearT.x, nearT.y), nearT.z);
    let leave = min(min(farT.x, farT.y), farT.z);
    var distance = max(enter, RAY_START);
    if (distance >= leave) { return out; }
    var cell = clamp(vec3i(floor(pin3(pin3(origin + pin3(direction * distance)) + vec3f(stepDir) * 0.0001))), vec3i(0), vec3i(u.volumeSize - 1));
    var nextT = vec3f(1e30);
    for (var axis = 0; axis < 3; axis++) {
        if (stepDir[axis] != 0) {
            let boundary = f32(cell[axis]) + select(0.0, 1.0, stepDir[axis] > 0);
            nextT[axis] = divRound(pin(boundary - origin[axis]), direction[axis]);
        }
    }
    let viewDirection = normalize(-worldRay);
    var normal = normalize(-direction);
    if (enter >= RAY_START) {
        normal = vec3f(0.0);
        if (nearT.y >= nearT.x && nearT.y >= nearT.z) { normal.y = -f32(stepDir.y); }
        else if (nearT.x >= nearT.z) { normal.x = -f32(stepDir.x); }
        else { normal.z = -f32(stepDir.z); }
    }
    // FILTERING is a module constant; the compiler removes the inactive path.
    if (FILTERING == 0) {
        let hit = traceIsosurface(origin, direction, distance, leave);
        if (hit.distance < 0.0) { return out; }
        let p = hit.position;
        if (hit.distance > distance) { normal = isosurfaceNormal(p, normal); }
        let worldNormal = forwardRotation(normal);
        out.fragColor = vec4f(lighting(sampleAtlasCoords(volumeCache, hit.coords, true).rgb, worldNormal, viewDirection), 1.0);
        out.geoOut = vec4f(worldNormal * 0.5 + 0.5, clamp(hit.distance / 320.0, 0.0, 1.0));
        return out;
    }
    var crossed = vec3<bool>(false);
    for (var step = 0; step < u.volumeSize * 3; step++) {
        if (any(cell < vec3i(0)) || any(cell >= vec3i(u.volumeSize)) || distance >= leave) { break; }
        let atlas = vec2i(cell.x, cell.y + cell.z * u.volumeSize);
        let density = textureLoad(analyticalGeo, atlas, 0).a;
        if (density > 0.0 && density >= u.threshold) {
            let worldNormal = forwardRotation(exposedFace(cell, crossed, stepDir, normal));
            out.fragColor = vec4f(lighting(textureLoad(volumeCache, atlas, 0).rgb, worldNormal, viewDirection), 1.0);
            out.geoOut = vec4f(worldNormal * 0.5 + 0.5, clamp(distance / 320.0, 0.0, 1.0));
            return out;
        }
        distance = min(min(nextT.x, nextT.y), nextT.z);
        // Advance every tied axis so edge-only contacts cannot create stray voxels.
        crossed = nextT <= vec3f(distance);
        normal = vec3f(0.0);
        if (crossed.y) { normal.y = -f32(stepDir.y); }
        else if (crossed.x) { normal.x = -f32(stepDir.x); }
        else { normal.z = -f32(stepDir.z); }
        cell += select(vec3i(0), vec3i(1), crossed) * stepDir;
        nextT = pin3(nextT + select(vec3f(0.0), vec3f(1.0), crossed) * delta);
    }
    return out;
}

@fragment
fn main(@builtin(position) position: vec4f) -> FragmentOutput {
    let fullRes = select(u.resolution, u.fullResolution, u.fullResolution.x > 0.0);
    // The fragment over the full output height, from the full image's centre,
    // with the tile offset: aspect-correct, and correct in a tiled export.
    let uv = vec2f(divRound(pin(pin(position.x + u.tileOffset.x) - pin(fullRes.x * 0.5)), fullRes.y),
                   divRound(pin(pin(position.y + u.tileOffset.y) - pin(fullRes.y * 0.5)), fullRes.y));
    return renderView(uv);
}
