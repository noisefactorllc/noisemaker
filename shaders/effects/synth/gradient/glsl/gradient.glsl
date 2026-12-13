#version 300 es
precision highp float;

/*
 * Gradient generator shader.
 * Renders linear, radial, conic, and four corners gradients with rotation and repeat.
 */

uniform vec2 resolution;
uniform vec2 tileOffset;
uniform vec2 fullResolution;
uniform int gradientType;
uniform float rotation;
uniform int repeat;
uniform int colorCount;
uniform vec3 color1;
uniform vec3 color2;
uniform vec3 color3;
uniform vec3 color4;
uniform int seed;
uniform float time;
uniform float speed;

out vec4 fragColor;

#define PI 3.14159265359
#define TAU 6.28318530718

vec2 rotate2D(vec2 st, float angle) {
    float aspectRatio = fullResolution.x / fullResolution.y;
    st.x *= aspectRatio;
    st -= vec2(aspectRatio * 0.5, 0.5);
    float c = cos(angle);
    float s = sin(angle);
    st = mat2(c, -s, s, c) * st;
    st += vec2(aspectRatio * 0.5, 0.5);
    st.x /= aspectRatio;
    return st;
}

vec3 getColor(int idx) {
    if (idx == 0) return color1;
    if (idx == 1) return color2;
    if (idx == 2) return color3;
    return color4;
}

// Blend colors based on a 0-1 parameter t, cycling through colorCount colors
vec3 blendColors(float t) {
    t = fract(t);
    float segment = t * float(colorCount);
    int idx = int(floor(segment));
    float localT = fract(segment);
    int next = idx + 1;
    if (next >= colorCount) next = 0;
    return mix(getColor(idx), getColor(next), localT);
}

#include "shared/hash.glsl"

// Integer PCG PRNG (Section 12.5): lattice hashes take ivec3 inputs so WebGL2
// and WebGPU agree bit-for-bit; the fold keeps negative cells unique.
vec3 prng_i32(ivec3 p) {
    uvec3 folded = uvec3(
        p.x >= 0 ? uint(p.x) * 2u : uint(-p.x) * 2u + 1u,
        p.y >= 0 ? uint(p.y) * 2u : uint(-p.y) * 2u + 1u,
        p.z >= 0 ? uint(p.z) * 2u : uint(-p.z) * 2u + 1u
    );
    return vec3(nm_pcg3d(folded)) / float(0xffffffffu);
}

// Value noise using PCG
float hash2D(ivec2 p) {
    return prng_i32(ivec3(p, seed)).x;
}

float valueNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);

    float a = hash2D(ivec2(i));
    float b = hash2D(ivec2(i) + ivec2(1, 0));
    float c = hash2D(ivec2(i) + ivec2(0, 1));
    float d = hash2D(ivec2(i) + ivec2(1, 1));

    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbmNoise(vec2 p) {
    float sum = 0.0;
    float amp = 0.5;
    float freq = 1.0;
    float maxVal = 0.0;
    for (int i = 0; i < 4; i++) {
        sum += valueNoise(p * freq) * amp;
        maxVal += amp;
        freq *= 2.0;
        amp *= 0.5;
    }
    return sum / maxVal;
}

void main() {
    vec2 globalCoord = gl_FragCoord.xy + tileOffset;
    vec2 st = globalCoord / fullResolution;
    float aspectRatio = fullResolution.x / fullResolution.y;
    
    // Convert rotation from degrees to radians
    float angle = -rotation * PI / 180.0;
    
    // Apply rotation for linear and conic gradients
    vec2 rotatedSt = rotate2D(st, angle);
    
    // Centered coordinates for radial and conic
    vec2 centered = st - 0.5;
    centered.x *= aspectRatio;
    
    // Rotated centered for conic
    vec2 rotatedCentered = centered;
    float c = cos(angle);
    float s = sin(angle);
    rotatedCentered = mat2(c, -s, s, c) * centered;
    
    vec3 color;
    float t;
    float timeOffset = time * speed;

    if (gradientType == 0) {
        // Conic/angular gradient
        float a = atan(rotatedCentered.y, rotatedCentered.x);
        t = (a + PI) / TAU;
        t = fract(t * float(repeat) + timeOffset);
        color = blendColors(t);
    } else if (gradientType == 1) {
        // Diamond gradient - L1 distance with rotation
        t = abs(rotatedCentered.x) + abs(rotatedCentered.y);
        t = fract(t * float(repeat) + timeOffset);
        color = blendColors(t);
    } else if (gradientType == 2) {
        // Four corners - bilinear interpolation
        // 4: TL=c1 TR=c2 BL=c3 BR=c4
        // 3: TL=c1 TR=c2 BL=c3 BR=c3
        // 2: TL=c1 TR=c1 BL=c2 BR=c2
        vec2 cornerSt = rotate2D(st, angle);
        vec3 cTL = color1;
        vec3 cTR = colorCount >= 3 ? color2 : color1;
        vec3 cBL = colorCount >= 3 ? color3 : color2;
        vec3 cBR = colorCount >= 4 ? color4 : cBL;
        vec3 top = mix(cTL, cTR, cornerSt.x);
        vec3 bottom = mix(cBL, cBR, cornerSt.x);
        color = mix(bottom, top, cornerSt.y);
    } else if (gradientType == 3) {
        // Linear gradient along rotated y-axis
        t = rotatedSt.y;
        t = fract(t * float(repeat) + timeOffset);
        color = blendColors(t);
    } else if (gradientType == 4) {
        // Noise gradient with rotation
        vec2 noiseSt = rotatedCentered * 4.0;
        t = fbmNoise(noiseSt);
        t = fract(t * float(repeat) + timeOffset);
        color = blendColors(t);
    } else if (gradientType == 5) {
        // Radial gradient from center
        vec2 rotatedPoint = mat2(c, -s, s, c) * centered;
        float dist = length(rotatedPoint) * 2.0;
        t = dist;
        t = fract(t * float(repeat) + timeOffset);
        color = blendColors(t);
    } else if (gradientType == 6) {
        // Spiral gradient - angle + distance
        float a = atan(rotatedCentered.y, rotatedCentered.x);
        float dist = length(centered);
        t = fract(a / TAU + dist * 2.0);
        t = fract(t * float(repeat) + timeOffset);
        color = blendColors(t);
    }

    fragColor = vec4(color, 1.0);
}
