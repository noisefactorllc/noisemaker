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


const float PI = 3.14159265359;
const float TAU = 6.28318530718;

vec2 rvRot(vec2 a,float b){
    return vec2(a.x*cos(b)-a.y*sin(b),a.x*sin(b)+a.y*cos(b));
}
vec3 rvYaw(vec3 a,float b){
    vec2 d = rvRot(a.xz,b);
    return vec3(d.x,a.y,d.y);
}
vec3 rvRoll(vec3 a,float b){
    return vec3(rvRot(a.xy,b),a.z);
}
vec3 rvTip(vec3 a,float b){
    return vec3(a.x,rvRot(a.yz,b));
}
// Preserve the original lattice phases with Q24 fixed-point products.
// Split the operands so both backends need only unsigned 32-bit arithmetic.
uint phaseProduct(uint a, uint b) {
    uint ah = a >> 16u;
    uint bh = b >> 16u;
    uint al = a & 65535u;
    uint bl = b & 65535u;
    // Overflow in the final mix discards only whole cycles.
    return ((ah * bh) << 8u) + ((ah * bl + al * bh + ((al * bl) >> 16u) + 128u) >> 8u);
}

float phaseMix(uvec3 p) {
    uvec3 q = p.yzx + uvec3(321954784u);
    uint d = phaseProduct(p.x, q.x) + phaseProduct(p.y, q.y) + phaseProduct(p.z, q.z);
    return float(phaseProduct(p.x + p.y + d + d, p.z + d) & 16777215u) / 16777216.0;
}

uvec3 latticePhase(ivec2 cell) {
    uvec3 key = uvec3(15259213u, 16571863u, 15707501u);
    uvec3 r = uvec3(cell.xyx) * key;
    // Retain the original phase spacing farther from the image center.
    uvec3 mask = (uvec3(abs(cell.xyx)) * (key >> uvec3(8u))) >> uvec3(16u);
    mask |= mask >> uvec3(1u);
    mask |= mask >> uvec3(2u);
    mask |= mask >> uvec3(4u);
    mask |= mask >> uvec3(8u);
    uvec3 odd = min(min(mask, r & (mask + uvec3(1u))), uvec3(1u));
    r = (r + (mask >> uvec3(1u)) + odd) & ~mask;
    return ((r + uvec3(3u) + ((r >> uvec3(3u)) & uvec3(1u))) >> uvec3(3u)) & uvec3(16777215u);
}

float rvRand(ivec2 cell) {
    return phaseMix(latticePhase(cell));
}

// Keep the skyline on its own fractional row, distinct from window lights.
float cityHeightSample(int block) {
    uvec3 p = latticePhase(ivec2(block, 0));
    p.y = 9130688u;
    return phaseMix(p);
}
float rvNoise(vec2 a){
    vec2 u = floor(a);
    vec2 v = fract(a);
    vec2 w = v*v*(vec2(3.0)-v*2.0);
    uvec3 loPhase = latticePhase(ivec2(u));
    uvec3 hiPhase = latticePhase(ivec2(u) + ivec2(1));
    float l = mix(phaseMix(loPhase),phaseMix(uvec3(hiPhase.x, loPhase.y, hiPhase.z)),w.x);
    float h = mix(phaseMix(uvec3(loPhase.x, hiPhase.y, loPhase.z)),phaseMix(hiPhase),w.x);
    return mix(l,h,w.y);
}
float rvFbm(vec2 a){
    return 0.54*rvNoise(a)+0.26*rvNoise(a*2.11)+0.13*rvNoise(a*4.27)+0.07*rvNoise(a*8.27);
}
vec2 rvJoin(vec2 a,vec2 b){
    if(a.x<b.x){return a;}
    return b;
}
float rvBox(vec3 a,vec3 e){
    vec3 d = abs(a)-e;
    return length(max(d,vec3(0.0)))+min(max(d.x,max(d.y,d.z)),0.0)-0.002;
}
float rvDrum(vec3 a,float r,float h){
    return max(length(a.xz)-r,abs(a.y)-h);
}
float rvArch(vec3 a,float r,float w,float d){
    float h = length(vec2(a.x,max(0.0,a.y)));
    return max(abs(h-r)-w,abs(a.z)-d)-0.025;
}

