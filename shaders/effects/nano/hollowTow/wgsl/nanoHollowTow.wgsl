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
    var q: vec2f = rot(p, -0.61) * vec2f(1.057, 1.346);
    q += 0.18 * vec2f(noise2(1.3 * q), noise2(1.6 * q + vec2f(5.0)));
    var ground: f32 = 0.054 + 0.078 * fbm(8.0 * q);
    var sheet: vec4f = vec4f(ground, 0.27, 0.12, 0.61);
    var frontZ: f32 = 0.0;
    var corner: vec2f = floor(q);
    for (var i: i32 = -1; i < 2; i++) {
        for (var j: i32 = -1; j < 2; j++) {
            var id: vec2f = corner + vec2f(f32(i), f32(j));
            var r: f32 = hash21(latticeCell(id));
            var uv: vec2f = q - id - vec2f(0.41 + 0.13 * r, 0.41 + 0.2 * hash21(latticeCell(id + vec2f(17.0))));
            var w: f32 = 0.373 + 0.176 * r - 0.039 * drive * cos(t + r * TAU);
            var z: f32 = 0.4 + 0.43 * hash21(latticeCell(id - vec2f(8.0)));
            var tip: f32 = length(uv);
            var a: f32 = atan2(uv.y, uv.x + 0.00001) + r * TAU + 0.12 * drive * sin(t + 3.8 * r);
            var ports: f32 = 3.0 + floor(r * 5.9);
            var b: f32 = cell(a * ports / TAU) * TAU / ports;
            var reliefN: f32 = noise2(uv * 8.13 + id);
            var radius: f32 = (0.066 + 0.171 * shape + 0.059 * drive * cos(t + r * TAU)) * w;
            var hole: f32 = 0.076 * (reliefN - 0.52) + smin(length(vec2f(tip * cos(b) - w * 0.51, tip * sin(b))), tip, 0.031) - radius;
            var dark: f32 = 1.0 - smoothstep(-0.048, 0.012, hole);
            var side: f32 = length(vec2f(uv.x, max(uv.y, min(0.0, uv.y + (0.396 + 0.112 * drive * sin(t + 4.8 * r)) * z))));
            var wall: f32 = 1.0 - smoothstep(w - 0.021, w + 0.012, side);
            var face: f32 = 1.0 - smoothstep(w - 0.072, w, tip);
            var h: f32 = z + 0.051 * bell((tip - w * 0.83) / 0.052) - 0.134 * dark - 0.14 * (1.0 - face);
            var mask: f32 = wall * smoothstep(0.0, 0.018, z - frontZ);
            frontZ = mix(frontZ, z, mask);
            sheet = mix(sheet, vec4f(h, 0.267 + 0.406 * face - 0.367 * dark + 0.162 * reliefN, 0.26 + 0.53 * r, 0.49), mask);
        }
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
    var p: vec2f = rot(q, -rotation * PI / 180.0) / zoom;
    var arrival: f32 = 2.76 * p.y + 0.87 * p.x;
    var localPhase: f32 = t - arrival + 0.63 * sin(t - arrival + 0.9);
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
