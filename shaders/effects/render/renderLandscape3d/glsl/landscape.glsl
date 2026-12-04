#version 300 es
precision highp float;
precision highp int;

uniform sampler2D volumeCache;
uniform sampler2D analyticalGeo;
uniform vec2 resolution;
uniform vec2 tileOffset;
uniform vec2 fullResolution;
uniform int volumeSize;
uniform float threshold;
uniform float zoom;
uniform float panX;
uniform float panY;
uniform vec3 lightDirection;
uniform float ambient;
uniform float diffuseIntensity;
uniform float specularIntensity;
uniform vec3 bgColor;
uniform float bgAlpha;
#ifndef FILTERING
#define FILTERING 1
#endif
#ifndef VIEW_MODE
#define VIEW_MODE 1
#endif
uniform float rotateX;
uniform float rotateY;
uniform float rotateZ;
uniform float viewScale;
uniform float posX;
uniform float posY;
uniform float posZ;
uniform float fieldOfView;

layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 geoOut;

vec3 lighting(vec3 color, vec3 normal, vec3 viewDirection) {
    vec3 light = vec3(0.0, 1.0, 0.0);
    if (dot(lightDirection, lightDirection) > uintBitsToFloat(0x358637bdu)) light = normalize(lightDirection);
    vec3 halfVector = light + viewDirection;
    float specular = 0.0;
    if (dot(halfVector, halfVector) > uintBitsToFloat(0x358637bdu)) {
        specular = pow(max(dot(normal, normalize(halfVector)), 0.0), 32.0) * specularIntensity;
    }
    return color * (ambient + max(dot(normal, light), 0.0) * diffuseIntensity) + specular;
}

// Prevent FMA contraction and algebraic reassociation across backends.
float pin(float x) {
    float bound = uintBitsToFloat(0x7149f2cau) * resolution.x;
    return min(max(x, -bound), bound);
}

vec3 pin3(vec3 v) {
    vec3 bound = vec3(uintBitsToFloat(0x7149f2cau) * resolution.x);
    return min(max(v, -bound), bound);
}

vec4 pin4(vec4 v) {
    vec4 bound = vec4(uintBitsToFloat(0x7149f2cau) * resolution.x);
    return min(max(v, -bound), bound);
}

// Error of the product a * b against its rounded value p (Dekker).
float productError(float a, float b, float p) {
    float sa = pin(4097.0 * a);
    float ah = pin(sa - pin(sa - a));
    float al = a - ah;
    float sb = pin(4097.0 * b);
    float bh = pin(sb - pin(sb - b));
    float bl = b - bh;
    return pin(pin(pin(pin(ah * bh) - p) + pin(ah * bl)) + pin(al * bh)) + pin(al * bl);
}

// Correctly rounded binary32 division, matching across GLSL and WGSL backends.
float divRound(float a, float b) {
    float q = pin(a / b);
    float p = pin(q * b);
    float r = pin(pin(a - p) - productError(q, b, p));
    return pin(q + pin(r / b));
}

// Multiply-only deterministic division. Hardware division precision is
// implementation defined on some stacks, so the isosurface path divides only
// through this helper: a bit-seeded reciprocal refined by pinned Newton steps,
// then a Dekker residual correction. Only +, -, * and min/max reach the result.
float recipRound(float b) {
    highp uint bits = floatBitsToUint(b);
    float r = uintBitsToFloat(0x7ef00000u - bits);
    for (int i = 0; i < 6; i++) {
        float t = pin(2.0 - pin(b * r));
        r = pin(r * t);
    }
    return r;
}

float divRoundDet(float a, float b) {
    float r = recipRound(b);
    float q = pin(a * r);
    float p = pin(q * b);
    float residual = pin(pin(a - p) - productError(q, b, p));
    return pin(q + pin(residual * r));
}

// Correctly rounded binary32 square root. The bit estimate halves the exponent
// field; Newton steps whose divisions are deterministic converge the same
// way on every backend, so no hardware sqrt or rsqrt reaches the output.
float sqrtRound(float x) {
    highp uint bits = floatBitsToUint(x);
    float y = uintBitsToFloat((bits >> 1u) + 0x1fc00000u);
    for (int i = 0; i < 6; i++) {
        float q = divRoundDet(x, y);
        y = pin((y + q) * 0.5);
    }
    return y;
}

