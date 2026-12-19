@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> shape: f32;
@group(0) @binding(6) var<uniform> motion: f32;

const TAU: f32 = 6.28318530718;
const PI: f32 = 3.14159265359;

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

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = p + vec2f(0.196, -0.057);
    var n: f32 = fbm(p * 9.1);
    var r: f32 = length(q);
    var core: f32 = sqrt(max(0.0, 0.27 - r * r));
    var m: f32 = smoothstep(-0.012, 0.016, 0.52 - r + 0.029 * (n - 0.5));
    var pitting: f32 = bell(6.0 * (noise2(q * 18.0) - 0.54));
    var high: f32 = mix(0.06 + 0.21 * n, 0.366 + 0.457 * core + 0.051 * n - 0.037 * pitting, m);
    var dye: f32 = 0.15 + 0.47 * m;
    var albedo: f32 = 0.26 + 0.34 * m + 0.17 * n;
    for (var i: i32 = 0; i < 4; i++) {
        var k: f32 = f32(i);
        var opening: f32 = 0.17 + 0.413 * shape + 0.183 * drive * sin(k + t);
        var u: vec2f = rot(q, k * PI * 0.5 - 0.36);
        var a: f32 = atan2(u.y, u.x + 0.00001) + PI;
        var arclen: f32 = (a - 0.38) / 4.61;
        var twist: f32 = 0.28 + 0.72 * pulse(11.53 * arclen + 1.369 * k - drive * sin(t));
        var breadth: f32 = 0.031 + 0.103 * twist + 0.093 * bell(13.0 * (arclen - 0.918));
        var v: f32 = r - (0.34 + opening * arclen + 0.51 * arclen * arclen + 0.024 * cos(4.0 * a + k));
        var side: f32 = smax(abs(v) - breadth, max(-arclen, arclen - 1.0), 0.122);
        var bias: f32 = sin(6.0 * arclen + k + 0.45 * drive * cos(t));
        var h: f32 = 0.54 + 0.12 * bias + 0.059 * bell(15.0 * arclen) + clamp(v, -0.2, 0.2) * 0.81 * bias + 0.043 * bell(47.0 * (side + 0.019)) + 0.014 * pulse(v * 178.0) + 0.09 * bell(v / breadth);
        var edge: f32 = smoothstep(-0.005 - 0.75 * px(), 0.014 + 0.88 * px(), -side);
        var take: f32 = edge * smoothstep(-0.022, 0.025, h - high);
        high = mix(high, h, take);
        albedo = mix(albedo, 0.487 + 0.17 * arclen + 0.159 * twist + 0.114 * n, take);
        dye = mix(dye, 0.49 + 0.24 * bias, take);
    }
    return vec4f(high, albedo, dye, n * 0.5 + 0.15);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 1.3545;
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
