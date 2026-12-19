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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, 0.59);
    var bend: f32 = 0.157 * sin(2.44 * q.x + drive * sin(t));
    var y: f32 = (q.y + bend) / (0.707 + 0.085 * cos(q.x * 3.9));
    var axial: f32 = sqrt(max(0.0, 1.0 - y * y));
    var theta: f32 = atan2(y, max(axial, 0.003));
    var uv: vec2f = vec2f(4.71 * q.x, 4.19 * theta + 1.38 * q.x + 0.64 * drive * cos(t));
    var film: f32 = fbm(uv * 2.8);
    uv += 0.292 * vec2f(sin(uv.y), cos(uv.x)) + vec2f(0.152 * film);
    var voids: f32 = 0.0;
    var lips: f32 = 0.0;
    var salt: f32 = 0.0;
    for (var i: i32 = -1; i < 2; i++) {
        for (var j: i32 = -1; j < 2; j++) {
            var id: vec2f = floor(uv) + vec2f(f32(i), f32(j));
            var seed: f32 = hash21(latticeCell(id));
            var c: vec2f = id + vec2f(0.21) + 0.58 * vec2f(seed, hash21(latticeCell(id + vec2f(7.0))));
            var d: f32 = length(uv - c) - (0.124 + 0.235 * shape + 0.065 * drive * sin(t + seed * TAU)) * (0.53 + seed);
            voids = smax(voids, 1.0 - smoothstep(-0.144, 0.05, d), 0.018);
            lips += bell(d * 13.6);
            salt += seed * bell(d * 3.7);
        }
    }
    var h: f32 = 0.233 + 0.448 * axial + 0.062 * film + 0.026 * lips - 0.102 * voids;
    var m: f32 = 1.0 - smoothstep(0.99, 1.01, abs(y));
    var base: f32 = 0.093 + 0.073 * noise2(q * vec2f(2.42, 19.2)) + 0.091 * bell(11.61 * cell(q.y * 3.17 + 0.51 * sin(q.x * 3.11 + drive * sin(t))));
    return vec4f(mix(base, h, m), mix(0.44, 0.527 + 0.175 * axial - 0.376 * voids, m), 0.2 + m * 0.47 * salt, 0.58);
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
    p += rot(orbit, 4.104) * drive;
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
