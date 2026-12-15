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
    vec3 q = vec3(rot(point.xy, 2.0 * t + 0.73 * mid), point.z);
    q = vec3(q.x, rot(q.yz, 0.84 * cos(3.0 * t) + 0.28));
    vec3 w = q * (5.05 + 0.81 * sin(4.0 * t)) + vec3(t, -2.0 * t, 2.0 * t);
    float pore = dot(sin(w), cos(w.yzx));
    float d = max(length(q) - 0.89, (abs(pore) - 0.39 + 0.19 * bass + 0.086 * sin(5.0 * t)) / 11.6) - 0.012;
    float stripe = q.y + 0.33 * q.x + 0.19 * sin(w.z + w.y);
    return vec2(d, stripe);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
float seedAt(vec2 id) {
    uint x = uint(int(id.x)) * 1597334677u + uint(int(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

float densityAt(vec2 p) {
    vec2 a = floor(p);
    vec2 uv = fract(p);
    vec2 u = uv * uv * (vec2(3.0) - 2.0 * uv);
    float b = mix(seedAt(a), seedAt(a + vec2(1.0, 0.0)), u.x);
    float c = mix(seedAt(a + vec2(0.0, 1.0)), seedAt(a + vec2(1.0)), u.x);
    return mix(b, c, u.y);
}

float vaporAt(vec2 p) {
    vec2 q = p;
    float density = 0.0;
    float scale = 0.53;
    for (int j = 0; j < 5; j++) {
        density += scale * densityAt(q);
        q = vec2(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

// Glints remain inside their cells. The two planes share a camera and drift at different depths.
vec3 pinlights(vec2 uv, float scale, float t, float tint, float defocus) {
    vec2 q = uv * scale;
    vec2 id = floor(q);
    float depth = seedAt(id);
    float orbit = TAU * seedAt(id + vec2(11.0, 27.0));
    vec2 center = vec2(0.17) + 0.66 * vec2(seedAt(id + vec2(97.0, 0.0)), seedAt(id - vec2(23.0, 79.0)));
    vec2 wind = vec2(cos(orbit + t), sin(orbit + 2.0 * t));
    vec2 delta = fract(q) - center - 0.076 * wind;
    float d = length(delta);
    float dotSize = 0.013 + 0.012 * depth;
    float aperture = max(dotSize + defocus * depth, 1.23 * scale / (resolution.y * zoom));
    float normalized = d / aperture;
    float transmission = dotSize / aperture;
    float glint = 0.36 + 0.64 * ridge(cos(orbit - 2.0 * t));
    float brightness = 8.0 * depth * depth * depth * glint * transmission * transmission;
    float light = bell(normalized) * (1.0 - smoothstep(0.035, 0.092, d));
    float rays = bell(110.0 * delta.x) + bell(110.0 * delta.y);
    light += 0.092 * rays * bell(21.0 * d) * smoothstep(0.8, 1.0, depth);
    return (pigment(tint + 0.21 * depth) + vec3(0.32)) * light * brightness;
}

// Individual reed crowns pass the camera faster than the illuminated mist.
vec3 bank(vec2 uv, float t, float tint) {
    float sway = 0.48 * sin(t + 0.00) + 0.22 * sin(2.0 * t);
    vec2 rays = vec2(uv.x + 0.38 * uv.y + 0.34 * sway, uv.y);
    float shaft = vaporAt(rays * vec2(4.35, 0.52));
    vec3 light = pigment(tint + 0.18 * shaft) * smoothstep(0.12, 0.87, shaft) * (0.32 + 0.37 * uv.y);
    for (int j = 0; j < 4; j++) {
        float z = float(j) * 0.33;
        float x = uv.x + sway * (0.17 + 0.51 * z * z);
        float lift = smoothstep(0.29, 1.92, abs(uv.x + 0.31 * sway));
        float h = uv.y + 0.91 - 0.56 * lift + 0.28 * z;
        float density = 23.0 - 14.0 * z;
        float phaseX = (x + 0.09 * h * sin(3.1 * h + 3.7 * x + 2.0 * t)) * density;
        float age = seedAt(vec2(floor(phaseX), float(j)));
        float height = 0.12 + (0.42 + 0.46 * lift) * age * age;
        float v = clamp(h / height, 0.0, 1.0);
        float u = abs(fract(phaseX) - 0.5);
        float blade = u - 0.049 - (0.093 + 0.31 * age) * sin(3.14 * v);
        float ribs = ridge(cos(55.0 * h - 9.0 * u + 1.2 * sin(t + x)));
        float edge = max(blade, (h - height) * 2.2);
        vec3 stem = pigment(tint - 0.13 * z) * (0.14 * (1.0 - z) + 0.28 * ribs) * v;
        stem += pigment(tint + 0.18) * 0.53 * bell(15.0 * edge) * v;
        light = mix(light, stem, 1.0 - smoothstep(0.01, 0.055, edge));
        light += (pigment(tint + 0.39) + vec3(0.12)) * age * age * 1.54 * bell(29.0 * length(vec2(u, 3.0 * (h - height))));
    }
    return max(light, vec3(0.0));
}

// Layered glass cells, each with a nucleus and a thin reflected membrane.
vec3 vesicles(vec3 sky, vec2 uv, float t, float tint) {
    vec3 result = sky;
    for (int j = 0; j < 3; j++) {
        float z = float(j);
        vec2 grid = uv * (4.1 - 1.18 * z) + vec2(0.43 * sin(t + z), -(3.0 - z) * t / TAU);
        vec2 id = vec2(floor(grid.x), floor(fract(grid.y / (3.0 - z)) * (3.0 - z) + 0.0001));
        float angle = TAU * seedAt(id + vec2(z, 4.0));
        float growth = seedAt(id + vec2(z, 13.0));
        vec2 drift = vec2(cos(t + angle), sin(2.0 * t + angle));
        vec2 local = fract(grid) - vec2(0.5) + 0.127 * drift;
        float radius = 0.067 + 0.26 * growth * growth;
        float r = length(local) / radius;
        float body = sqrt(max(0.0, 1.0 - r * r));
        float edge = bell((r - 0.92) * 13.0);
        float fleck = bell(5.4 * length(local / radius - vec2(0.31, 0.47)));
        float core = bell(6.7 * length(local / radius - 0.38 * drift));
        float spin = ridge(cos(angle + 2.0 * t));
        float transmission = 1.0 - 0.66 * body;
        vec3 bead = pigment(tint + 0.16 * growth) * (0.43 * edge + 1.87 * core) * (0.23 + spin);
        bead += vec3(0.54 * fleck + 0.23 * edge * fleck);
        result = mix(result, transmission * result + bead, smoothstep(0.26, 0.69, growth) * (1.0 - smoothstep(1.0, 1.107, r)));
    }
    return result;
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

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;
    windowUV.x = windowUV.x * 1.38;
    p *= 1.13;

    vec2 drift = vec2(0.33 * sin(2.0 * t), 0.06 * sin(3.0 * t));
    p -= drift;
    float lens = 3.15 + 0.33 * sin(3.0 * t + 0.7);
    vec3 ray = normalize(vec3(p, -lens));
    vec3 origin = vec3(0.0, 0.0, 3.55);
    float reach = 1.24;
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
    // Wavering light through the membrane pools behind the openings.
    vec2 deep = p + 0.74 * drift;
    float beam = deep.x + 0.47 * deep.y + 0.28 * cos(2.0 * deep.y + 2.0 * t);
    float caustic = sin(6.0 * beam - 2.0 * t) + 0.42 * sin(12.0 * beam + deep.y + 3.0 * t);
    float water = bell(0.94 * deep.x) * smoothstep(-1.49, 1.35, deep.y);
    col = pigment(0.11 + 0.078 * deep.x) * (0.072 + water * (0.34 + 0.36 * ridge(0.69 * caustic)));
    col += pigment(-0.045) * (0.08 + 0.23 * glow) * water * bell(3.4 * caustic);
    float flare = length(p - vec2(0.18 * cos(3.0 * t), 0.22 * sin(4.0 * t)));
    col += pigment(0.45) * (1.19 + 0.86 * glow) * bell(3.7 * flare) + vec3(1.41 * bell(13.0 * flare));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    // A glowing membrane in the hollow beneath the reef.
    vec2 reef = vista + vec2(0.14 * sin(t), 0.91);
    vec2 cavity = rot(vista, 0.14 * sin(t));
    float shaft = vaporAt(cavity * vec2(3.94, 0.93) + vec2(0.66 * cos(t), 0.56 * sin(t)));
    float shoal = smoothstep(-0.51, 1.12, cavity.y - 0.18 * cavity.x);
    vec3 seaGlow = pigment(0.011) * (0.14 + 1.77 * shaft * shaft) * shoal;
    seaGlow += pigment(0.18) * 0.48 * bell(2.1 * cavity.y);
    seaGlow = crystalBed(seaGlow, vec2(reef.x, 1.956 - reef.y), t, -0.15, 5.1, 0.99);
    col = vesicles(seaGlow, vista, t, 0.22) + 0.63 * col;
    col += 0.37 * bank(windowUV, t, 0.06);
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
        float s = v.x + 0.4 * v.y;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(hit.y * 1.8 - 4.0 * t / TAU);
        float line = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        float shade = smoothstep(-0.97, 0.64, pos.z);
        float tint = 0.084 * s + 0.071 * pos.y + 0.043 * sin(3.0 * t);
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
        col *= 0.460 + 0.22 * diffuse;
        col += 1.050 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        float lip = smoothstep(0.872, 0.897, radius);
        float fire = ridge(cos(17.0 * hit.y + 4.0 * t));
        col += pigment(0.46) * (0.63 + 1.88 * treble + 2.25 * fire) * lip * (0.29 + rim);
        col += pigment(0.425) * (1.0 - contact) * (0.35 + 2.17 * fire);
        // A second membrane glows through the chromed skin.
        vec3 bent = refract(ray, n, 0.695);
        vec3 inner = pos + bent * (0.074 + 0.115 * (1.0 - rim));
        vec3 filament = 19.0 * inner + vec3(3.0 * t, -2.0 * t, t);
        float grain = dot(sin(filament), cos(filament.zxy));
        float mesh = bell(grain / (0.093 + 26.0 * pixel));
        float scaleLight = 0.21 + 0.79 * ridge(cos(8.4 * hit.y - 4.0 * t));
        col += pigment(-0.12) * mesh * (0.39 + 2.5 * scaleLight) * (1.0 - lip);
        col += vec3(0.78 * mesh * scaleLight * line);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.63 + 0.36 * lip;
        col += pigment(0.026) * (1.08 * shaft + 0.31 * shoal) * (rim + mesh);
        col = mix(haze, col * 0.72, coverage);
    }

    col = crystalBed(col, vista + vec2(0.0, 0.98), t, 0.15, 3.5, 0.61);

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 flowUV = windowUV + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
