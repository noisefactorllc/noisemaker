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

fn fold(v: vec2f, count: f32) -> vec2f {
    var a: f32 = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2f(cos(a), abs(sin(a)));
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
    var q: vec3f = vec3f(rot(point.xy, 2.0 * t + 0.83 * mid), point.z);
    q = vec3f(q.x, rot(q.yz, 0.27 + 0.89 * sin(3.0 * t)));
    var s: vec2f = fold(q.xy, 13.0);
    var spiral: f32 = dot(q.xy, vec2f(cos(5.0 * t), sin(5.0 * t)));
    var crest: f32 = 2.0 * spiral * spiral - dot(q.xy, q.xy);
    var globe: f32 = length(vec3f(s - vec2f(0.76 + 0.09 * crest, 0.0), q.z - 0.24 * spiral)) - 0.121 - 0.043 * bass - 0.068 * spiral;
    var tube: f32 = length(vec2f(length(q.xy) - 0.55 - 0.046 * sin(4.0 * t), q.z + 0.11 * crest)) - 0.048;
    var pearl: f32 = length(q) - 0.26 - 0.09 * bass - 0.056 * sin(5.0 * t);
    var d: f32 = min(globe * 0.86, min(tube, pearl));
    var stripe: f32 = q.z - 0.76 * q.y + 0.42 * q.x;
    return vec2f(d, stripe);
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

// Layered glass cells, each with a nucleus and a thin reflected membrane.
fn vesicles(sky: vec3f, uv: vec2f, t: f32, tint: f32) -> vec3f {
    var result: vec3f = sky;
    for (var j: i32 = 0; j < 3; j++) {
        var z: f32 = f32(j);
        var grid: vec2f = uv * (4.1 - 1.18 * z) + vec2f(0.43 * sin(t + z), -(3.0 - z) * t / TAU);
        var id: vec2f = vec2f(floor(grid.x), floor(fract(grid.y / (3.0 - z)) * (3.0 - z) + 0.0001));
        var angle: f32 = TAU * seedAt(id + vec2f(z, 4.0));
        var growth: f32 = seedAt(id + vec2f(z, 13.0));
        var drift: vec2f = vec2f(cos(t + angle), sin(2.0 * t + angle));
        var local: vec2f = fract(grid) - vec2f(0.5) + 0.127 * drift;
        var radius: f32 = 0.067 + 0.26 * growth * growth;
        var r: f32 = length(local) / radius;
        var body: f32 = sqrt(max(0.0, 1.0 - r * r));
        var edge: f32 = bell((r - 0.92) * 13.0);
        var fleck: f32 = bell(5.4 * length(local / radius - vec2f(0.31, 0.47)));
        var core: f32 = bell(6.7 * length(local / radius - 0.38 * drift));
        var spin: f32 = ridge(cos(angle + 2.0 * t));
        var transmission: f32 = 1.0 - 0.66 * body;
        var bead: vec3f = pigment(tint + 0.16 * growth) * (0.43 * edge + 1.87 * core) * (0.23 + spin);
        bead += vec3f(0.54 * fleck + 0.23 * edge * fleck);
        result = mix(result, transmission * result + bead, smoothstep(0.26, 0.69, growth) * (1.0 - smoothstep(1.0, 1.107, r)));
    }
    return result;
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

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var vista: vec2f = p;
    var windowUV: vec2f = p;

    var drift: vec2f = vec2f(0.47 * cos(t), 0.057 * sin(4.0 * t));
    p -= drift;
    var lens: f32 = 2.97 + 0.36 * sin(3.0 * t);
    var ray: vec3f = normalize(vec3f(p, -lens));
    var origin: vec3f = vec3f(0.0, 0.0, 3.55);
    var reach: f32 = 1.38;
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
    // The orbital wake unwinds into a spiral of amber beads.
    var wake: vec2f = p + drift * 0.49;
    var ring: f32 = length(wake);
    var turn: f32 = angleOf(wake);
    var spiral: f32 = cell(2.22 * ring - (3.0 * turn + 5.0 * t) / TAU);
    var beads: f32 = ridge(cos(27.0 * turn + 7.0 * t - 8.0 * ring));
    var trace: f32 = bell(8.5 * spiral) * (0.23 + 0.82 * beads);
    col = pigment(0.54 + 0.089 * cos(turn)) * (0.077 + 0.4 * bell(ring - 1.05)) * (0.36 + trace);
    col += pigment(0.12) * (0.1 + 0.68 * trace) * smoothstep(0.3, 0.91, ring) * bell(1.4 * (ring - 0.94));
    col += pigment(0.048) * (0.24 + 0.42 * glow) * bell(5.0 * (ring - 0.37));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    // The nacre chambers turn in an underwater colonnade.
    var beams: f32 = vaporAt(vec2f(3.1 * vista.x + 1.24 * vista.y + sin(t), 0.26 * vista.y + 0.74 * cos(t)));
    var shaftLight: f32 = smoothstep(-1.22, 1.52, vista.y);
    var grotto: vec3f = pigment(0.468) * (0.11 + 2.6 * beams * beams * shaftLight);
    grotto += pigment(0.347) * 0.38 * bell(2.4 * (vista.y + 0.41));
    grotto = arcade(grotto, vista * vec2f(0.73, 0.512) + vec2f(0.073 * cos(t), 0.369), t, 0.48, 1.038);
    col = vesicles(grotto, vista * 0.83, t, 0.091) + col * 0.41;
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
        var s: f32 = v.y + 0.67 * v.z;
        var contact: f32 = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        var diffuse: f32 = clamp(dot(n, key), 0.0, 1.0);
        var sheen: f32 = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        var specular: f32 = ridge(max(dot(v, key), 0.0));
        var cut: f32 = cell(3.4 * hit.y + 4.0 * t / TAU);
        var line: f32 = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        var shade: f32 = smoothstep(-0.97, 0.64, pos.z);
        var tint: f32 = 0.074 * hit.y + 0.032 * s + 0.34 * (1.0 - smoothstep(0.44, 0.52, radius));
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
        col *= 0.590 + 0.22 * diffuse;
        col += 0.820 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        var pearl: f32 = 1.0 - smoothstep(0.41, 0.5, radius);
        var iris: f32 = bell(16.0 * (length(pos.xy) - 0.16 - 0.04 * cos(5.0 * t)));
        col += pigment(0.47) * (2.53 * pearl * iris + 0.68 * rim);
        col += pigment(0.046) * 1.29 * ridge(cos(11.0 * hit.y + 5.0 * t)) * (0.46 + diffuse);
        // Layered nacre around the black iris.
        var inner: vec3f = refract(ray, n, 0.686);
        var depth: f32 = dot(inner, vec3f(0.57, 0.61, -0.31));
        var band: f32 = hit.y * 9.0 + 1.81 * depth + 0.124 * sin(23.0 * pos.x + 2.0 * t);
        var nacre: f32 = bell(cell(band) / (0.102 + 11.0 * pixel));
        var film: vec3f = vec3f(0.47) + 0.53 * cos(vec3f(14.0, 18.0, 22.0) * (0.11 + rim + 0.19 * depth));
        col += film * nacre * (0.45 + 1.69 * sheen);
        col *= 1.0 - 0.87 * pearl * (1.0 - smoothstep(0.062, 0.114, length(pos.xy))) * (1.0 - specular);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.48 + 0.21 * nacre + 0.41 * pearl;
        col += pigment(0.39) * beams * (0.49 + 1.31 * rim + 0.59 * iris);
        col = mix(haze, col * 0.72, coverage);
    }

    var reefLine: f32 = vista.y + 0.83 + 0.087 * sin(2.83 * vista.x + t) + 0.107 * sin(7.45 * vista.x - t);
    var kelp: f32 = 0.061 * sin(6.2 * vista.y + t + 4.7 * vista.x);
    var algae: f32 = vaporAt(vec2f(30.0 * vista.x + 22.0 * kelp, 3.3 * vista.y));
    var tips: f32 = reefLine - 0.51 * (algae - 0.43);
    var spray: f32 = densityAt(vec2f(85.0 * vista.x, 42.0 * tips));
    var tendril: f32 = abs(fract(24.0 * (vista.x + kelp)) - 0.5);
    var veins: f32 = bell(29.0 * tendril) * smoothstep(0.19, 0.74, spray);
    var coral: vec3f = pigment(0.287 + 0.29 * spray) * (0.042 + 0.37 * algae * algae + 0.93 * veins);
    col = mix(coral, col, smoothstep(-0.034, 0.007, tips));
    col += pigment(0.166) * (0.19 + 1.11 * veins) * bell(71.0 * tips);

    // Defocus increases as the nearest motes sweep across the focal plane.
    var flowUV: vec2f = windowUV + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
