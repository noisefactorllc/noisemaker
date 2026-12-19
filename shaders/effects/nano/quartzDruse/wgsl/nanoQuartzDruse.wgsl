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

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var v: vec2f = rot(p, -0.26);
    var fines: f32 = fbm(v * 13.0);
    var h: f32 = 0.063 + 0.14 * fines;
    var a: f32 = 0.19 + 0.152 * fines;
    var dye: f32 = 0.11;
    for (var i: i32 = 0; i < 21; i++) {
        var j: f32 = f32(i);
        var s: f32 = fract(j * 0.754877 + 0.13);
        var f: f32 = j / 21.0;
        var wave: f32 = drive * cos(5.4 * s + t);
        var growth: f32 = 1.19 - 1.9 * f + 0.81 * s + 0.199 * wave;
        var q: vec2f = rot(v - vec2f(3.96 * (fract(j * 0.38 + 0.08) - 0.5), growth), 0.826 * (s - 0.5) + 0.119 * wave);
        var width: f32 = 0.082 + 0.156 * s + f * 0.166;
        q /= width;
        var taper: f32 = 0.66 + 1.49 * shape;
        var x: f32 = abs(q.x);
        var d: f32 = max(x - 1.0, q.y / taper - 1.0 + 0.8 * x);
        var facet: f32 = min(1.0 - max(x - 0.37, 0.0), 1.0 - q.y / taper - 0.39 * x);
        var bands: f32 = (14.2 + 5.94 * s) * q.y + 10.6 * x + 3.83 * fines;
        var band: f32 = mix(fines, pulse(bands + 2.431 * wave), smoothstep(0.043, 0.156, width));
        var veil: f32 = pulse(5.17 * q.y + 3.18 * x + 2.041 * fines);
        var shoulder: f32 = smoothstep(0.324, 0.386, x);
        var sideTone: f32 = sign(q.x) * shoulder;
        var aa: f32 = max(0.014, 0.936 * px() / width);
        var k: f32 = smoothstep(-aa, aa, -d);
        var z: f32 = 0.23 + 0.53 * f + 0.06 * s + 0.198 * facet + 0.004 * band - 0.024 * shoulder + 0.014 * max(-4.0, q.y);
        h = mix(h, z, k);
        a = mix(a, 0.292 + 0.154 * s + 0.261 * facet + 0.047 * band + 0.113 * sideTone + 0.093 * veil, k);
        dye = mix(dye, 0.23 + 0.38 * s + 0.29 * smoothstep(-1.8, 0.64, q.y), k);
    }
    return vec4f(h, a, dye, 0.24);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 1.0965;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.216) * drive;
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