vec3 rvLight(float t){
    return normalize(vec3(0.2400+0.088*sin(t),0.4100+0.052*cos(t),-0.82));
}
vec3 rvSky(vec3 d,float t){
    vec3 upper = vec3(0.0084,0.0033,0.1087);
    vec3 rim = vec3(0.5114,0.2508,0.5924);
    vec3 key = vec3(0.9490,0.7742,0.5924);
    vec3 accent = vec3(0.1062,0.7893,1.0000);
    float side = 1.0000;
    float h = max(0.0,d.y);
    vec3 sky = mix(rim,upper,smoothstep(0.0,0.58,h));
    vec2 u = d.xz*3.12/(h+0.39)+vec2(sin(t),cos(t))*0.47;
    float cloud = rvFbm(u*vec2(0.56,1.57));
    sky += key*smoothstep(0.54,0.72,cloud)*(detail*0.223+0.057);
    vec2 stars = vec2(d.x+0.17*d.z,d.y)*122.0;
    float speck = max(0.0,1.0-length(fract(stars)-vec2(0.5))*4.0);
    sky += vec3(speck*step(0.979,rvRand(ivec2(floor(stars))))*smoothstep(0.06,0.61,h)*detail);
    float beam = max(0.0,dot(d,rvLight(t)));
    sky += key*(0.32*pow(beam,19.0)+0.27*pow(beam,203.0)+3.64*smoothstep(0.9972,0.9978,beam));

    float district = 36.0*atan(d.x,-d.z+0.00001);
    float block = floor(district);
    float hCity = 0.033+0.20*pow(cityHeightSample(int(block)),2.8);
    float bright = step(0.68,rvRand(ivec2(vec2(block,floor(105.0*h)))));
    vec3 towerCol = 0.52*upper+rim*0.09+accent*bright*0.29*step(0.5,fract(district*3.0))*step(0.49,fract(h*105.0));
    sky = mix(towerCol,sky,smoothstep(hCity-0.003,hCity+0.004,h));

    float azimuth = atan(d.x,-d.z+0.00001);
    float peak = 0.0760*(0.31+1.15*rvFbm(vec2(azimuth*7.82+8.37,4.54)));
    float crag = rvNoise(vec2(d.x*93.1+21.1*h,d.z*23.6));
    vec3 mountains = upper*0.55+rim*(0.12+0.14*crag);
    mountains += 0.19*key*smoothstep(peak-0.029,peak+0.014,h+crag*0.014);
    sky = mix(mountains,sky,smoothstep(peak-0.0031,peak+0.0031,h));
    float nearHill = 0.0479*rvFbm(d.xz*9.47);
    sky = mix(upper*0.24+rim*0.085,sky,smoothstep(nearHill-0.005,nearHill+0.005,h));
    return mix(rim*0.35,sky,smoothstep(-0.045,0.015,d.y));
}
vec2 rvSet(vec3 world,float t){
    float lift = 0.75+0.5*form;
    vec3 q = vec3(world.x,world.y/lift,world.z);
    vec2 best = vec2(65.0,0.0);
    vec2 u = q.xz;
    float contour = 0.74*sin(u.x*0.58+0.33*sin(u.y*0.6))*sin(0.44*u.y)+0.82*rvNoise(u*0.42)-0.70;
    best = vec2((q.y-contour)*0.7000,12.0000);
    vec3 w1 = rvTip(rvYaw(q-vec3(-1.5000,(2.43+0.38*sin(t)),-1.1000),(.26*sin(t))),0.1100);
    vec3 w2 = w1-vec3(0.0000,1.2600,0.0000);
    best = rvJoin(best,vec2(rvBox(w2,vec3(1.6100,0.2200,0.4200))-0.0280,2.0000));
    float section3 = clamp(floor(w1.x/3.2200+0.5000+0.5)-0.5000,-0.5000,0.5000);
    vec3 w3 = w1;
    w3.x -= section3*3.2200;
    best = rvJoin(best,vec2(rvBox(w3,vec3(0.2100,1.2600,0.4200))-0.0280,2.0000));
    vec3 w4 = w1-vec3(0.0000,-1.1500,0.0000);
    best = rvJoin(best,vec2(rvBox(w4,vec3(1.7400,0.1700,1.4400))-0.0280,11.0000));
    vec3 w5 = w1-vec3(-0.2900,-0.3700,0.1700);
    best = rvJoin(best,vec2(length(w5)-0.6300,7.0000));
    vec3 w6 = rvYaw(q-vec3(-5.0000,0.0000,-5.0000),0.2800);
    float section7 = clamp(floor(w6.x/2.7200+3.5000+0.5)-3.5000,-3.5000,3.5000);
    vec3 w7 = w6;
    w7.x -= section7*2.7200;
    best = rvJoin(best,vec2(rvDrum(w7,0.4100,2.3100)-0.0250,3.0000));
    vec3 w8 = w7-vec3(0.0000,2.3100,0.0000);
    best = rvJoin(best,vec2(rvDrum(w8,0.4961,0.1400)-0.0250,1.0000));
    vec3 w9 = w7-vec3(0.0000,2.4800,0.0000);
    best = rvJoin(best,vec2(length(vec2(length(w9.xz)-0.4100,w9.y))-0.0440,6.0000));
    vec3 w10 = q-vec3(3.0000,0.2500,0.0000);
    best = rvJoin(best,vec2(rvBox(w10,vec3(1.1000,0.2700,6.0000))-0.0280,11.0000));
    return vec2(best.x*min(1.0,lift),best.y);
}
vec2 rvTrace(vec3 eye,vec3 ray,float t,float limitD,int budget){
    float dist = 0.022;
    for(int stepN=0;stepN<92;stepN++){
        if(stepN>=budget || dist>limitD){break;}
        vec2 cell = rvSet(eye+ray*dist,t);
        if(cell.x<0.0016+dist*0.00049){return vec2(dist,cell.y);}
        dist += cell.x*0.92;
    }
    return vec2(80.0,0.0);
}
vec3 rvNormal(vec3 q,float t,float dist){
    vec3 a = vec3(1.0,-1.0,-1.0);
    vec3 b = vec3(-1.0,-1.0,1.0);
    vec3 c = vec3(-1.0,1.0,-1.0);
    vec3 d = vec3(1.0);
    float h = 0.0026+0.00038*dist;
    vec3 v = a*rvSet(q+a*h,t).x+b*rvSet(q+b*h,t).x;
    v += c*rvSet(q+c*h,t).x+d*rvSet(q+d*h,t).x;
    return normalize(v+vec3(0.00001,0.0,0.0));
}

