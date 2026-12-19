#version 300 es
precision highp float;
precision highp int;
const bool nmExtendedColor = false;

// Extend the highlight shoulder smoothly above diffuse white.
vec3 nmHighlight(vec3 light) {
    vec3 excess = max(light - vec3(1.0), vec3(0.0));
    return sqrt(vec3(1.0) + excess * (excess / (vec3(1.0) + excess))) - vec3(1.0);
}


uniform vec2 fullResolution;
uniform float time;
uniform float zoom;
uniform float rotation;
uniform float phase;
uniform float motion;
uniform float form;
uniform float spread;
uniform float detail;
uniform float lighting;
out vec4 fragColor;
uniform mat4 viewMatrix;
uniform float viewTanHalfFov;

// Apply the program view relative to the opening shot.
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


const float PI = 3.14159265359;
const float TAU = 6.28318530718;

float soft(float a, float b, float width) {
    float v = max(width-abs(a-b),0.0);
    return min(a,b)-v*v*(0.25/width);
}

vec2 petal(vec2 a, float count, float turn) {
    float k = TAU/count;
    float theta = atan(a.y,a.x+0.00001)+turn;
    float phi = (fract(theta/k+0.5)-0.5)*k;
    return vec2(cos(phi),sin(phi))*length(a);
}

vec3 land(vec3 w, float t) {
    float x = w.x;
    float y = w.y;
    float z = w.z;
    float s = spread-0.5;
    float baseD = 38.0;
    vec3 q = w;

    vec2 a = petal(w.xz,7.0,0.193*y);
    float dome = length(vec3(x,0.744*y,z))-3.36-0.781*s;
    float arrival = t+0.5*PI-(0.92*y+0.41*z-0.322*x);
    float carrier = sin(arrival);
    float pollen = motion*(1.31*smoothstep(0.37,0.995,carrier)-0.31);
    float canopy = abs(dome)-0.412-0.212*pollen;
    float stamen = length(vec2(a.x-2.431+0.141*y+0.239*pollen,a.y))-0.234;
    float mass = soft(canopy,stamen,0.419);
    mass = max(mass,-max(1.67-y,length(w.xz)-1.491));
    q = vec3(x,y-0.15*pollen,z);

    float d = mass;
    float sc = 2.24800;
    float trap = 0.99;
    if (mass < sc*0.762) {
        vec3 u = q/sc;

        for(int j=0; j<3; j++) {
            float pore = abs(dot(sin(u*2.417),cos(u.zxy*2.417)));
            float shell = (pore-0.571-0.711*form)*0.168;
            d = max(d,min(shell*sc,mass+0.447*sc));
            trap = min(trap,abs(pore-0.786));
            u = u.zxy*2.532+vec3(1.24,2.65,4.84);
            sc *= 0.394945;
        }
    }
    float stoneId = 0.0;
    if (baseD < d) {
        stoneId = 1.0;
        trap = 0.463;
        d = baseD;
    }

    return vec3(d,trap,stoneId);
}

vec3 fpGradient(vec3 w, float t, float e) {
    vec2 k = vec2(1.0,-1.0);
    vec3 g = k.xyy*land(w+k.xyy*e,t).x+k.yyx*land(w+k.yyx*e,t).x;
    g += k.yxy*land(w+k.yxy*e,t).x+k.xxx*land(w+k.xxx*e,t).x;
    return normalize(g+vec3(0.00000001,0.0,0.0));
}

float weather(vec3 delta, vec2 b) {
    vec3 u = delta/2.57100;

    float aperture = 1.0/(1.0+dot(u.xz,u.xz)+0.56*u.y*u.y);
    aperture *= 1.0+0.118*cos(3.71*u.y+b.y*3.42);
    return aperture;
}

vec3 firmament(vec3 ray, vec3 sun, vec2 b) {
    vec3 cloud = ray*vec3(5.36,14.7,7.2)+vec3(b.x*1.19,b.y*0.442,b.y*1.421);
    float cloudMass = 0.0;
    float weight = 0.42;
    for (int ck=0; ck<4; ck++) {
        cloudMass += weight*dot(sin(cloud),cos(cloud.zxy));
        cloud = cloud.yzx*2.17+vec3(1.138,3.17,0.875);
        weight *= 0.49;
    }
    float h = clamp(ray.y*0.871+0.065,0.0,1.0);
    float gap = smoothstep(-0.266,0.751,cloudMass);
    float glance = clamp(dot(ray,sun),0.0,1.0);
    vec3 dome = vec3(0.16408, 0.35763, 0.27181)*(0.816+0.217*cloudMass)*(1.24-0.839*h);
    vec3 horizon = vec3(0.68662, 0.77613, 0.19716)*(0.064+0.522*glance*glance+0.853*pow(glance,8.0))*(0.369+0.862*gap);
    return (dome+horizon)*(0.41+lighting)*0.22600;
}

