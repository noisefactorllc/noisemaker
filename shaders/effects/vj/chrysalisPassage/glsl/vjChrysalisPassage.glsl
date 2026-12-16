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
    for (int j = 0; j < 4; j++) {
        density += scale * densityAt(q);
        q = vec2(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    float advance = (10.0 * t + 1.6 * sin(3.0 * t)) / TAU;
    vec2 wander = vec2(0.17 * cos(2.0 * t), 0.16 * sin(2.0 * t));
    vec2 eye = p - wander;
    col = pigment(-0.133) * (0.029 + 0.46 * bell(5.1 * length(eye)));
    col += (pigment(0.348) + vec3(0.25)) * 1.76 * bell(21.0 * length(eye * vec2(0.71, 1.4)));
    for (int i = 0; i < 8; i++) {
        float z = (7.0 - float(i) + fract(-advance)) / 8.0;
        float gate = smoothstep(0.0, 0.129, z) * (1.0 - smoothstep(0.78, 1.0, z));
        float curl = 0.46 * sin(2.0 * t - 6.0 * z) + 0.64 * z;
        float breath = 0.5 + 0.5 * cos(3.0 * t + 10.0 * z);
        vec2 drift = vec2(0.207 * cos(2.0 * t + 5.8 * z), 0.104 * sin(3.0 * t + 7.0 * z));
        vec2 view = rot(eye, curl + 0.29 * mid);
        vec2 incline = vec2(0.227 * cos(t - 6.0 * z),0.169 * sin(t + 9.0 * z));
        float denom = max(0.46,1.0 + dot(incline,view));
        vec2 q = view * exp(4.37 * z - 1.49) / denom + drift;
        float rise = q.y + 0.14 * sin(3.2 * q.x + 3.0 * t - 6.0 * z);
        float opening = 0.43 + 0.29 * breath + 0.106 * bass;
        float r = length(vec2(q.x * 0.88, rise / opening));
        float d = r - 0.97 + 0.092 * cos(4.0 * q.x - 2.0 * t + z * 5.2);
        float weave = 34.0 * q.x + 5.2 * sin(4.1 * q.y + 6.0 * z - 2.0 * t) + 3.8 * mid;
        float warp = cos(weave + 4.6 * d);
        float weft = cos(weave - 7.2 * d + 2.0 * t);
        float skin = d - 0.027 * warp;
        float light = 6.3 * q.x - 3.9 * q.y + 3.0 * t + 7.0 * z;
        float glint = ridge(cos(light));
        float silk = 0.43 + 0.31 * warp + 0.21 * weft;
        float membrane = bell(4.6 * (skin - 0.052));
        float tint = 0.089 + 0.103 * sin(light + 2.4 * skin);
        float across = clamp((skin - 0.038) * 5.31,-1.0,1.0);
        float thickness = sqrt(max(0.0,1.0 - across * across));
        vec2 radial = vec2(0.77 * q.x,rise / (opening * opening));
        vec3 norm = normalize(vec3(across * radial / max(0.04,length(radial)) + incline * thickness,thickness + 0.001));
        float spec = ridge(dot(norm,vec3(-0.57,0.489,0.656)));
        vec3 shell = pigment(tint) * membrane * (0.12 + silk * 0.62 + 0.71 * glint) * (0.54 + 0.56 * thickness);
        shell += (vec3(0.35) + pigment(tint + 0.134)) * spec * spec * (1.39 + 1.46 * silk) * thickness;
        shell += pigment(-0.179) * (0.31 + 0.66 * ridge(weft)) * membrane;
        shell += enamel(skin, 0.023 + 0.011 * bass, 0.163, light) * (0.39 + 0.41 * silk);
        shell += neon(d + 0.118 + 0.055 * weft, 0.007, 0.31) * (0.15 + 0.83 * glint);
        float pearl = length(vec2(skin - 0.113, 0.154 * sin(weave * 0.5)));
        shell += neon(pearl, 0.012 + 0.009 * treble, 0.389) * (0.31 + glint);
        shell += vec3(0.66 * membrane * silk * glint);
        float thread = skin - 0.172 - 0.027 * cos(weave - 3.0 * t);
        shell += neon(thread, 0.004, -0.227) * silk * 0.44;
        float feather = 0.22 * cos(3.17 * q.x - 2.0 * t) + d;
        float stitch = ridge(cos(17.0 * feather + 1.4 * weft));
        shell += pigment(0.316) * stitch * membrane * (0.13 + 0.37 * glint);
        shell += pigment(0.12) * bell(31.0 * (feather + 0.25)) * ridge(warp) * 0.57;
        float sac = length(vec2(5.7 * (skin - 0.082), 1.87 * sin(weave * 0.5 + 0.4 * warp)));
        float pore = bell(13.0 * (sac - 0.57));
        float fibres = ridge(cos(65.0 * skin + 6.0 * silk));
        shell *= 0.37 + 0.68 * fibres;
        shell += pigment(0.14) * membrane * (0.17 * fibres + 0.87 * pore);
        shell += (pigment(-0.058) + vec3(0.24)) * bell(4.68 * sac) * (0.86 + 1.52 * glint);
        float foldDepth = abs(skin + 0.038) - 0.072;
        float ridgeLight = bell(106.0 * (foldDepth + 0.017));
        float tendril = length(vec2(1.47 * skin, 0.12 * sin(weave * 0.24 + 1.1 * breath))) - 0.048;
        float grove = 1.0 - smoothstep(-0.022, 0.021, foldDepth);
        shell *= 1.0 - grove * 0.94;
        shell += (pigment(0.19) + vec3(0.16)) * (0.17 + 1.76 * glint + 0.39 * silk) * ridgeLight;
        shell += pigment(-0.091) * (0.58 + 1.28 * breath + 0.64 * treble) * bell(119.0 * tendril);
        shell += pigment(0.46) * bell(41.0 * (sac - 0.45)) * (1.22 + 0.91 * glint);
        col *= 1.0 - gate * max(grove, (0.82 + 0.15 * silk) * membrane);
        col += gate * (1.07 - 0.944 * z) * shell;
        if (z < 0.76) {
            // Keep the same glint on each passing layer when the stack recycles.
            float layerNo = floor(fract((8.0 * z + advance + 0.25) / 10.0) * 10.0);
            vec2 dustGrid = q * 5.9 + 0.18 * vec2(cos(t + layerNo), sin(2.0 * t - layerNo));
            vec3 tileSeed = vec3(floor(dustGrid), layerNo);
            vec3 flicker = fract(tileSeed * vec3(0.195, 0.287, 0.417) + vec3(0.359, 0.73, 0.26));
            flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3(8.17, 5.9, 12.4)));
            vec2 speck = fract(dustGrid) - vec2(0.18) - 0.64 * flicker.xy;
            float radiusDust = 0.042 * (0.43 + 0.86 * flicker.z);
            float blur = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
            float profile = (length(speck * vec2(1.32, 0.58))) / (radiusDust + blur);
            float coverDust = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
            float twinkle = smoothstep(0.53, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
            col += (pigment(0.354) + vec3(0.39)) * gate * coverDust * twinkle * (0.65 + treble) * (1.0 - smoothstep(0.46, 0.76, z));
        }
    }

    float tissue = vaporAt(eye * 5.1 + vec2(cos(2.0 * t), sin(t)));
    col *= 0.78 + 0.96 * tissue;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
