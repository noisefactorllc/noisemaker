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

fn originAt(side: f32, t: f32) -> vec3f {
    return vec3f(side * (0.132 + 0.047 * cos(2.0 * t - 0.9 * side)) + 0.048 * sin(3.0 * t + side),
                -0.207 + 0.035 * side + 0.038 * sin(2.0 * t + 1.6 * side),
                -0.049 * side + 0.098 * sin(t + 2.2 * side));
}

fn axisAt(side: f32, t: f32) -> vec3f {
    return normalize(vec3f(-0.36 * side + 0.84 * sin(2.0 * t - side), 0.84, 0.33 * side + 0.79 * cos(3.0 * t + side)));
}

// Each burst sheds a short, curved pair of tendrils. Their maxima are
// staggered and neither remains anchored to a fixed point in the volume.
fn sourceAt(q: vec3f, side: f32, t: f32) -> f32 {
    var d: vec3f = q - originAt(side, t);
    var axis: vec3f = axisAt(side, t);
    var y: f32 = dot(d, axis);
    var across: vec3f = normalize(vec3f(axis.y, -axis.x, 0.0));
    var r: vec2f = vec2f(dot(d, across), dot(d, cross(axis, across))) / (0.019 + 0.037 * width);
    var twist: f32 = side * (25.0 * y + 1.19 * sin(2.0 * t - 12.7 * y));
    var offset: vec2f = vec2f(cos(twist), sin(twist));
    var core: vec2f = r - 0.69 * offset;
    var curl: vec2f = r + 1.09 * offset;
    var pulse: f32 = smoothstep(-0.68, 0.83, sin(4.0 * t + 1.57 * side + 0.62 * sin(3.0 * t + side)));
    var trail: f32 = smoothstep(-0.37, 0.81, sin(6.0 * t - 0.98 * side + 13.0 * y));
    var a: f32 = (0.04 + 0.96 * pulse) * exp(-dot(core, core) - 260.0 * y * y);
    var b: f32 = (0.06 + 0.69 * trail) * exp(-1.44 * dot(curl, curl) - 341.0 * (y - 0.018) * (y - 0.018));
    return a + b;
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

fn turn(p: vec2f, a: f32) -> vec2f {
    return p * cos(a) + vec2f(-p.y, p.x) * sin(a);
}

// The initial volume contains two folded caps and their trailing wisps.
// Warping the material coordinates retains translucent, rolled-over rims.
fn prefill(q: vec3f, side: f32, t: f32) -> f32 {
    var start: vec3f = originAt(side, t);
    var d: vec3f = q - start;
    var height: f32 = 0.318 - 0.058 * side + 0.04 * sin(t + side);
    var lean: vec2f = vec2f(-0.11 * side, 0.071 * side) * smoothstep(0.0, height, d.y);
    var axis: vec2f = d.xz - lean;
    axis += vec2f(0.045 * sin(17.0 * d.y + 2.0 * side + t), 0.038 * cos(18.0 * d.y + side - t));
    var span: f32 = 0.117 + 0.076 * width;
    var section: vec2f = vec2f(length(axis) / span, (d.y - height) / span);
    var pivot: vec2f = vec2f(0.756, -0.13);
    var offset: vec2f = section - pivot;
    section = pivot + turn(offset, (1.8 + 4.2 * swirl) * exp(-2.44 * dot(offset, offset)));
    var rr: f32 = dot(section, section * vec2f(0.72, 1.62));
    var membrane: f32 = exp(-19.0 * (rr - 0.73) * (rr - 0.73));
    var cap: f32 = 0.16 * exp(-1.67 * rr) + 0.48 * membrane;
    var stemWidth: f32 = 0.024 + 0.052 * width + 0.016 * smoothstep(0.06, height, d.y);
    var r: f32 = dot(axis, axis) / (stemWidth * stemWidth);
    var stem: f32 = 0.22 * exp(-r) + 0.36 * exp(-6.0 * (r - 0.86) * (r - 0.86));
    stem *= smoothstep(-0.077, 0.045, d.y) * (1.0 - smoothstep(height - 0.096, height, d.y));
    return cap + stem * (1.0 - cap);
}

fn initialMaterial(q: vec3f, t: f32) -> vec3f {
    var p: vec3f = q + 0.037 * sin(18.0 * q.yzx + vec3f(t, -t, 0.73)) * cos(12.0 * q.zxy);
    p += 0.019 * cos(36.0 * p.zxy - vec3f(t)) * sin(23.0 * p.xyz + vec3f(0.68));
    p += 0.007 * sin(66.0 * p.yzx + 47.0 * p.zxy + vec3f(t));
    var warm: f32 = prefill(p, -1.0, t);
    var cool: f32 = prefill(p, 1.0, t);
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
    var warm: f32 = sourceAt(q, -1.0, t);
    var cool: f32 = sourceAt(q, 1.0, t);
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