float dotPinned(vec3 a, vec3 b) {
    return pin(pin(pin(a.x * b.x) + pin(a.y * b.y)) + pin(a.z * b.z));
}

float lengthRound(vec3 v) {
    return sqrtRound(dotPinned(v, v));
}

vec3 normalizeRound(vec3 v) {
    float vlen = lengthRound(v);
    return vec3(divRoundDet(v.x, vlen), divRoundDet(v.y, vlen), divRoundDet(v.z, vlen));
}

// Deterministic sin and cos: pi/2 reduction whose k * C1 product is exact for
// the largest angle the uniforms allow, then a Cephes single-precision
// polynomial evaluated with pinned operations. Hardware trigonometry is
// implementation defined and differs between the backends by one ulp.
float sinPoly(float r, float r2) {
    float p = pin(-uintBitsToFloat(0x39500d01u) + pin(r2 * uintBitsToFloat(0x3638ef33u)));
    float q = pin(uintBitsToFloat(0x3c088885u) + pin(r2 * p));
    float w = pin(-uintBitsToFloat(0x3e2aaaabu) + pin(r2 * q));
    return pin(r + pin(pin(r2 * r) * w));
}

float cosPoly(float r2) {
    float p = pin(uintBitsToFloat(0x37cc996au) + pin(r2 * -uintBitsToFloat(0x34941b57u)));
    float q = pin(-uintBitsToFloat(0x3ab609a5u) + pin(r2 * p));
    float w = pin(uintBitsToFloat(0x3d2aaaabu) + pin(r2 * q));
    return pin(1.0 + pin(pin(r2 * -0.5) + pin(r2 * pin(r2 * w))));
}

float sinRound(float x) {
    float k = pin(floor(pin(x * uintBitsToFloat(0x3f22f983u)) + 0.5));
    float t = pin(x - pin(k * uintBitsToFloat(0x3fc90fd8u)));
    float r = pin(t - pin(k * uintBitsToFloat(0x34a8885au)));
    float rlo = pin(pin(t - r) - pin(k * uintBitsToFloat(0x34a8885au)));
    float r2 = pin(r * r);
    float s = pin(sinPoly(r, r2) + rlo);
    float c = cosPoly(r2);
    float q = k - 4.0 * floor(k * 0.25);
    if (q == 0.0) { return s; }
    if (q == 1.0) { return c; }
    if (q == 2.0) { return -s; }
    return -c;
}

float cosRound(float x) {
    float k = pin(floor(pin(x * uintBitsToFloat(0x3f22f983u)) + 0.5));
    float t = pin(x - pin(k * uintBitsToFloat(0x3fc90fd8u)));
    float r = pin(t - pin(k * uintBitsToFloat(0x34a8885au)));
    float r2 = pin(r * r);
    float s = sinPoly(r, r2);
    float c = cosPoly(r2);
    float q = k - 4.0 * floor(k * 0.25);
    if (q == 0.0) { return c; }
    if (q == 1.0) { return -s; }
    if (q == 2.0) { return -c; }
    return s;
}

float tanRound(float x) {
    return divRoundDet(sinRound(x), cosRound(x));
}

// The pinned twin of lighting() for the isosurface path.
vec3 lightingRound(vec3 color, vec3 normal, vec3 viewDirection) {
    vec3 light = vec3(0.0, 1.0, 0.0);
    if (dotPinned(lightDirection, lightDirection) > uintBitsToFloat(0x358637bdu)) { light = normalizeRound(lightDirection); }
    vec3 halfVector = pin3(light + viewDirection);
    float specular = 0.0;
    if (dotPinned(halfVector, halfVector) > uintBitsToFloat(0x358637bdu)) {
        float x = pin(max(dotPinned(normal, normalizeRound(halfVector)), 0.0));
        float x2 = pin(x * x);
        float x4 = pin(x2 * x2);
        float x8 = pin(x4 * x4);
        float x16 = pin(x8 * x8);
        specular = pin(pin(x16 * x16) * specularIntensity);
    }
    float diffuseTerm = pin(ambient + pin(max(dotPinned(normal, light), 0.0) * diffuseIntensity));
    return pin3(pin3(color * vec3(diffuseTerm)) + vec3(specular));
}

