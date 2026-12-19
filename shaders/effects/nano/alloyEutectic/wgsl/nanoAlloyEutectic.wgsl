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

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = p * vec2f(1.05, 1.41);
    var grit: f32 = fbm(26.0 * q);
    var n: f32 = fbm(q * 1.32);
    var slide: vec2f = vec2f(cos(t),sin(t)) * drive;
    q += vec2f(0.19 * n, 0.16 * noise2(q * 2.77 + slide * 0.51));
    var d: f32 = 2.0;
    var l: f32 = 0.0;
    var m: f32 = 0.0;
    // Approximate the pixel footprint with a Gaussian of equal variance.
    let pitch = 2.0 * (1.0 - 0.080 * drive * cos(t)) / (zoom * fullResolution.y);
    let frequency = 36.0 + 83.0 * shape;
    let span = frequency * pitch;
    let contrast = exp(-(span * span) / 24.0);
    for (var j: i32 = -1; j <= 1; j++) {
        for (var i: i32 = -1; i <= 1; i++) {
            var id: vec2f = floor(q) + vec2f(f32(i),f32(j));
            var seed: f32 = hash21(latticeCell(id));
            var a: vec2f = q - id - vec2f(0.25 + seed * 0.49, 0.24 + 0.5 * hash21(latticeCell(id + vec2f(4.0))));
            var dist: f32 = length(a);
            if (dist < d) {
                var axis: vec2f = rot(a, seed * 3.1);
                l = 0.5 + 0.5 * contrast * cos(axis.x * frequency + 3.1 * sin(axis.y * 5.3 + slide.x) + 8.4 * n);
                m = seed;
                d = dist;
            }
        }
    }
    var front: f32 = (0.31 + 0.24 * m) * smoothstep(0.22, 0.73, l);
    return vec4f(0.29 + 0.4 * n + 0.12 * front + 0.021 * grit + 0.19 * (m - 0.5), 0.31 + front * 0.78 + 0.17 * grit, m, 0.37);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 4.1925;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.752) * drive;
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
