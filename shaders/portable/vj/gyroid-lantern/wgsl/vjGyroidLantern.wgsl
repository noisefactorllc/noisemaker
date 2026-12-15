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
    var q: vec3f = vec3f(rot(point.xy, 2.0 * t + 0.73 * mid), point.z);
    q = vec3f(q.x, rot(q.yz, 0.84 * cos(3.0 * t) + 0.28));
    var w: vec3f = q * (5.05 + 0.81 * sin(4.0 * t)) + vec3f(t, -2.0 * t, 2.0 * t);
    var pore: f32 = dot(sin(w), cos(w.yzx));
    var d: f32 = max(length(q) - 0.89, (abs(pore) - 0.39 + 0.19 * bass + 0.086 * sin(5.0 * t)) / 11.6) - 0.012;
    var stripe: f32 = q.y + 0.33 * q.x + 0.19 * sin(w.z + w.y);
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

// Individual reed crowns pass the camera faster than the illuminated mist.
fn bank(uv: vec2f, t: f32, tint: f32) -> vec3f {
    var sway: f32 = 0.48 * sin(t + 0.00) + 0.22 * sin(2.0 * t);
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
        var age: f32 = seedAt(vec2f(floor(phaseX), f32(j)));
        var height: f32 = 0.12 + (0.42 + 0.46 * lift) * age * age;
        var v: f32 = clamp(h / height, 0.0, 1.0);
        var u: f32 = abs(fract(phaseX) - 0.5);
        var blade: f32 = u - 0.049 - (0.093 + 0.31 * age) * sin(3.14 * v);
        var ribs: f32 = ridge(cos(55.0 * h - 9.0 * u + 1.2 * sin(t + x)));
        var edge: f32 = max(blade, (h - height) * 2.2);
        var stem: vec3f = pigment(tint - 0.13 * z) * (0.14 * (1.0 - z) + 0.28 * ribs) * v;
        stem += pigment(tint + 0.18) * 0.53 * bell(15.0 * edge) * v;
        light = mix(light, stem, 1.0 - smoothstep(0.01, 0.055, edge));
        light += (pigment(tint + 0.39) + vec3f(0.12)) * age * age * 1.54 * bell(29.0 * length(vec2f(u, 3.0 * (h - height))));
    }
    return max(light, vec3f(0.0));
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

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var vista: vec2f = p;
    var windowUV: vec2f = p;
    windowUV.x = windowUV.x * 1.38;
    p *= 1.13;

    var drift: vec2f = vec2f(0.33 * sin(2.0 * t), 0.06 * sin(3.0 * t));
    p -= drift;
    var lens: f32 = 3.15 + 0.33 * sin(3.0 * t + 0.7);
    var ray: vec3f = normalize(vec3f(p, -lens));
    var origin: vec3f = vec3f(0.0, 0.0, 3.55);
    var reach: f32 = 1.24;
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
    // Wavering light through the membrane pools behind the openings.
    var deep: vec2f = p + 0.74 * drift;
    var beam: f32 = deep.x + 0.47 * deep.y + 0.28 * cos(2.0 * deep.y + 2.0 * t);
    var caustic: f32 = sin(6.0 * beam - 2.0 * t) + 0.42 * sin(12.0 * beam + deep.y + 3.0 * t);
    var water: f32 = bell(0.94 * deep.x) * smoothstep(-1.49, 1.35, deep.y);
    col = pigment(0.11 + 0.078 * deep.x) * (0.072 + water * (0.34 + 0.36 * ridge(0.69 * caustic)));
    col += pigment(-0.045) * (0.08 + 0.23 * glow) * water * bell(3.4 * caustic);
    var flare: f32 = length(p - vec2f(0.18 * cos(3.0 * t), 0.22 * sin(4.0 * t)));
    col += pigment(0.45) * (1.19 + 0.86 * glow) * bell(3.7 * flare) + vec3f(1.41 * bell(13.0 * flare));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    // A glowing membrane in the hollow beneath the reef.
    var reef: vec2f = vista + vec2f(0.14 * sin(t), 0.91);
    var cavity: vec2f = rot(vista, 0.14 * sin(t));
    var shaft: f32 = vaporAt(cavity * vec2f(3.94, 0.93) + vec2f(0.66 * cos(t), 0.56 * sin(t)));
    var shoal: f32 = smoothstep(-0.51, 1.12, cavity.y - 0.18 * cavity.x);
    var seaGlow: vec3f = pigment(0.011) * (0.14 + 1.77 * shaft * shaft) * shoal;
    seaGlow += pigment(0.18) * 0.48 * bell(2.1 * cavity.y);
    seaGlow = crystalBed(seaGlow, vec2f(reef.x, 1.956 - reef.y), t, -0.15, 5.1, 0.99);
    col = vesicles(seaGlow, vista, t, 0.22) + 0.63 * col;
    col += 0.37 * bank(windowUV, t, 0.06);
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
        var s: f32 = v.x + 0.4 * v.y;
        var contact: f32 = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        var diffuse: f32 = clamp(dot(n, key), 0.0, 1.0);
        var sheen: f32 = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        var specular: f32 = ridge(max(dot(v, key), 0.0));
        var cut: f32 = cell(hit.y * 1.8 - 4.0 * t / TAU);
        var line: f32 = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        var shade: f32 = smoothstep(-0.97, 0.64, pos.z);
        var tint: f32 = 0.084 * s + 0.071 * pos.y + 0.043 * sin(3.0 * t);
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
        col *= 0.460 + 0.22 * diffuse;
        col += 1.050 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        var lip: f32 = smoothstep(0.872, 0.897, radius);
        var fire: f32 = ridge(cos(17.0 * hit.y + 4.0 * t));
        col += pigment(0.46) * (0.63 + 1.88 * treble + 2.25 * fire) * lip * (0.29 + rim);
        col += pigment(0.425) * (1.0 - contact) * (0.35 + 2.17 * fire);
        // A second membrane glows through the chromed skin.
        var bent: vec3f = refract(ray, n, 0.695);
        var inner: vec3f = pos + bent * (0.074 + 0.115 * (1.0 - rim));
        var filament: vec3f = 19.0 * inner + vec3f(3.0 * t, -2.0 * t, t);
        var grain: f32 = dot(sin(filament), cos(filament.zxy));
        var mesh: f32 = bell(grain / (0.093 + 26.0 * pixel));
        var scaleLight: f32 = 0.21 + 0.79 * ridge(cos(8.4 * hit.y - 4.0 * t));
        col += pigment(-0.12) * mesh * (0.39 + 2.5 * scaleLight) * (1.0 - lip);
        col += vec3f(0.78 * mesh * scaleLight * line);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.63 + 0.36 * lip;
        col += pigment(0.026) * (1.08 * shaft + 0.31 * shoal) * (rim + mesh);
        col = mix(haze, col * 0.72, coverage);
    }

    col = crystalBed(col, vista + vec2f(0.0, 0.98), t, 0.15, 3.5, 0.61);

    // Defocus increases as the nearest motes sweep across the focal plane.
    var flowUV: vec2f = windowUV + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
