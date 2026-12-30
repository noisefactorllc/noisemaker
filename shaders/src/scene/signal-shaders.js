// Apply real arithmetic even to integer binder operands. GLSL mod() rounds
// down, whereas a scene remainder truncates the quotient toward zero.
export function lowerSignalBinary(language, op, left, right) {
    if (language !== 'glsl' && language !== 'wgsl') {
        throw new TypeError('lowerSignalBinary requires language "glsl" or "wgsl"')
    }
    if (typeof left !== 'string' || !left.length || typeof right !== 'string' || !right.length) {
        throw new TypeError('lowerSignalBinary requires non-empty string operands')
    }
    const real = language === 'wgsl' ? 'f32' : 'float'
    const a = `${real}(${left})`
    const b = `${real}(${right})`
    if (op === '%') return `(${a} - trunc(${a} / ${b}) * ${b})`
    if (op !== '+' && op !== '-' && op !== '*' && op !== '/') throw new TypeError('Unknown scene arithmetic operator')
    return `(${a} ${op} ${b})`
}

// Both sources use nm_hash_uvec2 from shared/hash. Keep the seed as u32
// through the lattice permutation and the local distances as float32.
// Canonicalizing negative zero observes the rounded float bits between
// operations. Contracting a skew product into the next add moves corners
// at large coordinates even when both implementations use highp.
export const SIGNAL_GLSL = `
// The product 289 * floor(i/289) can lose a bit even for exact integer i.
// Above uint range each float32 integer is divisible by 256. Remove that
// factor exactly before conversion, keeping its residue for the last step.
uint nm_lattice(float i) {
    float m = abs(i);
    uint factor = 1u;
    for (int k = 0; k < 12 && m >= 4294967296.0; k++) {
        m *= 0.00390625;
        factor = (factor * 256u) % 289u;
    }
    uint r = ((uint(m) % 289u) * factor) % 289u;
    return i < 0.0 && r != 0u ? 289u - r : r;
}
uint nm_permute(uint h, uint b) {
    uint a = (h + b) % 289u;
    return ((34u * a + 1u) * a) % 289u;
}
float nm_f32(float v) {
    uint bits = floatBitsToUint(v);
    return uintBitsToFloat(bits == 0x80000000u ? 0u : bits);
}
float nm_dot3(vec3 a, vec3 b) {
    float xy = nm_f32(nm_f32(a.x * b.x) + nm_f32(a.y * b.y));
    return nm_f32(xy + nm_f32(a.z * b.z));
}
float nm_corner(uvec3 b, vec3 p) {
    uint id = nm_permute(nm_permute(nm_permute(0u, b.z), b.y), b.x);
    uint j = id % 49u;
    vec2 xy = vec2(j / 7u, j % 7u) * (2.0 / 7.0) + (1.0 / 14.0 - 1.0);
    float z = 1.0 - abs(xy.x) - abs(xy.y);
    if (z <= 0.0) xy -= sign(xy);
    vec3 g = vec3(xy, z);
    float norm = 1.79284291400159 - 0.85373472095314 * nm_dot3(g, g);
    float m = max(0.6 - nm_dot3(p, p), 0.0);
    float square = m * m;
    return square * square * nm_dot3(g * norm, p);
}
float nm_snoise(vec3 v, uint seed) {
    vec3 i = floor(v + nm_dot3(v, vec3(1.0 / 3.0)));
    vec3 local = vec3(nm_f32(v.x - i.x), nm_f32(v.y - i.y), nm_f32(v.z - i.z));
    vec3 p = local + nm_dot3(i, vec3(1.0 / 6.0));
    vec3 g = step(p.yzx, p);
    // Three equal coordinates pass every comparison. Drop the last one.
    g.z -= g.x * g.y * g.z;
    vec3 first = min(g, 1.0 - g.zxy);
    vec3 second = max(g, 1.0 - g.zxy);
    uvec3 shift = uvec3(nm_hash_uvec2(uvec2(seed, 0u)), nm_hash_uvec2(uvec2(seed, 1u)), nm_hash_uvec2(uvec2(seed, 2u))) % 289u;
    uvec3 b = (uvec3(nm_lattice(i.x), nm_lattice(i.y), nm_lattice(i.z)) + shift) % 289u;
    float a0 = nm_corner(b, p);
    float a1 = nm_corner(b + uvec3(first), p - first + 1.0 / 6.0);
    float a2 = nm_corner(b + uvec3(second), p - second + 1.0 / 3.0);
    float a3 = nm_corner(b + 1u, p - 0.5);
    return clamp(42.0 * (((a0 + a1) + a2) + a3), -1.0, 1.0);
}
`

