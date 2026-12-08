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
const GRID_FREQ: f32 = 2.4;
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

    let halfWidth = 0.5 * max(1.25 * px, 1.0 / 360.0);
    let aa = 0.85 * px;
    let maxHalo = halfWidth + aa;
    let spawnProb = clamp(0.11 + clamp(uniforms.density, 0.0, 1.0) * 0.34, 0.0, 1.0);
    let baseSeed = nm_seed_u32(uniforms.seed);
    let invGrid = 1.0 / GRID_FREQ;
    let baseAngle = nm_hash_to_unorm(nm_hash_u32(baseSeed ^ 0x6c8e9cf5u)) * TAU;

    var accRgb = vec3<f32>(0.0);
    var accAlpha: f32 = 0.0;

    for (var layer: i32 = 0; layer < 2; layer = layer + 1) {
        let layerSeed = baseSeed * 1000u + u32(layer) * 197u + 42u;
        let ls = nm_hash_u32(layerSeed ^ 0x243f6a88u);
        let layerShift = vec2<f32>(f32(ls & 0xffffu), f32(ls >> 16u)) * INV_U16
            + vec2<f32>(f32(layer) * 0.5);

        let gp = p * GRID_FREQ + layerShift;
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

        let haloCell = maxHalo * GRID_FREQ;
        let maxHalfCell = max((0.49 - haloCell) / 1.15, 0.04);
        let halfLenCell = min(0.18 + 0.16 * rLen, maxHalfCell);
        let margin = halfLenCell * 1.15 + haloCell;
        let span = max(1.0 - 2.0 * margin, 0.0);
        let pMid = (vec2<f32>(cell) + vec2<f32>(margin + span * rJx, margin + span * rJy) - layerShift) * invGrid;

        let halfLen = halfLenCell * invGrid;
        let reach = halfLen * 1.15 + maxHalo;
        let dp = p - pMid;
        if (dot(dp, dp) > reach * reach) {
            continue;
        }

        let h1 = nm_hash_u32(h0 ^ 0x85ebca6bu);
        let rAng = f32(h1 & 0xffu) * INV_U8;
        let rC1 = f32((h1 >> 8u) & 0xffu) * INV_U8;
        let rC2 = f32((h1 >> 16u) & 0xffu) * INV_U8;
        let ang = baseAngle + (rAng - 0.5) * 1.4;
        let c1 = (rC1 - 0.5) * 0.72;
        let c2 = (rC2 - 0.5) * 0.48;

        let dir = vec2<f32>(cos(ang), sin(ang));
        let u = dp.x * dir.x + dp.y * dir.y;
        let v = -dp.x * dir.y + dp.y * dir.x;
        let uClamp = clamp(u, -halfLen, halfLen);
        let s = uClamp / max(halfLen, 1e-6);
        let s2 = s * s;
        let curveY = (c1 * (s2 - 0.333333) + c2 * s * (s2 - 0.5)) * halfLen;
        let slope = 2.0 * c1 * s + c2 * (3.0 * s2 - 0.5);
        let dx = u - uClamp;
        let dy = v - curveY;
        let d2 = dx * dx + (dy * dy) / (1.0 + slope * slope);

        let exposure = 1.0 - abs(s);
        let w = halfWidth * (0.25 + 0.75 * exposure);
        let maxDist = w + aa;
        if (d2 >= maxDist * maxDist) {
            continue;
        }

        let cov = (1.0 - smoothstep(max(w - aa, 0.0), maxDist, sqrt(d2))) * exposure;
        if (cov > 0.001) {
            let hC = nm_hash_u32(h1 ^ 0x13198a2eu);
            let bright = 0.67 + 0.33 * f32(hC >> 24u) * INV_U8;
            var hairRgb = vec3<f32>(
                f32(hC & 0xffu) * INV_U8 * 30.0,
                f32((hC >> 8u) & 0xffu) * INV_U8 * 30.0,
                f32((hC >> 16u) & 0xffu) * INV_U8 * 30.0
            ) * (1.0 / 255.0);
            hairRgb = clamp(hairRgb * bright, vec3<f32>(0.0), vec3<f32>(1.0));

            let srcA = clamp(cov * 0.78, 0.0, 1.0);
            accRgb = hairRgb * srcA + accRgb * (1.0 - srcA);
            accAlpha = srcA + accAlpha * (1.0 - srcA);
        }
    }

    let outA = accAlpha * alpha;
    let result = base.rgb * (1.0 - outA) + accRgb * alpha;
    return vec4<f32>(result, base.a);
}
