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

fn bell(x: f32) -> f32 {
    return exp(-x * x);
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var u: vec2f = rot(p, 0.31);
    var q: vec2f = u * vec2f(3.9, 6.6);
    var drift: vec2f = drive * vec2f(sin(t - 0.5 * q.x), 0.69 * sin(2.0 * t + 0.72 * q.y));
    var fleck: f32 = fbm(q * 4.0);
    var coarse: f32 = noise2(q * 0.35 + 0.23 * drift);
    q += vec2f(1.8 * coarse, 2.6 * noise2(q * 0.29 - drift * 0.36));
    var k: f32 = noise2(q + 0.18 * drift) + 0.33 * noise2(q * 2.17);
    var l: f32 = k - 0.66 + 0.36 * (shape - 0.5) + 0.079 * drive * sin(2.0 * t + 3.4 * coarse);
    var band: f32 = bell(13.0 * l);
    var glass: f32 = smoothstep(-0.063, 0.081, l);
    var h: f32 = 0.14 + 0.069 * fleck + 0.24 * coarse + 0.23 * glass + 0.086 * band;
    var holes: f32 = smoothstep(0.71, 0.92, noise2(q * 5.0));
    h -= holes * 0.18 * glass;
    return vec4f(h, 0.48 + 0.25 * glass + 0.14 * band - 0.31 * holes, glass, 0.16 + 0.27 * glass);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var p: vec2f = rot(q, -rotation * PI / 180.0) / zoom;
    var arrival: f32 = 2.32 * p.x - 2.1 * p.y + noise2(1.84 * p);
    var localPhase: f32 = t - arrival + 0.28 * sin(2.0 * t - 0.71 * arrival);
    var surface: vec4f = specimen(p, localPhase, drive);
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
