@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> shape: f32;
@group(0) @binding(6) var<uniform> motion: f32;

const TAU: f32 = 6.28318530718;
const PI: f32 = 3.14159265359;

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
    var grit: f32 = fbm(p * 15.0);
    var h: f32 = 0.068 + 0.178 * grit;
    var a: f32 = 0.13 + 0.22 * grit;
    var dye: f32 = 0.1;
    for (var i: i32 = 0; i < 4; i++) {
        var n: f32 = f32(i);
        var q: vec2f = p - vec2f(cos(n * 2.14), sin(n * 2.14)) * vec2f(1.51, 1.03);
        if (i == 3) { q = (p + vec2f(0.428, -0.337)) * vec2f(0.71, 1.24); }
        var r: f32 = length(q);
        var phi: f32 = atan2(q.y, q.x + 0.00001) + 0.36 * n + 0.081 * drive * sin(t + n);
        var ang: f32 = cell(phi * 6.0 / TAU) * TAU / 6.0;
        var radial: f32 = cos(phi - ang + n * 2.33);
        var defect: f32 = smoothstep(0.11, 0.89, r) * (0.036 * grit + 0.139 * radial);
        r += defect;
        var v: vec2f = vec2f(cos(ang), abs(sin(ang))) * r;
        var arm: f32 = 1.117 + 0.199 * radial + 0.137 * drive * cos(t + n * 2.36 + radial);
        var d: f32 = max(v.y - 0.054 + 0.029 * r, v.x - arm);
        var pointD: f32 = max(abs(v.x - arm * 0.79) * 0.43 + v.y, 0.0);
        d = smin(d, pointD - 0.069, 0.017);
        for (var j: i32 = 0; j < 7; j++) {
            var f: f32 = f32(j);
            var base: f32 = (0.148 + 0.136 * f) * (0.564 + 0.378 * arm);
            var span: f32 = (0.213 + 0.217 * shape - 0.035 * f + 0.114 * sin(4.6 * f + n + radial)) * arm;
            var u: vec2f = rot(v - vec2f(base, 0.0), -PI / 3.0);
            var tuft: f32 = 0.015 * pulse(83.0 * (u.x - 0.81 * abs(u.y)) + 0.779 * grit);
            var leaf: f32 = max(abs(u.y) - 0.02 - tuft + 0.025 * u.x, max(-u.x, u.x - span));
            d = smin(d, leaf, 0.013);
        }
        var aa: f32 = max(0.002, 0.792 * px());
        var k: f32 = smoothstep(-aa, aa, -d);
        var z: f32 = 0.29 + 0.15 * n - 0.076 * r - 1.916 * d + 0.052 * radial * r;
        h = mix(h, z, k);
        a = mix(a, 0.439 + 0.237 * grit - 0.087 * r - 2.21 * d, k);
        dye = mix(dye, 0.24 + 0.51 * r, k);
    }
    return vec4f(h, a, dye, 0.48);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 4.386;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.16) * drive;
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
