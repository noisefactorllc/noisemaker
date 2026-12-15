#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float bass;
uniform float mid;
uniform float treble;
uniform float hue;
uniform float glow;
out vec4 fragColor;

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
    vec2 point = rot(atPoint.xy, (0.24 + 0.24 * mid) * sin(TAU * z / 8.0));
    vec2 a = abs(point);
    float bank = smoothstep(-0.12, 0.12, a.x - a.y);
    float cycle = cos(TAU * z / 4.0 + 3.0 * t) * (2.0 * bank - 1.0);
    float wall = 1.15 - max(a.x, a.y) - 0.134 * bass;
    float u = min(a.x, a.y);
    float d = wall;
    float s = 1.0;
    float mark = 1.0;
    for (int j = 0; j < 3; j++) {
        vec2 b = vec2(cell(u * s), cell(z * s));
        float extent = (0.342 + 0.124 * cycle) * (1.0 - smoothstep(0.26, 0.52, s * pixel));
        float face = box(b, vec2(0.193, 0.163));
        float cap = max(wall * s - extent, face) - 0.023;
        mark = mix(mark, face, 1.0 - smoothstep(0.015, 0.043, cap));
        d = min(d, cap / s);
        s *= 3.0;
    }
    return vec3(d, mark, smoothstep(0.045, 0.189, wall));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    vec2 lurch = vec2(0.18 * cos(2.0 * t), 0.23 * sin(3.0 * t + 0.4));
    vec3 origin = vec3(lurch, (16.0 * t + 1.22 * sin(4.0 * t)) / TAU);
    vec2 view = rot(p, 0.38 * sin(2.0 * t) + 0.29 * mid) - 0.78 * lurch;
    vec3 rd = normalize(vec3(view, 1.28));
    float travel = 0.055;
    float haze = 0.0;
    float pixel = 0.0;
    vec3 pos = vec3(0.0);
    vec3 hit = vec3(1.0);
    for (int i = 0; i < 67; i++) {
        pos = origin + rd * travel;
        pixel = max(0.00078, 1.38 * travel / (resolution.y * zoom));
        hit = field(pos, t, pixel);
        if (hit.x < 0.49 * pixel || travel > 11.0) { break; }
        float stride = max(0.34 * pixel, hit.x * 0.61);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    float fog = exp(-0.331 * travel);
    float core = bell(22.0 * view.x) * bell(3.8 * view.y) + bell(3.8 * view.x) * bell(22.0 * view.y);
    col = pigment(-0.21) * (0.014 + 0.42 * haze * glow);
    col += pigment(-0.38) * (0.28 + core) * (1.0 - fog);
    if (travel < 11.0 && hit.x < 1.34 * pixel) {
        float coverage = 1.0 - smoothstep(0.49, 1.34, hit.x / pixel);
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
        float width = 0.007 + treble * 0.005;
        float edge = width + pixel * 1.4;
        float border = bell((mark + 0.044) / edge) * width / edge;
        float port = bell((mark + 0.149) / edge) * width / edge;
        float chase = ridge(cos(TAU * pos.z / 4.0 + 3.0 * t + TAU * lane * 0.5));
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
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    vec3 dustTint = (pigment(0.171) + vec3(0.42)) * (0.68 + 1.46 * treble);
    for (int j = 0; j < 5; j++) {
        float planeZ = floor(origin.z) + 1.0 + float(j);
        float depth = planeZ - origin.z;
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
