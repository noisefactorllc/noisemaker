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
const CELL_U: f32 = 0.14;
const CELL_V: f32 = 0.036;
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

    let halfWidth = 0.5 * max(0.75 * px, 1.0 / 1024.0);
    let aa = 0.75 * px;
    let spawnProb = clamp(0.18 + clamp(uniforms.density, 0.0, 1.0) * 0.72, 0.0, 1.0);
    let baseSeed = nm_seed_u32(uniforms.seed);
    let invCellU = 1.0 / CELL_U;
    let invCellV = 1.0 / CELL_V;
    let maxV = 0.38 * CELL_V + halfWidth + aa;

    var scratchMask: f32 = 0.0;

    for (var layer: i32 = 0; layer < 4; layer = layer + 1) {
        let layerSeed = baseSeed * 1000u + u32(layer) * 251u + 1u;
        let flowSeed = nm_hash_u32(layerSeed ^ 0x9e3779b9u);
        let flowFreq = 2.0 + f32(layerSeed % 3u);
        let kink = 0.125 + f32(layerSeed % 50u) / 400.0;
        let duration = 2.0 + f32(layerSeed % 3u);
        let isUnruly = (layer & 1) == 1;

        let layerAngle = nm_hash_to_unorm(nm_hash_u32(layerSeed ^ 0x6c8e9cf5u)) * TAU;
        let dir = vec2<f32>(cos(layerAngle), sin(layerAngle));
        let perp = vec2<f32>(-dir.y, dir.x);

        let flowVal = valueNoise2D(p * flowFreq, flowSeed);
        let flowAng = clamp((flowVal - 0.5) * kink * TAU * 0.35, -0.14, 0.14);
        let curveBend = clamp((flowVal - 0.5) * kink * TAU * 0.45, -0.14, 0.14);

        let ls = nm_pcg3d(vec3<u32>(layerSeed, 0x243f6a88u, 0x85a308d3u));
        let layerShift = vec2<f32>(nm_hash_to_unorm(ls.x), nm_hash_to_unorm(ls.y));

        let lp = vec2<f32>(dot(p, dir), dot(p, perp));
        let gp = vec2<f32>(lp.x * invCellU, lp.y * invCellV) + layerShift;
        let baseCell = nm_lattice_ivec2(gp - vec2<f32>(0.5));

        for (var dv: i32 = 0; dv <= 1; dv = dv + 1) {
            for (var du: i32 = 0; du <= 1; du = du + 1) {
                let cell = baseCell + vec2<i32>(du, dv);
                let rA = nm_pcg3d(vec3<u32>(bitcast<u32>(cell.x), bitcast<u32>(cell.y), layerSeed));
                let rSpawn = f32(rA.x & 0xffffu) * INV_U16;
                if (rSpawn > spawnProb) {
                    continue;
                }

                let rU = f32(rA.y & 0xffffu) * INV_U16;
                let rV = f32(rA.y >> 16u) * INV_U16;
                let midU = (f32(cell.x) + 0.06 + 0.88 * rU - layerShift.x) * CELL_U;
                let midV = (f32(cell.y) + 0.10 + 0.80 * rV - layerShift.y) * CELL_V;

                let rLen = f32(rA.x >> 16u) * INV_U16;
                let halfLen = clamp((0.04 + rLen * rLen * 0.38) * (0.68 + 0.10 * duration), 0.02, 0.42) * CELL_U;

                let padU = halfLen + halfWidth + aa;
                if (abs(lp.x - midU) > padU || abs(lp.y - midV) > maxV) {
                    continue;
                }

                let rSlope = f32(rA.z & 0xffffu) * INV_U16;
                let rBend = f32(rA.z >> 16u) * INV_U16;
                let unrulyJitter = select(0.0, (rSlope - 0.5) * 0.20, isUnruly);
                let localSlope = clamp(flowAng + unrulyJitter, -0.20, 0.20);
                let bend = clamp(curveBend + (rBend - 0.5) * 0.12, -0.18, 0.18);

                let a0 = localSlope - bend;
                let a1 = localSlope + bend;
                let sMid = vec2<f32>(midU, midV);
                let d0 = vec2<f32>(1.0 - 0.5 * a0 * a0, clamp(a0, -0.22, 0.22)) * halfLen;
                let d1 = vec2<f32>(1.0 - 0.5 * a1 * a1, clamp(a1, -0.22, 0.22)) * halfLen;
                let sStart = sMid - d0;
                let sEnd = sMid + d1;

                let dt0 = segDistT(lp, sStart, sMid);
                let dt1 = segDistT(lp, sMid, sEnd);
                let useFirst = dt0.x <= dt1.x;
                let d2 = select(dt1.x, dt0.x, useFirst);
                let u = select(0.5 + dt1.y * 0.5, dt0.y * 0.5, useFirst);
                let exposure = min(1.0, (1.0 - abs(1.0 - 2.0 * u)) * 1.2);
                let cov = (1.0 - smoothstep(max(halfWidth - aa, 0.0), halfWidth + aa, sqrt(d2))) * exposure;
                scratchMask = max(scratchMask, cov);
            }
        }
    }

    let scratchStrength = clamp(scratchMask * alpha, 0.0, 1.0);
    let result = max(base.rgb, vec3<f32>(scratchStrength));
    return vec4<f32>(result, base.a);
}