vec3 rvSurface(vec3 q,vec3 d,vec3 normV,float code,float t,float dist,float quality){
    vec3 rock = vec3(0.1304,0.0846,0.2468);
    vec3 key = vec3(0.9490,0.7742,0.5924);
    vec3 glow = vec3(0.1062,0.7893,1.0000);
    vec3 ivory = vec3(0.92,0.81,0.67);
    vec3 albedo = rock;
    vec3 emission = vec3(0.0);
    float gloss = 0.06;
    float fall = 1.0-smoothstep(10.0,38.0,dist);
    vec2 coord = vec2(q.x+0.57*q.z,q.y+q.z*0.36);
    float grain = rvNoise(coord*62.7)-0.5;
    float marble = rvFbm(coord*1.5);
    float vein = 0.5+0.5*sin(15.0*coord.y+12.0*marble);
    float fresnel = pow(1.0-abs(clamp(dot(d,normV),-1.0,1.0)),3.0);
    if(code==1.0){albedo = vec3(0.91,0.45,0.107);gloss=0.54;}
    if(code==2.0){albedo = ivory*(0.72+0.26*marble);gloss=0.12;}
    if(code==3.0){albedo = 0.22*rock+vec3(0.027);gloss=0.057;}
    if(code==4.0){albedo = vec3(0.64,0.71,0.89);gloss=0.87;}
    if(code==5.0){albedo = vec3(0.019,0.01,0.038);gloss=0.35;}
    if(code==6.0){albedo = glow;emission = glow*(2.17+0.62*cos(t+q.y*2.3));}
    if(code==7.0){albedo = vec3(0.81,0.042,0.012);gloss=0.28;}
    if(code==8.0){albedo = vec3(0.025,0.115,0.47);gloss=0.58;}
    if(code==9.0){
        vec2 facade = vec2(q.x+q.z,q.y)*vec2(5.6,4.53);
        vec2 grid = abs(fract(facade)-vec2(0.5));
        float pane = 1.0-smoothstep(0.25,0.37,max(grid.x,grid.y));
        float occupied = step(0.49,rvRand(ivec2(floor(facade))));
        albedo = vec3(0.029,0.05,0.082);
        gloss = 0.16+0.18*pane;
        emission = mix(key,glow,0.38)*occupied*pane*fall;
    }
    if(code==10.0){albedo=vec3(0.02,0.44,0.28);gloss=0.43;}
    if(code==11.0){
        vec2 tiling = abs(fract(q.xz*0.77)-vec2(0.5));
        float seam = smoothstep(0.464,0.5,max(tiling.x,tiling.y))*fall;
        albedo = mix(rock,ivory,0.17*marble)*(1.0-seam*0.77);
        gloss = 0.17*(1.0-seam);
    }
    if(code==12.0){
        float frost = smoothstep(0.48,0.88,normV.y+0.27*marble-0.19);
        albedo = rock*(0.41+0.52*marble+0.35*frost);
        albedo *= 0.66+0.59*rvNoise(vec2(0.18*q.x,5.72*q.y+0.48*q.z));
        albedo += ivory*frost*0.053*vein*detail;
        gloss = 0.001;
    }
    if(code==13.0){
        float gap = smoothstep(0.23,0.67,abs(cos(27.0*q.y+0.28*coord.x)));
        albedo = mix(rock,ivory,0.42)*(0.42+0.58*gap);
        gloss = 0.22+0.25*gap;
    }
    if(code==14.0){albedo=mix(rock,ivory,0.25+0.39*vein);gloss=0.11;}
    if(code==15.0){albedo=mix(vec3(0.025,0.12,0.4),glow,step(0.82,cos(9.1*q.y)));gloss=0.28;}
    albedo *= 1.0+detail*fall*grain*0.22;
    vec3 sun = rvLight(t);
    vec3 fillV = normalize(vec3(-0.6500,0.68,0.41));
    vec3 reflected = reflect(d,normV);
    float contact = clamp(0.39+2.26*rvSet(q+normV*0.31,t).x,0.27,1.0);
    float shadow = 1.0;
    if(quality>0.5 && dot(normV,sun)>0.01){
        float marchD = 0.044;
        for(int s=0;s<11;s++){
            float sdf = rvSet(q+normV*0.027+sun*marchD,t).x;
            shadow = min(shadow,7.8*sdf/marchD);
            marchD += clamp(sdf,0.029,1.54);
            if(shadow<0.036 || marchD>7.0){break;}
        }
    }
    shadow = clamp(shadow,0.0,1.0);
    vec3 skylight = mix(vec3(0.5114,0.2508,0.5924),vec3(0.97,0.92,1.0),0.41);
    vec3 diffuse = skylight*(0.186+0.119*normV.y+0.59*max(0.0,dot(normV,fillV)));
    diffuse += key*(1.7*max(0.0,dot(sun,normV))*shadow);
    vec3 env = rvSky(reflected,t);
    env = mix(rock*(0.15+0.58*marble),env,smoothstep(-0.3,0.0,reflected.y));
    float strip = exp(-37.0*abs(dot(reflected,vec3(0.22,1.0,0.18))-0.44));
    float spec = pow(max(0.0,dot(reflected,sun)),96.0)*shadow*3.4;
    vec3 paint = mix(albedo*diffuse,env*(albedo*0.81+vec3(0.33)),gloss);
    paint += gloss*(0.72*strip*ivory+spec*key);
    paint += fresnel*gloss*key*0.26;
    return paint*contact*(0.52+lighting*0.87)+emission;
}
vec3 rvFog(vec3 rgb,float dist,float h){
    float haze = 1.0-exp(-max(0.0,dist-2.6)*0.0360*clamp(1.0-h*0.09,0.33,1.51));
    return mix(rgb,vec3(0.5114,0.2508,0.5924)*0.36,max(haze,smoothstep(26.0,49.0,dist)));
}

