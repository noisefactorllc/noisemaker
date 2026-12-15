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

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float pulse(float t) {
    return 0.5 + 0.5 * cos(t);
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

// Return the conservative step and the surface coordinate used by the moving inlay.
vec2 field(vec3 point, float t) {
    vec3 q = vec3(rot(point.xy, t + mid * 0.67), point.z);
    q = vec3(q.x, rot(q.yz, 0.73 * cos(3.0 * t) + 0.53));
    vec3 a = abs(q);
    if (a.y > a.x) { a = a.yxz; }
    if (a.z > a.y) { a = a.xzy; }
    if (a.y > a.x) { a = a.yxz; }
    float bloom = 0.5 + 0.5 * sin(4.0 * t);
    vec3 v = abs(a - vec3(0.53 + 0.19 * bloom, 0.26 + 0.105 * sin(3.0 * t), 0.137 + 0.08 * cos(5.0 * t)));
    float petal = (v.x + v.y + v.z - 0.285 + 0.128 * bloom - 0.088 * bass) * 0.57735 - 0.029;
    float seed = (a.x + a.y + a.z - 0.44) * 0.57735 - 0.01;
    float d = min(petal, seed);
    float stripe = a.x - 2.0 * a.z + 0.43 * v.y;
    return vec2(d, stripe);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
float seedAt(vec2 id) {
    uint x = uint(int(id.x)) * 1597334677u + uint(int(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

// Recessed wall panels, grilles, and travelling lights at successive depths.
vec3 gallery(vec2 uv, float t, float tint, float corners) {
    vec2 ray = rot(uv, 0.19 * sin(t));
    float a = atan(ray.y, ray.x + 0.000001);
    float sector = TAU / corners;
    float local = fract(a / sector + 0.5) - 0.5;
    float span = max(0.045, length(ray) * cos(sector * local));
    float travel = 2.6 / span + 0.77 * sin(t);
    vec2 panel = vec2((local + floor(a / sector + 0.5)) * 5.0, travel);
    vec2 id = floor(panel);
    id.x = fract(id.x / (5.0 * corners)) * (5.0 * corners);
    float depth = seedAt(floor(id + vec2(0.1)));
    vec2 seam = abs(fract(panel) - vec2(0.5));
    float gap = max(seam.x, seam.y);
    float light = ridge(cos(2.0 * travel - 5.0 * t));
    float gate = smoothstep(0.24, 0.84, span);
    float groove = bell(71.0 * (gap - 0.435));
    float slit = bell(131.0 * (seam.x - 0.33)) * step(0.68, depth);
    vec3 plate = pigment(tint + 0.27 * depth) * (0.046 + 0.28 * depth * depth) * (1.0 - smoothstep(0.43, 0.5, gap));
    plate += pigment(tint + 0.39) * (0.054 + 0.42 * light) * groove;
    plate += (pigment(tint + 0.17) + vec3(0.31)) * (0.21 + 1.84 * light) * slit;
    return plate * gate;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 windowUV = p;

    vec2 drift = vec2(0.29 * sin(2.0 * t), 0.044 * cos(4.0 * t));
    p -= drift;
    float lens = 2.62 + 0.18 * cos(3.0 * t);
    vec3 ray = normalize(vec3(p, -lens));
    vec3 origin = vec3(0.0, 0.0, 3.55);
    float reach = 1.49;
    float aim = -dot(origin, ray);
    float entry = reach * reach - dot(origin, origin) + aim * aim;
    float travel = aim - sqrt(max(0.0, entry));
    float cone = 1.0 / (lens * zoom * resolution.y);
    float closest = 1.0;
    vec3 pos = origin;
    vec2 hit = vec2(1.0);
    for (int i = 0; i < 66; i++) {
        if (entry < 0.0) { break; }
        pos = origin + travel * ray;
        hit = field(pos, t);
        closest = min(closest, hit.x);
        if (hit.x < max(0.00045, 0.56 * cone * travel) || travel > 5.5) { break; }
        travel += hit.x * 0.74;
    }
    float pixel = max(0.0005, cone * travel);
    float radius = length(pos);
    float coverage = 1.0 - smoothstep(0.34, 1.55, closest / pixel);
    // Refractions in a second layer of turning facets.
    vec2 wall = abs(rot(p + 0.62 * drift, -0.29 * sin(3.0 * t) + 0.49));
    vec2 facet = abs(wall - vec2(1.0 + 0.18 * sin(2.0 * t), 0.48));
    float prism = max(facet.x, facet.y) + 0.24 * abs(facet.x - facet.y);
    float band = cell(2.61 * prism - 3.0 * t / TAU);
    float flash = ridge(cos(3.8 * prism + 4.0 * t));
    col = pigment(0.52 + 0.18 * prism) * (0.086 + 0.34 * flash + 0.15 * cos(TAU * band));
    col += pigment(-0.083) * (0.067 + 0.66 * flash) * bell(11.0 * band);
    col += pigment(0.095) * 0.78 * bell(4.1 * length(p));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    col = 0.79 * col + 1.04 * gallery(rot(windowUV, 0.35), t, -0.167, 6.0);
    vec3 haze = col;
    if (coverage > 0.0 && hit.x < 2.0 * pixel) {
        // Resolve the front surface before shading the bevel.
        pos += 0.55 * hit.x * ray;
        hit = field(pos, t);
        vec2 e = vec2(1.0, -1.0) * clamp(1.44 * pixel, 0.0021, 0.012);
        vec3 grad = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        vec3 n = grad / max(length(grad), 0.000001);
        vec3 v = reflect(ray, n);
        float rim = 1.0 - clamp(dot(-ray, n), 0.0, 1.0);
        float s = v.y + v.x * 0.36;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(1.8 * hit.y - 3.0 * t / TAU);
        float line = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        float shade = smoothstep(-0.97, 0.64, pos.z);
        float tint = 0.075 * s + 0.127 * n.y - 0.17 * abs(n.x) + 0.083 * sin(4.0 * t);
        col = pigment(tint) * (0.19 + 0.78 * diffuse + 1.74 * sheen);
        col += pigment(tint + 0.25 + 0.06 * s) * (1.91 * rim * rim + (1.58 + 1.39 * treble) * line);
        col += vec3(1.86 * specular * specular + 0.48 * sheen * sheen + 0.26 * line * line);
        // Split the reflected light at grazing angles. Keep the recesses dark.
        float fresnel = 0.05 + 0.95 * rim * rim * rim * rim;
        float horizonLight = v.y + 0.13 * v.x + 0.18 * sin(2.0 * t) + 0.16 * pos.y;
        float aperture = 0.026 + 3.7 * pixel;
        vec3 dispersion = (vec3(horizonLight) + vec3(-0.022, 0.0, 0.031) * rim) / aperture;
        vec3 skylight = vec3(1.0) / (vec3(1.0) + dispersion * dispersion);
        float stripFlash = bell((v.x + 0.37 * v.z - 0.18) / aperture) * smoothstep(-0.39, 0.11, v.y);
        col *= 0.310 + 0.22 * diffuse;
        col += 1.530 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        float chroma = bell(27.0 * cell(2.92 * hit.y + 0.088 * s));
        float seed = 1.0 - smoothstep(0.33, 0.5, radius);
        col += pigment(0.5) * (1.77 * chroma + 1.85 * seed);
        col += vec3(1.19 * chroma * diffuse + 2.3 * seed * specular);
        // Bent rays expose a second set of inclusions under the facets.
        vec3 inside = refract(ray, n, 0.629);
        vec3 back = abs(pos + inside * (0.157 + 0.161 * rim));
        float seam = min(abs(back.x - back.y), min(abs(back.y - back.z), abs(back.x - back.z)));
        float planes = bell(seam / (0.008 + 1.4 * pixel));
        float fault = cell((back.x + back.y - back.z) * 4.51);
        float glacial = bell(fault / (0.04 + 6.0 * pixel));
        float prismLight = ridge(cos(6.4 * hit.y + 3.0 * t));
        col *= 0.52 + 0.42 * diffuse;
        col += pigment(0.473) * (2.79 * planes + 0.42 * glacial) * (0.45 + prismLight);
        col += vec3(0.46 * planes + 0.87 * glacial * stripFlash + 2.3 * specular * specular);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col = mix(haze, col * 0.72, coverage);
    }

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
