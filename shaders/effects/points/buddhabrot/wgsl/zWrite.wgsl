struct Uniforms {
    time: f32,
    mode: i32,
    minIter: i32,
    maxIter: i32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var xyzTex: texture_2d<f32>;
@group(0) @binding(2) var velTex: texture_2d<f32>;
@group(0) @binding(3) var orbitTex: texture_2d<f32>;

fn hash_uint(seed: u32) -> u32 {
    var state = seed * 747796405u + 2891336453u;
    let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

fn hash(seed: u32) -> f32 {
    return f32(hash_uint(seed)) / 4294967295.0;
}

fn inMandelbrotInterior(cRe: f32, cIm: f32) -> bool {
    let y2 = cIm * cIm;
    let q = (cRe - 0.25) * (cRe - 0.25) + y2;
    if (q * (q + (cRe - 0.25)) <= 0.25 * y2) { return true; }
    let xp1 = cRe + 1.0;
    return xp1 * xp1 + y2 <= 0.0625;
}

@fragment
fn main(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
    let coord = vec2i(pixel.xy);
    let slot = u32(coord.x) + u32(coord.y) * textureDimensions(xyzTex).x;
    let pos = textureLoad(xyzTex, coord, 0);
    let variation = textureLoad(velTex, coord, 0).w;
    let previous = textureLoad(orbitTex, coord, 0);
    // XY stores the current complex value. Pack limit and iteration
    // exactly in Z. W holds the birth salt plus one (zero means empty).
    if (pos.w < 0.5) { return vec4f(0.0); }
    let activeOrbit = pos.w < 1.5 && previous.w > 0.0;
    var salt = u32(fract(u.time) * 65536.0) ^ u32((variation + 0.5) * 65535.0);
    if (activeOrbit) { salt = u32(previous.w - 1.0); }
    let key = hash_uint(slot) ^ salt;
    let cRe = hash(key) * 3.5 - 2.5;
    let cIm = hash(key + 1u) * 3.0 - 1.5;
    if (activeOrbit) {
        let end = floor(previous.z / 4096.0);
        let stepIndex = previous.z - end * 4096.0 + 8.0;
        if (stepIndex >= end) { return vec4f(0.0); }
        var value = previous.xy;
        for (var i = 0; i < 8; i++) {
            value = vec2f(value.x * value.x - value.y * value.y + cRe, 2.0 * value.x * value.y + cIm);
        }
        return vec4f(value, previous.z + 8.0, previous.w);
    }
    let birth = f32(salt + 1u);
    if (u.mode == 0 && inMandelbrotInterior(cRe, cIm)) { return vec4f(0.0); }

    let limit = min(u.maxIter, 2048);
    var z = vec2f(0.0);
    for (var i = 0; i < limit; i++) {
        z = vec2f(z.x * z.x - z.y * z.y + cRe, 2.0 * z.x * z.y + cIm);
        if (dot(z, z) > 4.0) {
            if (u.mode == 0 && i + 1 >= u.minIter) { return vec4f(cRe, cIm, 4096.0 * f32(i + 1) + 1.0, birth); }
            return vec4f(0.0);
        }
    }
    if (u.mode != 0) { return vec4f(cRe, cIm, 4096.0 * f32(limit) + 1.0, birth); }
    return vec4f(0.0);
}
