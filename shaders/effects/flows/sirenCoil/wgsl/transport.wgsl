@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> phase: f32;
@group(0) @binding(2) var<uniform> motion: f32;
@group(0) @binding(3) var<uniform> width: f32;
@group(0) @binding(4) var<uniform> swirl: f32;
@group(0) @binding(5) var<uniform> dyeDecay: f32;
@group(0) @binding(6) var<uniform> seed: i32;
@group(0) @binding(7) var<uniform> resetState: u32;
@group(0) @binding(8) var velocityTex: texture_2d<f32>;
@group(0) @binding(9) var dyeTex: texture_2d<f32>;
@group(0) @binding(10) var predictionTex: texture_2d<f32>;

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

fn reversePrediction(pos: vec3f) -> vec3f {
    var q: vec3f = clamp(pos, vec3f(0.0), vec3f(63.0));
    var p: vec3i = vec3i(floor(q));
    var f: vec3f = fract(q);
    var a: vec3f = mix(textureLoad(predictionTex, atlas(p), 0).xyz, textureLoad(predictionTex, atlas(p + EX), 0).xyz, f.x);
    var b: vec3f = mix(textureLoad(predictionTex, atlas(p + EY), 0).xyz, textureLoad(predictionTex, atlas(p + EX + EY), 0).xyz, f.x);
    var c: vec3f = mix(textureLoad(predictionTex, atlas(p + EZ), 0).xyz, textureLoad(predictionTex, atlas(p + EX + EZ), 0).xyz, f.x);
    var d: vec3f = mix(textureLoad(predictionTex, atlas(p + EY + EZ), 0).xyz, textureLoad(predictionTex, atlas(p + EX + EY + EZ), 0).xyz, f.x);
    return mix(mix(a, b, f.y), mix(c, d, f.y), f.z);
}

fn materialAt(p: vec3i) -> vec3f {
    return textureLoad(dyeTex, atlas(p), 0).rgb;
}

fn lowPlane(p: vec3i) -> vec3f {
    return min(min(materialAt(p), materialAt(p + EX)), min(materialAt(p + EY), materialAt(p + EX + EY)));
}

fn highPlane(p: vec3i) -> vec3f {
    return max(max(materialAt(p), materialAt(p + EX)), max(materialAt(p + EY), materialAt(p + EX + EY)));
}

// MacCormack correction recovers fine curls. Limit each pigment and
// temperature independently to its eight upstream donor values.
fn transport(p: vec3i, old: vec3f) -> vec3f {
    var disp: vec3f = motion * cellVelocity(p);
    var pred: vec3f = textureLoad(predictionTex, atlas(p), 0).rgb;
    var reverse: vec3f = reversePrediction(vec3f(p) + disp);
    var corrected: vec3f = pred + 0.47 * (old - reverse);
    var a: vec3i = vec3i(floor(vec3f(p) - disp));
    return clamp(corrected, min(lowPlane(a), lowPlane(a + EZ)), max(highPlane(a), highPlane(a + EZ)));
}

fn initialMaterial(q: vec3f, t: f32) -> vec3f {
    var p: vec3f = q + (0.016 + 0.033 * swirl) * sin(18.0 * q.yzx + vec3f(t, -t, 0.73)) * cos(12.0 * q.zxy);
    p += 0.019 * cos(36.0 * p.zxy - vec3f(t)) * sin(23.0 * p.xyz + vec3f(0.68));
    p += 0.007 * sin(66.0 * p.yzx + 47.0 * p.zxy + vec3f(t));
    var warm: f32 = feed(p,-1.0,t,1.89).w;
    var cool: f32 = feed(p,1.0,t,1.89).w;
    var filament: f32 = 0.64 + 0.36 * cos(49.0 * p.y + 38.0 * p.z + 3.0 * sin(44.0 * p.x + t));
    var thermal: f32 = (0.92 - 0.58 * smoothstep(-0.27, 0.32, p.y)) * (warm + 0.67 * cool);
    return vec3f(warm * filament, cool * (1.09 - 0.63 * filament), thermal);
}

// Quench rising smoke inside an undulating dome, before the flat walls
// can accumulate material. Leave the center clear for the next burst.
fn envelope(q: vec3f, t: f32) -> f32 {
    var p: vec3f = vec3f(0.96 * q.x, 1.09 * q.y + 0.029, 0.96 * q.z);
    var wave: f32 = 0.023 * sin(14.0 * q.x + t) * cos(17.0 * q.z - t);
    var dome: f32 = 1.0 - smoothstep(0.309, 0.461, length(p) + wave);
    return interior(q) * dome;
}

fn renderAt(coord: vec2f) -> vec4f {
    var p: vec3i = voxel(coord);
    var q: vec3f = (vec3f(p) - vec3f(31.5)) / 64.0;
    var old: vec4f = textureLoad(dyeTex, atlas(p), 0);
    var progress: f32 = sourcePhase(old.w);
    var t: f32 = cycle(progress);
    var edge: f32 = envelope(q, t);
    var dye: vec3f = vec3f(0.0);
    if ((resetState != 0u) || old.w < 0.5) {
        dye = initialMaterial(q, t) * edge;
    } else {
        if (motion <= 0.0) { return old; }
        var retention: vec3f = vec3f(dyeDecay * 0.01, dyeDecay * 0.01, 0.958);
        dye = transport(p, old.rgb) * mix(vec3f(1.0), retention, motion);
        dye *= mix(1.0, edge, motion);
    }
    var warm: f32 = feed(q,-1.0,t,1.0).w;
    var cool: f32 = feed(q,1.0,t,1.0).w;
    var streak: f32 = 0.76 + 0.24 * sin(81.0 * q.x + 57.0 * q.z + 4.0 * t);
    var supply: vec3f = vec3f(0.265 * warm * streak, 0.259 * cool * (1.52 - streak), 0.273 * warm + 0.212 * cool);
    dye += supply * motion * edge * (vec3f(1.0) - dye);
    if (motion > 0.0) {
        var tick: f32 = max(1.0, floor(6.0 * motion + 0.5)) / 1024.0;
        progress = fract(progress + tick);
    }
    return vec4f(clamp(dye, vec3f(0.0), vec3f(1.0)), 1.0 + progress);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
