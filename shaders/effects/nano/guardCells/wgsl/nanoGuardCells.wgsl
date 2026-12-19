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
    var v: vec2f = rot(p, 0.53);
    var w: vec2f = v + 0.21 * vec2f(sin(3.8 * v.y), cos(3.8 * v.x));
    var bed: f32 = noise2(w * 3.4);
    var lip: f32 = bell(6.5 * (bed - 0.52));
    var high: f32 = 0.21 + 0.072 * lip + 0.087 * bed + 0.057 * fbm(w * 16.2);
    var dye: f32 = 0.18 + 0.23 * bed;
    var albedo: f32 = 0.43 + 0.06 * lip;
    for (var i: i32 = 0; i < 5; i++) {
        var k: f32 = f32(i);
        var rnd: f32 = hash21(latticeCell(vec2f(k, 33.0)));
        var offset: vec2f = vec2f(0.93 * (k - 2.0), 0.49 * sin(2.75 * k + 1.7));
        var q: vec2f = rot(v - offset, 1.33 + (rnd - 0.5) * 1.9);
        var x: f32 = q.x / (0.55 + 0.34 * rnd);
        var bow: f32 = 1.0 - x * x;
        var width: f32 = 0.053 + 0.109 * shape + drive * 0.046 * sin(k + t);
        var delta: f32 = abs(q.y + 0.11 * x * x) - (0.118 + width) * bow;
        var guard: f32 = 0.13 * 0.13 * bow - delta * delta;
        var bedding: f32 = bell(4.46 * abs(q.y)) * bell(1.02 * x);
        high += 0.101 * bedding;
        var z: f32 = sqrt(max(0.0, guard));
        var gap: f32 = smax(abs(q.y + 0.11 * x * x) - width * bow, abs(x) - 0.96, 0.071);
        var flanks: f32 = bell(11.8 * (gap - 0.306));
        high += 0.039 * flanks;
        var rim: f32 = bell(67.0 * (gap - 0.046));
        var trench: f32 = 1.0 - smoothstep(-0.043, 0.011, gap);
        var bars: f32 = pulse(x * 56.0 + 3.9 * sin(2.4 * x + delta * 4.0));
        var form: f32 = 0.352 + 2.408 * z + 0.069 * rim - 0.141 * trench + 0.017 * bars * smoothstep(0.0, 0.082, z) + 0.068 * q.y;
        var mask: f32 = max(smoothstep(-0.015, 0.002, guard), trench);
        high = mix(high, form, mask);
        dye = mix(dye, 0.44 + 0.31 * rnd + 0.2 * rim, mask);
        albedo = mix(albedo, 0.481 + 1.614 * z + 0.098 * rim - 0.24 * trench + 0.098 * bedding, mask);
    }
    return vec4f(high, albedo, dye, 0.28 + 0.33 * bed);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 4.773;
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