vec3 rvWater(vec3 pos,vec3 ray,float t,float dist){
    float fall = 1.0-smoothstep(3.1,18.0,dist);
    float swell = fall*(sin(pos.z*4.1+0.72*cos(pos.x*2.1+t)+2.0*t)+0.39*sin(pos.x*3.1-pos.z*7.21+t));
    float fold = fall*sin(pos.x*4.3+pos.z*1.4+t);
    vec3 normV = normalize(vec3(0.26*fold*fall,1.0,swell*fall)*vec3(0.0020,1.0,0.0010));
    vec3 bounced = reflect(ray,normV);
    vec3 reflection = rvSky(bounced,t);
    vec2 hit = rvTrace(pos+vec3(0.0,0.024,0.0),bounced,t,28.0,39);
    if(hit.y>0.0){
        vec3 p = pos+bounced*hit.x+vec3(0.0,0.024,0.0);
        vec3 n = rvNormal(p,t,hit.x);
        reflection = rvFog(rvSurface(p,bounced,n,hit.y,t,dist+hit.x,0.0),hit.x,p.y);
    }
    float glint = pow(max(0.0,dot(rvLight(t),bounced)),111.0);
    float fresnel = pow(1.0-clamp(dot(-ray,normV),0.0,1.0),3.0);
    float margin = rvSet(pos,t).x;
    float foam = 1.0-smoothstep(0.02,0.11+0.048*swell,margin);
    vec3 liquid = vec3(0.0478,0.0060,0.1332)*(0.74+0.16*fold+0.09*swell);
    liquid = mix(liquid,reflection,0.7700+0.14*fresnel);
    liquid += vec3(0.9490,0.7742,0.5924)*(glint*0.54+foam*0.0000);

    return liquid;
}
vec4 scene(vec2 p,float t){
    vec3 eye = vec3(4.8200,2.6500,6.1000)+vec3(0.39*sin(t),0.18*sin(2.0*t),0.66*cos(t));
    vec3 focusV = vec3(-0.8200,1.3200,-1.0000)+vec3(0.14*sin(t),0.14*sin(t+0.84),0.0);
    vec3 forwardV = normalize(focusV-eye);
    vec3 rightV = normalize(cross(forwardV,vec3(0.0,1.0,0.0)));
    vec3 upV = cross(rightV,forwardV);
    vec2 uv = rvRot(p,0.0700+0.0120*sin(t));
    vec3 ray = normalize(forwardV*(1.0200*(0.78+0.44*spread))+uv.x*rightV+uv.y*upV);
    if (rigChanged()) {
        float rigRoll = 0.0700+0.0120*sin(t);
        vec3 rigRight = cos(rigRoll) * rightV + sin(rigRoll) * upV;
        vec3 rigUp = cos(rigRoll) * upV - sin(rigRoll) * rightV;
        eye = rigOrigin(eye, rigRight, rigUp, forwardV, length(focusV - eye));
        vec3 rigAxial = forwardV * dot(ray, forwardV);
        ray = rigDirection(normalize(rigAxial + (ray - rigAxial) * rigFov()), rigRight, rigUp, forwardV);
    }
    float limitD = 52.0;
    if(ray.y < -0.0001){limitD=min(limitD,-eye.y/ray.y);}
    if (rigChanged()) {
        if (limitD <= 0.0) { limitD = 52.0; }
    }
    vec2 hit = rvTrace(eye,ray,t,limitD,92);
    vec3 rgb = vec3(0.0);
    float depthV = 0.98;
    if(hit.y>0.0){
        vec3 pos = eye+hit.x*ray;
        vec3 n = rvNormal(pos,t,hit.x);
        rgb = rvFog(rvSurface(pos,ray,n,hit.y,t,hit.x,1.0),hit.x,pos.y);
        depthV = 0.074+0.74*hit.x/(hit.x+length(eye-focusV));
    }else if(limitD<51.0){
        rgb = rvFog(rvWater(eye+ray*limitD,ray,t,limitD),limitD,0.0);
        depthV = 0.074+0.74*limitD/(limitD+length(eye-focusV));
    }else{
        rgb = rvSky(ray,t);
    }
    float vignette = max(0.64,1.0-0.23*dot(p,p));
    vec3 col = max(vec3(0.0),rgb)*vignette;
    if (nmExtendedColor) { return vec4(pow(vec3(1.0)-exp(-1.33*col),vec3(0.56)) + nmHighlight(1.33 * col), depthV); }
    return vec4(pow(vec3(1.0)-exp(-1.33*col),vec3(0.56)),depthV);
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
