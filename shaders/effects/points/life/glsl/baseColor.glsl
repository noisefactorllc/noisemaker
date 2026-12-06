#version 300 es
precision highp float;
precision highp int;

// Particle Life base-color pass: preserve each live particle's birth color across frames
// so diffuseTex or useTypeColor overrides can restore it without exceeding 4 MRT draw buffers.
uniform sampler2D xyzTex;
uniform sampler2D rgbaTex;
uniform sampler2D baseColorTex;
uniform sampler2D inputTex;

out vec4 fragColor;

// Color render/pointsEmit gives an agent spawned at pos.
vec4 spawnColor(vec2 pos) {
    ivec2 dims = textureSize(inputTex, 0);
    vec4 sampled = texelFetch(inputTex, clamp(ivec2(pos * vec2(dims)), ivec2(0), dims - 1), 0);
    return sampled.a > 0.0 ? sampled : vec4(1.0);
}

// The agent's color without an override. baseColorTex keeps it (alpha > 0)
// across frames while alive and updates when an agent respawns at pos.
vec4 baseColor(ivec2 coord, vec4 rgba, vec2 pos) {
    vec4 kept = texelFetch(baseColorTex, coord, 0);
    if (kept.a == 0.0) return rgba;
    vec4 spawnDelta = abs(round(rgba * 255.0) - round(clamp(spawnColor(pos), 0.0, 1.0) * 255.0));
    return all(lessThanEqual(spawnDelta, vec4(1.0))) ? rgba : kept;
}

void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    vec4 xyz = texelFetch(xyzTex, coord, 0);
    if (xyz.w < 0.5) {
        fragColor = vec4(0.0);
        return;
    }
    vec4 rgba = texelFetch(rgbaTex, coord, 0);
    vec4 base = baseColor(coord, rgba, xyz.xy);
    fragColor = vec4(base.rgb, max(base.a, 1.0 / 255.0));
}
