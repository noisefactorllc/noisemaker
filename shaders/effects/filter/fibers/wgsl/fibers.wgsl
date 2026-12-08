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

const GRID_FREQ: f32 = 44.0;

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let base = textureLoad(inputTex, vec2<i32>(pos.xy), 0);
    let p = (pos.xy + uniforms.tileOffset) * (GRID_FREQ / max(min(uniforms.fullResolution.x, uniforms.fullResolution.y), 1.0));
    let gp = vec2<f32>(0.8 * p.x - 0.6 * p.y, 0.6 * p.x + 0.8 * p.y);
    let cell = nm_lattice_ivec2(gp);
    let cellKey = (bitcast<u32>(cell.x) & 0xffffu) | (bitcast<u32>(cell.y) << 16u);
    let h0 = nm_hash_u32(cellKey ^ (nm_seed_u32(uniforms.seed) * 0x6c8e9cf5u + 1u));
    if ((h0 & 0xffu) > u32(82.0 + clamp(uniforms.density, 0.0, 1.0) * 173.0)) {
        return base;
    }

    let dp = fract(gp) - vec2<f32>(
        0.41 + f32((h0 >> 19u) & 63u) * (0.18 / 63.0),
        0.41 + f32(h0 >> 25u) * (0.18 / 127.0)
    );
    let q = select(dp, dp.yx, (h0 & 0x100u) != 0u);
    let sgn = select(-1.0, 1.0, (h0 & 0x200u) != 0u);
    let u = select(q.x, (q.x + sgn * q.y) * 0.707107, (h0 & 0x400u) != 0u);
    let v = select(q.y, (q.y - sgn * q.x) * 0.707107, (h0 & 0x400u) != 0u);

    let halfLen = 0.17 + f32((h0 >> 11u) & 7u) * 0.013;
    let bend = f32((h0 >> 14u) & 7u) * 0.17 - 0.60;
    let tilt = f32((h0 >> 17u) & 7u) * 0.12 - 0.42;
    let nd = abs(v - ((bend * u + tilt) * u - bend * 0.02)) * 9.5;
    let cov = max(1.0 - nd, 0.0) * clamp((halfLen - abs(u)) * 6.5, 0.0, 1.0);
    if (cov <= 0.0) {
        return base;
    }

    let hC = nm_hash_u32(h0 ^ 0x13198a2eu);
    let bright = 0.92 + f32(hC >> 24u) * (0.28 / 255.0);
    let fiberRgb = clamp(vec3<f32>(
        75.0 + f32(hC & 0xffu) * (180.0 / 255.0),
        75.0 + f32((hC >> 8u) & 0xffu) * (180.0 / 255.0),
        75.0 + f32((hC >> 16u) & 0xffu) * (180.0 / 255.0)
    ) * (bright / 255.0), vec3<f32>(0.0), vec3<f32>(1.0));

    let outA = clamp(cov * 0.95, 0.0, 1.0) * max(uniforms.alpha, 0.0);
    return vec4<f32>(mix(base.rgb, fiberRgb, outA), base.a);
}
