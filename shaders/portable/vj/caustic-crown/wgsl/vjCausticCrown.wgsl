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

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn segment(v: vec2f, a: vec2f, b: vec2f) -> f32 {
    var axis: vec2f = b - a;
    var h: f32 = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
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

// Integer cell IDs keep the same lights in view when the camera reverses.
fn seedAt(id: vec2f) -> f32 {
    var x: u32 = u32(i32(id.x)) * 1597334677u + u32(i32(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

fn densityAt(p: vec2f) -> f32 {
    var a: vec2f = floor(p);
    var uv: vec2f = fract(p);
    var u: vec2f = uv * uv * (vec2f(3.0) - 2.0 * uv);
    var b: f32 = mix(seedAt(a), seedAt(a + vec2f(1.0, 0.0)), u.x);
    var c: f32 = mix(seedAt(a + vec2f(0.0, 1.0)), seedAt(a + vec2f(1.0)), u.x);
    return mix(b, c, u.y);
}

fn vaporAt(p: vec2f) -> f32 {
    var q: vec2f = p;
    var density: f32 = 0.0;
    var scale: f32 = 0.53;
    for (var j: i32 = 0; j < 5; j++) {
        density += scale * densityAt(q);
        q = vec2f(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2f(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

// Glints remain inside their cells. The two planes share a camera and drift at different depths.
fn pinlights(uv: vec2f, scale: f32, t: f32, tint: f32, defocus: f32) -> vec3f {
    var q: vec2f = uv * scale;
    var id: vec2f = floor(q);
    var depth: f32 = seedAt(id);
    var orbit: f32 = TAU * seedAt(id + vec2f(11.0, 27.0));
    var center: vec2f = vec2f(0.17) + 0.66 * vec2f(seedAt(id + vec2f(97.0, 0.0)), seedAt(id - vec2f(23.0, 79.0)));
    var wind: vec2f = vec2f(cos(orbit + t), sin(orbit + 2.0 * t));
    var delta: vec2f = fract(q) - center - 0.076 * wind;
    var d: f32 = length(delta);
    var dotSize: f32 = 0.013 + 0.012 * depth;
    var aperture: f32 = max(dotSize + defocus * depth, 1.23 * scale / (resolution.y * zoom));
    var normalized: f32 = d / aperture;
    var transmission: f32 = dotSize / aperture;
    var glint: f32 = 0.36 + 0.64 * ridge(cos(orbit - 2.0 * t));
    var brightness: f32 = 8.0 * depth * depth * depth * glint * transmission * transmission;
    var light: f32 = bell(normalized) * (1.0 - smoothstep(0.035, 0.092, d));
    var rays: f32 = bell(110.0 * delta.x) + bell(110.0 * delta.y);
    light += 0.092 * rays * bell(21.0 * d) * smoothstep(0.8, 1.0, depth);
    return (pigment(tint + 0.21 * depth) + vec3f(0.32)) * light * brightness;
}

// Project a series of ridges through moving haze. Near spires cross the distant light.
fn basin(uv: vec2f, t: f32, tint: f32, horizon: f32, spires: f32) -> vec3f {
    var path: f32 = 0.67 * sin(t + 3.51) + 0.14 * cos(2.0 * t);
    var sky: vec2f = vec2f(uv.x + 0.14 * path, uv.y - horizon);
    var lamp: vec2f = sky - vec2f(0.77 + 0.34 * sin(t), 0.41 + 0.09 * cos(2.0 * t));
    var ray: f32 = length(lamp);
    var wisps: f32 = vaporAt(sky * vec2f(1.81, 8.14) + vec2f(0.32 * cos(t), 0.24 * sin(t)));
    var sun: f32 = 1.0 - smoothstep(0.146, 0.155, ray);
    var glowColor: vec3f = pigment(tint + 0.33) + vec3f(0.23, 0.12, 0.09);
    var air: vec3f = pigment(tint) * (0.028 + 0.52 * bell(2.76 * sky.y) * (0.38 + wisps));
    air += glowColor * (2.77 * sun + 1.4 * bell(3.3 * ray) + 0.31 * bell(24.0 * lamp.y)) * (0.15 + 1.19 * wisps);
    air += pinlights(sky, 13.0, t, tint, 0.0) * smoothstep(0.13, 0.92, sky.y);
    for (var j: i32 = 0; j < 3; j++) {
        var z: f32 = f32(j) / 2.0;
        var x: f32 = uv.x + (0.21 + z * z) * path + 18.16 * z;
        var stepX: f32 = 15.0 - z * 10.0;
        var hill: f32 = 0.0;
        var amp: f32 = 0.31 + 0.13 * z;
        for (var k: i32 = 0; k < 5; k++) {
            hill += amp * abs(2.0 * densityAt(vec2f(x, z + 0.57)) - 1.0);
            x = x * 2.13 + 9.14;
            amp *= 0.54;
        }
        var column: f32 = (uv.x + path * (0.21 + z * z)) * stepX;
        var height: f32 = seedAt(vec2f(floor(column), 17.0 + f32(j)));
        var y: f32 = sky.y + 0.23 * z + 0.09 - hill;
        var tower: f32 = abs(fract(column + 0.17 * y) - 0.5) - 0.21 * height;
        var cut: f32 = min(y, max(tower / stepX, sky.y - spires * height * height * height + 0.31 * z));
        var fade: f32 = 0.72 - 0.63 * z;
        var edge: f32 = bell(112.0 * cut);
        var strata: f32 = densityAt(vec2f(x * 0.041, y * 87.0));
        var rock: vec3f = pigment(tint + 0.073) * (fade * 0.54 + 0.21 * strata * strata + 0.019);
        rock += glowColor * (0.16 + edge * 0.36) * bell(2.3 * ray) * fade;
        var lit: f32 = smoothstep(0.84, 0.93, seedAt(floor(vec2f(column * 12.0, sky.y * 123.0))));
        rock += glowColor * lit * (0.48 + treble) * smoothstep(0.027, 0.04, y);
        air = mix(air, rock, 1.0 - smoothstep(-0.004, 0.002, cut));
        air += glowColor * edge * strata * 0.22;
    }
    return air;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var windowUV: vec2f = p;
    windowUV.x = windowUV.x * 1.41;

    p = rot(p - vec2f(0.178 * sin(2.0 * t), -0.041), 0.138 * sin(3.0 * t));
    var rip: f32 = 0.019 * sin(49.0 * p.y - 5.0 * t + 3.0 * p.x);
    var pool: f32 = length(vec2f(p.x + rip, (p.y + 0.614) * 3.41));
    var wake: f32 = ridge(cos(16.0 * pool - 7.0 * t));
    var beam: f32 = cos(9.0 * p.x + 0.82 * sin(5.0 * p.x + 3.0 * t) + 2.74 * p.y);
    var palace: f32 = smoothstep(-0.81, 0.37, p.y) * bell(0.98 * p.x);
    col = pigment(-0.426) * (0.091 + palace * (0.31 + 0.36 * ridge(beam)));
    col += pigment(0.056) * (0.27 + 1.02 * wake) * bell(4.9 * (pool - 0.84));
    col += pigment(-0.109) * (0.15 + 0.41 * glow) * bell(3.7 * p.y) * bell(p.x);
    for (var j: i32 = 0; j < 7; j++) {
        var post: f32 = (TAU * f32(j) + 4.0 * t) / 7.0;
        var root: vec3f = textureLoad(pathTex, vec2i(85 + j, 0), 0).xyz;
        var tip: vec3f = textureLoad(pathTex, vec2i(85 + j, 1), 0).xyz;
        var flare: f32 = ridge(cos(3.0 * post + 3.0 * t));
        var jewel: vec2f = mix(root.xy, tip.xy, 0.49 + 0.39 * cos(4.0 * t + post));
        col += (0.27 + 0.23 * tip.z) * neon(segment(p, root.xy, tip.xy), 0.012, 0.083);
        col += (0.6 + 0.41 * tip.z) * neon(length(p - jewel), 0.021, -0.15);
        col += (0.82 + 0.48 * tip.z + flare) * neon(length(p - tip.xy) - 0.042, 0.01, -0.078);
    }
    col = 0.52 * col + 0.79 * basin(windowUV, t, 0.42, -0.58, 0.17);

    if (abs(p.x) < 1.67) {
        // Resolve the projected tube once per pixel. Depth breaks ties at crossings.
        var aura: f32 = 0.0;
        var nearest: f32 = 1000.0;
        var radial: f32 = 10.0;
        var span: f32 = 1.0;
        var z: f32 = 0.0;
        var flow: f32 = 0.0;
        var local: vec2f = vec2f(0.0);
        var tangent: vec2f = vec2f(1.0, 0.0);
        var strand: f32 = 0.0;
        for (var j: i32 = 0; j < 2; j++) {
            var side: f32 = f32(j);
            var prev: vec3f = textureLoad(pathTex, vec2i(0, j), 0).xyz;
            var steps: i32 = 46 + 38 * j;
            for (var i: i32 = 1; i <= steps; i++) {
                var u: f32 = f32(i) / f32(steps);
                var next: vec3f = textureLoad(pathTex, vec2i(i, j), 0).xyz;
                var axis: vec2f = next.xy - prev.xy;
                // Skip spans outside the support of the widest halo.
                var gapToBox: vec2f = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
                if (max(gapToBox.x, gapToBox.y) < 0.313) {
                    var along: f32 = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                    var samplePos: vec3f = mix(prev, next, along);
                    var offset: vec2f = p - samplePos.xy;
                    var d: f32 = length(offset);
                    var f: f32 = (f32(i - 1) + along) / f32(steps);
                    var width: f32 = (0.038 + 0.011 * bass) * (1.0 + 0.38 * samplePos.z) * (1.27 - side * 0.44);
                    var gap: f32 = d - width;
                    var falloff: f32 = 1.0 / (1.0 + 75.0 * dot(offset, offset));
                    aura += max(0.0, falloff * falloff - 0.0144) * length(axis);
                    var score: f32 = gap - (0.013 + 0.056 * (1.0 - smoothstep(-0.014, 0.0, gap))) * samplePos.z;
                    // Make a shared endpoint choose the same tangent on both backends.
                    if (score + 0.000001 < nearest) {
                        nearest = score;
                        radial = d / width;
                        span = width;
                        z = samplePos.z;
                        flow = f;
                        local = offset / width;
                        tangent = axis;
                        strand = side;
                    }
                }
                prev = next;
            }
        }
        var pixel: f32 = 2.0 / (resolution.y * zoom);
        var aa: f32 = max(0.018, 0.68 * pixel / span);
        var cover: f32 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
        var front: f32 = sqrt(max(0.0, 1.0 - radial * radial));
        var key: f32 = max(0.0, 0.76 * front + dot(local, vec2f(-0.35 + 0.146 * sin(3.0 * t), 0.51)));
        var specular: f32 = ridge(min(1.0, key));
        var pulseLight: f32 = ridge(cos(TAU * flow * 7.0 - 4.0 * t + 0.5 * TAU * strand));
        var tint: f32 = -0.046 + 0.074 * strand + 0.044 * sin(TAU * flow + t) + 0.052 * z;
        var weight: f32 = 0.16 + 1.03 * smoothstep(-0.62, 0.46, z);
        var grain: f32 = ridge(cos(TAU * flow * 14.0 - 8.0 * t + 1.08 * front));
        var edge: f32 = bell((radial - 0.9) / max(aa, 0.086));
        var tube: vec3f = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
        tube += pigment(tint + 0.066) * (0.47 + 1.4 * treble) * pulseLight;
        tube += vec3f(1.38 * specular * specular + 0.74 * pulseLight * front);
        tube += pigment(0.53) * (0.18 + 1.11 * grain) * (1.0 - strand);
        tube += vec3f(1.46 * grain * specular);
        var bank: f32 = dot(local, vec2f(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
        var polish: f32 = max(0.058, 0.74 * pixel / span);
        var ribbon: f32 = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
        var lip: f32 = bell((bank - 0.71) / (0.67 * polish));
        tube *= 0.33 + 0.36 * front + 0.16 * specular;
        tube += vec3f(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
        tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
        var jewels: f32 = ridge(cos(TAU * flow * 7.0 - 4.0 * t));
        var gold: f32 = bell((bank + 0.33 * cos(TAU * flow * 14.0 - 8.0 * t)) / polish);
        tube += pigment(0.044) * gold * (0.41 + 1.47 * jewels);
        tube += vec3f(1.63 * jewels * front * strand);
        col = mix(col, weight * tube, cover);
        col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
        // The halo integrates over arc length, so it remains continuous across joints.
        col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.21 + 1.17 * glow) * aura;
        col += pigment(tint) * (0.22 + 0.42 * glow) * (0.17 + 1.12 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));
    }

    // Defocus increases as the nearest motes sweep across the focal plane.
    var flowUV: vec2f = windowUV + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
