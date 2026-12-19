@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> shape: f32;
@group(0) @binding(6) var<uniform> motion: f32;

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

fn rot(p: vec2f, angleRad: f32) -> vec2f {
    return cos(angleRad) * p + sin(angleRad) * vec2f(-p.y, p.x);
}

fn px() -> f32 {
    return 2.0 / (fullResolution.y * zoom);
}

fn hash21(id: vec2i) -> f32 {
    var x: u32 = u32(id.x) * 1597334677u + u32(id.y) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

fn latticeCell(p: vec2f) -> vec2i {
    return vec2i(floor(p));
}

fn noise2(p: vec2f) -> f32 {
    var a: vec2f = floor(p);
    var f: vec2f = fract(p);
    var u: vec2f = f * f * (vec2f(3.0) - 2.0 * f);
    var b: f32 = mix(hash21(latticeCell(a)), hash21(latticeCell(a + vec2f(1.0, 0.0))), u.x);
    var c: f32 = mix(hash21(latticeCell(a + vec2f(0.0, 1.0))), hash21(latticeCell(a + vec2f(1.0))), u.x);
    return mix(b, c, u.y);
}

fn fbm(p: vec2f) -> f32 {
    var q: vec2f = p;
    var value: f32 = 0.0;
    var weight: f32 = 0.53333333;
    for (var i: i32 = 0; i < 4; i++) {
        value += weight * noise2(q);
        q = vec2f(q.x * 1.79 - q.y * 1.13, q.x * 1.13 + q.y * 1.79) + vec2f(8.4, 4.6);
        weight *= 0.5;
    }
    return value;
}

fn smin(a: f32, b: f32, k: f32) -> f32 {
    var h: f32 = clamp(0.5 + 0.5 * (b - a) / max(k, 0.00001), 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
}

fn bell(x: f32) -> f32 {
    return exp(-x * x);
}

fn pulse(x: f32) -> f32 {
    return 0.5 + 0.5 * cos(x);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var haze: f32 = fbm(p * 7.1);
    var fog: vec2f = rot(p, 1.17);
    var snow: f32 = noise2(fog * vec2f(1.53, 2.19));
    var strands: f32 = bell(cell(fog.y * 2.67 + 0.29 * sin(3.6 * fog.x + drive * sin(t)) + 0.67 * snow) * 19.0);
    var glints: f32 = pulse(17.0 * fog.x + 8.14 * fog.y);
    var sheet: vec4f = vec4f(0.068 + 0.092 * haze + 0.059 * strands, 0.26 + 0.21 * haze + 0.081 * strands, 0.34, 0.65);
    for (var i: i32 = 0; i < 15; i++) {
        var f: f32 = f32(i);
        var seed: f32 = hash21(latticeCell(vec2f(f, 7.0)));
        var q: vec2f = rot(p, 0.73 + f * 1.944);
        var z: f32 = f / 14.0;
        var a: f32 = q.x * (1.6 + seed) + f * 0.71;
        var bow: f32 = 0.09 * sin(a + 0.67 * drive * sin(t + f));
        var x: f32 = q.x + seed * 1.64 + 0.207 * drive * sin(t - f);
        var y: f32 = q.y + (seed - 0.5) * (2.75 - 1.86 * z) + bow;
        var unit: f32 = 0.65 + seed * 1.2;
        var u: f32 = cell(x / unit) * unit;
        var strand: f32 = 0.009 + 0.021 * z;
        var lobe: f32 = length(vec2f(u * 0.55, y)) - (0.04 + shape * 0.16) * (0.42 + z * 0.65);
        var d: f32 = smin(abs(y) - strand, lobe, 0.037 + 0.022 * shape);
        var h: f32 = 0.188 + 0.53 * z + 0.06 * cos(a) + 0.41 * sqrt(max(0.0, -d));
        var aa: f32 = max(1.58 * px(), 0.004);
        var cover: f32 = 1.0 - smoothstep(-aa, aa, d);
        var nextMat: vec4f = vec4f(h, 0.428 + 0.212 * z + 0.102 * glints + 0.065 * haze, 0.15 + 0.73 * bell(u / 0.179), 0.22);
        sheet = mix(sheet, nextMat, cover * smoothstep(0.0, 0.022, h - sheet.x));
    }
    return sheet;
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 1.8705;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 1.08) * drive;
    var surface: vec4f = specimen(p, t, drive);
    var grain: f32 = noise2(p * 87.0) - 0.5;
    var grain2: f32 = noise2(p * 187.0) - 0.5;
    var rough: f32 = surface.w * (grain + 0.52 * grain2);
    surface.x += 0.007 * rough;
    surface.y *= 1.0 + 0.27 * rough;
    return clamp(surface, vec4f(0.0), vec4f(1.0));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
