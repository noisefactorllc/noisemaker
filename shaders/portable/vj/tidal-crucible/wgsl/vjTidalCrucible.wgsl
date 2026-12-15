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
    var q: vec3f = vec3f(rot(point.xy, t + mid * 0.83), point.z);
    q = vec3f(q.x, rot(q.yz, 0.69 * cos(2.0 * t) + 0.38));
    var swirl: vec3f = vec3f(rot(q.xy, 3.0 * t + 1.42 * mid), q.z);
    swirl = vec3f(swirl.x, rot(swirl.yz, t + 0.25));
    var iris: vec3f = vec3f(rot(q.xy, -2.0 * t), q.z);
    iris = vec3f(iris.x, rot(iris.yz, 4.0 * t));
    var swell: f32 = 0.047 * sin(5.0 * t);
    var a: f32 = length(vec2f(length(q.xy) - 0.84, q.z)) - 0.076;
    var b: f32 = length(vec2f(length(swirl.yz) - 0.595 - swell, swirl.x)) - 0.08;
    var c: f32 = length(vec2f(length(iris.zx) - 0.319 + swell, iris.y)) - 0.064;
    var d: f32 = min(min(a, b), c) - 0.037 * bass;
    var stripe: f32 = q.x + q.y - q.z;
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

// Project a series of ridges through moving haze. Near spires cross the distant light.
fn basin(uv: vec2f, t: f32, tint: f32, horizon: f32, spires: f32) -> vec3f {
    var path: f32 = 0.67 * sin(t + 0.00) + 0.14 * cos(2.0 * t);
    var sky: vec2f = vec2f(uv.x + 0.14 * path, uv.y - horizon);
    var lamp: vec2f = sky - vec2f(0.77 + 0.34 * sin(t), 0.41 + 0.09 * cos(2.0 * t));
    var ray: f32 = length(lamp);
    var wisps: f32 = vaporAt(sky * vec2f(1.81, 8.14) + vec2f(0.32 * cos(t), 0.24 * sin(t)));
    var sun: f32 = 1.0 - smoothstep(0.146, 0.155, ray);
    var glowColor: vec3f = pigment(tint + 0.33) + vec3f(0.23, 0.12, 0.09);
    var air: vec3f = pigment(tint) * (0.028 + 0.52 * bell(2.76 * sky.y) * (0.38 + wisps));
    air += glowColor * (2.77 * sun + 1.4 * bell(3.3 * ray) + 0.31 * bell(24.0 * lamp.y)) * (0.15 + 1.19 * wisps);
    air += pinlights(sky, 13.0, t, tint, 0.0) * smoothstep(0.13, 0.92, sky.y);
    for (var j: i32 = 0; j < 4; j++) {
        var z: f32 = f32(j) / 3.0;
        var x: f32 = uv.x + (0.21 + z * z) * path + 18.16 * z;
        var stepX: f32 = 15.0 - z * 10.0;
        var hill: f32 = 0.0;
        var amp: f32 = 0.31 + 0.13 * z;
        for (var k: i32 = 0; k < 6; k++) {
            hill += amp * abs(2.0 * densityAt(vec2f(x, z + 0.57)) - 1.0);
            x = x * 2.13 + 9.14;
            amp *= 0.54;
        }
        var column: f32 = (uv.x + path * (0.21 + z * z)) * stepX;
        var height: f32 = seedAt(vec2f(floor(column), 17.0 + f32(j)));
        var y: f32 = sky.y + 0.23 * z + 0.09 - hill;
        var tower: f32 = abs(fract(column + 0.17 * y) - 0.5) - 0.21 * height;
        var cut: f32 = min(y, max(tower / stepX, sky.y - spires * height * height * height + 0.31 * z));
        var fade: f32 = 0.72 - 0.63 * z;
        var edge: f32 = bell(112.0 * cut);
        var strata: f32 = densityAt(vec2f(x * 0.041, y * 87.0));
        var rock: vec3f = pigment(tint + 0.073) * (fade * 0.54 + 0.21 * strata * strata + 0.019);
        rock += glowColor * (0.16 + edge * 0.36) * bell(2.3 * ray) * fade;
        var lit: f32 = smoothstep(0.84, 0.93, seedAt(floor(vec2f(column * 12.0, sky.y * 123.0))));
        rock += glowColor * lit * (0.48 + treble) * smoothstep(0.027, 0.04, y);
        air = mix(air, rock, 1.0 - smoothstep(-0.004, 0.002, cut));
        air += glowColor * edge * strata * 0.22;
    }
    return air;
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
    windowUV.x = windowUV.x * 1.38;

    var drift: vec2f = vec2f(0.23 * sin(2.0 * t), 0.11 + 0.041 * cos(4.0 * t));
    p -= drift;
    var lens: f32 = 2.96 + 0.25 * sin(3.0 * t);
    var ray: vec3f = normalize(vec3f(p, -lens));
    var origin: vec3f = vec3f(0.0, 0.0, 3.55);
    var reach: f32 = 1.23;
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
    // Thin bands of reflected fire track the rotating gimbal.
    var sea: vec2f = p + 0.73 * drift;
    var tide: f32 = sea.y + 0.51;
    var ripple: f32 = 0.038 * sin(41.0 * tide + 4.6 * sea.x + 4.0 * t) + 0.013 * sin(82.0 * tide - 5.0 * t);
    var mirror: f32 = length(vec2f(sea.x + 2.0 * ripple, tide * 1.48 + ripple));
    var lava: f32 = bell((mirror - 0.76 + 0.15 * sin(4.0 * t)) * 12.0);
    col = pigment(0.22) * (0.059 + 0.27 * bell(tide * 2.18));
    col += pigment(0.62) * (0.14 + 1.43 * lava) * (1.0 - smoothstep(-0.06, -0.01, tide));
    col += pigment(0.07) * (0.15 + 0.64 * glow) * bell(24.0 * tide) * bell(sea.x);
    col += pigment(0.48) * (0.35 + 1.5 * ridge(cos(5.0 * t))) * bell(6.2 * length(p));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    // The molten rings are suspended over a storm surge.
    var tideSky: vec3f = basin(windowUV, t, 0.116, -0.51, 0.31);
    var mist: f32 = vaporAt(2.36 * vista + vec2f(0.97 * cos(t), 1.18 * sin(t)));
    var flash: f32 = ridge(cos(6.0 * t));
    var lightning: f32 = bell(113.0 * (vista.x + 0.81 + 0.64 * mist - 0.19 * vista.y));
    tideSky += pigment(0.169) * (0.091 + 0.72 * flash) * mist;
    tideSky += vec3f((0.32 + 5.4 * flash) * lightning);
    var beacon: vec2f = vista - vec2f(-1.19 + 0.092 * cos(t), 0.364);
    var column: f32 = max(abs(beacon.x) - 0.059 + 0.081 * beacon.y, beacon.y);
    var gallery: f32 = max(abs(beacon.x) - 0.117, abs(beacon.y + 0.049) - 0.013);
    var roof: f32 = max(abs(beacon.x) + 1.21 * beacon.y - 0.164, 0.051 - beacon.y);
    var tower: f32 = min(min(column, roof), gallery);
    var panes: f32 = max(abs(beacon.x) - 0.062, abs(beacon.y - 0.008) - 0.041);
    var paint: f32 = step(0.52, fract(beacon.y * 4.76 + beacon.x));
    var glass: f32 = bell(15.0 * sin(71.0 * beacon.x - 0.94));
    var stone: vec3f = pigment(0.28 - 0.23 * paint) * (0.04 + 0.31 * paint + 0.36 * bell(125.0 * tower)) * smoothstep(-0.138, 0.12, beacon.x);
    tideSky = mix(tideSky, stone, 1.0 - smoothstep(-0.003, 0.005, tower));
    var lantern: vec3f = pigment(-0.311) + vec3f(0.33);
    tideSky += lantern * (1.82 - glass) * (1.0 - smoothstep(-0.003, 0.005, panes));
    var lampRay: f32 = beacon.y - beacon.x * (0.076 + 0.29 * sin(2.0 * t));
    var hazeRay: f32 = bell(lampRay / (0.034 + 0.15 * abs(beacon.x))) * smoothstep(0.0, 0.19, beacon.x);
    tideSky += lantern * (1.52 * bell(9.72 * length(beacon)) + hazeRay * (0.26 + 0.81 * mist) * bell(1.23 * beacon.x));
    col = inlet(tideSky, vista + vec2f(0.0, 0.28), t, -0.382, drift.x) + 0.48 * col;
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
        var s: f32 = v.z - v.y * 0.38;
        var contact: f32 = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        var diffuse: f32 = clamp(dot(n, key), 0.0, 1.0);
        var sheen: f32 = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        var specular: f32 = ridge(max(dot(v, key), 0.0));
        var cut: f32 = cell(2.7 * hit.y - 5.0 * t / TAU);
        var line: f32 = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        var shade: f32 = smoothstep(-0.97, 0.64, pos.z);
        var tint: f32 = 0.05 * s - 0.42 * (1.0 - smoothstep(0.36, 0.75, radius));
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
        col *= 0.470 + 0.22 * diffuse;
        col += 1.380 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        var copper: f32 = 1.0 - smoothstep(0.36, 0.75, radius);
        var scroll: f32 = ridge(cos(32.0 * hit.y + 7.0 * t));
        col += pigment(0.64) * (0.31 + 0.88 * scroll) * copper * (1.0 + treble);
        col += vec3f(0.65 * bell(21.0 * (s - 0.36)) * (0.55 + diffuse));
        // Slotted bands mark the moving tangent planes.
        var notch: f32 = cell(7.18 * hit.y + 0.12 * v.y);
        var slot: f32 = 1.0 - smoothstep(0.05, 0.096 + 10.0 * pixel, abs(notch));
        var lip: f32 = bell((abs(notch) - 0.125) / (0.038 + 7.0 * pixel));
        var steel: f32 = bell(6.0 * v.z - 2.15 * sin(3.0 * t));
        col *= 1.0 - 0.69 * slot;
        col += pigment(-0.22) * (0.14 + 0.6 * steel) * lip;
        col += vec3f(0.29 * steel + 0.98 * scroll * lip);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.54 + 0.42 * steel;
        col += pigment(0.146) * (0.28 + 1.76 * flash) * (rim * rim + mist * lip);
        col = mix(haze, col * 0.72, coverage);
    }

    var spray: f32 = densityAt(vista * vec2f(6.28, 13.0) + vec2f(sin(t), cos(2.0 * t)));
    var breakers: f32 = vista.y + 1.107 - 0.31 * spray - 0.12 * sin(9.0 * vista.x + 4.0 * t);
    col = mix(pigment(0.176) * 0.076, col, smoothstep(-0.007, 0.032, breakers));
    col += (vec3f(0.28) + pigment(0.054)) * bell(52.0 * breakers) * (0.33 + 1.54 * spray);

    // Defocus increases as the nearest motes sweep across the focal plane.
    var flowUV: vec2f = windowUV + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
