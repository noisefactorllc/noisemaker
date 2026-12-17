#version 300 es
precision highp float;

// Uniforms
uniform vec2 tileOffset;
uniform vec2 fullResolution;
uniform float time;
uniform int volumeSize;
uniform int noiseType;
uniform float power;
uniform int iterations;
uniform float bailout;
uniform float speed;
uniform float voiSize;
uniform float seed;

const float SAFETY_RADIUS = 0.08;

// MRT outputs: volume cache and geometry buffer
layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 geoOut;

const float PI = 3.141592653589793;
const float TAU = 6.283185307179586;

// ============================================================================
// FLYTHROUGH ENGINE - Orbital path through fractal interior
// ============================================================================

// ============================================================================
// ORBIT PATH GENERATION
// ============================================================================

// Trefoil knot - creates a complex 3D orbit path
// Radius ~0.6-0.8 stays inside the Mandelbulb boundary (~1.5) but in interior voids
vec3 trefoilKnot(float t, float scale) {
    // Trefoil parametric: winds 3 times around one axis, 2 times around another
    float p = 2.0, q = 3.0;
    float r = 0.5 + 0.2 * cos(q * t);
    return scale * vec3(
        r * cos(p * t),
        r * sin(p * t),
        0.3 * sin(q * t)
    );
}

// Tilted elliptical orbit - simpler but effective
vec3 tiltedOrbit(float t, float scale) {
    float tilt = 0.4;  // ~23 degrees, like Earth's axial tilt
    
    // Ellipse in XY plane
    float a = 1.0, b = 0.7;  // Semi-major and semi-minor axes
    vec3 pos = vec3(
        a * cos(t),
        b * sin(t),
        0.0
    );
    
    // Apply tilt rotation around X axis
    float c = cos(tilt), s = sin(tilt);
    pos = vec3(pos.x, pos.y * c - pos.z * s, pos.y * s + pos.z * c);
    
    return scale * pos;
}

// Lissajous curve - figure-8 style 3D path
vec3 lissajousOrbit(float t, float scale) {
    // Lissajous with irrational frequency ratio for non-repeating path
    float fx = 1.0, fy = 1.618, fz = 2.0;  // Golden ratio for Y
    float px = 0.0, py = PI * 0.5, pz = PI * 0.25;  // Phase offsets
    
    return scale * vec3(
        sin(fx * t + px),
        sin(fy * t + py) * 0.6,
        sin(fz * t + pz) * 0.4
    );
}

// Get orbital position based on seed selection
vec3 getOrbitPosition(float t) {
    // Orbit radius: stay well inside the fractal (~0.6-0.8 of boundary)
    // Mandelbulb boundary is ~1.5, Mandelbox ~2.0
    float orbitScale = 0.7;
    
    // Use seed to select orbit noiseType
    int orbitType = int(mod(seed * 3.0, 3.0));
    
    if (orbitType == 0) {
        return trefoilKnot(t, orbitScale);
    } else if (orbitType == 1) {
        return tiltedOrbit(t, orbitScale);
    } else {
        return lissajousOrbit(t, orbitScale);
    }
}

// Get orbit tangent (velocity direction) via finite difference
vec3 getOrbitTangent(float t) {
    float dt = 0.01;
    vec3 p0 = getOrbitPosition(t);
    vec3 p1 = getOrbitPosition(t + dt);
    return normalize(p1 - p0);
}

// ============================================================================
// CAMERA STATE
// ============================================================================

