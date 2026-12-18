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
    var q: vec3f = vec3f(rot(point.xy, 0.41 * sin(4.0 * t) + 0.6 * mid + 0.19), point.z);
    q = vec3f(q.x, rot(q.yz, 2.0 * t + 0.48));
    q = vec3f(rot(q.xz, 0.61 * sin(3.0 * t)), q.y);
    var a: vec3f = abs(q);
    var d: f32 = max(max(a.x, a.y), a.z) - 0.665;
    var s: f32 = 1.0;
    for (var j: i32 = 0; j < 2; j++) {
        var v: vec3f = abs(fract(q * (s / 1.33) + vec3f(0.5)) - vec3f(0.5));
        var crossCut: f32 = min(max(v.x, v.y), min(max(v.y, v.z), max(v.z, v.x)));
        var aperture: f32 = 0.203 + 0.059 * bass + 0.088 * sin(4.0 * t + 2.36 * f32(j));
        d = max(d, (aperture - crossCut) * 1.33 / s);
        s *= 3.0;
    }
    d -= 0.016;
    var stripe: f32 = a.x + a.y + a.z - max(max(a.x, a.y), a.z);
    return vec2f(d, stripe);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
fn seedAt(id: vec2f) -> f32 {
    var x: u32 = u32(i32(id.x)) * 1597334677u + u32(i32(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

// Intersect three rows of box towers. Each street has its own facade depth.
fn district(sky: vec3f, view: vec2f, t: f32, tint: f32, columns: f32, size: f32) -> vec3f {
    var scene: vec3f = sky;
    var truck: f32 = 0.187 * sin(t) + 0.041 * cos(2.0 * t);
    var cityOrigin: vec3f = vec3f(truck, 0.0, 0.0);
    var cityRay: vec3f = vec3f(view.x, view.y + 0.481, 1.0);
    if (rigChanged()) {
        cityOrigin = rigOrigin(cityOrigin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 0.75);
        cityRay = rigDirection(normalize(vec3f(cityRay.xy * rigFov(), cityRay.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
        if (cityRay.z < 0.001) { return sky; }
        cityRay /= cityRay.z;
    }
    for (var k: i32 = 0; k < 3; k++) {
        var row: f32 = f32(k);
        var depth: f32 = 1.0 - 0.269 * row;
        var scale: f32 = columns * depth / (1.0 + row * 0.37);
        var longitude: f32 = (view.x * depth + truck) * scale + 17.2 * row;
        if (rigChanged()) {
            if (depth <= cityOrigin.z) { continue; }
            longitude = (cityOrigin.x + cityRay.x * (depth - cityOrigin.z)) * scale + 17.2 * row;
        }
        var id: f32 = floor(longitude);
        var u: f32 = longitude - id - 0.5;
        var r: f32 = seedAt(vec2f(id, row + 37.0));
        var q: f32 = seedAt(vec2f(id, row + 65.0));
        var h: f32 = size * (0.13 + r * r) * (0.45 + 0.77 * smoothstep(0.55, 1.5, abs((id + 0.5 - 17.2 * row) / scale)));
        var slope: f32 = view.x * 0.76;
        if (rigChanged()) { slope = cityRay.x * 0.76; }
        var side: f32 = 0.254 + 0.076 * q;
        var reach: f32 = (0.088 + 0.051 * q) / (1.0 + abs(slope));
        var depthIn: f32 = clamp((abs(u) - side) / max(0.003, -slope * sign(u)), 0.0, reach);
        var hitX: f32 = u + slope * depthIn;
        var hitY: f32 = (view.y + 0.481) * (depth + 0.76 * depthIn / scale) - 0.481 + 0.04 * q;
        if (rigChanged()) { hitY = cityOrigin.y + cityRay.y * (depth - cityOrigin.z + 0.76 * depthIn / scale) - 0.481 + 0.04 * q; }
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

    var drift: vec2f = vec2f(0.34 * sin(2.0 * t), 0.04 * cos(3.0 * t));
    p -= drift;
    var lens: f32 = 2.42 + 0.25 * sin(4.0 * t);
    var ray: vec3f = normalize(vec3f(p, -lens));
    var origin: vec3f = vec3f(0.0, 0.0, 3.55);
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3f(ray.xy * rigFov(), ray.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0));
    }
    var reach: f32 = 1.47;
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
    // Perspective light boxes sweep past the aperture.
    var room: vec2f = rot(p + drift * 0.58, 0.25 * sin(3.0 * t) + 0.2 * mid);
    var walls: vec2f = abs(room) * vec2f(0.72, 1.0);
    var edge: f32 = max(walls.x, walls.y);
    var lane: f32 = min(walls.x, walls.y) / max(edge, 0.1);
    var frame: f32 = cell(3.2 * log(0.38 + edge) - 3.0 * t / TAU);
    var pulse: f32 = bell(10.0 * frame) + 0.48 * bell(23.0 * (frame - 0.139));
    var rails: f32 = bell(13.0 * cell(lane * 4.0)) * smoothstep(0.18, 0.6, edge);
    col = pigment(0.43) * (0.087 + 0.48 * pulse + 0.27 * rails);
    col += pigment(0.23) * (0.09 + 0.86 * glow) * (pulse * rails + bell(2.8 * edge));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    // A tilted city block rotates inside a sunlit freight bay.
    var yard: vec2f = vista + vec2f(0.18 * sin(t), 0.357);
    var smog: f32 = sin(28.0 * yard.y + 1.54 * sin(4.68 * yard.x + t));
    var sun: f32 = length(yard - vec2f(-0.81 + 0.21 * sin(t), 0.689));
    var factory: vec3f = pigment(-0.171) * (0.39 + 0.14 * smog + 1.78 * bell(2.4 * sun));
    factory += vec3f(1.61, 0.86, 0.31) * (1.0 - smoothstep(0.187, 0.193, sun));
    factory = district(factory, yard, t, -0.196, 14.0, 1.04);
    factory = tessellate(factory, vista + vec2f(0.0, 0.407), t, -0.079, drift.x);
    col = 0.18 * col + factory;
    var cubeShadow: f32 = length(vec2f(vista.x - drift.x, 4.87 * (vista.y + 0.842)));
    col *= 1.0 - 0.81 * bell(1.41 * cubeShadow);
    col += pigment(-0.194) * (0.13 + 0.41 * ridge(cos(3.0 * t))) * bell(16.7 * (cubeShadow - 0.64));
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
        var s: f32 = v.x - v.z + v.y;
        var contact: f32 = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        var diffuse: f32 = clamp(dot(n, key), 0.0, 1.0);
        var sheen: f32 = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        var specular: f32 = ridge(max(dot(v, key), 0.0));
        var cut: f32 = cell(2.13 * hit.y - 3.0 * t / TAU);
        var line: f32 = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        var shade: f32 = smoothstep(-0.97, 0.64, pos.z);
        var tint: f32 = 0.097 * s + 0.072 * sin(3.0 * t) + 0.16 * abs(n.y);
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
        col += 0.930 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        var tile: f32 = cell(5.0 * hit.y);
        var scan: f32 = bell(22.0 * tile) * (0.31 + 1.41 * ridge(cos(9.0 * pos.z + 6.0 * t)));
        col += pigment(0.31) * scan * (0.84 + treble);
        col *= 0.38 + 0.62 * smoothstep(0.49, 0.86, radius);
        // Angle-cut tiled cladding has inset luminous sockets.
        var panel: vec3f = vec3f(rot(pos.xy, 0.41 * sin(4.0 * t) + 0.6 * mid + 0.19), pos.z);
        panel = vec3f(panel.x, rot(panel.yz, 2.0 * t + 0.48));
        panel = vec3f(rot(panel.xz, 0.61 * sin(3.0 * t)), panel.y);
        var grid: vec3f = abs(fract(panel * 6.767 + vec3f(0.5)) - vec3f(0.5));
        var bevel: f32 = max(grid.x, max(grid.y, grid.z));
        var tracery: f32 = bell((bevel - 0.411) / (0.034 + 7.0 * pixel));
        var port: f32 = bell((length(grid) - 0.246) / (0.035 + 7.0 * pixel));
        var blink: f32 = ridge(cos(23.0 * hit.y - 7.0 * t));
        col *= 1.0 - 0.61 * tracery;
        col += pigment(0.621) * (0.15 + 2.6 * blink) * (0.43 * tracery + port);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.48 + 0.47 * blink;
        col += pigment(-0.178) * (0.84 * tracery + 0.56 * port) * (0.58 + diffuse);
        col = mix(haze, col * 0.72, coverage);
    }

    var truck: f32 = 0.211 * cos(t);
    var railX: f32 = abs(vista.x + truck);
    var slope: f32 = railX + 0.27 * vista.y;
    var gap: f32 = 1.571 - slope;
    var entryZ: f32 = clamp((gap - 0.074) / max(0.12, slope), 0.0, 0.104);
    var sideY: f32 = vista.y * (1.0 + entryZ);
    var sideD: f32 = max(gap - 0.074 - 0.104 * slope, -gap - 0.074);
    var girder: f32 = abs(gap) - 0.074;
    var strut: f32 = max(girder, abs(fract(4.2 * vista.y) - 0.5) - 0.47);
    var rail: f32 = bell(139.0 * (entryZ - 0.083)) + bell(131.0 * (entryZ - 0.01));
    var flange: f32 = abs(fract(4.2 * sideY) - 0.5);
    var oxidized: vec3f = pigment(-0.123) * (0.057 + 0.16 * rail + 0.085 * flange);
    oxidized += pigment(0.089) * (0.14 + 1.12 * ridge(cos(sideY * 7.9 + 3.0 * t))) * bell(108.0 * (entryZ - 0.041));
    col = mix(col, oxidized, 1.0 - smoothstep(-0.003,0.004,sideD));
    var rivet: f32 = bell(115.0 * length(vec2f(girder + 0.031, 0.237 * (fract(4.2 * vista.y) - 0.5))));
    var guide: f32 = bell(174.0 * (girder + 0.017));
    var iron: vec3f = pigment(-0.133) * (0.026 + 0.43 * bell(112.0 * strut));
    iron += pigment(-0.141) * ((0.51 + 1.43 * ridge(cos(12.0 * vista.y + t * 3.0))) * rivet + 0.28 * guide);
    col = mix(col, iron, 1.0 - smoothstep(-0.003, 0.004, strut));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
