fn nm_hash_u32(x: u32) -> u32 {
    let h: u32 = (x ^ (x >> 15u)) * 0x85ebca6bu;
    return h ^ (h >> 13u);
}

fn nm_seed_u32(s: i32) -> u32 {
    return bitcast<u32>(s);
}

fn nm_lattice_ivec2(p: vec2<f32>) -> vec2<i32> {
    return vec2<i32>(floor(p));
}

struct Uniforms {
    density: f32,
    alpha: f32,
    seed: i32,
    _pad0: i32,
    tileOffset: vec2<f32>,
    fullResolution: vec2<f32>,
};

@group(0) @binding(0) var inputTex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> uniforms: Uniforms;

const GRID_FREQ: f32 = 15.0;

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let base = textureLoad(inputTex, vec2<i32>(pos.xy), 0);
    let p = (pos.xy + uniforms.tileOffset) * (GRID_FREQ / max(min(uniforms.fullResolution.x, uniforms.fullResolution.y), 1.0));
    let gp = vec2<f32>(0.8 * p.x - 0.6 * p.y, 0.6 * p.x + 0.8 * p.y);
    let cell = nm_lattice_ivec2(gp);
    let baseSeed = nm_seed_u32(uniforms.seed);
    let cellKey = (bitcast<u32>(cell.x) & 0xffffu) | (bitcast<u32>(cell.y) << 16u);
    let h0 = nm_hash_u32(cellKey ^ (baseSeed * 0x6c8e9cf5u));
    if ((h0 & 0xffu) > u32(48.0 + clamp(uniforms.density, 0.0, 1.0) * 112.0)) {
        return base;
    }

    let dp = fract(gp) - vec2<f32>(
        0.41 + f32((h0 >> 19u) & 63u) * (0.18 / 63.0),
        0.41 + f32(h0 >> 25u) * (0.18 / 127.0)
    );
    let aligned = (h0 & 0x1000u) != 0u;
    let ab = select(h0 >> 8u, baseSeed, aligned);
    let q = select(dp, dp.yx, (ab & 1u) != 0u);
    let sgn = select(-1.0, 1.0, (ab & 2u) != 0u);
    let u = select(q.x, (q.x + sgn * q.y) * 0.707107, (ab & 4u) != 0u);
    let v = select(q.y, (q.y - sgn * q.x) * 0.707107, (ab & 4u) != 0u);

    let halfLen = 0.18 + f32((h0 >> 13u) & 7u) * 0.023;
    let bend = f32((h0 >> 16u) & 7u) * 0.06 - 0.21;
    let tilt = select(
        f32((h0 >> 9u) & 7u) * 0.10 - 0.35,
        f32((baseSeed >> 3u) & 7u) * 0.08 - 0.28 + f32((h0 >> 9u) & 3u) * 0.05 - 0.075,
        aligned
    );
    let nd = abs(v - ((bend * u + tilt) * u - bend * 0.018)) * 32.0;
    let sc = clamp((1.0 - nd) * 2.2, 0.0, 1.0) * clamp((halfLen - abs(u)) * 5.0, 0.0, 1.0) * max(uniforms.alpha, 0.0);
    return vec4<f32>(max(base.rgb, vec3<f32>(sc)), base.a);
}
