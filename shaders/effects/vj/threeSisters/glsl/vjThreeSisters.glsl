#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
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
void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    float theta = angleOf(p);
    float sun = length(p);
    float star = sun - 0.315 - 0.28 * ridge(cos(6.0 * theta + 6.0 * t));
    float dark = ridge(cos(11.0 * sun - 6.0 * theta - 8.0 * t));
    col = pigment(0.872) * (0.186 + 0.49 * dark) * bell(2.21 * (sun - 1.07));
    // The far vault refracts the central light through successive layers of vapour.
    float radial = length(p);
    float bearing = angleOf(p);
    float spiralFlow = -2.49 * radial + t + 0.238 * sin(3.0 * bearing - 2.0 * t);
    vec2 sootUV = 3.7 * (cos(spiralFlow) * p + sin(spiralFlow) * vec2(-p.y, p.x));
    float soot = relief(sootUV);
    float patina = relief(4.86 * sootUV + vec2(1.29 * soot));
    float fume = bell(13.5 * (soot + 0.26 * patina - 0.71));
    float beam = ridge(cos(3.0 * bearing - 3.0 * t + 2.3 * soot + 0.71 * patina));
    vec3 bronze = mix(pigment(0.183), vec3(1.0, 0.95, 0.66), 0.18);
    vec3 indigo = mix(pigment(0.681), vec3(0.86, 0.91, 1.0), 0.083);
    float descent = bell(1.79 * (radial - 1.123));
    vec3 vault = indigo * (0.073 + 0.312 * soot + 0.293 * fume * patina);
    vault += bronze * (0.17 * fume + 0.35 * beam) * (soot + patina * 0.39);
    col = (0.74 + 0.61 * patina) * col + vault * descent;
    // Feathered eddies and a train of down mark the wake of each orbit.
    float gyre = 3.0 * (theta + t) - 3.76 * radial + 0.27 * sin(6.0 * theta + 3.0 * t);
    float vane = ridge(cos(gyre));
    float spray = cell(8.0 * radial + 0.54 * sin(gyre + 0.871 * soot) - 6.0 * t / TAU);
    float wake = smoothstep(0.53, 1.39, sun);
    col *= 1.0 - 0.57 * wake;
    col += indigo * (vane + 0.17) * (0.137 + 0.86 * bell(11.7 * spray)) * wake * (0.41 + patina);
    float divide = pulse(3.0*t+2.67);
    col += pigment(0.137)*(0.36+1.89*divide)*bell(4.17*sun);
    vec3 rd = normalize(vec3(p,3.06));
    vec3 rayEye = vec3(0.0);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.06);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    vec3 key = normalize(vec3(-0.56,0.72,-0.63));
    float nearest = 90.0;
    for (int j = 0; j < 3; j++) {
        float q = float(j)*TAU/3.0;
        float orbit = q+0.39*sin(t+q)+0.14*sin(2.0*t-q)+0.61*0.24;
        float beat = 6.0*t+q+1.31*cos(t-2.0*q);
        float reach = 0.45+0.23*divide+0.139*sin(2.0*t-q)+0.086*0.18;
        vec3 pos = vec3(reach*cos(orbit),0.81*reach*sin(orbit),3.12+0.56*sin(orbit)+0.21*sin(t-q)+0.096*cos(beat));
        if (rigChanged()) { pos -= rayEye; }
        vec3 axis = normalize(vec3(-sin(orbit),0.81*cos(orbit),0.59*cos(orbit)));
        vec3 radialDir = normalize(cross(axis,vec3(0.0,0.0,1.0)));
        float bank = 0.55*sin(3.0*t+q);
        vec3 wingDir = radialDir*cos(bank)+cross(axis,radialDir)*sin(bank);
        vec3 face = cross(axis,wingDir);
        vec3 shell = vec3(0.269,0.212+0.04*0.18,0.205);
        vec4 body = ovalHit(rd,pos,axis,wingDir,shell);
        if (body.w<nearest) {
            nearest = body.w;
            vec3 n = ovalNormal(body.xyz,axis,wingDir,shell);
            float meridian = atan(body.y,body.x+0.00001);
            float patternD = 16.0*body.z+4.0*meridian+1.41*cos(7.0*meridian+t);
            float etch = bell(6.3*sin(patternD));
            float pearl = ridge(cos(24.0*body.x+0.84*sin(9.3*body.y)));
            vec3 surface = pigment(0.04*float(j))*(0.26+0.34*pearl)+bronze*(0.251+0.63*etch);
            // The shell folds in toward an iridescent seam on either flank.
            float offset = abs(body.y)-0.44;
            float slit = body.x-0.43+0.53*offset+0.31*offset*offset;
            float seam = abs(slit)+0.49*abs(offset);
            float recess = (1.0-smoothstep(0.071,0.166,seam))*smoothstep(0.12,0.36,body.z);
            vec3 slope = axis+wingDir*sign(body.y)*(0.53+0.62*offset);
            vec3 facet = normalize(n-0.46*slope*recess*clamp(19.0*slit,-1.0,1.0));
            col = glazeSurface(surface,facet,rd,key,etch)*(1.0-0.89*recess);
            col += indigo*bell(16.0*body.y)*(0.74+0.16);
            float gleam = bell(39.0*(slit-0.012))*bell(5.3*offset);
            float grain = 0.29+0.68*ridge(cos(11.0*offset-beat));
            col += (indigo+vec3(0.21))*gleam*recess*(0.69+grain+0.46*0.16);
            col += bronze*recess*bell(49.0*(seam-0.126))*(0.11+0.41*etch);
        }
        for (int k = 0; k < 2; k++) {
            float side = float(k)*2.0-1.0;
            vec3 root = pos+wingDir*side*0.153;
            for (int kFeather = 0; kFeather < 4; kFeather++) {
                float f = float(kFeather);
                float angle = 0.861*sin(beat-0.29*f);
                vec3 stem = normalize(side*wingDir*cos(angle)+face*sin(angle)-axis*(0.91-0.38*f));
                vec3 tangent = normalize(cross(axis,stem));
                float span = 0.167+0.085*divide-0.023*f;
                vec3 radii = vec3(span,0.025,0.071);
                vec4 wing = ovalHit(rd,root+stem*span*0.821,stem,tangent,radii);
                if (wing.w<nearest) {
                    nearest = wing.w;
                    vec3 n = ovalNormal(wing.xyz,stem,tangent,radii);
                    float vein = ridge(cos(34.0*wing.x+7.0*abs(wing.z)));
                    vec3 plume = mix(indigo,bronze,0.37+0.28*sin(q+f))*(0.41+0.64*vein);
                    col = glazeSurface(plume,n,rd,key,vein)+vec3(0.27*bell(21.0*wing.z));
                }
            }
        }
    }
    // Carry linear light and coverage separately until the final resolve.
    col *= 0.86 + 0.26 * glow;
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
