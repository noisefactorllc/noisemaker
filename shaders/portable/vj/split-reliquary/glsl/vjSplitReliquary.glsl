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
    vec3 q = vec3(rot(point.xy, t + 0.49 * sin(4.0 * t) + mid), point.z);
    q = vec3(q.x, rot(q.yz, 2.0 * t + 0.47));
    float lift = 0.105 * (1.0 + sin(4.0 * t)) + 0.09 * bass;
    vec3 a = abs(q) - vec3(lift);
    float shell = (a.x + a.y + a.z - 0.95) * 0.57735;
    float slot = 0.071 - min(min(a.x, a.y), a.z);
    float plates = max(abs(shell) - 0.088, slot) - 0.034;
    float core = length(q) - 0.29 - 0.082 * cos(4.0 * t);
    float d = min(plates, core);
    float stripe = max(a.x, max(a.y, a.z)) + 0.11 * length(q);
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

// A broken skyline, recessed floors and scattered windows.
vec3 district(vec3 sky, vec2 view, float t, float tint, float columns, float size) {
    vec3 scene = sky;
    for (int k = 0; k < 3; k++) {
        float depth = float(k);
        float x = (view.x + (0.055 + 0.06 * depth) * sin(t)) * columns / (1.0 + depth) + depth * 17.2;
        float id = floor(x);
        float r = seedAt(vec2(id, depth + 37.0));
        float q = seedAt(vec2(id, depth + 65.0));
        float h = size * (0.13 + r * r) * (0.45 + 0.77 * smoothstep(0.55, 1.5, abs(view.x)));
        float y = view.y + 0.135 * depth + 0.028 * q;
        float u = fract(x) - 0.5;
        float edge = max(y - h + 0.058 * step(0.17, abs(u)), (abs(u) - 0.33 - 0.11 * q) * (1.0 + depth) / columns);
        float tower = max(y - h - 0.129 * q, abs(u + 0.138) * (1.0 + depth) / columns - 0.007);
        float shape = min(edge, tower);
        vec2 cells = vec2(x * 5.0, y * (33.0 - 6.0 * depth));
        vec2 slot = abs(fract(cells) - vec2(0.5));
        float windows = smoothstep(0.58, 0.88, seedAt(floor(cells))) * (1.0 - smoothstep(0.217, 0.41, max(slot.x, slot.y)));
        float sideLit = smoothstep(0.08, 0.113, u);
        vec3 stone = pigment(tint - 0.11) * (0.067 + 0.26 * sideLit * q) * (1.0 - 0.37 * depth);
        stone += pigment(tint + 0.089) * (0.41 + 0.71 * r) * windows;
        float beacon = bell(73.0 * length(vec2((u + 0.138) / columns, y - h - 0.129 * q)));
        scene = mix(scene, stone + sky * (0.34 - 0.143 * depth), 1.0 - smoothstep(-0.002, 0.003, shape));
        scene += pigment(tint + 0.12) * (0.16 * bell(144.0 * shape) * q + 1.76 * beacon * ridge(cos(2.0 * t + id)));
    }
    return scene;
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
    windowUV.x = windowUV.x * -0.81;
    p *= 1.13;

    vec2 drift = vec2(0.33 * cos(2.0 * t), 0.038 * sin(3.0 * t));
    p -= drift;
    float lens = 2.65 - 0.26 * sin(4.0 * t);
    vec3 ray = normalize(vec3(p, -lens));
    vec3 origin = vec3(0.0, 0.0, 3.55);
    float reach = 1.62;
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
    // A receding gallery echoes the planes that open around the sun.
    vec2 gate = rot(p + 0.54 * drift, 0.16 * sin(2.0 * t));
    float hall = abs(gate.y) + 0.64 * abs(gate.x);
    float tiles = cell(3.8 * hall - 4.0 * t / TAU);
    float path = bell(12.0 * tiles) + 0.39 * bell(29.0 * (abs(tiles) - 0.16));
    col = pigment(-0.16 + 0.036 * gate.x) * (0.092 + 0.36 * path) * bell(0.84 * hall);
    col += pigment(0.19) * (0.28 + 0.38 * glow) * bell(5.5 * gate.y) * (0.34 + path);
    col += pigment(0.22) * 1.66 * bell(3.42 * length(p));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    // A star trapped between the keystones of a ruined city.
    vec2 ruin = vista + vec2(0.12 * sin(t), 0.33);
    float entryLight = bell(2.39 * length(p));
    float smoke = vaporAt(ruin * vec2(1.27, 5.8) + vec2(sin(t), cos(t)));
    vec3 ash = pigment(0.176 + 0.052 * smoke) * (0.17 + 1.26 * smoke) * (0.21 + 1.86 * entryLight);
    ash += pigment(0.25) * 1.63 * entryLight;
    ash = district(ash, ruin, t, 0.18, 9.6, 1.32);
    ash = tessellate(ash, vista + vec2(0.0, 0.34), t, 0.163, drift.x);
    col = ash + 0.29 * col;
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
        float s = v.z + 0.5 * v.x;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(3.9 * hit.y - 3.0 * t / TAU);
        float line = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        float shade = smoothstep(-0.97, 0.64, pos.z);
        float tint = -0.094 + 0.087 * s - 0.074 * pos.x;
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
        col *= 0.280 + 0.22 * diffuse;
        col += 0.660 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        float heart = 1.0 - smoothstep(0.38, 0.45, radius);
        float fire = bell(5.0 * (radius - 0.48));
        col += pigment(0.217) * (0.43 + glow) * (2.9 * fire + 0.73 * sheen);
        col += heart * (pigment(0.25) * 7.3 + vec3(3.82 * (1.0 - rim)));
        col += pigment(0.165) * 0.92 * bell(58.0 * (abs(cut) - 0.158));
        // A recessed triangular channel carries short banks of pilot lights.
        vec3 plate = vec3(rot(pos.xy, t + 0.49 * sin(4.0 * t) + mid), pos.z);
        plate = abs(vec3(plate.x, rot(plate.yz, 2.0 * t + 0.47)));
        float margin = min(plate.x, min(plate.y, plate.z)) - 0.105 * (1.0 + sin(4.0 * t)) - 0.09 * bass;
        float trench = bell((margin - 0.128) / (0.014 + pixel));
        float recess = 1.0 - smoothstep(0.009, 0.019, abs(margin - 0.18));
        float studs = bell(cell(17.0 * hit.y) / (0.123 + 12.0 * pixel));
        col *= 1.0 - 0.83 * recess;
        col += pigment(0.258) * (trench * (0.21 + 3.8 * studs) + 1.49 * rim * rim) * (1.0 - heart);
        col += vec3(1.24 * trench * studs);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.31 + 0.52 * heart + 0.29 * trench;
        col += pigment(0.201) * 2.46 * fire * rim;
        col = mix(haze, col * 0.72, coverage);
    }

    float baseStone = vista.y + 0.93 - 0.36 * abs(vista.x) + 0.149 * densityAt(13.0 * vista + vec2(sin(t), 0.0));
    vec3 hotRock = pigment(0.12) * (0.059 + 0.49 * bell(31.0 * baseStone));
    col = mix(hotRock, col, smoothstep(-0.012, 0.011, baseStone));
    col += fragments(rot(vista, 3.34), t, 0.233) * (0.17 + 0.56 * abs(vista.y));

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 flowUV = windowUV + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
