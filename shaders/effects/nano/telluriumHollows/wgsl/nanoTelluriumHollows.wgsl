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

fn pulse(x: f32) -> f32 {
    return 0.5 + 0.5 * cos(x);
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var v: vec2f = rot(p, -0.63);
    var grain: f32 = fbm(v * 13.0);
    var h: f32 = 0.09 + 0.12 * grain;
    var a: f32 = 0.22 + 0.12 * grain;
    var dye: f32 = 0.12;
    for (var i: i32 = 0; i < 12; i++) {
        var j: f32 = f32(i);
        var f: f32 = j / 11.0;
        var r: f32 = fract(0.59 + 0.75487 * j);
        var sway: f32 = drive * sin(t + 6.2 * r);
        var base: vec2f = vec2f((fract(0.12 + 0.38196 * j) - 0.5) * 3.53, 0.93 - f * 1.52 + 0.31 * r + 0.165 * sway);
        var q: vec2f = rot(v - base, 0.51 * (r - 0.5) + 0.081 * sway) / (0.129 + 0.226 * f + 0.108 * (r - 0.46));
        var localTilt: f32 = 0.31 + 0.25 * r + 0.103 * sway;
        q.y += 0.087 * (grain - 0.5);
        q.x += 0.014 * (grain - 0.5);
        var ty: f32 = q.y / localTilt;
        var u: f32 = abs(q.x);
        var hex: f32 = max(abs(ty), 0.866 * u + 0.5 * abs(ty));
        var hull: f32 = max(ty, 0.866 * u + 0.5 * max(ty, 0.0)) - 0.9;
        var d: f32 = max(u - 1.038, hull);
        var bore: f32 = smoothstep(0.0, 0.045, 0.27 + 0.48 * shape - hex);
        var wall: f32 = 1.0 - smoothstep(0.88, 0.92, hex);
        var innerWall: f32 = bore * smoothstep(-0.12, 0.53, ty);
        var rim: f32 = pulse(hex * 26.0);
        var seam: f32 = pulse(q.y * (9.1 + 4.3 * r) + 1.48 * u + 2.139 * grain - 1.146 * sway);
        var shoulder: f32 = 1.0 - smoothstep(0.52, 0.552, u);
        var z: f32 = 0.25 + 0.56 * f + 0.055 * r - 0.08 * u + 0.059 * wall - 0.158 * bore + 0.088 * innerWall + 0.015 * rim * wall + (1.0 - wall) * (0.012 * seam + 0.052 * shoulder);
        var aa: f32 = max(0.014, 3.2 * px());
        var k: f32 = smoothstep(-aa, aa, -d);
        h = mix(h, z, k);
        a = mix(a, (0.416 - 0.113 * u + 0.142 * r + wall * (0.22 + 0.074 * rim) + 0.124 * shoulder + 0.072 * seam) * (1.0 - 0.91 * bore + 0.49 * innerWall), k);
        dye = mix(dye, 0.23 + 0.41 * f + 0.22 * wall, k);
    }
    return vec4f(h, a, dye, 0.33);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 2.451;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 1.08) * drive;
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
