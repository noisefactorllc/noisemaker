@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> phase: f32;
@group(0) @binding(2) var<uniform> motion: f32;
@group(0) @binding(3) var<uniform> width: f32;
@group(0) @binding(4) var<uniform> swirl: f32;
@group(0) @binding(5) var<uniform> buoyancy: f32;
@group(0) @binding(6) var<uniform> velocityDecay: f32;
@group(0) @binding(7) var<uniform> seed: i32;
@group(0) @binding(8) var<uniform> resetState: u32;
@group(0) @binding(9) var velocityTex: texture_2d<f32>;
@group(0) @binding(10) var dyeTex: texture_2d<f32>;

// The nearest-filtered atlas is a grid of 8 by 8 slices. Clamp in
// volume coordinates before packing so a tap can never cross a tile edge.
fn voxel(coord: vec2f) -> vec3i {
    var p: vec2i = vec2i(coord);
    return vec3i(p.x % 64, p.y % 64, p.x / 64 + 8 * (p.y / 64));
}

fn atlas(p: vec3i) -> vec2i {
    var q: vec3i = clamp(p, vec3i(0), vec3i(63));
    return q.xy + 64 * vec2i(q.z % 8, q.z / 8);
}

const EX: vec3i = vec3i(1, 0, 0);
const EY: vec3i = vec3i(0, 1, 0);
const EZ: vec3i = vec3i(0, 0, 1);

const TAU: f32 = 6.28318530718;

// The fourth material channel carries a shared clock for the next tick.
// Quantize the increment to the half-float spacing in [1, 2) so the clock
// survives repeated texture writes, even when the camera time is held.
fn sourcePhase(marker: f32) -> f32 {
    if ((resetState != 0u) || marker < 0.5) { return 0.0; }
    return marker - 1.0;
}

fn cycle(progress: f32) -> f32 {
    var u: f32 = phase + 0.137 * f32(seed - 1) + progress;
    if (motion > 0.0) { u += 0.043 * sin(TAU * time); }
    return TAU * fract(u);
}

fn feed(p: vec3f, s: f32, t: f32, breadth: f32) -> vec4f {
    var x: f32 = p.x;
    var y: f32 = p.y;
    var z: f32 = p.z;
    var r: f32 = length(p);
    var d: f32 = length(p.xz-s*(0.145+0.43*y+0.022*cos(2.0*t-17.0*y))*vec2f(cos(21.0*y+0.85*sin(t-11.0*y)),sin(21.0*y+0.85*sin(t-11.0*y))));
    var h: f32 = d / (breadth * (0.017 + 0.044 * width));
    var gate: f32 = 1.0 - smoothstep(0.239,0.343,r);
    let arrival = t - (13.6*y+5.6*s*x+8.8*z) + 1.21*s;
    let pulse = 0.57 + 0.31*sin(arrival) - 0.12*cos(2.0*arrival+0.65*s);
    var intensity: f32 = gate * exp(-h*h) * pulse;
    var direction: vec3f = vec3f(4.0*z,0.72,-4.0*x);
    return vec4f(direction * intensity, intensity);
}

fn interior(q: vec3f) -> f32 {
    var a: vec3f = abs(q);
    return 1.0 - smoothstep(0.365, 0.491, max(a.x, max(a.y, a.z)));
}

// Each velocity texel stores the positive x, y and z face speeds.
// The three negative faces on the outside of the box are implicit zeros.
fn cellVelocity(p: vec3i) -> vec3f {
    var v: vec3f = textureLoad(velocityTex, atlas(p), 0).xyz;
    if (p.x > 0) { v.x += textureLoad(velocityTex, atlas(p - EX), 0).x; }
    if (p.y > 0) { v.y += textureLoad(velocityTex, atlas(p - EY), 0).y; }
    if (p.z > 0) { v.z += textureLoad(velocityTex, atlas(p - EZ), 0).z; }
    return 0.5 * v;
}

fn sampleVelocity(pos: vec3f) -> vec3f {
    var q: vec3f = clamp(pos, vec3f(0.0), vec3f(63.0));
    var p: vec3i = vec3i(floor(q));
    var f: vec3f = fract(q);
    var a: vec3f = mix(textureLoad(velocityTex, atlas(p), 0).xyz, textureLoad(velocityTex, atlas(p + EX), 0).xyz, f.x);
    var b: vec3f = mix(textureLoad(velocityTex, atlas(p + EY), 0).xyz, textureLoad(velocityTex, atlas(p + EX + EY), 0).xyz, f.x);
    var c: vec3f = mix(textureLoad(velocityTex, atlas(p + EZ), 0).xyz, textureLoad(velocityTex, atlas(p + EX + EZ), 0).xyz, f.x);
    var d: vec3f = mix(textureLoad(velocityTex, atlas(p + EY + EZ), 0).xyz, textureLoad(velocityTex, atlas(p + EX + EY + EZ), 0).xyz, f.x);
    return mix(mix(a, b, f.y), mix(c, d, f.y), f.z);
}

