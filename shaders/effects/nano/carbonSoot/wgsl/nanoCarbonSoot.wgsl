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

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, -0.36);
    var speck: f32 = fbm(11.2 * q);
    var h: f32 = 0.075 + 0.15 * speck;
    var dye: f32 = 0.0;
    for (var i: i32 = 0; i < 9; i++) {
        var k: f32 = f32(i);
        var n: f32 = hash21(latticeCell(vec2f(k, 4.0)));
        var originXY: vec2f = vec2f((k - 4.0) * 0.41, 0.53 * cos(k * 1.58 + drive * 0.51 * sin(t)));
        var a: vec2f = q - originXY;
        var u: f32 = atan2(a.y, a.x + 0.00001) + 0.42 * drive * sin(t + k);
        var sizeR: f32 = 0.22 + 0.37 * shape + 0.15 * n;
        var lobe: f32 = (0.69 + 0.15 * sin(7.0 * u) + 0.21 * sin(3.0 * u)) * sizeR;
        var d: f32 = length(a) - mix(0.65 * sizeR, lobe, smoothstep(0.0, sizeR, length(a))) + (speck - 0.5) * 0.17;
        var z: f32 = 0.42 + 0.17 * n - 0.44 * d - 6.2 * max(0.0,d) + 0.08 * speck;
        dye = mix(dye, 0.15 + 0.57 * n, smoothstep(-0.051, 0.051, z - h));
        h = smax(h, z, 0.094);
    }
    var u: vec2f = q * 15.0 + vec2f(speck * 1.4, 1.32 * noise2(q * 17.0));
    var globule: f32 = 0.0;
    for (var j: i32 = -1; j < 2; j++) {
        for (var i: i32 = -1; i < 2; i++) {
            var id: vec2f = floor(u) + vec2f(f32(i), f32(j));
            var n: f32 = hash21(latticeCell(id));
            var r: vec2f = u - id - vec2f(n, hash21(latticeCell(id + vec2f(1.0))));
            var bead: f32 = sqrt(max(0.0, 0.16 + 0.26 * n - dot(r,r)));
            globule = smax(globule, bead, 0.12);
        }
    }
    return vec4f(h + globule * 0.12, 0.18 + 0.28 * globule + 0.21 * speck, dye, 0.82);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 1.3545;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 6.048) * drive;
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
