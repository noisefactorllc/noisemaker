fn nm_hash_u32(u: u32) -> u32 {
    let state: u32 = u * 747796405u + 2891336453u;
    let word: u32 = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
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
const GRID_FREQ: f32 = 15.0;
const INV_U8: f32 = 1.0 / 256.0;
const INV_U16: f32 = 1.0 / 65536.0;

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

    let halfWidth = 0.5 * max(0.85 * px, 1.0 / 950.0);
    let aa = 0.75 * px;
    let maxDist = halfWidth + aa;
    let maxDist2 = maxDist * maxDist;
    let spawnProb = clamp(0.28 + clamp(uniforms.density, 0.0, 1.0) * 0.70, 0.0, 1.0);
    let baseSeed = nm_seed_u32(uniforms.seed);
    let invGrid = 1.0 / GRID_FREQ;
    let baseAngle = nm_hash_to_unorm(nm_hash_u32(baseSeed ^ 0x6c8e9cf5u)) * TAU;

    var scratchMask: f32 = 0.0;

    for (var layer: i32 = 0; layer < 2; layer = layer + 1) {
        let layerSeed = baseSeed * 1000u + u32(layer) * 251u + 1u;
        let ls = nm_hash_u32(layerSeed ^ 0x243f6a88u);
        let layerShift = vec2<f32>(f32(ls & 0xffffu), f32(ls >> 16u)) * INV_U16;
        let lp = select(
            p,
            vec2<f32>(0.8 * p.x - 0.6 * p.y, 0.6 * p.x + 0.8 * p.y),
            layer == 1
        );

        let gp = lp * GRID_FREQ + layerShift;
        let cell = nm_lattice_ivec2(gp);
        let cellKey = (bitcast<u32>(cell.x) * 374761393u) ^ (bitcast<u32>(cell.y) * 668265263u) ^ layerSeed;
        let h0 = nm_hash_u32(cellKey);
        let rSpawn = f32(h0 & 0xffu) * INV_U8;
        if (rSpawn > spawnProb) {
            continue;
        }

        let rLen = f32((h0 >> 8u) & 0xffu) * INV_U8;
        let rJx = f32((h0 >> 16u) & 0xffu) * INV_U8;
        let rJy = f32(h0 >> 24u) * INV_U8;

        let haloCell = maxDist * GRID_FREQ;
        let maxHalfCell = max((0.49 - haloCell) / 1.06, 0.04);
        let halfLenCell = min(0.12 + 0.30 * rLen, maxHalfCell);
        let margin = halfLenCell * 1.06 + haloCell;
        let span = max(1.0 - 2.0 * margin, 0.0);
        let pMid = (vec2<f32>(cell) + vec2<f32>(margin + span * rJx, margin + span * rJy) - layerShift) * invGrid;

        let halfLen = halfLenCell * invGrid;
        let reach = halfLen * 1.06 + maxDist;
        let dp = lp - pMid;
        if (dot(dp, dp) > reach * reach) {
            continue;
        }

        let h1 = nm_hash_u32(h0 ^ 0x85ebca6bu);
        let rAng = f32(h1 & 0xffffu) * INV_U16;
        let rBend = f32(h1 >> 16u) * INV_U16;
        let ang = select(
            baseAngle + (rAng - 0.5) * 0.55,
            baseAngle + (rAng - 0.5) * TAU,
            layer == 1
        );
        let bendRatio = (rBend - 0.5) * 0.24;

        let dir = vec2<f32>(cos(ang), sin(ang));
        let lu = abs(dp.x * dir.x + dp.y * dir.y);
        let lv = -dp.x * dir.y + dp.y * dir.x;
        let segX = halfLen * (1.0 - 0.22 * bendRatio * bendRatio);
        let segY = halfLen * bendRatio;
        let denom = segX * segX + segY * segY;
        let t = clamp((lu * segX + lv * segY) / max(denom, 1e-12), 0.0, 1.0);
        let dxSeg = lu - segX * t;
        let dySeg = lv - segY * t;
        let d2 = dxSeg * dxSeg + dySeg * dySeg;
        if (d2 >= maxDist2) {
            continue;
        }

        let exposure = min(1.0, (1.0 - t) * 1.6);
        let cov = (1.0 - smoothstep(max(halfWidth - aa, 0.0), maxDist, sqrt(d2))) * exposure;
        scratchMask = max(scratchMask, cov);
    }

    let scratchStrength = clamp(scratchMask * alpha, 0.0, 1.0);
    let result = max(base.rgb, vec3<f32>(scratchStrength));
    return vec4<f32>(result, base.a);
}
