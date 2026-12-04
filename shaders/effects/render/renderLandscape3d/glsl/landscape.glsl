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
// The content's rotation in radians. The host converts the parameter's degrees.
uniform vec3 rotation;
uniform vec3 translation;
// The program camera's view globals (VIEW_GLOBALS).
uniform mat4 viewMatrix;
uniform vec3 viewPosition;
uniform float viewTanHalfFov;
uniform float viewOrthoHeight;

layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 geoOut;

// Prevent FMA contraction and algebraic reassociation across backends.
float pin(float x) {
    float bound = 1e30 * resolution.x;
    return min(max(x, -bound), bound);
}

vec3 pin3(vec3 v) {
    vec3 bound = vec3(1e30 * resolution.x);
    return min(max(v, -bound), bound);
}

vec4 pin4(vec4 v) {
    vec4 bound = vec4(1e30 * resolution.x);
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

vec3 lighting(vec3 color, vec3 normal, vec3 viewDirection) {
    vec3 light = vec3(0.0, 1.0, 0.0);
    if (dot(lightDirection, lightDirection) > 0.000001) light = normalize(lightDirection);
    vec3 halfVector = light + viewDirection;
    float specular = 0.0;
    if (dot(halfVector, halfVector) > 0.000001) {
        specular = pow(max(dot(normal, normalize(halfVector)), 0.0), 32.0) * specularIntensity;
    }
    return color * (ambient + max(dot(normal, light), 0.0) * diffuseIntensity) + specular;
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
    return pin4(a + pin4(pin4(b - a) * weight));
}

struct AtlasCoords {
    ivec3 lo;
    vec3 fraction;
};

AtlasCoords atlasCoords(vec3 p) {
    vec3 texel = clamp(p - 0.5, vec3(0.0), vec3(float(volumeSize - 1)));
    return AtlasCoords(ivec3(floor(texel)), fract(texel));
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
    if (material && value.a > 0.0) value.rgb /= value.a;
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
    float stepSize = divRound(0.5, length(direction));
    float previous = start;
    for (int step = 0; step < volumeSize * 4; step++) {
        float distance = min(pin(previous + stepSize), leave);
        position = pin3(origin + pin3(direction * distance));
        coords = atlasCoords(position);
        if (isSolid(coords)) {
            float lo = previous;
            float hi = distance;
            for (int refine = 0; refine < 8; refine++) {
                float mid = pin(pin(lo + hi) * 0.5);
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
        sampleAtlas(analyticalGeo, p - vec3(0.5, 0.0, 0.0), false).a - sampleAtlas(analyticalGeo, p + vec3(0.5, 0.0, 0.0), false).a,
        sampleAtlas(analyticalGeo, p - vec3(0.0, 0.5, 0.0), false).a - sampleAtlas(analyticalGeo, p + vec3(0.0, 0.5, 0.0), false).a,
        sampleAtlas(analyticalGeo, p - vec3(0.0, 0.0, 0.5), false).a - sampleAtlas(analyticalGeo, p + vec3(0.0, 0.0, 0.5), false).a);
    if (dot(gradient, gradient) > 1e-12) return normalize(gradient);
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


// The sine and cosine of an angle in degrees, from additions and
// multiplications alone, each pinned: the same binary32 bits on every backend,
// where the built-in sin() and cos() can differ by an ulp between shader
// compilers and move an edge-grazing ray across a tie. The angle is reduced by
// whole quarter turns, and Cephes' sinf and cosf polynomials take the rest,
// within [-45, 45] degrees. Returns (sin, cos).
vec2 sinCosDegrees(float degrees) {
    float q = floor(pin(degrees * 0.011111111111111112) + 0.5);
    float x = pin(pin(degrees - pin(q * 90.0)) * 0.017453292519943295);
    float z = pin(x * x);
    float p = pin(pin(-1.9515295891e-4 * z) + 8.3321608736e-3);
    p = pin(pin(p * z) - 1.6666654611e-1);
    float s = pin(pin(p * pin(z * x)) + x);
    p = pin(pin(2.443315711809948e-5 * z) - 1.388731625493765e-3);
    p = pin(pin(p * z) + 4.166664568298827e-2);
    float c = pin(pin(pin(p * pin(z * z)) - pin(0.5 * z)) + 1.0);
    int quarter = int(q) - 4 * int(floor(q * 0.25));
    if (quarter == 1) return vec2(c, -s);
    if (quarter == 2) return vec2(-s, -c);
    if (quarter == 3) return vec2(-c, s);
    return vec2(s, c);
}

// The content's rotation about X, then Y, then Z (R = Rz * Ry * Rx). One pinned
// multiply turns each radian component back into degrees for sinCosDegrees.
vec3 forwardRotation(vec3 p) {
    vec2 ax = sinCosDegrees(pin(rotation.x * 57.29577951308232));
    vec2 ay = sinCosDegrees(pin(rotation.y * 57.29577951308232));
    vec2 az = sinCosDegrees(pin(rotation.z * 57.29577951308232));
    vec3 s = vec3(ax.x, ay.x, az.x);
    vec3 c = vec3(ax.y, ay.y, az.y);
    p = pin3(vec3(p.x, pin(p.y * c.x) - pin(p.z * s.x), pin(p.y * s.x) + pin(p.z * c.x)));
    p = pin3(vec3(pin(p.x * c.y) + pin(p.z * s.y), p.y, pin(p.z * c.y) - pin(p.x * s.y)));
    return pin3(vec3(pin(p.x * c.z) - pin(p.y * s.z), pin(p.x * s.z) + pin(p.y * c.z), p.z));
}

vec3 inverseRotation(vec3 p) {
    vec2 ax = sinCosDegrees(pin(rotation.x * 57.29577951308232));
    vec2 ay = sinCosDegrees(pin(rotation.y * 57.29577951308232));
    vec2 az = sinCosDegrees(pin(rotation.z * 57.29577951308232));
    vec3 s = vec3(ax.x, ay.x, az.x);
    vec3 c = vec3(ax.y, ay.y, az.y);
    p = pin3(vec3(pin(p.x * c.z) + pin(p.y * s.z), pin(p.y * c.z) - pin(p.x * s.z), p.z));
    p = pin3(vec3(pin(p.x * c.y) - pin(p.z * s.y), p.y, pin(p.x * s.y) + pin(p.z * c.y)));
    return pin3(vec3(p.x, pin(p.y * c.x) + pin(p.z * s.x), pin(p.z * c.x) - pin(p.y * s.x)));
}

// A view-space vector in world space: the transpose of the view matrix's rotation.
vec3 viewToWorld(vec3 v) {
    return pin3(vec3(
        pin(pin(viewMatrix[0][0] * v.x) + pin(viewMatrix[0][1] * v.y)) + pin(viewMatrix[0][2] * v.z),
        pin(pin(viewMatrix[1][0] * v.x) + pin(viewMatrix[1][1] * v.y)) + pin(viewMatrix[1][2] * v.z),
        pin(pin(viewMatrix[2][0] * v.x) + pin(viewMatrix[2][1] * v.y)) + pin(viewMatrix[2][2] * v.z)));
}

// Rays start at a view depth of 0.0025 world units and have no far plane. The
// ray parameter counts the content's units, 40 to the world unit, so the start
// is 0.1, as in 1.x.
const float RAY_START = 0.1;

// The landscape on the program camera (the view globals). The content's
// [-40, 40] units are the world cube [-1, 1]^3, with atlas x as X, the row
// within a slice as Y and the slice index as Z. The content is rotated about
// its centre, then translated. The ray parameter is the view depth in the
// content's units, forty times the depth in world units, in both projections.
void renderView(vec2 uv) {
    float size = float(volumeSize);
    float scale = max(zoom, 0.0001);
    vec2 framed = vec2(divRound(pin(uv.x + panX), scale), divRound(pin(uv.y + panY), scale));
#if VIEW_MODE == 2
    vec3 viewRay = vec3(pin(framed.x * pin(2.0 * viewTanHalfFov)), pin(framed.y * pin(2.0 * viewTanHalfFov)), -1.0);
    vec3 worldOrigin = viewPosition;
#else
    vec3 viewRay = vec3(0.0, 0.0, -1.0);
    vec3 worldOrigin = pin3(viewPosition + viewToWorld(vec3(pin(framed.x * viewOrthoHeight), pin(framed.y * viewOrthoHeight), 0.0)));
#endif
    vec3 worldRay = viewToWorld(viewRay);
    vec3 origin = pin3(pin3(pin3(inverseRotation(pin3(worldOrigin - translation)) * 0.5) + 0.5) * size);
    vec3 objectRay = inverseRotation(worldRay);
    vec3 direction = pin3(objectRay * (size / 80.0));
    // The same direction in cells per world unit of view depth. A component
    // under 1e-8 of those is parallel to its axis.
    vec3 worldDirection = pin3(objectRay * (0.5 * size));
    vec3 nearT = vec3(-1e30);
    vec3 farT = vec3(1e30);
    vec3 delta = vec3(1e30);
    ivec3 stepDir = ivec3(0);
    for (int axis = 0; axis < 3; axis++) {
        if (abs(worldDirection[axis]) < 1e-8) {
            if (origin[axis] < 0.0 || origin[axis] >= size) return;
        } else {
            float a = divRound(-origin[axis], direction[axis]);
            float b = divRound(pin(size - origin[axis]), direction[axis]);
            nearT[axis] = min(a, b);
            farT[axis] = max(a, b);
            delta[axis] = divRound(1.0, abs(direction[axis]));
            stepDir[axis] = direction[axis] > 0.0 ? 1 : -1;
        }
    }
    float enter = max(max(nearT.x, nearT.y), nearT.z);
    float leave = min(min(farT.x, farT.y), farT.z);
    float distance = max(enter, RAY_START);
    if (distance >= leave) return;
    ivec3 cell = clamp(ivec3(floor(pin3(pin3(origin + pin3(direction * distance)) + vec3(stepDir) * 0.0001))), ivec3(0), ivec3(volumeSize - 1));
    vec3 nextT = vec3(1e30);
    for (int axis = 0; axis < 3; axis++) {
        if (stepDir[axis] != 0) {
            float boundary = float(cell[axis]) + (stepDir[axis] > 0 ? 1.0 : 0.0);
            nextT[axis] = divRound(pin(boundary - origin[axis]), direction[axis]);
        }
    }
    vec3 viewDirection = normalize(-worldRay);
    vec3 normal = normalize(-direction);
    if (enter >= RAY_START) {
        normal = vec3(0.0);
        if (nearT.y >= nearT.x && nearT.y >= nearT.z) normal.y = -float(stepDir.y);
        else if (nearT.x >= nearT.z) normal.x = -float(stepDir.x);
        else normal.z = -float(stepDir.z);
    }
    // FILTERING is injected as a constant when the runtime compiles a variant.
    if (FILTERING == 0) {
        IsoHit hit = traceIsosurface(origin, direction, distance, leave);
        if (hit.distance < 0.0) return;
        vec3 p = hit.position;
        if (hit.distance > distance) normal = isosurfaceNormal(p, normal);
        vec3 worldNormal = forwardRotation(normal);
        fragColor = vec4(lighting(sampleAtlasCoords(volumeCache, hit.coords, true).rgb, worldNormal, viewDirection), 1.0);
        geoOut = vec4(worldNormal * 0.5 + 0.5, clamp(hit.distance / 320.0, 0.0, 1.0));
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
        // Advance every tied axis so edge-only contacts cannot create stray voxels.
        crossed = lessThanEqual(nextT, vec3(distance));
        normal = vec3(0.0);
        if (crossed.y) normal.y = -float(stepDir.y);
        else if (crossed.x) normal.x = -float(stepDir.x);
        else normal.z = -float(stepDir.z);
        cell += ivec3(crossed) * stepDir;
        nextT = pin3(nextT + vec3(crossed) * delta);
    }
}

void main() {
    fragColor = vec4(bgColor * bgAlpha, bgAlpha);
    geoOut = vec4(0.5, 0.5, 1.0, 1.0);
    vec2 fullRes = fullResolution.x > 0.0 ? fullResolution : resolution;
    // The fragment over the full output height, from the full image's centre,
    // with the tile offset: aspect-correct, and correct in a tiled export.
    vec2 uv = vec2(divRound(pin(pin(gl_FragCoord.x + tileOffset.x) - pin(fullRes.x * 0.5)), fullRes.y),
                   divRound(pin(pin(gl_FragCoord.y + tileOffset.y) - pin(fullRes.y * 0.5)), fullRes.y));
    renderView(uv);
}
