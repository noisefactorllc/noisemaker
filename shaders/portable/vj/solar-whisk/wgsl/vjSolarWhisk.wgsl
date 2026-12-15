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

// A broken skyline, recessed floors and scattered windows.
fn district(sky: vec3f, view: vec2f, t: f32, tint: f32, columns: f32, size: f32) -> vec3f {
    var scene: vec3f = sky;
    for (var k: i32 = 0; k < 3; k++) {
        var depth: f32 = f32(k);
        var x: f32 = (view.x + (0.055 + 0.06 * depth) * sin(t)) * columns / (1.0 + depth) + depth * 17.2;
        var id: f32 = floor(x);
        var r: f32 = seedAt(vec2f(id, depth + 37.0));
        var q: f32 = seedAt(vec2f(id, depth + 65.0));
        var h: f32 = size * (0.13 + r * r) * (0.45 + 0.77 * smoothstep(0.55, 1.5, abs(view.x)));
        var y: f32 = view.y + 0.135 * depth + 0.028 * q;
        var u: f32 = fract(x) - 0.5;
        var edge: f32 = max(y - h + 0.058 * step(0.17, abs(u)), (abs(u) - 0.33 - 0.11 * q) * (1.0 + depth) / columns);
        var tower: f32 = max(y - h - 0.129 * q, abs(u + 0.138) * (1.0 + depth) / columns - 0.007);
        var shape: f32 = min(edge, tower);
        var cells: vec2f = vec2f(x * 5.0, y * (33.0 - 6.0 * depth));
        var slot: vec2f = abs(fract(cells) - vec2f(0.5));
        var windows: f32 = smoothstep(0.58, 0.88, seedAt(floor(cells))) * (1.0 - smoothstep(0.217, 0.41, max(slot.x, slot.y)));
        var sideLit: f32 = smoothstep(0.08, 0.113, u);
        var stone: vec3f = pigment(tint - 0.11) * (0.067 + 0.26 * sideLit * q) * (1.0 - 0.37 * depth);
        stone += pigment(tint + 0.089) * (0.41 + 0.71 * r) * windows;
        var beacon: f32 = bell(73.0 * length(vec2f((u + 0.138) / columns, y - h - 0.129 * q)));
        scene = mix(scene, stone + sky * (0.34 - 0.143 * depth), 1.0 - smoothstep(-0.002, 0.003, shape));
        scene += pigment(tint + 0.12) * (0.16 * bell(144.0 * shape) * q + 1.76 * beacon * ridge(cos(2.0 * t + id)));
    }
    return scene;
}

// Each sector has a raised tooth, two brass lips and a small recessed lamp.
fn cog(sky: vec3f, uv: vec2f, t: f32, tint: f32, sides: f32) -> vec3f {
    var gear: vec2f = rot(uv, 0.21 * sin(2.0 * t) + t);
    var r: f32 = length(gear);
    var a: f32 = atan2(gear.y, gear.x + 0.000001);
    var u: f32 = abs(fract(a * sides / TAU + 0.5) - 0.5);
    var d: f32 = max(abs(r - 1.0) - 0.116, (u - 0.41) * TAU / sides);
    d = min(d, abs(r - 0.928) - 0.023);
    var ridgeLine: f32 = 0.43 * bell(105.0 * d) + 0.54 * bell(155.0 * (d + 0.026));
    var lamp: f32 = bell(53.0 * length(vec2f(0.36 * u, r - 1.042)));
    var shine: f32 = ridge(cos(3.0 * a - 5.0 * t));
    var key: f32 = smoothstep(-0.45, 0.53, gear.y + 0.413 * gear.x);
    var plate: vec3f = pigment(tint - 0.084) * (0.027 + 0.073 * key + 0.21 * shine);
    plate += pigment(tint + 0.05) * (0.11 + 1.73 * key) * ridgeLine;
    var result: vec3f = mix(sky, plate, 1.0 - smoothstep(-0.008, 0.004, d));
    result += (pigment(tint + 0.092) + vec3f(0.34)) * (0.27 + 2.63 * shine) * lamp;
    result += pigment(tint) * 0.44 * bell((r - 0.834) * 119.0);
    return result;
}