void getCameraState(float t, out vec3 pos, out vec3 dir, out vec3 up, out vec3 origin) {
    // Integer seeds start at zero. Evaluate both samples of the opening
    // tangent at runtime to retain the original GPU rounding.
    float anchor = fract(seed);
    vec3 tangent = getOrbitTangent(anchor);
    vec3 lateral = normalize(cross(tangent, vec3(0.0, 1.0, 0.0)));
    vec3 vertical = normalize(cross(lateral, tangent));
    float azimuth = seed * PI;
    vec3 bend = lateral * cos(azimuth) + vertical * sin(azimuth);
    vec3 lift = cross(bend, tangent);
    vec3 offset = lateral * (sin(azimuth) * 0.15) + vertical * (sin(seed * TAU) * 0.15 * 0.7);
    vec3 start = getOrbitPosition(anchor) + offset;

    // The trefoil's initial speed is the length of its derivative at zero.
    float radius = 0.7 * length(vec2(1.4, 0.9)) * 0.3 * speed / TAU;
    float angle = TAU * fract(t);
    float along = radius * sin(angle);
    float across = radius * (1.0 - cos(angle));
    origin = start;
    pos = start + tangent * along + bend * across;

    // Let the lens sway with the orbit. Both harmonics vanish at speed zero.
    float wobble = 0.3 * radius * sin(2.0 * angle);
    dir = (tangent + bend * along + lift * wobble) * inversesqrt(1.0 + along * along + wobble * wobble);

    vec3 worldUp = vec3(0.0, 1.0, 0.0);
    vec3 right = normalize(cross(worldUp, dir));
    up = normalize(cross(dir, right));
    
    // Add slight roll for dynamism
    float roll = 0.05 * along;
    vec3 rollRight = right * cos(roll) + up * sin(roll);
    up = normalize(cross(rollRight, dir));
}

// ============================================================================
// MANDELBULB - Distance estimator with orbit trap
// ============================================================================

struct FractalResult {
    float dist;
    float trap;
    float iterRatio;
};

FractalResult mandelbulb(vec3 pos, float n, int maxIter, float bail) {
    FractalResult result;
    vec3 z = pos;
    float dr = 1.0;
    float r = 0.0;
    float trap = 1e10;
    float iter = 0.0;
    
    for (int i = 0; i < maxIter; i++) {
        r = length(z);
        if (r > bail) break;
        
        trap = min(trap, r);
        
        float theta = acos(z.z / r);
        float phi = atan(z.y, z.x);
        
        dr = pow(r, n - 1.0) * n * dr + 1.0;
        
        float zr = pow(r, n);
        float newTheta = theta * n;
        float newPhi = phi * n;
        
        z = zr * vec3(
            sin(newTheta) * cos(newPhi),
            sin(newTheta) * sin(newPhi),
            cos(newTheta)
        );
        z += pos;
        
        iter += 1.0;
    }
    
    result.dist = 0.5 * log(r) * r / dr;
    result.trap = trap;
    result.iterRatio = iter / float(maxIter);
    return result;
}

// ============================================================================
// MANDELBOX - Distance estimator
// ============================================================================

vec3 boxFold(vec3 z, float foldLimit) {
    return clamp(z, -foldLimit, foldLimit) * 2.0 - z;
}

FractalResult mandelbox(vec3 pos, float scale, int maxIter, float bail) {
    FractalResult result;
    vec3 z = pos;
    float dr = 1.0;
    float trap = 1e10;
    float iter = 0.0;
    
    float foldLimit = 1.0;
    float minRadius2 = 0.25;
    float fixedRadius2 = 1.0;
    
    for (int i = 0; i < maxIter; i++) {
        z = boxFold(z, foldLimit);
        
        float r2 = dot(z, z);
        if (r2 < minRadius2) {
            float factor = fixedRadius2 / minRadius2;
            z *= factor;
            dr *= factor;
        } else if (r2 < fixedRadius2) {
            float factor = fixedRadius2 / r2;
            z *= factor;
            dr *= factor;
        }
        
        z = z * scale + pos;
        dr = dr * abs(scale) + 1.0;
        
        float planeTrap = min(min(abs(z.x), abs(z.y)), abs(z.z));
        trap = min(trap, planeTrap);
        
        iter += 1.0;
        
        if (length(z) > bail) break;
    }
    
    float r = length(z);
    result.dist = r / abs(dr);
    result.trap = trap;
    result.iterRatio = iter / float(maxIter);
    return result;
}

// ============================================================================
// UNIFIED FRACTAL INTERFACE
// ============================================================================

FractalResult computeFractal(vec3 p) {
    if (noiseType == 0) {
        return mandelbulb(p, power, iterations, bailout);
    } else {
        return mandelbox(p, power, iterations, bailout);
    }
}

vec3 computeGradient(vec3 p, float eps) {
    float d0 = computeFractal(p).dist;
    float dx = computeFractal(p + vec3(eps, 0.0, 0.0)).dist;
    float dy = computeFractal(p + vec3(0.0, eps, 0.0)).dist;
    float dz = computeFractal(p + vec3(0.0, 0.0, eps)).dist;
    return vec3(dx - d0, dy - d0, dz - d0) / eps;
}

