fn nm_hash_u32(x: u32) -> u32 {
    let h: u32 = (x ^ (x >> 15u)) * 0x85ebca6bu;
    return h ^ (h >> 13u);
}

fn nm_seed_u32(s: i32) -> u32 {
    return bitcast<u32>(s);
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

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let base = textureLoad(inputTex, vec2<i32>(pos.xy), 0);
    let fullRes = uniforms.fullResolution;
    let rPx = 0.114 * max(min(fullRes.x, fullRes.y), 1.0);
    let p = pos.xy + uniforms.tileOffset;
    let s = nm_seed_u32(uniforms.seed) * 0x9e3779b1u;

    var h = nm_hash_u32(s ^ 0x243f6a88u);
    var dp = p - fullRes * (vec2<f32>(0.13) + vec2<f32>(f32(h & 0xffu), f32((h >> 8u) & 0xffu)) * (0.74 / 255.0));
    var m = max(abs(dp.x), abs(dp.y));

    if (uniforms.density > 0.55) {
        let h1 = nm_hash_u32(s ^ 0x85ebca6bu);
        let t1 = p - fullRes * (vec2<f32>(0.13) + vec2<f32>(f32(h1 & 0xffu), f32((h1 >> 8u) & 0xffu)) * (0.74 / 255.0));
        let m1 = max(abs(t1.x), abs(t1.y));
        let k1 = m1 < m;
        dp = select(dp, t1, k1);
        h = select(h, h1, k1);
        m = min(m, m1);
    }
    if (m >= rPx) {
        return base;
    }

    dp = dp * (0.114 / rPx);
    let q = select(dp, dp.yx, (h & 0x10000u) != 0u);
    let sgn = select(-1.0, 1.0, (h & 0x20000u) != 0u);
    let u = select(q.x, (q.x + sgn * q.y) * 0.707107, (h & 0x40000u) != 0u);
    let v = select(q.y, (q.y - sgn * q.x) * 0.707107, (h & 0x40000u) != 0u);

    let b = f32((h >> 19u) & 15u) * 0.55 - 4.125;
    let t = f32((h >> 23u) & 15u) * 0.056 - 0.42;
    let halfLen = 0.068 + f32((h >> 27u) & 7u) * 0.005;
    let invR = min(420.0, (0.72 / 0.114) * rPx);
    let nd = abs(v - ((b * u + t) * u - b * 0.0022)) * invR;
    let outA = max(1.0 - nd, 0.0) * clamp((halfLen - abs(u)) * 18.0, 0.0, 1.0) * 0.85 * max(uniforms.alpha, 0.0);
    return vec4<f32>(mix(base.rgb, vec3<f32>(0.05), outA), base.a);
}
