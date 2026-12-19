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

fn seg(p: vec2f, a: vec2f, b: vec2f) -> f32 {
    var d: vec2f = b - a;
    return length(p - a - d * clamp(dot(p - a, d) / max(0.0000001, dot(d, d)), 0.0, 1.0));
}

fn bell(x: f32) -> f32 {
    return exp(-x * x);
}

fn pulse(x: f32) -> f32 {
    return 0.5 + 0.5 * cos(x);
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var st: vec2f = p * 5.4;
    var grit: f32 = fbm(17.0 * p);
    var nearD: f32 = 1.0;
    var tone: f32 = 0.0;
    for (var i: i32 = 0; i < 9; i++) {
        var fi: f32 = f32(i);
        var id: vec2f = floor(st) + vec2f(floor(fi / 3.0) - 1.0, fi - floor(fi / 3.0) * 3.0 - 1.0);
        var delta: vec2f = st - id - vec2f(0.16) - vec2f(hash21(latticeCell(id)), hash21(latticeCell(id + vec2f(34.0, 2.0)))) * 0.68;
        var z: f32 = dot(delta, delta);
        if (z < nearD) { nearD = z; tone = hash21(latticeCell(id)); }
    }
    var h: f32 = 0.211 + 0.12 * grit + 0.16 * tone - 0.19 * nearD;
    var a: f32 = 0.25 + 0.29 * tone + 0.12 * grit;
    var dye: f32 = 0.19 + 0.27 * tone;
    for (var i: i32 = 0; i < 12; i++) {
        var j: f32 = f32(i);
        var seedX: f32 = fract(0.437 + 0.618 * j);
        var q: vec2f = rot(p - vec2f(seedX * 3.2 - 1.67, 0.6 * sin(3.9 * j)), 1.73 * j - 0.23);
        var sway: f32 = 0.125 * drive * sin(j + t);
        var turn: vec2f = vec2f(0.43 + 0.32 * seedX, 0.29 + sway);
        var root: vec2f = vec2f(-0.882, 0.097 - sway);
        var endW: vec2f = vec2f(0.74 + sway, 0.92 + 0.146 * drive * cos(t + j));
        var neck: vec2f = vec2f(-0.41, -0.063 + 0.47 * sway);
        var stem: f32 = smin(seg(q, root, neck), seg(q, neck, turn), 0.027);
        var d: f32 = smin(stem, seg(q, turn, endW), 0.026);
        var heel: f32 = length(q - root);
        d = smin(d, heel - 0.031, 0.064);
        var width: f32 = 0.005 + 0.031 * shape + 0.021 * seedX;
        var cap: f32 = sqrt(max(0.0, 1.0 - max(d, 0.0) * max(d, 0.0) / (width * width)));
        var aa: f32 = max(0.003, 0.77 * px());
        var k: f32 = smoothstep(-aa, aa, width - d);
        var z: f32 = 0.326 + j * 0.037 + 0.074 * cap + 0.137 * q.x + 0.193 * sway * q.y + 0.042 * bell(heel * 18.0);
        k *= smoothstep(-0.028, 0.013, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.47 + 0.31 * cap + 0.088 * seedX - 0.053 * pulse(q.x * 79.0 + 3.81 * sway), k);
        dye = mix(dye, 0.78 + 0.082 * q.x, k);
    }
    return vec4f(h, a, dye, grit);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 1.677;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.592) * drive;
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