// The landscape lattice stores samples at voxel centers. Filter the 3D
// coordinates explicitly so interpolation never crosses unrelated atlas rows.
vec4 sampleAtlasTexel(sampler2D atlas, ivec3 p, bool material) {
    ivec2 coord = ivec2(p.x, p.y + p.z * volumeSize);
    vec4 value = texelFetch(atlas, coord, 0);
    if (material) {
        // Geometry defines empty samples. Volume alpha can hold unrelated data.
        float present = texelFetch(analyticalGeo, coord, 0).a > 0.0 ? 1.0 : 0.0;
        return vec4(value.rgb * present, present);
    }
    return value;
}

// Preserve constant fields exactly so flat surfaces have zero tangential gradient.
vec4 interpolateAtlas(vec4 a, vec4 b, float weight) {
    return pin4(a + pin4((b - a) * weight));
}

struct AtlasCoords {
    ivec3 lo;
    vec3 fraction;
};

AtlasCoords atlasCoords(vec3 p) {
    vec3 texel = clamp(p - 0.5, vec3(0.0), vec3(float(volumeSize - 1)));
    // Explicit pinned subtraction: the fract intrinsic's lowering is not
    // contractual across compiler stacks.
    return AtlasCoords(ivec3(floor(texel)), pin3(texel - floor(texel)));
}

vec4 sampleAtlasCoords(sampler2D atlas, AtlasCoords coords, bool material) {
    ivec3 lo = coords.lo;
    ivec3 hi = min(lo + 1, ivec3(volumeSize - 1));
    vec3 f = coords.fraction;
    vec4 c00 = interpolateAtlas(sampleAtlasTexel(atlas, ivec3(lo.x, lo.y, lo.z), material),
                   sampleAtlasTexel(atlas, ivec3(hi.x, lo.y, lo.z), material), f.x);
    vec4 c10 = interpolateAtlas(sampleAtlasTexel(atlas, ivec3(lo.x, hi.y, lo.z), material),
                   sampleAtlasTexel(atlas, ivec3(hi.x, hi.y, lo.z), material), f.x);
    vec4 c01 = interpolateAtlas(sampleAtlasTexel(atlas, ivec3(lo.x, lo.y, hi.z), material),
                   sampleAtlasTexel(atlas, ivec3(hi.x, lo.y, hi.z), material), f.x);
    vec4 c11 = interpolateAtlas(sampleAtlasTexel(atlas, ivec3(lo.x, hi.y, hi.z), material),
                   sampleAtlasTexel(atlas, ivec3(hi.x, hi.y, hi.z), material), f.x);
    vec4 value = interpolateAtlas(interpolateAtlas(c00, c10, f.y), interpolateAtlas(c01, c11, f.y), f.z);
    if (material && value.a > 0.0) value.rgb = vec3(divRoundDet(value.r, value.a), divRoundDet(value.g, value.a), divRoundDet(value.b, value.a));
    return value;
}

vec4 sampleAtlas(sampler2D atlas, vec3 p, bool material) {
    return sampleAtlasCoords(atlas, atlasCoords(p), material);
}

bool isSolid(AtlasCoords coords) {
    float density = sampleAtlasCoords(analyticalGeo, coords, false).a;
    return density > 0.0 && density >= threshold;
}

struct IsoHit {
    float distance;
    vec3 position;
    AtlasCoords coords;
};

IsoHit traceIsosurface(vec3 origin, vec3 direction, float start, float leave) {
    vec3 position = pin3(origin + pin3(direction * start));
    AtlasCoords coords = atlasCoords(position);
    if (isSolid(coords)) return IsoHit(start, position, coords);
    // Half-voxel steps cover the entire box, including long diagonal rays.
    float stepSize = divRoundDet(0.5, lengthRound(direction));
    float previous = start;
    for (int step = 0; step < volumeSize * 4; step++) {
        float distance = min(pin(previous + stepSize), leave);
        position = pin3(origin + pin3(direction * distance));
        coords = atlasCoords(position);
        if (isSolid(coords)) {
            float lo = previous;
            float hi = distance;
            for (int refine = 0; refine < 8; refine++) {
                float mid = pin((lo + hi) * 0.5);
                vec3 candidate = pin3(origin + pin3(direction * mid));
                AtlasCoords candidateCoords = atlasCoords(candidate);
                if (isSolid(candidateCoords)) {
                    hi = mid;
                    position = candidate;
                    coords = candidateCoords;
                } else lo = mid;
            }
            // Reuse the tested interpolation coordinates for material sampling.
            // Recomputing them from position can round onto the empty boundary.
            return IsoHit(hi, position, coords);
        }
        if (distance >= leave) break;
        previous = distance;
    }
    return IsoHit(-1.0, vec3(0.0), AtlasCoords(ivec3(0), vec3(0.0)));
}

