/*
 * Lens Warp - Noise-driven radial lens distortion
 * Follows filter/warp pattern: Perlin noise displacement with singularity mask
 */

#ifdef GL_ES
precision highp float;
precision highp int;
#endif

#include "shared/hash.glsl"

uniform sampler2D inputTex;
uniform vec2 resolution;
uniform vec2 tileOffset;
uniform vec2 fullResolution;
uniform float time;
uniform float displacement;
uniform float speed;
uniform bool antialias;

out vec4 fragColor;

#define PI 3.14159265359
#define TAU 6.28318530718

// Integer PCG PRNG via shared/hash.glsl
vec3 prng_i32(ivec3 p) {
    uvec3 folded = uvec3(
        p.x >= 0 ? uint(p.x) * 2u : uint(-p.x) * 2u + 1u,
        p.y >= 0 ? uint(p.y) * 2u : uint(-p.y) * 2u + 1u,
        p.z >= 0 ? uint(p.z) * 2u : uint(-p.z) * 2u + 1u
    );
    uvec3 h = nm_pcg3d(folded);
    return vec3(nm_hash_to_unorm(h.x), nm_hash_to_unorm(h.y), nm_hash_to_unorm(h.z));
}

float smootherstep(float x) {
    return x * x * x * (x * (x * 6.0 - 15.0) + 10.0);
}

float smoothlerp(float x, float a, float b) {
    return a + smootherstep(x) * (b - a);
}

float grid(vec2 st, ivec2 cell, float loopT) {
    float angle = prng_i32(ivec3(cell, 1)).r * TAU;
    angle += loopT * TAU * speed;
    vec2 gradient = vec2(cos(angle), sin(angle));
    vec2 dist = st - vec2(cell);
    return dot(gradient, dist);
}

float perlinNoise(vec2 st, vec2 noiseScale, float loopT) {
    st *= noiseScale;
    vec2 cell = floor(st);
    ivec2 cellI = ivec2(cell);
    float tl = grid(st, cellI, loopT);
    float tr = grid(st, cellI + ivec2(1, 0), loopT);
    float bl = grid(st, cellI + ivec2(0, 1), loopT);
    float br = grid(st, cellI + ivec2(1, 1), loopT);
    float upper = smoothlerp(st.x - cell.x, tl, tr);
    float lower = smoothlerp(st.x - cell.x, bl, br);
    float val = smoothlerp(st.y - cell.y, upper, lower);
    return val * 0.5 + 0.5;
}

void main() {
    vec2 fullRes = fullResolution.x > 0.0 ? fullResolution : resolution;
    float aspectRatio = fullRes.x / fullRes.y;
    vec2 uv = (gl_FragCoord.xy + tileOffset) / fullRes;
    float loopT = fract(time);

    // Clamp displacement to stay within overlap and avoid seams
    float maxDisplacementUV = 256.0 / fullRes.x;
    float clampedDisplacement = clamp(displacement, -maxDisplacementUV, maxDisplacementUV);

    // Singularity mask: distance from center, pow(5)
    // Concentrates warp at edges, center stays stable
    vec2 delta = abs(uv - vec2(0.5));
    vec2 scaled = vec2(delta.x * aspectRatio, delta.y);
    float maxRadius = length(vec2(aspectRatio * 0.5, 0.5));
    float mask = pow(clamp(length(scaled) / maxRadius, 0.0, 1.0), 5.0);

    // Two independent Perlin noise fields for X and Y displacement
    vec2 noiseCoord = uv * vec2(aspectRatio, 1.0);
    float noiseX = perlinNoise(noiseCoord + 42.0, vec2(2.0), loopT);
    float noiseY = perlinNoise(noiseCoord + 97.0, vec2(2.0), loopT);

    // Apply displacement, masked to edges
    uv.x += (noiseX - 0.5) * clampedDisplacement * mask;
    uv.y += (noiseY - 0.5) * clampedDisplacement * mask;

    // Wrap (mirror)
    uv = abs(mod(uv + 1.0, 2.0) - 1.0);

    // Convert to local UV for tile-aware sampling
    vec2 localUV = (uv * fullRes - tileOffset) / resolution;
    localUV = clamp(localUV, 0.0, 1.0);

    if (antialias) {
        vec2 dx = dFdx(uv);
        vec2 dy = dFdy(uv);
        vec4 col = vec4(0.0);
        
        vec2 sUV = ((uv + dx * -0.375 + dy * -0.125) * fullRes - tileOffset) / resolution;
        col += texture(inputTex, clamp(sUV, 0.0, 1.0));
        
        sUV = ((uv + dx *  0.125 + dy * -0.375) * fullRes - tileOffset) / resolution;
        col += texture(inputTex, clamp(sUV, 0.0, 1.0));
        
        sUV = ((uv + dx *  0.375 + dy *  0.125) * fullRes - tileOffset) / resolution;
        col += texture(inputTex, clamp(sUV, 0.0, 1.0));
        
        sUV = ((uv + dx * -0.125 + dy *  0.375) * fullRes - tileOffset) / resolution;
        col += texture(inputTex, clamp(sUV, 0.0, 1.0));
        
        fragColor = col * 0.25;
    } else {
        fragColor = texture(inputTex, localUV);
    }
}