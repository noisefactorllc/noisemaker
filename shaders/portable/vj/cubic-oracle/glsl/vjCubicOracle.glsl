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
    vec3 q = vec3(rot(point.xy, 0.41 * sin(4.0 * t) + 0.6 * mid + 0.19), point.z);
    q = vec3(q.x, rot(q.yz, 2.0 * t + 0.48));
    q = vec3(rot(q.xz, 0.61 * sin(3.0 * t)), q.y);
    vec3 a = abs(q);
    float d = max(max(a.x, a.y), a.z) - 0.665;
    float s = 1.0;
    for (int j = 0; j < 2; j++) {
        vec3 v = abs(fract(q * (s / 1.33) + vec3(0.5)) - vec3(0.5));
        float crossCut = min(max(v.x, v.y), min(max(v.y, v.z), max(v.z, v.x)));
        float aperture = 0.203 + 0.059 * bass + 0.088 * sin(4.0 * t + 2.36 * float(j));
        d = max(d, (aperture - crossCut) * 1.33 / s);
        s *= 3.0;
    }
    d -= 0.016;
    float stripe = a.x + a.y + a.z - max(max(a.x, a.y), a.z);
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

    vec2 drift = vec2(0.34 * sin(2.0 * t), 0.04 * cos(3.0 * t));
    p -= drift;
    float lens = 2.42 + 0.25 * sin(4.0 * t);
    vec3 ray = normalize(vec3(p, -lens));
    vec3 origin = vec3(0.0, 0.0, 3.55);
    float reach = 1.47;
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
    // Perspective light boxes sweep past the aperture.
    vec2 room = rot(p + drift * 0.58, 0.25 * sin(3.0 * t) + 0.2 * mid);
    vec2 walls = abs(room) * vec2(0.72, 1.0);
    float edge = max(walls.x, walls.y);
    float lane = min(walls.x, walls.y) / max(edge, 0.1);
    float frame = cell(3.2 * log(0.38 + edge) - 3.0 * t / TAU);
    float pulse = bell(10.0 * frame) + 0.48 * bell(23.0 * (frame - 0.139));
    float rails = bell(13.0 * cell(lane * 4.0)) * smoothstep(0.18, 0.6, edge);
    col = pigment(0.43) * (0.087 + 0.48 * pulse + 0.27 * rails);
    col += pigment(0.23) * (0.09 + 0.86 * glow) * (pulse * rails + bell(2.8 * edge));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    col = 0.79 * col + 1.04 * gallery(rot(windowUV, 0.0), t, -0.24, 4.0);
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
        float s = v.x - v.z + v.y;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(2.13 * hit.y - 3.0 * t / TAU);
        float line = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        float shade = smoothstep(-0.97, 0.64, pos.z);
        float tint = 0.097 * s + 0.072 * sin(3.0 * t) + 0.16 * abs(n.y);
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
        col += 0.930 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        float tile = cell(5.0 * hit.y);
        float scan = bell(22.0 * tile) * (0.31 + 1.41 * ridge(cos(9.0 * pos.z + 6.0 * t)));
        col += pigment(0.31) * scan * (0.84 + treble);
        col *= 0.38 + 0.62 * smoothstep(0.49, 0.86, radius);
        // Angle-cut tiled cladding has inset luminous sockets.
        vec3 panel = vec3(rot(pos.xy, 0.41 * sin(4.0 * t) + 0.6 * mid + 0.19), pos.z);
        panel = vec3(panel.x, rot(panel.yz, 2.0 * t + 0.48));
        panel = vec3(rot(panel.xz, 0.61 * sin(3.0 * t)), panel.y);
        vec3 grid = abs(fract(panel * 6.767 + vec3(0.5)) - vec3(0.5));
        float bevel = max(grid.x, max(grid.y, grid.z));
        float tracery = bell((bevel - 0.411) / (0.034 + 7.0 * pixel));
        float port = bell((length(grid) - 0.246) / (0.035 + 7.0 * pixel));
        float blink = ridge(cos(23.0 * hit.y - 7.0 * t));
        col *= 1.0 - 0.61 * tracery;
        col += pigment(0.621) * (0.15 + 2.6 * blink) * (0.43 * tracery + port);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col = mix(haze, col * 0.72, coverage);
    }

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