vec3 isosurfaceNormal(vec3 p, vec3 fallback) {
    vec3 gradient = vec3(
        pin(sampleAtlas(analyticalGeo, p - vec3(0.5, 0.0, 0.0), false).a - sampleAtlas(analyticalGeo, p + vec3(0.5, 0.0, 0.0), false).a),
        pin(sampleAtlas(analyticalGeo, p - vec3(0.0, 0.5, 0.0), false).a - sampleAtlas(analyticalGeo, p + vec3(0.0, 0.5, 0.0), false).a),
        pin(sampleAtlas(analyticalGeo, p - vec3(0.0, 0.0, 0.5), false).a - sampleAtlas(analyticalGeo, p + vec3(0.0, 0.0, 0.5), false).a));
    if (dotPinned(gradient, gradient) > uintBitsToFloat(0x2b8cbcccu)) return normalizeRound(gradient);
    return fallback;
}

// A voxel that stops the voxel ray. Cells outside the volume are empty.
bool voxelOccupied(ivec3 cell) {
    if (any(lessThan(cell, ivec3(0))) || any(greaterThanEqual(cell, ivec3(volumeSize)))) return false;
    float density = texelFetch(analyticalGeo, ivec2(cell.x, cell.y + cell.z * volumeSize), 0).a;
    return density > 0.0 && density >= threshold;
}

// A ray through a voxel edge crosses two boundaries at one distance and enters
// the cell beyond the edge, where two of its faces meet. Rounding decides
// whether the crossings compare equal. Where a neighboring voxel covers one of
// those faces, the rays on either side of the edge show the other one, so the
// cell shows the first face that its neighbors leave exposed. `toward` is the
// ray's step along each axis, and `normal` the face of the first crossed axis
// in y, x, z order.
vec3 exposedFace(ivec3 cell, bvec3 crossed, ivec3 toward, vec3 normal) {
    if (int(crossed.x) + int(crossed.y) + int(crossed.z) < 2) return normal;
    if (crossed.y && !voxelOccupied(cell - ivec3(0, toward.y, 0))) return vec3(0.0, -float(toward.y), 0.0);
    if (crossed.x && !voxelOccupied(cell - ivec3(toward.x, 0, 0))) return vec3(-float(toward.x), 0.0, 0.0);
    if (crossed.z && !voxelOccupied(cell - ivec3(0, 0, toward.z))) return vec3(0.0, 0.0, -float(toward.z));
    return normal;
}

#if VIEW_MODE == 2
// Inverse of the billboard renderer's X -> Y -> Z rotation.
vec3 inverseRotation(vec3 p) {
    vec3 c = cos(vec3(rotateX, rotateY, rotateZ));
    vec3 s = sin(vec3(rotateX, rotateY, rotateZ));
    p = vec3(p.x * c.z + p.y * s.z, -p.x * s.z + p.y * c.z, p.z);
    p = vec3(p.x * c.y - p.z * s.y, p.y, p.x * s.y + p.z * c.y);
    return vec3(p.x, p.y * c.x + p.z * s.x, -p.y * s.x + p.z * c.x);
}

vec3 forwardRotation(vec3 p) {
    vec3 c = cos(vec3(rotateX, rotateY, rotateZ));
    vec3 s = sin(vec3(rotateX, rotateY, rotateZ));
    p = vec3(p.x, p.y * c.x - p.z * s.x, p.y * s.x + p.z * c.x);
    p = vec3(p.x * c.y + p.z * s.y, p.y, -p.x * s.y + p.z * c.y);
    return vec3(p.x * c.z - p.y * s.z, p.x * s.z + p.y * c.z, p.z);
}

// Pinned twins of the rotations for the isosurface path: deterministic
// trigonometry and no FMA contraction, so both backends round identically.
vec3 inverseRotationRound(vec3 src) {
    vec3 c = vec3(cosRound(rotateX), cosRound(rotateY), cosRound(rotateZ));
    vec3 s = vec3(sinRound(rotateX), sinRound(rotateY), sinRound(rotateZ));
    vec3 p = vec3(pin(pin(src.x * c.z) + pin(src.y * s.z)), pin(pin(-src.x * s.z) + pin(src.y * c.z)), src.z);
    p = vec3(pin(pin(p.x * c.y) - pin(p.z * s.y)), p.y, pin(pin(p.x * s.y) + pin(p.z * c.y)));
    return vec3(p.x, pin(pin(p.y * c.x) + pin(p.z * s.x)), pin(pin(-p.y * s.x) + pin(p.z * c.x)));
}

