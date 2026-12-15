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

// Return the conservative step and the surface coordinate used by the moving inlay.
fn field(point: vec3f, t: f32) -> vec2f {
    var q: vec3f = vec3f(rot(point.xy, mid * 1.02 + 0.54 * cos(3.0 * t) + 0.13), point.z);
    q = vec3f(q.x, rot(q.yz, 0.74 * cos(2.0 * t) + 0.18));
    var flex: f32 = q.y * 5.0 - 4.0 * t;
    var sweep: f32 = 0.176 + 0.114 * sin(3.0 * t);
    var platter: vec2f = q.xz - sweep * vec2f(cos(flex), 0.61 * sin(flex));
    var shelf: f32 = cell(q.y * 7.0) / 7.0;
    var disc: f32 = length(vec3f(platter, q.y)) - 0.85;
    var d: f32 = max(disc * 0.56, abs(shelf) - 0.012 - 0.018 * bass) - 0.014;
    var stripe: f32 = q.y + length(platter) + 0.045 * sin(5.0 * angleOf(platter) - 4.0 * t);
    return vec2f(d, stripe);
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

// Repeated stone bays, lit keystones and the narrow windows above the arches.
fn arcade(sky: vec3f, uv: vec2f, t: f32, tint: f32, density: f32) -> vec3f {
    var x: f32 = uv.x * density;
    var u: f32 = abs(fract(x) - 0.5);
    var y: f32 = uv.y * density;
    var key: f32 = seedAt(vec2f(floor(x), 37.0));
    var vault: f32 = length(vec2f(u, max(0.0, y - 0.49))) - 0.381;
    var door: f32 = min(vault, y + 0.083);
    var cap: f32 = 0.98 + 0.091 * (1.0 - smoothstep(0.21, 0.46, u)) + 0.052 * key;
    var top: f32 = max(y - cap, -door);
    var base: f32 = top;
    var angle: f32 = atan2(y - 0.49, u + 0.000001);
    var rib: f32 = bell(7.0 * sin(13.0 * angle)) * smoothstep(0.48, 0.61, y);
    var pillar: f32 = bell(69.0 * (u - 0.421)) + 0.67 * bell(121.0 * (u - 0.481));
    var lamp: f32 = bell(23.0 * length(vec2f(u, y - 0.942)));
    var light: f32 = 0.18 + 0.85 * ridge(cos(2.0 * t + 6.3 * key));
    var edge: f32 = bell(92.0 * vault) + bell(79.0 * (vault - 0.071));
    var brick: vec3f = pigment(tint - 0.122 + 0.09 * key) * (0.057 + 0.17 * rib + 0.26 * pillar);
    var mask: f32 = 1.0 - smoothstep(-0.005, 0.005, base);
    var col: vec3f = mix(sky, brick + sky * 0.07, mask);
    col += pigment(tint) * (light * edge * 0.72 + 0.35 * pillar) * smoothstep(-0.09, 0.03, y) * (1.0 - smoothstep(1.01, 1.04, y));
    return col + (pigment(tint + 0.12) + vec3f(0.36)) * (3.2 * light * lamp + 0.32 * bell(79.0 * (y - cap)));
}

// Fractures in the obsidian pavement catch glancing light from above.
fn tessellate(sky: vec3f, uv: vec2f, t: f32, tint: f32, lamp: f32) -> vec3f {
    var z: f32 = 1.0 / (max(-uv.y, 0.0) + 0.17);
    var p: vec2f = vec2f(uv.x * z + 0.61 * sin(t), 1.52 * z + 0.45 * cos(2.0 * t));
    var id: vec2f = floor(p);
    var v: f32 = seedAt(id);
    var gap: vec2f = fract(p) - vec2f(0.5);
    var cut: f32 = abs(gap.y - (v * 1.36 - 0.68) * gap.x - 0.17 * v);
    var d: f32 = min(0.5 - max(abs(gap.x), abs(gap.y)), cut);
    var aa: f32 = max(0.013, 1.32 * z * z / (resolution.y * zoom));
    var groove: f32 = bell(d / aa) * min(1.0, 0.037 / aa);
    var spec: f32 = bell(4.3 * (uv.x - lamp + 0.28 * (v - 0.5)));
    var wave: f32 = ridge(cos(3.56 * length(p) - 5.0 * t));
    var shine: f32 = 0.04 + 0.47 * spec + 0.37 * wave;
    var glass: vec3f = pigment(tint - 0.162 + 0.12 * v) * (0.035 + 0.4 * spec + 0.18 * v * v);
    glass += pigment(tint) * (0.28 + 2.01 * shine) * groove;
    glass += (vec3f(0.18) + pigment(tint + 0.09)) * shine * bell(47.0 * (d - 0.056));
    return mix(sky, glass, smoothstep(0.0, 0.127, -uv.y));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var vista: vec2f = p;
    var windowUV: vec2f = p;
    windowUV.x = windowUV.x * -1.14;

    var drift: vec2f = vec2f(0.42 * sin(2.0 * t), 0.036 * cos(3.0 * t));
    p -= drift;
    var lens: f32 = 2.94 + 0.19 * sin(4.0 * t);
    var ray: vec3f = normalize(vec3f(p, -lens));
    var origin: vec3f = vec3f(0.0, 0.0, 3.55);
    var reach: f32 = 1.43;
    var aim: f32 = -dot(origin, ray);
    var entry: f32 = reach * reach - dot(origin, origin) + aim * aim;
    var travel: f32 = aim - sqrt(max(0.0, entry));
    var cone: f32 = 1.0 / (lens * zoom * resolution.y);
    var closest: f32 = 1.0;
    var pos: vec3f = origin;
    var hit: vec2f = vec2f(1.0);
    for (var i: i32 = 0; i < 66; i++) {
        if (entry < 0.0) { break; }
        pos = origin + travel * ray;
        hit = field(pos, t);
        closest = min(closest, hit.x);
        if (hit.x < max(0.00045, 0.56 * cone * travel) || travel > 5.5) { break; }
        travel += hit.x * 0.74;
    }
    var pixel: f32 = max(0.0005, cone * travel);
    var radius: f32 = length(pos);
    var coverage: f32 = 1.0 - smoothstep(0.34, 1.55, closest / pixel);
    // Lit pleats bend in the opposite direction to the vinyl.
    var velvet: vec2f = p + 0.63 * drift;
    var foldLine: f32 = 3.1 * velvet.x + 0.32 * sin(2.6 * velvet.y + 3.0 * t) + 2.0 * t / TAU;
    var edge: f32 = cell(foldLine);
    var curtain: f32 = 0.22 + 0.38 * cos(TAU * edge) + 0.63 * bell(6.4 * edge);
    var spill: f32 = 0.28 + 0.72 * ridge(cos(2.8 * velvet.x + 1.2 * velvet.y - 2.0 * t));
    col = pigment(-0.24 + 0.08 * velvet.y) * (0.088 + 0.36 * curtain * spill);
    col += pigment(0.15) * (0.09 + 0.74 * spill) * bell(16.0 * (edge + 0.19));
    col += pigment(0.045) * 0.29 * bell(3.5 * velvet.y);
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    // The suspended discs and the rotating dance floor share the same spotlights.
    var room: vec2f = vista + vec2f(0.1 * sin(2.0 * t), 0.56);
    var shafts: f32 = abs(room.x - (0.86 + 0.39 * sin(3.0 * t)) * (room.y - 0.43));
    var fan: f32 = bell(6.9 * shafts);
    var chandelier: f32 = length(vec2f(room.x, 2.71 * (room.y - 1.462)));
    var stage: vec3f = pigment(-0.19) * (0.13 + 0.48 * fan + 0.213 * curtain);
    stage = arcade(stage, vec2f(room.x, room.y * 0.72), t, 0.089, 0.846);
    stage += pigment(0.174) * 1.27 * bell(39.0 * (chandelier - 0.92));
    col = tessellate(stage, vista + vec2f(0.0, 0.43), t, -0.126, drift.x) + col * 0.36;
    var haze: vec3f = col;
    if (coverage > 0.0 && hit.x < 2.0 * pixel) {
        // Resolve the front surface before shading the bevel.
        pos += 0.55 * hit.x * ray;
        hit = field(pos, t);
        var e: vec2f = vec2f(1.0, -1.0) * clamp(1.44 * pixel, 0.0021, 0.012);
        var grad: vec3f = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        var n: vec3f = grad / max(length(grad), 0.000001);
        var v: vec3f = reflect(ray, n);
        var rim: f32 = 1.0 - clamp(dot(-ray, n), 0.0, 1.0);
        var s: f32 = v.y - v.z * 0.77;
        var contact: f32 = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        var diffuse: f32 = clamp(dot(n, key), 0.0, 1.0);
        var sheen: f32 = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        var specular: f32 = ridge(max(dot(v, key), 0.0));
        var cut: f32 = cell(2.4 * hit.y + 4.0 * t / TAU);
        var line: f32 = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        var shade: f32 = smoothstep(-0.97, 0.64, pos.z);
        var tint: f32 = 0.114 * pos.y + 0.093 * sin(6.0 * hit.y + 3.0 * t) - 0.072 * s;
        col = pigment(tint) * (0.19 + 0.78 * diffuse + 1.74 * sheen);
        col += pigment(tint + 0.25 + 0.06 * s) * (1.91 * rim * rim + (1.58 + 1.39 * treble) * line);
        col += vec3f(1.86 * specular * specular + 0.48 * sheen * sheen + 0.26 * line * line);
        // Split the reflected light at grazing angles. Keep the recesses dark.
        var fresnel: f32 = 0.05 + 0.95 * rim * rim * rim * rim;
        var horizonLight: f32 = v.y + 0.13 * v.x + 0.18 * sin(2.0 * t) + 0.16 * pos.y;
        var aperture: f32 = 0.026 + 3.7 * pixel;
        var dispersion: vec3f = (vec3f(horizonLight) + vec3f(-0.022, 0.0, 0.031) * rim) / aperture;
        var skylight: vec3f = vec3f(1.0) / (vec3f(1.0) + dispersion * dispersion);
        var stripFlash: f32 = bell((v.x + 0.37 * v.z - 0.18) / aperture) * smoothstep(-0.39, 0.11, v.y);
        col *= 0.390 + 0.22 * diffuse;
        col += 1.220 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        var grooves: f32 = bell(8.0 * cell(15.0 * hit.y));
        var azimuth: f32 = angleOf(pos.xy);
        var glint: f32 = ridge(cos(3.0 * azimuth + 5.0 * t));
        col += pigment(0.14) * (0.6 + 1.61 * treble) * (0.28 + glint) * (0.41 + grooves);
        col += vec3f(0.62 * glint * grooves);
        // A second reflection sweeps through the concentric press marks.
        var stepLight: f32 = cell(7.8 * hit.y - 0.11 * s);
        var lacquer: f32 = bell((abs(stepLight) - 0.341) / (0.04 + 9.0 * pixel));
        var band: f32 = bell((v.z + 0.66 * v.y - 0.26 * sin(3.0 * t)) / aperture);
        col *= 0.46 + 0.54 * smoothstep(-0.41, 0.17, n.y);
        col += pigment(0.57) * lacquer * (0.12 + 1.26 * band);
        col += vec3f(0.5 * lacquer * glint + 1.13 * band * glint);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.52 + 0.44 * smoothstep(-0.34, 0.63, n.y);
        col += pigment(-0.119) * (0.66 + 1.73 * fan) * lacquer * (rim + 0.4);
        col = mix(haze, col * 0.72, coverage);
    }

    var disc: vec2f = vec2f(vista.x - drift.x, 6.87 * (vista.y + 0.887));
    var platter: f32 = length(disc);
    var rimTop: f32 = bell(47.0 * (platter - 0.887));
    var rimFoot: f32 = bell(52.0 * (length(disc + vec2f(0.0, 0.35)) - 0.887));
    var album: f32 = bell(9.4 * sin(35.7 * platter));
    var vinyl: vec3f = pigment(-0.243) * (0.087 + album * 0.33 + 0.85 * fan + 0.114 * cos(3.6 * disc.x - 2.0 * t));
    var distanceToDisc: f32 = min(platter, length(disc + vec2f(0.0, 0.31)));
    var visibility: f32 = 1.0 - smoothstep(-0.087, 0.19, disc.y);
    col = mix(col, vinyl, visibility * (1.0 - smoothstep(0.873, 0.907, distanceToDisc)));
    col += pigment(0.084) * (rimTop * (0.51 + 1.79 * fan) + 0.67 * rimFoot) * visibility;

    // Defocus increases as the nearest motes sweep across the focal plane.
    var flowUV: vec2f = windowUV + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
