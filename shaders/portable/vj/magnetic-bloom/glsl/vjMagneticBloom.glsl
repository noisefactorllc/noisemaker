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

float angleOf(vec2 v) {
    return atan(v.y, v.x + 0.000001);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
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

// Return the conservative step and the surface coordinate used by the moving inlay.
vec2 field(vec3 point, float t) {
    vec3 q = vec3(rot(point.xy, t + 0.61 * mid), point.z);
    q = vec3(q.x, rot(q.yz, 0.29 + 0.52 * sin(3.0 * t)));
    float bud = 0.5 + 0.5 * cos(4.0 * t);
    vec2 v = fold(rot(q.xy, (0.25 + 0.51 * bud) * length(q.xy)), 8.0);
    float lift = 0.28 * bud + 0.15 * sin(4.1 * v.x + 3.0 * t);
    vec3 a = vec3((v.x - 0.476 + 0.077 * bud) * (0.31 + 0.14 * bud), v.y, q.z - lift * v.x);
    float petal = (length(a) - 0.137 - 0.022 * bass) * 0.52;
    float pearl = length(q - vec3(0.0, 0.0, 0.146 + 0.088 * sin(4.0 * t))) - 0.189;
    float d = min(pearl, petal);
    float stripe = 1.27 * v.x + q.z + 0.4 * v.y;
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
    float sway = 0.48 * sin(t + 1.24) + 0.22 * sin(2.0 * t);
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

// Broad foreground flowers sway on fine stems, with a smaller row behind.
vec3 lotus(vec3 sky, vec2 uv, float t, float tint, float count) {
    vec3 result = sky;
    for (int k = 0; k < 2; k++) {
        float row = float(k);
        float x = (uv.x + 0.137 * sin(t + row)) * count / (1.0 + row);
        float seed = seedAt(vec2(floor(x), 3.0 + row));
        float height = (0.162 + 0.46 * seed) * smoothstep(0.28, 1.57, abs(uv.x)) + 0.044;
        float y = uv.y + 0.29 * row - height;
        float u = fract(x) - 0.5 - 0.094 * sin(4.3 * y + 5.1 * seed + 2.0 * t);
        vec2 petal = vec2(u, y * count / (row + 1.0));
        float r = length(petal);
        float theta = atan(petal.y, petal.x + 0.000001) + 0.37 * sin(2.0 * t + seed);
        float wing = cos(5.0 * theta);
        float d = r - 0.174 - 0.089 * wing;
        float stem = max(abs(u) - 0.023, y);
        float lit = 0.35 + 0.86 * ridge(cos(4.0 * t + 6.3 * seed));
        float trace = bell(56.0 * d) + 0.58 * bell(19.0 * (wing - 0.82));
        vec3 leaf = pigment(tint - 0.29) * (0.046 + 0.25 * bell(79.0 * stem));
        vec3 flower = pigment(tint + 0.12 * seed) * (0.094 + lit * (0.67 * trace + 0.48 * wing * wing));
        result = mix(result, leaf, 1.0 - smoothstep(-0.007, 0.017, stem));
        result = mix(result, flower, 1.0 - smoothstep(-0.009, 0.018, d));
        result += (vec3(0.42) + pigment(tint + 0.136)) * 1.94 * lit * bell(21.0 * r);
    }
    return result;
}

// Foreshortened ripples interrupt the pillars of light at the waterline.
vec3 inlet(vec3 sky, vec2 view, float t, float tint, float lamp) {
    float sea = max(0.0, -view.y);
    float z = 1.0 / (0.09 + sea);
    vec2 p = vec2(view.x * z, z);
    float swell = sin(3.6 * p.x - 3.0 * t + 4.72 * z) + 0.39 * sin(9.41 * p.x + 7.0 * t);
    float chop = sin(24.0 * z + 2.3 * swell + 5.0 * t) + 0.58 * sin(33.2 * z + 4.0 * p.x - 4.0 * t);
    float x = view.x - 0.088 * swell - 0.041 * chop;
    float caustic = ridge(clamp(0.7 * chop, 0.0, 1.0));
    float lampPath = bell((x - lamp) * (4.27 + 0.51 * z));
    float bounce = bell(2.36 * (x + 0.18 * sin(2.0 * t)));
    float foil = bell(5.64 * (chop - 0.39)) * smoothstep(0.02, 0.18, sea);
    vec3 surface = pigment(tint - 0.16) * (0.045 + 0.126 * caustic + 0.17 * bounce);
    surface += pigment(tint) * (0.09 + 1.62 * lampPath + 0.87 * bounce) * (0.14 + foil + 1.14 * caustic);
    surface += vec3(0.67 * lampPath * caustic);
    return mix(sky, surface, smoothstep(0.0, 0.077, sea)) + pigment(tint) * 0.31 * bell(26.0 * view.y);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;
    windowUV.x = windowUV.x * -1.2;

    vec2 drift = vec2(0.215 * sin(2.0 * t), 0.055 * cos(3.0 * t));
    p -= drift;
    float lens = 3.35 + 0.32 * cos(4.0 * t);
    vec3 ray = normalize(vec3(p, -lens));
    vec3 origin = vec3(0.0, 0.0, 3.55);
    float reach = 1.4;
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
        travel += hit.x * 0.94;
    }
    float pixel = max(0.0005, cone * travel);
    float radius = length(pos);
    float coverage = 1.0 - smoothstep(0.34, 1.55, closest / pixel);
    // Two overlapping whorls unfurl behind the moving corolla.
    vec2 wall = p + 0.41 * drift;
    float r = length(wall);
    float a = angleOf(wall);
    float frond = cos(8.0 * a - 3.0 * r - 3.0 * t);
    float corona = r - 0.95 - 0.22 * frond - 0.12 * sin(4.0 * t);
    float petal = 0.5 + 0.5 * cos(16.0 * a + 4.0 * r + 2.0 * t);
    float edge = bell(23.0 * corona) + 0.63 * bell(38.0 * (corona - 0.089));
    float light = 0.27 + 0.73 * petal;
    col = pigment(-0.26 + 0.084 * frond) * (0.068 + 0.31 * light * bell(3.82 * corona));
    col += pigment(0.21) * (0.43 + 0.31 * glow) * light * edge;
    col += pigment(0.064) * 0.48 * light * bell(3.1 * (r - 0.39));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    col = 0.79 * col + 1.04 * bank(windowUV, t, 0.36);
    col += pigment(0.25) * 0.67 * bell(2.93 * length(vista + vec2(0.97, -0.39)));
    col = inlet(col, vista + vec2(0.0, 0.44), t, 0.57, -0.97);
    float stalk = vista.x - drift.x * (1.0 + vista.y) + 0.122 * sin(3.12 * vista.y + t) * vista.y;
    float stemEdge = max(abs(stalk) - 0.047, max(vista.y, -0.82 - vista.y));
    float curl = abs(stalk) - 0.24;
    float blade = abs(vista.y + 0.66 - 0.69 * abs(stalk) + 0.02 * sin(18.0 * stalk + t));
    float leafEdge = max(blade + 1.82 * curl * curl - 0.103, abs(curl) - 0.23);
    vec3 green = pigment(0.51) * (0.108 + 0.39 * bell(131.0 * min(leafEdge, stemEdge)) + 0.36 * bell(75.0 * blade));
    col = mix(col, green, 1.0 - smoothstep(-0.002, 0.003, min(stemEdge, leafEdge)));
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
        float s = v.x + v.y;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(1.86 * hit.y - 4.0 * t / TAU);
        float line = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        float shade = smoothstep(-0.97, 0.64, pos.z);
        float tint = 0.064 * s - 0.16 * radius + 0.17 * sin(3.6 * radius - 4.0 * t);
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
        col *= 0.490 + 0.22 * diffuse;
        col += 0.880 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        float pollen = ridge(cos(24.0 * hit.y - 6.0 * t));
        float heart = 1.0 - smoothstep(0.27, 0.45, radius);
        col += pigment(0.276) * (0.23 + 1.42 * treble) * (0.34 * pollen + 1.83 * heart);
        col += vec3(0.61 * pollen * sheen + 0.79 * heart * diffuse);
        // Fine side veins converge on a raised central rib.
        vec3 petalPos = vec3(rot(pos.xy, t + 0.61 * mid), pos.z);
        petalPos = vec3(petalPos.x, rot(petalPos.yz, 0.29 + 0.52 * sin(3.0 * t)));
        vec2 leaf = fold(rot(petalPos.xy, (0.25 + 0.255 * (1.0 + cos(4.0 * t))) * length(petalPos.xy)), 8.0);
        float vein = cell(10.0 * leaf.x - 6.5 * leaf.y - 8.0 * leaf.y * leaf.y);
        float silk = bell(vein / (0.047 + 12.0 * pixel));
        float rib = bell(leaf.y / (0.007 + pixel));
        float honey = ridge(cos(12.0 * leaf.x - 5.0 * t));
        col += pigment(0.223) * (0.42 * silk + 0.63 * rib) * (1.0 - heart) * (0.67 + 2.11 * honey);
        col += vec3(0.37 * silk * honey + 1.09 * specular * heart);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col += pigment(0.231) * rim * ridge(cos(36.0 * pos.y + 9.0 * sin(7.0 * pos.x + t)));
        col = mix(haze, col * 0.72, coverage);
    }

    col = lotus(col, vista + vec2(0.0, 0.74), t, 0.17, 4.61);

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 flowUV = windowUV + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
