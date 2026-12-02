@group(0) @binding(0) var inputTex: texture_2d<f32>;
@group(0) @binding(1) var tex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> resolution: vec2<f32>;
@group(0) @binding(3) var<uniform> split: f32;

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let coord = vec2<i32>(i32(pos.x), i32(pos.y));
    let a = textureLoad(inputTex, coord, 0);
    let b = textureLoad(tex, coord, 0);
    return select(b, a, f32(coord.x) < split * resolution.x);
}
