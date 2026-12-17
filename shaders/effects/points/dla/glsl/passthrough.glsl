#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D gridTex;
uniform sampler2D inputTex;
uniform float particleDepth;
uniform int cellSpacing;
uniform float matteOpacity;
uniform float alpha;

out vec4 fragColor;
// Preserve the canvas aspect and the cell budget as the source gains depth.
// Pack more Z layers at production sizes to avoid stretching the branches.
ivec3 lattice() {
    ivec2 canvas = ivec2(textureSize(gridTex, 0));
    if (particleDepth > 0.0 && min(canvas.x, canvas.y) >= 4) {
        if (min(canvas.x, canvas.y) >= 256) {
            return ivec3(max(canvas / (4 * cellSpacing), ivec2(1)), 64);
        }
        return ivec3(max(canvas / (2 * cellSpacing), ivec2(1)), 16);
    }
    return ivec3(max(canvas / cellSpacing, ivec2(1)), 1);
}

// Separable [1, 4, 6, 4, 1] weights from ValueMask.conv2d_blur.
float kernel(int i) {
    if (i == 0) { return 6.0; }
    return (abs(i) == 1 ? 4.0 : 1.0);
}

void main() {
    ivec2 pixel = ivec2(gl_FragCoord.xy);
    ivec2 canvas = ivec2(textureSize(gridTex, 0));
    ivec2 inputSize = ivec2(textureSize(inputTex, 0));
    ivec2 sampleAt = min(inputSize - ivec2(1), ivec2(gl_FragCoord.xy * vec2(inputSize) / vec2(canvas)));
    vec4 source = texelFetch(inputTex, sampleAt, 0) * matteOpacity;
    // The private atlas must never become a second, flat image behind a
    // projected volume. In a plane an optional image uses the Python blur.
    if (alpha <= 0.0 || particleDepth > 0.0) { fragColor = source; return; }

    ivec2 size = lattice().xy;
    float sum = 0.0;
    for (int y = -2; y <= 2; y++) {
        for (int x = -2; x <= 2; x++) {
            ivec2 q = (pixel + ivec2(x, y) + canvas * 2) % canvas;
            ivec2 cell = q / cellSpacing;
            if (any(greaterThanEqual(cell, size)) || !all(equal(cell * cellSpacing, q))) { continue; }
            vec4 hit = texelFetch(gridTex, cell, 0);
            if (hit.x > 0.0) {
                // A continuous age ramp stands in for Python's reversed
                // insertion rank without a global reduction or per-cell sort.
                float age = log2(1.0 + hit.z) / log2(1025.0);
                sum += kernel(x) * kernel(y) * age;
            }
        }
    }
    float mask = min(1.0, sum / 36.0);
    fragColor = mix(source, source * mask, alpha);
}
