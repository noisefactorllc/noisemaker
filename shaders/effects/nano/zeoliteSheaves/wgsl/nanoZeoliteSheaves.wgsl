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
    var v: vec2f = rot(p, 0.54);
    var grit: f32 = fbm(v * 17.0);
    var h: f32 = 0.068 + 0.169 * grit;
    var a: f32 = 0.16 + 0.24 * grit;
    var dye: f32 = 0.16;
    for (var i: i32 = 0; i < 5; i++) {
        var j: f32 = f32(i);
        var wobble: f32 = drive * sin(t + 2.4 * j);
        var q: vec2f = rot(v - vec2f(1.13 * cos(j * 2.32), 0.69 * sin(j * 4.13)), 2.49 * j + 0.08 * wobble);
        if (i == 4) { q = rot(v + vec2f(0.24, 0.119), -0.895 + 0.21 * wobble) * 0.94; }
        var w: f32 = 0.108 + 0.27 * shape + (0.42 + 0.065 * wobble) * q.y * q.y;
        var stream: f32 = (q.x + 0.089 * sin(q.y * 3.991 + wobble + j) + 0.04 * drive * sin(t - 4.72 * q.y + j) + 0.012 * grit) / w;
        var n: f32 = floor(11.1 * stream + 0.5);
        var rnd: f32 = hash21(latticeCell(vec2f(n, j)));
        var sideCut: f32 = smoothstep(0.091 + 4.0 * px(), 0.335 + 6.0 * px(), w);
        var vside: f32 = mix(0.294, abs(cell(11.1 * stream)), sideCut);
        var top: f32 = 0.83 - 0.389 * stream * stream + 0.36 * rnd + 0.095 * drive * sin(t + n + j);
        var z: f32 = 0.286 + j * 0.111 + 0.113 * mix(0.5, rnd, sideCut) + 0.075 * (1.0 - stream * stream) - 0.068 * vside;
        var d: f32 = max(abs(stream) - 1.0, abs(q.y) - top + 0.095 * vside);
        var k: f32 = smoothstep(-0.015, 0.015, -d) * smoothstep(-0.013, 0.013, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.414 + 0.31 * mix(0.5, rnd, sideCut) - 0.22 * vside + 0.067 * q.y + 0.11 * pulse(25.1 * q.y + grit + j), k);
        dye = mix(dye, 0.22 + 0.48 * abs(q.y) + 0.18 * rnd, k);
    }
    return vec4f(h, a, dye, 0.36 + 0.21 * grit);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 0.0;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 6.048) * drive;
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
