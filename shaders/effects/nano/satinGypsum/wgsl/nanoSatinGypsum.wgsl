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
    var v: vec2f = rot(p, -0.34);
    var grain: f32 = fbm(8.0 * p);
    var h: f32 = 0.08 + 0.18 * grain;
    var a: f32 = 0.21 + 0.19 * grain;
    var dye: f32 = 0.08;
    for (var i: i32 = 0; i < 5; i++) {
        var j: f32 = f32(i);
        var swing: f32 = drive * cos(t + j * 2.93);
        var q: vec2f = v - vec2f(-1.93 + 0.903 * j, -1.47 + 0.213 * sin(2.4 * j));
        q = rot(q, 0.319 * cos(1.94 * j) + 0.14 * swing);
        var r: f32 = length(q);
        var fan: f32 = atan2(q.x, q.y + 0.00001);
        var ray: f32 = (fan + 0.141 * r * cos(2.57 * j) + 0.009 * grain) * (13.5 + 2.42 * cos(j));
        var b: f32 = floor(ray + 0.5);
        var rnd: f32 = hash21(latticeCell(vec2f(b, j)));
        var l: f32 = (1.49 + 1.13 * rnd + 0.239 * drive * cos(t + 0.74 * b + j)) * (1.0 - 0.58 * fan * fan);
        var side: f32 = cell(ray);
        var ripples: f32 = mix(grain, pulse(side * 19.0 + 0.57 * grain), smoothstep(63.0 * px(), 134.0 * px(), r));
        var tip: f32 = 8.0 * (r - l) + side * (1.35 - 2.8 * rnd);
        var d: f32 = max(abs(side) - 0.557, tip);
        var root: f32 = smoothstep(0.045, 0.824, r);
        d = max(d, abs(b) - 4.11 - shape * 7.3);
        var section: f32 = sqrt(max(0.0, 1.0 - 3.8 * side * side));
        var z: f32 = 0.265 + 0.098 * j + 0.124 * mix(grain, rnd, root) + 0.078 * section * root + 0.008 * ripples - 0.11 * fan * fan - 0.092 * smoothstep(-0.79, 0.0, tip);
        var k: f32 = smoothstep(-0.06, 0.06, -d) * root * smoothstep(-0.015, 0.015, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.29 + 0.31 * rnd + 0.052 * ripples + 0.143 * section + 0.23 * smoothstep(-0.79, -0.65, tip), k);
        dye = mix(dye, 0.24 + 0.53 * r / 1.8, k);
    }
    return vec4f(h, a, dye, 0.39);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 0.8385;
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
