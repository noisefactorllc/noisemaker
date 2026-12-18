#version 300 es
precision highp float;
precision highp sampler2D;
precision highp int;

uniform float particleDepth;
uniform int particleAdvanced;

// Standard uniforms
uniform vec2 resolution;
uniform float time;

// Physics parameters
uniform float gravity;
uniform float wind;
uniform float energy;
uniform float drag;
uniform float deviation;
uniform float wander;

// Input state from pipeline (from pointsEmit)
uniform sampler2D xyzTex;   // [x, y, z, alive]
uniform sampler2D velTex;   // [vx, vy, vz, seed]
uniform sampler2D rgbaTex;  // [r, g, b, a]

// Output state (MRT)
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
// while a diffuse map is active and is cleared otherwise. pointsEmit marks a
// freshly spawned agent with xyz.w > 1.5 so respawns take the new birth color
// without comparing rgba against inputTex.
vec4 baseColor(ivec2 coord, vec4 rgba, float alive) {
    if (alive > 1.5) return rgba;
    vec4 kept = texelFetch(baseColorTex, coord, 0);
    return kept.a == 0.0 ? rgba : kept;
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

// Smooth noise for wander perturbation
float noise2D(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);  // Smoothstep
    
    uint n = uint(i.x) + uint(i.y) * 57u;
    float a = hash(n);
    float b = hash(n + 1u);
    float c = hash(n + 57u);
    float d = hash(n + 58u);
    
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// Fractal noise for smoother motion
float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 3; i++) {
        v += a * noise2D(p);
        p *= 2.0;
        a *= 0.5;
    }
    return v;
}

void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    
    // Read input state from pipeline
    vec4 xyz = texelFetch(xyzTex, coord, 0);
    vec4 vel = texelFetch(velTex, coord, 0);
    vec4 rgba = texelFetch(rgbaTex, coord, 0);
    vec4 base = baseColor(coord, rgba, xyz.w);
    
    if (xyz.w < 0.5) {
        outXYZ = xyz;
        outVel = vel;
        outRGBA = rgba;
        outBaseColor = keptBaseColor(base);
        return;
    }

    // A direct writer may have placed a point outside the emitter box.
    // Preserve its frame and lifecycle when this modifier adds no motion.
    if (particleAdvanced != 0 && drag == 0.0 &&
        (energy == 0.0 || (wind == 0.0 && gravity == 0.0 && wander == 0.0))) {
        outXYZ = xyz;
        outVel = vel;
        outRGBA = diffuseActive > 0.5 ? selectedDiffuse(xyz.xy) : base;
        outBaseColor = keptBaseColor(base);
        return;
    }

    // Integrate one fixed tick. Shared velocity is in normalized units per
    // second.
    // Keep the established planar deviation curve. In a volume use the
    // centered seed so grains can fan out without reversing gravity.
    float variation = 1.0 + (particleDepth > 0.0 ? vel.w : vel.w - 0.5) * deviation * 2.0;
    float phase = time * 6.28318530718;
    vec3 drift;
    if (particleDepth > 0.0) {
        // Two periodic ABC flows. Each component depends only on the
        // other coordinates, so the spatial divergence is zero.
        vec3 q = xyz.xyz * 6.28318530718;
        vec3 p = q + vec3(phase, -phase, phase);
        vec3 fine = q * 3.0 - vec3(phase, phase, -phase);
        drift = (sin(p.zxy) + cos(p.yzx)) * 0.64
              + (cos(fine.zxy) - sin(fine.yzx)) * 0.22;
    } else {
        float angle = fbm(xyz.xy * 2.0 + vec2(cos(phase) - 1.0, sin(phase)) * 0.5) * 12.56637;
        drift = vec3(cos(angle), sin(angle), 0.0);
    }
    vec3 impulse = (vec3(wind, -gravity, 0.0) * 0.01 + drift * (wander * 0.002)) * (energy * variation);
    vec3 stepVelocity = (vel.xyz / 60.0 + impulse) * (1.0 - drag);
    if (particleDepth <= 0.0) { stepVelocity.z = 0.0; }
    // An upstream integrator has already displaced the particle. Apply
    // only the difference so a force-free modifier preserves its path.
    vec3 consumed = particleAdvanced != 0 ? vel.xyz / 60.0 : vec3(0.0);
    vec3 nextPos = xyz.xyz + (stepVelocity - consumed);
    bool outside = nextPos.x < 0.0 || nextPos.x > 1.0 || nextPos.y < 0.0 || nextPos.y > 1.0
        || (particleDepth > 0.0 && abs(nextPos.z) > particleDepth * 0.5);
    outXYZ = vec4(nextPos, outside ? 0.0 : xyz.w);
    outVel = vec4(stepVelocity * 60.0, vel.w);
    outRGBA = diffuseActive > 0.5 ? selectedDiffuse(nextPos.xy) : base;
    outBaseColor = keptBaseColor(base);
}
