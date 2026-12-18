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
uniform mat4 viewMatrix;
uniform float viewTanHalfFov;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
bool rigChanged() {
    return any(notEqual(viewMatrix[3].xyz, vec3(0.0, 0.0, -5.0))) ||
        any(notEqual(viewMatrix[0].xyz, vec3(1.0, 0.0, 0.0))) ||
        any(notEqual(viewMatrix[1].xyz, vec3(0.0, 1.0, 0.0))) ||
        any(notEqual(viewMatrix[2].xyz, vec3(0.0, 0.0, 1.0))) ||
        viewTanHalfFov != 0.5773502691896258;
}

float rigFov() {
    return viewTanHalfFov / 0.5773502691896258;
}

vec3 rigOrigin(vec3 eye, vec3 right, vec3 up, vec3 ahead, float focusDistance) {
    vec3 offset = -viewMatrix[3].xyz;
    vec3 position = vec3(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    vec3 shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

vec3 rigDirection(vec3 ray, vec3 right, vec3 up, vec3 ahead) {
    vec3 localRay = vec3(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    vec3 worldRay = vec3(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}


const float TAU = 6.28318530718;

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

// Ray parameter and local coordinates on the nearest face of an oriented ellipsoid.
vec4 ovalHit(vec3 rayDir, vec3 center, vec3 axis, vec3 flank, vec3 radii) {
    vec3 up = cross(axis,flank);
    vec3 o = -vec3(dot(center,axis),dot(center,flank),dot(center,up))/radii;
    vec3 d = vec3(dot(rayDir,axis),dot(rayDir,flank),dot(rayDir,up))/radii;
    float inv = 1.0/dot(d,d);
    float closeT = -dot(o,d)*inv;
    vec3 foot = o+closeT*d;
    float delta = 1.0-dot(foot,foot);
    if (delta <= 0.0) {
        return vec4(0.0,0.0,0.0,99.0);
    }
    float nearT = closeT-sqrt(delta*inv);
    return vec4(o+d*nearT,nearT);
}

vec3 ovalNormal(vec3 localPos, vec3 axis, vec3 flank, vec3 radii) {
    vec3 v = localPos/radii;
    return normalize(axis*v.x+flank*v.y+cross(axis,flank)*v.z);
}

vec3 glazeSurface(vec3 tint, vec3 n, vec3 rayDir, vec3 key, float grain) {
    vec3 view = reflect(rayDir,n);
    float rim = 1.0-clamp(-dot(rayDir,n),0.0,1.0);
    float lamp = ridge(max(dot(view,key),0.0));
    float panel = bell(21.0*(view.y+0.29*view.x-0.43));
    vec3 enamelLight = tint*(0.29+0.97*max(0.0,dot(n,key))+0.37*grain);
    enamelLight += (vec3(0.22)+tint)*(rim*rim*1.27+0.41*panel);
    return enamelLight+vec3(1.4*lamp*lamp*lamp+0.181*panel);
}

// Clip the ray to the finite cylinder, then resolve its rounded caps.
vec4 spineHit(vec3 rayDir, vec3 a, vec3 b, float radius) {
    vec3 path = b - a;
    float axial = dot(rayDir, path);
    vec3 screen = path - rayDir * axial;
    float screen2 = dot(screen, screen);
    float u = -dot(screen, a) / max(0.0000001, screen2);
    vec3 centre = a + path * clamp(u, 0.0, 1.0);
    vec3 miss = cross(centre, rayDir);
    vec4 emptyHit = vec4(0.0, 0.0, 0.0, 99.0);
    if (dot(miss, miss) >= radius * radius) { return emptyHit; }

    float end = 0.0;
    if (screen2 > 0.0000001) {
        float path2 = dot(path, path);
        vec3 foot = a + path * u;
        vec3 offset = rayDir * dot(rayDir, foot) - foot;
        float halfChord = sqrt(max(0.0, radius * radius - dot(offset, offset)) * path2 / screen2);
        float joint = u - halfChord * axial / path2;
        if (joint >= 0.0 && joint <= 1.0) {
            float z = dot(rayDir, foot) - halfChord;
            return vec4((z * rayDir - a - joint * path) / radius, z);
        }
        end = step(1.0, joint);
    } else if (axial < 0.0) {
        end = 1.0;
    }
    centre = a + end * path;
    float depth = dot(centre, rayDir);
    vec3 offset = depth * rayDir - centre;
    float h = radius * radius - dot(offset, offset);
    if (h <= 0.0) { return emptyHit; }
    float z = sqrt(h);
    return vec4((offset - rayDir * z) / radius, depth - z);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    float x = abs(p.x) + 0.16 * sin(4.0 * p.y - 3.0 * t);
    float wave = cell(2.3 * x - 0.17 * cos(6.0 * x - 4.0 * p.y + 3.0 * t) + t / TAU);
    col = pigment(0.68) * (0.056 + 0.45 * bell(2.9 * (x - 0.87))) * (0.49 + 0.88 * bell(13.0 * wave));
    // The far vault refracts the central light through successive layers of vapour.
    float radial = length(p);
    float bearing = atan(p.y, p.x + 0.000001);
    float spiralFlow = 0.43 * radial + t + 0.238 * sin(3.0 * bearing - 2.0 * t);
    vec2 sootUV = 3.7 * (cos(spiralFlow) * p + sin(spiralFlow) * vec2(-p.y, p.x));
    float soot = relief(sootUV);
    float patina = relief(4.86 * sootUV + vec2(1.29 * soot));
    float fume = bell(13.5 * (soot + 0.26 * patina - 0.71));
    float beam = ridge(cos(7.0 * bearing - 3.0 * t + 2.3 * soot + 0.71 * patina));
    vec3 bronze = mix(pigment(0.688), vec3(1.0, 0.95, 0.66), 0.18);
    vec3 indigo = mix(pigment(0.123), vec3(0.86, 0.91, 1.0), 0.083);
    float descent = bell(1.79 * (radial - 1.123));
    vec3 vault = indigo * (0.073 + 0.312 * soot + 0.293 * fume * patina);
    vault += bronze * (0.17 * fume + 0.21 * beam) * (soot + patina * 0.39);
    col = (0.74 + 0.61 * patina) * col + vault * descent;
    // Opposite phases turn the two spines through the same opening.
    vec3 rd = normalize(vec3(p,3.12));
    vec3 rayEye = vec3(0.0);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.12);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    vec3 key = normalize(vec3(-0.48+0.44*cos(2.0*t),0.75,-0.42));
    float nearT = 90.0;
    for (int j = 0; j < 2; j++) {
        float side = 1.0-2.0*float(j);
        float cycle = 3.0*t+side*0.73;
        vec3 neck = vec3(0.0,-1.42,3.27);
        if (rigChanged()) { neck -= rayEye; }
        vec3 last = neck;
        float tint = 0.053*side;
        for (int k = 0; k < 16; k++) {
            float f = float(k+1)/16.0;
            float a = 12.1*f-4.0*t;
            float spread = smoothstep(0.53,0.94,f);
            float lateral = mix(0.347*sin(a),0.61+(0.206+mid*0.156)*sin(cycle+2.7*f),spread);
            float deep = mix(0.46*cos(a),0.59*cos(2.0*t+0.91*f),spread);
            last = neck;
            neck = vec3(side*lateral+0.16*sin(6.0*f+t),-1.42+1.86*f+0.097*f*sin(cycle),3.23+side*deep);
            if (rigChanged()) { neck -= rayEye; }
            float girth = 0.059+f*0.068+0.024*bass;
            vec4 h = spineHit(rd,last,neck,girth);
            if (h.w<nearT) {
                nearT = h.w;
                vec3 hit = rd*h.w;
                float longitude = atan(h.x,h.z+0.00001);
                float tileY = hit.y*17.0+0.18*cos(8.0*longitude);
                float scales = bell(13.0*(abs(cell(tileY))+0.54*abs(cell(6.0*longitude/TAU))-0.411));
                float charge = ridge(cos(hit.y*12.1-5.0*t+side));
                vec3 jade = pigment(tint+0.051*sin(longitude))*0.46+bronze*scales*0.79;
                col = glazeSurface(jade,h.xyz,rd,key,charge)*0.69+indigo*charge*(0.24+treble);
            }
        }
        vec3 rise = normalize(vec3(0.31*cos(cycle),1.0,-0.31));
        vec3 widthAxis = normalize(cross(rise,vec3(0.53*sin(cycle)+0.42*side,0.0,1.0)));
        vec3 face = cross(rise,widthAxis);
        vec3 radii = vec3(0.357,0.263+0.064*bass+0.038*cos(4.0*t),0.136);
        vec4 hood = ovalHit(rd,neck,rise,widthAxis,radii);
        if (hood.w<nearT) {
            nearT = hood.w;
            vec3 n = ovalNormal(hood.xyz,rise,widthAxis,radii);
            float ribs = ridge(cos(45.0*hood.x+8.0*abs(hood.y)));
            float lace = bell(22.0*(abs(hood.y)+0.39*abs(hood.x)-0.74));
            vec3 skin = pigment(tint)*(0.33+0.25*ribs)+bronze*(0.21+0.87*lace);
            col = glazeSurface(skin,n,rd,key,ribs);
            col += indigo*bell(91.0*(abs(hood.y)-0.676))*treble;
        }
        vec3 skull = neck+rise*0.119+face*0.166;
        vec3 size = vec3(0.198,0.161,0.212);
        vec4 head = ovalHit(rd,skull,rise,widthAxis,size);
        if (head.w<nearT) {
            nearT = head.w;
            vec3 n = ovalNormal(head.xyz,rise,widthAxis,size);
            float gem = ridge(cos(16.0*head.x+3.0*cos(9.0*head.y)));
            // Slender recesses in the scales catch light along one lip.
            float lateral = abs(head.y)-0.548;
            float furrow = head.x-0.193-0.46*lateral+0.62*lateral*lateral;
            float bevel = abs(furrow)+0.39*abs(lateral);
            float hollow = (1.0-smoothstep(0.066,0.164,bevel))*smoothstep(0.17,0.46,head.z);
            vec3 slope = rise*(1.0-0.28*abs(lateral))-widthAxis*sign(head.y)*(0.46-1.24*lateral);
            vec3 facet = normalize(n-0.62*hollow*clamp(furrow*19.0,-1.0,1.0)*slope);
            float ripple = ridge(cos(34.0*head.x-4.0*cos(9.0*head.y)));
            vec3 scales = pigment(tint-0.153)*(0.41+0.34*gem+0.17*ripple)+bronze*0.21*gem;
            col = glazeSurface(scales,facet,rd,key,gem)*(1.0-0.86*hollow);
            float incision = bell(44.0*(furrow+0.011))*bell(6.4*lateral);
            float iridescence = 0.26+0.51*ridge(cos(7.0*lateral-2.0*t+side));
            col += (pigment(tint+0.038)+vec3(0.17))*incision*hollow*(0.67+iridescence+0.42*treble);
            float jaw = head.x + 0.39 - 0.17 * head.z + 0.19 * head.y * head.y;
            col *= 1.0 - 0.83 * bell(34.0 * jaw) * smoothstep(-0.36, 0.54, head.z);
            col += bronze * (0.36 + treble) * bell(46.0 * (jaw + 0.071));
            col += bronze * bell(42.0 * (bevel - 0.112)) * hollow * (0.29 + 0.38 * gem);
        }
    }
    // Carry linear light and coverage separately until the final resolve.
    col *= 0.86 + 0.26 * glow;
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
