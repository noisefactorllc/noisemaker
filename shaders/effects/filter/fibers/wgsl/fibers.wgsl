fn nm_hash_u32(u: u32) -> u32 {
    let state: u32 = u * 747796405u + 2891336453u;
    let word: u32 = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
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
const GRID_FREQ: f32 = 48.0;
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

    let halfWidth = 0.5 * max(2.1 * px, 1.0 / 270.0);
    let aa = 0.75 * px;
    let spawnProb = clamp(0.32 + clamp(uniforms.density, 0.0, 1.0) * 0.68, 0.0, 1.0);
    let baseSeed = nm_seed_u32(uniforms.seed);
    let invGrid = 1.0 / GRID_FREQ;

    let layerSeed = baseSeed * 1000u + 1u;
    let ls = nm_hash_u32(layerSeed ^ 0x243f6a88u);
    let layerShift = vec2<f32>(f32(ls & 0xffffu), f32(ls >> 16u)) * INV_U16;

    let gp = p * GRID_FREQ + layerShift;
    let baseCell = nm_lattice_ivec2(gp - vec2<f32>(0.5));

    var accRgb = vec3<f32>(0.0);
    var accAlpha: f32 = 0.0;

    for (var dy: i32 = 0; dy <= 1; dy = dy + 1) {
        for (var dx: i32 = 0; dx <= 1; dx = dx + 1) {
            let cell = baseCell + vec2<i32>(dx, dy);
            let cellKey = (bitcast<u32>(cell.x) * 374761393u) ^ (bitcast<u32>(cell.y) * 668265263u) ^ layerSeed;
            let h0 = nm_hash_u32(cellKey);
            let rSpawn = f32(h0 & 0xffu) * INV_U8;
            if (rSpawn > spawnProb) {
                continue;
            }

            let rLen = f32((h0 >> 8u) & 0xffu) * INV_U8;
            let rJx = f32((h0 >> 16u) & 0xffu) * INV_U8;
            let rJy = f32(h0 >> 24u) * INV_U8;
            let jitter = vec2<f32>(0.06 + 0.88 * rJx, 0.06 + 0.88 * rJy);
            let pMid = (vec2<f32>(cell) + jitter - layerShift) * invGrid;

            let halfLen = (0.30 + 0.16 * rLen) * invGrid;
            let reach = halfLen + halfWidth + aa;
            let dp = p - pMid;
            if (dot(dp, dp) > reach * reach) {
                continue;
            }

            let h1 = nm_hash_u32(h0 ^ 0x85ebca6bu);
            let rAng = f32(h1 & 0xffffu) * INV_U16;
            let rBend = f32(h1 >> 16u) * INV_U16;
            let ang = rAng * TAU;
            let bendRatio = (rBend - 0.5) * 0.64;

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

            let exposure = min(1.0, (1.0 - t) * 1.45);
            let w = halfWidth * (0.40 + 0.60 * exposure);
            let maxDist = w + aa;
            if (d2 >= maxDist * maxDist) {
                continue;
            }

            let cov = (1.0 - smoothstep(max(w - aa, 0.0), maxDist, sqrt(d2))) * exposure;
            if (cov > 0.001) {
                let hC = nm_hash_u32(h1 ^ 0x13198a2eu);
                let bright = 0.92 + 0.28 * f32(hC >> 24u) * INV_U8;
                var fiberRgb = vec3<f32>(
                    75.0 + f32(hC & 0xffu) * INV_U8 * 180.0,
                    75.0 + f32((hC >> 8u) & 0xffu) * INV_U8 * 180.0,
                    75.0 + f32((hC >> 16u) & 0xffu) * INV_U8 * 180.0
                ) * (1.0 / 255.0);
                fiberRgb = clamp(fiberRgb * bright, vec3<f32>(0.0), vec3<f32>(1.0));

                let srcA = clamp(cov * 0.92, 0.0, 1.0);
                accRgb = fiberRgb * srcA + accRgb * (1.0 - srcA);
                accAlpha = srcA + accAlpha * (1.0 - srcA);
            }
        }
    }

    let outA = accAlpha * alpha;
    let result = base.rgb * (1.0 - outA) + accRgb * alpha;
    return vec4<f32>(result, base.a);
}
