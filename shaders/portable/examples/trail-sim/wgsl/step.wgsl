@group(0) @binding(0) var inputTex: texture_2d<f32>;
@group(0) @binding(1) var stateTex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> decay: f32;
@group(0) @binding(3) var<uniform> gain: f32;

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let coord = vec2<i32>(i32(pos.x), i32(pos.y));
    let src = textureLoad(inputTex, coord, 0);
    let prev = textureLoad(stateTex, coord, 0);
    let next = clamp(prev.rgb * decay + src.rgb * gain, vec3<f32>(0.0), vec3<f32>(1.0));
    return vec4<f32>(next, 1.0);
}
