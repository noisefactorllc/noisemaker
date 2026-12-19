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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, -0.71);
    var patina: f32 = fbm(6.1 * q);
    q.x += 0.062 * patina;
    var h: f32 = 0.076 + 0.21 * patina;
    var a: f32 = 0.21 + 0.12 * patina;
    var dye: f32 = 0.108;
    for (var i: i32 = 0; i < 3; i++) {
        var j: f32 = f32(i);
        var v: vec2f = rot(q - vec2f((j - 1.0) * 1.31, -0.29 * j), 0.71 - 0.53 * j);
        var x: f32 = abs(v.x + 0.029 * sin(v.y * 5.3));
        var u: f32 = 4.13 * (v.y - x * (0.44 + 0.16 * drive * cos(t + j))) + 0.25 * sign(v.x);
        var id: f32 = floor(u + 0.5);
        var r: f32 = hash21(latticeCell(vec2f(id, j)));
        var tip: f32 = 0.226 + 0.618 * r + 0.163 * drive * sin(t + id + j);
        var y: f32 = cell(u) / 4.13;
        var b: f32 = 0.031 + shape * 0.062 + 0.026 * patina;
        var finger: f32 = seg(vec2f(x, y), vec2f(0.0), vec2f(tip, 0.0)) - 0.042 + 0.016 * x;
        var nn: f32 = floor(7.2 * x + 0.5);
        var nub: vec2f = vec2f(cell(7.2 * x) / 7.2, abs(y) - 0.04);
        var bud: f32 = length(nub) - b * (0.796 + 0.239 * cos(id + nn * 2.17 + 1.38 * drive * sin(t + j)));
        var d: f32 = smin(x - 0.077, smin(finger, max(bud, x - tip), 0.027), 0.054);
        var z: f32 = 0.224 + 0.189 * j + 0.063 * mix(patina, r, smoothstep(0.04, 0.15, x)) - 1.47 * d - 0.065 * x;
        var k: f32 = smoothstep(-0.008, 0.008, -d) * smoothstep(-0.012, 0.012, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.36 + 0.18 * r - 1.58 * d + 0.14 * patina, k);
        dye = mix(dye, 0.31 + 0.66 * x, k);
    }
    return vec4f(h, a, dye, 0.31 + 0.57 * patina);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 0.1935;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 1.944) * drive;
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
