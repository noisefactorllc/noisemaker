#version 300 es
precision highp float;
precision highp sampler2D;
precision highp int;

uniform float particleDepth;

// Effect parameters
uniform float centerX;
uniform float centerY;
uniform float zoom;

// Input textures
uniform sampler2D xyzTex;
uniform sampler2D velTex;
uniform sampler2D orbitTex;
uniform sampler2D rgbaTex;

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

vec2 complexToScreen(vec2 z) {
    return vec2(
        (z.y - centerY) * zoom * zoom * 0.2 + 0.5,
        (centerX - z.x) * zoom * zoom * 0.2 + 0.5
    );
}

void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);

    vec4 pos = texelFetch(xyzTex, coord, 0);
    vec4 vel = texelFetch(velTex, coord, 0);
    vec4 col = texelFetch(rgbaTex, coord, 0);

    vec4 orbit = texelFetch(orbitTex, coord, 0);
    vec4 rest = vec4(0.0, 0.0, 0.0, vel.w);
    if (orbit.w <= 0.0) {
        outXYZ = vec4(pos.xyz, 0.0);
        outVel = rest;
        outRGBA = vec4(0.0);
        outBaseColor = vec4(0.0);
        return;
    }

    // Discrete orbit samples have no continuous momentum. Spread their
    // progress across depth without feeding the complex state to forces.
    float limit = floor(orbit.z / 4096.0);
    float progress = orbit.z - limit * 4096.0;
    vec2 screen = complexToScreen(orbit.xy);
    float depth = particleDepth * (progress / limit - 0.5);
    vec4 birth = particleDepth > 0.0 ? col : vec4(0.03, 0.03, 0.03, 1.0);
    vec4 base = progress == 1.0 ? birth : baseColor(coord, col);
    vec4 tint = selectedDiffuse(screen);
    outXYZ = vec4(screen, depth, pos.w);
    outVel = rest;
    outRGBA = diffuseActive > 0.5 ? vec4(tint.rgb * (particleDepth > 0.0 ? 1.0 : 0.03), particleDepth > 0.0 ? tint.a : 1.0) : base;
    outBaseColor = keptBaseColor(base);
}
