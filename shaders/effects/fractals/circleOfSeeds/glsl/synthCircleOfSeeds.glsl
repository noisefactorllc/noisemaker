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

float ridge(vec2 a) {
    vec2 u = a*0.374;
    float wave = sin(u.x)*cos(u.y);
    u = vec2(1.63*u.x+1.14*u.y,1.63*u.y-1.14*u.x);
    wave += 0.46*sin(u.x+1.8)*cos(u.y);
    u = vec2(1.84*u.x+1.28*u.y,1.84*u.y-1.28*u.x);
    return wave+0.171*sin(u.x-1.1)*cos(u.y);
}

vec2 petal(vec2 a, float count, float turn) {
    float k = TAU/count;
    float theta = atan(a.y,a.x+0.00001)+turn;
    float phi = (fract(theta/k+0.5)-0.5)*k;
    return vec2(cos(phi),sin(phi))*length(a);
}

float tree(vec3 p, float radius, float fork, float pulse) {
    float shrink = radius;
    vec3 a = p/radius;
    float c = cos(fork);
    float s = sin(fork);
    float tw = 1.183+0.155*pulse;
    vec2 spin = vec2(cos(tw),sin(tw));
    float distanceToTree = 35.0;
    for (int j=0; j<7; j++) {
        float h = clamp(a.y,0.0,1.0);
        float twig = length(a-vec3(0.0,h,0.0))-0.176+0.099*h;
        distanceToTree = min(distanceToTree,twig*shrink);
        a.y -= 0.963;
        a.x = abs(a.x);
        a = vec3(a.x*c-a.y*s,a.x*s+a.y*c,a.z);
        a = vec3(a.x*spin.x-a.z*spin.y,a.y,a.x*spin.y+a.z*spin.x)*1.524;
        shrink *= 0.65617;
    }
    return distanceToTree*0.921;
}

vec3 land(vec3 w, float t) {
    float x = w.x;
    float y = w.y;
    float z = w.z;
    float s = spread-0.5;
    float baseD = 38.0;
    vec3 q = w;

    vec2 a = petal(w.xz,8.0,0.277);
    float r = length(w.xz)-2.611-0.676*s;
    float arrival = t-(1.83*r+0.68*y+0.38*a.y*a.y);
    float carrier = sin(arrival);
    float germination = motion*(carrier*(0.51+0.49*carrier*carrier));
    float pod = length(vec3(a.x-2.594-0.676*s,0.712*y,a.y))-0.861-0.37*germination;
    float mass = soft(pod,max(-r,y+0.267),0.373);
    mass = min(mass,y+1.261-0.397*ridge(w.xz));
    baseD = tree(vec3(a.y,2.291-a.x,y+0.518),0.727+0.14*germination,0.833,germination);
    q = vec3(a.x,a.y,y+0.462);

    float d = mass;
    float sc = 1.38200;
    float trap = 0.99;
    if (mass < sc*0.762) {
        vec3 u = q/sc;
        // Advance the delayed response through the folds without another sine per level.
        float leading = motion*carrier;
        float echo = motion*sin(arrival-0.66);

        for(int j=0; j<4; j++) {
            u = fract(u*0.5+vec3(0.5))*2.0-vec3(1.0);
            float r2 = max(dot(u,u),0.045);
            float sphere = sqrt(r2);
            d = max(d,min((0.403+0.391*form+0.118*echo-sphere)*sc,mass+1.06*sc));
            trap = min(trap,abs(sphere-0.791));
            float magnification = 1.855/r2;
            u *= magnification;
            sc /= magnification;
            float following = 1.579984*echo-leading;
            leading = echo;
            echo = following;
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
    vec3 u = delta/2.31300;

    vec2 skew = u.xz+vec2(0.52*u.y,0.217*u.y);
    float streak = abs(skew.x+0.155*skew.y);
    float lamella = 0.683+0.255*cos(22.0*streak+b.x*2.56)+0.062*cos(47.0*streak);
    float aperture = lamella/(1.0+19.0*streak*streak+1.7*skew.y*skew.y+0.102*u.y*u.y);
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
    vec3 deltaEye = vec3(0.62020, 0.00811, -0.37393)*motion;
    vec3 eye = vec3(-1.82300, 3.69400, -3.51100) + deltaEye;
    vec3 aim = vec3(0.53600, -0.27700, 0.44700)+deltaEye*0.35348+vec3(0.211*motion,0.117*motion*motion,0.0);
    vec3 forward = normalize(aim-eye);
    vec3 upSeed = vec3(0.00000+0.03800*motion,1.0,0.0);
    vec3 sideways = normalize(cross(upSeed,forward));
    vec3 upright = cross(forward,sideways);
    vec3 ray = normalize(forward*0.87300+p.x*sideways+p.y*upright);
    if (rigChanged()) {
        eye = rigOrigin(eye, sideways, upright, forward, length(aim - eye));
        vec3 rigAxial = forward * dot(ray, forward);
        ray = rigDirection(normalize(rigAxial + (ray - rigAxial) * rigFov()), sideways, upright, forward);
    }
    vec2 b = vec2(cos(t),0.48*sin(2.0*t-0.78)+0.26*cos(3.0*t))*motion;
    vec3 sun = normalize(vec3(0.71000, 0.76000, -0.14700)+vec3(0.49400, 0.11000, -0.26980)*b.y*0.303+vec3(0.0,0.091,0.0));
    vec3 lamp = vec3(-0.41600, 0.97100, 0.53700)+vec3(0.524*b.x,0.181*b.x,0.208*b.x)*1.13106;
    float dist = 0.018;
    float eps = 0.001;
    float farD = 31.93878;
    float px = min(0.00224,max(0.00029,0.445/fullResolution.y))*(1.29-detail*0.54);
    float path = 0.0;
    float litFog = 0.0;
    float cloudDepth = 0.0;
    float lightGain = (0.29+1.571*lighting)*(1.0+0.43*b.y)*0.71100;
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
        float densityK = mix(0.421,tint,0.73000);
        vec3 albedo = mix(vec3(0.01241, 0.03308, 0.02738),vec3(0.18693, 0.18693, 0.06697),densityK);
        float facing = clamp(dot(n,-ray),0.0,1.0);
        float fresnel = pow(1.0-facing,3.17);
        vec3 bulbRay = normalize(lamp-w+vec3(0.00001));
        float side = max(0.0,dot(bulbRay,n));
        float attenuation = weather(w-lamp,b);
        float exponent = 14.00000*(0.512+tint);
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
        col += vec3(0.92718, 0.51231, 0.13102)*(0.22000*crack*flash*lightGain)*(0.256+1.221*attenuation);
        focusZ = clamp(0.061+0.871*travel/(travel+5.51000),0.04,0.961);
    } else {
        fogAmount *= 0.312;
    }
    col = mix(col,distant,fogAmount);

    col += vec3(0.92718, 0.51231, 0.13102)*litFog*(0.087*lightGain*1.36000/1.52086);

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
