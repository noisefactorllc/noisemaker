@group(0) @binding(0) var samp : sampler;
@group(0) @binding(1) var inputTex : texture_2d<f32>;
@group(0) @binding(2) var tex : texture_2d<f32>;
@group(0) @binding(3) var<uniform> mapSource : i32;
@group(0) @binding(4) var<uniform> channel : i32;
@group(0) @binding(5) var<uniform> scale : f32;
@group(0) @binding(6) var<uniform> offset : f32;
@group(0) @binding(7) var<uniform> wrap : i32;
@group(0) @binding(8) var<uniform> resolution : vec2<f32>;
@group(0) @binding(9) var<uniform> tileOffset : vec2<f32>;
@group(0) @binding(10) var<uniform> fullResolution : vec2<f32>;


fn modulo(a: f32, b: f32) -> f32 {
    return a - b * floor(a / b);
}

fn mirrorWrap(t: f32) -> f32 {
    let m = modulo(t, 2.0);
    if (m > 1.0) {
        return 2.0 - m;
    }
    return m;
}

fn applyWrap(uv: vec2<f32>, wrapMode: i32) -> vec2<f32> {
    if (wrapMode == 0) {
        // Clamp
        return clamp(uv, vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 1.0));
    } else if (wrapMode == 1) {
        // Mirror
        return vec2<f32>(mirrorWrap(uv.x), mirrorWrap(uv.y));
    } else {
        // Repeat
        return fract(uv);
    }
}

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let localUV = pos.xy / resolution;
    let colorA = textureSample(inputTex, samp, localUV);
    let colorB = textureSample(tex, samp, localUV);

    // mapSource 0 reads the map from inputTex and samples tex
    let mapColor = select(colorB, colorA, mapSource == 0);
    let sampleFromB = select(0, 1, mapSource == 0);

    // Extract UV channels
    var rawUV: vec2<f32>;
    if (channel == 0) {
        rawUV = mapColor.rg;
    } else if (channel == 1) {
        rawUV = vec2<f32>(mapColor.r, mapColor.b);
    } else {
        rawUV = vec2<f32>(mapColor.g, mapColor.b);
    }

    // Apply scale (percentage: 100 = identity) and offset
    let s = scale / 100.0;
    var remappedUV = rawUV * s + offset;

    // Apply wrap mode
    remappedUV = applyWrap(remappedUV, wrap);

    var sampleUV = (remappedUV * fullResolution - tileOffset) / resolution;
    if (wrap == 2) {
        sampleUV = fract(sampleUV);
    }

    // Sample the other texture at remapped UVs
    var result: vec4<f32>;
    if (sampleFromB == 1) {
        result = textureSample(tex, samp, sampleUV);
    } else {
        result = textureSample(inputTex, samp, sampleUV);
    }

    return result;
}
