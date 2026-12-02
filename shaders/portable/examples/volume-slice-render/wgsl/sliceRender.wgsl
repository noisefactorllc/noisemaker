@group(0) @binding(0) var inputTex3d: texture_2d<f32>;
@group(0) @binding(1) var inputGeo: texture_2d<f32>;
@group(0) @binding(2) var<uniform> volumeSize: i32;
@group(0) @binding(3) var<uniform> resolution: vec2<f32>;
struct Output { @location(0) color: vec4<f32>, @location(1) geoOut: vec4<f32>, }

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> Output {
    let pixel = vec2<i32>(i32(pos.x), i32(pos.y));
    let columns = max(1, i32(resolution.x) / volumeSize);
    let tile = pixel / volumeSize;
    let z = tile.y * columns + tile.x;
    var out: Output;
    if (tile.x >= columns || z >= volumeSize) {
        out.color = vec4<f32>(0.0, 0.0, 0.0, 1.0);
        out.geoOut = vec4<f32>(0.0);
        return out;
    }
    let inSlice = pixel - tile * volumeSize;
    let atlasCoord = vec2<i32>(inSlice.x, inSlice.y + z * volumeSize);
    out.color = textureLoad(inputTex3d, atlasCoord, 0);
    out.geoOut = textureLoad(inputGeo, atlasCoord, 0);
    return out;
}
