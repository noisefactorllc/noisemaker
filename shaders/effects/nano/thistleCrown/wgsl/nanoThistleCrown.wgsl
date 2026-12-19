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
    var q: vec2f = rot(p + vec2f(0.36, 0.26), 0.238 * drive * cos(t));
    var r: f32 = length(q) / (0.937 + 0.036 * drive * sin(t));
    var dome: f32 = sqrt(max(0.0, 1.0 - r * r));
    var uv: vec2f = q / (0.54 + 0.49 * dome);
    var grit: f32 = fbm(6.7 * uv);
    var pit: f32 = bell((noise2(13.0 * uv) - 0.36) * 5.3);
    var back: vec2f = rot(q - vec2f(1.36, 0.956), 0.085 * drive * sin(t + 2.5));
    var ridge: f32 = pulse(18.0 * atan2(back.y, back.x + 0.00001));
    var bead: f32 = sqrt(max(0.0, 0.65 - dot(back, back) + 0.096 * ridge));
    var body: f32 = smoothstep(-0.016, 0.026, 1.0 - r + (grit - 0.5) * 0.08);
    var high: f32 = mix(0.079 + 0.098 * grit + 0.233 * bead, 0.3 + dome * 0.328 + 0.051 * grit - 0.031 * pit, body);
    var dye: f32 = 0.27 + body * 0.38;
    var albedo: f32 = 0.22 + 0.24 * body + 0.096 * grit - 0.106 * pit + 0.318 * dome + 0.18 * bead;
    for (var i: i32 = 0; i < 26; i++) {
        var k: f32 = f32(i);
        var rh: f32 = sqrt((k + 0.5) / 26.0);
        var v: vec2f = rot(q, 2.39996 * k);
        var s: f32 = (0.08 + 0.18 * rh) * (0.63 + shape + drive * 0.18 * sin(k * 0.95 + t));
        var root: vec2f = vec2f(0.94 * rh, 0.0);
        var tip: vec2f = root + vec2f(s, drive * 0.028 * cos(2.0 * k + t));
        var h: f32 = clamp(dot(v - root, tip - root) / dot(tip - root, tip - root), 0.0, 1.0);
        var d: f32 = seg(v, root, tip);
        var radius: f32 = 0.007 + 0.101 * (1.0 - h) * (1.0 - h);
        var z: f32 = 0.315 + 0.327 * sqrt(1.0 - rh * rh) + 0.141 * h + 0.049 * bell(d / radius);
        var mask: f32 = smoothstep(-0.007 - 0.75 * px(), 0.011 + 0.5 * px(), radius - d);
        var blend: f32 = mask * smoothstep(-0.044, 0.024, z - high);
        high = mix(high, smax(high, z, 0.026), blend);
        albedo = mix(albedo, 0.438 + 0.216 * dome + 0.186 * h + 0.083 * bell(d / radius), blend);
        dye = mix(dye, 0.72 + 0.24 * h, blend);
    }
    return vec4f(high, albedo, dye, 0.45 + 0.33 * grit);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 4.4505;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.648) * drive;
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
