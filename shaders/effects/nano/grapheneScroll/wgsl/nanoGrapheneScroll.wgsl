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

fn smax(a: f32, b: f32, k: f32) -> f32 {
    return -smin(-a, -b, k);
}

fn bell(x: f32) -> f32 {
    return exp(-x * x);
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
    var q: vec2f = rot(p + vec2f(0.34, 0.05), 0.371);
    var silk: f32 = fbm(vec2f(5.4 * q.x, 12.1 * q.y));
    q.x *= 0.791;
    q.y += 0.18 * sin(2.59 * q.x + 0.38 * drive * sin(t));
    var r: f32 = length(q);
    var a: f32 = atan2(q.y, q.x + 0.00001);
    var stepR: f32 = 0.164 + 0.186 * shape;
    var farTurn: f32 = length(q - vec2f(1.54, -1.12));
    var carbon: f32 = cell(farTurn / (0.73 * stepR) + 0.71 * silk);
    var deep: f32 = 0.116 + 0.073 * silk + 0.056 * bell(4.9 * carbon) * smoothstep(0.27, 1.14, q.x);
    var sheet: vec4f = vec4f(deep, 0.37, 0.26, 0.79);
    var windingA: f32 = a / TAU + 0.247 * drive * sin(t);
    var growth: f32 = 0.059 * sin(3.0 * a + 0.45 * drive * cos(t)) + 0.029 * (silk - 0.49);
    var wound: f32 = (r - 0.184 - growth) / stepR - windingA;
    var u: f32 = cell(wound);
    var turns: f32 = floor(wound + 0.5) + windingA;
    var cut: f32 = smax(0.08 - turns, turns - 4.52, 0.091);
    var edge: f32 = smax(abs(u) - 0.354, cut, 0.113);
    var rim: f32 = bell((u - 0.224) * 15.18);
    var depth: f32 = 0.496 + 0.153 * cos(2.0 * a + 0.771 * turns) + 0.059 * sin(a + t) * drive + 0.137 * u + 0.09 * silk + 0.065 * rim;
    depth += 0.014 * cos(28.0 * u) + 0.047 * smoothstep(3.86, 4.44, turns);
    var m: f32 = 1.0 - smoothstep(-0.124, 0.071, edge);
    return mix(sheet, vec4f(depth, 0.446 + 0.119 * rim + 0.104 * silk + 0.167 * u, 0.29 + turns * 0.113, 0.51), m);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 5.9985;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.864) * drive;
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
