@group(0) @binding(0) var<uniform> motion: f32;
@group(0) @binding(1) var velocityTex: texture_2d<f32>;
@group(0) @binding(2) var pressureTex: texture_2d<f32>;

// The nearest-filtered atlas is a grid of 8 by 8 slices. Clamp in
// volume coordinates before packing so a tap can never cross a tile edge.
fn voxel(coord: vec2f) -> vec3i {
    var p: vec2i = vec2i(coord);
    return vec3i(p.x % 64, p.y % 64, p.x / 64 + 8 * (p.y / 64));
}

fn atlas(p: vec3i) -> vec2i {
    var q: vec3i = clamp(p, vec3i(0), vec3i(63));
    return q.xy + 64 * vec2i(q.z % 8, q.z / 8);
}

const EX: vec3i = vec3i(1, 0, 0);
const EY: vec3i = vec3i(0, 1, 0);
const EZ: vec3i = vec3i(0, 0, 1);

fn pressureAt(p: vec3i) -> f32 {
    return textureLoad(pressureTex, atlas(p), 0).x;
}

fn renderAt(coord: vec2f) -> vec4f {
    var p: vec3i = voxel(coord);
    var faces: vec4f = textureLoad(velocityTex, atlas(p), 0);
    if (motion <= 0.0) { return faces; }
    var here: f32 = pressureAt(p);
    var ahead: vec3f = vec3f(pressureAt(p + EX), pressureAt(p + EY), pressureAt(p + EZ));
    return vec4f(faces.xyz - (ahead - vec3f(here)), here);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
