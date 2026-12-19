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
    var v: vec2f = rot(p, 0.47);
    var w: f32 = fbm(p * 7.5);
    var h: f32 = 0.075 + 0.21 * w;
    var a: f32 = 0.25 + 0.18 * w;
    var dye: f32 = 0.22;
    for (var i: i32 = 0; i < 19; i++) {
        var j: f32 = f32(i);
        var n: f32 = fract(j * 0.56984);
        var twist: f32 = 0.178 * drive * sin(t + j * 2.02);
        var q: vec2f = v - vec2f(3.67 * n - 1.83, 2.07 * fract(j * 0.75487) - 1.04);
        q = rot(q, 0.442 * cos(j + 3.291) + 0.734 * j + twist);
        var dir: f32 = sign(q.y);
        q.y = abs(q.y);
        q = rot(q, -0.167 - 0.37 * shape - twist * 0.57);
        var wBlade: f32 = (0.123 + 0.103 * n) * (1.0 - 0.39 * q.x);
        var notch: f32 = 0.039 * pulse(112.0 * q.y + w);
        var endD: f32 = abs(q.x - 0.39) - 0.723 - 0.318 * dir * twist + abs(1.69 * q.y) + notch;
        var blade: f32 = max(abs(q.y) - wBlade, endD);
        var rib: f32 = mix(w, pulse(143.0 * q.y + 1.121 * w), 1.0 - smoothstep(0.011, 0.023, px()));
        var shoulder: f32 = 1.0 - smoothstep(0.231, 0.352, abs(q.y) / max(0.059, wBlade));
        var z: f32 = 0.297 + 0.03 * j + 0.097 * q.x + 0.008 * rib + 0.033 * shoulder - 0.61 * abs(q.y) - 0.086 * smoothstep(-0.104, 0.01, endD);
        var aa: f32 = max(0.004, 1.02 * px());
        var k: f32 = smoothstep(-aa, aa, -blade) * smoothstep(-0.01, 0.01, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.434 + 0.08 * dir + 0.083 * shoulder + 0.14 * n + 0.074 * rib + 0.207 * smoothstep(-0.104, -0.092, endD) - 0.073 * q.x, k);
        dye = mix(dye, 0.52 + 0.19 * dir + 0.19 * q.x, k);
    }
    return vec4f(h, a, dye, 0.37);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 6.1275;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 1.728) * drive;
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
