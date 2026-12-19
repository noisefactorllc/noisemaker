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
    var q: vec2f = rot(p + vec2f(0.26, -0.1), 0.42);
    q.y *= 1.57;
    var grit: f32 = fbm(q * 7.0);
    q += vec2f(0.039 * grit, 0.037 * noise2(q * 4.0));
    var h: f32 = 0.08;
    var a: f32 = 0.18;
    var dye: f32 = 0.16;
    for (var i: i32 = 0; i < 3; i++) {
        var j: f32 = f32(i);
        var v: vec2f = q;
        if (i == 1) { v = (q - vec2f(-1.3, 0.79)) * 1.47; }
        if (i == 2) { v = (q - vec2f(1.48, -0.66)) * 1.08; }
        v = rot(v, j + 0.12 * drive * sin(t + j + length(v)));
        var r: f32 = length(v);
        var theta: f32 = atan2(v.y, v.x + 0.00001);
        var envelope: f32 = (1.0 - 0.061 * cos(3.0 * theta) + 0.012 * sin(6.0 * theta)) * r;
        var pitch: f32 = envelope * (4.06 + 6.0 * shape) - theta / TAU + 0.96 * drive * cos(t + j - 1.52 * envelope);
        var ledge: f32 = fract(pitch);
        var eye: f32 = smoothstep(0.029, 0.161, r);
        var terrace: f32 = ledge - smoothstep(1.0 - clamp(9.4 * px(), 0.044, 0.18), 1.0, ledge);
        var z: f32 = 0.859 - 0.32 * envelope - 0.09 * j + 0.045 * terrace * smoothstep(0.0, 0.16, r);
        var k: f32 = smoothstep(-0.028, 0.028, z - h);
        h = smax(h, z, 0.032);
        a = mix(a, 0.61 + eye * (0.2 * terrace - 0.21 * bell(cell(ledge) * 10.0)) + 0.12 * grit, k);
        dye = mix(dye, 0.22 + 0.24 * j + 0.17 * r, k);
    }
    var speck: f32 = smoothstep(0.84, 0.98, noise2(q * 19.0));
    return vec4f(h + 0.038 * speck, a + 0.17 * speck, dye, grit * 0.74);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 0.129;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.16) * drive;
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
