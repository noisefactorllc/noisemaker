/*
 * Rotate image 0..1 (0..360 degrees)
 */

struct Uniforms {
    rotation: f32,
    wrap: i32,
    speed: i32,
    time: f32,
}

@group(0) @binding(0) var inputSampler: sampler;
@group(0) @binding(1) var inputTex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> uniforms: Uniforms;

const TAU: f32 = 6.283185307179586;

fn rotate2D(angle: f32, uv: vec2<f32>) -> vec2<f32> {
    let c = cos(angle);
    let s = sin(angle);
    // Match WebGL2's exact FMA evaluation order of mat2(c, -s, s, c) * uv:
    // both components fuse the cos*coord product with the +/-sin*coord product
    // so odd 45-degree diagonals stay bit-identical when |sin| != |cos| by 1 ULP.
    return vec2<f32>(
        fma(c, uv.x, s * uv.y),
        fma(c, uv.y, -s * uv.x),
    );
}

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let texSize = vec2<f32>(textureDimensions(inputTex));
    var uv = pos.xy / texSize;
    
    // Animate rotation: full continuous rotation
    var angle = uniforms.rotation;
    if (uniforms.speed != 0) {
        angle = angle + uniforms.time * 360.0 * f32(uniforms.speed);
    }

    // Center, correct aspect, rotate, uncorrect, uncenter
    let aspect = texSize.x / texSize.y;
    let center = vec2<f32>(0.5);
    uv -= center;
    uv.x = uv.x * aspect;
    uv = rotate2D(-angle * TAU / 360.0, uv);
    uv.x = uv.x / aspect;
    uv += center;
    
    // Apply wrap mode
    if (uniforms.wrap == 0) {
        // mirror. GLSL abs(mod(uv + 1.0, 2.0) - 1.0): one floored mod, whose
        // exact remainder differs from the WGSL `%` fold's for some inputs.
        uv = abs((uv + 1.0) - 2.0 * floor((uv + 1.0) / 2.0) - 1.0);
    } else if (uniforms.wrap == 1) {
        // repeat
        uv = fract(uv);
    } else {
        // clamp
        uv = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0));
    }

    return textureSample(inputTex, inputSampler, uv);
}
