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

fn pulse(x: f32) -> f32 {
    return 0.5 + 0.5 * cos(x);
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
    var q: vec2f = rot(p, 0.58) + vec2f(0.21, 0.12);
    q.y += 0.218 * q.x * q.x + 0.092 * drive * cos(3.87 * q.x + t) - 0.162;
    var fleck: f32 = fbm(p * 9.0);
    var ring: f32 = bell(6.0 * cell(q.y * 10.8 + 0.085 * fleck));
    var base: f32 = 0.274 + 0.313 * smoothstep(-0.78, 0.24, q.y) + ring * 0.042 + 0.047 * fleck;
    var bed: f32 = 0.087 + 0.081 * fleck + 0.134 * bell(4.3 * cell(2.13 * q.y - q.x + 0.13 * fleck));
    var high: f32 = mix(base, bed, smoothstep(0.071, 0.125, q.y));
    var dye: f32 = 0.16 + 0.086 * ring;
    var albedo: f32 = 0.48 + 0.093 * fleck + 0.147 * ring;
    for (var i: i32 = 0; i < 4; i++) {
        var k: f32 = f32(i);
        var lane: f32 = q.x * 4.27 + 0.49 * k;
        var key: f32 = hash21(latticeCell(vec2f(floor(lane + 0.5), k)));
        var len: f32 = (0.253 + 0.281 * key) * (0.583 + shape);
        var y: f32 = (q.y - 0.136 + 0.163 * k - 0.063 * key) / len;
        var x: f32 = cell(lane) - 0.089 * y - 0.087 * y * y * drive * sin(t + k);
        var cap: f32 = sqrt(max(0.0, 1.0 - 3.21 * min(0.0, y) * min(0.0, y)));
        var d: f32 = smax(abs(x) - 0.42 * cap * (1.0 - max(0.0, y)), max(y - 1.0, -y - 0.55), 0.13);
        var z: f32 = 0.516 + 0.052 * k + 0.064 * y + 0.216 * max(0.0, -d) + 0.035 * key + 0.046 * bell(9.71 * x) + 0.011 * pulse(y * 19.0);
        var mask: f32 = smoothstep(-0.022 - px() * 1.93, 0.049 + px() * 1.22, -d) * smoothstep(-0.018, 0.022, z - high);
        high = mix(high, z, mask);
        dye = mix(dye, 0.36 + 0.36 * key + 0.174 * y, mask);
        albedo = mix(albedo, 0.578 + 0.132 * y + 0.083 * bell(11.4 * x) + 0.112 * fleck, mask);
    }
    return vec4f(high, albedo, dye, 0.27 + 0.46 * fleck);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 4.0635;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 3.24) * drive;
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
