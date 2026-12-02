@group(0) @binding(0) var<uniform> volumeSize: i32;
struct Output { @location(0) color: vec4<f32>, @location(1) geoOut: vec4<f32>, }

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> Output {
    let texel = vec2<i32>(i32(pos.x), i32(pos.y));
    let voxel = vec3<i32>(texel.x, texel.y % volumeSize, texel.y / volumeSize);
    let uvw = vec3<f32>(voxel) / f32(max(volumeSize - 1, 1));
    var out: Output;
    out.color = vec4<f32>(uvw.x, 0.25, uvw.z, 1.0);
    out.geoOut = vec4<f32>(0.5, 0.5, 1.0, 1.0);
    return out;
}
