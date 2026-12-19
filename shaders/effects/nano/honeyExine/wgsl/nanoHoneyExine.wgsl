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
    var q: vec2f = rot(p + vec2f(0.31, -0.54), -0.24);
    var r: f32 = length(q);
    var dome: f32 = sqrt(max(0.0, 1.0 - r * r * 0.357));
    var v: vec2f = q / (0.51 + 0.61 * dome);
    v += 0.081 * vec2f(cos(4.0 * v.y + drive * cos(t)), sin(3.3 * v.x + drive * sin(t)));
    var u: vec2f = v * 5.4;
    var first: f32 = 6.0;
    var second: f32 = 6.0;
    var tag: f32 = 0.0;
    for (var i: i32 = 0; i < 9; i++) {
        var k: f32 = f32(i);
        var id: vec2f = floor(u) + vec2f(k - 3.0 * floor(k / 3.0) - 1.0, floor(k / 3.0) - 1.0);
        var key: f32 = hash21(latticeCell(id));
        var mid: vec2f = id + 0.7 * vec2f(key, hash21(latticeCell(id + vec2f(57.0)))) + vec2f(0.15);
        var d: f32 = length(mid - u);
        second = min(second, max(first, d));
        if (d < first) { tag = key; }
        first = min(first, d);
    }
    var edge: f32 = bell((second - first) / (0.119 + shape * 0.282 + min(0.077, 2.0 * px() / max(0.243, dome))));
    var grit: f32 = noise2(v * 34.0);
    var pore: f32 = length((v - vec2f(-0.144, -0.546)) * vec2f(1.055, 1.01));
    var mouth: f32 = 0.249 + drive * 0.042 * sin(t);
    var rim: f32 = bell((pore - mouth) * 19.0);
    var network: f32 = 0.143 * edge + 0.052 * edge * grit * grit;
    var iris: f32 = pulse(14.0 * atan2(v.y + 0.546, v.x + 0.1441)) * rim;
    var z: f32 = 0.243 + dome * 0.282 + 0.152 * rim + 0.053 * iris + mix(-0.114, network, smoothstep(mouth - 0.078, mouth + 0.085, pore));
    var mask: f32 = smoothstep(-0.01, 0.032, 1.61 - r + (grit - 0.5) * 0.031);
    return vec4f(mix(0.085 + 0.135 * fbm(p * 6.2), z, mask), 0.24 + mask * (0.14 + 0.23 * edge + 0.211 * rim + 0.21 * dome + 0.137 * iris), 0.17 + 0.42 * edge + 0.23 * rim + 0.16 * tag, 0.48 + 0.33 * edge);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 3.5475;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.216) * drive;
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
