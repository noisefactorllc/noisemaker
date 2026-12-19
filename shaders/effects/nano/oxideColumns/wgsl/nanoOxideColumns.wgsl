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

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, 0.53) * vec2f(1.96, 3.57);
    q += vec2f(noise2(q * 0.78), noise2(q * 1.14)) * 0.219;
    var grit: f32 = fbm(q * 5.8);
    var h: f32 = 0.065 + 0.091 * grit;
    var a: f32 = 0.18;
    var dye: f32 = 0.13;
    for (var i: i32 = 0; i < 12; i++) {
        var j: f32 = f32(i);
        var row: f32 = floor(q.y) + floor(j / 3.0) - 2.0;
        var b: f32 = fract(0.5 * row);
        var col: f32 = floor(q.x - b) + j - floor(j / 3.0) * 3.0 - 1.0;
        var rnd: f32 = hash21(latticeCell(vec2f(col, row)));
        var lift: f32 = 0.65 + 0.296 * drive * sin(t - row * 0.69 + col * 0.59);
        var tall: f32 = 0.221 + (0.78 + 1.11 * shape) * lift * rnd;
        tall += 0.176 * cos(0.92 * col - 0.81 * row) + 0.079 * grit;
        tall = smin(tall, 1.365, 0.227);
        var v: vec2f = q - vec2f(col + b, row + tall);
        var x: f32 = abs(v.x);
        var hex: f32 = max(x, 0.61 * x + 0.748 * abs(v.y));
        var d: f32 = max(x, 0.61 * x + 0.748 * max(v.y, -v.y - tall)) - 0.456;
        var top: f32 = 1.0 - smoothstep(0.435, 0.468, hex);
        var hollow: f32 = hex + 0.067 * (0.63 - lift) + 0.095 * (grit - 0.5);
        var crater: f32 = smoothstep(0.713, 0.94, rnd) * (1.0 - smoothstep(0.233, 0.305, hollow));
        var edge: f32 = bell(22.0 * (hex - 0.405));
        var z: f32 = 0.225 + 0.347 * tall + 0.126 * top + 0.161 * min(v.y, 0.0) + 0.04 * grit - 0.116 * crater + 0.021 * edge;
        var aa: f32 = max(0.013, 2.26 * px());
        var k: f32 = smoothstep(-aa, aa, -d) * smoothstep(-0.01, 0.01, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.244 + 0.19 * rnd + 0.314 * top - 0.268 * crater + 0.092 * cos(39.0 * v.y) * (1.0 - top), k);
        dye = mix(dye, 0.22 + 0.48 * rnd + 0.17 * top, k);
    }
    return vec4f(h, a, dye, 0.28 + 0.41 * grit);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 4.1925;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.752) * drive;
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
