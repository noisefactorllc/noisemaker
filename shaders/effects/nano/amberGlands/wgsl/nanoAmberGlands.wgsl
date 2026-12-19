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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var u: vec2f = rot(p * 0.773, -0.373);
    var ground: f32 = fbm(u * vec2f(13.0, 3.2));
    var grain: f32 = noise2(26.0 * u);
    var high: f32 = 0.075 + 0.19 * ground;
    var dye: f32 = 0.12 + ground * 0.19;
    var albedo: f32 = 0.24 + 0.21 * ground;
    for (var i: i32 = 0; i < 17; i++) {
        var k: f32 = f32(i);
        var rng: f32 = hash21(latticeCell(vec2f(k, 31.0)));
        var root: f32 = cell(k * 0.618034 + 0.32) * 4.9;
        var crown: f32 = 0.91 - 1.6 * rng;
        var size: f32 = 0.062 + 0.0094 * k + 0.123 * shape;
        var slope: f32 = 0.153 + 0.249 * drive * sin(t + 2.0 * rng + k) - 0.38 * sin(2.12 * k);
        var y: f32 = min(1.0, max(0.0, (u.y + 1.6) / (1.6 + crown)));
        var x: f32 = u.x - root - slope * y * y - 0.072 * sin(y * 5.0 + k);
        var side: f32 = smax(abs(x) - size * (0.19 + 0.15 * (1.0 - y)), u.y - crown, 0.026);
        var q: vec2f = (u - vec2f(root + slope + 0.072 * sin(5.0 + k), crown)) / size;
        q.y *= 1.0 + 0.37 * rng;
        var a: f32 = atan2(q.y + 0.245 * sin(k), q.x + 0.431 * cos(k) + 0.00001);
        var lobes: f32 = pulse(a * 5.0 + 0.82 * q.y);
        var bulb: f32 = length(q) - 0.963 - 0.038 * lobes;
        var head: f32 = smoothstep(-0.11, 0.14, -bulb);
        var d: f32 = smin(side, size * bulb, 0.043);
        var ring: f32 = bell(12.0 * cell(y * 5.0));
        var dome: f32 = sqrt(max(0.0, 1.0 - dot(q, q)));
        var bead: f32 = bell(4.12 * length(q + vec2f(0.248, -0.301)));
        var roll: f32 = bell(5.94 * x / size);
        var ribs: f32 = pulse(83.0 * x + 0.14 * grain);
        var z: f32 = 0.206 + 0.028 * k + 0.035 * y + (0.031 * ring + 0.047 * roll + 0.016 * ribs) * (1.0 - head) + 0.169 * dome + 0.016 * head * lobes + 0.022 * grain;
        var mask: f32 = smoothstep(-0.004 - 0.58 * px(), 0.015 + 0.5 * px(), -d);
        high = mix(high, z, mask);
        albedo = mix(albedo, 0.377 + 0.123 * roll * (1.0 - head) + 0.31 * dome + 0.198 * bead + 0.1 * grain, mask);
        dye = mix(dye, 0.37 + 0.51 * head - 0.15 * lobes, mask);
    }
    return vec4f(high, albedo, dye, 0.66 - 0.46 * dye);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 0.903;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 5.4) * drive;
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
