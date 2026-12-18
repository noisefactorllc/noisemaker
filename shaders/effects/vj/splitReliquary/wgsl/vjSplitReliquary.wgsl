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
    var q: vec3f = vec3f(rot(point.xy, t + 0.49 * sin(4.0 * t) + mid), point.z);
    q = vec3f(q.x, rot(q.yz, 2.0 * t + 0.47));
    var lift: f32 = 0.105 * (1.0 + sin(4.0 * t)) + 0.09 * bass;
    var a: vec3f = abs(q) - vec3f(lift);
    var shell: f32 = (a.x + a.y + a.z - 0.95) * 0.57735;
    var slot: f32 = 0.071 - min(min(a.x, a.y), a.z);
    var plates: f32 = max(abs(shell) - 0.088, slot) - 0.034;
    var core: f32 = length(q) - 0.29 - 0.082 * cos(4.0 * t);
    var d: f32 = min(plates, core);
    var stripe: f32 = max(a.x, max(a.y, a.z)) + 0.11 * length(q);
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

// The spherical surface bends a pair of moving furnace lights into a caustic.
fn glassMotes(view: vec2f, t: f32, tint: f32) -> vec3f {
    var result: vec3f = vec3f(0.0);
    for (var j: i32 = 0; j < 2; j++) {
        var layer: f32 = f32(j);
        var count: f32 = 3.0+2.0*layer;
        var density: f32 = 4.91-2.83*layer;
        var glassWindow: vec2f = view;
        if (rigChanged()) { glassWindow = rigLayerUV(view, 2.65 - 0.26 * sin(4.0 * t), 6.3 - 3.0 * layer); }
        var v: vec2f = rot(glassWindow, 3.34)*density+vec2f(0.47*sin(t+layer),count*t/TAU);
        var id: vec2f = vec2f(floor(v.x),floor(0.01+fract(floor(v.y)/count)*count));
        var r: f32 = seedAt(id);
        var q: f32 = seedAt(id-vec2f(3.0,23.0));
        var orbit: f32 = 2.0*t+6.28*r;
        var center: vec2f = vec2f(0.24+0.52*q,0.24+0.52*r)+0.083*vec2f(sin(orbit),cos(orbit));
        var delta: vec2f = fract(v)-center;
        var radius: f32 = 0.021+0.043*q*q+0.013*cos(orbit);
        var span: f32 = 1.7*density/(resolution.y*zoom);
        var d: f32 = length(delta);
        var edge: f32 = 1.0-smoothstep(radius-span,radius+span,d);
        if (edge>0.0) {
            var xy: vec2f = delta/max(d,radius);
            var front: f32 = sqrt(max(0.0,1.0-dot(xy,xy)));
            var normal: vec3f = vec3f(xy,front);
            var light: vec3f = normalize(vec3f(-0.72,0.68+0.17*sin(orbit),0.71));
            var bent: vec3f = refract(vec3f(0.0,0.0,-1.0),normal,0.64);
            var caustic: f32 = bell(14.0*(bent.x-bent.y-0.26));
            var glint: f32 = ridge(max(0.0,dot(light,normal)));
            var fresnel: f32 = (1.0-front)*(1.0-front);
            var glass: vec3f = pigment(tint+0.17*r+0.29*bent.y)*(0.12+1.78*fresnel+1.43*caustic);
            glass += vec3f(3.14*glint*glint+0.37*caustic);
            result += glass*edge*(0.24+1.63*ridge(cos(orbit))+0.33*treble)*q*q;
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
    windowUV.x = windowUV.x * -0.81;
    p *= 1.13;

    var drift: vec2f = vec2f(0.33 * cos(2.0 * t), 0.038 * sin(3.0 * t));
    p -= drift;
    var lens: f32 = 2.65 - 0.26 * sin(4.0 * t);
    var ray: vec3f = normalize(vec3f(p, -lens));
    var origin: vec3f = vec3f(0.0, 0.0, 3.55);
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3f(ray.xy * rigFov(), ray.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0));
    }
    var reach: f32 = 1.62;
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
    // The ray enters an octagonal chamber through rows of solid ribs.
    var shaft: vec2f = rot(vista-0.33*drift,0.18*sin(2.0*t));
    var sight: vec3f = normalize(vec3f(shaft,-1.07));
    var chamberEye: vec3f = vec3f(0.0);
    if (rigChanged()) {
        chamberEye = rigOrigin(chamberEye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0), 3.3);
        sight = rigDirection(normalize(vec3f(sight.xy * rigFov(), sight.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0));
    }
    var wallAngle: f32 = atan2(sight.y,sight.x+0.000001);
    var wallIndex: f32 = floor(wallAngle*8.0/TAU+0.5);
    var onward: vec2f = rot(sight.xy,-wallIndex*TAU/8.0);
    var rangeWall: f32 = 1.81/max(0.03,onward.x);
    var rangeRib: f32 = 1.54/max(0.03,onward.x);
    var startWall: vec2f = vec2f(0.0);
    if (rigChanged()) {
        startWall = rot(chamberEye.xy, -wallIndex * TAU / 8.0);
        rangeWall = (1.81 - startWall.x) / max(0.03, onward.x);
        rangeRib = (1.54 - startWall.x) / max(0.03, onward.x);
    }
    var advance: f32 = 4.0*t/TAU;
    if (rigChanged()) { advance -= chamberEye.z; }
    var offset: f32 = fract(-rangeRib*sight.z+advance);
    var frontDepth: f32 = rangeRib+(1.0-offset)/max(0.001,-sight.z);
    var innerDepth: f32 = mix(rangeRib,frontDepth,step(0.19,offset));
    var distanceHit: f32 = min(rangeWall,innerDepth);
    var arch: f32 = abs(distanceHit*onward.y);
    if (rigChanged()) { arch = abs(startWall.y + distanceHit * onward.y); }
    var track: f32 = -distanceHit*sight.z+advance;
    var recess: f32 = 1.81-distanceHit*onward.x;
    if (rigChanged()) { recess -= startWall.x; }
    var face: f32 = 1.0-smoothstep(0.0,0.019,min(recess,0.27-recess));
    var trim: f32 = bell(78.0*(recess-0.135));
    var sill: f32 = bell(51.0*cell(track-0.098));
    var block: f32 = bell(33.0*(abs(cell(4.0*arch))-0.42));
    var groove: f32 = bell(61.0*(arch-0.693));
    var granite: f32 = densityAt(vec2f(31.0*arch,3.7*sin(TAU*track)));
    var lamp: f32 = 0.5+0.5*cos(2.0*t+wallIndex*TAU/8.0);
    var stone: vec3f = pigment(0.162)*(0.109+0.19*granite+0.63*groove);
    stone *= 0.36+0.72*lamp+0.23*block;
    stone += pigment(0.229)*(sill*(0.13+0.72*lamp)+trim*(0.86+block));
    stone += (pigment(-0.071)+vec3f(0.14))*(0.19+0.52*treble)*block*(1.0-face);
    stone += pigment(0.097)*(0.38+0.93*lamp)*bell(71.0*(recess-0.238));
    var entryLight: f32 = bell(2.39*length(p));
    var ash: vec3f = pigment(0.17+0.051*cos(2.0*wallAngle))*(0.31+1.67*entryLight);
    col = mix(ash,stone,1.0-smoothstep(2.2,6.7,distanceHit));
    col += pigment(0.06)*(0.023+0.29*glow)*bell(closest*15.0)*smoothstep(0.0,0.24,entry);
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
        var s: f32 = v.z + 0.5 * v.x;
        var contact: f32 = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        var diffuse: f32 = clamp(dot(n, key), 0.0, 1.0);
        var sheen: f32 = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        var specular: f32 = ridge(max(dot(v, key), 0.0));
        var cut: f32 = cell(3.9 * hit.y - 3.0 * t / TAU);
        var line: f32 = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        var shade: f32 = smoothstep(-0.97, 0.64, pos.z);
        var tint: f32 = -0.094 + 0.087 * s - 0.074 * pos.x;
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
        col *= 0.280 + 0.22 * diffuse;
        col += 0.660 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        var heart: f32 = 1.0 - smoothstep(0.38, 0.45, radius);
        var fire: f32 = bell(5.0 * (radius - 0.48));
        col += pigment(0.217) * (0.43 + glow) * (2.9 * fire + 0.73 * sheen);
        col += pigment(0.165) * 0.92 * bell(58.0 * (abs(cut) - 0.158));
        // A recessed triangular channel carries short banks of pilot lights.
        var plate: vec3f = vec3f(rot(pos.xy, t + 0.49 * sin(4.0 * t) + mid), pos.z);
        plate = abs(vec3f(plate.x, rot(plate.yz, 2.0 * t + 0.47)));
        var margin: f32 = min(plate.x, min(plate.y, plate.z)) - 0.105 * (1.0 + sin(4.0 * t)) - 0.09 * bass;
        var trench: f32 = bell((margin - 0.128) / (0.014 + pixel));
        var recess: f32 = 1.0 - smoothstep(0.009, 0.019, abs(margin - 0.18));
        var studs: f32 = bell(cell(17.0 * hit.y) / (0.123 + 12.0 * pixel));
        col *= 1.0 - 0.83 * recess;
        col += pigment(0.258) * (trench * (0.21 + 3.8 * studs) + 1.49 * rim * rim) * (1.0 - heart);
        col += vec3f(1.24 * trench * studs);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.31 + 0.52 * heart + 0.29 * trench;
        col += pigment(0.201) * 2.46 * fire * rim;
        // Let the grain, terminator and reflected rim travel across the exposed core.
        var spin: vec3f = vec3f(rot(n.xz,2.0*t),n.y);
        var swirl: f32 = densityAt(3.7*spin.xy+vec2f(0.79*spin.z,2.31*spin.z));
        var arc: f32 = bell(6.0*sin(4.9*swirl+6.1*spin.z+3.0*t));
        var heartLight: vec3f = pigment(0.21+0.113*swirl)*(0.29+2.13*diffuse+0.73*arc);
        heartLight += vec3f(0.87,0.36,0.17)*(2.19*specular+0.71*diffuse*diffuse);
        heartLight += pigment(0.147)*(1.96*rim+0.26*swirl+glow*arc);
        col = mix(col,heartLight,heart);
        col = mix(haze, col * 0.72, coverage);
    }

    col += glassMotes(vista,t,0.233)*(0.17+0.56*abs(vista.y));

    // Defocus increases as the nearest motes sweep across the focal plane.
    var nearWindow: vec2f = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2f(windowUV.x / -0.81, windowUV.y), 2.65 - 0.26 * sin(4.0 * t), 2.9) * vec2f(-0.81, 1.0); }
    var farWindow: vec2f = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2f(windowUV.x / -0.81, windowUV.y), 2.65 - 0.26 * sin(4.0 * t), 4.35) * vec2f(-0.81, 1.0); }
    var flowUV: vec2f = nearWindow + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2f(0.57 * sin(t), 0.26 * cos(t)), -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