vec3 forwardRotationRound(vec3 src) {
    vec3 c = vec3(cosRound(rotateX), cosRound(rotateY), cosRound(rotateZ));
    vec3 s = vec3(sinRound(rotateX), sinRound(rotateY), sinRound(rotateZ));
    vec3 p = vec3(src.x, pin(pin(src.y * c.x) - pin(src.z * s.x)), pin(pin(src.y * s.x) + pin(src.z * c.x)));
    p = vec3(pin(pin(p.x * c.y) + pin(p.z * s.y)), p.y, pin(pin(-p.x * s.y) + pin(p.z * c.y)));
    return vec3(pin(pin(p.x * c.z) - pin(p.y * s.z)), pin(pin(p.x * s.z) + pin(p.y * c.z)), p.z);
}

void renderPerspective(vec2 uv, vec2 fragCoord, vec2 fullRes) {
    float size = float(volumeSize);
    float focalLength = 1.0 / tan(clamp(fieldOfView, 10.0, 150.0) * uintBitsToFloat(0x3c0efa35u));
    // The native volume spans [-40,40] in billboard world units. Position
    // follows rotation; the camera looks down -Z from (0,0,80).
    vec3 origin = (inverseRotation(vec3(-posX, -posY, 80.0 - posZ)) / 80.0 + 0.5) * size;
    vec2 framedUv = (uv + vec2(panX, panY)) / max(zoom, uintBitsToFloat(0x3a83126fu));
    vec3 cameraRay = vec3(framedUv * 2.0 / (focalLength * max(viewScale, uintBitsToFloat(0x3a83126fu))), -1.0);
    vec3 direction = inverseRotation(cameraRay) * (size / 80.0);
    vec3 nearT = vec3(-uintBitsToFloat(0x7149f2cau));
    vec3 farT = vec3(uintBitsToFloat(0x7149f2cau));
    vec3 delta = vec3(uintBitsToFloat(0x7149f2cau));
    ivec3 stepDir = ivec3(0);
    for (int axis = 0; axis < 3; axis++) {
        if (abs(direction[axis]) < uintBitsToFloat(0x322bcc77u)) {
            if (origin[axis] < 0.0 || origin[axis] >= size) return;
        } else {
            float a = -origin[axis] / direction[axis];
            float b = (size - origin[axis]) / direction[axis];
            nearT[axis] = min(a, b);
            farT[axis] = max(a, b);
            delta[axis] = 1.0 / abs(direction[axis]);
            stepDir[axis] = direction[axis] > 0.0 ? 1 : -1;
        }
    }
    float enter = max(max(nearT.x, nearT.y), nearT.z);
    float leave = min(min(farT.x, farT.y), farT.z);
    // The ray parameter is camera depth in world units, matching billboard clipping.
    float distance = max(enter, uintBitsToFloat(0x3dcccccdu));
    if (distance >= leave) return;
    ivec3 cell = clamp(ivec3(floor(origin + direction * distance + vec3(stepDir) * uintBitsToFloat(0x38d1b717u))), ivec3(0), ivec3(volumeSize - 1));
    vec3 nextT = vec3(uintBitsToFloat(0x7149f2cau));
    for (int axis = 0; axis < 3; axis++) {
        if (stepDir[axis] != 0) {
            float boundary = float(cell[axis]) + (stepDir[axis] > 0 ? 1.0 : 0.0);
            nextT[axis] = (boundary - origin[axis]) / direction[axis];
        }
    }
    vec3 viewDirection = normalize(-cameraRay);
    vec3 normal = normalize(-direction);
    if (enter >= uintBitsToFloat(0x3dcccccdu)) {
        normal = vec3(0.0);
        if (nearT.y >= nearT.x && nearT.y >= nearT.z) normal.y = -float(stepDir.y);
        else if (nearT.x >= nearT.z) normal.x = -float(stepDir.x);
        else normal.z = -float(stepDir.z);
    }
    // FILTERING is injected as a constant when the runtime compiles a variant.
    if (FILTERING == 0) {
        // Exact evaluation: recompute the ray with pinned arithmetic and
        // deterministic trigonometry so every backend rounds identically.
        vec2 isoUv = vec2(divRoundDet(pin(pin(fragCoord.x + tileOffset.x) - pin(fullRes.x * 0.5)), fullRes.y),
                          divRoundDet(pin(pin(fragCoord.y + tileOffset.y) - pin(fullRes.y * 0.5)), fullRes.y));
        float isoFocal = divRoundDet(1.0, tanRound(pin(clamp(fieldOfView, 10.0, 150.0) * uintBitsToFloat(0x3c0efa35u))));
        vec2 isoFramed = vec2(divRoundDet(pin(isoUv.x + panX), max(zoom, uintBitsToFloat(0x3a83126fu))),
                              divRoundDet(pin(isoUv.y + panY), max(zoom, uintBitsToFloat(0x3a83126fu))));
        float isoRayScale = pin(isoFocal * max(viewScale, uintBitsToFloat(0x3a83126fu)));
        vec3 isoCameraRay = vec3(divRoundDet(pin(isoFramed.x * 2.0), isoRayScale),
                                 divRoundDet(pin(isoFramed.y * 2.0), isoRayScale), -1.0);
        float isoDirScale = divRoundDet(size, 80.0);
        vec3 isoDirection = pin3(inverseRotationRound(isoCameraRay) * vec3(isoDirScale));
        vec3 isoRotOrigin = inverseRotationRound(vec3(-posX, -posY, 80.0 - posZ));
        vec3 isoO80 = vec3(divRoundDet(isoRotOrigin.x, 80.0), divRoundDet(isoRotOrigin.y, 80.0), divRoundDet(isoRotOrigin.z, 80.0));
        vec3 isoOrigin = pin3(pin3(isoO80 + vec3(0.5)) * vec3(size));
        vec3 isoNearT = vec3(-uintBitsToFloat(0x7149f2cau));
        vec3 isoFarT = vec3(uintBitsToFloat(0x7149f2cau));
        ivec3 isoStepDir = ivec3(0);
        for (int axis = 0; axis < 3; axis++) {
            if (abs(isoDirection[axis]) < uintBitsToFloat(0x322bcc77u)) {
                if (isoOrigin[axis] < 0.0 || isoOrigin[axis] >= size) return;
            } else {
                float a = divRoundDet(pin(-isoOrigin[axis]), isoDirection[axis]);
                float b = divRoundDet(pin(size - isoOrigin[axis]), isoDirection[axis]);
                isoNearT[axis] = min(a, b);
                isoFarT[axis] = max(a, b);
                isoStepDir[axis] = isoDirection[axis] > 0.0 ? 1 : -1;
            }
        }
        float isoEnter = max(max(isoNearT.x, isoNearT.y), isoNearT.z);
        float isoLeave = min(min(isoFarT.x, isoFarT.y), isoFarT.z);
        float isoDistance = max(isoEnter, uintBitsToFloat(0x3dcccccdu));
        if (isoDistance >= isoLeave) return;
        vec3 isoView = normalizeRound(-isoCameraRay);
        vec3 isoNormal = normalizeRound(-isoDirection);
        if (isoEnter >= uintBitsToFloat(0x3dcccccdu)) {
            isoNormal = vec3(0.0);
            if (isoNearT.y >= isoNearT.x && isoNearT.y >= isoNearT.z) isoNormal.y = -float(isoStepDir.y);
            else if (isoNearT.x >= isoNearT.z) isoNormal.x = -float(isoStepDir.x);
            else isoNormal.z = -float(isoStepDir.z);
        }
        IsoHit hit = traceIsosurface(isoOrigin, isoDirection, isoDistance, isoLeave);
        if (hit.distance < 0.0) return;
        vec3 p = hit.position;
        if (hit.distance > isoDistance) isoNormal = isosurfaceNormal(p, isoNormal);
        vec3 worldNormal = forwardRotationRound(isoNormal);
        fragColor = vec4(lightingRound(sampleAtlasCoords(volumeCache, hit.coords, true).rgb, worldNormal, isoView), 1.0);
        geoOut = vec4(pin3(pin3(worldNormal * vec3(0.5)) + vec3(0.5)), clamp(divRoundDet(hit.distance, 320.0), 0.0, 1.0));
        return;
    }
    bvec3 crossed = bvec3(false);
    for (int step = 0; step < volumeSize * 3; step++) {
        if (any(lessThan(cell, ivec3(0))) || any(greaterThanEqual(cell, ivec3(volumeSize))) || distance >= leave) break;
        ivec2 atlas = ivec2(cell.x, cell.y + cell.z * volumeSize);
        float density = texelFetch(analyticalGeo, atlas, 0).a;
        if (density > 0.0 && density >= threshold) {
            vec3 worldNormal = forwardRotation(exposedFace(cell, crossed, stepDir, normal));
            fragColor = vec4(lighting(texelFetch(volumeCache, atlas, 0).rgb, worldNormal, viewDirection), 1.0);
            geoOut = vec4(worldNormal * 0.5 + 0.5, clamp(distance / 320.0, 0.0, 1.0));
            return;
        }
        distance = min(min(nextT.x, nextT.y), nextT.z);
        crossed = lessThanEqual(nextT, vec3(distance));
        normal = vec3(0.0);
        if (crossed.y) normal.y = -float(stepDir.y);
        else if (crossed.x) normal.x = -float(stepDir.x);
        else normal.z = -float(stepDir.z);
        cell += ivec3(crossed) * stepDir;
        nextT += vec3(crossed) * delta;
    }
}

