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

float box(vec2 v, vec2 extent) {
    vec2 q = abs(v) - extent;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
}

// Smooth lattice field. Integer corner products stay inside exact float range.
float grit(vec2 p) {
    vec2 base = floor(p);
    vec2 f = fract(p);
    f = f * f * (vec2(3.0) - 2.0 * f);
    vec4 u = vec4(base.x) + vec4(0.0, 1.0, 0.0, 1.0);
    vec4 v = vec4(base.y) + vec4(0.0, 0.0, 1.0, 1.0);
    u -= 251.0 * floor(u / 251.0);
    v -= 241.0 * floor(v / 241.0);
    vec4 z = (u + vec4(57.0)) * (v + vec4(83.0)) + u * u + v * v;
    z -= 257.0 * floor(z / 257.0);
    z = fract(z * z / 263.0);
    return mix(mix(z.x, z.y, f.x), mix(z.z, z.w, f.x), f.y);
}

float relief(vec2 p) {
    vec2 q = vec2(1.69 * p.x - 1.34 * p.y, 1.34 * p.x + 1.69 * p.y);
    return 0.56 * grit(p) + 0.29 * grit(q) + 0.15 * grit(5.17 * p);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 centerUV = p - vec2(0.104 * sin(2.0 * t),0.259 + 0.081 * sin(3.0 * t));
    float yaw = 0.26 * sin(t - 0.69);
    float denom = max(0.43,cos(yaw) + 0.41 * centerUV.x * sin(yaw));
    vec2 moon = vec2(centerUV.x,centerUV.y * cos(yaw)) / denom;
    vec2 axial = (vec2(sin(yaw),0.0) + 0.41 * centerUV) / denom;
    float r = length(moon);
    float radius = 0.27 + 0.066 * 0.18;
    float a = angleOf(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    vec2 stars = rot(p, 0.12 * sin(t)) * 13.0;
    vec2 center = floor(stars);
    vec2 seed = fract(center * vec2(0.1317, 0.0931));
    seed += vec2(dot(seed, seed.yx + vec2(19.19)));
    float flicker = 19.0 * fract((seed.x + seed.y) * seed.y);
    float star = length(fract(stars) - vec2(0.5) - 0.36 * sin(vec2(flicker, 3.1 * flicker)));
    col += vec3(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * 0.16));

    // Wind shears the high cirrus across a slower band of luminous haze.
    vec2 windPos = p + vec2(0.38 * sin(t), 0.052 * cos(2.0 * t));
    vec2 stratus = vec2(4.6 * windPos.x + 0.76 * windPos.y, 2.1 * windPos.y + 0.6 * sin(5.08 * windPos.x + t));
    float vapour = relief(stratus + vec2(0.76 * sin(t + 2.37 * windPos.y), 0.6 * cos(2.0 * t - 1.73 * windPos.x)));
    float wisps = relief(stratus * vec2(3.76, 3.18) + vec2(vapour, 3.9 * vapour));
    float billows = 0.72 * vapour + 0.28 * wisps;
    float threadLight = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    float lightReach = bell(length(moon) * 1.51);
    float thinAir = bell(2.29 * (windPos.y - 0.186));
    vec3 coldSky = mix(pigment(0.094), vec3(0.96, 0.94, 0.93), 0.096);
    vec3 sunlit = mix(pigment(0.657), vec3(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    // The concourse roof and distant departure gantries move in parallax.
    vec2 view = vec2(p.x,p.y + 0.243 - 0.142 * 0.18);
    for (int bay = 0; bay < 3; bay++) {
        float rank = float(bay);
        float dist = 1.71 - rank * 0.53;
        vec2 concourse = view * dist + vec2(-0.21 * sin(t),-0.289);
        float span = abs(concourse.x);
        float xBay = span - 0.941;
        float support = abs(xBay + 0.223 * concourse.y) - 0.041;
        float roof = concourse.y - 0.361 + 0.208 * span;
        float backRoof = roof + (view.y + 0.208 * abs(view.x)) * 0.137;
        float backSupport = xBay + 0.223 * concourse.y + (abs(view.x) + 0.223 * view.y) * 0.137;
        float wall = min(support, abs(roof) - 0.04);
        float brace = abs(xBay + 0.751 * roof - 0.041) - 0.019;
        float girder = min(wall, max(brace, abs(roof) - 0.137));
        float steel = grit(vec2(19.41 * xBay, 26.1 * roof));
        float strip = ridge(cos(32.71 * concourse.x - 4.0 * t + rank));
        vec3 metal = coldSky * (0.071 + 0.33 * steel) / (0.51 + rank);
        metal += sunlit * (0.32 + strip * 2.97) * bell(94.0 * (roof + 0.031));
        metal += coldSky * (0.77 + 0.49 * steel) * bell(138.31 * girder);
        float side = min(max(roof - 0.04,-backRoof - 0.04),max(xBay + 0.223 * concourse.y - 0.041,-backSupport - 0.041));
        float bevelD = min(abs(backRoof + 0.026),abs(backSupport + 0.017));
        vec3 shadow = coldSky * (0.074 + 0.11 * steel) + sunlit * (0.19 + strip) * bell(79.0 * bevelD);
        col = mix(col,shadow,1.0 - smoothstep(-0.004,0.004,side));
        col = mix(col,metal,1.0 - smoothstep(-0.004,0.005,girder));
    }
    // Steel trusses taper into the dark roof above the board.
    float roofZ = 0.87 / max(0.139,view.y);
    float beams = abs(p.x * roofZ - 0.21 * sin(t));
    float ceilingY = 0.763 - roofZ + 0.17 * beams;
    float beamX = cell(2.7 * beams + 0.71 * ceilingY);
    float braceUV = abs(abs(beamX) + 3.21 * ceilingY - 0.401) - 0.047;
    float roofline = min(abs(ceilingY) - 0.017, max(braceUV, -ceilingY));
    vec3 roofMetal = coldSky * (0.074 + 0.368 * wisps) * (0.39 + 0.71 * beamX);
    roofMetal += sunlit * (0.26 + 0.63 * lightReach) * bell(81.9 * beamX) * bell(61.3 * ceilingY);
    float truss = sqrt(max(0.0,1.0 - 3.91 * beamX * beamX));
    roofMetal += sunlit * (0.29 + lightReach) * truss * bell(18.0 * (beamX - 0.31 * truss));
    col = mix(col,roofMetal,1.0 - smoothstep(-0.003,0.006,roofline));
    // A wave train folds around the central glass and is refracted inside it.
    float b = radius + 0.038 * cos(5.0 * t);
    float lens = 1.0 - smoothstep(-0.009, 0.0, r - b);
    float barrel = length(moon + 0.174 * axial) - b;
    float wall = min(r - b,barrel) - 0.027;
    float zCase = clamp((r - b - 0.027) / max(0.001,r - b - barrel),0.0,1.0);
    float lips = bell(14.0 * (zCase - 0.137)) + bell(13.0 * (zCase - 0.91));
    vec3 casing = coldSky * (0.037 + 0.241 * lips + 0.14 * cos(14.0 * a) * cos(14.0 * a));
    casing += sunlit * (0.22 + 0.97 * lips) * ridge(cos(3.0 * a + t));
    col = mix(col,casing,1.0 - smoothstep(-0.005,0.005,wall));
    vec2 displaced = moon * (1.0 - 0.61 * bell(3.1 * (r - b)));
    displaced = mix(displaced, rot(moon, 0.79 * sin(2.0 * t - 4.1 * r) + 4.0 * r) * 1.274, lens);
    float slot = floor(22.0 * displaced.x + 0.5);
    float y = 0.101 * sin(0.271 * slot - 6.0 * t + 1.66 * sin(t - 0.079 * slot)) + 0.084 * cos(0.157 * slot + 4.0 * t);
    float drive = pulse(0.32 * slot - 5.0 * t + 1.49 * sin(0.64 * slot + 3.0 * t));
    float height = 0.068 + (0.278 + 0.226 * 0.24) * drive;
    float d = box(vec2(cell(displaced.x * 22.0) / 22.0, displaced.y - y), vec2(0.012, height));
    float tint = 0.181 * sin(0.118 * slot + 2.0 * t) + 0.36 * lens;
    float bands = cell((displaced.y - y) * 24.0 - 3.0 * t / TAU);
    float pillar = cell(displaced.x * 22.0) / 0.264;
    float drum = sqrt(max(0.0,1.0 - pillar * pillar));
    col += pigment(tint) * (0.47 + 0.86 * pulse(bands * TAU)) * (1.0 - smoothstep(-0.005,0.002,d)) * (0.18 + 0.77 * drum + 0.57 * bell(11.0 * (pillar - 0.47 * drum)));
    col += neon(d, 0.003 + 0.16 * 0.003, tint);
    col *= 0.261 + 0.739 * smoothstep(b - 0.04, b + 0.047, r);
    col += pigment(0.193) * (0.61 + 0.8 * 0.18) * bell(12.0 * r);
    col += enamel(r - b, 0.024, 0.49, 5.0 * t + 4.0 * a);
    float glass = sqrt(max(0.0, 1.0 - r * r / (b * b)));
    float glint = 0.81 * bell(35.1 * (r - b + 0.066)) * ridge(cos(a - 2.14 + 0.44 * cos(2.0 * t)));
    col += (coldSky * 0.31 * glass + vec3(1.71 * glint)) * lens;
    // Illuminated minute marks and steel hands behind the clock crystal.
    float link = abs(abs(moon.x) - 0.57 * b);
    float cable = max(link - 0.0067, b * 0.71 - moon.y);
    float chain = bell(7.14 * cell(24.18 * moon.y));
    col = mix(col, coldSky * (0.156 + 0.421 * chain), 1.0 - smoothstep(-0.004, 0.003, cable));
    float bevel = abs(r - b - 0.012) - 0.01;
    col += sunlit * (0.41 + 0.81 * ridge(cos(3.0 * a + t))) * bell(137.0 * bevel);
    float minute = a * 36.0 / TAU;
    float hour = a * 12.0 / TAU;
    float tick = max(abs(cell(minute)) * 0.179 - 0.017, abs(r - 0.878 * b) - 0.013);
    float bold = max(abs(cell(hour)) * 0.173 - 0.011, abs(r - 0.784 * b) - 0.024);
    col *= 1.0 - 0.46 * lens;
    col += sunlit * (0.941 + pulse(t + a)) * bell(157.41 * min(tick, bold)) * lens;
    vec2 shortArm = rot(moon - 0.021 * axial,t);
    vec2 longArm = rot(moon - 0.032 * axial,6.0 * t);
    float hand = box(shortArm - vec2(0.0, 0.21 * b), vec2(0.009, 0.32 * b));
    float seconds = box(longArm - vec2(0.0, 0.33 * b), vec2(0.005, 0.419 * b));
    col += vec3(1.61, 1.69, 1.83) * bell(181.0 * hand) + pigment(0.557) * 2.71 * bell(144.0 * seconds);
    vec2 hub = (moon - 0.033 * axial) / 0.034;
    float hubZ = sqrt(max(0.0,1.0 - dot(hub,hub)));
    col = mix(col,sunlit * (0.21 + 0.46 * hubZ + 1.61 * bell(7.4 * length(hub - vec2(-0.27,0.47)))),smoothstep(0.0,0.38,hubZ));
    vec3 normal = normalize(vec3(moon / b + vec2(yaw,0.0),glass + 0.001));
    float highlight = ridge(dot(normal,vec3(-0.61,0.59,0.523)));
    col += vec3(1.79 * highlight * highlight) * lens;
    float h = -p.y - 0.243 + 0.142 * 0.18;
    float z = 1.0 / (0.097 + max(0.0, h));
    float x = p.x * z + 0.36 * sin(3.0 * t);
    float groove = cell(0.92 * z + 7.0 * t / TAU);
    vec3 road = neon(groove, 0.013 + 0.023 * 0.16, 0.22) * (0.3 + pulse(6.0 * x + 5.0 * t));
    road += neon(abs(x) - 1.32, 0.032, 0.492);
    road += pigment(tint) * bell(6.31 * h) * (0.23 + 0.63 * drive);
    road += neon(abs(x) - 0.69, 0.016, 0.12) * (0.53 + 2.0 * ridge(cos(z * 3.6 + 8.0 * t)));
    float deck = relief(vec2(8.3 * x, 26.81 * z + 1.61 * cos(2.0 * t)));
    float tile = min(abs(cell(0.86 * z + 6.0 * t / TAU)), abs(cell(1.62 * x)));
    float lamp = bell(24.11 * (abs(x) - 1.81)) * bell(7.3 * groove);
    road += coldSky * (0.051 + 0.26 * deck) * (0.33 + 1.11 * drive);
    road += sunlit * (0.139 * bell(13.0 * tile) + 3.71 * lamp) * (0.31 + deck);
    road += pigment(tint) * (0.16 + 0.53 * deck) * bell(4.1 * h) * pulse(67.3 * p.x + 1.18 * deck);
    float stepY = cell(1.07 * z + 8.0 * t / TAU);
    float tracks = abs(abs(x) - 0.497);
    float sleeper = max(abs(stepY) - 0.111, abs(x) - 0.733);
    road = mix(road, coldSky * (0.067 + 0.27 * deck), 1.0 - smoothstep(-0.007, 0.008, sleeper));
    road += sunlit * (0.19 + 0.91 * deck) * bell(76.17 * tracks) * smoothstep(0.0, 0.174, h);
    col = mix(col, road, smoothstep(-0.003, 0.015, h));
    col += pigment(0.114) * 0.32 * bell(h * 25.0);
    // The near platform projects past the signal gantries.
    float rail = max(abs(p.x), 0.071);
    float ledge = (p.y + 0.241 - 0.142 * 0.18) / rail + 0.44;
    float railUV = 1.67 / rail + 6.0 * t / TAU;
    float platform = max(abs(ledge) - 0.061, 0.17 - rail);
    float post = max(abs(cell(railUV)) - 0.059, abs(ledge - 0.374) - 0.374);
    float signal = max(abs(cell(railUV)) - 0.093, abs(ledge - 0.714) - 0.143);
    float guard = min(platform, min(post, signal));
    float warning = bell(11.2 * cell(railUV * 5.0 + 4.14 * ledge - 2.0 * t / TAU));
    vec3 steel = coldSky * (0.027 + 0.171 * deck) + sunlit * 0.73 * warning * bell(14.9 * ledge);
    float postU = cell(railUV) / 0.061;
    float postZ = sqrt(max(0.0,1.0 - postU * postU));
    steel += coldSky * (0.37 * postZ + 0.38 * bell(6.1 * (postU + 0.51 * postZ)));
    vec2 signalUV = vec2(cell(railUV),ledge - 0.743) / 0.063;
    float signalZ = sqrt(max(0.0,1.0 - dot(signalUV,signalUV)));
    steel += pigment(0.49 + 0.16 * drive) * (1.43 + 1.27 * drive) * signalZ;
    steel += vec3(1.86 * bell(7.4 * length(signalUV - vec2(-0.33,0.45))));
    float lightBox = length(vec2(cell(railUV), ledge - 0.743));
    steel += sunlit * 0.47 * bell(71.18 * (lightBox - 0.063));
    steel += coldSky * (0.26 + deck) * bell(126.71 * guard);
    steel += coldSky * 0.23 * bell(21.31 * (cell(railUV) + 0.037));
    col = mix(col, steel, smoothstep(0.18, 0.63, rail) * (1.0 - smoothstep(-0.009, 0.007, guard)));

    col *= 0.73;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
