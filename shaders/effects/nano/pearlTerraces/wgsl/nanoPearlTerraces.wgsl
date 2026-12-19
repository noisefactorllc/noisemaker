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
    var q: vec2f = rot(p - vec2f(-0.625, 0.22), -0.348);
    q.y *= 1.47;
    var n: f32 = fbm(q * 7.0);
    var r: f32 = length(q);
    var a: f32 = atan2(q.y, q.x + 0.00001);
    var contour: f32 = r + 0.09 * n + 0.067 * sin(3.0 * a + 1.5 * r) * smoothstep(0.0, 0.68, r);
    var path: f32 = contour * (6.9 - 3.5 * shape) + a / TAU + drive * 0.335 * sin(t + r * 3.0);
    var stepHeight: f32 = fract(path);
    var cap: f32 = smoothstep(0.036, 0.25, r);
    var seam: f32 = bell(11.0 * cell(path));
    var rim: f32 = bell(8.0 * cell(path + 0.126));
    var dome: f32 = 0.331 + 0.329 * bell(r * 0.812);
    var w: vec2f = rot(q, 0.36) * 11.37 + 0.823 * vec2f(n, noise2(q * 5.41));
    var id: f32 = floor(w.y);
    w.x += 0.48 * id + hash21(latticeCell(vec2f(id, 55.0)));
    var plate: f32 = smin(0.5 - abs(cell(w.x)), min(fract(w.y), 1.0 - fract(w.y)), 0.135);
    var tablet: f32 = smoothstep(0.038, 0.17, plate);
    var grit: f32 = hash21(latticeCell(vec2f(floor(w.x + 0.5), id)));
    var z: f32 = dome + cap * (0.073 * stepHeight - 0.035 * seam + 0.049 * rim) + 0.041 * tablet * grit + 0.044 * n;
    return vec4f(z, 0.457 + 0.101 * tablet + 0.174 * rim * cap + 0.16 * dome - 0.134 * seam * cap, 0.21 + 0.34 * n + 0.31 * cap * stepHeight, 0.097 + 0.45 * seam + 0.16 * n);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 5.4825;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 3.024) * drive;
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
