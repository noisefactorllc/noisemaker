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
    // Fixed specimen orientation at -0.42 radians.
    var q: vec2f = mat2x2f(0.9130889403, -0.4077604531, 0.4077604531, 0.9130889403) * p;
    q.y += 0.223 * q.x * q.x + 0.117 * drive * cos(t + 2.6 * q.x) - 0.177;
    var side: f32 = abs(q.y);
    var v: f32 = q.x - side * (0.82 + shape * 0.72) - 0.091 * sin(side * 5.0 + t + 0.48 * q.x) * drive;
    var lane: f32 = v * 3.49 + 0.057 * sin(5.7 * v + 3.254 * side);
    var key: f32 = hash21(latticeCell(vec2f(floor(lane + 0.5), sign(q.y))));
    var x: f32 = cell(lane);
    var bow: f32 = sqrt(max(0.0, 1.0 - 4.47 * x * x));
    var bands: f32 = pulse(side * 49.0 - 1.15 * bow + 6.3 * key + 0.51 * drive * cos(t + 4.0 * v));
    var rails: f32 = bell(14.0 * (abs(x) - 0.29));
    var w: f32 = max(0.047, 0.138 + 0.048 * shape - 0.044 * q.x);
    var ridge: f32 = sqrt(max(0.0, 1.0 - q.y * q.y / (w * w)));
    var grains: f32 = noise2(q * vec2f(15.0, 117.0));
    var z: f32 = 0.157 + 0.246 * bow + 0.112 * key + 0.067 * rails + 0.026 * bands + 0.051 * sin(3.6 * lane + side);
    var shaft: f32 = 0.45 + 0.253 * ridge + 0.041 * grains - 0.73 * max(0.0, side - w);
    var merge: f32 = smoothstep(-0.106, 0.04, shaft - z);
    var high: f32 = smax(shaft, z, 0.051);
    var tint: f32 = 0.29 + 0.43 * key + 0.208 * bands;
    return vec4f(high, 0.291 + 0.239 * bow + 0.193 * merge + 0.093 * rails + 0.088 * bands, mix(tint, 0.124 + 0.17 * grains, merge), 0.22 + grains * 0.31);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 3.2895;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.0) * drive;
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
