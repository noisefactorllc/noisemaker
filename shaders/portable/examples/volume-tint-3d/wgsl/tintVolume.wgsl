@group(0) @binding(0) var inputTex3d: texture_2d<f32>;
@group(0) @binding(1) var<uniform> greenBoost: f32;

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let v = textureLoad(inputTex3d, vec2<i32>(i32(pos.x), i32(pos.y)), 0);
    return vec4<f32>(v.r, clamp(v.g + greenBoost, 0.0, 1.0), v.b, v.a);
}
