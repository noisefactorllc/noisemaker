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

float rect(vec2 p, vec2 extent) {
    vec2 d = abs(p)-extent;
    return min(0.0,max(d.x,d.y))+length(max(d,vec2(0.0)));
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

    vec2 facet = petal(w.xz,10.0,0.153);
    float arrival = t-(0.96*x-0.692*z);
    float carrier = sin(arrival);
    float vent = motion*(1.45*smoothstep(-0.15,0.94,carrier)-0.45);
    float shellD = 4.17+1.378*s-facet.x+0.121*y-0.257*vent;
    float outlet = rect(vec2(facet.y,y-0.773),vec2(0.539+0.27*vent,0.967+0.504*vent));
    float mass = max(shellD,-outlet);
    mass = min(mass,rect(vec2(facet.x-3.288,facet.y-0.986),vec2(0.438,0.242)));
    q = vec3(facet.x,y-0.35,facet.y);

    float d = mass;
    float sc = 2.34300;
    float trap = 0.99;
    if (mass < sc*0.762) {
        vec3 u = q/sc;
        // Advance the delayed response through the folds without another sine per level.
        float leading = motion*carrier;
        float echo = motion*sin(arrival-0.84);

        vec3 seedP = u;
        float dr = 1.0;
        for(int j=0; j<5; j++) {
            u = clamp(u,vec3(-1.0),vec3(1.0))*2.0-u;
            float r = dot(u,u);
            float k = (1.654+0.56*form)/clamp(r,0.29,1.0);
            trap = min(trap,abs(abs(u.y)-0.728));
            float bore = (0.577+0.13*echo-max(abs(u.x),abs(u.z)))*sc/dr;
            d = max(d,min(bore,mass+sc*0.587/dr));
            u = u*k+seedP;
            dr = dr*k+1.0;
            float following = 1.334926*echo-leading;
            leading = echo;
            echo = following;
        }
        d += 0.061*sc*min(1.0,length(u)/dr);
    }
    float stoneId = 0.0;
    if (baseD < d) {
        stoneId = 1.0;
        trap = 0.463;
        d = baseD;
    }
    float seaD = y- -0.72000;
    if (seaD < d) {
        stoneId = 2.0;
        d = seaD;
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
    vec3 u = delta/2.61300;

    float diamond = abs(u.x)+abs(u.y)+0.411*abs(u.z);
    float aperture = 1.427/(1.0+1.73*diamond*diamond);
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
    vec3 dome = vec3(0.19372, 0.23682, 0.39984)*(0.816+0.217*cloudMass)*(1.24-0.839*h);
    vec3 horizon = vec3(1.00000, 0.43922, 0.18026)*(0.064+0.522*glance*glance+0.853*pow(glance,8.0))*(0.369+0.862*gap);
    return (dome+horizon)*(0.41+lighting)*0.17700;
}

vec4 scene(vec2 p, float t) {
    vec3 deltaEye = vec3(0.45375, -0.00931, -0.43432)*motion;
    vec3 eye = vec3(-1.31700, 0.65900, -2.35800) + deltaEye;
    vec3 aim = vec3(0.57100, 1.23900, 2.64300)+deltaEye*0.39335+vec3(0.211*motion,0.117*motion*motion,0.0);
    vec3 forward = normalize(aim-eye);
    vec3 upSeed = vec3(0.00000+0.03800*motion,1.0,0.0);
    vec3 sideways = normalize(cross(upSeed,forward));
    vec3 upright = cross(forward,sideways);
    vec3 ray = normalize(forward*0.82400+p.x*sideways+p.y*upright);
    if (rigChanged()) {
        eye = rigOrigin(eye, sideways, upright, forward, length(aim - eye));
        vec3 rigAxial = forward * dot(ray, forward);
        ray = rigDirection(normalize(rigAxial + (ray - rigAxial) * rigFov()), sideways, upright, forward);
    }
    vec2 b = vec2(cos(t),0.51*cos(2.0*t)-0.32*sin(3.0*t-0.4))*motion;
    vec3 sun = normalize(vec3(0.61800, 0.65200, -0.38000)+vec3(0.42380, 0.11000, -0.23484)*b.y*0.303+vec3(0.0,0.091,0.0));
    vec3 lamp = vec3(0.76400, -0.28300, 3.25000)+vec3(0.524*b.x,0.181*b.x,0.208*b.x)*1.27776;
    float dist = 0.018;
    float eps = 0.001;
    float farD = 24.26357;
    float px = min(0.00224,max(0.00029,0.445/fullResolution.y))*(1.29-detail*0.54);
    float path = 0.0;
    float litFog = 0.0;
    float cloudDepth = 0.0;
    float lightGain = (0.29+1.571*lighting)*(1.0+0.43*b.y)*1.81000;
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
            if (h.z > 1.5 && !bounce) {
                vec2 surf = w.xz*vec2(3.81,12.19)+vec2(3.11*b.x,5.16*b.y);
                float swell = sin(surf.y+1.89*cos(surf.x*0.416)+2.26*b.x);
                float ripple = sin(4.38*surf.y+0.66*surf.x+1.29*sin(0.75*surf.x)+2.85*b.y);
                vec3 wave = normalize(vec3(0.014*cos(surf.x+0.28*surf.y),1.0,0.021*swell+0.011*ripple));
                reflected = 0.31+0.59*pow(1.0-abs(dot(ray,wave)),3.0);
                ray = reflect(ray,wave);
                ray.y = max(0.04,ray.y);
                ray = normalize(ray);
                path = dist;
                dist = 0.047;
                eye = w+vec3(0.0,0.019,0.0);
                bounce = true;
                continue;
            }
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
    float fogAmount = 1.0-exp(-0.12900*max(0.0,cloudDepth-0.71));
    float directionK = clamp(dot(sun,ray),0.0,1.0);
    vec3 distant = vec3(0.19372, 0.23682, 0.39984)*0.17700*(0.524+0.239*ray.y)+vec3(1.00000, 0.43922, 0.18026)*1.02000*(0.032+0.265*pow(directionK,5.0));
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
        float densityK = mix(0.421,tint,0.83000);
        vec3 albedo = mix(vec3(0.00667, 0.00599, 0.01241),vec3(0.19031, 0.16093, 0.16093),densityK);
        float facing = clamp(dot(n,-ray),0.0,1.0);
        float fresnel = pow(1.0-facing,3.17);
        vec3 bulbRay = normalize(lamp-w+vec3(0.00001));
        float side = max(0.0,dot(bulbRay,n));
        float attenuation = weather(w-lamp,b);
        float exponent = 32.00000*(0.512+tint);
        float beam = pow(max(0.0,dot(n,normalize(sun-ray+vec3(0.000001)))),exponent);
        float polish = pow(max(0.0,dot(n,normalize(bulbRay-ray+vec3(0.000001)))),exponent*0.619);
        vec3 bounceK = (vec3(0.19372, 0.23682, 0.39984)*(0.421+0.221*n.y)+vec3(1.00000, 0.43922, 0.18026)*(0.107-0.076*n.y))*(0.32+0.17700);
        vec3 keyK = vec3(1.00000, 0.43922, 0.18026)*(0.31+2.971*lighting)*0.65000*shadow;
        vec3 caustic = vec3(1.00000, 0.12819, 0.04092)*attenuation*lightGain;
        col = albedo*(bounceK+direct*keyK)*cavity;
        col += caustic*(albedo*(0.547+3.633*side)+vec3(0.021+0.126*side))*cavity;
        col += 0.21000*(keyK*beam+caustic*polish*1.269+fresnel*cavity*(vec3(0.19372, 0.23682, 0.39984)*0.338+caustic*0.825));
        float flash = 0.53+0.46*cos(2.13*w.y+0.791*w.x-1.26*w.z+1.17*coarse+3.11*b.x+1.648*b.y);
        float crack = 1.0-smoothstep(0.003,0.024+0.024*detail,h.y);
        col += vec3(1.00000, 0.12819, 0.04092)*(1.41000*crack*flash*lightGain)*(0.256+1.221*attenuation);
        focusZ = clamp(0.061+0.871*travel/(travel+4.90000),0.04,0.961);
    } else {
        fogAmount *= 0.312;
    }
    col = mix(col,distant,fogAmount);
    if (bounce) {
        col *= vec3(0.39,0.438,0.467)+vec3(0.48*reflected);
        col += vec3(0.19372, 0.23682, 0.39984)*0.053;
    }
    col += vec3(1.00000, 0.12819, 0.04092)*litFog*(0.087*lightGain*1.02000/1.61648);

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
