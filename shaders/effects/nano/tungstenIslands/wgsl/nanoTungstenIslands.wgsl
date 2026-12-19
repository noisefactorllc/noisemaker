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

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, 0.54) * 2.1;
    var fine: f32 = fbm(q * 17.0);
    var baseG: f32 = fbm(q * 3.8);
    var matrixH: f32 = 0.15 + 0.152 * baseG + 0.13 * smoothstep(0.47, 0.84, baseG);
    var h: f32 = matrixH;
    var dye: f32 = 0.12;
    for (var i: i32 = 0; i < 9; i++) {
        var j: f32 = f32(i);
        var id: vec2f = floor(q) + vec2f(j - floor(j / 3.0) * 3.0 - 1.0, floor(j / 3.0) - 1.0);
        var r: f32 = hash21(latticeCell(id));
        var u: vec2f = q - id - vec2f(0.24) - 0.51 * vec2f(r, hash21(latticeCell(id + vec2f(5.0, 82.0))));
        var swell: f32 = 0.147 * drive * cos(t - 6.29 * r);
        u *= 1.0 - swell;
        var phi: f32 = 0.216 + 0.139 * shape + 0.362 * r;
        var d: f32 = dot(u, u);
        var z: f32 = 0.123 + 0.89 * sqrt(max(0.0, phi * phi - d));
        var k: f32 = smoothstep(-0.053, 0.053, z - h);
        h = smax(h, z, 0.026 + 0.175 * shape);
        dye = mix(dye, 0.28 + 0.63 * r, k);
    }
    var uv: vec2f = q * 4.35 + vec2f(0.127 * drive * cos(t), h + 0.126 * drive * sin(t + h));
    var bump: f32 = noise2(uv + vec2f(fine * 0.35));
    var bead: f32 = smoothstep(0.58, 0.93, bump);
    var a: f32 = 0.225 + h * 0.59 + 0.16 * bead;
    return vec4f(h + 0.057 * bead + 0.021 * fine + 0.016 * bell((bump - 0.681) * 17.0), a, dye, 0.37 + 0.51 * bead);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 0.903;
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
