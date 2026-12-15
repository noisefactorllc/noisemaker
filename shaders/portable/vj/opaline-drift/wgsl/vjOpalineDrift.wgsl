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

    var eye: vec2f = p + vec2f(0.14 * sin(2.0 * t), 0.18 * cos(t));
    var lamp: f32 = bell(length(eye - vec2f(0.347, 0.231)) * 1.49);
    col = pigment(0.104) * (0.036 + 0.31 * lamp);
    col += pigment(-0.135) * 0.096 * pulse(3.81 * eye.x + 2.32 * eye.y - 2.0 * t);
    for (var i: i32 = 0; i < 3; i++) {
        var k: f32 = f32(i);
        var side: f32 = cos(k * TAU * 0.5);
        var clock: f32 = t + k * 2.09;
        var motion: vec2f = vec2f((0.49 + 0.27 * mid) * sin(2.0 * clock), 0.39 * cos(clock));
        var q: vec2f = eye * (1.43 - 0.316 * k) + motion;
        var amp: f32 = 0.184 + 0.067 * bass;
        for (var j: i32 = 0; j < 4; j++) {
            var f: f32 = f32(j) + 1.0;
            q += amp * sin(q.yx * 1.67 * f + vec2f(clock, -clock) + 0.61 * cos(q * 2.73 + vec2f(2.0 * clock)));
            amp *= 0.57;
        }
        var h: f32 = 1.28 * q.y + 0.67 * sin(2.7 * q.x + 2.0 * clock) + 0.45 * cos(2.8 * q.y - clock);
        var d: f32 = abs(h) - 0.71 - 0.21 * cos(q.x + clock);
        var r: f32 = sqrt(max(0.0, -d));
        var film: f32 = 1.8 * r + 0.57 * sin(3.8 * q.x + 2.4 * r - clock) + 0.27 * cos(3.2 * q.y - 2.0 * t);
        var tint: f32 = 0.139 * sin(2.6 * film - 3.0 * t) + 0.053 * side;
        var reflection: f32 = r - 0.619 + 0.22 * sin(3.52 * q.x + 2.0 * t);
        var stripe: f32 = bell(29.0 * reflection) + 0.46 * bell(53.0 * (reflection + 0.082));
        var fringe: f32 = bell(cell(1.96 * film - t / TAU) * 17.0);
        var split: vec3f = vec3f(reflection) + vec3f(-0.048, 0.0, 0.057) * r;
        var sheet: vec3f = pigment(tint) * (0.082 + 0.24 * pulse(film * 8.0 + clock) + 0.38 * stripe);
        sheet += pigment(-0.164 + 0.059 * cos(film)) * (0.21 + 0.34 * fringe);
        sheet += exp(-abs(split) * 26.0) * (0.19 + 0.65 * lamp);
        sheet += vec3f(0.69, 0.75, 0.88) * bell(16.1 * d) * 0.56;
        var mask: f32 = 1.0 - smoothstep(-0.009, 0.011, d);
        col = mix(col, 0.52 * col + 0.78 * sheet, mask);
        col += neon(d, 0.006, 0.31) * (0.21 + 0.34 * treble + 0.28 * stripe);
    }

    // A drifting medusa catches the light of the folded film.
    var bellCenter: vec2f = vec2f(0.48 * sin(2.0 * t), 0.201 + 0.128 * cos(3.0 * t));
    var jelly: vec2f = eye - bellCenter;
    var flex: f32 = 0.46 + 0.071 * sin(4.0 * t) + 0.048 * bass;
    var fan: f32 = abs(jelly.x) / flex;
    var skirt: f32 = jelly.y + 0.047 * cos(19.0 * jelly.x + 3.0 * t);
    var dome: f32 = length(vec2f(fan, jelly.y * (2.5 + 0.247 * cos(4.0 * t)))) - 1.0;
    var rim: f32 = max(dome, -skirt);
    var depthJelly: f32 = max(0.0, -jelly.y);
    col *= 1.0 - 0.47 * bell(2.48 * length(jelly * vec2f(1.1, 0.76)));
    for (var j: i32 = 0; j < 8; j++) {
        var f: f32 = f32(j) - 3.5;
        var u: f32 = jelly.x - 0.187 * f * flex;
        u -= depthJelly * (0.217 * sin(6.8 * depthJelly + 2.0 * t + f) + 0.25 * sin(t + depthJelly));
        var fade: f32 = smoothstep(0.0, 0.072, -skirt) * (1.0 - smoothstep(0.32 + 0.18 * cos(f), 0.942 + 0.119 * cos(f), depthJelly));
        var charge: f32 = ridge(cos(19.0 * depthJelly - 4.0 * t + f));
        col += neon(u, 0.005, -0.137 + 0.018 * f) * fade * (0.26 + 0.69 * charge);
        col += pigment(0.297) * bell(43.0 * u) * charge * fade * 0.53;
    }
    var spokes: f32 = ridge(cos(11.0 * angleOf(vec2f(jelly.x, jelly.y - 0.369)) + 0.48 * sin(4.0 * t)));
    var pulseRing: f32 = ridge(cos(24.0 * dome + 3.0 * t));
    var bellLight: vec3f = pigment(0.235) * (0.18 + 0.39 * pulseRing) + pigment(-0.11) * (spokes * 0.63 + 0.17);
    col = mix(col, col * 0.21 + bellLight, 1.0 - smoothstep(-0.019, 0.01, rim));
    col += neon(rim, 0.009, -0.144) * (0.41 + 0.42 * spokes);
    var notch: f32 = length(vec2f(cell(6.8 * jelly.x) * 0.15, skirt));
    col += (pigment(0.291) + vec3f(0.54)) * bell(49.0 * notch) * (1.0 - smoothstep(0.76, 1.0, fan));
    col += (pigment(0.368) + vec3f(0.23)) * bell(7.17 * length(jelly - vec2f(0.0, 0.136)));

    // Flecks in the foreground drift at a different speed from the surface.
    for (var j: i32 = 0; j < 3; j++) {
        var depth: f32 = 1.0 + f32(j);
        var stream: vec2f = eye + 0.26 * vec2f(cos(2.0 * t + depth), sin(t + depth));
        var grid: vec2f = stream * (3.17 * depth);
        var tile: vec3f = vec3f(floor(grid), depth);
        var seed: vec3f = fract(tile * vec3f(0.28, 0.51, 0.63) + vec3f(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3f(3.43, 5.91, 11.7)));
        var fleck: vec2f = fract(grid) - vec2f(0.21) - 0.58 * seed.xy;
        var size: f32 = 0.025 + 0.062 * seed.z;
        var blur: f32 = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        var distanceToFleck: f32 = length(fleck) / (size + blur);
        var dust: f32 = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        var hull: f32 = bell(6.8 * (distanceToFleck - 0.813));
        var internalGlint: f32 = bell(4.9 * length(fleck / (size + blur) - vec2f(-0.31, 0.49)));
        dust *= 0.22 + 0.64 * hull + 1.28 * internalGlint;
        var twinkle: f32 = 0.29 + 0.71 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(-0.12) + vec3f(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.21;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
