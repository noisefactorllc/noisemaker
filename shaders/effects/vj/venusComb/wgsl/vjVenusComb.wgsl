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

fn angleOf(v: vec2f) -> f32 {
    return atan2(v.y, v.x + 0.000001);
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
    var q: vec3f = vec3f(rot(point.xy, mid * 1.02 + 0.54 * cos(3.0 * t) + 0.13), point.z);
    q = vec3f(q.x, rot(q.yz, 0.74 * cos(2.0 * t) + 0.18));
    var flex: f32 = q.y * 5.0 - 4.0 * t;
    var sweep: f32 = 0.176 + 0.114 * sin(3.0 * t);
    var platter: vec2f = q.xz - sweep * vec2f(cos(flex), 0.61 * sin(flex));
    var shelf: f32 = cell(q.y * 7.0) / 7.0;
    var disc: f32 = length(vec3f(platter, q.y)) - 0.85;
    var d: f32 = max(disc * 0.56, abs(shelf) - 0.012 - 0.018 * bass) - 0.014;
    var stripe: f32 = q.y + length(platter) + 0.045 * sin(5.0 * angleOf(platter) - 4.0 * t);
    return vec2f(d, stripe);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
fn seedAt(id: vec2f) -> f32 {
    var x: u32 = u32(i32(id.x)) * 1597334677u + u32(i32(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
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

// Intersect a tilted circular rail in its own moving frame.
fn gimbal(base: vec3f, p: vec2f, t: f32, tilt: f32, radius: f32, tint: f32, count: f32) -> vec3f {
    var roll: vec2f = rot(p, 0.41 * sin(t) + 0.15);
    var o: vec3f = vec3f(0.0,rot(vec2f(0.0,3.8),tilt));
    var r: vec3f = normalize(vec3f(roll.x,rot(vec2f(roll.y,-3.8),tilt)));
    if (rigChanged()) {
        var ringRight: vec3f = vec3f(1.0, 0.0, 0.0);
        var ringUp: vec3f = vec3f(0.0, cos(tilt), sin(tilt));
        var ringForward: vec3f = -normalize(o);
        o = rigOrigin(o, ringRight, ringUp, ringForward, 3.8);
        r = rigDirection(normalize(r * rigFov() + ringForward * dot(r, ringForward) * (1.0 - rigFov())), ringRight, ringUp, ringForward);
    }
    var depth: f32 = -o.z/min(-0.16,r.z);
    var hit: vec3f = o+r*depth;
    var width: f32 = 0.082+0.021*bass;
    for (var i: i32 = 0; i < 3; i++) {
        var axis: vec2f = hit.xy/max(length(hit.xy),0.00001);
        depth = dot(vec3f(axis*radius,0.0)-o,r);
        hit = o+r*depth;
    }
    var a: f32 = atan2(hit.y,hit.x+0.000001)+t;
    var row: f32 = fract(count*a/TAU+0.5)-0.5;
    var notch: f32 = smoothstep(0.34,0.44,abs(row));
    width *= 1.08-0.49*notch;
    var h: f32 = length(vec2f(length(hit.xy)-radius,hit.z));
    var offset: f32 = sqrt(max(0.0,width*width-h*h));
    hit -= offset*r;
    var axis: vec3f = vec3f(hit.xy/max(length(hit.xy),0.00001),0.0);
    var n: vec3f = (hit-axis*radius)/width;
    var az: f32 = atan2(hit.y,hit.x+0.000001)+t;
    var u: f32 = fract(count*az/TAU+0.5)-0.5;
    var crown: f32 = 1.0-smoothstep(0.28,0.37,abs(u));
    var spiral: f32 = atan2(n.z,dot(n,axis)+0.00001);
    var inlay: f32 = bell(10.0*sin(spiral*5.0+az*count));
    var lit: f32 = max(0.0,dot(n,normalize(vec3f(-0.62,0.86,0.61))));
    var spec: f32 = ridge(clamp(dot(n,normalize(vec3f(0.24,0.44,0.88))),0.0,1.0));
    var alloy: vec3f = pigment(tint)*(0.13+0.82*lit+0.79*inlay)*(0.21+0.79*crown);
    alloy += (vec3f(0.49)+pigment(tint+0.09))*(spec*spec+0.91*bell(24.0*u)*crown);
    var mask: f32 = 1.0-smoothstep(-0.005,0.005,h-width);
    return mix(base,alloy*(0.57+0.41*cos(az*3.0+t)),mask)+pigment(tint)*0.36*bell(22.0*(h-width));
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
    windowUV.x = windowUV.x * -1.14;

    var drift: vec2f = vec2f(0.42 * sin(2.0 * t), 0.036 * cos(3.0 * t));
    p -= drift;
    var lens: f32 = 2.94 + 0.19 * sin(4.0 * t);
    var ray: vec3f = normalize(vec3f(p, -lens));
    var origin: vec3f = vec3f(0.0, 0.0, 3.55);
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3f(ray.xy * rigFov(), ray.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0));
    }
    var reach: f32 = 1.43;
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
    // Lit pleats bend in the opposite direction to the vinyl.
    var velvet: vec2f = p + 0.63 * drift;
    var foldLine: f32 = 3.1 * velvet.x + 0.32 * sin(2.6 * velvet.y + 3.0 * t) + 2.0 * t / TAU;
    var edge: f32 = cell(foldLine);
    var curtain: f32 = 0.22 + 0.38 * cos(TAU * edge) + 0.63 * bell(6.4 * edge);
    var spill: f32 = 0.28 + 0.72 * ridge(cos(2.8 * velvet.x + 1.2 * velvet.y - 2.0 * t));
    col = pigment(-0.24 + 0.08 * velvet.y) * (0.088 + 0.36 * curtain * spill);
    col += pigment(0.15) * (0.09 + 0.74 * spill) * bell(16.0 * (edge + 0.19));
    col += pigment(0.045) * 0.29 * bell(3.5 * velvet.y);
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    // Fluted copper follows a curved wall behind the floating vinyl.
    var sight: vec3f = normalize(vec3f(vista-0.33*drift,-1.31));
    var wallDist: f32 = 2.79/max(length(sight.xz),0.04);
    var wall: vec3f = sight*wallDist;
    if (rigChanged()) {
        var wallEye: vec3f = vec3f(0.0);
        wallEye = rigOrigin(wallEye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0), 3.3);
        sight = rigDirection(normalize(vec3f(sight.xy * rigFov(), sight.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0));
        var aWall: f32 = max(0.0001, dot(sight.xz, sight.xz));
        var bWall: f32 = dot(wallEye.xz, sight.xz);
        var cWall: f32 = dot(wallEye.xz, wallEye.xz) - 2.79 * 2.79;
        wallDist = max(0.0, sqrt(max(0.0, bWall * bWall - aWall * cWall)) - bWall) / aWall;
        wall = wallEye + sight * wallDist;
    }
    var arc: f32 = atan2(wall.x,-wall.z)+0.23*sin(2.0*t);
    var bay: f32 = cell(arc*8.1);
    var seamGap: f32 = abs(bay)-0.422;
    var rib: f32 = sqrt(max(0.0,1.0-4.0*bay*bay));
    var nWall: vec3f = normalize(vec3f(bay*1.68,0.026,rib+0.025));
    var sheen: f32 = ridge(max(0.0,dot(nWall,normalize(vec3f(0.43*sin(t),0.09,1.0)))));
    var fan: f32 = bell((wall.x-0.82*sin(t)-wall.y)*1.61);
    var pressure: f32 = 0.5+0.5*cos(8.4*wall.y+3.0*t+sin(arc*5.0));
    var stage: vec3f = pigment(-0.181+0.104*bay)*(0.061+0.27*rib+0.24*sheen)*curtain;
    stage += pigment(0.087)*(0.13+0.71*pressure)*bell(43.0*seamGap);
    stage += pigment(0.16)*bell(13.0*(wall.y-1.44+0.21*sheen))*(0.25+0.63*treble);
    stage = gimbal(stage,vista+vec2f(0.0,-0.93),-t,0.91+0.094*sin(t),0.91,0.172,42.0);
    col = tessellate(stage, vista + vec2f(0.0, 0.43), t, -0.126, drift.x) + col * 0.36;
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
        var s: f32 = v.y - v.z * 0.77;
        var contact: f32 = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        var diffuse: f32 = clamp(dot(n, key), 0.0, 1.0);
        var sheen: f32 = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        var specular: f32 = ridge(max(dot(v, key), 0.0));
        var cut: f32 = cell(2.4 * hit.y + 4.0 * t / TAU);
        var line: f32 = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        var shade: f32 = smoothstep(-0.97, 0.64, pos.z);
        var tint: f32 = 0.114 * pos.y + 0.093 * sin(6.0 * hit.y + 3.0 * t) - 0.072 * s;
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
        col *= 0.390 + 0.22 * diffuse;
        col += 1.220 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        var grooves: f32 = bell(8.0 * cell(15.0 * hit.y));
        var azimuth: f32 = angleOf(pos.xy);
        var glint: f32 = ridge(cos(3.0 * azimuth + 5.0 * t));
        col += pigment(0.14) * (0.6 + 1.61 * treble) * (0.28 + glint) * (0.41 + grooves);
        col += vec3f(0.62 * glint * grooves);
        // A second reflection sweeps through the concentric press marks.
        var stepLight: f32 = cell(7.8 * hit.y - 0.11 * s);
        var lacquer: f32 = bell((abs(stepLight) - 0.341) / (0.04 + 9.0 * pixel));
        var band: f32 = bell((v.z + 0.66 * v.y - 0.26 * sin(3.0 * t)) / aperture);
        col *= 0.46 + 0.54 * smoothstep(-0.41, 0.17, n.y);
        col += pigment(0.57) * lacquer * (0.12 + 1.26 * band);
        col += vec3f(0.5 * lacquer * glint + 1.13 * band * glint);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.52 + 0.44 * smoothstep(-0.34, 0.63, n.y);
        col += pigment(-0.119) * (0.66 + 1.73 * fan) * lacquer * (rim + 0.4);
        col = mix(haze, col * 0.72, coverage);
    }

    var disc: vec2f = vec2f(vista.x - drift.x, 6.87 * (vista.y + 0.887));
    var platter: f32 = length(disc);
    var rimTop: f32 = bell(47.0 * (platter - 0.887));
    var rimFoot: f32 = bell(52.0 * (length(disc + vec2f(0.0, 0.35)) - 0.887));
    var album: f32 = bell(9.4 * sin(35.7 * platter));
    var vinyl: vec3f = pigment(-0.243) * (0.087 + album * 0.33 + 0.85 * fan + 0.114 * cos(3.6 * disc.x - 2.0 * t));
    var distanceToDisc: f32 = min(platter, length(disc + vec2f(0.0, 0.31)));
    var visibility: f32 = 1.0 - smoothstep(-0.087, 0.19, disc.y);
    col = mix(col, vinyl, visibility * (1.0 - smoothstep(0.873, 0.907, distanceToDisc)));
    col += pigment(0.084) * (rimTop * (0.51 + 1.79 * fan) + 0.67 * rimFoot) * visibility;

    // Defocus increases as the nearest motes sweep across the focal plane.
    var nearWindow: vec2f = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2f(windowUV.x / -1.14, windowUV.y), 2.94 + 0.19 * sin(4.0 * t), 2.9) * vec2f(-1.14, 1.0); }
    var farWindow: vec2f = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2f(windowUV.x / -1.14, windowUV.y), 2.94 + 0.19 * sin(4.0 * t), 4.35) * vec2f(-1.14, 1.0); }
    var flowUV: vec2f = nearWindow + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2f(0.57 * sin(t), 0.26 * cos(t)), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