// Advect each face at its own position. Neighboring cell centers furnish
// the transverse components on that face, including the depth component.
fn carryVelocity(p: vec3i, faces: vec3f) -> vec3f {
    var c: vec3f = cellVelocity(p);
    var x: vec3f = 0.5 * (c + cellVelocity(p + EX));
    var y: vec3f = 0.5 * (c + cellVelocity(p + EY));
    var z: vec3f = 0.5 * (c + cellVelocity(p + EZ));
    x.x = faces.x;
    y.y = faces.y;
    z.z = faces.z;
    var at: vec3f = vec3f(p);
    return vec3f(sampleVelocity(at - motion * x).x,
                sampleVelocity(at - motion * y).y,
                sampleVelocity(at - motion * z).z);
}

// Curl of a Gaussian vector potential. The core rises while its
// surrounding annulus turns over, entraining ambient water.
fn vortexRing(d: vec3f, axis: vec3f, radius: f32) -> vec3f {
    var r: vec3f = d / radius;
    var rr: f32 = dot(r, r);
    return (axis * (1.0 - rr) + r * dot(axis, r)) * exp(-rr);
}

fn vortices(q: vec3f, t: f32) -> vec3f {
    var a: vec3f = normalize(vec3f(0.71 + 0.55 * sin(t), 0.84, -0.49));
    var b: vec3f = normalize(vec3f(-0.73, 0.79, 0.38 + 0.71 * cos(t)));
    var r: vec3f = vortexRing(q - vec3f(-0.12, 0.028 + 0.08 * sin(t), 0.06), a, 0.124);
    r += vortexRing(q - vec3f(0.128, -0.013 + 0.074 * cos(t), -0.066), b, 0.139);
    var turn: vec3f = vec3f(cos(2.0 * t), 0.0, sin(2.0 * t));
    r += 1.32 * vortexRing(q - vec3f(0.095 * cos(t), 0.173, 0.076 * sin(t)), turn, 0.143);
    r += 0.39 * sin(24.0 * q.yzx - vec3f(t, -t, 2.0 * t)) * cos(16.0 * q.zxy + vec3f(t));
    r += 0.21 * sin(39.0 * q.zxy + vec3f(2.0 * t)) * cos(31.0 * q.yzx - vec3f(t));
    return swirl * r;
}

fn renderAt(coord: vec2f) -> vec4f {
    var p: vec3i = voxel(coord);
    var q: vec3f = (vec3f(p) - vec3f(31.5)) / 64.0;
    var old: vec4f = textureLoad(velocityTex, atlas(p), 0);
    var dye: vec4f = textureLoad(dyeTex, atlas(p), 0);
    var start: bool = (resetState != 0u) || dye.w < 0.5;
    var t: f32 = cycle(sourcePhase(dye.w));
    var v: vec3f = vec3f(0.0);
    var warmPressure: f32 = 0.0;
    var rings: vec3f = vortices(q, t);
    if (!start) {
        if (motion <= 0.0) { return old; }
        v = carryVelocity(p, old.xyz) * mix(1.0, velocityDecay * 0.01, motion);
        warmPressure = old.w * 0.78;
        var top: vec3f = textureLoad(dyeTex, atlas(p + EY), 0).rgb;
        var means: vec3f = 0.5 * (dye.rgb + top);
        var lift: f32 = 0.047 * means.z + 0.009 * means.x - 0.001 * means.y;
        v.y += buoyancy * lift * motion;
    } else {
        v = 0.82 * rings;
    }
    var jets: vec3f = feed(q,-1.0,t,1.4).xyz + feed(q,1.0,t,1.4).xyz;
    v += motion * (0.0330 * rings + 0.1560 * jets);
    v *= mix(0.77, 1.0, interior(q));
    v *= 1.35 / max(1.35, length(v));
    if (p.x == 63) { v.x = 0.0; }
    if (p.y == 63) { v.y = 0.0; }
    if (p.z == 63) { v.z = 0.0; }
    return vec4f(v, warmPressure);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
