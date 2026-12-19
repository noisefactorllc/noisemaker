@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> shape: f32;
@group(0) @binding(6) var<uniform> motion: f32;

const TAU: f32 = 6.28318530718;
const PI: f32 = 3.14159265359;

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

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, -0.42);
    q.y += 0.178 * sin(1.64 * q.x + 0.37 * drive * sin(t));
    var grit: f32 = fbm(q * vec2f(3.2, 19.4));
    var opening: f32 = 0.14 + 0.68 * shape + 0.13 * drive * sin(t);
    var gap: f32 = abs(q.x - 0.19 * sin(4.33 * q.y) - 0.28 * (grit - 0.5));
    var widthY: f32 = 0.636 + 0.18 * sin(q.x * 1.8 + 1.0);
    var d: f32 = smax(abs(q.y) - widthY, opening - gap, 0.18);
    var mask: f32 = 1.0 - smoothstep(-0.039, 0.046, d);
    var cable: f32 = 0.321 + 0.169 * grit + 0.174 * exp(-3.8 * q.y * q.y);
    cable += 0.031 * cos(88.0 * q.y + grit * 1.26);
    var sheet: vec4f = vec4f(mix(0.093 + 0.083 * grit, cable, mask), 0.38 + mask * 0.29, 0.31, 0.7);
    for (var i: i32 = 0; i < 18; i++) {
        var j: f32 = f32(i);
        var seed: f32 = hash21(latticeCell(vec2f(j, 30.0)));
        var x: f32 = q.x * cos(PI * j);
        var curl: f32 = 0.43 * exp(-2.8 * x * x) * sin(3.6 * x + 6.3 * seed + drive * sin(t + j));
        var v: f32 = q.y - (j - 8.5) * 0.073 + 0.044 * sin(j * 1.19) - curl;
        var endX: f32 = opening - 0.91 * seed + 0.097 * sin(2.74 * j);
        var r: f32 = (0.025 + 0.023 * seed) * smoothstep(-0.146, 0.29, x - endX);
        var dist: f32 = length(vec2f(min(x - endX, 0.0), v)) - r;
        var whisker: f32 = 0.043 * sin(x * 5.36 + j + drive * sin(t)) - r * 1.46;
        var fuzz: f32 = length(vec2f(min(x - endX + 0.091 * seed, 0.0), v - whisker));
        dist = smin(dist, fuzz - 0.011, 0.017);
        var h: f32 = 0.427 + 0.29 * seed + 0.095 * curl + 0.078 * sqrt(max(0.0, -dist / 0.05));
        var aa: f32 = max(0.009, 1.8 * px());
        var useF: f32 = (1.0 - smoothstep(-aa, aa, dist)) * smoothstep(0.0, 0.064, h - sheet.x);
        sheet = mix(sheet, vec4f(h, 0.556 + 0.096 * grit + 0.089 * seed, 0.257 + 0.46 * seed, 0.47), useF);
    }
    return sheet;
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 0.516;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.16) * drive;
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
