@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;
@group(0) @binding(9) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(10) var<uniform> viewTanHalfFov: f32;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
fn rigChanged() -> bool {
    return any(viewMatrix[3].xyz != vec3f(0.0, 0.0, -5.0)) ||
        any(viewMatrix[0].xyz != vec3f(1.0, 0.0, 0.0)) ||
        any(viewMatrix[1].xyz != vec3f(0.0, 1.0, 0.0)) ||
        any(viewMatrix[2].xyz != vec3f(0.0, 0.0, 1.0)) ||
        viewTanHalfFov != 0.5773502691896258;
}

fn rigFov() -> f32 {
    return viewTanHalfFov / 0.5773502691896258;
}

fn rigOrigin(eye: vec3f, right: vec3f, up: vec3f, ahead: vec3f, focusDistance: f32) -> vec3f {
    let offset = -viewMatrix[3].xyz;
    let position = vec3f(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    let shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

fn rigDirection(ray: vec3f, right: vec3f, up: vec3f, ahead: vec3f) -> vec3f {
    let localRay = vec3f(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    let worldRay = vec3f(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}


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

fn fissures(sky: vec3f, uv: vec2f, t: f32, tint: f32) -> vec3f {
    var eye: vec3f = vec3f(0.79 * sin(t), 0.137 * cos(2.0 * t), -0.35 * cos(t));
    var rd: vec3f = vec3f(rot(uv, 0.16 * sin(t)), 1.7);
    if (rigChanged()) {
        eye = rigOrigin(eye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.3);
        rd = rigDirection(vec3f(rd.xy * rigFov(), rd.z), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
        if (rd.z < 0.001) { return sky; }
    }
    var best: f32 = 99.0;
    var result: vec3f = sky;
    for (var row: i32 = 0; row < 4; row++) {
        var layer: f32 = f32(row);
        var z: f32 = 2.69 + 1.36 * layer;
        if (rigChanged() && z <= eye.z) { continue; }
        var x: f32 = eye.x + (z - eye.z) * rd.x / rd.z;
        for (var site: i32 = 0; site < 2; site++) {
            var id: f32 = floor(x + 0.43 * layer) + f32(site);
            var seed: f32 = seedAt(vec2f(id,layer));
            var wing: f32 = 2.0 * step(0.0, rd.y) - 1.0;
            var bend: f32 = 2.41 * seed + 0.52 * sin(t + layer);
            var peak: f32 = 0.65 + 1.61 * seed + 0.16 * sin(3.0 * t + 4.1 * seed);
            var root: vec3f = vec3f(id - 0.43 * layer, 0.799 * wing * z, z);
            peak = min(peak, abs(root.y) - 0.283);
            var origin: vec3f = eye - root;
            var localRay: vec3f = vec3f(rot(rd.xz, bend), rd.y);
            var localEye: vec3f = vec3f(rot(origin.xz, bend), origin.y);
            var first: f32 = 0.0;
            var flank: f32 = 0.0;
            var last: f32 = best;
            var n: vec3f = vec3f(0.0);
            // Each mineral is a square pyramid pointing back into the fault.
            for (var k: i32 = 0; k < 4; k++) {
                var normal: vec2f = rot(vec2f(1.0, 0.0), f32(k) * TAU * 0.25);
                var axis: vec3f = vec3f(normal, -wing * 0.297 / peak);
                var den: f32 = dot(localRay, axis);
                var num: f32 = 0.297 - dot(localEye, axis);
                if (den < 0.0) {
                    var enter: f32 = num / min(-0.00001, den);
                    if (enter > first) {
                        flank = first;
                        first = enter;
                        n = axis;
                    } else { flank = max(flank, enter); }
                } else { last = min(last, num / max(0.00001, den)); }
            }
            if (first < last && first > 0.0) {
                best = first;
                var pos: vec3f = localEye + first * localRay;
                var mirror: vec3f = reflect(normalize(localRay), normalize(n));
                var seam: f32 = bell(37.0 * (first - flank)) + bell(36.0 * (last - first));
                var amber: f32 = ridge(cos(3.4 * mirror.x - 4.2 * mirror.y + t));
                var inclusions: f32 = bell(14.0 * cell(3.91 * pos.z + 3.471 * pos.x + 1.937 * pos.y));
                var base: vec3f = pigment(tint + 0.17 * n.y + 0.19 * seed);
                var crystal: vec3f = base * (0.087 + 0.28 * inclusions + 0.51 * amber);
                crystal += (vec3f(0.28) + pigment(tint + 0.32)) * (0.27 + 1.37 * amber + treble) * seam;
                result = mix(crystal, sky, min(0.74, 0.149 * layer + 0.07));
            }
        }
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
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3f(ray.xy * rigFov(), ray.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0));
    }
    var reach: f32 = 1.49;
    var aim: f32 = -dot(origin, ray);
    var entry: f32 = reach * reach - dot(origin, origin) + aim * aim;
    var travel: f32 = aim - sqrt(max(0.0, entry));
    if (rigChanged()) { travel = max(0.001, travel); }
    var cone: f32 = 1.0 / (lens * zoom * resolution.y);
    var farDepth: f32 = 5.5;
    if (rigChanged()) {
        cone *= rigFov();
        farDepth = length(origin) + 1.95;
    }
    var closest: f32 = 1.0;
    var gapPixels: f32 = 1.55;
    var surfaceTravel: f32 = travel;
    var surfaceHit: vec2f = vec2f(1.0);
    var pos: vec3f = origin;
    var hit: vec2f = vec2f(1.0);
    for (var i: i32 = 0; i < 66; i++) {
        if (entry < 0.0) { break; }
        pos = origin + travel * ray;
        hit = field(pos, t);
        closest = min(closest, hit.x);
        // A grazing ray can enter the antialiasing band and leave it again.
        // Keep the field and depth of the same sample in screen space.
        var separation: f32 = hit.x / max(0.0005, cone * travel);
        if (separation < gapPixels) {
            gapPixels = separation;
            surfaceTravel = travel;
            surfaceHit = hit;
        }
        if (hit.x < max(0.00045, 0.56 * cone * travel) || travel > farDepth) { break; }
        travel += hit.x * 0.74;
    }
    travel = surfaceTravel;
    pos = origin + travel * ray;
    hit = surfaceHit;
    var pixel: f32 = max(0.0005, cone * travel);
    var radius: f32 = length(pos);
    var coverage: f32 = 1.0 - smoothstep(0.34, 1.55, gapPixels);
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
    col = fissures(col, vista, t, 0.49);
    col = tessellate(col, glacier + vec2f(0.0, 0.267), t, 0.43, 0.76);
    var haze: vec3f = col;
    if (coverage > 0.0) {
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


    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
