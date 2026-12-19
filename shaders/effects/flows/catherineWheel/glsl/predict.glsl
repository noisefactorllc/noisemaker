#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform float motion;
uniform sampler2D velocityTex;
uniform sampler2D dyeTex;
out vec4 fragColor;

// Surface textures use nearest sampling. Interpolate explicitly so even
// a displacement smaller than half a cell transports the fluid.
vec2 flowAt(vec2 p, vec2 size) {
    vec2 q = clamp(p - vec2(0.5), vec2(0.0), size - vec2(1.0));
    ivec2 a = ivec2(floor(q));
    ivec2 b = min(a + ivec2(1), ivec2(size) - ivec2(1));
    vec2 f = fract(q);
    vec2 first = mix(texelFetch(velocityTex, a, 0).xy, texelFetch(velocityTex, ivec2(b.x, a.y), 0).xy, f.x);
    vec2 last = mix(texelFetch(velocityTex, ivec2(a.x, b.y), 0).xy, texelFetch(velocityTex, b, 0).xy, f.x);
    return mix(first, last, f.y);
}

// Reconstruct the collocated transport velocity from the staggered faces.
// The implicit west and south faces have zero normal velocity.
vec2 displacement(vec2 uv) {
    vec2 size = vec2(textureSize(velocityTex, 0));
    vec2 p = uv * size;
    float x = flowAt(p - vec2(0.5, 0.0), size).x;
    float y = flowAt(p - vec2(0.0, 0.5), size).y;
    return vec2(x, y) * min(p, vec2(1.0)) * motion / size;
}

vec4 previousInk(vec2 p, vec2 size) {
    vec2 q = clamp(p - vec2(0.5), vec2(0.0), size - vec2(1.0));
    ivec2 a = ivec2(floor(q));
    ivec2 b = min(a + ivec2(1), ivec2(size) - ivec2(1));
    vec2 f = fract(q);
    vec4 first = mix(texelFetch(dyeTex, a, 0), texelFetch(dyeTex, ivec2(b.x, a.y), 0), f.x);
    vec4 last = mix(texelFetch(dyeTex, ivec2(a.x, b.y), 0), texelFetch(dyeTex, b, 0), f.x);
    return mix(first, last, f.y);
}

vec4 renderAt(vec2 coord) {
    vec2 size = vec2(textureSize(dyeTex, 0));
    vec2 uv = coord / size;
    return previousInk(coord - displacement(uv) * size, size);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
