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
    var v: vec2f = p - vec2f(-0.41, 0.24);
    var r: f32 = length(v);
    var dome: f32 = sqrt(max(0.0, 1.0 - r * r * 0.294));
    var u: vec2f = rot(v, 0.24) * 3.86 / (0.545 + 0.47 * sqrt(0.063 + dome * dome));
    u += 0.323 * drive * vec2f(cos(t), sin(t));
    var grid: vec2f = vec2f(1.0, 1.73205);
    var a: vec2f = fract(u / grid + vec2f(0.5)) * grid - grid * 0.5;
    var b: vec2f = fract(u / grid) * grid - grid * 0.5;
    var w: vec2f = a;
    if (length(b) < length(a)) { w = b; }
    var scale: f32 = hash21(latticeCell(floor(2.0 * (u - w) + vec2f(0.07))));
    var f: vec2f = abs(w);
    var hex: f32 = smax(f.x, dot(f, vec2f(0.5, 0.8660254)), 0.067);
    var lens: f32 = sqrt(max(0.0, 1.0 - 4.0 * hex * hex));
    var ring: f32 = bell((hex - 0.457) / min(0.065, 0.016 + px() * 1.6));
    var pores: f32 = mix(0.25, pulse(45.0 * w.y) * pulse(42.0 * w.x), smoothstep(0.07, 0.61, dome));
    var z: f32 = 0.203 + 0.266 * dome + (0.083 + 0.18 * shape) * lens + 0.032 * ring + 0.025 * scale + 0.008 * pores;
    var hair: vec2f = a - vec2f(0.0, 0.564);
    var bristle: f32 = seg(hair, vec2f(0.0), vec2f(0.191 + 0.044 * drive * sin(t + v.y), -0.429));
    var shaft: f32 = bell(bristle * (11.1 + 16.0 * abs(hair.y)));
    z = smax(z, 0.215 + (0.296 + 0.243 * dome) * shaft, 0.027);
    var mask: f32 = smoothstep(0.0, 0.22, dome);
    return vec4f(mix(0.09 + 0.10 * noise2(p * 23.0), z, mask), 0.28 + mask * (0.082 + 0.227 * lens + 0.121 * ring + 0.139 * dome - 0.136 * w.y + 0.093 * shaft + 0.063 * scale), 0.19 + 0.48 * lens + 0.23 * scale, 0.74 - 0.56 * lens);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 1.29;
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
