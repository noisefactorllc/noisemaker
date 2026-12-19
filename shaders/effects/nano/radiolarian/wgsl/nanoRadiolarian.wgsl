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
    var q: vec2f = rot(p - vec2f(-0.38, -0.16), drive * 0.26 * cos(t));
    var grain: f32 = fbm(p * 8.0);
    var high: f32 = 0.076 + 0.135 * grain;
    var dye: f32 = 0.26;
    var albedo: f32 = 0.28 + 0.22 * grain;
    for (var j: i32 = 0; j < 2; j++) {
        var k: f32 = f32(j);
        var w: vec2f = (q - rot(vec2f(1.45, 0.83), drive * 0.21 * cos(t)) * (1.0 - k)) / (0.69 + 0.171 * k);
        var dome: f32 = sqrt(max(0.0, 1.0 - dot(w, w)));
        var uv: vec2f = w / (1.0 + dome * 0.79);
        uv += vec2f(sin(13.0 * uv.y), sin(8.0 * uv.x)) * 0.009 + vec2f(cos(t), sin(t)) * drive * (0.048 - 0.042 * k);
        var b: vec2f = uv * 7.3;
        var grid: vec2f = vec2f(1.0, 1.73205);
        var f: vec2f = fract(b / grid + vec2f(0.5)) * grid - grid * 0.5;
        var g: vec2f = fract(b / grid) * grid - grid * 0.5;
        var hole: f32 = min(length(f), length(g)) - (0.24 + 0.17 * shape);
        var soften: f32 = min(0.19, 0.032 + px() * (8.0 - 5.2 * dome));
        var cage: f32 = smoothstep(-soften, soften, hole) * smoothstep(0.018, 0.233, dome);
        var level: f32 = 0.22 + 0.19 * k + dome * 0.293 + 0.046 * bell(9.0 * (hole - 0.085));
        var inner: f32 = bell(6.1 * cell(10.2 * uv.x - 1.72 * sin(6.4 * uv.y))) + bell(5.8 * cell(11.0 * uv.y + 0.741 * cos(4.0 * uv.x)));
        var h: f32 = mix(high, level - 0.22 + 0.043 * inner, smoothstep(0.063, 0.48, dome) * 0.87);
        high = mix(h, level, cage);
        albedo = mix(albedo, 0.506 + 0.344 * dome - 0.103 * w.y, cage);
        dye = mix(dye, 0.29 + k * 0.46, cage);
    }
    for (var i: i32 = 0; i < 11; i++) {
        var a: f32 = f32(i) * 2.39996;
        var rnd: f32 = hash21(latticeCell(vec2f(f32(i), 3.0)));
        var u: vec2f = rot(q, a) - vec2f(0.38 + rnd * 0.415, 0.0);
        var v: f32 = u.x / (0.4 + 0.56 * rnd);
        var socket: f32 = length(u);
        u.y += 0.058 * v * drive * sin(t + a);
        var gap: f32 = abs(u.y) - 0.009 - 0.029 * (1.0 - v) - 0.031 * bell(15.0 * v);
        var shaft: f32 = smin(socket - 0.085, smax(gap, max(-u.x, v - 1.0), 0.046), 0.025);
        var needle: f32 = 0.697 - 0.142 * rnd + 0.213 * v - 0.631 * shaft + 0.025 * bell(102.0 * u.y) + 0.026 * bell(73.0 * (socket - 0.063));
        var alpha: f32 = smoothstep(-0.005 - 0.78 * px(), 0.007 + 0.69 * px(), -shaft) * smoothstep(-0.015, 0.012, needle - high);
        high = mix(high, needle, alpha);
        dye = mix(dye, 0.92, alpha);
        albedo = mix(albedo, 0.718 + 0.133 * v, alpha);
    }
    return vec4f(high, albedo, dye, 0.26 + grain * 0.36);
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
    p += rot(orbit, 2.592) * drive;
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
