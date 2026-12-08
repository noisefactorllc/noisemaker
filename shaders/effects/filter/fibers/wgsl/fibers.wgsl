fn nm_hash_u32(u: u32) -> u32 {
    let state: u32 = u * 747796405u + 2891336453u;
    let word: u32 = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

fn nm_pcg3d(v_in: vec3<u32>) -> vec3<u32> {
    var v: vec3<u32> = v_in * 1664525u + 1013904223u;
    v.x = v.x + v.y * v.z;
    v.y = v.y + v.z * v.x;
    v.z = v.z + v.x * v.y;
    v = v ^ (v >> vec3<u32>(16u));
    v.x = v.x + v.y * v.z;
    v.y = v.y + v.z * v.x;
    v.z = v.z + v.x * v.y;
    return v;
}

fn nm_hash_to_unorm(h: u32) -> f32 {
    return f32(h >> 8u) * (1.0 / 16777216.0);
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

const TAU: f32 = 6.28318530718;
const GRID_FREQ: f32 = 42.0;
const INV_U16: f32 = 1.0 / 65536.0;

fn valueNoise2D(p: vec2<f32>, seedU: u32) -> f32 {
    let i = nm_lattice_ivec2(p);
    let f = p - vec2<f32>(i);
    let u = f * f * (3.0 - 2.0 * f);
    let x0u = bitcast<u32>(i.x) * 374761393u;
    let x1u = bitcast<u32>(i.x + 1) * 374761393u;
    let y0u = bitcast<u32>(i.y) * 668265263u;
    let y1u = bitcast<u32>(i.y + 1) * 668265263u;
    let a = nm_hash_to_unorm(nm_hash_u32(x0u ^ y0u ^ seedU));
    let b = nm_hash_to_unorm(nm_hash_u32(x1u ^ y0u ^ seedU));
    let c = nm_hash_to_unorm(nm_hash_u32(x0u ^ y1u ^ seedU));
    let d = nm_hash_to_unorm(nm_hash_u32(x1u ^ y1u ^ seedU));
    let m0 = a + (b - a) * u.x;
    let m1 = c + (d - c) * u.x;
    return m0 + (m1 - m0) * u.y;
}

fn segDistT(p: vec2<f32>, a: vec2<f32>, b: vec2<f32>) -> vec2<f32> {
    let ab = b - a;
    let denom = dot(ab, ab);
    let t = select(0.0, clamp(dot(p - a, ab) / denom, 0.0, 1.0), denom > 1e-12);
    let d = p - (a + ab * t);
    return vec2<f32>(dot(d, d), t);
}

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let texSize = vec2<i32>(textureDimensions(inputTex));
    let coord = clamp(vec2<i32>(pos.xy), vec2<i32>(0), texSize - vec2<i32>(1));
    let base = textureLoad(inputTex, coord, 0);

    let alpha = uniforms.alpha;
    if (alpha <= 0.0) {
        return base;
    }

    let fullRes = select(vec2<f32>(texSize), uniforms.fullResolution, uniforms.fullResolution.x > 0.0);
    let minDim = max(min(fullRes.x, fullRes.y), 1.0);
    let px = 1.0 / minDim;
    let p = (pos.xy + uniforms.tileOffset) / minDim;

    let halfWidth = 0.5 * max(1.65 * px, 1.0 / 340.0);
    let aa = 0.75 * px;
    let spawnProb = clamp(0.18 + clamp(uniforms.density, 0.0, 1.0) * 0.82, 0.0, 1.0);
    let baseSeed = nm_seed_u32(uniforms.seed);
    let invGrid = 1.0 / GRID_FREQ;

    var accRgb = vec3<f32>(0.0);
    var accAlpha: f32 = 0.0;

    for (var layer: i32 = 0; layer < 2; layer = layer + 1) {
        let layerSeed = baseSeed * 1000u + u32(layer) * 274u + 1u;
        let flowSeed = nm_hash_u32(layerSeed ^ 0x9e3779b9u);
        let brightSeed = nm_hash_u32(layerSeed ^ 0x517cc1b7u);
        let flowVal = valueNoise2D(p * 4.0, flowSeed);

        let ls = nm_pcg3d(vec3<u32>(layerSeed, 0x243f6a88u, 0x85a308d3u));
        let layerShift = vec2<f32>(nm_hash_to_unorm(ls.x), nm_hash_to_unorm(ls.y));

        let gp = p * GRID_FREQ + layerShift;
        let baseCell = nm_lattice_ivec2(gp - vec2<f32>(0.5));

        for (var dy: i32 = 0; dy <= 1; dy = dy + 1) {
            for (var dx: i32 = 0; dx <= 1; dx = dx + 1) {
                let cell = baseCell + vec2<i32>(dx, dy);
                let rA = nm_pcg3d(vec3<u32>(bitcast<u32>(cell.x), bitcast<u32>(cell.y), layerSeed));
                let rSpawn = f32(rA.x & 0xffffu) * INV_U16;
                if (rSpawn > spawnProb) {
                    continue;
                }

                let rJx = f32(rA.y & 0xffffu) * INV_U16;
                let rJy = f32(rA.y >> 16u) * INV_U16;
                let jitter = vec2<f32>(0.06 + 0.88 * rJx, 0.06 + 0.88 * rJy);
                let pMid = (vec2<f32>(cell) + jitter - layerShift) * invGrid;

                let rLen = f32(rA.x >> 16u) * INV_U16;
                let halfLen = (0.24 + 0.18 * rLen) * invGrid;
                let reach = halfLen + halfWidth + aa;
                let dp = p - pMid;
                if (dot(dp, dp) > reach * reach) {
                    continue;
                }

                let kink = 5.0 + f32((rA.x >> 12u) % 5u);
                let rAng = f32(rA.z & 0xffffu) * INV_U16;
                let rBend = f32(rA.z >> 16u) * INV_U16;
                let ang = rAng * TAU + flowVal * kink * TAU;
                let bend = clamp((flowVal - 0.5) * (0.25 * kink) + (rBend - 0.5) * 1.15, -1.25, 1.25);

                let ca = cos(ang);
                let sa = sin(ang);
                let cb = cos(bend);
                let sb = sin(bend);
                let dir0 = vec2<f32>(ca * cb + sa * sb, sa * cb - ca * sb);
                let dir1 = vec2<f32>(ca * cb - sa * sb, sa * cb + ca * sb);

                let pStart = pMid - dir0 * halfLen;
                let pEnd = pMid + dir1 * halfLen;

                let dt0 = segDistT(p, pStart, pMid);
                let dt1 = segDistT(p, pMid, pEnd);
                let useFirst = dt0.x <= dt1.x;
                let d2 = select(dt1.x, dt0.x, useFirst);
                let u = select(0.5 + dt1.y * 0.5, dt0.y * 0.5, useFirst);
                let exposure = 1.0 - abs(1.0 - 2.0 * u);
                let w = halfWidth * (0.35 + 0.65 * exposure);
                let cov = (1.0 - smoothstep(max(w - aa, 0.0), w + aa, sqrt(d2))) * exposure;

                if (cov > 0.001) {
                    let rC = nm_pcg3d(rA ^ vec3<u32>(0x13198a2eu, 0x03707344u, 0xa4093822u));
                    let bright = 0.85 + 0.30 * valueNoise2D(p * 128.0, brightSeed);
                    var fiberRgb = vec3<f32>(
                        55.0 + nm_hash_to_unorm(rC.x) * 200.0,
                        55.0 + nm_hash_to_unorm(rC.y) * 200.0,
                        55.0 + nm_hash_to_unorm(rC.z) * 200.0
                    ) * (1.0 / 255.0);
                    fiberRgb = clamp(fiberRgb * bright, vec3<f32>(0.0), vec3<f32>(1.0));

                    let srcA = clamp(cov * 0.78, 0.0, 1.0);
                    accRgb = fiberRgb * srcA + accRgb * (1.0 - srcA);
                    accAlpha = srcA + accAlpha * (1.0 - srcA);
                }
            }
        }
    }

    let outA = accAlpha * alpha;
    let result = base.rgb * (1.0 - outA) + accRgb * alpha;
    return vec4<f32>(result, base.a);
}
