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

fn pulse(x: f32) -> f32 {
    return 0.5 + 0.5 * cos(x);
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, 0.54);
    var grit: f32 = fbm(q * vec2f(15.0, 23.0));
    var ripple: f32 = 0.034 * grit + 0.128 * noise2(q * 2.33);
    var h: f32 = 0.082 + 0.167 * grit;
    var a: f32 = 0.24;
    var dye: f32 = 0.15;
    for (var i: i32 = 0; i < 17; i++) {
        var j: f32 = f32(i);
        var r: f32 = fract(j * 0.38196);
        var cx: f32 = cos(4.17 * j) * 0.81;
        var swing: f32 = drive * sin(t + j + 2.513 * q.x);
        var v: vec2f = q - vec2f(cx, (r - 0.53) * 2.81);
        var curl: f32 = 0.19 * v.x * v.x * sin(j) + (0.067 + 0.18 * shape) * sin(v.x * 3.08 + j + 0.619 * swing);
        v.y -= curl + ripple;
        var taper: f32 = 1.0 - 0.632 * abs(v.x) - 0.157 * grit;
        var d: f32 = smax(abs(v.y) - (0.233 + 0.023 * swing) * taper, abs(v.x) - 1.12 - 0.21 * r, 0.076);
        var lip: f32 = bell(39.0 * (v.y - (0.185 + 0.023 * swing) * taper));
        var split: f32 = mix(grit, pulse(95.0 * v.y + 0.726 * grit + 0.62 * j), 1.0 - smoothstep(0.014, 0.034, px()));
        var z: f32 = 0.247 + 0.029 * j + 0.111 * curl + 0.107 * lip + 0.012 * split + 0.492 * v.y;
        var k: f32 = smoothstep(-0.009, 0.009, -d) * smoothstep(-0.009, 0.009, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.279 + 0.18 * split + 0.17 * grit + 0.15 * lip + 0.096 * swing, k);
        dye = mix(dye, 0.18 + 0.62 * r + 0.08 * split, k);
    }
    return vec4f(h, a, dye, 0.74);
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
