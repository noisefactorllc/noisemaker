#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D pressureTex;
out vec4 fragColor;

// Warm-started, damped Jacobi. Replicating the boundary pressure gives
// zero normal gradient, matching the closed walls in the velocity pass.
vec4 renderAt(vec2 coord) {
    ivec2 p = ivec2(coord);
    ivec2 hi = textureSize(pressureTex, 0) - ivec2(1);
    ivec2 dx = ivec2(1, 0);
    ivec2 dy = ivec2(0, 1);
    vec2 here = texelFetch(pressureTex, p, 0).xy;
    float left = texelFetch(pressureTex, max(p - dx, ivec2(0)), 0).x;
    float right = texelFetch(pressureTex, min(p + dx, hi), 0).x;
    float below = texelFetch(pressureTex, max(p - dy, ivec2(0)), 0).x;
    float above = texelFetch(pressureTex, min(p + dy, hi), 0).x;
    float nextValue = ((left + right) + (below + above) - here.y) * 0.25;
    return vec4(mix(here.x, nextValue, 0.84), here.y, 0.0, 1.0);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
