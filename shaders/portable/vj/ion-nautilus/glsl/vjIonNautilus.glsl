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
    vec3 q = vec3(rot(point.xy, 2.0 * t + 0.83 * mid), point.z);
    q = vec3(q.x, rot(q.yz, 0.27 + 0.89 * sin(3.0 * t)));
    vec2 s = fold(q.xy, 13.0);
    float spiral = dot(q.xy, vec2(cos(5.0 * t), sin(5.0 * t)));
    float crest = 2.0 * spiral * spiral - dot(q.xy, q.xy);
    float globe = length(vec3(s - vec2(0.76 + 0.09 * crest, 0.0), q.z - 0.24 * spiral)) - 0.121 - 0.043 * bass - 0.068 * spiral;
    float tube = length(vec2(length(q.xy) - 0.55 - 0.046 * sin(4.0 * t), q.z + 0.11 * crest)) - 0.048;
    float pearl = length(q) - 0.26 - 0.09 * bass - 0.056 * sin(5.0 * t);
    float d = min(globe * 0.86, min(tube, pearl));
    float stripe = q.z - 0.76 * q.y + 0.42 * q.x;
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

// Repeated stone bays, lit keystones and the narrow windows above the arches.
vec3 arcade(vec3 sky, vec2 uv, float t, float tint, float density) {
    float x = uv.x * density;
    float u = abs(fract(x) - 0.5);
    float y = uv.y * density;
    float key = seedAt(vec2(floor(x), 37.0));
    float vault = length(vec2(u, max(0.0, y - 0.49))) - 0.381;
    float door = min(vault, y + 0.083);
    float cap = 0.98 + 0.091 * (1.0 - smoothstep(0.21, 0.46, u)) + 0.052 * key;
    float top = max(y - cap, -door);
    float base = top;
    float angle = atan(y - 0.49, u + 0.000001);
    float rib = bell(7.0 * sin(13.0 * angle)) * smoothstep(0.48, 0.61, y);
    float pillar = bell(69.0 * (u - 0.421)) + 0.67 * bell(121.0 * (u - 0.481));
    float lamp = bell(23.0 * length(vec2(u, y - 0.942)));
    float light = 0.18 + 0.85 * ridge(cos(2.0 * t + 6.3 * key));
    float edge = bell(92.0 * vault) + bell(79.0 * (vault - 0.071));
    vec3 brick = pigment(tint - 0.122 + 0.09 * key) * (0.057 + 0.17 * rib + 0.26 * pillar);
    float mask = 1.0 - smoothstep(-0.005, 0.005, base);
    vec3 col = mix(sky, brick + sky * 0.07, mask);
    col += pigment(tint) * (light * edge * 0.72 + 0.35 * pillar) * smoothstep(-0.09, 0.03, y) * (1.0 - smoothstep(1.01, 1.04, y));
    return col + (pigment(tint + 0.12) + vec3(0.36)) * (3.2 * light * lamp + 0.32 * bell(79.0 * (y - cap)));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;

    vec2 drift = vec2(0.47 * cos(t), 0.057 * sin(4.0 * t));
    p -= drift;
    float lens = 2.97 + 0.36 * sin(3.0 * t);
    vec3 ray = normalize(vec3(p, -lens));
    vec3 origin = vec3(0.0, 0.0, 3.55);
    float reach = 1.38;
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
    // The orbital wake unwinds into a spiral of amber beads.
    vec2 wake = p + drift * 0.49;
    float ring = length(wake);
    float turn = angleOf(wake);
    float spiral = cell(2.22 * ring - (3.0 * turn + 5.0 * t) / TAU);
    float beads = ridge(cos(27.0 * turn + 7.0 * t - 8.0 * ring));
    float trace = bell(8.5 * spiral) * (0.23 + 0.82 * beads);
    col = pigment(0.54 + 0.089 * cos(turn)) * (0.077 + 0.4 * bell(ring - 1.05)) * (0.36 + trace);
    col += pigment(0.12) * (0.1 + 0.68 * trace) * smoothstep(0.3, 0.91, ring) * bell(1.4 * (ring - 0.94));
    col += pigment(0.048) * (0.24 + 0.42 * glow) * bell(5.0 * (ring - 0.37));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    // The nacre chambers turn in an underwater colonnade.
    float beams = vaporAt(vec2(3.1 * vista.x + 1.24 * vista.y + sin(t), 0.26 * vista.y + 0.74 * cos(t)));
    float shaftLight = smoothstep(-1.22, 1.52, vista.y);
    vec3 grotto = pigment(0.468) * (0.11 + 2.6 * beams * beams * shaftLight);
    grotto += pigment(0.347) * 0.38 * bell(2.4 * (vista.y + 0.41));
    grotto = arcade(grotto, vista * vec2(0.73, 0.512) + vec2(0.073 * cos(t), 0.369), t, 0.48, 1.038);
    col = vesicles(grotto, vista * 0.83, t, 0.091) + col * 0.41;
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
        float s = v.y + 0.67 * v.z;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(3.4 * hit.y + 4.0 * t / TAU);
        float line = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        float shade = smoothstep(-0.97, 0.64, pos.z);
        float tint = 0.074 * hit.y + 0.032 * s + 0.34 * (1.0 - smoothstep(0.44, 0.52, radius));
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
        col *= 0.590 + 0.22 * diffuse;
        col += 0.820 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        float pearl = 1.0 - smoothstep(0.41, 0.5, radius);
        float iris = bell(16.0 * (length(pos.xy) - 0.16 - 0.04 * cos(5.0 * t)));
        col += pigment(0.47) * (2.53 * pearl * iris + 0.68 * rim);
        col += pigment(0.046) * 1.29 * ridge(cos(11.0 * hit.y + 5.0 * t)) * (0.46 + diffuse);
        // Layered nacre around the black iris.
        vec3 inner = refract(ray, n, 0.686);
        float depth = dot(inner, vec3(0.57, 0.61, -0.31));
        float band = hit.y * 9.0 + 1.81 * depth + 0.124 * sin(23.0 * pos.x + 2.0 * t);
        float nacre = bell(cell(band) / (0.102 + 11.0 * pixel));
        vec3 film = vec3(0.47) + 0.53 * cos(vec3(14.0, 18.0, 22.0) * (0.11 + rim + 0.19 * depth));
        col += film * nacre * (0.45 + 1.69 * sheen);
        col *= 1.0 - 0.87 * pearl * (1.0 - smoothstep(0.062, 0.114, length(pos.xy))) * (1.0 - specular);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.48 + 0.21 * nacre + 0.41 * pearl;
        col += pigment(0.39) * beams * (0.49 + 1.31 * rim + 0.59 * iris);
        col = mix(haze, col * 0.72, coverage);
    }

    float reefLine = vista.y + 0.83 + 0.087 * sin(2.83 * vista.x + t) + 0.107 * sin(7.45 * vista.x - t);
    float kelp = 0.061 * sin(6.2 * vista.y + t + 4.7 * vista.x);
    float algae = vaporAt(vec2(30.0 * vista.x + 22.0 * kelp, 3.3 * vista.y));
    float tips = reefLine - 0.51 * (algae - 0.43);
    float spray = densityAt(vec2(85.0 * vista.x, 42.0 * tips));
    float tendril = abs(fract(24.0 * (vista.x + kelp)) - 0.5);
    float veins = bell(29.0 * tendril) * smoothstep(0.19, 0.74, spray);
    vec3 coral = pigment(0.287 + 0.29 * spray) * (0.042 + 0.37 * algae * algae + 0.93 * veins);
    col = mix(coral, col, smoothstep(-0.034, 0.007, tips));
    col += pigment(0.166) * (0.19 + 1.11 * veins) * bell(71.0 * tips);

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 flowUV = windowUV + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
