fn nm_hash_u32(u: u32) -> u32 {
    let state: u32 = u * 747796405u + 2891336453u;
    let word: u32 = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

fn nm_hash_uvec3(v: vec3<u32>) -> u32 {
    return nm_hash_u32(v.x ^ nm_hash_u32(v.y ^ nm_hash_u32(v.z)));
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

fn nm_cell_hash2(cell: vec2<i32>, seedU: u32) -> u32 {
    return nm_hash_uvec3(vec3<u32>(bitcast<u32>(cell.x), bitcast<u32>(cell.y), seedU));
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
const GRID_FREQ: f32 = 3.0;

fn valueNoise2D(p: vec2<f32>, seedU: u32) -> f32 {
    let i = nm_lattice_ivec2(p);
    let f = p - vec2<f32>(i);
    let u = f * f * (3.0 - 2.0 * f);
    let a = nm_hash_to_unorm(nm_cell_hash2(i, seedU));
    let b = nm_hash_to_unorm(nm_cell_hash2(i + vec2<i32>(1, 0), seedU));
    let c = nm_hash_to_unorm(nm_cell_hash2(i + vec2<i32>(0, 1), seedU));
    let d = nm_hash_to_unorm(nm_cell_hash2(i + vec2<i32>(1, 1), seedU));
    let x0 = a + (b - a) * u.x;
    let x1 = c + (d - c) * u.x;
    return x0 + (x1 - x0) * u.y;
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

    let halfWidth = 0.5 * max(1.25 * px, 1.0 / 360.0);
    let aa = 0.85 * px;
    let spawnProb = clamp(0.11 + clamp(uniforms.density, 0.0, 1.0) * 0.34, 0.0, 1.0);

    let baseSeed = nm_seed_u32(uniforms.seed);
    let layerSeed = baseSeed * 1000u + 42u;
    let flowSeed = nm_hash_u32(layerSeed ^ 0x9e3779b9u);
    let brightSeed = nm_hash_u32(layerSeed ^ 0x517cc1b7u);
    let invGrid = 1.0 / GRID_FREQ;

    let layerAngle = nm_hash_to_unorm(nm_hash_u32(layerSeed ^ 0x6c8e9cf5u)) * TAU;
    let kinkFactor = 0.55 + f32(layerSeed % 45u) / 45.0;
    let bright = 0.67 + 0.33 * valueNoise2D(p * 32.0, brightSeed);

    let gp = p * GRID_FREQ;
    let baseCell = nm_lattice_ivec2(gp - vec2<f32>(0.5));

    var accRgb = vec3<f32>(0.0);
    var accAlpha: f32 = 0.0;

    for (var dy: i32 = 0; dy <= 1; dy = dy + 1) {
        for (var dx: i32 = 0; dx <= 1; dx = dx + 1) {
            let cell = baseCell + vec2<i32>(dx, dy);
            let rA = nm_pcg3d(vec3<u32>(bitcast<u32>(cell.x), bitcast<u32>(cell.y), layerSeed));
            if (nm_hash_to_unorm(rA.x) > spawnProb) {
                continue;
            }

            let jitter = vec2<f32>(0.06 + 0.88 * nm_hash_to_unorm(rA.y), 0.06 + 0.88 * nm_hash_to_unorm(rA.z));
            let pMid = (vec2<f32>(cell) + jitter) * invGrid;

            let rB = nm_pcg3d(rA ^ vec3<u32>(0xa5a5a5a5u, 0x3c6ef372u, 0xbb67ae85u));
            let halfLen = (0.20 + 0.22 * nm_hash_to_unorm(rB.x)) * invGrid;
            let reach = halfLen + halfWidth + aa;
            let dp = p - pMid;
            if (dot(dp, dp) > reach * reach) {
                continue;
            }

            let baseAngle = layerAngle + (nm_hash_to_unorm(rB.y) - 0.5) * 0.65;
            let fwd = vec2<f32>(cos(baseAngle), sin(baseAngle));
            let fMid = valueNoise2D(pMid * 4.0, flowSeed);
            let fPos = valueNoise2D((pMid + fwd * halfLen) * 4.0, flowSeed);
            let fNeg = valueNoise2D((pMid - fwd * halfLen) * 4.0, flowSeed);
            let c1 = (fPos - fNeg) * kinkFactor * 2.2 + (nm_hash_to_unorm(rB.z) - 0.5) * 0.9;
            let c2 = (fPos + fNeg - 2.0 * fMid) * kinkFactor * 3.2;

            let ds = halfLen * 0.25;
            var bestCov: f32 = 0.0;

            var cur = pMid;
            for (var s: i32 = 0; s < 4; s = s + 1) {
                let k = (f32(s) + 0.5) * 0.25;
                let ang = baseAngle - c1 * k + c2 * k * k;
                let nxt = cur - vec2<f32>(cos(ang), sin(ang)) * ds;
                let dt = segDistT(p, cur, nxt);
                let u = 0.5 - (f32(s) + dt.y) * 0.125;
                let exposure = 1.0 - abs(1.0 - 2.0 * u);
                let w = halfWidth * (0.25 + 0.75 * exposure);
                let cov = (1.0 - smoothstep(max(w - aa, 0.0), w + aa, sqrt(dt.x))) * exposure;
                bestCov = max(bestCov, cov);
                cur = nxt;
            }

            cur = pMid;
            for (var s: i32 = 0; s < 4; s = s + 1) {
                let k = (f32(s) + 0.5) * 0.25;
                let ang = baseAngle + c1 * k + c2 * k * k;
                let nxt = cur + vec2<f32>(cos(ang), sin(ang)) * ds;
                let dt = segDistT(p, cur, nxt);
                let u = 0.5 + (f32(s) + dt.y) * 0.125;
                let exposure = 1.0 - abs(1.0 - 2.0 * u);
                let w = halfWidth * (0.25 + 0.75 * exposure);
                let cov = (1.0 - smoothstep(max(w - aa, 0.0), w + aa, sqrt(dt.x))) * exposure;
                bestCov = max(bestCov, cov);
                cur = nxt;
            }

            if (bestCov > 0.001) {
                let rC = nm_pcg3d(rB ^ vec3<u32>(0x13198a2eu, 0x03707344u, 0xa4093822u));
                var hairRgb = vec3<f32>(
                    nm_hash_to_unorm(rC.x) * 30.0,
                    nm_hash_to_unorm(rC.y) * 30.0,
                    nm_hash_to_unorm(rC.z) * 30.0
                ) * (1.0 / 255.0);
                hairRgb = clamp(hairRgb * bright, vec3<f32>(0.0), vec3<f32>(1.0));

                let srcA = clamp(bestCov * 0.78, 0.0, 1.0);
                accRgb = hairRgb * srcA + accRgb * (1.0 - srcA);
                accAlpha = srcA + accAlpha * (1.0 - srcA);
            }
        }
    }

    let outA = accAlpha * alpha;
    let result = base.rgb * (1.0 - outA) + accRgb * alpha;
    return vec4<f32>(result, base.a);
}
