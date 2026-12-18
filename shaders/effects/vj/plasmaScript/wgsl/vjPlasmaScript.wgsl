@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

@group(0) @binding(10) var pathTex: texture_2d<f32>;
@group(0) @binding(11) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(12) var<uniform> viewTanHalfFov: f32;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
fn rigChanged() -> bool {
    return any(viewMatrix[3].xyz != vec3f(0.0, 0.0, -5.0)) ||
        any(viewMatrix[0].xyz != vec3f(1.0, 0.0, 0.0)) ||
        any(viewMatrix[1].xyz != vec3f(0.0, 1.0, 0.0)) ||
        any(viewMatrix[2].xyz != vec3f(0.0, 0.0, 1.0)) ||
        viewTanHalfFov != 0.5773502691896258;
}

fn rigFov() -> f32 {
    return viewTanHalfFov / 0.5773502691896258;
}

// Cast the program view into a layer at its authored distance from the rest eye.
// Bound the slope at grazing angles and keep the image upright through a dolly.
fn rigLayerUV(film: vec2f, lens: f32, depth: f32) -> vec2f {
    var eye: vec3f = (transpose(viewMatrix) * vec4f(-viewMatrix[3].xyz, 0.0)).xyz - vec3f(0.0, 0.0, 5.0);
    var ray: vec3f = (transpose(viewMatrix) * vec4f(film * rigFov(), -lens, 0.0)).xyz;
    var slope: f32 = lens / max(-ray.z, 0.12 * length(ray));
    return eye.xy * (lens / depth) + ray.xy * slope * max(0.12, 1.0 + eye.z / depth);
}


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

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // Sweep a pressure-sensitive nib across the plate, selecting the upper stroke at crossings.
    var yaw: f32 = 0.22 * sin(2.0 * t) + 0.15 * mid;
    var eye: vec2f = rot(p, yaw) - vec2f(0.13 * cos(2.0 * t), 0.112 * sin(3.0 * t));
    var q: vec2f = eye + 0.074 * vec2f(sin(4.22 * eye.y + 2.0 * t), cos(2.97 * eye.x - 2.0 * t));
    var wave: f32 = 3.8 * q.y + 1.39 * cos(q.x * 3.8 + 2.0 * t) + 0.47 * sin(5.1 * q.y + 3.0 * t);
    var film: f32 = pulse(1.67 * wave + 0.56 * sin(3.0 * q.x - t));
    var plate: f32 = cell(1.86 * wave);
    col = pigment(0.061 + 0.14 * film) * (0.037 + 0.14 * film + 0.14 * bell(16.0 * plate));
    col += pigment(-0.127) * 0.16 * ridge(cos(1.4 * q.x - 2.1 * q.y + t));
    // The lit stylus leaves its mark above an engraved ceremonial plate.
    var table: vec2f = eye + vec2f(0.187 * sin(2.0 * t), 0.086 * cos(t));
    var a: f32 = angleOf(table) + t;
    var radius: f32 = length(table);
    var lip: f32 = abs(radius - 0.771) - 0.073;
    var tick: f32 = abs(cell(48.0 * a / TAU)) * 0.097;
    var sigil: f32 = max(tick - 0.011, abs(radius - 0.771) - 0.035 - 0.014 * cos(12.0 * a));
    var etched: f32 = abs(radius - 0.549 - 0.081 * cos(9.0 * a - 8.0 * t));
    var back: f32 = 0.38 + 0.55 * pulse(3.0 * a - 4.0 * t);
    var metal: f32 = 0.135 + 0.28 * pulse(38.0 * radius + 0.43 * sin(4.0 * a));
    col += pigment(0.135) * metal * (1.0 - smoothstep(0.82, 0.844, radius)) * 0.58;
    col += enamel(lip, 0.009, 0.459, 4.0 * a) * back * 0.43;
    col += neon(sigil, 0.004, 0.473) * back * 0.32;
    col += neon(etched, 0.003, -0.081) * back * 0.29;
    for (var j: i32 = 0; j < 4; j++) {
        var colNo: f32 = f32(j);
        var x: f32 = abs(eye.x + 0.12 * cos(t + colNo)) - 0.99 - 0.208 * colNo - eye.y * 0.18;
        var groove: f32 = abs(x) - 0.074;
        var cut: f32 = cell(5.2 * eye.y + 0.33 * colNo + 0.46 * cos(t + colNo));
        var gate: f32 = 1.0 - smoothstep(-0.007, 0.007, max(groove, abs(cut) - 0.426));
        var brass: vec3f = pigment(0.157) * (0.057 + 0.23 * ridge(cos(43.0 * x + t)));
        brass += pigment(0.445) * 0.31 * bell(15.0 * cut);
        col = mix(col, brass, gate);
    }
    var prev: vec3f = textureLoad(pathTex, vec2i(0, 0), 0).xyz;
    var best: f32 = 8.0;
    var along: f32 = 0.0;
    var lift: f32 = 0.0;
    var width: f32 = 0.01;
    var ink: f32 = 9.0;
    for (var i: i32 = 1; i <= 80; i++) {
        var next: vec3f = textureLoad(pathTex, vec2i(i, 0), 0).xyz;
        var delta: vec2f = next.xy - prev.xy;
        // A segment cannot win if its box is farther than the best score plus
        // the largest possible pressure and depth adjustment.
        var gap: vec2f = abs(q - (prev.xy + next.xy) * 0.5) - abs(delta) * 0.5;
        if (max(gap.x, gap.y) <= best + 0.098) {
            var f: f32 = clamp(dot(q - prev.xy, delta) / max(0.00001, dot(delta, delta)), 0.0, 1.0);
            var spot: vec3f = mix(prev, next, f);
            var d: f32 = length(q - spot.xy);
            var arc: f32 = TAU * (f32(i) - 1.0 + f) / 80.0;
            var pressure: f32 = 0.014 + 0.046 * pulse(4.0 * arc - 3.0 * t) + 0.013 * bass;
            if (rigChanged()) { pressure /= rigFov(); }
            var score: f32 = d - pressure - 0.027 * spot.z;
            var closer: f32 = 1.0 - step(best, score);
            along = mix(along, arc, closer);
            lift = mix(lift, spot.z, closer);
            width = mix(width, pressure, closer);
            ink = mix(ink, d, closer);
            best = min(best, score);
        }
        prev = next;
    }
    // Refine just the closest span to avoid faceted turns in the broad strokes.
    var sampleArc: f32 = along * (80.0 / TAU);
    var idx: i32 = i32(clamp(floor(sampleArc), 0.0, 79.0));
    var knotA: vec2f = textureLoad(pathTex, vec2i((idx + 79) % 80, 0), 0).xy;
    var knotB: vec2f = textureLoad(pathTex, vec2i(idx, 0), 0).xy;
    var knotC: vec2f = textureLoad(pathTex, vec2i(idx + 1, 0), 0).xy;
    var knotD: vec2f = textureLoad(pathTex, vec2i((idx + 2) % 80, 0), 0).xy;
    var firstTerm: vec2f = 0.5 * (knotC - knotA);
    var quadratic: vec2f = knotA - 2.5 * knotB + 2.0 * knotC - 0.5 * knotD;
    var cubic: vec2f = 0.5 * (knotD - knotA) + 1.5 * (knotB - knotC);
    var u: f32 = sampleArc - f32(idx);
    var curve: vec2f = knotB + u * (firstTerm + u * (quadratic + u * cubic));
    var tangent: vec2f = firstTerm + u * (2.0 * quadratic + 3.0 * u * cubic);
    u = clamp(u + dot(q - curve, tangent) / max(0.00001, dot(tangent, tangent)), 0.0, 1.0);
    curve = knotB + u * (firstTerm + u * (quadratic + u * cubic));
    ink = length(q - curve);
    along = TAU * (f32(idx) + u) / 80.0;
    width = 0.014 + 0.046 * pulse(4.0 * along - 3.0 * t) + 0.013 * bass;
    var pen: f32 = ridge(cos(along - 3.0 * t));
    var light: f32 = 7.0 * along - 5.0 * t;
    var head: f32 = ridge(cos(light));
    var tint: f32 = 0.136 + 0.158 * sin(2.0 * along + t);
    var flank: f32 = ink - width;
    var mask: f32 = 1.0 - smoothstep(-0.005, 0.005, flank);
    col *= 0.29 + 0.71 * smoothstep(0.0, 0.078, flank);
    var body: vec3f = pigment(tint) * (0.29 + 0.68 * head + 0.47 * pen);
    body += pigment(tint - 0.141) * bell(2.7 * (ink / width - 0.44)) * 0.77;
    var tip: f32 = ridge(cos(3.0 * along - 9.0 * t)) * pen;
    body += (vec3f(0.7) + pigment(0.452)) * 1.43 * tip * bell(1.42 * ink / width);
    col += body * mask * (0.78 + 0.41 * lift);
    col += enamel(flank, 0.006, tint, light) * 0.39;
    col += vec3f(0.72, 0.63, 0.74) * bell(7.1 * (ink / width - 0.64)) * (0.27 + 0.34 * head);
    col += neon(ink, 0.005 + 0.003 * treble, 0.506) * (0.38 + 0.57 * pen + 0.28 * head);
    col += neon(flank - 0.039, 0.003, -0.138) * (0.11 + 0.41 * head);
    col += (pigment(0.481) + vec3f(0.43)) * pen * pen * bell(ink * 17.0);

    // Flecks in the foreground drift at a different speed from the surface.
    for (var j: i32 = 0; j < 3; j++) {
        var depth: f32 = 1.0 + f32(j);
        var fleckWindow: vec2f = eye;
        if (rigChanged()) { fleckWindow = rigLayerUV(eye, 1.0 / 0.114, 1.85 + depth); }
        var stream: vec2f = fleckWindow + vec2f(0.18 * sin(t + depth), 0.17 * cos(2.0 * t + depth));
        var grid: vec2f = stream * (3.17 * depth);
        var tile: vec3f = vec3f(floor(grid), depth);
        var seed: vec3f = fract(tile * vec3f(0.28, 0.51, 0.63) + vec3f(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3f(3.43, 5.91, 11.7)));
        var fleck: vec2f = fract(grid) - vec2f(0.21) - 0.58 * seed.xy;
        var size: f32 = 0.017 + 0.026 * seed.z;
        var blur: f32 = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        var distanceToFleck: f32 = length(fleck * vec2f(0.91, 1.02)) / (size + blur);
        var dust: f32 = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        var twinkle: f32 = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.441) + vec3f(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * (0.38 + 1.71 * bell(4.6 * ink));
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
