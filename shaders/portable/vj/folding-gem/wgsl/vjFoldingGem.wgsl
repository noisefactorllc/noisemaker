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
    var q: vec3f = vec3f(rot(point.xy, t + mid * 0.67), point.z);
    q = vec3f(q.x, rot(q.yz, 0.73 * cos(3.0 * t) + 0.53));
    var a: vec3f = abs(q);
    if (a.y > a.x) { a = a.yxz; }
    if (a.z > a.y) { a = a.xzy; }
    if (a.y > a.x) { a = a.yxz; }
    var bloom: f32 = 0.5 + 0.5 * sin(4.0 * t);
    var v: vec3f = abs(a - vec3f(0.53 + 0.19 * bloom, 0.26 + 0.105 * sin(3.0 * t), 0.137 + 0.08 * cos(5.0 * t)));
    var petal: f32 = (v.x + v.y + v.z - 0.285 + 0.128 * bloom - 0.088 * bass) * 0.57735 - 0.029;
    var seed: f32 = (a.x + a.y + a.z - 0.44) * 0.57735 - 0.01;
    var d: f32 = min(petal, seed);
    var stripe: f32 = a.x - 2.0 * a.z + 0.43 * v.y;
    return vec2f(d, stripe);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
fn seedAt(id: vec2f) -> f32 {
    var x: u32 = u32(i32(id.x)) * 1597334677u + u32(i32(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

// Interlocking mineral spires with different facet normals on the lit and shadow sides.
fn crystalBed(behind: vec3f, uv: vec2f, t: f32, tint: f32, freq: f32, size: f32) -> vec3f {
    var result: vec3f = behind;
    for (var k: i32 = 0; k < 3; k++) {
        var layer: f32 = f32(k);
        var x: f32 = (uv.x + 0.092 * sin(t) * (1.0 + layer)) * freq + 3.71 * layer;
        var id: f32 = floor(x);
        var rnd: f32 = seedAt(vec2f(id, 9.0 + layer));
        var grade: f32 = seedAt(vec2f(id, 28.0 + layer));
        var height: f32 = size * (0.34 + 0.72 * rnd) * (0.29 + 0.87 * smoothstep(0.25, 1.38, abs(uv.x)));
        var v: f32 = (uv.y - 0.13 * layer + 0.12 * grade) / max(0.04, height);
        var u: f32 = fract(x) - 0.5 + (grade - 0.5) * 0.42 * clamp(v, 0.0, 1.0);
        var width: f32 = (0.19 + 0.08 * grade) * min(1.0 + 0.32 * v, 1.97 * (1.0 - v));
        var edge: f32 = max(abs(u) - width, -v - 0.14);
        var seam: f32 = u + 0.14 * width - 0.073 * sin(1.7 * layer);
        var ridgeLine: f32 = max(edge, min(abs(seam), abs(v * 0.39 + u * 0.41 - 0.19)) - 0.008);
        var aa: f32 = max(0.008, 1.17 * freq / (resolution.y * zoom));
        var front: f32 = smoothstep(-aa, aa, seam);
        var inside: f32 = 1.0 - smoothstep(-aa, aa, edge);
        var reflection: f32 = ridge(cos(3.41 * x + 4.0 * v + 2.0 * t + 4.36 * rnd));
        var gem: vec3f = pigment(tint + 0.18 * rnd - 0.17 * front) * (0.044 + 0.17 * reflection + 0.31 * front * grade);
        var rim: f32 = bell(edge / aa) + 0.59 * bell(ridgeLine / aa);
        var glints: f32 = bell(21.0 * length(vec2f(u, v - 1.0)));
        result = mix(result, gem * (1.0 - 0.21 * layer), inside);
        result += (pigment(tint + 0.28 * rnd) + vec3f(0.23)) * (rim * (0.21 + 1.41 * reflection) + glints * (1.3 + 2.1 * glow));
    }
    return result;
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

    var drift: vec2f = vec2f(0.29 * sin(2.0 * t), 0.044 * cos(4.0 * t));
    p -= drift;
    var lens: f32 = 2.62 + 0.18 * cos(3.0 * t);
    var ray: vec3f = normalize(vec3f(p, -lens));
    var origin: vec3f = vec3f(0.0, 0.0, 3.55);
    var reach: f32 = 1.49;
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
    // Refractions in a second layer of turning facets.
    var wall: vec2f = abs(rot(p + 0.62 * drift, -0.29 * sin(3.0 * t) + 0.49));
    var facet: vec2f = abs(wall - vec2f(1.0 + 0.18 * sin(2.0 * t), 0.48));
    var prism: f32 = max(facet.x, facet.y) + 0.24 * abs(facet.x - facet.y);
    var band: f32 = cell(2.61 * prism - 3.0 * t / TAU);
    var flash: f32 = ridge(cos(3.8 * prism + 4.0 * t));
    col = pigment(0.52 + 0.18 * prism) * (0.086 + 0.34 * flash + 0.15 * cos(TAU * band));
    col += pigment(-0.083) * (0.067 + 0.66 * flash) * bell(11.0 * band);
    col += pigment(0.095) * 0.78 * bell(4.1 * length(p));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    var glacier: vec2f = vista + vec2f(0.113 * sin(t), 0.52);
    var refraction: f32 = sin(9.2 * glacier.x + t) + 0.49 * sin(37.5 * glacier.x + 2.0 * t);
    col = 0.23 * col + pigment(0.64) * (0.28 + 0.11 * refraction) * bell(1.5 * (glacier.y - 0.59));
    col += pigment(0.42) * bell(2.6 * length(glacier - vec2f(0.76, 0.55)));
    col = crystalBed(col, glacier, t, 0.64, 5.8, 1.43);
    col = tessellate(col, glacier, t, 0.43, 0.76);
    col += fragments(vista, t, 0.42);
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
        var s: f32 = v.y + v.x * 0.36;
        var contact: f32 = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        var diffuse: f32 = clamp(dot(n, key), 0.0, 1.0);
        var sheen: f32 = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        var specular: f32 = ridge(max(dot(v, key), 0.0));
        var cut: f32 = cell(1.8 * hit.y - 3.0 * t / TAU);
        var line: f32 = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        var shade: f32 = smoothstep(-0.97, 0.64, pos.z);
        var tint: f32 = 0.075 * s + 0.127 * n.y - 0.17 * abs(n.x) + 0.083 * sin(4.0 * t);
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
        col *= 0.310 + 0.22 * diffuse;
        col += 1.530 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        var chroma: f32 = bell(27.0 * cell(2.92 * hit.y + 0.088 * s));
        var seed: f32 = 1.0 - smoothstep(0.33, 0.5, radius);
        col += pigment(0.5) * (1.77 * chroma + 1.85 * seed);
        col += vec3f(1.19 * chroma * diffuse + 2.3 * seed * specular);
        // Bent rays expose a second set of inclusions under the facets.
        var inside: vec3f = refract(ray, n, 0.629);
        var back: vec3f = abs(pos + inside * (0.157 + 0.161 * rim));
        var seam: f32 = min(abs(back.x - back.y), min(abs(back.y - back.z), abs(back.x - back.z)));
        var planes: f32 = bell(seam / (0.008 + 1.4 * pixel));
        var fault: f32 = cell((back.x + back.y - back.z) * 4.51);
        var glacial: f32 = bell(fault / (0.04 + 6.0 * pixel));
        var prismLight: f32 = ridge(cos(6.4 * hit.y + 3.0 * t));
        col *= 0.52 + 0.42 * diffuse;
        col += pigment(0.473) * (2.79 * planes + 0.42 * glacial) * (0.45 + prismLight);
        col += vec3f(0.46 * planes + 0.87 * glacial * stripFlash + 2.3 * specular * specular);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.47 + 0.35 * diffuse;
        col += pigment(0.62) * (0.13 + 0.92 * rim) * bell(23.0 * (abs(n.y) - 0.47));
        col = mix(haze, col * 0.72, coverage);
    }

    col = crystalBed(col, vec2f(vista.x, -vista.y + 1.16), -t, 0.68, 2.76, 0.61);
    col = crystalBed(col, vista + vec2f(0.0, 1.14), t, 0.51, 3.23, 0.87);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
