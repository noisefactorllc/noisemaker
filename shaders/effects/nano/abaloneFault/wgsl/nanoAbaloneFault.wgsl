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
    var q: vec2f = rot(p, -0.36);
    var sand: f32 = fbm(q * vec2f(10.0, 14.8));
    var breakage: f32 = 0.25 * q.y + 0.26 * sin(q.y * 3.3) + 0.15 * sand - q.x - 0.39;
    var stepHeight: f32 = smoothstep(-0.031, 0.03, breakage + 0.09 * drive * sin(t));
    q.y += 0.093 * stepHeight + 0.123 * sin(q.x * 1.41) + 0.041 * sand;
    var grid: f32 = 5.86 * q.y + 0.096 * sin(3.17 * q.x);
    var row: f32 = floor(grid + 0.5);
    var key: f32 = hash21(latticeCell(vec2f(row, 1.0)));
    var u: f32 = 0.883 * q.x + 2.73 * key + drive * 0.22 * sin(row + t) + 0.091 * sand + 0.29 * cell(grid) * (0.5 - key);
    var tag: f32 = hash21(latticeCell(vec2f(floor(u + 0.5), row)));
    var side: f32 = 0.5 - abs(cell(grid));
    var d: f32 = smin(side, (0.5 - abs(cell(u))) * 4.83, 0.12);
    var channel: f32 = 1.0 - smoothstep(0.0, 0.063 + 0.152 * shape, d);
    var edge: f32 = bell(12.0 * (side - 0.135));
    var asperity: f32 = edge * noise2(vec2f(q.x * 63.0, row)) * noise2(q * 37.0);
    var bevel: f32 = bell(23.0 * (breakage + 0.09 * drive * sin(t)));
    var z: f32 = 0.328 + 0.196 * stepHeight + 0.172 * tag - 0.126 * channel + 0.048 * sand + 0.151 * asperity + 0.082 * bevel + 0.136 * cell(grid) * (0.31 + key);
    return vec4f(z, 0.62 + 0.16 * tag + 0.105 * edge - 0.34 * channel, 0.16 + 0.28 * stepHeight + 0.36 * key + 0.13 * sand, 0.41 + 0.51 * edge);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 5.3535;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.376) * drive;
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
