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

// Interlocking mineral spires with different facet normals on the lit and shadow sides.
vec3 crystalBed(vec3 behind, vec2 uv, float t, float tint, float freq, float size) {
    vec3 result = behind;
    for (int k = 0; k < 3; k++) {
        float layer = float(k);
        float x = (uv.x + 0.092 * sin(t) * (1.0 + layer)) * freq + 3.71 * layer;
        float id = floor(x);
        float rnd = seedAt(vec2(id, 9.0 + layer));
        float grade = seedAt(vec2(id, 28.0 + layer));
        float height = size * (0.34 + 0.72 * rnd) * (0.29 + 0.87 * smoothstep(0.25, 1.38, abs(uv.x)));
        float v = (uv.y - 0.13 * layer + 0.12 * grade) / max(0.04, height);
        float u = fract(x) - 0.5 + (grade - 0.5) * 0.42 * clamp(v, 0.0, 1.0);
        float width = (0.19 + 0.08 * grade) * min(1.0 + 0.32 * v, 1.97 * (1.0 - v));
        float edge = max(abs(u) - width, -v - 0.14);
        float seam = u + 0.14 * width - 0.073 * sin(1.7 * layer);
        float ridgeLine = max(edge, min(abs(seam), abs(v * 0.39 + u * 0.41 - 0.19)) - 0.008);
        float aa = max(0.008, 1.17 * freq / (resolution.y * zoom));
        float front = smoothstep(-aa, aa, seam);
        float inside = 1.0 - smoothstep(-aa, aa, edge);
        float reflection = ridge(cos(3.41 * x + 4.0 * v + 2.0 * t + 4.36 * rnd));
        vec3 gem = pigment(tint + 0.18 * rnd - 0.17 * front) * (0.044 + 0.17 * reflection + 0.31 * front * grade);
        float rim = bell(edge / aa) + 0.59 * bell(ridgeLine / aa);
        float glints = bell(21.0 * length(vec2(u, v - 1.0)));
        result = mix(result, gem * (1.0 - 0.21 * layer), inside);
        result += (pigment(tint + 0.28 * rnd) + vec3(0.23)) * (rim * (0.21 + 1.41 * reflection) + glints * (1.3 + 2.1 * glow));
    }
    return result;
}

// Fractures in the obsidian pavement catch glancing light from above.
vec3 tessellate(vec3 sky, vec2 uv, float t, float tint, float lamp) {
    float z = 1.0 / (max(-uv.y, 0.0) + 0.17);
    vec2 p = vec2(uv.x * z + 0.61 * sin(t), 1.52 * z + 0.45 * cos(2.0 * t));
    vec2 id = floor(p);
    float v = seedAt(id);
    vec2 gap = fract(p) - vec2(0.5);
    float cut = abs(gap.y - (v * 1.36 - 0.68) * gap.x - 0.17 * v);
    float d = min(0.5 - max(abs(gap.x), abs(gap.y)), cut);
    float aa = max(0.013, 1.32 * z * z / (resolution.y * zoom));
    float groove = bell(d / aa) * min(1.0, 0.037 / aa);
    float spec = bell(4.3 * (uv.x - lamp + 0.28 * (v - 0.5)));
    float wave = ridge(cos(3.56 * length(p) - 5.0 * t));
    float shine = 0.04 + 0.47 * spec + 0.37 * wave;
    vec3 glass = pigment(tint - 0.162 + 0.12 * v) * (0.035 + 0.4 * spec + 0.18 * v * v);
    glass += pigment(tint) * (0.28 + 2.01 * shine) * groove;
    glass += (vec3(0.18) + pigment(tint + 0.09)) * shine * bell(47.0 * (d - 0.056));
    return mix(sky, glass, smoothstep(0.0, 0.127, -uv.y));
}

// Parallax separates long glowing splinters from the soft lights behind.
vec3 fragments(vec2 view, float t, float tint) {
    vec3 result = vec3(0.0);
    for (int j = 0; j < 2; j++) {
        float depth = float(j);
        vec2 v = view * (5.42 - 2.02 * depth) + vec2(0.47 * sin(t + depth), (2.0 + depth) * t / TAU);
        vec2 id = floor(v);
        id.y = floor(0.01 + fract(id.y / (2.0 + depth)) * (2.0 + depth));
        float r = seedAt(id);
        float q = seedAt(id - vec2(3.0, 23.0));
        vec2 delta = fract(v) - vec2(0.22 + 0.56 * q, 0.37 + 0.25 * r);
        vec2 shard = rot(delta, 0.41 * sin(5.3 * q + 2.0 * t));
        float d = abs(shard.x) + 0.27 * abs(shard.y);
        float pulse = ridge(cos(3.0 * t + 6.28 * r));
        float flare = bell(32.0 * d) * (1.0 - smoothstep(0.025, 0.096, d));
        float core = 1.0 - smoothstep(0.019, 0.032, d);
        result += (pigment(tint + 0.19 * r) + vec3(0.35)) * (core + 0.51 * flare) * (0.32 + 2.48 * pulse) * q * q;
    }
    return result;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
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
    vec2 glacier = vista + vec2(0.113 * sin(t), 0.52);
    float refraction = sin(9.2 * glacier.x + t) + 0.49 * sin(37.5 * glacier.x + 2.0 * t);
    col = 0.23 * col + pigment(0.64) * (0.28 + 0.11 * refraction) * bell(1.5 * (glacier.y - 0.59));
    col += pigment(0.42) * bell(2.6 * length(glacier - vec2(0.76, 0.55)));
    col = crystalBed(col, glacier, t, 0.64, 5.8, 1.43);
    col = tessellate(col, glacier, t, 0.43, 0.76);
    col += fragments(vista, t, 0.42);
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
        col *= 0.47 + 0.35 * diffuse;
        col += pigment(0.62) * (0.13 + 0.92 * rim) * bell(23.0 * (abs(n.y) - 0.47));
        col = mix(haze, col * 0.72, coverage);
    }

    col = crystalBed(col, vec2(vista.x, -vista.y + 1.16), -t, 0.68, 2.76, 0.61);
    col = crystalBed(col, vista + vec2(0.0, 1.14), t, 0.51, 3.23, 0.87);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
