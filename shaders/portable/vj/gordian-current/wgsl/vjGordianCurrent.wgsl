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

// Integer cell IDs keep the same lights in view when the camera reverses.
fn seedAt(id: vec2f) -> f32 {
    var x: u32 = u32(i32(id.x)) * 1597334677u + u32(i32(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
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

// Foreshortened ripples interrupt the pillars of light at the waterline.
fn inlet(sky: vec3f, view: vec2f, t: f32, tint: f32, lamp: f32) -> vec3f {
    var sea: f32 = max(0.0, -view.y);
    var z: f32 = 1.0 / (0.09 + sea);
    var p: vec2f = vec2f(view.x * z, z);
    var swell: f32 = sin(3.6 * p.x - 3.0 * t + 4.72 * z) + 0.39 * sin(9.41 * p.x + 7.0 * t);
    var chop: f32 = sin(24.0 * z + 2.3 * swell + 5.0 * t) + 0.58 * sin(33.2 * z + 4.0 * p.x - 4.0 * t);
    var x: f32 = view.x - 0.088 * swell - 0.041 * chop;
    var caustic: f32 = ridge(clamp(0.7 * chop, 0.0, 1.0));
    var lampPath: f32 = bell((x - lamp) * (4.27 + 0.51 * z));
    var bounce: f32 = bell(2.36 * (x + 0.18 * sin(2.0 * t)));
    var foil: f32 = bell(5.64 * (chop - 0.39)) * smoothstep(0.02, 0.18, sea);
    var surface: vec3f = pigment(tint - 0.16) * (0.045 + 0.126 * caustic + 0.17 * bounce);
    surface += pigment(tint) * (0.09 + 1.62 * lampPath + 0.87 * bounce) * (0.14 + foil + 1.14 * caustic);
    surface += vec3f(0.67 * lampPath * caustic);
    return mix(sky, surface, smoothstep(0.0, 0.077, sea)) + pigment(tint) * 0.31 * bell(26.0 * view.y);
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

    var drift: vec2f = vec2f(0.291 * cos(2.0 * t), 0.041 * sin(3.0 * t));
    p = (p - drift) * (1.049 + 0.084 * bass + 0.024 * cos(3.0 * t));
    var whirl: vec2f = p + 0.5 * drift;
    var r: f32 = length(whirl);
    var curl: vec2f = rot(whirl, 2.41 * r - 2.0 * t);
    var petal: f32 = curl.x * (curl.x * curl.x - 3.0 * curl.y * curl.y) / max(0.032, r * r * r);
    var spiral: f32 = r + 0.18 * petal;
    var echo: f32 = ridge(cos(15.0 * spiral - 6.0 * t));
    var current: f32 = bell(4.3 * (spiral - 0.95));
    col = pigment(0.64 + 0.09 * petal) * (0.084 + 0.32 * current + 0.19 * echo);
    col += pigment(0.07) * (0.13 + 0.59 * echo) * current;
    col += pigment(0.12) * (0.38 + 0.17 * glow) * bell(3.74 * r);
    // A suspended braid feeds a foundry on the water.
    var smog: f32 = sin(11.3 * vista.y + 0.58 * sin(5.9 * vista.x + t) + 2.0 * t);
    var furnace: vec2f = vista - vec2f(0.71 + 0.16 * sin(t), 0.29);
    var arc: f32 = length(furnace);
    var copper: vec3f = pigment(0.052) + vec3f(0.25, 0.094, 0.024);
    col = 0.21 * col + copper * (0.42 + 0.19 * smog) * bell(2.3 * vista.y);
    col += copper * (3.08 * (1.0 - smoothstep(0.183, 0.194, arc)) + 1.88 * bell(2.8 * arc));
    col = district(col, vista + vec2f(0.0, 0.34), t, 0.017, 17.0, 0.95);
    col = cog(col, (vista - 0.51 * drift) * vec2f(0.92, 1.16), t, 0.012, 27.0);
    col = inlet(col, vista + vec2f(0.0, 0.61), t, 0.047, 0.71);

    if (length(p) < 1.52) {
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
        for (var i: i32 = 1; i <= 84; i++) {
            var next: vec3f = textureLoad(pathTex, vec2i(i, 0), 0).xyz;
            var axis: vec2f = next.xy - prev.xy;
            // Skip spans outside the support of the widest halo.
            var gapToBox: vec2f = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
            if (max(gapToBox.x, gapToBox.y) < 0.313) {
                var along: f32 = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                var samplePos: vec3f = mix(prev, next, along);
                var offset: vec2f = p - samplePos.xy;
                var d: f32 = length(offset);
                var f: f32 = (f32(i - 1) + along) / 84.0;
                var width: f32 = 1.55 * (0.06 + 0.018 * bass) * (1.0 + 0.42 * samplePos.z);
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
        var pulseLight: f32 = ridge(cos(TAU * flow * 7.0 - 8.0 * t));
        var tint: f32 = 0.146 * sin(TAU * flow + 3.0 * t) + 0.086 * z;
        var weight: f32 = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
        var grain: f32 = ridge(cos(TAU * flow * 21.0 - 3.0 * t + 2.0 * front));
        var edge: f32 = bell((radial - 0.9) / max(aa, 0.086));
        var tube: vec3f = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
        tube += pigment(tint + 0.176) * (0.47 + 1.4 * treble) * pulseLight;
        tube += vec3f(1.38 * specular * specular + 0.74 * pulseLight * front);
        tube += pigment(0.57) * (0.34 + 1.76 * grain) * (0.32 + front);
        tube += vec3f(0.87 * grain * pulseLight);
        var bank: f32 = dot(local, vec2f(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
        var polish: f32 = max(0.058, 0.74 * pixel / span);
        var ribbon: f32 = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
        var lip: f32 = bell((bank - 0.71) / (0.67 * polish));
        tube *= 0.33 + 0.36 * front + 0.16 * specular;
        tube += vec3f(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
        tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
        var clasp: f32 = bell(sin(TAU * flow * 9.0 - 4.0 * t) / (0.16 + polish));
        var diamond: f32 = bell((abs(bank) + 0.57 * abs(cos(TAU * flow * 18.0 - 8.0 * t)) - 0.61) / polish);
        tube += pigment(0.53) * (0.43 + 1.41 * pulseLight) * diamond;
        tube += vec3f(0.71 * clasp * front);
        var armour: f32 = smoothstep(0.12, 0.31, abs(sin(18.0 * TAU * flow)));
        tube *= 0.094 + 0.29 * armour + 0.27 * diamond;
        tube += copper * (0.43 * diamond + 0.64 * clasp + 0.93 * lip * armour);
        col = mix(col, weight * tube, cover);
        col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
        // The halo integrates over arc length, so it remains continuous across joints.
        col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;
        col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));
    }

    col += fragments(rot(vista, 2.86), t, 0.058) * (0.16 + 0.63 * smoothstep(0.5, 1.43, length(vista)));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
