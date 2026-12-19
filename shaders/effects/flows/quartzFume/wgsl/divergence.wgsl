@group(0) @binding(0) var velocityTex: texture_2d<f32>;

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

// Backward divergence on positive faces. The pressure gradient in project
// is the paired forward difference, yielding the six-neighbor Laplacian.
fn renderAt(coord: vec2f) -> vec4f {
    var p: vec3i = voxel(coord);
    var faces: vec4f = textureLoad(velocityTex, atlas(p), 0);
    var diff: vec3f = faces.xyz;
    if (p.x > 0) { diff.x -= textureLoad(velocityTex, atlas(p - EX), 0).x; }
    if (p.y > 0) { diff.y -= textureLoad(velocityTex, atlas(p - EY), 0).y; }
    if (p.z > 0) { diff.z -= textureLoad(velocityTex, atlas(p - EZ), 0).z; }
    return vec4f(faces.w, diff.x + diff.y + diff.z, 0.0, 1.0);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
