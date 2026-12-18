@group(0) @binding(0) var<uniform> motion: f32;
@group(0) @binding(1) var velocityTex: texture_2d<f32>;
@group(0) @binding(2) var dyeTex: texture_2d<f32>;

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

// Each velocity texel stores the positive x, y and z face speeds.
// The three negative faces on the outside of the box are implicit zeros.
fn cellVelocity(p: vec3i) -> vec3f {
    var v: vec3f = textureLoad(velocityTex, atlas(p), 0).xyz;
    if (p.x > 0) { v.x += textureLoad(velocityTex, atlas(p - EX), 0).x; }
    if (p.y > 0) { v.y += textureLoad(velocityTex, atlas(p - EY), 0).y; }
    if (p.z > 0) { v.z += textureLoad(velocityTex, atlas(p - EZ), 0).z; }
    return 0.5 * v;
}

fn sampleMaterial(pos: vec3f) -> vec3f {
    var q: vec3f = clamp(pos, vec3f(0.0), vec3f(63.0));
    var p: vec3i = vec3i(floor(q));
    var f: vec3f = fract(q);
    var a: vec3f = mix(textureLoad(dyeTex, atlas(p), 0).xyz, textureLoad(dyeTex, atlas(p + EX), 0).xyz, f.x);
    var b: vec3f = mix(textureLoad(dyeTex, atlas(p + EY), 0).xyz, textureLoad(dyeTex, atlas(p + EX + EY), 0).xyz, f.x);
    var c: vec3f = mix(textureLoad(dyeTex, atlas(p + EZ), 0).xyz, textureLoad(dyeTex, atlas(p + EX + EZ), 0).xyz, f.x);
    var d: vec3f = mix(textureLoad(dyeTex, atlas(p + EY + EZ), 0).xyz, textureLoad(dyeTex, atlas(p + EX + EY + EZ), 0).xyz, f.x);
    return mix(mix(a, b, f.y), mix(c, d, f.y), f.z);
}

fn renderAt(coord: vec2f) -> vec4f {
    var p: vec3i = voxel(coord);
    var upstream: vec3f = vec3f(p) - motion * cellVelocity(p);
    return vec4f(sampleMaterial(upstream), 1.0);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
