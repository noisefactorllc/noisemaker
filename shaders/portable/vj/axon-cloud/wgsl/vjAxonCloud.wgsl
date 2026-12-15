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

    // Separate paired ganglia from the fine fibres behind them.
    var eye: vec2f = rot(p, 0.156 * sin(2.0 * t) + 0.114 * mid);
    var cloud: f32 = sin(3.7 * eye.x + t) + cos(4.0 * eye.y - 2.0 * t) + 0.56 * sin(6.6 * eye.y + 3.2 * eye.x);
    col = pigment(0.145) * (0.072 + 0.126 * pulse(cloud * 2.0 + t));
    col += pigment(-0.054) * (0.18 + 0.082 * sin(cloud)) * bell(1.63 * length(eye));
    // Receding chains of cells give the discharges a volume to travel through.
    for (var j: i32 = 0; j < 4; j++) {
        var row: f32 = f32(j);
        var remote: vec2f = rot(eye, 0.221 * sin(t + row)) + vec2f(0.076 * row * sin(t), 0.13 * sin(3.0 * eye.x - t + row));
        var lanes: vec2f = remote * vec2f(2.0 + 0.74 * row, 2.9 + row) + vec2f(0.48 * row, 0.56 * cos(t + row));
        var indexCell: vec2f = floor(lanes);
        var pulseCell: f32 = pulse(dot(indexCell, vec2f(7.43, 2.387)) - 3.0 * t);
        var site: vec2f = fract(lanes) - vec2f(0.5) + 0.116 * cos(indexCell.yx * 3.16 + vec2f(t));
        var membraneD: f32 = length(site) - 0.149 - 0.082 * pulseCell;
        var thorn: f32 = ridge(cos(9.0 * angleOf(site) + 2.0 * t));
        col += pigment(0.181 - 0.031 * row) * (0.056 + 0.117 * thorn) * bell(26.0 * membraneD) * pulseCell;
    }
    for (var i: i32 = 0; i < 3; i++) {
        var k: f32 = f32(i);
        var z: f32 = 0.5 * k;
        var bend: f32 = 2.0 * t + 2.3 * k;
        var shift: vec2f = vec2f(0.123 * cos(bend), 0.143 * sin(bend));
        var q: vec2f = rot(eye - shift, 0.44 * sin(bend) + 0.16 * mid) * (1.53 - 0.59 * z);
        var span: f32 = 0.61 + 0.162 * sin(3.0 * t + k) + 0.17 * bass;
        var x: f32 = length(vec2f(q.x, 0.012)) - span;
        var arch: f32 = 0.22 * sin(2.57 * q.x + bend) + 0.142 * cos(4.62 * q.x - 3.0 * t + k);
        var y: f32 = q.y - arch;
        var node: f32 = length(vec2f(x, y));
        var voltage: f32 = ridge(cos(5.8 * q.x - 6.0 * t - 1.47 * k));
        var axis: f32 = y + 0.058 * sin(12.0 * x + 3.0 * t);
        var tip: f32 = 0.33 + 0.156 * bass;
        var fork: f32 = length(vec2f(axis, 0.017)) - tip * x - 0.066 * sin(7.6 * x - bend);
        var dendrite: f32 = length(vec2f(fork, 0.013)) - max(0.0, 0.279 * (x - 0.126));
        var twig: f32 = abs(dendrite) - 0.111 * abs(x - 0.29) * (1.0 + 0.52 * cos(12.0 * y + 2.0 * t));
        var branch: f32 = mix(abs(axis), min(abs(dendrite), abs(fork)), smoothstep(-0.11, 0.084, x));
        var thickness: f32 = 0.006 + 0.006 * z + 0.008 * voltage;
        var extension: f32 = smoothstep(-0.04, 0.35, x);
        var light: vec3f = pigment(0.161 - 0.24 * z) * (0.16 + 0.62 * voltage) * bell(9.3 * branch);
        light += neon(branch, thickness, 0.088 - 0.144 * z) * (0.43 + 0.46 * voltage);
        light += neon(twig, 0.0036, 0.266) * (0.23 + 0.77 * treble) * extension;
        var sheath: f32 = bell(cell(6.3 * x + 0.47 * axis - 3.0 * t / TAU) * 13.0);
        light += pigment(0.047) * sheath * bell(97.0 * (branch - 0.026)) * (0.47 + 0.71 * treble);
        var charge: f32 = ridge(cos(19.2 * x - 7.0 * t + 1.25 * k));
        light += (vec3f(0.46) + pigment(-0.394)) * charge * bell(33.0 * branch) * 1.63;
        var pulseRadius: f32 = 0.104 + 0.037 * voltage;
        var radial: f32 = node / pulseRadius;
        var core: f32 = bell(2.3 * radial);
        var membrane: f32 = radial - 1.0 + 0.124 * cos(26.0 * x - 2.0 * t);
        var polar: f32 = angleOf(vec2f(x, y));
        var tentacle: f32 = abs(sin(polar * 8.0 + 1.37 * sin(9.0 * node + bend))) * node;
        var halo: f32 = bell(7.34 * (node - 0.17));
        var tipNode: f32 = length(vec2f(node - 0.244 - 0.057 * sin(3.0 * polar + bend), 0.274 * sin(8.0 * polar + 1.37 * sin(9.0 * node + bend))));
        light += neon(tentacle, 0.017, 0.12) * (0.13 + 0.35 * voltage) * halo;
        light += (pigment(-0.327) + vec3f(0.37)) * (0.64 + voltage) * bell(39.0 * tipNode);
        var bundle: f32 = branch - 0.037 - 0.011 * sin(42.0 * x + 3.0 * t);
        light += neon(bundle, 0.003, -0.081) * (0.18 + 0.27 * charge);
        var uv: vec2f = vec2f(x * sign(q.x),y) / pulseRadius;
        var gel: f32 = sqrt(max(0.0,1.0 - dot(uv,uv)));
        var norm: vec3f = vec3f(uv,gel);
        var reflected: vec3f = 2.0 * norm * gel - vec3f(0.0,0.0,1.0);
        var glint: f32 = ridge(dot(reflected,normalize(vec3f(-0.75,0.77,0.21 + 0.32 * sin(t)))));
        var vein: f32 = bell(11.0 * (reflected.y - 0.21 * sin(7.0 * reflected.x + bend)));
        var shell: f32 = 1.0 - smoothstep(0.91,1.04,radial);
        light *= 1.0 - 0.87 * shell;
        light += pigment(-0.076) * (0.64 + voltage) * bell(radial);
        light += neon(membrane, 0.046, 0.213) * (0.41 + 0.54 * voltage);
        light += (pigment(-0.417) + vec3f(0.87)) * core * (0.32 + 0.91 * gel + voltage);
        light += shell * (pigment(0.143) * (0.77 + voltage) * vein + vec3f(3.1 * glint));
        col *= 1.0 - z * 0.79 * bell(0.86 * radial);
        col += light * (0.197 + 0.657 * z);
    }

    // Flecks in the foreground drift at a different speed from the surface.
    for (var j: i32 = 0; j < 3; j++) {
        var depth: f32 = 1.0 + f32(j);
        var stream: vec2f = eye + vec2f(0.22 * cos(t + depth), 0.15 * sin(2.0 * t + depth));
        var grid: vec2f = stream * (3.17 * depth);
        var tile: vec3f = vec3f(floor(grid), depth);
        var seed: vec3f = fract(tile * vec3f(0.28, 0.51, 0.63) + vec3f(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3f(3.43, 5.91, 11.7)));
        var fleck: vec2f = fract(grid) - vec2f(0.21) - 0.58 * seed.xy;
        var size: f32 = 0.017 + 0.026 * seed.z;
        var blur: f32 = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        var distanceToFleck: f32 = length(fleck) / (size + blur);
        var dust: f32 = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        var twinkle: f32 = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(-0.054) + vec3f(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * (0.76 + 1.32 * pulse(5.1 * eye.x - 4.0 * t));
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
