#version 300 es

precision highp float;
precision highp int;

// Reverb effect: blend input with multiple scaled-down versions of itself.
// Iterations control how many octaves of scaling are blended.

uniform vec2 tileOffset;
uniform vec2 fullResolution;
uniform sampler2D inputTex;
uniform int iterations;
uniform bool ridges;
uniform float alpha;
uniform float wrap;

out vec4 fragColor;

vec2 applyWrap(vec2 uv) {
    int mode = int(wrap);
    if (mode == 0) {
        return abs(mod(uv + 1.0, 2.0) - 1.0);
    } else if (mode == 1) {
        return fract(uv);
    }
    return clamp(uv, 0.0, 1.0);
}

void main() {
    ivec2 dims = textureSize(inputTex, 0);
    
    vec2 globalCoord = gl_FragCoord.xy + tileOffset;
    vec2 globalUV = globalCoord / fullResolution;
    vec2 localUV = gl_FragCoord.xy / vec2(dims);

    vec4 original = texture(inputTex, localUV);

    // Section 12.5: ridges folds the sampling domain, not the field values, so
    // the ridged variant keeps the unridged value distribution across seeds.
    vec2 baseUV = localUV;
    if (ridges) {
        baseUV = 1.0 - abs(2.0 * baseUV - 1.0);
    }
    vec4 current = texture(inputTex, baseUV);

    // Centered echo accumulation with an RMS weight norm keeps the blended
    // field's spread constant across iteration counts (Section 12.5).
    vec4 accum = current - vec4(0.5);
    float weightNormAcc = 1.0;
    float weight = 0.5;
    float scale = 2.0;

    int iters = clamp(iterations, 1, 8);
    for (int i = 0; i < iters; i++) {
        vec2 warpedGlobalUV = globalUV * scale;
        vec2 wrappedGlobalUV = applyWrap(warpedGlobalUV);
        vec2 sampledLocalUV = fract((wrappedGlobalUV * fullResolution - tileOffset) / vec2(dims));
        
        vec2 scaledUVv = sampledLocalUV;
        if (ridges) {
            scaledUVv = 1.0 - abs(2.0 * scaledUVv - 1.0);
        }
        vec4 scaled = texture(inputTex, scaledUVv);

        accum += (scaled - vec4(0.5)) * weight;
        weightNormAcc += weight * weight;

        scale *= 2.0;
        weight *= 0.5;
    }

    vec4 result = clamp(vec4(0.5) + accum / sqrt(max(weightNormAcc, 1e-12)), 0.0, 1.0);
    fragColor = vec4(mix(original.rgb, result.rgb, alpha), 1.0);
}