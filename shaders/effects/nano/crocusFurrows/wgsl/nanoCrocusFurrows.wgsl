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
    var fine: f32 = noise2(p * 34.0);
    var high: f32 = 0.088 + 0.096 * fbm(p * 5.5);
    var albedo: f32 = 0.29;
    var dye: f32 = 0.21;
    for (var i: i32 = 0; i < 7; i++) {
        var k: f32 = f32(i);
        var key: f32 = hash21(latticeCell(vec2f(42.0, k)));
        var pt: vec2f = rot(vec2f(0.677 * sqrt(6.0 - k), 0.0), k * 2.4);
        var q: vec2f = rot(p - pt + vec2f(0.29, 0.107), 3.3 * key + 0.18 * drive * sin(t + k));
        q *= vec2f(1.16, 1.96);
        q.y += q.x * q.x * (0.21 + 0.12 * sin(k));
        var rr: f32 = dot(q, q);
        var cap: f32 = sqrt(max(0.0, 1.0 - rr));
        var breadth: f32 = (0.047 + 0.23 * shape + 0.043 * drive * sin(k + t)) * max(0.0, 1.0 - 1.25 * q.x * q.x);
        var g: f32 = smax(abs(q.y + 0.048 * sin(q.x * 3.4)) - breadth, abs(q.x) - 0.88, 0.118);
        var slit: f32 = 1.0 - smoothstep(-0.049, 0.043, g);
        var rail: f32 = bell(13.0 * (g - 0.077));
        var ridges: f32 = pulse(68.0 * g + 1.65 * sin(16.0 * q.x + 4.0 * g));
        var seedcoat: f32 = 0.173 + 0.056 * k + cap * (0.185 + 0.056 * rail - 0.119 * slit);
        var z: f32 = seedcoat + 0.019 * ridges - 0.034 * q.y;
        var m: f32 = smoothstep(-0.014, 0.067, 1.0 - rr);
        high = mix(high, z, m);
        albedo = mix(albedo, 0.43 + 0.286 * cap - 0.286 * slit + 0.101 * fine + 0.07 * rail, m);
        dye = mix(dye, 0.23 + 0.47 * key + 0.2 * rail, m);
    }
    return vec4f(high, albedo, dye, 0.45 + 0.27 * fine);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 4.7085;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 1.512) * drive;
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
