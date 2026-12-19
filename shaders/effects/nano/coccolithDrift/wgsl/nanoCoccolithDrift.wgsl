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
    var high: f32 = 0.08 + 0.06 * noise2(p * 29.0);
    var dye: f32 = 0.19;
    var albedo: f32 = 0.3;
    for (var i: i32 = 0; i < 9; i++) {
        var k: f32 = f32(i);
        var seed: f32 = hash21(latticeCell(vec2f(k, 104.0)));
        var len: f32 = 0.566 + 0.425 * seed + 0.216 * bell(k - 8.0);
        var c: vec2f = vec2f(cos(k * 2.4), sin(k * 2.4)) * 0.607 * sqrt(8.0 - k) - vec2f(0.28, 0.085);
        var q: vec2f = rot((p - c) / len, k * 0.92 + 0.265 * drive * sin(t + k));
        q.y *= 1.08 + 0.62 * (1.0 - seed);
        var r: f32 = length(q);
        var a: f32 = atan2(q.y, q.x + 0.00001);
        var f: f32 = cell((32.0 / TAU) * a + 2.2 * r + 0.263 * drive * cos(t + r * 4.0));
        var suture: f32 = bell(8.97 * (0.5 - abs(f)));
        var edge: f32 = smax(0.23 - r, r - 0.78 - 0.29 * shape, 0.091);
        var outline: f32 = smax(edge, (abs(f) - 0.48) * 0.19, 0.057);
        var plate: f32 = smoothstep(-0.009 - px() / len, 0.026 + px() / len, -outline);
        var hub: f32 = bell(14.0 * (r - 0.405));
        var lip: f32 = bell(28.0 * (r - 0.3));
        var bridge: f32 = smoothstep(-0.04, 0.06, min(0.81 - r, r - 0.24));
        var arch: f32 = 0.11 * (1.0 - clamp(r, 0.0, 1.0)) - 0.091 * q.y + 0.031 * sin(3.0 * a);
        var z: f32 = 0.18 + 0.052 * k + arch + hub * 0.048 + lip * 0.043 + plate * (0.053 + 0.064 * f) + 0.016 * pulse(64.0 * a + 24.0 * r + 0.53 * drive * cos(t + r * 4.0));
        z -= 0.036 * suture;
        var mask: f32 = max(plate, bridge);
        high = mix(high, z, mask);
        dye = mix(dye, seed * 0.63 + 0.29 * hub + 0.12, mask);
        albedo = mix(albedo, 0.47 + plate * 0.178 + 0.137 * lip - 0.127 * q.y + 0.089 * hub, mask);
    }
    return vec4f(high, albedo, dye, 0.43 - 0.16 * dye);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 3.741;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 5.184) * drive;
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
