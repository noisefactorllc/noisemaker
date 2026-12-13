/*
 * Zoom/radial blur effect
 * Creates a radial blur emanating from the center
 */

#include "shared/hash.wgsl"

struct Uniforms {
    strength: f32,
    _pad1: f32,
    _pad2: f32,
    _pad3: f32,
    tileOffset: vec2<f32>,
    fullResolution: vec2<f32>,
}

@group(0) @binding(0) var inputSampler: sampler;
@group(0) @binding(1) var inputTex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> uniforms: Uniforms;

// Sample-offset hash: PCG3D over the fixed integer seed triple, so WebGL2
// and WebGPU agree bit-for-bit.
fn sample_offset() -> f32 {
    let r = nm_pcg3d(vec3<u32>(12u, 78u, 151u));
    return f32(r.x) / f32(0xffffffffu);
}

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let texSize = vec2<f32>(textureDimensions(inputTex));
    let tileDims = texSize;
    let fullRes = select(tileDims, uniforms.fullResolution, uniforms.fullResolution.x > 0.0);
    let uv = pos.xy / tileDims;
    let globalUV = (pos.xy + uniforms.tileOffset) / fullRes;
    
    var color = vec3<f32>(0.0);
    var total = 0.0;
    let toCenter = globalUV - 0.5;
    
    // Randomize the lookup values to hide the fixed number of samples
    let offset = sample_offset();
    
    for (var t = 0.0; t <= 40.0; t = t + 1.0) {
        let percent = (t + offset) / 40.0;
        let weight = 4.0 * (percent - percent * percent);
        let tex = textureSampleLevel(inputTex, inputSampler, uv + toCenter * percent * uniforms.strength, 0.0);
        color = color + tex.rgb * weight;
        total = total + weight;
    }
    
    color = color / total;
    
    return vec4<f32>(color, 1.0);
}
