@group(0) @binding(0) var inputTex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> tint: vec3<f32>;
@group(0) @binding(2) var<uniform> amount: f32;

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let coord = vec2<i32>(i32(pos.x), i32(pos.y));
    let base = textureLoad(inputTex, coord, 0);
    return vec4<f32>(mix(base.rgb, tint, clamp(amount, 0.0, 1.0)), base.a);
}
