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

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var v: vec2f = rot(p, -0.47);
    v.y += 0.07 * sin(3.7 * v.x) + 0.066 * drive * cos(3.5 * v.x + t);
    var st: vec2f = v * vec2f(1.62, 2.65);
    var grit: f32 = fbm(v * 13.0);
    var h: f32 = 0.091 + 0.16 * grit;
    var a: f32 = 0.23;
    var dye: f32 = 0.11;
    for (var i: i32 = 0; i < 9; i++) {
        var j: f32 = f32(i);
        var row: f32 = floor(j / 3.0) + floor(st.y) - 1.0;
        var shiftX: f32 = fract(row * 0.5);
        var col: f32 = floor(st.x - shiftX) + j - floor(j / 3.0) * 3.0 - 1.0;
        var rnd: f32 = hash21(latticeCell(vec2f(col, row)));
        var q: vec2f = st - vec2f(col + shiftX + 0.5, row + 0.431);
        q.x += 0.164 * sin(row + 3.6 * rnd);
        q = rot(q, 0.459 * (rnd - 0.5) + 0.076 * drive * sin(t + col));
        var r: f32 = length(q * vec2f(1.344 + 0.21 * rnd, 0.837 + 0.426 * (1.0 - shape))) + grit * 0.044;
        var lift: f32 = drive * sin(t + row + 0.79 * rnd);
        var ridges: f32 = fract((5.9 + 3.8 * rnd) * r + 0.084 * grit + 0.483 * lift);
        ridges -= smoothstep(1.0 - clamp(px() * 21.0, 0.076, 0.326), 1.0, ridges);
        var d: f32 = r - 0.88 - 0.083 * lift - 0.081 * rnd;
        var z: f32 = 0.37 + 0.231 * rnd + 0.097 * (1.0 - r * r) + 0.023 * ridges + q.y * (0.18 + 0.092 * lift);
        var k: f32 = smoothstep(-0.015, 0.015, -d) * smoothstep(-0.013, 0.013, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.446 + 0.192 * q.y + 0.167 * ridges + 0.114 * rnd, k);
        dye = mix(dye, 0.14 + 0.78 * rnd, k);
    }
    return vec4f(h, a, dye, 0.58);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 1.677;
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
