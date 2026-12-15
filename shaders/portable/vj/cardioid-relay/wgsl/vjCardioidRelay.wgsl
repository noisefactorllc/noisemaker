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

// Intersect three rows of box towers. Each street has its own facade depth.
fn district(sky: vec3f, view: vec2f, t: f32, tint: f32, columns: f32, size: f32) -> vec3f {
    var scene: vec3f = sky;
    var truck: f32 = 0.187 * sin(t) + 0.041 * cos(2.0 * t);
    for (var k: i32 = 0; k < 3; k++) {
        var row: f32 = f32(k);
        var depth: f32 = 1.0 - 0.269 * row;
        var scale: f32 = columns * depth / (1.0 + row * 0.37);
        var longitude: f32 = (view.x * depth + truck) * scale + 17.2 * row;
        var id: f32 = floor(longitude);
        var u: f32 = longitude - id - 0.5;
        var r: f32 = seedAt(vec2f(id, row + 37.0));
        var q: f32 = seedAt(vec2f(id, row + 65.0));
        var h: f32 = size * (0.13 + r * r) * (0.45 + 0.77 * smoothstep(0.55, 1.5, abs((id + 0.5 - 17.2 * row) / scale)));
        var slope: f32 = view.x * 0.76;
        var side: f32 = 0.254 + 0.076 * q;
        var reach: f32 = (0.088 + 0.051 * q) / (1.0 + abs(slope));
        var depthIn: f32 = clamp((abs(u) - side) / max(0.003, -slope * sign(u)), 0.0, reach);
        var hitX: f32 = u + slope * depthIn;
        var hitY: f32 = (view.y + 0.481) * (depth + 0.76 * depthIn / scale) - 0.481 + 0.04 * q;
        var edge: f32 = max(hitY - h, (abs(hitX) - side) / scale);
        var roof: f32 = max(hitY - h - 0.046 - 0.034 * q, (abs(hitX) - side * 0.61) / scale);
        var mast: f32 = max(hitY - h - 0.131 * r, (abs(hitX + 0.047) - 0.039) / scale);
        var wall: f32 = min(edge, min(roof, mast));
        var facing: f32 = step(side, abs(u)) * step(0.0, -u * slope);
        var faceU: f32 = mix(hitX, depthIn * 2.9, facing);
        var cells: vec2f = vec2f(faceU * 5.6 + id * 7.0, hitY * 26.0);
        var slots: vec2f = abs(fract(cells) - vec2f(0.5));
        var lit: f32 = smoothstep(0.43, 0.88, seedAt(floor(cells))) * (1.0 - smoothstep(0.171, 0.44, max(slots.x, slots.y)));
        var normal: vec3f = vec3f(sign(u) * facing, 0.0, facing - 1.0);
        var rake: f32 = max(0.0, dot(normal, normalize(vec3f(0.81, 0.261, -0.27))));
        var stone: vec3f = pigment(tint - 0.11) * (0.061 + 0.56 * rake * q + 0.13 * bell(11.0 * (abs(hitX) - side))) * (1.0 - 0.27 * row);
        stone += pigment(tint + 0.096) * (0.39 + 0.81 * r) * lit;
        var cover: f32 = 1.0 - smoothstep(-0.0027, 0.0027, wall);
        var flank: f32 = smoothstep(0.0, 0.026, reach - depthIn) * step(0.0, -u * slope);
        cover = max(cover, flank * (1.0 - smoothstep(-0.0027, 0.0027, hitY - h)));
        scene = mix(scene, stone + sky * (0.32 - 0.134 * row), cover);
        scene += pigment(tint + 0.11) * bell(113.0 * (hitY - h)) * cover * (0.57 + treble);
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

// Broad foreground flowers sway on fine stems, with a smaller row behind.
fn lotus(sky: vec3f, uv: vec2f, t: f32, tint: f32, count: f32) -> vec3f {
    var result: vec3f = sky;
    for (var k: i32 = 0; k < 2; k++) {
        var row: f32 = f32(k);
        var z: f32 = 1.0 - row * 0.43;
        var grid: f32 = (uv.x * z + 0.091 * sin(t)) * count;
        var seed: f32 = seedAt(vec2f(floor(grid), 3.0 + row));
        var height: f32 = (0.162 + 0.416 * seed) * smoothstep(0.24, 1.47, abs((floor(grid) + 0.5) / (count * z))) + 0.044;
        var y: f32 = uv.y + 0.29 * row - height;
        var sway: f32 = 0.124 * sin(1.3 * y + 5.1 * seed + 2.0 * t);
        var x: f32 = fract(grid) - 0.5 - sway;
        var stem: f32 = max(abs(x) - 0.021, y);
        var roll: f32 = sqrt(max(0.0, 1.0 - x * x * 2230.0));
        result = mix(result, pigment(tint - 0.28) * (0.071 + 0.43 * roll), 1.0 - smoothstep(-0.011, 0.014, stem));
        var v: vec2f = vec2f(x, y * count * z);
        var cup: f32 = 0.54 + 0.22 * sin(3.0 * t + seed * TAU);
        var petal: vec2f = vec2f(v.x, v.y / cup);
        var a: f32 = atan2(petal.y, petal.x + 0.00001);
        var axis: f32 = floor(5.0 * a / TAU + 0.5) * TAU / 5.0;
        var st: vec2f = (rot(petal, -axis) - vec2f(0.114, 0.0)) * vec2f(7.13, 13.0);
        var d: f32 = length(st);
        var bulge: f32 = sqrt(max(0.0, 1.0 - d * d));
        var n: vec3f = vec3f(rot(st, axis), bulge);
        var lit: f32 = max(0.0, dot(n, vec3f(0.57, 0.51, 0.64)));
        var flower: vec3f = pigment(tint + 0.12 * seed) * (0.23 + 0.66 * lit + 1.137 * ridge(lit));
        result = mix(result, flower, 1.0 - smoothstep(0.847, 1.126, d));
        result += (vec3f(0.431) + pigment(tint + 0.121)) * (1.7 + treble) * bell(21.0 * length(v));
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
    windowUV.x = windowUV.x * 1.07;

    p = rot(p, 0.096 * sin(3.0 * t));
    var beat: f32 = ridge(cos(6.0 * t)) + 0.41 * ridge(cos(6.0 * t - 1.36));
    var phaseX: f32 = 4.3 * p.x - 5.0 * t;
    var ecg: f32 = p.y - 0.47 * ridge(cos(phaseX)) * sin(4.0 * phaseX);
    var drum: f32 = length(p * vec2f(0.67, 1.0));
    var echo: f32 = ridge(cos(14.0 * drum - 6.0 * t));
    col = pigment(0.78 + 0.086 * p.x) * (0.082 + 0.28 * echo) * bell(drum);
    col += pigment(0.041) * bell(2.54 * drum) * (0.35 + 0.77 * beat);
    col += pigment(0.18) * (0.18 + 0.41 * beat) * bell(21.0 * ecg);
    col += vec3f(0.27 * echo * bell(36.0 * ecg));
    // Lanterns mark a river crossing between two small cities.
    var town: vec2f = vista + vec2f(0.0, 0.27);
    var festival: f32 = 0.5 + 0.5 * cos(5.0 * vista.x - 3.0 * t);
    var river: vec3f = pigment(0.071) * (0.18 + 0.86 * bell(3.4 * town.y));
    river += pigment(-0.19) * (0.11 + 0.39 * festival) * bell(1.42 * vista.y);
    river = district(river, town, t, 0.098, 26.0, 0.57);
    river = inlet(river, vista + vec2f(0.0, 0.31), t, 0.133, 0.43 * sin(3.0 * t));
    col = 0.55 * col + river;
    var lamps: vec2f = vista * vec2f(4.0, 2.27) + vec2f(0.38 * cos(t), -2.0 * t / TAU);
    var bulb: vec2f = fract(lamps) - vec2f(0.5);
    var lit: f32 = seedAt(vec2f(floor(lamps.x), floor(2.0 * fract(0.5 * lamps.y))));
    bulb.x += 0.112 * cos(lit * 6.28 + t);
    bulb.y += 0.072 * sin(5.8 * lit + 2.0 * t);
    var orb: vec2f = bulb * vec2f(1.0, 0.91);
    var paper: f32 = length(orb);
    var litFace: f32 = sqrt(max(0.0, 1.0 - paper * paper * 109.0));
    col += pigment(0.196) * (0.76 + 2.07 * lit) * (bell(11.0 * paper) + litFace * (0.51 + 0.37 * sin(58.0 * orb.y))) * (1.0 - smoothstep(0.11, 0.31, paper)) * smoothstep(0.17, 0.56, vista.y) * smoothstep(0.46, 0.89, lit);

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
        for (var i: i32 = 1; i <= 48; i++) {
            var u: f32 = f32(i) / 48.0;
            var next: vec3f = textureLoad(pathTex, vec2i(i, j), 0).xyz;
            var axis: vec2f = next.xy - prev.xy;
            // Skip spans outside the support of the widest halo.
            var gapToBox: vec2f = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
            if (max(gapToBox.x, gapToBox.y) < 0.313) {
                var along: f32 = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                var samplePos: vec3f = mix(prev, next, along);
                var offset: vec2f = p - samplePos.xy;
                var d: f32 = length(offset);
                var f: f32 = (f32(i - 1) + along) / 48.0;
                var width: f32 = 1.26 * (0.056 + 0.015 * bass) * (1.0 + 0.31 * samplePos.z);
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
    var pulseLight: f32 = ridge(cos(TAU * flow * 2.0 - 6.0 * t + 0.5 * TAU * strand));
    var tint: f32 = strand * 0.247 + 0.069 * sin(TAU * flow + 2.0 * t) - 0.091;
    var weight: f32 = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
    var grain: f32 = bell(6.0 * (radial - 0.46));
    var edge: f32 = bell((radial - 0.9) / max(aa, 0.086));
    var tube: vec3f = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
    tube += pigment(tint + 0.151) * (0.47 + 1.4 * treble) * pulseLight;
    tube += vec3f(1.38 * specular * specular + 0.74 * pulseLight * front);
    tube += pigment(tint + 0.11) * (0.36 + beat) * grain;
    tube += vec3f(0.65 * pulseLight * grain + 0.42 * beat * front);
    var bank: f32 = dot(local, vec2f(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
    var polish: f32 = max(0.058, 0.74 * pixel / span);
    var ribbon: f32 = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
    var lip: f32 = bell((bank - 0.71) / (0.67 * polish));
    tube *= 0.33 + 0.36 * front + 0.16 * specular;
    tube += vec3f(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
    tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
    var stitch: f32 = sin(TAU * flow * 27.0 + 2.43 * abs(bank));
    var weave: f32 = bell(stitch / (0.22 + polish));
    tube += pigment(tint + 0.17) * weave * (0.16 + beat);
    tube += vec3f(0.74 * beat * lip + 0.59 * pulseLight * ribbon);
    tube *= 0.37 + 0.51 * grain + 0.18 * weave;
    tube += pigment(0.23) * 1.47 * ribbon * beat;
    col = mix(col, weight * tube, cover);
    col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
    // The halo integrates over arc length, so it remains continuous across joints.
    col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;
    col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));

    col = lotus(col, vista + vec2f(0.0, 0.97), t, 0.009, 4.9);

    // Defocus increases as the nearest motes sweep across the focal plane.
    var flowUV: vec2f = windowUV + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
