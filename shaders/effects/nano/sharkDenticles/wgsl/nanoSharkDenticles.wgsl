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
    var p2: vec2f = rot(p, -0.648);
    p2.y += 0.15 * sin(2.9 * p2.x + drive * 0.51 * cos(t));
    var uv: vec2f = p2 * vec2f(1.83, 1.61) + 0.073 * vec2f(cos(5.0 * p2.y), sin(3.8 * p2.x));
    var grain: f32 = noise2(p * 42.0);
    var high: f32 = 0.1 + 0.11 * grain;
    var albedo: f32 = 0.32;
    var dye: f32 = 0.17;
    for (var i: i32 = 0; i < 3; i++) {
        var k: f32 = floor(uv.y) - 1.0 + f32(i);
        var lane: f32 = uv.x + k * 0.5;
        var tag: f32 = hash21(latticeCell(vec2f(floor(lane + 0.5), k)));
        var x: f32 = cell(lane);
        var y: f32 = uv.y - k + 0.139 * tag;
        var cap: f32 = 0.47 - 0.96 * abs(y - 0.018) * abs(y - 0.018);
        var v: f32 = abs(x) - 0.256 * (1.05 - 0.35 * y);
        var middle: f32 = smax(abs(x) - 0.217 + 0.217 * max(y, 0.0), y - 1.038, 0.075);
        var prong: f32 = smax(abs(v) + 0.32 * (y - 0.734), max(y - 0.784, -y - 0.381), 0.047);
        var edge: f32 = smin(abs(x) - cap, smin(middle, prong, 0.032), 0.053);
        edge = smax(edge, max(-0.51 - y, abs(x) - 0.482), 0.081);
        var lift: f32 = drive * sin(t + k + 4.7 * tag);
        var rails: f32 = bell(x * 14.0) + 0.79 * bell(18.0 * v);
        var z: f32 = 0.453 + 0.195 * y + 0.062 * tag + 0.089 * lift + (0.044 + 0.097 * shape) * rails - 0.227 * x * x;
        var m: f32 = smoothstep(-0.009 - px() * 1.2, 0.03 + px() * 1.73, -edge) * smoothstep(-0.026, 0.027, z - high);
        high = mix(high, z, m);
        albedo = mix(albedo, 0.461 + 0.201 * rails + 0.122 * grain + 0.125 * y + 0.054 * lift, m);
        dye = mix(dye, 0.16 + 0.48 * tag + 0.23 * rails, m);
    }
    return vec4f(high, albedo, dye, 0.21 + 0.28 * grain);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 3.612;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 5.832) * drive;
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
