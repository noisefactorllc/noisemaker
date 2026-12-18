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

fn angleOf(v: vec2f) -> f32 {
    return atan2(v.y, v.x + 0.000001);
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

// Surface distance, inlay coordinate and material mask.
fn field(atPoint: vec3f, t: f32) -> vec3f {
    var z: f32 = TAU * atPoint.z;
    var offset: vec2f = vec2f(0.244 * cos(z / 6.0), 0.194 * sin(z / 6.0));
    var q: vec2f = atPoint.xy - offset;
    var a: f32 = angleOf(q);
    var r: f32 = length(q);
    var curl: f32 = 7.0 * a + z / 3.0 + (0.74 + 0.88 * mid) * sin(z / 6.0 + t);
    var ridgeWave: f32 = cos(curl);
    var pulseWave: f32 = cos(z + 0.72 * ridgeWave);
    var constrict: f32 = 0.09 * cos(z / 2.0 - 2.0 * t);
    var lumen: f32 = 0.95 - 0.145 * bass + 0.127 * ridgeWave + 0.062 * pulseWave + constrict;
    var d: f32 = (lumen - r) * 0.41;
    // Seed chambers form in the furrows between the turning flutes.
    var pocket: vec2f = vec2f(cell(curl / TAU - 0.5) * 0.68, cell(atPoint.z + 0.034 * ridgeWave));
    var chamber: f32 = length(vec3f(pocket, r - 0.731 + 0.108 * bass)) - 0.107;
    var halo: f32 = length(vec2f(length(pocket) - 0.153, r - 0.746 + 0.106 * bass)) - 0.021;
    d = min(d, min(chamber, halo) * 0.61);
    var mark: f32 = 0.53 * ridgeWave + 0.146 * sin(z - curl) + 0.19 * pulseWave;
    return vec3f(d, mark, 0.5 + 0.5 * ridgeWave);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    var run: f32 = (12.0 * t + 1.25 * sin(3.0 * t)) / TAU;
    var orbit: vec2f = vec2f(cos(TAU * run / 6.0), sin(TAU * run / 6.0));
    var origin: vec3f = vec3f(0.35 * orbit, run);
    var view: vec2f = p + vec2f(-orbit.y, orbit.x) * 0.193 - orbit * 0.11;
    var rd: vec3f = normalize(vec3f(view, 1.15));
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 2.0);
        rd = rigDirection(normalize(vec3f(rd.xy * rigFov(), rd.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var travel: f32 = 0.055;
    var haze: f32 = 0.0;
    var pixel: f32 = 0.0;
    var pos: vec3f = vec3f(0.0);
    var hit: vec3f = vec3f(1.0);
    for (var i: i32 = 0; i < 67; i++) {
        pos = origin + rd * travel;
        pixel = max(0.00078, 1.38 * travel / (resolution.y * zoom));
        hit = field(pos, t);
        if (hit.x < 0.49 * pixel || travel > 11.0) { break; }
        var stride: f32 = max(0.34 * pixel, hit.x * 0.94);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    var fog: f32 = exp(-0.32 * travel);
    col = pigment(0.088) * (0.02 + 0.47 * haze * glow);
    col += pigment(0.168) * 0.39 * bell(length(view + orbit * 0.13) * 4.6) * (1.0 - fog);
    if (travel < 11.0 && hit.x < 1.34 * pixel) {
        var coverage: f32 = 1.0 - smoothstep(0.49, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        var e: vec2f = vec2f(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        var grad: vec3f = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        var normal: vec3f = grad / max(0.000001, length(grad));
        var contact: f32 = clamp(field(pos + normal * 0.118, t).x / 0.089, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(0.63 * sin(2.0 * t), -0.76, -0.58));
        var diffuse: f32 = max(0.0, dot(normal, key));
        var facing: f32 = clamp(dot(normal, -rd), 0.0, 1.0);
        var rim: f32 = (1.0 - facing) * (1.0 - facing);
        var reflection: vec3f = reflect(rd, normal);
        var specular: f32 = ridge(dot(reflection, key));
        var sheen: f32 = bell(6.7 * (reflection.y - 0.51));
        var mark: f32 = hit.y;
        var material: f32 = hit.z;
        var width: f32 = 0.023 + 0.019 * treble;
        var span: f32 = width + 1.16 * pixel / max(facing, 0.24);
        var seam: f32 = bell(cell(mark * 1.82 + 0.21) / span) * width / span;
        var grain: f32 = ridge(cos(mark * 61.0 + 3.0 * sin(18.0 * mark)));
        var vein: f32 = grain * (1.0 - smoothstep(0.006, 0.018, pixel));
        var patina: f32 = smoothstep(0.1, 0.75, material);
        var wave: f32 = ridge(cos(TAU * pos.z / 3.0 + 2.0 * t + 1.66 * mark));
        var surface: vec3f = mix(pigment(0.194), pigment(0.048), patina) * (0.17 + diffuse + 0.26 * sheen);
        surface *= 0.72 + 0.42 * vein + 0.38 * wave;
        surface += pigment(-0.074) * (0.21 * material + rim + 0.66 * wave);
        surface += (pigment(-0.229) + vec3f(0.31)) * (0.48 + 1.76 * wave) * seam;
        surface += vec3f(0.36 * sheen * sheen + 1.85 * specular * specular);

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        var bevelWidth: f32 = pixel / max(0.22, facing);
        var spreadLight: f32 = 0.014 + bevelWidth * 1.8;
        var stripPos: f32 = reflection.y - 0.142 * reflection.z - 0.37;
        var strip: f32 = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        var louvers: f32 = 0.54 + 0.46 * cos(36.0 * reflection.x) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(0.051) + vec3f(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        var rings: f32 = 3.0 * pos.z + 0.13 * sin(13.1 * pos.x - 2.2 * mark);
        var scales: f32 = bell(cell(rings) / (0.037 + bevelWidth * 2.9));
        var speckle: f32 = ridge(cos(37.0 * pos.y + 13.0 * mark + 1.1 * cos(TAU * rings)));
        surface *= 1.0 - 0.25 * scales;
        surface += pigment(-0.179) * (0.23 + 1.02 * wave) * speckle * (0.32 + 1.2 * scales);
        var axial: f32 = TAU * pos.z;
        var stalk: vec2f = pos.xy - vec2f(0.244 * cos(axial / 6.0), 0.194 * sin(axial / 6.0));
        var angle: f32 = angleOf(stalk);
        var trace: f32 = 7.0 * angle + axial / 3.0 + (0.74 + 0.88 * mid) * sin(axial / 6.0 + t);
        var chamber: vec2f = vec2f(cell(trace / TAU - 0.5) * 0.68, cell(pos.z + 0.034 * cos(trace)));
        var radius: f32 = length(chamber);
        var seamLight: f32 = bell(83.0 * (radius - 0.151));
        var filament: f32 = ridge(cos(6.0 * angleOf(chamber) + 13.0 * radius));
        var heat: f32 = 0.63 + 0.37 * cos(axial / 3.0 + 4.0 * t);
        var vessel: f32 = bell(10.6 * radius);
        surface *= 0.774 - 0.127 * vessel;
        surface += pigment(-0.277) * (seamLight * 0.86 + vessel * (0.76 + 0.93 * filament)) * heat;
        surface += (pigment(-0.187) + vec3f(0.63)) * bell(32.0 * radius) * (0.61 + 0.86 * heat);
        surface += pigment(0.158) * 0.37 * rim * (0.34 + filament);
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    var dustTint: vec3f = (pigment(-0.134) + vec3f(0.42)) * (0.68 + 1.46 * treble);
    for (var j: i32 = 0; j < 5; j++) {
        var planeZ: f32 = floor(origin.z) + 1.0 + f32(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        var depth: f32 = planeZ - origin.z;
        var layerIndex: f32 = floor(fract((planeZ + 0.25) / 12.0) * 12.0);
        var depthGate: f32 = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        var cloud: vec2f = origin.xy + (depth / rd.z) * rd.xy;
        var wind: vec2f = vec2f(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        var dustGrid: vec2f = cloud / 0.223 + 0.23 * wind;
        var tile: vec3f = vec3f(floor(dustGrid), layerIndex);
        var seed: vec3f = fract(tile * vec3f(0.173, 0.291, 0.443) + vec3f(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3f(7.15, 5.93, 12.4)));
        var speck: vec2f = (fract(dustGrid) - vec2f(0.18) - 0.64 * seed.xy) * 0.223;
        var dustRadius: f32 = 0.0047 * (0.53 + 0.92 * seed.z);
        var spread: f32 = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        var focus: f32 = dustRadius / (dustRadius + spread);
        var dist: f32 = (abs(speck.x) + abs(speck.y)) / (dustRadius + spread);
        var mote: f32 = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        var twinkle: f32 = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.43, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
