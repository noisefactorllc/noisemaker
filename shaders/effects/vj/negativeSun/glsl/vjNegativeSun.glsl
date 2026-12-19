#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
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

// Pixel footprint controls the core. The wider optical halo stays in field units.
vec3 neon(float d, float width, float tint) {
    float span = max(width, 0.55 * fwidth(d));
    float core = bell(d / span) * (width / span);
    float halo = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3(0.55 * core * core);
}

// Signed profile of a rounded band with a moving reflection and two cut edges.
vec3 enamel(float d, float width, float tint, float light) {
    float v = d / width;
    float aa = max(fwidth(v), 0.001);
    float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    float sheen = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    vec3 metal = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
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

// Fold a glowing dust lane back into shadow before adding the nearer stars.
vec3 nebula(vec2 uv, float t, float tint) {
    vec2 lane = rot(uv, 0.52) + vec2(0.11 * sin(t - 1.73 * uv.y), 0.06);
    float folds = vaporAt(lane * vec2(1.6, 2.7) + vec2(cos(2.0 * t - 1.71 * lane.y), sin(t + 1.13 * lane.x)) * 0.47);
    float strand = lane.y + 1.31 * (folds - 0.48) - 0.21 * sin(2.5 * lane.x + t);
    float gas = vaporAt(lane * vec2(4.7, 8.1) + vec2(3.0 * folds, strand));
    float rim = bell(8.1 * strand) * smoothstep(0.27, 0.83, gas);
    vec3 light = pigment(tint + 0.27 * folds) * (0.093 + 1.38 * rim) * gas;
    light += pigment(tint - 0.28) * bell(14.0 * (strand + 0.12)) * (0.18 + gas * gas);
    light += pinlights(lane, 27.0, t, tint, 0.0) * (0.81 - 0.6 * gas);
    light *= 0.16 + 0.84 * smoothstep(0.18, 0.55, gas);
    light += pinlights(uv + vec2(0.34, 0.0), 8.0, t, tint + 0.31, 0.007);
    return light;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 windowUV = p;

    p.x -= 0.53 * sin(t);
    p.y += 0.18 * sin(2.0 * t);

    vec2 q = p * (1.24 + 0.18 * cos(2.0 * t));
    float weight = 1.0;
    for (int i = 0; i < 9; i++) {
        float k = float(i);
        q = rot(q / max(0.19, dot(q, q)), 0.42 * sin(t) + 0.64 * 0.24);
        q.x = abs(q.x) - 0.77 - 0.25 * 0.18;
        float d = max(abs(q.x) - 0.29, abs(q.y) - 0.51);
        float s = q.x + q.y + 0.5 * k;
        float tint = k * 0.107 + 0.052 * cos(s);
        float spark = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * 0.16) * neon(d, 0.012 + 0.011 * 0.16, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += 0.16 * weight * 0.47 * neon(d - 0.07, 0.011, tint + 0.1);
        weight *= 0.77;
    }
    float sun = length(p) - 0.56 - 0.13 * cos(2.0 * t) - 0.08 * 0.18;
    float coast = sun + 0.024 * sin(17.0 * angleOf(p) + t);
    col *= 0.04 + 0.96 * smoothstep(-0.04, 0.021, sun);
    col += pigment(0.47) * 0.08 * (1.0 - smoothstep(-0.09, 0.0, sun));
    col += enamel(sun, 0.043, 0.45, 4.0 * p.y + t) + (0.2 + 0.16) * neon(coast + 0.083, 0.009, 0.26);

    float arc = angleOf(p) + 1.2 * length(p);
    float flare = ridge(cos(13.0 * arc - 6.0 * t + sin(8.0 * arc + 2.0 * t)));
    col += pigment(0.38 + 0.14 * sin(arc + t)) * bell(6.0 * sun) * (0.33 + 1.79 * flare);

    float transmission = bell(4.5 * dot(col, vec3(0.28, 0.55, 0.17)));
    col += nebula(rot(windowUV, 2.82), t, 0.46) * transmission;

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 flowUV = windowUV + vec2(0.16 * sin(2.0 * t - 1.37 * windowUV.y), 0.21 + 0.05 * cos(t));
    float motes = 0.46 + 0.64 * 0.16 + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Reconstruct the surface normal before the front half of the ring.
    vec2 uv = p / (length(p) - sun);
    vec3 n = vec3(uv, sqrt(max(0.0, 1.0 - dot(uv, uv))));
    vec2 world = rot(n.xz, 0.41 * sin(t + 2.11 * n.y));
    float density = vaporAt(4.27 * vec2(world.x, n.y) + world.y);
    float rim = 1.0 - n.z;
    float sunrise = ridge(dot(n, normalize(vec3(cos(t), 0.52, -0.19))));
    vec3 obsidian = pigment(0.572 + density * 0.22) * (0.013 + 0.193 * density * rim + 0.06 * n.y);
    obsidian += pigment(0.337) * (0.11 + 0.16 + 1.27 * density) * (ridge(rim) + sunrise);
    col = mix(col, obsidian, 1.0 - smoothstep(-0.031, -0.008, sun));

    // Intersect the tilted sheet on opposite sides of the eclipse.
    float radius = length(p) - sun;
    vec2 orbit = rot(p, 0.32 + 0.13 * sin(t));
    orbit.y *= 2.72 + 0.81 * cos(2.0 * t);
    float radial = length(orbit);
    float azimuth = angleOf(orbit);
    float filament = sin(35.0 * radial + 4.0 * azimuth - 5.0 * t + 1.39 * sin(t - 6.73 * radial + 3.0 * azimuth)) + 0.41 * cos(94.0 * radial - 7.0 * azimuth + 8.0 * t);
    float dust = vaporAt(rot(orbit, 0.41 * sin(2.0 * t - 3.17 * length(orbit))) * 4.0);
    float plume = 0.27 + dust * dust * (3.7 + 2.12 * filament);
    float lane = radial - 1.49 * radius;
    float heat = ridge(cos(azimuth + 1.1 * sin(t)));
    vec3 ring = (pigment(0.12 + 0.14 * filament + 0.22 * dust) + vec3(0.12 + 0.28 * heat)) * plume;
    ring *= (0.46 + 1.37 * heat + 0.18) * (bell(3.2 * lane) + 1.9 * bell(33.0 * lane));
    ring *= smoothstep(0.03, 0.18, radial - radius);
    col += ring * smoothstep(-0.01, 0.01, orbit.y);
    col *= 0.007 + 0.993 * smoothstep(-0.082, 0.001, sun);
    col += pigment(0.48) * bell(112.0 * (sun + 0.042)) * (0.46 + 1.47 * flare);
    col += ring * (1.0 - smoothstep(-0.01, 0.01, orbit.y));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
