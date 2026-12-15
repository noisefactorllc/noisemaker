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

fn segment(v: vec2f, a: vec2f, b: vec2f) -> f32 {
    var axis: vec2f = b - a;
    var h: f32 = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
}

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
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

// Individual reed crowns pass the camera faster than the illuminated mist.
fn reedBed(uv: vec2f, t: f32, tint: f32) -> vec3f {
    var sway: f32 = 0.48 * sin(t + 4.96) + 0.22 * sin(2.0 * t);
    var rays: vec2f = vec2f(uv.x + 0.38 * uv.y + 0.34 * sway, uv.y);
    var shaft: f32 = vaporAt(rays * vec2f(4.35, 0.52));
    var light: vec3f = pigment(tint + 0.18 * shaft) * smoothstep(0.12, 0.87, shaft) * (0.32 + 0.37 * uv.y);
    for (var j: i32 = 0; j < 4; j++) {
        var z: f32 = f32(j) * 0.33;
        var x: f32 = uv.x + sway * (0.17 + 0.51 * z * z);
        var lift: f32 = smoothstep(0.29, 1.92, abs(uv.x + 0.31 * sway));
        var h: f32 = uv.y + 0.91 - 0.56 * lift + 0.28 * z;
        var density: f32 = 23.0 - 14.0 * z;
        var phaseX: f32 = (x + 0.09 * h * sin(3.1 * h + 3.7 * x + 2.0 * t)) * density;
        var maturity: f32 = seedAt(vec2f(floor(phaseX), f32(j)));
        var height: f32 = 0.12 + (0.42 + 0.46 * lift) * maturity * maturity;
        var v: f32 = clamp(h / height, 0.0, 1.0);
        var u: f32 = abs(fract(phaseX) - 0.5);
        var blade: f32 = u - 0.049 - (0.093 + 0.31 * maturity) * sin(3.14 * v);
        var ribs: f32 = ridge(cos(55.0 * h - 9.0 * u + 1.2 * sin(t + x)));
        var edge: f32 = max(blade, (h - height) * 2.2);
        var stem: vec3f = pigment(tint - 0.13 * z) * (0.14 * (1.0 - z) + 0.28 * ribs) * v;
        stem += pigment(tint + 0.18) * 0.53 * bell(15.0 * edge) * v;
        light = mix(light, stem, 1.0 - smoothstep(0.01, 0.055, edge));
        light += (pigment(tint + 0.39) + vec3f(0.12)) * maturity * maturity * 1.54 * bell(29.0 * length(vec2f(u, 3.0 * (h - height))));
    }
    return max(light, vec3f(0.0));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var windowUV: vec2f = p;
    windowUV.x = windowUV.x * -0.81;

    var tilt: f32 = 0.099 * sin(2.0 * t);
    p = vec2f(p.x + 0.082 * cos(3.0 * t), p.y + 0.045 * sin(4.0 * t));
    p = cos(tilt) * p + sin(tilt) * vec2f(-p.y, p.x);
    var drape: f32 = p.x + 0.116 * cos(3.8 * p.y + 3.0 * t);
    var fringe: f32 = ridge(cos(17.1 * drape - 2.0 * t));
    var wash: f32 = 0.14 + 0.51 * ridge(cos(2.7 * drape + 3.0 * t));
    col = pigment(0.45 + 0.133 * drape) * (0.08 + wash * (0.42 + fringe)) * bell(p.y);
    col += pigment(0.15) * 0.13 * bell(2.17 * p.y);
    for (var j: i32 = 1; j < 17; j++) {
        var pick: f32 = TAU * f32(j) / 17.0;
        var root: vec2f = textureLoad(pathTex, vec2i(22 + j, 0), 0).xy;
        var tip: vec2f = textureLoad(pathTex, vec2i(22 + j, 1), 0).xy;
        var rise: f32 = clamp((p.y - root.y) / max(0.01, tip.y - root.y), 0.0, 1.0);
        var pluck: f32 = ridge(cos(pick - 4.0 * t));
        var wave: f32 = (0.013 + 0.07 * pluck + mid * 0.044) * sin(0.5 * TAU * rise) * sin(12.0 * t + pick * 3.0);
        var stringDist: f32 = segment(p + vec2f(wave, 0.0), root, tip);
        var note: f32 = ridge(cos(0.5 * TAU * rise - 7.0 * t + pick));
        col += (0.27 + 1.3 * pluck + 0.72 * note) * neon(stringDist, 0.007, 0.092 * pick);
        col += neon(length(p - tip), 0.023 + 0.012 * pluck, 0.27);
    }
    col = 0.79 * col + 1.04 * reedBed(windowUV, t, 0.37);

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
        for (var i: i32 = 1; i <= 21; i++) {
            var u: f32 = f32(i) / 21.0;
            var next: vec3f = textureLoad(pathTex, vec2i(i, j), 0).xyz;
            var axis: vec2f = next.xy - prev.xy;
            // Skip spans outside the support of the widest halo.
            var gapToBox: vec2f = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
            if (max(gapToBox.x, gapToBox.y) < 0.313) {
                var along: f32 = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                var samplePos: vec3f = mix(prev, next, along);
                var offset: vec2f = p - samplePos.xy;
                var d: f32 = length(offset);
                var f: f32 = (f32(i - 1) + along) / 21.0;
                var width: f32 = (0.033 + 0.015 * bass) * (1.0 + 0.29 * samplePos.z);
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
    var pulseLight: f32 = ridge(cos(TAU * flow * 3.0 - 5.0 * t + 0.5 * TAU * strand));
    var tint: f32 = strand * 0.21 + 0.47 * flow + 0.051 * z - 0.18;
    var weight: f32 = 0.16 + 1.03 * smoothstep(-0.62, 0.46, z);
    var grain: f32 = ridge(cos(TAU * flow * 17.0));
    var edge: f32 = bell((radial - 0.9) / max(aa, 0.086));
    var tube: vec3f = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
    tube += pigment(tint + 0.19) * (0.47 + 1.4 * treble) * pulseLight;
    tube += vec3f(1.38 * specular * specular + 0.74 * pulseLight * front);
    tube += pigment(0.69) * grain * (0.29 + pulseLight);
    tube += vec3f(0.68 * grain * front);
    var bank: f32 = dot(local, vec2f(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
    var polish: f32 = max(0.058, 0.74 * pixel / span);
    var ribbon: f32 = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
    var lip: f32 = bell((bank - 0.71) / (0.67 * polish));
    tube *= 0.33 + 0.36 * front + 0.16 * specular;
    tube += vec3f(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
    tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
    var pin: f32 = bell(sin(TAU * flow * 8.5) / (0.13 + polish));
    var peg: f32 = bell((abs(bank) - 0.67) / polish) * pin;
    tube += pigment(0.64) * (0.53 + 1.19 * treble) * pin;
    tube += vec3f(1.39 * peg);
    col = mix(col, weight * tube, cover);
    col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
    // The halo integrates over arc length, so it remains continuous across joints.
    col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.21 + 1.17 * glow) * aura;
    col += pigment(tint) * (0.22 + 0.42 * glow) * (0.17 + 1.12 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));

    // Defocus increases as the nearest motes sweep across the focal plane.
    var flowUV: vec2f = windowUV + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
