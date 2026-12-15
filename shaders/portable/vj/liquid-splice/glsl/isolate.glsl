#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D sceneTex;
out vec4 fragColor;

vec4 fetchPixel(highp sampler2D tex, vec2 p, vec2 dims) {
    return texelFetch(tex, ivec2(clamp(p, vec2(0.0), dims - vec2(1.0))), 0);
}

void main() {
    // Derive every footprint from its pixel center, including odd output sizes.
    vec2 dims = vec2(textureSize(sceneTex, 0));
    vec2 extent = max(vec2(1.0), floor(dims * 0.125));
    vec2 pos = floor(gl_FragCoord.xy * dims / extent);
    vec3 sum = vec3(0.0);
    // Only covered emitters scatter light. A uniform fade must keep its color.
    float coverage = 0.0;
    for (int j = -4; j < 4; j++) {
        for (int i = -4; i < 4; i++) {
            vec2 offset = vec2(float(i), float(j));
            vec4 hit = fetchPixel(sceneTex, pos + offset, dims);
            float energy = max(hit.r, max(hit.g, hit.b));
            coverage += hit.a;
            sum += hit.rgb * hit.a * smoothstep(0.58, 2.15, energy);
        }
    }
    fragColor = vec4(sum, coverage) * 0.015625;
}
