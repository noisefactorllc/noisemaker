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
    rotateX: f32,
    rotateY: f32,
    rotateZ: f32,
    viewScale: f32,
    posX: f32,
    posY: f32,
    posZ: f32,
    fieldOfView: f32,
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
    if (dot(u.lightDirection, u.lightDirection) > bitcast<f32>(0x358637bdu)) { light = normalize(u.lightDirection); }
    let halfVector = light + viewDirection;
    var specular = 0.0;
    if (dot(halfVector, halfVector) > bitcast<f32>(0x358637bdu)) {
        specular = pow(max(dot(normal, normalize(halfVector)), 0.0), 32.0) * u.specularIntensity;
    }
    return color * (u.ambient + max(dot(normal, light), 0.0) * u.diffuseIntensity) + specular;
}

// Prevent FMA contraction and algebraic reassociation across backends.
fn pin(x: f32) -> f32 {
    let bound = bitcast<f32>(0x7149f2cau) * u.resolution.x;
    return min(max(x, -bound), bound);
}

fn pin3(v: vec3f) -> vec3f {
    let bound = vec3f(bitcast<f32>(0x7149f2cau) * u.resolution.x);
    return min(max(v, -bound), bound);
}

fn pin4(v: vec4f) -> vec4f {
    let bound = vec4f(bitcast<f32>(0x7149f2cau) * u.resolution.x);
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

// Multiply-only deterministic division. Hardware division precision is
// implementation defined on some stacks, so the isosurface path divides only
// through this helper: a bit-seeded reciprocal refined by pinned Newton steps,
// then a Dekker residual correction. Only +, -, * and min/max reach the result.
fn recipRound(b: f32) -> f32 {
    let bits = bitcast<u32>(b);
    var r = bitcast<f32>(0x7ef00000u - bits);
    for (var i = 0; i < 6; i++) {
        let t = pin(2.0 - pin(b * r));
        r = pin(r * t);
    }
    return r;
}

fn divRoundDet(a: f32, b: f32) -> f32 {
    let r = recipRound(b);
    let q = pin(a * r);
    let p = pin(q * b);
    let residual = pin(pin(a - p) - productError(q, b, p));
    return pin(q + pin(residual * r));
}

// Correctly rounded binary32 square root. The bit estimate halves the exponent
// field; Newton steps whose divisions are deterministic converge the same
// way on every backend, so no hardware sqrt or rsqrt reaches the output.
fn sqrtRound(x: f32) -> f32 {
    let bits = bitcast<u32>(x);
    var y = bitcast<f32>((bits >> 1u) + 0x1fc00000u);
    for (var i = 0; i < 6; i++) {
        let q = divRoundDet(x, y);
        y = pin((y + q) * 0.5);
    }
    return y;
}

fn dotPinned(a: vec3f, b: vec3f) -> f32 {
    return pin(pin(pin(a.x * b.x) + pin(a.y * b.y)) + pin(a.z * b.z));
}

fn lengthRound(v: vec3f) -> f32 {
    return sqrtRound(dotPinned(v, v));
}

fn normalizeRound(v: vec3f) -> vec3f {
    let vlen = lengthRound(v);
    return vec3f(divRoundDet(v.x, vlen), divRoundDet(v.y, vlen), divRoundDet(v.z, vlen));
}

// Deterministic sin and cos: pi/2 reduction whose k * C1 product is exact for
// the largest angle the uniforms allow, then a Cephes single-precision
// polynomial evaluated with pinned operations. Hardware trigonometry is
// implementation defined and differs between the backends by one ulp.
fn sinPoly(r: f32, r2: f32) -> f32 {
    let p = pin(-bitcast<f32>(0x39500d01u) + pin(r2 * bitcast<f32>(0x3638ef33u)));
    let q = pin(bitcast<f32>(0x3c088885u) + pin(r2 * p));
    let w = pin(-bitcast<f32>(0x3e2aaaabu) + pin(r2 * q));
    return pin(r + pin(pin(r2 * r) * w));
}

fn cosPoly(r2: f32) -> f32 {
    let p = pin(bitcast<f32>(0x37cc996au) + pin(r2 * -bitcast<f32>(0x34941b57u)));
    let q = pin(-bitcast<f32>(0x3ab609a5u) + pin(r2 * p));
    let w = pin(bitcast<f32>(0x3d2aaaabu) + pin(r2 * q));
    return pin(1.0 + pin(pin(r2 * -0.5) + pin(r2 * pin(r2 * w))));
}

fn sinRound(x: f32) -> f32 {
    let k = pin(floor(pin(x * bitcast<f32>(0x3f22f983u)) + 0.5));
    let t = pin(x - pin(k * bitcast<f32>(0x3fc90fd8u)));
    let r = pin(t - pin(k * bitcast<f32>(0x34a8885au)));
    let rlo = pin(pin(t - r) - pin(k * bitcast<f32>(0x34a8885au)));
    let r2 = pin(r * r);
    let s = pin(sinPoly(r, r2) + rlo);
    let c = cosPoly(r2);
    let q = k - 4.0 * floor(k * 0.25);
    if (q == 0.0) { return s; }
    if (q == 1.0) { return c; }
    if (q == 2.0) { return -s; }
    return -c;
}

fn cosRound(x: f32) -> f32 {
    let k = pin(floor(pin(x * bitcast<f32>(0x3f22f983u)) + 0.5));
    let t = pin(x - pin(k * bitcast<f32>(0x3fc90fd8u)));
    let r = pin(t - pin(k * bitcast<f32>(0x34a8885au)));
    let r2 = pin(r * r);
    let s = sinPoly(r, r2);
    let c = cosPoly(r2);
    let q = k - 4.0 * floor(k * 0.25);
    if (q == 0.0) { return c; }
    if (q == 1.0) { return -s; }
    if (q == 2.0) { return -c; }
    return s;
}

fn tanRound(x: f32) -> f32 {
    return divRoundDet(sinRound(x), cosRound(x));
}

// The pinned twin of lighting() for the isosurface path.
fn lightingRound(color: vec3f, normal: vec3f, viewDirection: vec3f) -> vec3f {
    var light = vec3f(0.0, 1.0, 0.0);
    if (dotPinned(u.lightDirection, u.lightDirection) > bitcast<f32>(0x358637bdu)) { light = normalizeRound(u.lightDirection); }
    let halfVector = pin3(light + viewDirection);
    var specular = 0.0;
    if (dotPinned(halfVector, halfVector) > bitcast<f32>(0x358637bdu)) {
        let x = pin(max(dotPinned(normal, normalizeRound(halfVector)), 0.0));
        let x2 = pin(x * x);
        let x4 = pin(x2 * x2);
        let x8 = pin(x4 * x4);
        let x16 = pin(x8 * x8);
        specular = pin(pin(x16 * x16) * u.specularIntensity);
    }
    let diffuseTerm = pin(u.ambient + pin(max(dotPinned(normal, light), 0.0) * u.diffuseIntensity));
    return pin3(pin3(color * vec3f(diffuseTerm)) + vec3f(specular));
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
    return pin4(a + pin4((b - a) * weight));
}

struct AtlasCoords {
    lo: vec3i,
    fraction: vec3f,
}

fn atlasCoords(p: vec3f) -> AtlasCoords {
    let texel = clamp(p - 0.5, vec3f(0.0), vec3f(f32(u.volumeSize - 1)));
    // Explicit pinned subtraction: the fract intrinsic's lowering is not
    // contractual across compiler stacks.
    return AtlasCoords(vec3i(floor(texel)), pin3(texel - floor(texel)));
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
    if (material && value.a > 0.0) { return vec4f(divRoundDet(value.r, value.a), divRoundDet(value.g, value.a), divRoundDet(value.b, value.a), value.a); }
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
    let stepSize = divRoundDet(0.5, lengthRound(direction));
    var previous = start;
    for (var step = 0; step < u.volumeSize * 4; step++) {
        let distance = min(pin(previous + stepSize), leave);
        position = pin3(origin + pin3(direction * distance));
        coords = atlasCoords(position);
        if (isSolid(coords)) {
            var lo = previous;
            var hi = distance;
            for (var refine = 0; refine < 8; refine++) {
                let mid = pin((lo + hi) * 0.5);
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
        pin(sampleAtlas(analyticalGeo, p - vec3f(0.5, 0.0, 0.0), false).a - sampleAtlas(analyticalGeo, p + vec3f(0.5, 0.0, 0.0), false).a),
        pin(sampleAtlas(analyticalGeo, p - vec3f(0.0, 0.5, 0.0), false).a - sampleAtlas(analyticalGeo, p + vec3f(0.0, 0.5, 0.0), false).a),
        pin(sampleAtlas(analyticalGeo, p - vec3f(0.0, 0.0, 0.5), false).a - sampleAtlas(analyticalGeo, p + vec3f(0.0, 0.0, 0.5), false).a));
    if (dotPinned(gradient, gradient) > bitcast<f32>(0x2b8cbcccu)) { return normalizeRound(gradient); }
    return fallback;
}

// Inverse of the billboard renderer's X -> Y -> Z rotation.
fn inverseRotation(input: vec3f) -> vec3f {
    let c = cos(vec3f(u.rotateX, u.rotateY, u.rotateZ));
    let s = sin(vec3f(u.rotateX, u.rotateY, u.rotateZ));
    var p = vec3f(input.x * c.z + input.y * s.z, -input.x * s.z + input.y * c.z, input.z);
    p = vec3f(p.x * c.y - p.z * s.y, p.y, p.x * s.y + p.z * c.y);
    return vec3f(p.x, p.y * c.x + p.z * s.x, -p.y * s.x + p.z * c.x);
}

fn forwardRotation(input: vec3f) -> vec3f {
    let c = cos(vec3f(u.rotateX, u.rotateY, u.rotateZ));
    let s = sin(vec3f(u.rotateX, u.rotateY, u.rotateZ));
    var p = vec3f(input.x, input.y * c.x - input.z * s.x, input.y * s.x + input.z * c.x);
    p = vec3f(p.x * c.y + p.z * s.y, p.y, -p.x * s.y + p.z * c.y);
    return vec3f(p.x * c.z - p.y * s.z, p.x * s.z + p.y * c.z, p.z);
}

// Pinned twins of the rotations for the isosurface path: deterministic
// trigonometry and no FMA contraction, so both backends round identically.
fn inverseRotationRound(src: vec3f) -> vec3f {
    let c = vec3f(cosRound(u.rotateX), cosRound(u.rotateY), cosRound(u.rotateZ));
    let s = vec3f(sinRound(u.rotateX), sinRound(u.rotateY), sinRound(u.rotateZ));
    var p = vec3f(pin(pin(src.x * c.z) + pin(src.y * s.z)), pin(pin(-src.x * s.z) + pin(src.y * c.z)), src.z);
    p = vec3f(pin(pin(p.x * c.y) - pin(p.z * s.y)), p.y, pin(pin(p.x * s.y) + pin(p.z * c.y)));
    return vec3f(p.x, pin(pin(p.y * c.x) + pin(p.z * s.x)), pin(pin(-p.y * s.x) + pin(p.z * c.x)));
}

fn forwardRotationRound(src: vec3f) -> vec3f {
    let c = vec3f(cosRound(u.rotateX), cosRound(u.rotateY), cosRound(u.rotateZ));
    let s = vec3f(sinRound(u.rotateX), sinRound(u.rotateY), sinRound(u.rotateZ));
    var p = vec3f(src.x, pin(pin(src.y * c.x) - pin(src.z * s.x)), pin(pin(src.y * s.x) + pin(src.z * c.x)));
    p = vec3f(pin(pin(p.x * c.y) + pin(p.z * s.y)), p.y, pin(pin(-p.x * s.y) + pin(p.z * c.y)));
    return vec3f(pin(pin(p.x * c.z) - pin(p.y * s.z)), pin(pin(p.x * s.z) + pin(p.y * c.z)), p.z);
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

fn renderPerspective(uv: vec2f, fragCoord: vec2f, fullRes: vec2f) -> FragmentOutput {
    var out: FragmentOutput;
    out.fragColor = vec4f(u.bgColor * u.bgAlpha, u.bgAlpha);
    out.geoOut = vec4f(0.5, 0.5, 1.0, 1.0);
    let size = f32(u.volumeSize);
    let focalLength = 1.0 / tan(clamp(u.fieldOfView, 10.0, 150.0) * bitcast<f32>(0x3c0efa35u));
    // The volume spans [-40,40]. Position follows rotation; camera Z is 80.
    let origin = (inverseRotation(vec3f(-u.posX, -u.posY, 80.0 - u.posZ)) / 80.0 + 0.5) * size;
    let framedUv = (uv + vec2f(u.panX, u.panY)) / max(u.zoom, bitcast<f32>(0x3a83126fu));
    let cameraRay = vec3f(framedUv * 2.0 / (focalLength * max(u.viewScale, bitcast<f32>(0x3a83126fu))), -1.0);
    let direction = inverseRotation(cameraRay) * (size / 80.0);
    var nearT = vec3f(-bitcast<f32>(0x7149f2cau));
    var farT = vec3f(bitcast<f32>(0x7149f2cau));
    var delta = vec3f(bitcast<f32>(0x7149f2cau));
    var stepDir = vec3i(0);
    for (var axis = 0; axis < 3; axis++) {
        if (abs(direction[axis]) < bitcast<f32>(0x322bcc77u)) {
            if (origin[axis] < 0.0 || origin[axis] >= size) { return out; }
        } else {
            let a = -origin[axis] / direction[axis];
            let b = (size - origin[axis]) / direction[axis];
            nearT[axis] = min(a, b);
            farT[axis] = max(a, b);
            delta[axis] = 1.0 / abs(direction[axis]);
            stepDir[axis] = select(-1, 1, direction[axis] > 0.0);
        }
    }
    let enter = max(max(nearT.x, nearT.y), nearT.z);
    let leave = min(min(farT.x, farT.y), farT.z);
    var distance = max(enter, bitcast<f32>(0x3dcccccdu));
    if (distance >= leave) { return out; }
    var cell = clamp(vec3i(floor(origin + direction * distance + vec3f(stepDir) * bitcast<f32>(0x38d1b717u))), vec3i(0), vec3i(u.volumeSize - 1));
    var nextT = vec3f(bitcast<f32>(0x7149f2cau));
    for (var axis = 0; axis < 3; axis++) {
        if (stepDir[axis] != 0) {
            let boundary = f32(cell[axis]) + select(0.0, 1.0, stepDir[axis] > 0);
            nextT[axis] = (boundary - origin[axis]) / direction[axis];
        }
    }
    let viewDirection = normalize(-cameraRay);
    var normal = normalize(-direction);
    if (enter >= bitcast<f32>(0x3dcccccdu)) {
        normal = vec3f(0.0);
        if (nearT.y >= nearT.x && nearT.y >= nearT.z) { normal.y = -f32(stepDir.y); }
        else if (nearT.x >= nearT.z) { normal.x = -f32(stepDir.x); }
        else { normal.z = -f32(stepDir.z); }
    }
    // FILTERING is a module constant; the compiler removes the inactive path.
    if (FILTERING == 0) {
        // Exact evaluation: recompute the ray with pinned arithmetic and
        // deterministic trigonometry so every backend rounds identically.
        let isoUv = vec2f(divRoundDet(pin(pin(fragCoord.x + u.tileOffset.x) - pin(fullRes.x * 0.5)), fullRes.y),
                          divRoundDet(pin(pin(fragCoord.y + u.tileOffset.y) - pin(fullRes.y * 0.5)), fullRes.y));
        let isoFocal = divRoundDet(1.0, tanRound(pin(clamp(u.fieldOfView, 10.0, 150.0) * bitcast<f32>(0x3c0efa35u))));
        let isoFramed = vec2f(divRoundDet(pin(isoUv.x + u.panX), max(u.zoom, bitcast<f32>(0x3a83126fu))),
                              divRoundDet(pin(isoUv.y + u.panY), max(u.zoom, bitcast<f32>(0x3a83126fu))));
        let isoRayScale = pin(isoFocal * max(u.viewScale, bitcast<f32>(0x3a83126fu)));
        let isoCameraRay = vec3f(divRoundDet(pin(isoFramed.x * 2.0), isoRayScale),
                                 divRoundDet(pin(isoFramed.y * 2.0), isoRayScale), -1.0);
        let isoDirScale = divRoundDet(size, 80.0);
        let isoDirection = pin3(inverseRotationRound(isoCameraRay) * vec3f(isoDirScale));
        let isoRotOrigin = inverseRotationRound(vec3f(-u.posX, -u.posY, 80.0 - u.posZ));
        let isoO80 = vec3f(divRoundDet(isoRotOrigin.x, 80.0), divRoundDet(isoRotOrigin.y, 80.0), divRoundDet(isoRotOrigin.z, 80.0));
        let isoOrigin = pin3(pin3(isoO80 + vec3f(0.5)) * vec3f(size));
        var isoNearT = vec3f(-bitcast<f32>(0x7149f2cau));
        var isoFarT = vec3f(bitcast<f32>(0x7149f2cau));
        var isoStepDir = vec3i(0);
        for (var axis = 0; axis < 3; axis++) {
            if (abs(isoDirection[axis]) < bitcast<f32>(0x322bcc77u)) {
                if (isoOrigin[axis] < 0.0 || isoOrigin[axis] >= size) { return out; }
            } else {
                let a = divRoundDet(pin(-isoOrigin[axis]), isoDirection[axis]);
                let b = divRoundDet(pin(size - isoOrigin[axis]), isoDirection[axis]);
                isoNearT[axis] = min(a, b);
                isoFarT[axis] = max(a, b);
                isoStepDir[axis] = select(-1, 1, isoDirection[axis] > 0.0);
            }
        }
        let isoEnter = max(max(isoNearT.x, isoNearT.y), isoNearT.z);
        let isoLeave = min(min(isoFarT.x, isoFarT.y), isoFarT.z);
        let isoDistance = max(isoEnter, bitcast<f32>(0x3dcccccdu));
        if (isoDistance >= isoLeave) { return out; }
        let isoView = normalizeRound(-isoCameraRay);
        var isoNormal = normalizeRound(-isoDirection);
        if (isoEnter >= bitcast<f32>(0x3dcccccdu)) {
            isoNormal = vec3f(0.0);
            if (isoNearT.y >= isoNearT.x && isoNearT.y >= isoNearT.z) { isoNormal.y = -f32(isoStepDir.y); }
            else if (isoNearT.x >= isoNearT.z) { isoNormal.x = -f32(isoStepDir.x); }
            else { isoNormal.z = -f32(isoStepDir.z); }
        }
        let isoHit = traceIsosurface(isoOrigin, isoDirection, isoDistance, isoLeave);
        if (isoHit.distance < 0.0) { return out; }
        let isoP = isoHit.position;
        if (isoHit.distance > isoDistance) { isoNormal = isosurfaceNormal(isoP, isoNormal); }
        let isoWorld = forwardRotationRound(isoNormal);
        out.fragColor = vec4f(lightingRound(sampleAtlasCoords(volumeCache, isoHit.coords, true).rgb, isoWorld, isoView), 1.0);
        out.geoOut = vec4f(pin3(pin3(isoWorld * vec3f(0.5)) + vec3f(0.5)), clamp(divRoundDet(isoHit.distance, 320.0), 0.0, 1.0));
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
        crossed = nextT <= vec3f(distance);
        normal = vec3f(0.0);
        if (crossed.y) { normal.y = -f32(stepDir.y); }
        else if (crossed.x) { normal.x = -f32(stepDir.x); }
        else { normal.z = -f32(stepDir.z); }
        cell += select(vec3i(0), vec3i(1), crossed) * stepDir;
        nextT += select(vec3f(0.0), vec3f(1.0), crossed) * delta;
    }
    return out;
}

@fragment
fn main(@builtin(position) position: vec4f) -> FragmentOutput {
    var out: FragmentOutput;
    out.fragColor = vec4f(u.bgColor * u.bgAlpha, u.bgAlpha);
    out.geoOut = vec4f(0.5, 0.5, 1.0, 1.0);
    let fullRes = select(u.resolution, u.fullResolution, u.fullResolution.x > 0.0);
    // VIEW_MODE is a module constant; the compiler removes the inactive path.
    if (VIEW_MODE == 2) {
        let uv = (position.xy + u.tileOffset - fullRes * 0.5) / fullRes.y;
        return renderPerspective(uv, position.xy, fullRes);
    }
    let size = f32(u.volumeSize);
    if (FILTERING == 0) {
        let uv = vec2f(divRoundDet(pin(pin(position.x + u.tileOffset.x) - pin(fullRes.x * 0.5)), fullRes.y),
                       divRoundDet(pin(pin(position.y + u.tileOffset.y) - pin(fullRes.y * 0.5)), fullRes.y));
        let aspect = divRoundDet(fullRes.x, fullRes.y);
        let span = divRoundDet(pin(pin(max(bitcast<f32>(0x3fd105ecu), divRoundDet(bitcast<f32>(0x3fb504f3u), aspect)) * size) * bitcast<f32>(0x3f8a3d71u)), max(u.zoom, bitcast<f32>(0x3a83126fu)));
        let right = vec3f(bitcast<f32>(0x3f3504f3u), 0.0, -bitcast<f32>(0x3f3504f3u));
        let up = vec3f(-bitcast<f32>(0x3ed105ecu), bitcast<f32>(0x3f5105ecu), -bitcast<f32>(0x3ed105ecu));
        let px = pin(uv.x + u.panX);
        let py = pin(uv.y + u.panY);
        let origin = pin3(pin3(vec3f(pin(size * 2.5)) + pin3(pin3(right * px) * span)) + pin3(pin3(up * py) * span));

        let nearT = pin3(origin - vec3f(size));
        let enter = max(max(nearT.x, nearT.y), nearT.z);
        let leave = min(min(origin.x, origin.y), origin.z);
        if (enter >= leave) { return out; }
        let distance = max(enter, 0.0);
        var normal = vec3f(0.0, 0.0, 1.0);
        if (nearT.y >= nearT.x && nearT.y >= nearT.z) { normal = vec3f(0.0, 1.0, 0.0); }
        else if (nearT.x >= nearT.z) { normal = vec3f(1.0, 0.0, 0.0); }
        let hit = traceIsosurface(origin, vec3f(-1.0), distance, leave);
        if (hit.distance < 0.0) { return out; }
        let p = hit.position;
        if (hit.distance > distance) { normal = isosurfaceNormal(p, normal); }
        out.fragColor = vec4f(lightingRound(sampleAtlasCoords(volumeCache, hit.coords, true).rgb, normal, vec3f(bitcast<f32>(0x3f13cd3au))), 1.0);
        out.geoOut = vec4f(pin3(pin3(normal * vec3f(0.5)) + vec3f(0.5)), clamp(divRoundDet(hit.distance, pin(size * 4.0)), 0.0, 1.0));
        return out;
    }

    // Pin isometric voxel ray setup and constants to exact binary32 values so
    // edge-grazing DDA rays evaluate identically across shader compilers and
    // GPU backends.
    let fitHeight = bitcast<f32>(0x3fd105ecu);
    let fitWidth = bitcast<f32>(0x3fb504f3u);
    let margin = bitcast<f32>(0x3f8a3d71u);
    let minZoom = bitcast<f32>(0x3a83126fu);
    let rightAxis = bitcast<f32>(0x3f3504f3u);
    let upXZ = bitcast<f32>(0xbed105ecu);
    let upY = bitcast<f32>(0x3f5105ecu);
    let eps = bitcast<f32>(0x38d1b717u);
    let isoRight = vec3f(rightAxis, 0.0, -rightAxis);
    let isoUp = vec3f(upXZ, upY, upXZ);
    let coord = position.xy;
    let ux = divRound(pin(pin(coord.x + u.tileOffset.x) - pin(fullRes.x * 0.5)), fullRes.y);
    let uy = divRound(pin(pin(coord.y + u.tileOffset.y) - pin(fullRes.y * 0.5)), fullRes.y);
    let aspect = divRound(fullRes.x, fullRes.y);
    let baseFit = max(fitHeight, divRound(fitWidth, aspect));
    let span = divRound(pin(pin(baseFit * size) * margin), max(u.zoom, minZoom));
    let px = pin(ux + u.panX);
    let py = pin(uy + u.panY);
    let baseOrigin = vec3f(pin(size * 2.5));
    let rightOffset = pin3(pin3(isoRight * px) * span);
    let upOffset = pin3(pin3(isoUp * py) * span);
    let origin = pin3(pin3(baseOrigin + rightOffset) + upOffset);

    let nearT = pin3(origin - vec3f(size));
    let enter = max(max(nearT.x, nearT.y), nearT.z);
    let leave = min(min(origin.x, origin.y), origin.z);
    if (enter >= leave) { return out; }
    var distance = max(enter, 0.0);
    var cell = clamp(vec3i(floor(pin3(origin - vec3f(pin(distance + eps))))), vec3i(0), vec3i(u.volumeSize - 1));
    var nextT = pin3(origin - vec3f(cell));
    var normal = vec3f(0.0, 0.0, 1.0);
    if (nearT.y >= nearT.x && nearT.y >= nearT.z) { normal = vec3f(0.0, 1.0, 0.0); }
    else if (nearT.x >= nearT.z) { normal = vec3f(1.0, 0.0, 0.0); }

    var crossed = vec3<bool>(false);
    for (var step = 0; step < u.volumeSize * 3; step++) {
        if (any(cell < vec3i(0)) || distance >= leave) { break; }
        let atlas = vec2i(cell.x, cell.y + cell.z * u.volumeSize);
        let density = textureLoad(analyticalGeo, atlas, 0).a;
        if (density > 0.0 && density >= u.threshold) {
            normal = exposedFace(cell, crossed, vec3i(-1), normal);
            let color = textureLoad(volumeCache, atlas, 0).rgb;
            out.fragColor = vec4f(lighting(color, normal, vec3f(bitcast<f32>(0x3f13cd3au))), 1.0);
            out.geoOut = vec4f(normal * 0.5 + 0.5, clamp(distance / (size * 4.0), 0.0, 1.0));
            return out;
        }
        distance = min(min(nextT.x, nextT.y), nextT.z);
        crossed = nextT <= vec3f(distance);
        if (crossed.y) { normal = vec3f(0.0, 1.0, 0.0); }
        else if (crossed.x) { normal = vec3f(1.0, 0.0, 0.0); }
        else { normal = vec3f(0.0, 0.0, 1.0); }
        cell -= select(vec3i(0), vec3i(1), crossed);
        nextT = pin3(nextT + select(vec3f(0.0), vec3f(1.0), crossed));
    }
    return out;
}
