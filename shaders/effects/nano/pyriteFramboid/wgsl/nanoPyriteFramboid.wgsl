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
    var v: vec2f = p + vec2f(0.19, 0.14);
    var ground: f32 = fbm(v * 7.0);
    var h: f32 = 0.081 + 0.157 * ground;
    var a: f32 = 0.36 * ground;
    var dye: f32 = 0.12;
    for (var i: i32 = 0; i < 3; i++) {
        var q: vec2f = v;
        if (i == 1) { q = (v - vec2f(1.31, 0.5)) * 1.41; }
        if (i == 2) { q = (v + vec2f(1.2, -0.72)) * 1.53; }
        var j: f32 = f32(i);
        var drift: f32 = drive * sin(t + 2.06 * j);
        q = rot(q, 1.25 * j + 0.16 * drift);
        var dome: f32 = sqrt(max(0.0, 0.94 - dot(q, q)));
        var cluster: f32 = 1.0 - smoothstep(0.86, 0.97, length(q));
        var bulk: f32 = 0.195 + 0.368 * dome - 0.062 * j + 0.087 * ground;
        var cover: f32 = cluster * smoothstep(-0.02, 0.02, bulk - h);
        h = mix(h, bulk, cover);
        a = mix(a, 0.245 + 0.191 * ground, cover);
        var st: vec2f = (q + vec2f(0.112 * drift, 0.058 * drive * cos(t + 2.06 * j))) * (6.0 + 2.1 * (1.0 - dome));
        st.x += 0.24 * sin(1.177 * st.y + j);
        st.y += 0.264 * cos(1.12 * st.x + 0.35 * j);
        for (var n: i32 = 0; n < 4; n++) {
            var b: f32 = f32(n);
            var id: vec2f = floor(st) + vec2f(fract(b * 0.5) * 2.0, floor(0.5 * b));
            var jtr: f32 = hash21(latticeCell(id));
            var part: vec2f = rot(st - id + vec2f(jtr - 0.5, fract(17.0 * jtr) - 0.5) * 0.49, 4.0 * jtr);
            var oct: f32 = abs(part.x) + abs(part.y) * 1.17;
            var d: f32 = max(oct * 0.76, max(abs(part.x), abs(part.y))) - 0.602 + 0.212 * shape - 0.089 * jtr;
            var z: f32 = 0.285 + 0.371 * dome + 0.126 * jtr + 0.039 * drift * (0.5 - jtr) - 0.061 * j + 0.116 * max(0.0, 0.92 - oct);
            var aa: f32 = max(0.032, 6.94 * px());
            var k: f32 = smoothstep(-aa, aa, -d) * smoothstep(-0.018, 0.018, 1.0 - length(id) * 0.129) * smoothstep(-0.015, 0.015, z - h);
            h = mix(h, z, k);
            a = mix(a, 0.36 + 0.193 * jtr + 0.227 * smoothstep(-0.025, 0.026, part.x) + 0.096 * abs(part.y), k);
            dye = mix(dye, 0.2 + 0.65 * jtr, k);
        }
    }
    return vec4f(h, a, dye, 0.54);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 4.8375;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.968) * drive;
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
