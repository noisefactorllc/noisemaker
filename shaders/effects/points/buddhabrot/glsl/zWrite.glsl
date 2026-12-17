#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform float time;
uniform int mode;
uniform int minIter;
uniform int maxIter;
uniform sampler2D xyzTex;
uniform sampler2D velTex;
uniform sampler2D orbitTex;
out vec4 fragColor;

uint hash_uint(uint s) {
    uint state = s * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

float hash(uint s) {
    return float(hash_uint(s)) / 4294967295.0;
}

bool inMandelbrotInterior(float cRe, float cIm) {
    float y2 = cIm * cIm;
    float q = (cRe - 0.25) * (cRe - 0.25) + y2;
    if (q * (q + (cRe - 0.25)) <= 0.25 * y2) return true;
    float xp1 = cRe + 1.0;
    return xp1 * xp1 + y2 <= 0.0625;
}

vec4 advanceOrbit() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    uint slot = uint(coord.x + coord.y * textureSize(xyzTex, 0).x);
    vec4 pos = texelFetch(xyzTex, coord, 0);
    float variation = texelFetch(velTex, coord, 0).w;
    vec4 previous = texelFetch(orbitTex, coord, 0);
    // XY stores the current complex value. Pack limit and iteration
    // exactly in Z. W holds the birth salt plus one (zero means empty).
    if (pos.w < 0.5) { return vec4(0.0); }
    bool activeOrbit = pos.w < 1.5 && previous.w > 0.0;
    uint salt = uint(fract(time) * 65536.0) ^ uint((variation + 0.5) * 65535.0);
    if (activeOrbit) { salt = uint(previous.w - 1.0); }
    uint key = hash_uint(slot) ^ salt;
    float cRe = hash(key) * 3.5 - 2.5;
    float cIm = hash(key + 1u) * 3.0 - 1.5;
    if (activeOrbit) {
        float end = floor(previous.z / 4096.0);
        float stepIndex = previous.z - end * 4096.0 + 8.0;
        if (stepIndex >= end) { return vec4(0.0); }
        vec2 value = previous.xy;
        for (int i = 0; i < 8; i++) {
            value = vec2(value.x * value.x - value.y * value.y + cRe, 2.0 * value.x * value.y + cIm);
        }
        return vec4(value, previous.z + 8.0, previous.w);
    }
    float birth = float(salt + 1u);
    if (mode == 0 && inMandelbrotInterior(cRe, cIm)) { return vec4(0.0); }

    int limit = min(maxIter, 2048);
    vec2 z = vec2(0.0);
    for (int i = 0; i < limit; i++) {
        z = vec2(z.x * z.x - z.y * z.y + cRe, 2.0 * z.x * z.y + cIm);
        if (dot(z, z) > 4.0) {
            if (mode == 0 && i + 1 >= minIter) { return vec4(cRe, cIm, 4096.0 * float(i + 1) + 1.0, birth); }
            return vec4(0.0);
        }
    }
    if (mode != 0) { return vec4(cRe, cIm, 4096.0 * float(limit) + 1.0, birth); }
    return vec4(0.0);
}

void main() {
    fragColor = advanceOrbit();
}
