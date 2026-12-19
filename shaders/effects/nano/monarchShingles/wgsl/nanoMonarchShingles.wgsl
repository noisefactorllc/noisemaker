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
    var q: vec2f = rot(p, 0.47);
    q.y += 0.237 * sin(1.94 * q.x) + 0.187 * q.x;
    var uv: vec2f = q * vec2f(1.78, 1.19);
    var high: f32 = 0.16;
    var albedo: f32 = 0.36;
    var dye: f32 = 0.29;
    for (var i: i32 = 0; i < 3; i++) {
        var id: f32 = floor(uv.y) + f32(i) - 1.0;
        var shift: f32 = 0.47 * id;
        var tile: f32 = floor(uv.x + shift + 0.5);
        var rng: f32 = hash21(latticeCell(vec2f(tile, id)));
        var lift: f32 = drive * sin(t - tile * 0.84 + 2.1 * id);
        var x: f32 = cell(uv.x + shift);
        var y: f32 = uv.y - id + 0.07 * rng + 0.073 * lift;
        var rib: f32 = x * 9.0 * (1.0 + 0.147 * y) + 0.17 * sin(4.0 * y + 3.09 * rng);
        var tip: f32 = abs(cell(x * 5.0 + 0.13 * rng));
        var d: f32 = smax(abs(x) - 0.486 + 0.064 * y * y, -y - 0.412 + 0.61 * x * x + tip * (0.05 + 0.31 * shape), 0.095);
        var rail: f32 = bell(6.26 * cell(rib));
        var bars: f32 = mix(pulse(y * 87.0 - 3.11 * sin(TAU * rib)), 0.5, smoothstep(0.007, 0.029, px()));
        var mask: f32 = smoothstep(-0.006 - 1.07 * px(), 0.021 + 1.36 * px(), -d) * smoothstep(0.03, 0.36, 1.43 - y);
        var z: f32 = 0.536 - 0.237 * y + 0.109 * lift + 0.042 * rail + 0.019 * bars + 0.083 * rng - 0.413 * x * x;
        high = mix(high, z, mask);
        albedo = mix(albedo, 0.534 + 0.127 * rail - 0.153 * y + 0.068 * bars - 0.22 * x * x, mask);
        dye = mix(dye, rng * 0.52 + rail * 0.18 + 0.16, mask);
    }
    return vec4f(high, albedo, dye, 0.29 + 0.16 * noise2(q * 29.0));
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 3.0315;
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
