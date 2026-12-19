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

fn seg(p: vec2f, a: vec2f, b: vec2f) -> f32 {
    var d: vec2f = b - a;
    return length(p - a - d * clamp(dot(p - a, d) / max(0.0000001, dot(d, d)), 0.0, 1.0));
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
    var q: vec2f = rot(p, 0.42);
    var grit: f32 = fbm(q * 6.26);
    q.y += 0.16 * sin(q.x * 2.66 + 0.66 * drive * sin(t)) + 0.12 * (grit - 0.5);
    var gap: f32 = 0.26 + 0.39 * shape + 0.165 * drive * sin(t) + 0.157 * cos(1.67 * q.x - 0.68);
    var rim: f32 = gap - abs(q.y);
    var d: f32 = rim;
    var swell: f32 = 0.0;
    for (var i: i32 = -5; i < 6; i++) {
        var j: f32 = f32(i);
        var r: f32 = hash21(latticeCell(vec2f(j, 8.0)));
        var u: f32 = q.x - 0.399 * j + 0.134 * cos(j * 2.27);
        u += (r - 0.5) * q.y * 0.67 + 0.05 * sin(3.63 * q.y + drive * cos(t + j));
        var w: f32 = 0.022 + (1.0 - shape) * 0.063 * r + 0.113 * q.y * q.y;
        var filament: f32 = abs(u) - w;
        var fork: f32 = seg(vec2f(u, q.y), vec2f(0.0, -0.13 + 0.29 * r), vec2f(0.176 + 0.189 * r, gap + 0.041)) - 0.011 - 0.016 * r;
        d = smin(d, smin(filament, fork, 0.103 * r + 0.022), 0.161);
        swell += 0.194 * r * bell(u * 8.0);
    }
    var crown: f32 = sqrt(max(0.0, -d));
    var h: f32 = 0.31 + 0.31 * crown + 0.057 * grit + 0.076 * cos(2.35 * q.x - 1.25 * q.y) + swell + 0.074 * bell((d + 0.052) * 14.71);
    var m: f32 = 1.0 - smoothstep(-0.018, 0.013, d);
    var z: f32 = 0.12 + 0.06 * grit + 0.056 * sin(21.0 * q.x + 6.9 * q.y + 1.2 * grit);
    return vec4f(mix(z, h, m), 0.3 + 0.27 * m + 0.19 * grit, 0.22 + 0.5 * m * pulse(4.0 * rim), 0.46);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 0.3225;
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
