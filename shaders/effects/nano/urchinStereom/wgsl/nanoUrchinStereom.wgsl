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

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var uv: vec2f = rot(p, 0.31);
    var skeletonZ: f32 = 0.09;
    var albedo: f32 = 0.16;
    var dye: f32 = 0.15;
    var n: f32 = fbm(uv * 6.0);
    for (var i: i32 = 0; i < 4; i++) {
        var k: f32 = f32(i);
        var q: vec2f = rot(uv, 1.91 * k);
        q += 0.034 * (k + 1.0) * drive * vec2f(cos(t), sin(t + 0.35 * k));
        var w: vec2f = q * (5.36 - 0.7 * k) + vec2f(11.5 * k);
        var a: vec2f = w + 0.314 * vec2f(noise2(w * 1.78), noise2(w * 2.39));
        var h: f32 = noise2(a) - (0.46 + 0.062 * drive * sin(t + q.x));
        var j: f32 = noise2(a + vec2f(22.0, -4.0)) - 0.53;
        var web: f32 = smin(abs(h), abs(j) + 0.074, 0.144);
        var thickness: f32 = (0.062 + 0.085 * shape) * (0.74 + n);
        var coverage: f32 = smoothstep(-0.016 - px() * 1.04, 0.041 + px() * 1.32, thickness - web);
        var arch: f32 = sqrt(max(0.0, thickness * thickness - web * web));
        var z: f32 = 0.118 + 0.119 * k + arch * 1.053 + 0.151 * noise2(w * 0.68) + 0.062 * n;
        skeletonZ = mix(skeletonZ, z, coverage);
        dye = mix(dye, 0.17 + 0.161 * k + 0.13 * n, coverage);
        albedo = mix(albedo, 0.17 + 0.129 * k + 1.34 * arch + 0.064 * n, coverage);
    }
    return vec4f(skeletonZ, albedo, dye, 0.31 + 0.33 * n);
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
    p += rot(orbit, 2.376) * drive;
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