// ============================================================================
// COLLISION AVOIDANCE - Push camera away from surfaces
// ============================================================================

vec3 applyCollisionAvoidance(vec3 pos) {
    FractalResult fr = computeFractal(pos);
    
    if (fr.dist < SAFETY_RADIUS) {
        vec3 grad = computeGradient(pos, 0.01);
        vec3 pushDir = normalize(grad + vec3(1e-6));
        float pushDist = SAFETY_RADIUS - fr.dist;
        pos += pushDir * pushDist * 1.5;  // Extra margin
    }
    
    return pos;
}

// Filter the Mandelbox collision field in space. A tiny gradient can reverse
// between adjacent samples and send a full push in the opposite direction.
vec3 collisionOffset(vec3 p) {
    return applyCollisionAvoidance(p) - p;
}

vec3 cameraPosition(vec3 pos, vec3 origin) {
    vec3 center = applyCollisionAvoidance(noiseType == 0 ? pos : origin);
    if (noiseType == 0) return center;

    // The support spans twice the maximum push. The squared axis weights
    // sum to less than one over the orbit and vanish smoothly on each plane.
    float span = 3.0 * SAFETY_RADIUS;
    vec3 delta = pos - origin;
    vec3 axis = sign(delta) * span;
    vec3 scaled = delta / span;
    vec3 weights = scaled * scaled;
    vec3 offset = center - origin;
    vec3 dx = collisionOffset(origin + vec3(axis.x, 0.0, 0.0));
    vec3 dy = collisionOffset(origin + vec3(0.0, axis.y, 0.0));
    vec3 dz = collisionOffset(origin + vec3(0.0, 0.0, axis.z));
    return center + delta + (dx - offset) * weights.x
                          + (dy - offset) * weights.y
                          + (dz - offset) * weights.z;
}

// ============================================================================
// MAIN
// ============================================================================

void main() {
    vec2 globalCoord = gl_FragCoord.xy + tileOffset;
    int volSize = volumeSize;
    float volSizeF = float(volSize);
    
    // Atlas coordinates -> 3D voxel coordinates
    ivec2 pixelCoord = ivec2(gl_FragCoord.xy);
    int vx = pixelCoord.x;
    int vy = pixelCoord.y % volSize;
    int vz = pixelCoord.y / volSize;
    
    // Bounds check
    if (vx >= volSize || vy >= volSize || vz >= volSize) {
        fragColor = vec4(0.0);
        geoOut = vec4(0.5, 0.5, 0.5, 0.0);
        return;
    }
    
    // Get camera state
    vec3 camPos, camDir, camUp, origin;
    getCameraState(time, camPos, camDir, camUp, origin);
    
    // Apply collision avoidance
    camPos = cameraPosition(camPos, origin);
    
    // Build camera basis
    vec3 camRight = normalize(cross(camDir, camUp));
    camUp = normalize(cross(camRight, camDir));
    
    // Convert voxel coords to normalized coords [-1, 1]^3
    vec3 normalizedCoord = (vec3(float(vx), float(vy), float(vz)) / (volSizeF - 1.0)) * 2.0 - 1.0;
    
    // VOI centered on camera, looking forward
    float halfExtent = voiSize * 0.5;
    vec3 voiOffset = camDir * halfExtent;  // Center VOI ahead of camera
    
    vec3 worldPos = camPos + voiOffset
                  + camRight * normalizedCoord.x * halfExtent
                  + camUp * normalizedCoord.y * halfExtent
                  + camDir * normalizedCoord.z * halfExtent;
    
    // Compute fractal
    FractalResult fr = computeFractal(worldPos);
    
    // Distance to density mapping
    float dist = fr.dist;
    float normalizedDist = 1.0 - clamp(dist * 2.0 + 0.5, 0.0, 1.0);
    
    float trap = clamp(fr.trap * 0.5, 0.0, 1.0);
    float iterRatio = fr.iterRatio;
    
    // Compute normal from gradient
    float eps = 0.02;
    vec3 gradient = computeGradient(worldPos, eps);
    vec3 normal = normalize(gradient + vec3(1e-6));
    
    // Output
    fragColor = vec4(normalizedDist, trap, iterRatio, 1.0);
    geoOut = vec4(normal * 0.5 + 0.5, normalizedDist);
}