#endif

void main() {
    fragColor = vec4(bgColor * bgAlpha, bgAlpha);
    geoOut = vec4(0.5, 0.5, 1.0, 1.0);
    vec2 fullRes = fullResolution.x > 0.0 ? fullResolution : resolution;
#if VIEW_MODE == 2
    vec2 uv = (gl_FragCoord.xy + tileOffset - fullRes * 0.5) / fullRes.y;
    renderPerspective(uv, gl_FragCoord.xy, fullRes);
#else
    float size = float(volumeSize);
    if (FILTERING == 0) {
        vec2 uv = vec2(divRoundDet(pin(pin(gl_FragCoord.x + tileOffset.x) - pin(fullRes.x * 0.5)), fullRes.y),
                       divRoundDet(pin(pin(gl_FragCoord.y + tileOffset.y) - pin(fullRes.y * 0.5)), fullRes.y));
        float aspect = divRoundDet(fullRes.x, fullRes.y);
        // Fit the projected cube in either viewport orientation, with a small margin.
        float span = divRoundDet(pin(pin(max(uintBitsToFloat(0x3fd105ecu), divRoundDet(uintBitsToFloat(0x3fb504f3u), aspect)) * size) * uintBitsToFloat(0x3f8a3d71u)), max(zoom, uintBitsToFloat(0x3a83126fu)));
        vec3 right = vec3(uintBitsToFloat(0x3f3504f3u), 0.0, -uintBitsToFloat(0x3f3504f3u));
        vec3 up = vec3(-uintBitsToFloat(0x3ed105ecu), uintBitsToFloat(0x3f5105ecu), -uintBitsToFloat(0x3ed105ecu));
        float px = pin(uv.x + panX);
        float py = pin(uv.y + panY);
        vec3 origin = pin3(pin3(vec3(pin(size * 2.5)) + pin3(pin3(right * px) * span)) + pin3(pin3(up * py) * span));

        // The fixed isometric ray is (-1,-1,-1). Keeping it unnormalized gives unit DDA steps.
        vec3 nearT = pin3(origin - vec3(size));
        float enter = max(max(nearT.x, nearT.y), nearT.z);
        float leave = min(min(origin.x, origin.y), origin.z);
        if (enter >= leave) return;
        float distance = max(enter, 0.0);
        vec3 normal = vec3(0.0, 0.0, 1.0);
        if (nearT.y >= nearT.x && nearT.y >= nearT.z) normal = vec3(0.0, 1.0, 0.0);
        else if (nearT.x >= nearT.z) normal = vec3(1.0, 0.0, 0.0);
        IsoHit hit = traceIsosurface(origin, vec3(-1.0), distance, leave);
        if (hit.distance < 0.0) return;
        vec3 p = hit.position;
        if (hit.distance > distance) normal = isosurfaceNormal(p, normal);
        fragColor = vec4(lightingRound(sampleAtlasCoords(volumeCache, hit.coords, true).rgb, normal, vec3(uintBitsToFloat(0x3f13cd3au))), 1.0);
        geoOut = vec4(pin3(pin3(normal * vec3(0.5)) + vec3(0.5)), clamp(divRoundDet(hit.distance, pin(size * 4.0)), 0.0, 1.0));
        return;
    }

    // Pin isometric voxel ray setup and constants to exact binary32 values so
    // edge-grazing DDA rays evaluate identically across shader compilers and
    // GPU backends.
    float fitHeight = uintBitsToFloat(0x3fd105ecu);
    float fitWidth = uintBitsToFloat(0x3fb504f3u);
    float margin = uintBitsToFloat(0x3f8a3d71u);
    float minZoom = uintBitsToFloat(0x3a83126fu);
    float rightAxis = uintBitsToFloat(0x3f3504f3u);
    float upXZ = uintBitsToFloat(0xbed105ecu);
    float upY = uintBitsToFloat(0x3f5105ecu);
    float eps = uintBitsToFloat(0x38d1b717u);
    vec3 isoRight = vec3(rightAxis, 0.0, -rightAxis);
    vec3 isoUp = vec3(upXZ, upY, upXZ);
    vec2 coord = gl_FragCoord.xy;
    float ux = divRound(pin(pin(coord.x + tileOffset.x) - pin(fullRes.x * 0.5)), fullRes.y);
    float uy = divRound(pin(pin(coord.y + tileOffset.y) - pin(fullRes.y * 0.5)), fullRes.y);
    float aspect = divRound(fullRes.x, fullRes.y);
    // Fit the projected cube in either viewport orientation, with a small margin.
    float baseFit = max(fitHeight, divRound(fitWidth, aspect));
    float span = divRound(pin(pin(baseFit * size) * margin), max(zoom, minZoom));
    float px = pin(ux + panX);
    float py = pin(uy + panY);
    vec3 baseOrigin = vec3(pin(size * 2.5));
    vec3 rightOffset = pin3(pin3(isoRight * px) * span);
    vec3 upOffset = pin3(pin3(isoUp * py) * span);
    vec3 origin = pin3(pin3(baseOrigin + rightOffset) + upOffset);

    // The fixed isometric ray is (-1,-1,-1). Keeping it unnormalized gives unit DDA steps.
    vec3 nearT = pin3(origin - vec3(size));
    float enter = max(max(nearT.x, nearT.y), nearT.z);
    float leave = min(min(origin.x, origin.y), origin.z);
    if (enter >= leave) return;
    float distance = max(enter, 0.0);
    ivec3 cell = clamp(ivec3(floor(pin3(origin - vec3(pin(distance + eps))))), ivec3(0), ivec3(volumeSize - 1));
    vec3 nextT = pin3(origin - vec3(cell));
    vec3 normal = vec3(0.0, 0.0, 1.0);
    if (nearT.y >= nearT.x && nearT.y >= nearT.z) normal = vec3(0.0, 1.0, 0.0);
    else if (nearT.x >= nearT.z) normal = vec3(1.0, 0.0, 0.0);

    // A ray crosses at most 3*N cells, including tied boundaries.
    bvec3 crossed = bvec3(false);
    for (int step = 0; step < volumeSize * 3; step++) {
        if (any(lessThan(cell, ivec3(0))) || distance >= leave) break;
        ivec2 atlas = ivec2(cell.x, cell.y + cell.z * volumeSize);
        float density = texelFetch(analyticalGeo, atlas, 0).a;
        if (density > 0.0 && density >= threshold) {
            normal = exposedFace(cell, crossed, ivec3(-1), normal);
            vec3 color = texelFetch(volumeCache, atlas, 0).rgb;
            fragColor = vec4(lighting(color, normal, vec3(uintBitsToFloat(0x3f13cd3au))), 1.0);
            geoOut = vec4(normal * 0.5 + 0.5, clamp(distance / (size * 4.0), 0.0, 1.0));
            return;
        }
        distance = min(min(nextT.x, nextT.y), nextT.z);
        // Advance every tied axis so edge-only contacts cannot create stray voxels.
        crossed = lessThanEqual(nextT, vec3(distance));
        if (crossed.y) normal = vec3(0.0, 1.0, 0.0);
        else if (crossed.x) normal = vec3(1.0, 0.0, 0.0);
        else normal = vec3(0.0, 0.0, 1.0);
        cell -= ivec3(crossed);
        nextT = pin3(nextT + vec3(crossed));
    }
#endif
}
