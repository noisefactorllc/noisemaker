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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float box(vec2 v, vec2 extent) {
    vec2 q = abs(v) - extent;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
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
vec3 field(vec3 atPoint, float t, float pixel) {
    float z = atPoint.z;
    vec2 point = rot(atPoint.xy, (0.24 + 0.24 * 0.24) * sin(TAU * z / 8.0));
    vec2 a = abs(point);
    float bank = smoothstep(-0.12, 0.12, a.x - a.y);
    float cycle = cos(TAU * z / 4.0 + 3.0 * t + 1.14 * sin(t - TAU * z / 8.0)) * (2.0 * bank - 1.0);
    float wall = 1.15 - max(a.x, a.y) - 0.134 * 0.18;
    float u = min(a.x, a.y);
    // Test each scale only if its maximum extension can beat the current clearance.
    float extension = 0.342 + 0.124 * cycle;
    float mark = 1.0;
    vec2 local = vec2(u, z);
    vec2 b = fract(local + vec2(0.5)) - vec2(0.5);
    float face = box(b, vec2(0.193, 0.163));
    float d = min(wall, max(wall - extension, face) - 0.023);
    if (wall < d + 0.17) {
        mark = mix(mark, face, 1.0 - smoothstep(0.038, 0.066, max(wall - extension, face)));
        vec2 detailUV = fract(local * 3.0 + vec2(0.5)) - vec2(0.5);
        float detail = box(detailUV, vec2(0.193, 0.163));
        float cap = max(3.0 * wall - extension, detail) - 0.023;
        d = min(d, cap / 3.0);
        mark = mix(mark, detail, 1.0 - smoothstep(0.015, 0.043, cap));
        if (wall < d + 0.057) {
            vec2 inset = fract(local * 9.0 + vec2(0.5)) - vec2(0.5);
            float trim = box(inset, vec2(0.193, 0.163));
            float extent = extension * (1.0 - smoothstep(0.26, 0.52, 9.0 * pixel));
            float lip = max(9.0 * wall - extent, trim) - 0.023;
            d = min(d, lip / 9.0);
            mark = mix(mark, trim, 1.0 - smoothstep(0.015, 0.043, lip));
        }
    } else {
        mark = face;
    }
    // The pumping blocks slide through paired guide rails with recessed wheel hubs.
    float track = length(a - vec2(0.667, 0.667)) - 0.038;
    float collar = max(abs(cell(z - 0.31)) - 0.052, track - 0.056);
    float hub = length(b);
    float socket = max(hub - 0.084, 0.271 + 0.124 * cycle - wall);
    d = min(max(d, 0.0 - socket), min(track, collar));
    return vec3(d, mark, smoothstep(0.045, 0.189, wall));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    vec2 lurch = vec2(0.112 + 0.068 * cos(2.0 * t), 0.04 + 0.112 * sin(3.0 * t + 0.4));
    vec3 origin = vec3(lurch, (16.0 * t + 1.22 * sin(4.0 * t)) / TAU);
    vec2 view = rot(p, 0.078 * sin(2.0 * t) + 0.29 * 0.24) - 0.78 * lurch;
    vec3 rd = normalize(vec3(view, 1.28));
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 2.0);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    // The tallest cap clears this central cylinder.
    float travel = max(0.143, (0.517 - length(lurch)) / max(0.08, length(rd.xy)));
    float haze = 0.0;
    float pixel = 0.0;
    vec3 pos = vec3(0.0);
    vec3 hit = vec3(1.0);
    for (int i = 0; i < 53; i++) {
        pos = origin + rd * travel;
        pixel = max(0.00078, 1.38 * travel / (resolution.y * zoom));
        hit = field(pos, t, pixel);
        if (hit.x < 0.675 * pixel || travel > 9.04) { break; }
        float stride = max(0.34 * pixel, hit.x * 0.773);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    float fog = exp(-0.331 * travel) * (1.0 - smoothstep(7.7, 9.04, travel));
    float core = bell(22.0 * view.x) * bell(3.8 * view.y) + bell(3.8 * view.x) * bell(22.0 * view.y);
    col = pigment(-0.21) * (0.014 + 0.42 * haze * glow);
    col += pigment(-0.38) * (0.28 + core) * (1.0 - fog);
    if (travel < 9.04 && hit.x < 1.34 * pixel) {
        float coverage = 1.0 - smoothstep(0.675, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        vec2 e = vec2(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        vec3 grad = e.xyy * field(pos + e.xyy, t, pixel).x + e.yyx * field(pos + e.yyx, t, pixel).x
            + e.yxy * field(pos + e.yxy, t, pixel).x + e.xxx * field(pos + e.xxx, t, pixel).x;
        vec3 normal = grad / max(0.000001, length(grad));
        float contact = clamp(field(pos + normal * 0.118, t, pixel).x / 0.089, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.56 + 0.31 * sin(t), 0.67, -0.45));
        float diffuse = max(0.0, dot(normal, key));
        float facing = clamp(dot(normal, -rd), 0.0, 1.0);
        float rim = (1.0 - facing) * (1.0 - facing);
        vec3 reflection = reflect(rd, normal);
        float specular = ridge(dot(reflection, key));
        float sheen = bell(6.7 * (reflection.y - 0.51));
        float mark = hit.y;
        float material = hit.z;
        float lane = smoothstep(-0.05, 0.05, abs(pos.x) - abs(pos.y));
        float width = 0.007 + 0.16 * 0.005;
        float edge = width + pixel * 1.4;
        float border = bell((mark + 0.044) / edge) * width / edge;
        float port = bell((mark + 0.149) / edge) * width / edge;
        float chase = ridge(cos(TAU * pos.z / 4.0 + 3.0 * t + 1.14 * sin(t - TAU * pos.z / 8.0) + TAU * lane * 0.5));
        vec3 lamp = mix(pigment(-0.38), pigment(0.195), lane);
        vec3 plate = pigment(-0.042) * (0.13 + 0.56 * diffuse + 0.32 * sheen);
        vec3 surface = (plate + lamp * (0.21 * rim + 0.42 * diffuse)) * (0.21 + 0.88 * material);
        surface += lamp * (0.36 + 1.46 * chase) * (0.35 + 0.54 * material);
        surface += (lamp + vec3(0.48)) * (0.82 + 1.29 * chase) * (border + 1.36 * port);
        surface += vec3(0.66 * specular + 0.29 * sheen * material);

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        float bevelWidth = pixel / max(0.22, facing);
        float spreadLight = 0.014 + bevelWidth * 1.8;
        float stripPos = reflection.x - 0.19 * reflection.y + 0.23;
        float strip = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        float louvers = 0.54 + 0.46 * cos(24.0 * reflection.z) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(-0.32) + vec3(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        vec2 mesh = vec2(6.0 * (pos.x + pos.y), 9.0 * pos.z);
        vec2 hatch = fract(mesh) - vec2(0.5);
        float recess = smoothstep(0.27, 0.36, max(abs(hatch.x), abs(hatch.y)));
        float slot = bell(13.0 * hatch.x) * (1.0 - smoothstep(0.19, 0.24, abs(hatch.y)));
        float paint = 1.0 - smoothstep(0.009, 0.027, bevelWidth);
        surface *= 1.0 - (0.43 - 0.34 * recess) * paint * (1.0 - material);
        surface += lamp * (0.32 + 1.42 * chase) * slot * paint;
        vec2 local = abs(rot(pos.xy, (0.24 + 0.24 * 0.24) * sin(TAU * pos.z / 8.0)));
        float guide = length(local - vec2(0.667));
        float runner = 1.0 - smoothstep(0.079, 0.117, guide);
        float slider = bell(29.0 * cell(pos.z - 0.312));
        vec2 rotor = vec2(cell(min(local.x, local.y)), cell(pos.z));
        float recessR = length(rotor);
        float boss = bell(97.0 * (recessR - 0.11)) * material;
        float teeth = ridge(cos(54.0 * rotor.x)) + ridge(cos(54.0 * rotor.y));
        float pin = bell(22.0 * recessR) * material;
        float rimFlare = 0.41 + 0.59 * ridge(cos(TAU * 0.5 * pos.z + 4.0 * t));
        surface *= 0.71 - 0.29 * runner;
        surface += (lamp + vec3(0.33)) * (0.46 + 1.12 * rimFlare) * (boss * (0.61 + teeth) + 1.36 * pin);
        surface += (pigment(0.245) + vec3(0.31)) * runner * (slider + 0.42 * rimFlare);
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    vec3 dustTint = (pigment(0.171) + vec3(0.42)) * (0.68 + 1.46 * 0.16);
    for (int j = 0; j < 5; j++) {
        float planeZ = floor(origin.z) + 1.0 + float(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        float depth = planeZ - origin.z;
        if (depth >= travel * rd.z) { break; }
        float layerIndex = floor(fract((planeZ + 0.25) / 16.0) * 16.0);
        float depthGate = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        vec2 cloud = origin.xy + (depth / rd.z) * rd.xy;
        vec2 wind = vec2(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        vec2 dustGrid = cloud / 0.248 + 0.23 * wind;
        vec3 tile = vec3(floor(dustGrid), layerIndex);
        vec3 seed = fract(tile * vec3(0.173, 0.291, 0.443) + vec3(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3(7.15, 5.93, 12.4)));
        vec2 speck = (fract(dustGrid) - vec2(0.18) - 0.64 * seed.xy) * 0.248;
        float dustRadius = 0.0047 * (0.53 + 0.92 * seed.z);
        float spread = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        if (max(abs(speck.x), abs(speck.y)) >= 1.25 * (dustRadius + spread)) { continue; }
        float focus = dustRadius / (dustRadius + spread);
        float dist = (max(abs(speck.x), abs(speck.y))) / (dustRadius + spread);
        float mote = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        float twinkle = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.56, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
