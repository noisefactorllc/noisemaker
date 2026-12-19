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

fn smax(a: f32, b: f32, k: f32) -> f32 {
    return -smin(-a, -b, k);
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
    var grit: f32 = fbm(7.0 * p);
    var bed: vec2f = rot(p, 0.55);
    var trough: f32 = cell(bed.y * 1.23);
    var scales: f32 = bell(4.2 * trough) * (0.107 + 0.04 * pulse(bed.x * 53.0));
    var high: f32 = 0.08 + 0.12 * grit + scales;
    var localStain: f32 = 0.15;
    var albedo: f32 = 0.27 + 0.13 * grit + scales;
    for (var i: i32 = 0; i < 5; i++) {
        var k: f32 = f32(i);
        var seed: f32 = hash21(latticeCell(vec2f(k, 13.0)));
        var q: vec2f = rot(p, -0.62 + 0.25 * cos(4.4 * k) + 0.11 * drive * sin(t + k));
        q -= vec2f(0.75 * sin(9.0 * k) + drive * 0.325 * cos(t + 1.4 * k), 0.53 * (k - 2.0) + 0.06 * seed);
        var x: f32 = q.x * (0.5 + 0.17 * seed);
        var y: f32 = q.y + 0.14 * x * x - 0.035 * sin(x * 3.7);
        var width: f32 = (0.21 + 0.18 * shape) * max(0.0, 1.0 - x * x);
        var boundary: f32 = smax(abs(y) - width, abs(x) - 0.98, 0.043);
        var rim: f32 = bell((boundary + 0.028) * 95.0);
        var keel: f32 = bell(35.0 * y);
        var rail: f32 = bell(107.0 * (abs(y) - 0.038));
        var bar: f32 = x * 33.0 - abs(y) * 6.4 * x;
        var pits: f32 = length(vec2f(cell(bar) * 1.35, cell(abs(y) * 23.0)));
        var pore: f32 = bell(3.1 * pits) * smoothstep(0.043, 0.071, abs(y)) * (1.0 - rim);
        var convex: f32 = sqrt(max(0.0, (-boundary) * 3.0));
        var undercut: f32 = bell(65.0 * (boundary + 0.066));
        var z: f32 = 0.252 + 0.104 * k + 0.129 * convex + 0.051 * keel + 0.023 * rail - 0.061 * pore + 0.033 * rim - 0.021 * undercut - 0.043 * x;
        var mask: f32 = smoothstep(-0.67 * px(), 0.021 + 0.5 * px(), -boundary) * smoothstep(0.0, 0.061, 1.0 - abs(x));
        high = mix(high, z, mask);
        localStain = mix(localStain, 0.2 + 0.63 * seed + 0.11 * rail, mask);
        albedo = mix(albedo, 0.598 + 0.148 * keel - 0.25 * pore + 0.125 * convex - 0.41 * y - 0.069 * undercut, mask);
    }
    return vec4f(high, albedo, localStain, 0.38 + grit * 0.22);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 0.4515;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 3.24) * drive;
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
