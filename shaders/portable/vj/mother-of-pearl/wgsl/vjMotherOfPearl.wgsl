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

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // The shell rocks under the water while the pearl rolls in its bowl.
    var turn: vec2f = vec2f(0.211 * sin(2.0 * t), 0.105 * sin(3.0 * t));
    var eye: vec2f = p - turn;
    var roll: f32 = 0.21 * cos(2.0 * t);
    var q: vec2f = eye * cos(roll) + vec2f(-eye.y, eye.x) * sin(roll);
    q = q * vec2f(0.843, 1.232 + 0.068 * sin(3.0 * t)) + vec2f(0.0, 0.019);
    var tide: vec2f = p + vec2f(0.29 * cos(2.0 * t + p.y), 0.145 * sin(4.0 * p.x - 2.0 * t));
    var water: f32 = sin(tide.x * 3.0 - t) + cos(3.7 * tide.y + t) + 0.46 * sin(6.6 * tide.x + tide.y);
    var shaft: f32 = pulse(5.3 * tide.x - 1.92 * tide.y + t + 0.7 * water);
    col = pigment(-0.154) * (0.056 + 0.18 * shaft + 0.23 * bell(6.9 * water));
    // Sun streaks reach the sand through the canopy of glass.
    var shoal: f32 = 0.51 - 0.43 * eye.y;
    var shafts: f32 = ridge(cos(7.1 * tide.x - 2.8 * p.y + 0.58 * sin(t + 3.0 * p.y)));
    col += pigment(-0.235) * (0.089 + 0.31 * shafts) * (1.0 - shoal);
    for (var i: i32 = 0; i < 3; i++) {
        var k: f32 = f32(i);
        var lane: f32 = 0.18 * cos(t + k) + 4.3 * p.x - 0.27 * turn.x;
        var height: f32 = -0.361 - 0.173 * k + 0.155 * sin(lane + 2.7 * k) + 0.042 * cos(4.0 * lane + k);
        var floorGap: f32 = p.y - height;
        var quartz: f32 = ridge(cos(81.0 * floorGap + 3.0 * water));
        var bed: vec3f = pigment(-0.116 + 0.021 * k) * (0.071 + 0.19 * quartz * shaft);
        bed += pigment(-0.284) * 0.32 * bell(37.0 * floorGap) * (0.35 + shaft);
        col = mix(bed, col, smoothstep(-0.02, 0.009, floorGap));
    }
    var a: f32 = angleOf(vec2f(q.x, 0.78 + q.y));
    var fan: f32 = 22.0 * a + 0.27 * sin(6.0 * q.y + 2.0 * t);
    var spoke: f32 = sin(fan);
    var r: f32 = length(q);
    var edge: f32 = r - 0.936 - 0.042 * spoke + 0.079 * cos(3.0 * a);
    var bowl: f32 = 1.0 - smoothstep(-0.014, 0.003, edge);
    var h: f32 = 3.1 * r - 0.39 * spoke + 0.21 * sin(5.0 * q.x - t) + 0.055 * sin(4.0 * fan);
    var relief: f32 = ridge(cos(2.9 * h + 3.0 * t + 0.51 * water));
    var ring: f32 = cell(4.7 * h + 0.21 * sin(7.0 * a + t));
    var film: f32 = 0.38 + 0.62 * pulse(3.8 * h + 3.0 * t);
    var glint: f32 = bell(8.0 * (spoke - 0.43 + 0.29 * sin(t + 2.0 * r)));
    var nacre: vec3f = pigment(0.056 + 0.229 * sin(h + t)) * (0.43 + 0.47 * film);
    nacre += pigment(-0.251 + 0.14 * cos(4.4 * r - 3.0 * t)) * (0.24 + 0.46 * relief);
    nacre += vec3f(0.94, 0.79, 0.68) * (0.16 + 0.21 * film + 0.38 * glint + 0.31 * relief);
    nacre *= 0.43 + 0.37 * pulse(fan) + 0.12 * shaft + 0.13 * bass;
    nacre += neon(ring, 0.026 + 0.014 * bass, 0.32) * (0.097 + 0.28 * relief);
    nacre += vec3f(0.68, 0.88, 0.96) * bell(28.0 * (edge + 0.12)) * (0.22 + treble);
    var hinge: f32 = length(vec2f(q.x, q.y + 0.78));
    nacre *= 0.69 + 0.31 * smoothstep(0.011, 0.43, hinge);
    nacre += pigment(-0.189) * 0.33 * ridge(cos(46.7 * hinge + 0.71 * spoke)) * glint;
    var gemBand: f32 = length(vec2f(edge + 0.076, 0.072 * cell(a * 66.0 / TAU)));
    nacre += vec3f(0.93, 0.81, 0.57) * bell(gemBand * 127.0) * (0.17 + 0.81 * film);
    col = mix(col, nacre, bowl) + neon(edge, 0.009, 0.304) * (0.22 + 0.24 * film);
    var sizeGem: f32 = 0.318 + 0.036 * bass + 0.025 * cos(3.0 * t);
    var gem: vec2f = (eye - vec2f((0.227 + 0.143 * mid) * sin(2.0 * t), -0.088 + 0.113 * cos(2.0 * t))) / sizeGem;
    var d: f32 = length(gem);
    var shadow: f32 = length((gem - vec2f(0.16, -0.36)) * vec2f(0.87, 1.24));
    col *= 0.23 + 0.77 * smoothstep(0.71, 1.45, shadow);
    var n: vec3f = normalize(vec3f(gem, sqrt(max(0.0001, 1.0 - d * d))));
    var light: vec3f = normalize(vec3f(-0.72 + 0.43 * sin(2.0 * t), 0.59, 0.82));
    var reflected: vec3f = reflect(vec3f(0.0, 0.0, -1.0), n);
    var shine: f32 = ridge(dot(light, reflected));
    var soft: f32 = max(0.0, dot(n, light));
    var lip: f32 = 1.0 - n.z;
    var tint: f32 = 0.18 * sin(6.9 * n.z + 2.21 * n.y - 2.0 * t);
    var opal: vec3f = vec3f(1.26, 1.11, 0.985) * (0.12 + 0.83 * soft);
    opal += pigment(-0.012 + tint) * (0.23 + 0.61 * lip);
    opal += pigment(0.34) * bell(13.0 * (reflected.y + 0.47)) * (0.27 + 0.43 * lip);
    opal += vec3f(0.78, 0.91, 1.0) * (1.44 * shine + 2.27 * shine * shine * shine + 0.24 * lip);
    var aa: f32 = max(0.004, fwidth(d));
    col = mix(opal, col, smoothstep(1.0 - aa, 1.0 + aa, d));

    // Fronds rise in front of the hinge, closing around the pearl as the shell turns.
    for (var i: i32 = 0; i < 7; i++) {
        var k: f32 = f32(i);
        var side: f32 = cos(0.5 * TAU * k);
        var stalk: f32 = side * p.x - 0.73 - 0.109 * k + 0.12 * sin(t + 0.76 * k) + 0.108 * sin(3.45 * p.y - 2.0 * t + k);
        var top: f32 = -0.454 + k * 0.122 + 0.09 * sin(2.0 * t + k);
        var cut: f32 = smoothstep(-0.09, 0.043, top - p.y);
        var leaflet: f32 = bell(6.7 * sin(33.0 * p.y + 9.3 * abs(stalk) + k)) * bell(17.0 * stalk);
        var branch: f32 = cut * (bell(96.0 * stalk) + 0.98 * leaflet);
        col *= 1.0 - min(0.91, branch);
        col += pigment(-0.204) * branch * (0.27 + 0.34 * shaft);
        col += neon(length(vec2f(stalk, p.y - top)), 0.012, 0.298) * (0.37 + treble);
    }

    // Flecks in the foreground drift at a different speed from the surface.
    for (var j: i32 = 0; j < 3; j++) {
        var depth: f32 = 1.0 + f32(j);
        var stream: vec2f = p + vec2f(0.08 * sin(2.0 * t + depth), 0.26 * cos(t + depth));
        var grid: vec2f = stream * (3.17 * depth);
        var tile: vec3f = vec3f(floor(grid), depth);
        var seed: vec3f = fract(tile * vec3f(0.28, 0.51, 0.63) + vec3f(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3f(3.43, 5.91, 11.7)));
        var fleck: vec2f = fract(grid) - vec2f(0.21) - 0.58 * seed.xy;
        var size: f32 = 0.024 + 0.043 * seed.z;
        var blur: f32 = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        var distanceToFleck: f32 = length(fleck) / (size + blur);
        var dust: f32 = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        var hull: f32 = bell(6.8 * (distanceToFleck - 0.813));
        var internalGlint: f32 = bell(4.9 * length(fleck / (size + blur) - vec2f(-0.31, 0.49)));
        dust *= 0.22 + 0.64 * hull + 1.28 * internalGlint;
        var twinkle: f32 = 0.29 + 0.71 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(-0.21) + vec3f(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 0.98 * smoothstep(1.0, 1.35, d);
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
