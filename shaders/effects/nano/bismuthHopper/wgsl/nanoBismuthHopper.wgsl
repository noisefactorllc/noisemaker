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

fn box2(p: vec2f, b: vec2f) -> f32 {
    var q: vec2f = abs(p) - b;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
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
    var v: vec2f = rot(p, -0.55);
    v.x -= 0.29 * v.y;
    v.y *= 1.22;
    var grit: f32 = fbm(v * 10.0);
    var h: f32 = 0.08 + 0.17 * grit;
    var a: f32 = 0.27;
    var dye: f32 = 0.14;
    for (var i: i32 = 0; i < 7; i++) {
        var j: f32 = f32(i);
        var mid: vec2f = vec2f(cos(j * 2.41), sin(j * 2.41)) * vec2f(1.45, 1.24);
        if (i == 6) { mid = vec2f(-0.03, -0.19); }
        var rise: f32 = drive * sin(t + j);
        var q: vec2f = rot(v - mid, 0.297 * j + 0.104 * rise);
        var scl: f32 = 0.537 + 0.059 * j + 0.045 * rise;
        q /= scl;
        q += vec2f(0.023 * grit, 0.026 * pulse(12.0 * q.x + 1.73 * grit) * grit);
        var r: f32 = box2(q, vec2f(0.973, 0.881 + 0.158 * sin(j))) + 0.95;
        var steps: f32 = (1.0 - r) * (4.1 + 7.87 * shape) - 0.19 * q.x * q.y + 0.431 * rise;
        var ledge: f32 = fract(steps);
        ledge -= smoothstep(1.0 - clamp(px() * 12.0, 0.029, 0.26), 1.0, ledge);
        var ridged: f32 = 0.055 * (ledge - 0.51) + 0.036 * bell(9.0 * (ledge - 0.79));
        var z: f32 = 0.186 + j * 0.048 + 0.395 * r + ridged + 0.109 * q.x + 0.052 * rise;
        var aa: f32 = max(0.006, 1.131 * px() / scl);
        var border: f32 = smoothstep(-aa, aa, 0.986 - r);
        var k: f32 = border * smoothstep(-0.006, 0.006, z + 0.281 * smoothstep(0.62, 0.8, j / 6.0) - h);
        h = mix(h, z, k);
        a = mix(a, (0.28 + 0.31 * ledge + 0.18 * grit + 0.124 * q.y) * (0.36 + 0.64 * r), k);
        dye = mix(dye, 0.19 + 0.62 * pulse(2.51 * (steps - ledge) + j + 0.7 * rise), k);
    }
    return vec4f(h, a, dye, 0.27);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 5.289;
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
