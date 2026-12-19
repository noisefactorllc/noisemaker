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
    var q: vec2f = rot(p, -0.73);
    q.x += 0.17 * sin(q.y * 2.2);
    var fleck: f32 = fbm(6.5 * p);
    var high: f32 = 0.079 + 0.091 * fleck;
    var albedo: f32 = 0.21;
    var dye: f32 = 0.13;
    var uv: vec2f = q * 14.0 + vec2f(0.43 * sin(4.0 * p.y), 0.47 * cos(3.9 * p.x));
    for (var i: i32 = 0; i < 13; i++) {
        var k: f32 = f32(i) / 12.0;
        var v: vec3f = vec3f(uv.x + 1.65 * k, uv.y - 0.78 * k, 6.27 * k + 1.7 * fleck + 0.95 * drive * sin(t + q.x));
        var d: f32 = abs(dot(sin(v), cos(v.yzx)));
        var material: f32 = smoothstep(-0.096 - 3.79 * px(), 0.053 + 3.75 * px(), 0.31 + 0.38 * shape - d);
        var ridge: f32 = bell(3.1 * d);
        var z: f32 = 0.175 + 0.429 * k + 0.053 * ridge + 0.042 * fleck;
        high = mix(high, z, material);
        albedo = mix(albedo, 0.31 + 0.343 * k + 0.085 * ridge, material);
        dye = mix(dye, 0.16 + 0.58 * k, material);
    }
    var x: f32 = cell(q.x * 2.41);
    var rail: f32 = bell(11.1 * x);
    var strand: f32 = bell(12.0 * cell(q.y * 8.2 + x * 0.91 + 0.19 * fleck));
    var skeleton: f32 = smax(rail, 0.74 * strand, 0.238);
    var crack: f32 = smoothstep(0.271, 0.39, q.y + 0.71 * fleck + 0.16 * sin(q.x * 4.0));
    var mask: f32 = smoothstep(0.16, 0.58, skeleton) * crack;
    return vec4f(mix(high, 0.627 + 0.14 * skeleton + 0.084 * rail + 0.034 * fleck, mask), mix(albedo, 0.577 + 0.214 * rail + 0.061 * fleck, mask), mix(dye, 0.84, mask), fleck * 0.49 + 0.15);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 3.999;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.648) * drive;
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