// Parallax separates long glowing splinters from the soft lights behind.
fn fragments(view: vec2f, t: f32, tint: f32) -> vec3f {
    var result: vec3f = vec3f(0.0);
    for (var j: i32 = 0; j < 2; j++) {
        var depth: f32 = f32(j);
        var v: vec2f = view * (5.42 - 2.02 * depth) + vec2f(0.47 * sin(t + depth), (2.0 + depth) * t / TAU);
        var id: vec2f = floor(v);
        id.y = floor(0.01 + fract(id.y / (2.0 + depth)) * (2.0 + depth));
        var r: f32 = seedAt(id);
        var q: f32 = seedAt(id - vec2f(3.0, 23.0));
        var delta: vec2f = fract(v) - vec2f(0.22 + 0.56 * q, 0.37 + 0.25 * r);
        var shard: vec2f = rot(delta, 0.41 * sin(5.3 * q + 2.0 * t));
        var d: f32 = abs(shard.x) + 0.27 * abs(shard.y);
        var pulse: f32 = ridge(cos(3.0 * t + 6.28 * r));
        var flare: f32 = bell(32.0 * d) * (1.0 - smoothstep(0.025, 0.096, d));
        var core: f32 = 1.0 - smoothstep(0.019, 0.032, d);
        result += (pigment(tint + 0.19 * r) + vec3f(0.35)) * (core + 0.51 * flare) * (0.32 + 2.48 * pulse) * q * q;
    }
    return result;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var vista: vec2f = p;
    var windowUV: vec2f = p;

    // Turbulent flame tongues and diffraction on the moving corona.
    var drift: vec2f = vec2f(0.42 * cos(2.0 * t), 0.058 * sin(3.0 * t));
    p -= drift;
    var sun: f32 = length(p);
    var wind: f32 = atan2(p.y, p.x + 0.000001);
    var flare: f32 = ridge(cos(4.0 * t));
    var fire: f32 = 0.125 * sin(7.0 * wind + 3.4 * sun - 4.0 * t) + 0.061 * sin(11.0 * wind - 7.0 * sun + 3.0 * t);
    var corona: f32 = sun - 0.78 - fire - 0.116 * sin(4.0 * t);
    var rays: f32 = ridge(cos(19.0 * wind + 6.0 * fire + 3.0 * t));
    var limb: f32 = 0.158 + 0.055 * flare + 0.017 * sin(7.0 * wind + 4.0 * t);
    var solar: f32 = 1.0 - smoothstep(limb - 0.021, limb + 0.018, sun);
    col = pigment(-0.27) * (0.093 + 0.21 * bell(3.0 * corona));
    col += pigment(-0.038) * (0.19 + 0.66 * rays) * bell(2.4 * corona);
    col += pigment(0.069) * (1.21 + 0.72 * glow) * bell(5.0 * sun) + vec3f(1.91 * solar);
    col += enamel(sun - limb, 0.019, 0.049, 4.0 * t + 7.0 * p.x);
    col += pigment(0.106) * (0.084 + 0.87 * flare) * bell(28.0 * (p.y + 0.08 * p.x));
    // The sun is cradled in a rotating solar furnace.
    var day: vec3f = pigment(-0.071) * (0.59 + 0.67 * bell(1.1 * vista.y));
    var cloud: f32 = vaporAt(vec2f(1.88 * vista.x + cos(t), 7.0 * vista.y + sin(t)));
    day += pigment(0.064) * (0.68 + 1.06 * cloud) * bell(1.48 * length(vista - drift));
    day = district(day, vista + vec2f(0.0, 0.49), t, -0.023, 11.0, 0.89);
    day = cog(day, rot(p, -2.0 * t) * vec2f(0.93, 1.18), t, -0.047, 31.0);
    col = day + 0.64 * col;

    if (length(p) < 1.39) {
        // Resolve the projected tube once per pixel. Depth breaks ties at crossings.
        var aura: f32 = 0.0;
        var nearest: f32 = 1000.0;
        var radial: f32 = 10.0;
        var span: f32 = 1.0;
        var z: f32 = 0.0;
        var flow: f32 = 0.0;
        var local: vec2f = vec2f(0.0);
        var tangent: vec2f = vec2f(1.0, 0.0);
        var prev: vec3f = textureLoad(pathTex, vec2i(0, 0), 0).xyz;
        for (var i: i32 = 1; i <= 103; i++) {
            var u: f32 = f32(i) / 103.0;
            var next: vec3f = textureLoad(pathTex, vec2i(i, 0), 0).xyz;
            var axis: vec2f = next.xy - prev.xy;
            // Skip spans outside the support of the widest halo.
            var gapToBox: vec2f = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
            if (max(gapToBox.x, gapToBox.y) < 0.313) {
                var along: f32 = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                var samplePos: vec3f = mix(prev, next, along);
                var offset: vec2f = p - samplePos.xy;
                var d: f32 = length(offset);
                var f: f32 = (f32(i - 1) + along) / 103.0;
                var width: f32 = 1.53 * (0.032 + 0.018 * bass) * (1.0 + 0.49 * samplePos.z);
                var gap: f32 = d - width;
                var falloff: f32 = 1.0 / (1.0 + 75.0 * dot(offset, offset));
                aura += max(0.0, falloff * falloff - 0.0144) * length(axis);
                var score: f32 = gap - 0.071 * (1.0 - smoothstep(-0.014, 0.0, gap)) * max(0.0, 1.11 + samplePos.z);
                // Make a shared endpoint choose the same tangent on both backends.
                if (score + 0.000001 < nearest) {
                    nearest = score;
                    radial = d / width;
                    span = width;
                    z = samplePos.z;
                    flow = f;
                    local = offset / width;
                    tangent = axis;
                }
            }
            prev = next;
        }
        var pixel: f32 = 2.0 / (resolution.y * zoom);
        var aa: f32 = max(0.018, 0.68 * pixel / span);
        var cover: f32 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
        var front: f32 = sqrt(max(0.0, 1.0 - radial * radial));
        var key: f32 = max(0.0, 0.76 * front + dot(local, vec2f(-0.35 + 0.146 * sin(3.0 * t), 0.51)));
        var specular: f32 = ridge(min(1.0, key));
        var pulseLight: f32 = ridge(cos(TAU * flow * 7.0 + 4.0 * t));
        var tint: f32 = 0.039 * sin(TAU * flow + 2.0 * t) + 0.064 * z;
        var weight: f32 = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
        var grain: f32 = ridge(cos(TAU * flow * 14.0 + 8.0 * t + front));
        var edge: f32 = bell((radial - 0.9) / max(aa, 0.086));
        var tube: vec3f = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
        tube += pigment(tint + 0.083) * (0.47 + 1.4 * treble) * pulseLight;
        tube += vec3f(1.38 * specular * specular + 0.74 * pulseLight * front);
        tube += pigment(-0.089) * (0.62 + 1.66 * grain) * (0.35 + flare);
        tube += vec3f(0.94 * grain * front + 0.43 * pulseLight);
        var bank: f32 = dot(local, vec2f(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
        var polish: f32 = max(0.058, 0.74 * pixel / span);
        var ribbon: f32 = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
        var lip: f32 = bell((bank - 0.71) / (0.67 * polish));
        tube *= 0.33 + 0.36 * front + 0.16 * specular;
        tube += vec3f(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
        tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
        var sparks: f32 = ridge(cos(TAU * flow * 28.0 + 2.4 * bank + 5.0 * t));
        tube += pigment(0.028) * (0.35 + 1.85 * flare) * sparks;
        tube += vec3f(0.83 * sparks * front);
        tube *= 0.13 + 0.26 * grain + 0.4 * sparks;
        tube += pigment(-0.046) * 0.47 * lip;
        col = mix(col, weight * tube, cover);
        col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
        // The halo integrates over arc length, so it remains continuous across joints.
        col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;
        col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));
    }

    var root: f32 = vista.y + 0.86 - 0.29 * abs(vista.x) + 0.14 * sin(5.32 * vista.x - 0.68 * sin(t));
    var stone: f32 = densityAt(vec2f(6.0 * vista.x - sin(t), 19.0 * root));
    var beach: f32 = root + 0.23 * stone;
    var slag: vec3f = pigment(-0.127) * (0.047 + 0.21 * stone + 0.92 * bell(54.0 * beach));
    var lava: f32 = sin(13.61 * root + 17.1 * stone + sin(11.0 * vista.x - 2.0 * t));
    slag += pigment(-0.048) * (0.069 + 1.52 * ridge(cos(11.5 * vista.x + 3.0 * t))) * bell(5.0 * lava);
    col = mix(slag, col, smoothstep(-0.01, 0.008, beach));
    col += fragments(rot(vista, 3.41), t, 0.041) * (0.33 + 0.87 * stone);

    // Defocus increases as the nearest motes sweep across the focal plane.
    var flowUV: vec2f = windowUV + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