export const SIGNAL_WGSL = `
fn nm_lattice(i: f32) -> u32 {
    var m = abs(i);
    var factor = 1u;
    for (var k = 0; k < 12 && m >= 4294967296.0; k++) {
        m *= 0.00390625;
        factor = (factor * 256u) % 289u;
    }
    let r = ((u32(m) % 289u) * factor) % 289u;
    return select(r, 289u - r, i < 0.0 && r != 0u);
}
fn nm_permute(h: u32, b: u32) -> u32 {
    let a = (h + b) % 289u;
    return ((34u * a + 1u) * a) % 289u;
}
fn nm_f32(v: f32) -> f32 {
    let bits = bitcast<u32>(v);
    return bitcast<f32>(select(bits, 0u, bits == 0x80000000u));
}
fn nm_dot3(a: vec3f, b: vec3f) -> f32 {
    let xy = nm_f32(nm_f32(a.x * b.x) + nm_f32(a.y * b.y));
    return nm_f32(xy + nm_f32(a.z * b.z));
}
fn nm_corner(b: vec3u, p: vec3f) -> f32 {
    let id = nm_permute(nm_permute(nm_permute(0u, b.z), b.y), b.x);
    let j = id % 49u;
    var xy = vec2f(vec2u(j / 7u, j % 7u)) * (2.0 / 7.0) + (1.0 / 14.0 - 1.0);
    let z = 1.0 - abs(xy.x) - abs(xy.y);
    if (z <= 0.0) { xy -= sign(xy); }
    let g = vec3f(xy, z);
    let norm = 1.79284291400159 - 0.85373472095314 * nm_dot3(g, g);
    let m = max(0.6 - nm_dot3(p, p), 0.0);
    let sq = m * m;
    return sq * sq * nm_dot3(g * norm, p);
}
fn nm_snoise(v: vec3f, seed: u32) -> f32 {
    let i = floor(v + nm_dot3(v, vec3f(1.0 / 3.0)));
    let local = vec3f(nm_f32(v.x - i.x), nm_f32(v.y - i.y), nm_f32(v.z - i.z));
    let p = local + nm_dot3(i, vec3f(1.0 / 6.0));
    var g = step(p.yzx, p);
    // Three equal coordinates pass every comparison. Drop the last one.
    g.z -= g.x * g.y * g.z;
    let first = min(g, 1.0 - g.zxy);
    let second = max(g, 1.0 - g.zxy);
    let offsets = vec3u(nm_hash_uvec2(vec2u(seed, 0u)), nm_hash_uvec2(vec2u(seed, 1u)), nm_hash_uvec2(vec2u(seed, 2u))) % vec3u(289u);
    let b = (vec3u(nm_lattice(i.x), nm_lattice(i.y), nm_lattice(i.z)) + offsets) % vec3u(289u);
    let a0 = nm_corner(b, p);
    let a1 = nm_corner(b + vec3u(first), p - first + 1.0 / 6.0);
    let a2 = nm_corner(b + vec3u(second), p - second + 1.0 / 3.0);
    let a3 = nm_corner(b + vec3u(1u), p - 0.5);
    return clamp(42.0 * (((a0 + a1) + a2) + a3), -1.0, 1.0);
}
`
