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
    var q: vec3f = vec3f(rot(point.xy, t + 0.61 * mid), point.z);
    q = vec3f(q.x, rot(q.yz, 0.29 + 0.52 * sin(3.0 * t)));
    var bud: f32 = 0.5 + 0.5 * cos(4.0 * t);
    var v: vec2f = fold(rot(q.xy, (0.25 + 0.51 * bud) * length(q.xy)), 8.0);
    var lift: f32 = 0.28 * bud + 0.15 * sin(4.1 * v.x + 3.0 * t);
    var a: vec3f = vec3f((v.x - 0.476 + 0.077 * bud) * (0.31 + 0.14 * bud), v.y, q.z - lift * v.x);
    var petal: f32 = (length(a) - 0.137 - 0.022 * bass) * 0.52;
    var pearl: f32 = length(q - vec3f(0.0, 0.0, 0.146 + 0.088 * sin(4.0 * t))) - 0.189;
    var d: f32 = min(pearl, petal);
    var stripe: f32 = 1.27 * v.x + q.z + 0.4 * v.y;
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
    var sway: f32 = 0.48 * sin(t + 1.24) + 0.22 * sin(2.0 * t);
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

// Broad foreground flowers sway on fine stems, with a smaller row behind.
fn lotus(sky: vec3f, uv: vec2f, t: f32, tint: f32, count: f32) -> vec3f {
    var result: vec3f = sky;
    for (var k: i32 = 0; k < 2; k++) {
        var row: f32 = f32(k);
        var x: f32 = (uv.x + 0.137 * sin(t + row)) * count / (1.0 + row);
        var seed: f32 = seedAt(vec2f(floor(x), 3.0 + row));
        var height: f32 = (0.162 + 0.46 * seed) * smoothstep(0.28, 1.57, abs(uv.x)) + 0.044;
        var y: f32 = uv.y + 0.29 * row - height;
        var u: f32 = fract(x) - 0.5 - 0.094 * sin(4.3 * y + 5.1 * seed + 2.0 * t);
        var petal: vec2f = vec2f(u, y * count / (row + 1.0));
        var r: f32 = length(petal);
        var theta: f32 = atan2(petal.y, petal.x + 0.000001) + 0.37 * sin(2.0 * t + seed);
        var wing: f32 = cos(5.0 * theta);
        var d: f32 = r - 0.174 - 0.089 * wing;
        var stem: f32 = max(abs(u) - 0.023, y);
        var lit: f32 = 0.35 + 0.86 * ridge(cos(4.0 * t + 6.3 * seed));
        var trace: f32 = bell(56.0 * d) + 0.58 * bell(19.0 * (wing - 0.82));
        var leaf: vec3f = pigment(tint - 0.29) * (0.046 + 0.25 * bell(79.0 * stem));
        var flower: vec3f = pigment(tint + 0.12 * seed) * (0.094 + lit * (0.67 * trace + 0.48 * wing * wing));
        result = mix(result, leaf, 1.0 - smoothstep(-0.007, 0.017, stem));
        result = mix(result, flower, 1.0 - smoothstep(-0.009, 0.018, d));
        result += (vec3f(0.42) + pigment(tint + 0.136)) * 1.94 * lit * bell(21.0 * r);
    }
    return result;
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

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var vista: vec2f = p;
    var windowUV: vec2f = p;
    windowUV.x = windowUV.x * -1.2;

    var drift: vec2f = vec2f(0.215 * sin(2.0 * t), 0.055 * cos(3.0 * t));
    p -= drift;
    var lens: f32 = 3.35 + 0.32 * cos(4.0 * t);
    var ray: vec3f = normalize(vec3f(p, -lens));
    var origin: vec3f = vec3f(0.0, 0.0, 3.55);
    var reach: f32 = 1.4;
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
        travel += hit.x * 0.94;
    }
    var pixel: f32 = max(0.0005, cone * travel);
    var radius: f32 = length(pos);
    var coverage: f32 = 1.0 - smoothstep(0.34, 1.55, closest / pixel);
    // Two overlapping whorls unfurl behind the moving corolla.
    var wall: vec2f = p + 0.41 * drift;
    var r: f32 = length(wall);
    var a: f32 = angleOf(wall);
    var frond: f32 = cos(8.0 * a - 3.0 * r - 3.0 * t);
    var corona: f32 = r - 0.95 - 0.22 * frond - 0.12 * sin(4.0 * t);
    var petal: f32 = 0.5 + 0.5 * cos(16.0 * a + 4.0 * r + 2.0 * t);
    var edge: f32 = bell(23.0 * corona) + 0.63 * bell(38.0 * (corona - 0.089));
    var light: f32 = 0.27 + 0.73 * petal;
    col = pigment(-0.26 + 0.084 * frond) * (0.068 + 0.31 * light * bell(3.82 * corona));
    col += pigment(0.21) * (0.43 + 0.31 * glow) * light * edge;
    col += pigment(0.064) * 0.48 * light * bell(3.1 * (r - 0.39));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    col = 0.79 * col + 1.04 * bank(windowUV, t, 0.36);
    col += pigment(0.25) * 0.67 * bell(2.93 * length(vista + vec2f(0.97, -0.39)));
    col = inlet(col, vista + vec2f(0.0, 0.44), t, 0.57, -0.97);
    var stalk: f32 = vista.x - drift.x * (1.0 + vista.y) + 0.122 * sin(3.12 * vista.y + t) * vista.y;
    var stemEdge: f32 = max(abs(stalk) - 0.047, max(vista.y, -0.82 - vista.y));
    var curl: f32 = abs(stalk) - 0.24;
    var blade: f32 = abs(vista.y + 0.66 - 0.69 * abs(stalk) + 0.02 * sin(18.0 * stalk + t));
    var leafEdge: f32 = max(blade + 1.82 * curl * curl - 0.103, abs(curl) - 0.23);
    var green: vec3f = pigment(0.51) * (0.108 + 0.39 * bell(131.0 * min(leafEdge, stemEdge)) + 0.36 * bell(75.0 * blade));
    col = mix(col, green, 1.0 - smoothstep(-0.002, 0.003, min(stemEdge, leafEdge)));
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
        var s: f32 = v.x + v.y;
        var contact: f32 = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        var diffuse: f32 = clamp(dot(n, key), 0.0, 1.0);
        var sheen: f32 = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        var specular: f32 = ridge(max(dot(v, key), 0.0));
        var cut: f32 = cell(1.86 * hit.y - 4.0 * t / TAU);
        var line: f32 = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        var shade: f32 = smoothstep(-0.97, 0.64, pos.z);
        var tint: f32 = 0.064 * s - 0.16 * radius + 0.17 * sin(3.6 * radius - 4.0 * t);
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
        col *= 0.490 + 0.22 * diffuse;
        col += 0.880 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        var pollen: f32 = ridge(cos(24.0 * hit.y - 6.0 * t));
        var heart: f32 = 1.0 - smoothstep(0.27, 0.45, radius);
        col += pigment(0.276) * (0.23 + 1.42 * treble) * (0.34 * pollen + 1.83 * heart);
        col += vec3f(0.61 * pollen * sheen + 0.79 * heart * diffuse);
        // Fine side veins converge on a raised central rib.
        var petalPos: vec3f = vec3f(rot(pos.xy, t + 0.61 * mid), pos.z);
        petalPos = vec3f(petalPos.x, rot(petalPos.yz, 0.29 + 0.52 * sin(3.0 * t)));
        var leaf: vec2f = fold(rot(petalPos.xy, (0.25 + 0.255 * (1.0 + cos(4.0 * t))) * length(petalPos.xy)), 8.0);
        var vein: f32 = cell(10.0 * leaf.x - 6.5 * leaf.y - 8.0 * leaf.y * leaf.y);
        var silk: f32 = bell(vein / (0.047 + 12.0 * pixel));
        var rib: f32 = bell(leaf.y / (0.007 + pixel));
        var honey: f32 = ridge(cos(12.0 * leaf.x - 5.0 * t));
        col += pigment(0.223) * (0.42 * silk + 0.63 * rib) * (1.0 - heart) * (0.67 + 2.11 * honey);
        col += vec3f(0.37 * silk * honey + 1.09 * specular * heart);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col += pigment(0.231) * rim * ridge(cos(36.0 * pos.y + 9.0 * sin(7.0 * pos.x + t)));
        col = mix(haze, col * 0.72, coverage);
    }

    col = lotus(col, vista + vec2f(0.0, 0.74), t, 0.17, 4.61);

    // Defocus increases as the nearest motes sweep across the focal plane.
    var flowUV: vec2f = windowUV + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
