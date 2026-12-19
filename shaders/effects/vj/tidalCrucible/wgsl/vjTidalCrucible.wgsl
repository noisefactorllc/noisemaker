@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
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

// Return the conservative step and the surface coordinate used by the moving inlay.
fn field(point: vec3f, t: f32) -> vec2f {
    var q: vec3f = vec3f(rot(point.xy, 0.24f * 0.83 + 0.19 * sin(2.0 * t)), point.z);
    q = vec3f(q.x, rot(q.yz, 0.69 * cos(2.0 * t) + 0.38));
    var swirl: vec3f = vec3f(rot(q.xy, 1.17 * sin(t) + 1.42 * 0.24f), q.z);
    swirl = vec3f(swirl.x, rot(swirl.yz, 1.37 * sin(2.0 * t + 0.37 * sin(t)) + 0.25));
    var iris: vec3f = vec3f(rot(q.xy, -1.21 * sin(t + 0.5 * sin(2.0 * t))), q.z);
    iris = vec3f(iris.x, rot(iris.yz, 1.37 * sin(3.0 * t)));
    var swell: f32 = 0.061 * sin(4.0 * t - dot(q, vec3f(1.92, -1.71, 0.61)));
    var a: f32 = length(vec2f(length(q.xy) - 0.84, q.z)) - 0.076;
    var b: f32 = length(vec2f(length(swirl.yz) - 0.595 - swell, swirl.x)) - 0.08;
    var c: f32 = length(vec2f(length(iris.zx) - 0.319 + swell, iris.y)) - 0.064;
    var d: f32 = min(min(a, b), c) - 0.037 * 0.18f;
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

fn stormWake(q: vec2f, t: f32) -> f32 {
    var swell: f32 = sin(2.1*q.y+0.78*sin(2.0*q.x-2.0*t)+3.0*t);
    return (0.082+0.048*0.18f)*swell+0.047*cos(3.4*q.x+3.71*q.y-4.0*t)+0.018*sin(8.7*q.x-7.1*q.y-6.0*t);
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
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3f(ray.xy * rigFov(), ray.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0));
    }
    var reach: f32 = 1.23;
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
    var stormWindow: vec2f = vista;
    if (rigChanged()) { stormWindow = rigLayerUV(vista, 2.96 + 0.25 * sin(3.0 * t), 18.0); }
    var mist: f32 = vaporAt(2.36*stormWindow+vec2f(0.97*cos(t-1.91*stormWindow.y),1.18*sin(2.0*t+1.61*stormWindow.x)));
    var flash: f32 = ridge(cos(6.0*t));
    var lightning: f32 = bell(113.0*(stormWindow.x+0.81+0.64*mist-0.19*stormWindow.y));
    var tideSky: vec3f = pigment(0.169)*(0.091+0.72*flash)*mist+vec3f((0.32+5.4*flash)*lightning);
    var elev: f32 = vista.y+0.28+0.035*sin(t);
    tideSky += pigment(0.074)*(0.13+0.83*mist)*bell(3.0*elev);
    if (elev<-0.01) {
        var v: vec2f = vec2f(vista.x,1.57);
        var d: f32 = -0.64/elev;
        var hull: vec2f = vec2f(0.19*sin(2.0*t),0.57*cos(t));
        for (var j: i32 = 0; j < 4; j++) {
            var h: f32 = stormWake(v*d+hull,t)*smoothstep(0.06,0.47,-elev);
            d = mix(d,(h-0.64)/elev,0.71);
        }
        var q: vec2f = v*d+hull;
        var height: f32 = stormWake(q,t);
        var grad: vec2f = vec2f(stormWake(q+vec2f(0.03,0.0),t),stormWake(q+vec2f(0.0,0.03),t))-vec2f(height);
        var n: vec3f = normalize(vec3f(-grad.x,0.03,-grad.y));
        var reflection: vec3f = reflect(normalize(vec3f(v.x,elev,v.y)),n);
        var band: f32 = bell(14.0*(length(reflection.xy-vec2f(drift.x,0.71))-0.39));
        var foam: f32 = smoothstep(0.049,0.135,height)*densityAt(17.1*q);
        var surface: vec3f = pigment(0.177)*(0.17+0.56*abs(reflection.y));
        surface += pigment(0.621)*(0.23+2.8*band)*bell(1.44*reflection.x);
        surface += vec3f(0.46,0.86,0.98)*(1.96+flash)*foam;
        tideSky = mix(tideSky,surface,smoothstep(0.018,0.21,-elev));
    }
    col = tideSky+0.56*col;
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
        var s: f32 = v.z - v.y * 0.38;
        var contact: f32 = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        var diffuse: f32 = clamp(dot(n, key), 0.0, 1.0);
        var sheen: f32 = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        var specular: f32 = ridge(max(dot(v, key), 0.0));
        var cut: f32 = cell(2.7 * hit.y - 5.0 * t / TAU);
        var line: f32 = bell(cut / (0.019 + 0.048 * 0.16f + 3.4 * pixel));
        var shade: f32 = smoothstep(-0.97, 0.64, pos.z);
        var tint: f32 = 0.05 * s - 0.42 * (1.0 - smoothstep(0.36, 0.75, radius));
        col = pigment(tint) * (0.19 + 0.78 * diffuse + 1.74 * sheen);
        col += pigment(tint + 0.25 + 0.06 * s) * (1.91 * rim * rim + (1.58 + 1.39 * 0.16f) * line);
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
        col += pigment(0.64) * (0.31 + 0.88 * scroll) * copper * (1.0 + 0.16f);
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

    // Defocus increases as the nearest motes sweep across the focal plane.
    var nearWindow: vec2f = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2f(windowUV.x / 1.38, windowUV.y), 2.96 + 0.25 * sin(3.0 * t), 2.9) * vec2f(1.38, 1.0); }
    var farWindow: vec2f = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2f(windowUV.x / 1.38, windowUV.y), 2.96 + 0.25 * sin(3.0 * t), 4.35) * vec2f(1.38, 1.0); }
    var flowUV: vec2f = nearWindow + vec2f(0.23 * sin(t - 1.71 * nearWindow.y), 0.19 + 0.07 * cos(2.0 * t));
    var motes: f32 = 0.46 + 0.64 * 0.16f + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2f(0.0, 0.26), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
