@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn angleOf(v: vec2f) -> f32 {
    return atan2(v.y, v.x + 0.000001);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn fold(v: vec2f, count: f32) -> vec2f {
    var a: f32 = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2f(cos(a), abs(sin(a)));
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(t: f32) -> f32 {
    return 0.5 + 0.5 * cos(t);
}

fn ridge(x: f32) -> f32 {
    var v: f32 = max(0.0, x);
    var v2: f32 = v * v;
    return v2 * v2 * v2;
}

fn pigment(tint: f32) -> vec3f {
    var dye: vec3f = vec3f(0.5) + 0.5 * cos(TAU * (vec3f(hue + tint) + vec3f(0.0, 0.67, 0.33)));
    return dye * dye + vec3f(0.016, 0.008, 0.028);
}

// Pixel footprint controls the core. The wider optical halo stays in field units.
fn neon(d: f32, width: f32, tint: f32) -> vec3f {
    var span: f32 = max(width, 0.55 * fwidth(d));
    var core: f32 = bell(d / span) * (width / span);
    var halo: f32 = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3f(0.55 * core * core);
}

// Signed profile of a rounded band with a moving reflection and two cut edges.
fn enamel(d: f32, width: f32, tint: f32, light: f32) -> vec3f {
    var v: f32 = d / width;
    var aa: f32 = max(fwidth(v), 0.001);
    var cover: f32 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    var sheen: f32 = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    var metal: vec3f = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3f(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
fn seedAt(id: vec2f) -> f32 {
    var x: u32 = u32(i32(id.x)) * 1597334677u + u32(i32(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // The bloom keeps unfolding from the embryo. Each whorl turns as it opens.
    var eye: vec2f = vec2f(0.17 * sin(2.0 * t), 0.098 * sin(3.0 * t + 0.7));
    var lens: vec2f = rot(p - eye, 0.36 * sin(t));
    lens = vec2f(lens.x, lens.y * (1.05 + 0.13 * cos(2.0 * t)));
    var r: f32 = length(lens);
    var iris: f32 = angleOf(lens);
    var bud: f32 = 0.081 + 0.015 * sin(4.0 * t) + 0.021 * bass;
    col = pigment(-0.25) * (0.18 + 0.33 * ridge(cos(16.0 * iris - 6.0 * r + 4.0 * t))) * bell(1.7 * r);
    var advance: f32 = (9.0 * t + 0.79 * sin(3.0 * t)) / TAU;
    for (var i: i32 = 0; i < 8; i++) {
        var z: f32 = (7.0 - f32(i) + fract(-advance)) / 8.0;
        var gate: f32 = smoothstep(0.0, 0.13, z) * (1.0 - smoothstep(0.83, 1.0, z));
        var opening: f32 = pulse(8.0 * z + 3.0 * t);
        var curl: f32 = 2.5 * z - t + 0.27 * sin(3.0 * t + 6.0 * z) + 0.31 * mid;
        var u: vec2f = rot(lens, curl) * exp(3.81 * z - 1.28);
        var twist: f32 = (0.56 * opening - 0.26 + 0.29 * mid) * length(u);
        var q: vec2f = fold(rot(u, twist), 9.0);
        var x: f32 = (q.x - 0.83) * 2.24;
        var span: f32 = (0.224 + 0.064 * opening + 0.06 * bass) * max(0.33, 1.0 - 0.35 * x);
        var y: f32 = q.y / span;
        var b: f32 = x * x + y * y;
        var mask: f32 = 1.0 - smoothstep(0.93, 1.07, b);
        var dome: f32 = sqrt(max(0.0, 1.0 - b));
        var flash: f32 = bell(12.0 * (dome - 0.38 + 0.25 * x + 0.17 * cos(3.0 * t - 10.0 * z)));
        var veins: f32 = ridge(cos(21.0 * x - 11.0 * y + 2.4 * sin(4.0 * x + 2.0 * t)));
        var light: f32 = ridge(cos(4.0 * x + 2.7 * y + 10.0 * z - 3.0 * t));
        var tint: f32 = 0.17 + 0.19 * cos(6.0 * z + t) - 0.17 * dome;
        var glass: vec3f = pigment(tint) * (0.14 + 0.53 * dome + 0.48 * veins * dome + 0.72 * light);
        glass += pigment(-0.34 + 0.075 * x) * (0.15 + 1.26 * flash + 0.37 * veins);
        glass += vec3f(1.36 * flash * light) + vec3f(0.35 * flash * flash);
        glass += neon(y, 0.029, 0.22) * (0.39 + 0.65 * light);
        glass += neon(b - 0.54, 0.017 + 0.025 * treble, -0.28) * (0.34 + light);
        // A second specular image appears under the glass as the petal tilts.
        var inner: f32 = dome + 0.37 * x - 0.18 * y - 0.63 + 0.18 * sin(2.0 * t + 7.0 * z);
        var split: vec3f = vec3f(inner) + vec3f(-0.036, 0.0, 0.054) * dome;
        glass += exp(-abs(split) * 26.0) * 0.67 * (0.49 + light);
        var pearl: f32 = length(vec2f(x - 0.57, y));
        glass += neon(pearl - 0.137, 0.023, 0.204) * (0.31 + light);
        glass += pigment(0.17) * 1.84 * bell(15.0 * pearl);
        col *= 1.0 - gate * (1.0 - smoothstep(0.97, 1.43, b));
        // Raised septa and enclosed pollen follow the local coordinates of each petal.
        var septum: f32 = abs(y) - 0.54 + 0.22 * cos(3.21 * x - t);
        var cavity: f32 = length(vec2f(7.0 * (x + 0.13), 2.42 * septum));
        var silk: f32 = cos(46.0 * y - 6.7 * x + 4.1 * sin(9.0 * x - t));
        glass *= (0.35 + 0.14 * silk + 0.14 * flash) * (1.0 - 0.88 * bell(9.0 * septum));
        var rib: f32 = abs(septum + 0.12) - 0.063;
        glass *= smoothstep(0.41, 0.99, cavity) * (0.13 + 0.87 * smoothstep(-0.037, 0.024, rib));
        glass += pigment(0.31) * bell(57.0 * rib) * (0.19 + 1.5 * light);
        glass += pigment(-0.056) * (1.46 * bell(16.0 * (cavity - 0.75)) + 0.36 * bell(67.0 * (septum - 0.128)));
        glass += (pigment(-0.11) + vec3f(0.62)) * (1.4 + treble) * bell(6.0 * cavity);
        col += gate * (mask * glass + 0.28 * neon(b - 1.0, 0.033, tint + 0.12));
        // Keep the same glint on each passing layer when the stack recycles.
        var layerNo: f32 = floor(fract((8.0 * z + advance + 0.25) / 9.0) * 9.0);
        var dustGrid: vec2f = u * 4.6 + 0.18 * vec2f(cos(t + layerNo), sin(2.0 * t - layerNo));
        var tileSeed: vec3f = vec3f(floor(dustGrid), layerNo);
        var flicker: vec3f = fract(tileSeed * vec3f(0.195, 0.287, 0.417) + vec3f(0.359, 0.73, 0.26));
        flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3f(8.17, 5.9, 12.4)));
        var speck: vec2f = fract(dustGrid) - vec2f(0.18) - 0.64 * flicker.xy;
        var radiusDust: f32 = 0.037 * (0.43 + 0.86 * flicker.z);
        var blur: f32 = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
        var profile: f32 = (abs(speck.x) + abs(speck.y)) / (radiusDust + blur);
        var coverDust: f32 = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
        var twinkle: f32 = smoothstep(0.45, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
        col += (pigment(0.216) + vec3f(0.39)) * gate * coverDust * twinkle * (0.65 + treble) * (1.0 - smoothstep(0.46, 0.76, z));
    }
    var seed: f32 = r / bud;
    col *= smoothstep(0.95, 1.12, seed);
    col += enamel(r - bud, 0.013, 0.24, 5.0 * iris - 3.0 * t);
    col += (pigment(0.19) + vec3f(0.32)) * 1.78 * bell(2.2 * seed);
    col += vec3f(2.0 * bell(length(lens - vec2f(-0.018, 0.023)) * 93.0));

    var fleck: vec2f = lens * 38.0 + vec2f(2.0 * sin(t), 2.0 * cos(t));
    var silkDust: f32 = seedAt(floor(fleck));
    col += (pigment(0.165) + vec3f(0.41)) * silkDust * silkDust * bell(11.0 * length(fract(fleck) - vec2f(0.5))) * (0.23 + treble);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
