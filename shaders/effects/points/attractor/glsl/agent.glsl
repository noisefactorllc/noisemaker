#version 300 es
precision highp float;
precision highp sampler2D;
precision highp int;

uniform float particleDepth;

// Standard uniforms
uniform float time;
uniform vec2 resolution;
uniform int seed;

// Effect parameters
uniform int attractor;
uniform float speed;

// Input textures
uniform sampler2D xyzTex;
uniform sampler2D velTex;
uniform sampler2D rgbaTex;

// MRT outputs
layout(location = 0) out vec4 outXYZ;
layout(location = 1) out vec4 outVel;
layout(location = 2) out vec4 outRGBA;

uniform sampler2D diffuseTex;
uniform float diffuseActive;

vec4 selectedDiffuse(vec2 uv) {
    ivec2 size = textureSize(diffuseTex, 0);
    ivec2 pixel = clamp(ivec2(clamp(uv, vec2(0.0), vec2(0.999999)) * vec2(size)), ivec2(0), size - 1);
    return texelFetch(diffuseTex, pixel, 0);
}

uniform sampler2D baseColorTex;  // Agent color kept while a diffuse map is active
layout(location = 3) out vec4 outBaseColor;

// The agent's color without a diffuse map. baseColorTex keeps it (alpha > 0)
// while a diffuse map is active and is cleared otherwise.
vec4 baseColor(ivec2 coord, vec4 col) {
    vec4 kept = texelFetch(baseColorTex, coord, 0);
    return kept.a == 0.0 ? col : kept;
}

vec4 keptBaseColor(vec4 base) {
    return diffuseActive > 0.5 ? vec4(base.rgb, max(base.a, 1.0 / 255.0)) : vec4(0.0);
}

