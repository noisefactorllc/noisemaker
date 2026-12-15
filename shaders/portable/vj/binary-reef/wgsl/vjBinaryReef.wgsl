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

// Surface distance, inlay coordinate and material mask.
fn field(atPoint: vec3f, t: f32) -> vec3f {
    var z: f32 = atPoint.z * TAU;
    var tide: f32 = 0.177 * sin(z / 6.0) + 0.083 * cos(2.7 * atPoint.x + z / 3.0);
    var q: vec2f = atPoint.xy - vec2f(0.0, tide);
    var v: vec3f = vec3f(4.12 * q.x + 0.62 * sin(t), 4.36 * q.y, z);
    var pores: f32 = dot(sin(v), cos(v.yzx));
    var lip: f32 = 0.54 - abs(q.y) + 0.087 * sin(3.26 * q.x + z);
    var cavity: f32 = (abs(pores) - 0.32 - 0.194 * bass) * 0.087;
    var bevel: f32 = max(0.078 - abs(lip - cavity), 0.0);
    var d: f32 = max(lip, cavity) + 3.2 * bevel * bevel;
    var mark: f32 = 0.36 * q.x + 0.19 * cos(v.z) - 0.21 * sin(v.y) + 0.12 * pores;
    return vec3f(d, mark, smoothstep(-0.077, 0.03, cavity - lip));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    var run: f32 = (12.0 * t + 1.26 * sin(2.0 * t)) / TAU;
    var swim: vec2f = vec2f(0.75 * sin(2.0 * t), 0.17 * sin(run * TAU / 6.0) + 0.08 * cos(3.0 * t));
    var origin: vec3f = vec3f(swim, run);
    var view: vec2f = rot(p, 0.32 * cos(2.0 * t) - 0.19 + 0.35 * mid) - 0.28 * swim;
    var rd: vec3f = normalize(vec3f(view, 1.21));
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
        var stride: f32 = max(0.34 * pixel, hit.x * 0.737);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    var fog: f32 = exp(-0.338 * travel);
    var shoal: f32 = bell(7.8 * view.y);
    var shaft: f32 = ridge(cos(13.0 * view.x + 5.0 * view.y + 1.3 * sin(2.0 * t)));
    col = pigment(0.159) * (0.074 + 0.42 * haze * glow);
    col += pigment(0.065) * (0.54 + shaft * 0.29) * shoal * (1.0 - fog);
    if (travel < 11.0 && hit.x < 1.34 * pixel) {
        var coverage: f32 = 1.0 - smoothstep(0.49, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        var e: vec2f = vec2f(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        var grad: vec3f = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        var normal: vec3f = grad / max(0.000001, length(grad));
        var contact: f32 = clamp(field(pos + normal * 0.118, t).x / 0.089, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.56 + 0.31 * sin(t), 0.67, -0.45));
        var diffuse: f32 = max(0.0, dot(normal, key));
        var facing: f32 = clamp(dot(normal, -rd), 0.0, 1.0);
        var rim: f32 = (1.0 - facing) * (1.0 - facing);
        var reflection: vec3f = reflect(rd, normal);
        var specular: f32 = ridge(dot(reflection, key));
        var sheen: f32 = bell(6.7 * (reflection.y - 0.51));
        var mark: f32 = hit.y;
        var material: f32 = hit.z;
        var bank: f32 = smoothstep(-0.28, 0.28, pos.y);
        var span: f32 = 0.018 + 0.018 * treble;
        var width: f32 = span + 1.5 * pixel / max(facing, 0.28);
        var line: f32 = bell(cell(mark * 2.24) / width) * span / width;
        var cellLight: f32 = 0.5 + 0.5 * sin(TAU * pos.z / 3.0 - 2.0 * t + 4.0 * mark);
        var lattice: f32 = 0.54 + 0.46 * cos(12.7 * pos.x + 11.1 * pos.y + TAU * pos.z + t);
        var bubbles: f32 = ridge(lattice) * ridge(cellLight);
        var coral: vec3f = mix(pigment(-0.39), pigment(0.086), bank);
        var mineral: vec3f = mix(pigment(-0.266), pigment(-0.053), bank);
        var surface: vec3f = coral * (0.16 + 0.82 * diffuse + 0.54 * rim + 0.36 * cellLight);
        surface *= 1.13 - 0.52 * material;
        surface += mineral * (0.19 + 0.71 * sheen + rim + 1.6 * line) * (0.23 + cellLight);
        surface += (mineral + vec3f(0.82)) * bubbles * (0.46 + 2.27 * treble);
        surface += vec3f(0.68 * specular) + pigment(0.12) * 0.19 * rim;

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        var bevelWidth: f32 = pixel / max(0.22, facing);
        var spreadLight: f32 = 0.014 + bevelWidth * 1.8;
        var stripPos: f32 = reflection.x + 0.32 * reflection.z - 0.24;
        var strip: f32 = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        var louvers: f32 = 0.54 + 0.46 * cos(19.0 * reflection.y) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(-0.082) + vec3f(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        var shell: f32 = 5.0 * pos.x + 4.0 * pos.y + 0.21 * cos(2.0 * TAU * pos.z - 4.0 * mark);
        var reefCell: vec2f = vec2f(cell(shell), cell(4.0 * pos.z + 0.21 * sin(8.0 * mark)));
        var polyp: f32 = bell((length(reefCell) - 0.16) / (0.036 + 1.9 * bevelWidth));
        var flash: f32 = bell(length(reefCell) * 9.4);
        surface += mineral * (polyp + flash * 1.8) * (0.16 + cellLight) * (1.0 - smoothstep(0.01, 0.027, bevelWidth));
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    var dustTint: vec3f = (pigment(-0.06) + vec3f(0.42)) * (0.68 + 1.46 * treble);
    for (var j: i32 = 0; j < 5; j++) {
        var planeZ: f32 = floor(origin.z) + 1.0 + f32(j);
        var depth: f32 = planeZ - origin.z;
        var layerIndex: f32 = floor(fract((planeZ + 0.25) / 12.0) * 12.0);
        var depthGate: f32 = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        var cloud: vec2f = origin.xy + (depth / rd.z) * rd.xy;
        var wind: vec2f = vec2f(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        var dustGrid: vec2f = cloud / 0.143 + 0.23 * wind;
        var tile: vec3f = vec3f(floor(dustGrid), layerIndex);
        var seed: vec3f = fract(tile * vec3f(0.173, 0.291, 0.443) + vec3f(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3f(7.15, 5.93, 12.4)));
        var speck: vec2f = (fract(dustGrid) - vec2f(0.18) - 0.64 * seed.xy) * 0.143;
        var dustRadius: f32 = 0.0044 * (0.53 + 0.92 * seed.z);
        var spread: f32 = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        var focus: f32 = dustRadius / (dustRadius + spread);
        var dist: f32 = (length(speck)) / (dustRadius + spread);
        var mote: f32 = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        var twinkle: f32 = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.28, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
