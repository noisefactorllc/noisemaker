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
@group(0) @binding(11) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(12) var<uniform> viewTanHalfFov: f32;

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

// Cast the program view into a layer at its authored distance from the rest eye.
// Bound the slope at grazing angles and keep the image upright through a dolly.
fn rigLayerUV(film: vec2f, lens: f32, depth: f32) -> vec2f {
    var right: vec3f = vec3f(1.0, 0.0, 0.0);
    var up: vec3f = vec3f(0.0, 1.0, 0.0);
    var ahead: vec3f = vec3f(0.0, 0.0, -1.0);
    var eye: vec3f = rigOrigin(vec3f(0.0), right, up, ahead, 5.0);
    var ray: vec3f = rigDirection(vec3f(film * rigFov(), -lens), right, up, ahead);
    var slope: f32 = lens / max(-ray.z, 0.12 * length(ray));
    return eye.xy * (lens / depth) + ray.xy * slope * max(0.12, 1.0 + eye.z / depth);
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

// Project a series of ridges through moving haze. Near spires cross the distant light.
fn basin(uv: vec2f, t: f32, tint: f32, horizon: f32, spires: f32) -> vec3f {
    var path: f32 = 0.67 * sin(t + 2.34) + 0.14 * cos(2.0 * t);
    var sky: vec2f = vec2f(uv.x + 0.14 * path, uv.y - horizon);
    var airUV: vec2f = sky;
    if (rigChanged()) { airUV = rigLayerUV(uv, 1.0, 24.0) + vec2f(0.14 * path, -horizon); }
    var lamp: vec2f = airUV - vec2f(0.77 + 0.34 * sin(t), 0.41 + 0.09 * cos(2.0 * t));
    var ray: f32 = length(lamp);
    var wisps: f32 = vaporAt(airUV * vec2f(1.81, 8.14) + vec2f(0.32 * cos(t), 0.24 * sin(t)));
    var sun: f32 = 1.0 - smoothstep(0.146, 0.155, ray);
    var glowColor: vec3f = pigment(tint + 0.33) + vec3f(0.23, 0.12, 0.09);
    var air: vec3f = pigment(tint) * (0.028 + 0.52 * bell(2.76 * airUV.y) * (0.38 + wisps));
    air += glowColor * (2.77 * sun + 1.4 * bell(3.3 * ray) + 0.31 * bell(24.0 * lamp.y)) * (0.15 + 1.19 * wisps);
    air += pinlights(airUV, 13.0, t, tint, 0.0) * smoothstep(0.13, 0.92, airUV.y);
    if (sky.y > 0.84) { return air; }
    // Follow a viewing ray over the basalt bed, retaining the closest grazing hit.
    var best: f32 = 1.0;
    var travel: f32 = 4.0;
    var prev: f32 = 0.24;
    var lastZ: f32 = 0.29;
    var offset: vec2f = vec2f(0.69 * path, 0.17 * sin(t));
    var terrainHeight: f32 = 0.0;
    var slopeRay: vec3f = vec3f(uv.x, sky.y + 0.24, 1.0);
    if (rigChanged()) {
        var groundEye: vec3f = rigOrigin(vec3f(offset.x, 0.0, offset.y), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 2.0);
        slopeRay = rigDirection(vec3f(slopeRay.xy * rigFov(), slopeRay.z), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
        offset = groundEye.xz;
        terrainHeight = groundEye.y;
    }
    for (var k: i32 = 0; k < 14; k++) {
        var depth: f32 = 0.41 + 0.083 * f32(k) + 0.0151 * f32(k * k);
        var footprint: vec2f = vec2f(uv.x * depth, depth) + offset;
        if (rigChanged()) { footprint = offset + slopeRay.xz * depth; }
        var baseRock: f32 = densityAt(footprint * vec2f(2.21, 1.44));
        var rough: f32 = abs(sin(12.0 * footprint.x + 9.4 * footprint.y + 6.0 * baseRock));
        var reliefY: f32 = (0.69 + spires * 0.36) * baseRock + 0.129 * rough - 0.531;
        var gap: f32 = (sky.y + 0.24) * depth - reliefY - 0.36 * smoothstep(0.5, 1.51, depth) + 0.21;
        if (rigChanged()) { gap = terrainHeight + slopeRay.y * depth - reliefY - 0.36 * smoothstep(0.5, 1.51, depth) + 0.21; }
        if (gap < best) {
            best = gap;
            travel = mix(lastZ, depth, clamp(prev / max(0.0001,prev - gap), 0.0, 1.0));
        }
        if (gap < -0.005) { break; }
        lastZ = depth;
        prev = gap;
    }
    if (best < 0.03) {
        var hit: vec2f = vec2f(uv.x * travel,travel) + offset;
        if (rigChanged()) { hit = offset + slopeRay.xz * travel; }
        var mapUV: vec2f = hit * vec2f(2.21, 1.44);
        var base: f32 = densityAt(mapUV);
        var slopeX: f32 = densityAt(mapUV + vec2f(0.047,0.0)) - base;
        var slopeZ: f32 = densityAt(mapUV + vec2f(0.0,0.054)) - base;
        var normal: vec3f = normalize(vec3f(-slopeX,0.02,-0.69 * slopeZ));
        var lit: f32 = max(0.0,dot(normal,vec3f(0.75,0.33,0.57)));
        var strata: f32 = densityAt(hit * 11.2 + vec2f(travel * 6.0,sky.y * travel * 39.0));
        var fade: f32 = smoothstep(0.47,4.9,travel);
        var rock: vec3f = pigment(tint + 0.073) * (0.059 + 0.14 * strata + 0.26 * fade);
        rock += glowColor * (0.13 + 0.93 * bell(2.3 * ray)) * lit * (strata * 0.65 + 0.19);
        rock += glowColor * 0.35 * bell(91.0 * best) * strata;
        air = mix(air,rock,(1.0 - 0.56 * fade) * (1.0 - smoothstep(-0.006,0.005,best)));
    }
    return air;
}

// Interlocking mineral spires with different facet normals on the lit and shadow sides.
fn crystalBed(behind: vec3f, uv: vec2f, t: f32, tint: f32, freq: f32, size: f32) -> vec3f {
    var tallest: f32 = size * 1.06 * (0.29 + 0.87 * smoothstep(0.25, 1.38, abs(uv.x)));
    if (!rigChanged() && uv.y > 0.26 + 1.73 * tallest) { return behind; }
    var bedEye: vec3f = vec3f(0.14 * sin(t), 0.0, 0.0);
    var bedRay: vec3f = vec3f(uv, 1.0);
    if (rigChanged()) {
        bedEye = rigOrigin(bedEye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 1.0);
        bedRay = rigDirection(normalize(vec3f(bedRay.xy * rigFov(), bedRay.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
        if (bedRay.z < 0.001) { return behind; }
    }
    var result: vec3f = behind;
    for (var k: i32 = 0; k < 3; k++) {
        var layer: f32 = f32(k);
        var depth: f32 = 1.18 - layer * 0.245;
        var eyeX: f32 = 0.14 * sin(t);
        var x: f32 = (uv.x * depth + eyeX) * freq + 3.71 * layer;
        var bedY: f32 = uv.y * depth;
        if (rigChanged()) {
            if (depth <= bedEye.z) { continue; }
            var stone: vec2f = bedEye.xy + bedRay.xy * ((depth - bedEye.z) / bedRay.z);
            x = stone.x * freq + 3.71 * layer;
            bedY = stone.y;
        }
        var id: f32 = floor(x);
        var rnd: f32 = seedAt(vec2f(id, 9.0 + layer));
        var grade: f32 = seedAt(vec2f(id, 28.0 + layer));
        var center: f32 = (id + 0.5 - 3.71 * layer) / freq;
        var height: f32 = size * (0.34 + 0.72 * rnd) * (0.29 + 0.87 * smoothstep(0.25, 1.38, abs(center)));
        var v: f32 = (bedY - 0.044 * layer + 0.12 * grade) / max(0.04, height);
        var u: f32 = fract(x) - 0.5 + (grade - 0.5) * 0.28 * clamp(v, 0.0, 1.0);
        var width: f32 = (0.19 + 0.08 * grade) * min(1.0 + 0.32 * v, 2.34 * (1.0 - v));
        var edge: f32 = max(abs(u) - width, -v - 0.14);
        var seam: f32 = u + width * clamp(0.37 * uv.x - 0.11, -0.79, 0.79);
        var shoulder: f32 = smoothstep(0.55,0.57,v);
        var inset: f32 = max(0.0,width - abs(u));
        var norm: vec3f = normalize(vec3f(sign(seam) * 0.8 + uv.x * 0.36, shoulder, 0.68));
        var ridgeLine: f32 = max(edge, min(abs(seam), abs(v * 0.39 + u * 0.41 - 0.19)) - 0.008);
        var aa: f32 = max(0.008, 1.17 * freq / (resolution.y * zoom));
        var front: f32 = smoothstep(-aa, aa, seam);
        var inside: f32 = 1.0 - smoothstep(-aa, aa, edge);
        var eye: vec3f = normalize(vec3f(uv.x,uv.y,1.0));
        if (rigChanged()) { eye = normalize(bedRay); }
        var env: vec3f = reflect(eye,vec3f(norm.xy,-norm.z));
        var reflection: f32 = ridge(cos(8.41 * env.x + 4.0 * env.y + 2.0 * t + 4.36 * rnd));
        var band: f32 = bell(7.0 * (env.y - 2.41 * inset + 0.46));
        var gem: vec3f = pigment(tint + 0.18 * rnd - 0.17 * front) * (0.044 + 0.41 * reflection + 0.31 * front * grade + 0.36 * band + 0.24 * shoulder);
        gem += behind * (0.17 + 0.21 * band);
        var rim: f32 = bell(edge / aa) + 0.59 * bell(ridgeLine / aa);
        var glints: f32 = bell(21.0 * length(vec2f(u, v - 1.0)));
        result = mix(result, gem * (1.0 - 0.21 * layer), inside);
        result += (pigment(tint + 0.28 * rnd) + vec3f(0.23)) * (rim * (0.21 + 1.41 * reflection) + glints * (1.3 + 2.1 * glow));
    }
    return result;
}

// Foreshortened ripples interrupt the pillars of light at the waterline.
fn inlet(sky: vec3f, view: vec2f, t: f32, tint: f32, lamp: f32) -> vec3f {
    if (view.y >= 0.0) { return sky + pigment(tint) * 0.31 * bell(26.0 * view.y); }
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
    windowUV.x = windowUV.x * 0.85;

    p = rot(p, 0.121 * sin(2.0 * t));
    var sky: f32 = p.y - 0.034 * sin(3.0 * p.x + t);
    var horizon: f32 = abs(sky);
    var sunX: f32 = p.x - 0.86 * sin(2.0 * t);
    var sunY: f32 = 0.297 + 0.16 * cos(3.0 * t);
    var sea: f32 = 1.0 - smoothstep(-0.014, 0.014, sky);
    var water: f32 = sea * 0.062 * sin(71.0 * sky + 6.0 * t + 4.0 * p.x);
    var sun: f32 = length(vec2f(sunX + water, horizon - sunY)) - 0.26;
    var disc: f32 = 1.0 - smoothstep(-0.012, 0.012, sun);
    var echo: f32 = cell(6.38 * horizon + 0.224 * sin(4.0 * p.x - 4.0 * t) - 3.0 * t / TAU);
    var heat: f32 = 0.26 + 0.61 * ridge(cos(6.0 * horizon - 3.0 * t));
    col = pigment(0.11 + 0.15 * horizon) * (0.11 + 0.36 * bell(2.3 * sky));
    col += pigment(0.43 + 0.061 * sky) * (disc + 0.64 * bell(5.5 * sun)) * heat;
    col += pigment(0.49) * 0.56 * bell(19.0 * sky);
    col += neon(echo, 0.038, 0.159 + 0.036 * p.x) * (0.098 + 0.34 * sea) * bell(2.39 * sky);
    col *= 1.0 - 0.39 * sea + 1.92 * water;
    // A sheet of ice breaks up the mirrored horizon.
    var fjord: vec2f = vista + vec2f(0.136 * sin(t), 0.28);
    var blue: vec3f = vec3f(0.0);
    if (fjord.y > -0.077) {
        blue = basin(windowUV, t, -0.062, -0.19, 0.12);
        blue = crystalBed(blue, fjord, t, -0.043, 8.0, 0.66);
    }
    blue = inlet(blue, fjord, t, 0.16, -0.86 * sin(2.0 * t));
    col = blue + 0.67 * col;

    // Resolve the projected tube once per pixel. Depth breaks ties at crossings.
    var aura: f32 = 0.0;
    var nearest: f32 = 1000.0;
    var radial: f32 = 10.0;
    var span: f32 = 1.0;
    var z: f32 = 0.0;
    var flow: f32 = 0.0;
    var local: vec2f = vec2f(0.0);
    var tangent: vec2f = vec2f(1.0, 0.0);
    // Projection scales sin(a) by a positive bounded factor. Invert its
    // envelope on each monotone quarter, including the halo and both endpoints.
    var maxHeight: f32 = 0.426 + 0.082 * sin(4.0 * t) + 0.211 * bass;
    var depthLimit: f32 = length(vec2f(maxHeight, 0.467)) / 3.3;
    for (var side: i32 = 0; side < 2; side++) {
        var x: f32 = (1.0 - 2.0 * f32(side)) * p.x;
        if (!rigChanged() && x < -0.315) { continue; }
        var lower: f32 = (x - 0.315) * (1.0 - depthLimit) / 1.32;
        var upper: f32 = (x + 0.315) * (1.0 + depthLimit) / 1.32;
        var first: i32 = i32(floor(clamp(asin(clamp(lower, 0.0, 1.0)) * (76.0 / TAU), 0.0, 19.0)));
        var last: i32 = i32(ceil(clamp(asin(clamp(upper, 0.0, 1.0)) * (76.0 / TAU), 0.0, 19.0)));
        // Orbiting breaks the authored monotone quarter bounds.
        if (rigChanged()) { first = 0; last = 19; }
        for (var leg: i32 = 0; leg < 2; leg++) {
            var start: i32 = side * 38 + first;
            var stop: i32 = side * 38 + last;
            if (leg == 1) {
                start = side * 38 + 38 - last;
                stop = side * 38 + 38 - first;
            }
            var prev: vec3f = textureLoad(pathTex, vec2i(start, 0), 0).xyz;
            for (var i: i32 = start + 1; i <= stop; i++) {
                var next: vec3f = textureLoad(pathTex, vec2i(i, 0), 0).xyz;
                var axis: vec2f = next.xy - prev.xy;
                // Skip spans outside the support of the widest halo.
                var gapToBox: vec2f = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
                if (max(gapToBox.x, gapToBox.y) < 0.313) {
                    var along: f32 = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                    var samplePos: vec3f = mix(prev, next, along);
                    var offset: vec2f = p - samplePos.xy;
                    var d: f32 = length(offset);
                    var f: f32 = (f32(i - 1) + along) / 76.0;
                    var width: f32 = 1.39 * (0.042 + 0.015 * bass) * (1.0 + 0.33 * samplePos.z);
                    if (rigChanged()) { width = max(0.0001, width / rigFov()); }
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
        }
    }
    if (radial < 1.93) {
        var pixel: f32 = 2.0 / (resolution.y * zoom);
        var aa: f32 = max(0.018, 0.68 * pixel / span);
        var cover: f32 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
        var front: f32 = sqrt(max(0.0, 1.0 - radial * radial));
        var key: f32 = max(0.0, 0.76 * front + dot(local, vec2f(-0.35 + 0.146 * sin(3.0 * t), 0.51)));
        var specular: f32 = ridge(min(1.0, key));
        var pulseLight: f32 = ridge(cos(TAU * flow * 5.0 - 8.0 * t));
        var tint: f32 = 0.128 * sin(TAU * flow + 3.0 * t) + 0.131 * z;
        var weight: f32 = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
        var grain: f32 = bell(12.0 * (local.y + 0.24 * sin(TAU * flow * 9.0 + 4.0 * t)));
        var edge: f32 = bell((radial - 0.9) / max(aa, 0.086));
        var tube: vec3f = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
        tube += pigment(tint + 0.162) * (0.47 + 1.4 * treble) * pulseLight;
        tube += vec3f(1.38 * specular * specular + 0.74 * pulseLight * front);
        tube += pigment(0.477) * grain * (1.11 + 1.35 * treble);
        tube += vec3f(0.76 * grain * pulseLight);
        var bank: f32 = dot(local, vec2f(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
        var polish: f32 = max(0.058, 0.74 * pixel / span);
        var ribbon: f32 = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
        var lip: f32 = bell((bank - 0.71) / (0.67 * polish));
        tube *= 0.33 + 0.36 * front + 0.16 * specular;
        tube += vec3f(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
        tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
        var currents: f32 = sin(TAU * flow * 6.0 - 5.0 * t + 4.0 * bank);
        var silk: f32 = bell(currents / (0.24 + polish));
        tube += pigment(0.51) * silk * (0.28 + 0.73 * pulseLight);
        tube += vec3f(0.43 * silk * front);
        tube *= 0.23 + 0.38 * front + 0.21 * silk;
        tube += pigment(-0.09) * 0.98 * silk * pulseLight;
        col = mix(col, weight * tube, cover);
        col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
        col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));
    }
    // The halo integrates over arc length, so it remains continuous across joints.
    col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;


    col = crystalBed(col, vista + vec2f(0.0, 1.13), t, 0.061, 2.75, 0.63);

    // Defocus increases as the nearest motes sweep across the focal plane.
    var nearWindow: vec2f = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2f(windowUV.x / 0.85, windowUV.y), 3.3, 2.9) * vec2f(0.85, 1.0); }
    var farWindow: vec2f = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2f(windowUV.x / 0.85, windowUV.y), 3.3, 4.35) * vec2f(0.85, 1.0); }
    var flowUV: vec2f = nearWindow + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2f(0.57 * sin(t), 0.26 * cos(t)), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
