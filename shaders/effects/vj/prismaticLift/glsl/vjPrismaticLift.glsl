#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float hue;
uniform float glow;
out vec4 fragColor;
uniform mat4 viewMatrix;
uniform float viewTanHalfFov;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
bool rigChanged() {
    return any(notEqual(viewMatrix[3].xyz, vec3(0.0, 0.0, -5.0))) ||
        any(notEqual(viewMatrix[0].xyz, vec3(1.0, 0.0, 0.0))) ||
        any(notEqual(viewMatrix[1].xyz, vec3(0.0, 1.0, 0.0))) ||
        any(notEqual(viewMatrix[2].xyz, vec3(0.0, 0.0, 1.0))) ||
        viewTanHalfFov != 0.5773502691896258;
}

float rigFov() {
    return viewTanHalfFov / 0.5773502691896258;
}

vec3 rigOrigin(vec3 eye, vec3 right, vec3 up, vec3 ahead, float focusDistance) {
    vec3 offset = -viewMatrix[3].xyz;
    vec3 position = vec3(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    vec3 shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

vec3 rigDirection(vec3 ray, vec3 right, vec3 up, vec3 ahead) {
    vec3 localRay = vec3(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    vec3 worldRay = vec3(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}


const float TAU = 6.28318530718;

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

float angleOf(vec2 v) {
    return atan(v.y, v.x + 0.000001);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float box(vec2 v, vec2 extent) {
    vec2 q = abs(v) - extent;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
}

vec2 fold(vec2 v, float count) {
    float a = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2(cos(a), abs(sin(a)));
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float ridge(float x) {
    float v = max(0.0, x);
    float v2 = v * v;
    return v2 * v2 * v2;
}

vec3 pigment(float tint) {
    vec3 dye = vec3(0.5) + 0.5 * cos(TAU * (vec3(hue + tint) + vec3(0.0, 0.67, 0.33)));
    return dye * dye + vec3(0.016, 0.008, 0.028);
}

// Surface distance, inlay coordinate and material mask.
vec3 field(vec3 atPoint, float t) {
    float z = atPoint.z;
    vec2 railPlane = rot(atPoint.xy, 0.21 * sin(t - z * TAU / 18.0) + 0.29 * 0.24 * sin(z * TAU / 9.0));
    vec2 s = fold(railPlane, 9.0);
    float r = length(railPlane);
    float dz = abs(cell(z));
    float rail = box(s - vec2(0.96, 0.0), vec2(0.069, 0.035)) - 0.018;
    vec2 cap = abs(s - vec2(0.94, 0.0));
    float crystal = max(cap.x, (0.52 + 0.17 * sin(2.0 * t - TAU * z / 6.0)) * cap.x + 0.87 * cap.y);
    float clasp = max(crystal + 0.36 * dz - 0.17 - 0.07 * 0.18, dz - 0.27);
    float truss = max(abs(r - 1.16) - 0.16, dz - 0.034);
    float cable = length(s - vec2(1.377, 0.312)) - 0.026;
    float gantry = max(abs(r - 1.445) - 0.121, abs(dz - 0.461) - 0.024);
    truss = min(truss, min(cable, gantry));
    // Inset bearing rings narrow the passage at each landing.
    float bearingZ = abs(cell(z / 3.0 - 0.5)) * 3.0;
    float band = max(abs(r - 0.796) - 0.046, bearingZ - 0.027);
    float bolt = length(vec3(s.x - 0.742, s.y - 0.144, bearingZ)) - 0.056;
    truss = min(truss, min(band, bolt));
    float d = min(min(rail, clasp), truss) - 0.009;
    float mark = min(abs(s.y - 0.039), abs(dz - 0.086));
    float kind = smoothstep(-0.02, 0.02, rail - clasp);
    return vec3(d, mark, mix(kind, 2.0, smoothstep(-0.02, 0.02, min(rail, clasp) - truss)));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Lean into the turn, with the car moving through a complete twist of the shaft.
    vec2 swing = vec2(0.68 + 0.32 * cos(t), 0.23 * sin(2.0 * t));
    vec3 origin = vec3(0.34 * swing, (18.0 * t + 1.15 * sin(3.0 * t)) / TAU);
    vec2 view = rot(p, 0.071 * sin(2.0 * t) + 0.16 * 0.24) - 0.24 * swing;
    vec3 rd = normalize(vec3(view, 1.16));
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 2.0);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    float travel = 0.055;
    float haze = 0.0;
    float pixel = 0.0;
    vec3 pos = vec3(0.0);
    vec3 hit = vec3(1.0);
    for (int i = 0; i < 67; i++) {
        pos = origin + rd * travel;
        pixel = max(0.00078, 1.38 * travel / (resolution.y * zoom));
        hit = field(pos, t);
        if (hit.x < 0.49 * pixel || travel > 11.0) { break; }
        float stride = max(0.34 * pixel, hit.x * 0.63);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    float fog = exp(-0.26 * travel);
    float vanishing = length(view);
    float rays = ridge(cos(9.0 * angleOf(view) + 3.0 * t));
    col = pigment(-0.125) * (0.012 + haze * 0.53 * glow);
    col += (pigment(-0.19) + vec3(0.32)) * (0.24 + 0.94 * rays) * bell(vanishing * 6.8) * (1.0 - fog);
    if (travel < 11.0 && hit.x < 1.34 * pixel) {
        float coverage = 1.0 - smoothstep(0.49, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        vec2 e = vec2(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        vec3 grad = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        vec3 normal = grad / max(0.000001, length(grad));
        float contact = clamp(field(pos + normal * 0.118, t).x / 0.089, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.56 + 0.31 * sin(t), 0.67, -0.45));
        float diffuse = max(0.0, dot(normal, key));
        float facing = clamp(dot(normal, -rd), 0.0, 1.0);
        float rim = (1.0 - facing) * (1.0 - facing);
        vec3 reflection = reflect(rd, normal);
        float specular = ridge(dot(reflection, key));
        float sheen = bell(6.7 * (reflection.y - 0.51));
        float mark = hit.y;
        float material = hit.z;
        float tint = 0.174 * cos(3.0 * angleOf(pos.xy) + TAU * pos.z / 6.0);
        float span = 0.004 + 0.006 * 0.16;
        float width = span + pixel * 0.74 / max(0.3, facing);
        float trace = bell(mark / width) * span / width;
        float sleeve = 1.0 - abs(1.0 - material);
        float collar = max(0.0, material - 1.0);
        float glint = bell(19.0 * (reflection.x + 0.29 * reflection.z));
        float scan = ridge(cos(TAU * pos.z / 3.0 + 2.0 * t));
        vec3 jewel = pigment(tint) * (0.18 + 1.35 * diffuse + 0.94 * sheen);
        jewel += pigment(tint + 0.25) * (0.25 + 1.8 * rim + 0.6 * scan);
        vec3 surface = jewel * (0.38 + 0.75 * sleeve - 0.31 * collar);
        surface += (vec3(0.54) + pigment(tint - 0.125)) * (0.75 + 2.4 * scan) * trace;
        surface += vec3(1.3 * specular + (0.31 + sleeve) * glint);
        float outer = smoothstep(1.296, 1.358, length(pos.xy));
        vec3 ringLight = mix(pigment(0.34), pigment(-0.161), outer);
        surface += ringLight * collar * (0.24 + 2.3 * scan) * (1.0 - 0.38 * outer);

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        float bevelWidth = pixel / max(0.22, facing);
        float spreadLight = 0.014 + bevelWidth * 1.8;
        float stripPos = reflection.x + 0.23 * reflection.y - 0.24;
        float strip = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        float louvers = 0.54 + 0.46 * cos(23.0 * reflection.y) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(-0.19) + vec3(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        float gasket = abs(cell(pos.z * 2.0));
        float ladder = bell((gasket - 0.14) / (0.021 + 2.0 * bevelWidth));
        float notch = ridge(cos(32.0 * pos.x + 17.0 * pos.y));
        surface *= 1.0 - 0.36 * ladder * (1.0 - sleeve);
        surface += (vec3(0.31) + pigment(-0.215)) * ladder * (0.51 + scan) * (0.22 + notch);
        float internal = reflection.y - 0.293 * reflection.z + 0.33;
        vec3 split = vec3(internal) + vec3(-0.041, 0.0, 0.036) * (0.26 + rim);
        surface += exp(-abs(split) * (1.0 / spreadLight)) * (0.19 + 1.2 * sleeve);
        float r = length(pos.xy);
        float deck = abs(cell(pos.z / 3.0 - 0.5)) * 3.0;
        float ring = (1.0 - smoothstep(0.065, 0.119, deck)) * (1.0 - smoothstep(0.846, 0.907, r));
        float chase = angleOf(pos.xy) / TAU + t / TAU;
        float dial = bell(17.0 * cell(chase * 36.0));
        float sweep = ridge(cos(3.0 * TAU * chase));
        float foundation = smoothstep(1.09, 1.29, r);
        float facets = ridge(cos(69.0 * pos.x - 24.0 * pos.y + 4.0 * TAU * pos.z));
        surface *= (0.694 - 0.19 * foundation) * (1.0 - 0.82 * ring);
        surface += (pigment(-0.227) + vec3(0.63)) * ring * (0.038 + 0.58 * dial + 0.39 * sweep);
        surface += pigment(0.293) * sleeve * 0.43 * facets * (0.36 + scan);
        surface += vec3(0.23, 0.34, 0.49) * foundation * bell(37.0 * cell(pos.z * 8.0));
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    vec3 dustTint = (pigment(-0.204) + vec3(0.42)) * (0.68 + 1.46 * 0.16);
    for (int j = 0; j < 5; j++) {
        float planeZ = floor(origin.z) + 1.0 + float(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        float depth = planeZ - origin.z;
        float layerIndex = floor(fract((planeZ + 0.25) / 18.0) * 18.0);
        float depthGate = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        vec2 cloud = origin.xy + (depth / rd.z) * rd.xy;
        vec2 wind = vec2(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        vec2 dustGrid = cloud / 0.223 + 0.23 * wind;
        vec3 tile = vec3(floor(dustGrid), layerIndex);
        vec3 seed = fract(tile * vec3(0.173, 0.291, 0.443) + vec3(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3(7.15, 5.93, 12.4)));
        vec2 speck = (fract(dustGrid) - vec2(0.18) - 0.64 * seed.xy) * 0.223;
        float dustRadius = 0.0054 * (0.53 + 0.92 * seed.z);
        float spread = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        float focus = dustRadius / (dustRadius + spread);
        float dist = (length(speck * vec2(0.73, 1.26))) / (dustRadius + spread);
        float mote = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        float twinkle = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.36, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
