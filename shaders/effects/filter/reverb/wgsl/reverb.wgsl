// Simple reverb effect: blend input with scaled-down version of itself.
// Each pass samples the previous result at 50% scale and blends.

@group(0) @binding(0) var inputTex: texture_2d<f32>;
@group(0) @binding(1) var inputSampler: sampler;
@group(0) @binding(2) var<uniform> iterations: i32;
@group(0) @binding(3) var<uniform> ridges: i32;
@group(0) @binding(4) var<uniform> alpha: f32;
@group(0) @binding(5) var<uniform> wrap: i32;
@group(0) @binding(6) var<uniform> tileOffset: vec2<f32>;
@group(0) @binding(7) var<uniform> fullResolution: vec2<f32>;

fn applyWrap(uv: vec2<f32>) -> vec2<f32> {
    if (wrap == 0) {
        // Mirror: abs(mod(uv + 1, 2) - 1)
        let mx = abs((uv.x + 1.0) - floor((uv.x + 1.0) * 0.5) * 2.0 - 1.0);
        let my = abs((uv.y + 1.0) - floor((uv.y + 1.0) * 0.5) * 2.0 - 1.0);
        return vec2<f32>(mx, my);
    } else if (wrap == 1) {
        return fract(uv);  // repeat
    }
    return clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0));  // clamp
}

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let dimsU: vec2<u32> = textureDimensions(inputTex, 0);
    let dims: vec2<f32> = vec2<f32>(f32(dimsU.x), f32(dimsU.y));

    let globalCoord: vec2<f32> = pos.xy + tileOffset;
    let globalUV: vec2<f32> = globalCoord / fullResolution;
    let localUV: vec2<f32> = pos.xy / dims;

    // Save original input for alpha blending
    let original: vec4<f32> = textureSample(inputTex, inputSampler, localUV);

    // Section 12.5: ridges folds the sampling domain, not the field values, so
    // the ridged variant keeps the unridged value distribution across seeds.
    let useRidges: bool = ridges != 0;
    var baseUV: vec2<f32> = localUV;
    if (useRidges) {
        baseUV = 1.0 - abs(2.0 * baseUV - 1.0);
    }
    let current: vec4<f32> = textureSample(inputTex, inputSampler, baseUV);

    // Centered echo accumulation with an RMS weight norm keeps the blended
    // field's spread constant across iteration counts (Section 12.5).
    var accum: vec4<f32> = current - vec4<f32>(0.5);
    var weightNormAcc: f32 = 1.0;
    var weight: f32 = 0.5;
    var scale: f32 = 2.0;

    let iters: i32 = clamp(iterations, 1, 8);
    for (var i: i32 = 0; i < iters; i = i + 1) {
        let warpedGlobalUV: vec2<f32> = globalUV * scale;
        let wrappedGlobalUV: vec2<f32> = applyWrap(warpedGlobalUV);
        let sampledLocalUV: vec2<f32> = fract((wrappedGlobalUV * fullResolution - tileOffset) / dims);
        var sampledUV: vec2<f32> = sampledLocalUV;
        if (useRidges) {
            sampledUV = 1.0 - abs(2.0 * sampledUV - 1.0);
        }
        let scaled: vec4<f32> = textureSample(inputTex, inputSampler, sampledUV);

        accum = accum + (scaled - vec4<f32>(0.5)) * weight;
        weightNormAcc = weightNormAcc + weight * weight;

        scale = scale * 2.0;
        weight = weight * 0.5;
    }

    let result: vec4<f32> = clamp(vec4<f32>(0.5) + accum / sqrt(max(weightNormAcc, 1e-12)), vec4<f32>(0.0), vec4<f32>(1.0));

    return vec4<f32>(mix(original.rgb, result.rgb, alpha), 1.0);
}