// Integer-based hash for cross-platform determinism
uint hash_uint(uint seed) {
    uint state = seed * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

float hash(uint seed) {
    return float(hash_uint(seed)) / 4294967295.0;
}

// Lorenz attractor (classic butterfly)
vec3 lorenz(vec3 p) {
    float sigma = 10.0;
    float rho = 28.0;
    float beta = 8.0 / 3.0;
    return vec3(
        sigma * (p.y - p.x),
        p.x * (rho - p.z) - p.y,
        p.x * p.y - beta * p.z
    );
}

// Rössler attractor (spiral)
vec3 rossler(vec3 p) {
    float a = 0.2;
    float b = 0.2;
    float c = 5.7;
    return vec3(
        -p.y - p.z,
        p.x + a * p.y,
        b + p.z * (p.x - c)
    );
}

// Aizawa attractor (torus-like)
vec3 aizawa(vec3 p) {
    float a = 0.95;
    float b = 0.7;
    float c = 0.6;
    float d = 3.5;
    float e = 0.25;
    float f = 0.1;
    return vec3(
        (p.z - b) * p.x - d * p.y,
        d * p.x + (p.z - b) * p.y,
        c + a * p.z - (p.z * p.z * p.z) / 3.0 - (p.x * p.x + p.y * p.y) * (1.0 + e * p.z) + f * p.z * p.x * p.x * p.x
    );
}

// Thomas attractor (cyclically symmetric)
vec3 thomas(vec3 p) {
    float b = 0.208186;
    return vec3(
        sin(p.y) - b * p.x,
        sin(p.z) - b * p.y,
        sin(p.x) - b * p.z
    );
}

// Halvorsen attractor (3-fold symmetric)
vec3 halvorsen(vec3 p) {
    float a = 1.89;
    return vec3(
        -a * p.x - 4.0 * p.y - 4.0 * p.z - p.y * p.y,
        -a * p.y - 4.0 * p.z - 4.0 * p.x - p.z * p.z,
        -a * p.z - 4.0 * p.x - 4.0 * p.y - p.x * p.x
    );
}

// Chen attractor (double scroll)
vec3 chen(vec3 p) {
    float a = 40.0;
    float b = 3.0;
    float c = 28.0;
    return vec3(
        a * (p.y - p.x),
        (c - a) * p.x - p.x * p.z + c * p.y,
        p.x * p.y - b * p.z
    );
}

// Dadras attractor (4-wing)
vec3 dadras(vec3 p) {
    float a = 3.0;
    float b = 2.7;
    float c = 1.7;
    float d = 2.0;
    float e = 9.0;
    return vec3(
        p.y - a * p.x + b * p.y * p.z,
        c * p.y - p.x * p.z + p.z,
        d * p.x * p.y - e * p.z
    );
}

vec3 derivative(vec3 p, int type) {
    vec3 dp;
    if (type == 0) dp = lorenz(p);
    else if (type == 1) dp = rossler(p);
    else if (type == 2) dp = aizawa(p);
    else if (type == 3) dp = thomas(p);
    else if (type == 4) dp = halvorsen(p);
    else if (type == 5) dp = chen(p);
    else dp = dadras(p);
    
    return dp;
}

void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    ivec2 texSize = textureSize(xyzTex, 0);
    int stateSize = texSize.x;
    
    // Read current state
    vec4 pos = texelFetch(xyzTex, coord, 0);
    vec4 vel = texelFetch(velTex, coord, 0);
    vec4 col = texelFetch(rgbaTex, coord, 0);
    
    uint agentSeed = uint(coord.x + coord.y * stateSize) + uint(seed);
    
    if (pos.w < 0.5) {
        outXYZ = pos;
        outVel = vel;
        outRGBA = col;
        outBaseColor = keptBaseColor(baseColor(coord, col));
        return;
    }

    // Integrate in each system's natural units. The common position
    // remains centered for the renderer and for downstream behaviors.
    bool volume = particleDepth > 0.0;
    float dt = speed * 0.01;
    bool restart = pos.w > 1.5;
    vec3 nextPos;
    if (volume) {
        vec3 center;
        float span;
        vec3 origin;
        vec3 extent;
        if (attractor == 0) { // Lorenz
            center = vec3(0.0, 0.0, 25.0);
            span = 65.0;
            origin = center;
            extent = vec3(20.0, 20.0, 30.0);
        } else if (attractor == 1) { // Rossler
            center = vec3(0.0, 0.0, 10.0);
            span = 40.0;
            origin = vec3(0.0, 0.0, 2.0);
            extent = vec3(16.0, 16.0, 4.0);
        } else if (attractor == 2) { // Aizawa
            center = vec3(0.0, 0.0, 0.5);
            span = 4.0;
            origin = center;
            extent = vec3(1.4, 1.4, 1.4);
        } else if (attractor == 3) { // Thomas
            center = vec3(0.0, 0.0, 0.0);
            span = 10.0;
            origin = center;
            extent = vec3(7.0, 7.0, 7.0);
        } else if (attractor == 4) { // Halvorsen
            center = vec3(-2.0, -2.0, -2.0);
            span = 24.0;
            origin = vec3(-1.0, -1.0, -1.0);
            extent = vec3(5.0, 5.0, 5.0);
        } else if (attractor == 5) { // Chen
            center = vec3(0.0, 0.0, 26.0);
            span = 78.0;
            origin = vec3(0.0, 0.0, 25.0);
            extent = vec3(20.0, 20.0, 30.0);
        } else { // Dadras
            center = vec3(0.0, 0.0, 0.0);
            span = 36.0;
            origin = center;
            extent = vec3(7.0, 7.0, 7.0);
        }
        vec3 offset = vec3(0.5, 0.5, 0.0);
        vec3 unit = vec3(1.0, 1.0, particleDepth);
        vec3 local = (pos.xyz - offset) / unit;
        vec3 p = origin + local * extent;
        if (!restart) {
            // Midpoint integration keeps the fast attractors stable.
            vec3 previous = center + local * span;
            vec3 mid = previous + derivative(previous, attractor) * (dt * 0.5);
            p = previous + derivative(mid, attractor) * dt;
        }
        if (!(length(p - center) <= 2.0 * span)) {
            uint key = agentSeed + uint(fract(time) * 1000.0);
            p = origin + (vec3(hash(key), hash(key + 1u), hash(key + 2u)) - vec3(0.5)) * extent;
            restart = true;
        }
        nextPos = offset + (p - center) / span * unit;
    } else {
        nextPos = pos.xyz + derivative(pos.xyz, attractor) * dt;
        restart = restart || !(length(nextPos) <= 1000.0);
        if (restart) {
            uint key = agentSeed + uint(fract(time) * 1000.0);
            nextPos = vec3((hash(key) - 0.5) * 20.0, (hash(key + 1u) - 0.5) * 20.0, hash(key + 2u) * 30.0 + 10.0);
        }
    }
    vec3 velocity = (nextPos - pos.xyz) * 60.0;
    if (restart) { velocity = vec3(0.0); }
    vec4 base = pos.w > 1.5 ? col : baseColor(coord, col);
    outXYZ = vec4(nextPos, pos.w);
    outVel = vec4(velocity, vel.w);
    outRGBA = diffuseActive > 0.5 ? selectedDiffuse(fract(nextPos.xy)) : base;
    outBaseColor = keptBaseColor(base);
}
