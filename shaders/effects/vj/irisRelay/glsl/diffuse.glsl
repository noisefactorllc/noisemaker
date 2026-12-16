#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D hotTex;
out vec4 fragColor;

vec4 fetchPixel(highp sampler2D tex, vec2 p, vec2 dims) {
    return texelFetch(tex, ivec2(clamp(p, vec2(0.0), dims - vec2(1.0))), 0);
}

void main() {
    // Two scales of veiling light and a narrow diffraction streak.
    vec2 dims = vec2(textureSize(hotTex, 0));
    vec2 center = floor(gl_FragCoord.xy);
    vec4 light = vec4(0.0);
    float mass = 0.0;
    float footprint = 0.83;
    for (int j = -2; j <= 2; j++) {
        for (int i = -2; i <= 2; i++) {
            vec2 v = vec2(float(i), float(j));
            float weight = 1.0 / (1.0 + dot(v, v));
            light += fetchPixel(hotTex, center + v, dims) * weight;
            mass += weight;
        }
    }
    vec4 streak = vec4(0.0);
    for (int i = 1; i <= 6; i++) {
        float d = float(i);
        vec2 offset = vec2(floor(0.5 + d * (0.62 + d * 0.36)), 0.0);
        vec4 pair = fetchPixel(hotTex, center + offset, dims)
            + fetchPixel(hotTex, center - offset, dims);
        streak += pair / (1.0 + d);
        footprint += 0.108 / (1.0 + d);
    }
    fragColor = (0.83 * light / mass + 0.054 * streak) / footprint;
}