vec4 scene(vec2 p, float t) {
    vec3 deltaEye = vec3(0.51307, 0.23427, 0.40992)*motion;
    vec3 eye = vec3(0.43400, -0.86300, -1.27100) + deltaEye;
    vec3 aim = vec3(-0.91000, 3.71400, 1.96100)+deltaEye*0.09774+vec3(0.211*motion,0.117*motion*motion,0.0);
    vec3 forward = normalize(aim-eye);
    vec3 upSeed = vec3(0.00000+0.03800*motion,1.0,0.0);
    vec3 sideways = normalize(cross(upSeed,forward));
    vec3 upright = cross(forward,sideways);
    vec3 ray = normalize(forward*0.83300+p.x*sideways+p.y*upright);
    if (rigChanged()) {
        eye = rigOrigin(eye, sideways, upright, forward, length(aim - eye));
        vec3 rigAxial = forward * dot(ray, forward);
        ray = rigDirection(normalize(rigAxial + (ray - rigAxial) * rigFov()), sideways, upright, forward);
    }
    vec2 b = vec2(cos(t),smoothstep(0.27,0.985,sin(2.0*t-0.64))-0.21)*motion;
    vec3 sun = normalize(vec3(0.38100, 0.95300, 0.37600)+vec3(0.61945, 0.11000, -0.14478)*b.y*0.303+vec3(0.0,0.091,0.0));
    vec3 lamp = vec3(-0.46200, 3.49000, 0.87400)+vec3(0.524*b.x,0.181*b.x,0.208*b.x)*1.25722;
    float dist = 0.018;
    float eps = 0.001;
    float farD = 31.93878;
    float px = min(0.00224,max(0.00029,0.445/fullResolution.y))*(1.29-detail*0.54);
    float path = 0.0;
    float litFog = 0.0;
    float cloudDepth = 0.0;
    float lightGain = (0.29+1.571*lighting)*(1.0+0.43*b.y)*0.85600;
    vec3 w = eye;
    vec3 h = vec3(0.0);
    bool found = false;
    bool bounce = false;
    float reflected = 1.0;
    float lastStep = 0.0;
    float glints = 0.0;
    for (int j=0; j<112; j++) {
        w = eye+ray*dist;
        h = land(w,t);
        eps = max(0.00118,px*(dist+path));
        if (h.x < eps) {

            found = true;
            break;
        }
        float stepD = min(1.31,h.x*0.66300);
        float mist = weather(w+ray*(0.49*stepD)-lamp,b);
        float extinction = 1.0/(1.0+0.108*(dist+path));
        litFog += mist*extinction*stepD*reflected;
        float vapour = 0.91+0.234*sin(0.812*w.y-0.218*w.x+b.x*1.73)+0.117*cos(0.732*w.z+1.41*w.y+b.y*1.46);
        cloudDepth += stepD*vapour;
        vec3 mote = w*vec3(1.23,1.419,1.32);
        mote.x += 0.261*b.x+0.146*sin(mote.z);
        mote.y += 1.0*t/TAU;
        vec3 cell = floor(mote);
        float dr = fract(dot(cell,vec3(0.4539,0.0,0.21187)));
        vec3 fleck = fract(mote)-vec3(0.183+0.514*dr,0.492,0.871-0.632*dr);
        float nearMote = max(0.0,1.0-dot(fleck,fleck)*175.0);
        glints += nearMote*min(1.0,stepD*18.9)*extinction;
        lastStep = h.x;
        dist += stepD;
        if (dist+path > farD) { break; }
    }
    vec3 atmosphereK = firmament(ray,sun,b);
    vec3 col = atmosphereK;
    float travel = dist+path;
    float focusZ = 0.973;
    float fogAmount = 1.0-exp(-0.09800*max(0.0,cloudDepth-0.71));
    float directionK = clamp(dot(sun,ray),0.0,1.0);
    vec3 distant = vec3(0.16408, 0.35763, 0.27181)*0.22600*(0.524+0.239*ray.y)+vec3(0.68662, 0.77613, 0.19716)*1.36000*(0.032+0.265*pow(directionK,5.0));
    if (found || (lastStep < 3.1*eps && travel < farD)) {
        vec3 n = fpGradient(w,t,eps*0.761);
        if(dot(n,ray)>0.0) { n = -n; }
        float a = max(0.029,eps*4.0);
        float oc1 = clamp(land(w+n*a,t).x/a,0.0,1.0);
        float oc2 = clamp(land(w+n*(0.173+0.773*a),t).x/(0.173+0.773*a),0.0,1.0);
        float oc3 = clamp(land(w+n*0.671,t).x/0.671,0.0,1.0);
        float cavity = 0.072+0.226*oc1+0.339*oc2+0.363*oc3;
        float direct = max(dot(n,sun),0.0);
        float shadow = 1.0;
        if (direct > 0.01) {
            float reach = max(0.041,eps*4.6);
            for (int k=0; k<10; k++) {
                float obstruction = land(w+n*(eps*2.26)+sun*reach,t).x;
                shadow = min(shadow,clamp(4.31*obstruction/reach,0.0,1.0));
                if (shadow<0.017 || reach>5.7) { break; }
                reach += clamp(obstruction,0.041,1.096);
            }
        }
        vec3 etch = w*vec3(4.27,9.36,6.43);
        float coarse = dot(sin(etch),cos(etch.yzx*0.613));
        float fineK = dot(sin(4.13*etch.zxy+vec3(coarse)),cos(etch*3.21));
        float tint = clamp(0.31+0.139*coarse+0.089*fineK*detail+0.23*oc3+0.27*h.y,0.0,1.0);
        float densityK = mix(0.421,tint,0.47000);
        vec3 albedo = mix(vec3(0.01241, 0.03308, 0.02738),vec3(0.18693, 0.18693, 0.06697),densityK);
        float facing = clamp(dot(n,-ray),0.0,1.0);
        float fresnel = pow(1.0-facing,3.17);
        vec3 bulbRay = normalize(lamp-w+vec3(0.00001));
        float side = max(0.0,dot(bulbRay,n));
        float attenuation = weather(w-lamp,b);
        float exponent = 50.00000*(0.512+tint);
        float beam = pow(max(0.0,dot(n,normalize(sun-ray+vec3(0.000001)))),exponent);
        float polish = pow(max(0.0,dot(n,normalize(bulbRay-ray+vec3(0.000001)))),exponent*0.619);
        vec3 bounceK = (vec3(0.16408, 0.35763, 0.27181)*(0.421+0.221*n.y)+vec3(0.68662, 0.77613, 0.19716)*(0.107-0.076*n.y))*(0.32+0.22600);
        vec3 keyK = vec3(0.68662, 0.77613, 0.19716)*(0.31+2.971*lighting)*1.21000*shadow;
        vec3 caustic = vec3(0.92718, 0.51231, 0.13102)*attenuation*lightGain;
        col = albedo*(bounceK+direct*keyK)*cavity;
        col += caustic*(albedo*(0.547+3.633*side)+vec3(0.021+0.126*side))*cavity;
        col += 0.32000*(keyK*beam+caustic*polish*1.269+fresnel*cavity*(vec3(0.16408, 0.35763, 0.27181)*0.338+caustic*0.825));
        float flash = 0.53+0.46*cos(2.13*w.y+0.791*w.x-1.26*w.z+1.17*coarse+3.11*b.x+1.648*b.y);
        float crack = 1.0-smoothstep(0.003,0.024+0.024*detail,h.y);
        col += vec3(0.92718, 0.51231, 0.13102)*(0.64000*crack*flash*lightGain)*(0.256+1.221*attenuation);
        focusZ = clamp(0.061+0.871*travel/(travel+4.90000),0.04,0.961);
    } else {
        fogAmount *= 0.312;
    }
    col = mix(col,distant,fogAmount);

    col += vec3(0.92718, 0.51231, 0.13102)*litFog*(0.087*lightGain*1.36000/1.60343);
    col += glints*(0.179+0.51*lighting)*(vec3(0.68662, 0.77613, 0.19716)*0.51+vec3(0.16408, 0.35763, 0.27181)*0.49)*0.81700;
    vec3 radiance = max(vec3(0.0),col*1.338);
    vec3 film = radiance*(vec3(0.091)+radiance*2.35)/(radiance*(radiance*2.071+vec3(0.614))+vec3(0.13));
    if (nmExtendedColor) { return vec4(sqrt(max(film, vec3(0.0))) + nmHighlight(radiance), focusZ); }
    return vec4(sqrt(clamp(film,vec3(0.0),vec3(1.0))),focusZ);
}

vec4 renderAt(vec2 coord) {
    vec2 uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    float theta = rotation * PI / 180.0;
    vec2 p = cos(theta) * uv + sin(theta) * vec2(-uv.y, uv.x);
    float t = TAU * fract(motion == 0.0 ? phase : time + phase);
    return scene(p, t);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
