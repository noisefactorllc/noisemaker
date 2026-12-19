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

fn seg(p: vec2f, a: vec2f, b: vec2f) -> f32 {
    var d: vec2f = b - a;
    return length(p - a - d * clamp(dot(p - a, d) / max(0.0000001, dot(d, d)), 0.0, 1.0));
}

fn bell(x: f32) -> f32 {
    return exp(-x * x);
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p - vec2f(0.34, 0.19), 0.2 + 0.17 * drive * sin(t));
    var r: f32 = length(q);
    var dome: f32 = sqrt(max(0.0, 1.0 - 0.754 * r * r));
    var u: vec2f = q / (0.65 + 0.45 * dome);
    var curl: vec2f = vec2f(cos(t), sin(t)) * drive;
    var warp: vec2f = vec2f(noise2(u * 4.37 + curl * 0.73), noise2(u * 3.8 - curl * 0.54));
    var f: vec2f = u * 8.5 + 2.1 * warp;
    var delta: f32 = noise2(f) + 0.236 * noise2(f * 2.05 + vec2f(1.0));
    var fold: f32 = bell(6.4 * (delta - 0.61));
    var groove: f32 = 1.0;
    for (var i: i32 = 0; i < 3; i++) {
        var w: vec2f = rot(q, TAU * f32(i) / 3.0);
        w.y += 0.083 * sin(3.0 * w.x) - 0.14 * w.x * w.x;
        groove = smin(groove, seg(w, vec2f(0.0), vec2f(0.84, 0.0)), 0.04);
    }
    var welt: f32 = bell(17.0 * (groove - 0.079));
    var notch: f32 = bell(32.0 * groove);
    var rough: f32 = noise2(u * 39.0);
    var root: vec2f = p + vec2f(1.562, 0.621);
    var pod: f32 = sqrt(max(0.0, 0.435 - dot(root, root)));
    var base: f32 = 0.078 + 0.123 * fbm(p * 9.4) + pod * (0.25 + 0.083 * fold);
    var z: f32 = 0.258 + 0.308 * dome + (0.063 + 0.147 * shape) * fold * smoothstep(0.04, 0.16, groove) + 0.073 * welt - 0.166 * notch;
    var mask: f32 = smoothstep(-0.03, 0.024, 1.14 - r + 0.036 * (delta - 0.6));
    return vec4f(mix(base, z, mask), 0.226 + mask * (0.15 + 0.182 * fold + 0.099 * welt - 0.123 * notch + 0.222 * dome + 0.067 * rough) + 0.29 * pod, 0.22 + 0.46 * delta + 0.14 * welt, 0.33 + 0.47 * rough);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 3.4185;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 1.08) * drive;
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
