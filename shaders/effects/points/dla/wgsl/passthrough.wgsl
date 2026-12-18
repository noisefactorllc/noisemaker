struct Uniforms {
    particleDepth: f32,
    cellSpacing: i32,
    matteOpacity: f32,
    alpha: f32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var gridTex: texture_2d<f32>;
@group(0) @binding(2) var inputTex: texture_2d<f32>;

// Preserve the canvas aspect and the cell budget as the source gains depth.
// Pack more Z layers at production sizes to avoid stretching the branches.
fn lattice() -> vec3i {
    let canvas = vec2i(textureDimensions(gridTex));
    if (u.particleDepth > 0.0 && min(canvas.x, canvas.y) >= 4) {
        if (min(canvas.x, canvas.y) >= 256) {
            return vec3i(max(canvas / (4 * u.cellSpacing), vec2i(1)), 64);
        }
        return vec3i(max(canvas / (2 * u.cellSpacing), vec2i(1)), 16);
    }
    return vec3i(max(canvas / u.cellSpacing, vec2i(1)), 1);
}

// Separable [1, 4, 6, 4, 1] weights from ValueMask.conv2d_blur.
fn kernel(i: i32) -> f32 {
    if (i == 0) { return 6.0; }
    return select(1.0, 4.0, abs(i) == 1);
}

@fragment
fn main(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
    let pixel = vec2i(fragCoord.xy);
    let canvas = vec2i(textureDimensions(gridTex));
    let inputSize = vec2i(textureDimensions(inputTex));
    let sampleAt = min(inputSize - vec2i(1), vec2i(fragCoord.xy * vec2f(inputSize) / vec2f(canvas)));
    let source = textureLoad(inputTex, sampleAt, 0) * u.matteOpacity;
    // The private atlas must never become a second, flat image behind a
    // projected volume. In a plane an optional image uses the Python blur.
    if (u.alpha <= 0.0 || u.particleDepth > 0.0) { return source; }

    let size = lattice().xy;
    var sum: f32 = 0.0;
    for (var y: i32 = -2; y <= 2; y++) {
        for (var x: i32 = -2; x <= 2; x++) {
            let q = (pixel + vec2i(x, y) + canvas * 2) % canvas;
            let cell = q / u.cellSpacing;
            if (any(cell >= size) || !all(cell * u.cellSpacing == q)) { continue; }
            let hit = textureLoad(gridTex, cell, 0);
            if (hit.x > 0.0) {
                // A continuous age ramp stands in for Python's reversed
                // insertion rank without a global reduction or per-cell sort.
                let age = log2(1.0 + hit.z) / log2(1025.0);
                sum += kernel(x) * kernel(y) * age;
            }
        }
    }
    let mask = min(1.0, sum / 36.0);
    return mix(source, source * mask, u.alpha);
}
