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
    var q: vec2f = rot(p, -0.35);
    q += vec2f(0.15 * sin(q.y * 3.5), 0.11 * sin(q.x * 3.9));
    var u: vec2f = q * vec2f(2.81, 2.36);
    var fine: f32 = noise2(p * 52.0);
    var high: f32 = 0.162 + 0.046 * fine;
    var albedo: f32 = 0.3;
    var dye: f32 = 0.24;
    for (var i: i32 = 0; i < 9; i++) {
        var k: f32 = f32(i);
        var id: vec2f = floor(u) + vec2f(k - 3.0 * floor(k / 3.0) - 1.0, floor(k / 3.0) - 1.0);
        var rng: f32 = hash21(latticeCell(id));
        var mid: vec2f = id + vec2f(0.32) + vec2f(rng, hash21(latticeCell(id + vec2f(18.0)))) * 0.36;
        var v: vec2f = u - mid;
        var bend: f32 = 0.151 + drive * 0.267 * sin(1.9 * p.x - p.y + t + 0.44 * rng);
        v.x -= bend * max(0.0, 1.0 - length(v));
        var a: f32 = atan2(v.y, v.x + 0.00001);
        var r: f32 = length(v);
        var ribs: f32 = pulse(a * 11.0 + 6.4 * r + 0.84 * sin(a * 3.0 + rng));
        var peak: f32 = bell(r * (2.46 + rng * 1.72));
        var skirt: f32 = bell(r * 1.84);
        var z: f32 = 0.21 + skirt * 0.21 + (0.111 + 0.19 * shape + 0.14 * rng) * peak;
        z += 0.054 * ribs * skirt * smoothstep(0.025, 0.17, r) + 0.014 * fine + 0.019 * bell((r - 0.13) * 32.0);
        var blend: f32 = smoothstep(-0.015, 0.015, z - high);
        high = smax(high, z, 0.029);
        dye = mix(dye, 0.24 + 0.35 * peak + 0.34 * rng, blend);
        albedo = mix(albedo, 0.511 + 0.177 * skirt + 0.183 * peak, blend);
    }
    return vec4f(high, albedo, dye, 0.34 + 0.42 * fine);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 2.193;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 3.888) * drive;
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
