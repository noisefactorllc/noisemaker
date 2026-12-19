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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    // Fixed specimen orientation at 0.42 radians.
    var q: vec2f = mat2x2f(0.9130889403, 0.4077604531, -0.4077604531, 0.9130889403) * p;
    q += vec2f(0.076 * drive * cos(t), 0.11 * drive * sin(t));
    var bend: f32 = atan2(q.y, q.x + 0.00001);
    var r: f32 = length(q);
    var shear: f32 = exp(-4.4 * abs(q.y)) * (0.24 + 0.79 * shape);
    var vac: f32 = 1.0 - smoothstep(0.01, 0.39, r);
    var u: vec2f = 5.3 * q;
    u.x += bend / TAU + shear * cos(q.x * 4.1);
    u.y *= 2.0 / sqrt(3.0);
    u.y += 0.55 * shear * sin(4.1 * q.x + 0.8 * drive * cos(t));
    var sum: f32 = 0.0;
    var gold: f32 = 0.0;
    // Convolve each Gaussian site with the pixel footprint, preserving its integral.
    let pitch = 5.3 * (2.0 * (1.0 - 0.080 * drive * cos(t)) / (zoom * fullResolution.y));
    let weight = vec2f(1.0) / (vec2f(1.0) + (26.0 / 12.0) * pitch * pitch * vec2f(1.0, 4.0 / 3.0));
    let peak = sqrt(weight.x * weight.y);
    for (var i: i32 = -1; i <= 1; i++) {
        var row: f32 = floor(u.y) + f32(i);
        var x: f32 = u.x - 0.5 * row;
        var atom: f32 = hash21(latticeCell(vec2f(floor(x + 0.5), row)));
        var d: vec2f = vec2f(cell(x), u.y - row - 0.5);
        var core: f32 = peak * exp(-dot(d * weight, d) * 13.0);
        sum += core * (0.62 + 0.31 * atom + 0.31 * shear);
        gold += core * step(0.74, atom);
    }
    var h: f32 = (1.0 - vac) * sum;
    return vec4f(0.12 + 0.57 * h + 0.12 * shear, 0.15 + 0.56 * h, 0.08 + 0.72 * gold + 0.56 * shear, 0.32);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 1.161;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.104) * drive;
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
