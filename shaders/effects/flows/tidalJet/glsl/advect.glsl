#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
const bool nmExtendedColor = false;

// Linear Display P3 to linear sRGB (D65).
vec3 nmP3Linear(vec3 c) {
    return vec3(dot(c.rg, vec2(1.22493995, -0.224940095)),
                dot(c.rg, vec2(-0.042056822, 1.04205693)),
                dot(c, vec3(-0.019637657, -0.078635984, 1.09827363)));
}

// Keep the authored primaries through the optics, then return signed, encoded sRGB.
vec3 nmP3ToWorking(vec3 c) {
    vec3 m = abs(c);
    vec3 decoded = sign(c) * mix(pow((m + vec3(0.055)) / 1.055, vec3(2.4)), m / 12.92, lessThanEqual(m, vec3(0.04045)));
    vec3 rgb = nmP3Linear(decoded);
    m = abs(rgb);
    return sign(rgb) * mix(1.055 * pow(m, vec3(1.0 / 2.4)) - vec3(0.055), m * 12.92, lessThanEqual(m, vec3(0.0031308)));
}

uniform float particleDepth;
uniform int particleAdvanced;
uniform int particleReset;
uniform float diffuseActive;
uniform float time;
uniform int frame;
uniform float deltaTime;
uniform float motion;
uniform float phase;
uniform float width;
uniform float swirl;
uniform float jitter;
uniform float life;
uniform float sourceMix;
uniform float inertia;
uniform float coupling;
uniform float shading;
uniform float glint;
uniform int resetState;
uniform int seed;
uniform float rotation;
uniform sampler2D xyzTex;
uniform sampler2D velTex;
uniform sampler2D rgbaTex;
uniform sampler2D memoryTex;
uniform sampler2D diffuseTex;
uniform sampler2D velocityTex;
uniform sampler2D dyeTex;
layout(location=0) out vec4 outXYZ;
layout(location=1) out vec4 outVel;
layout(location=2) out vec4 outRGBA;
layout(location=3) out vec4 outMemory;

const float PI = 3.14159265359;
const float TAU = 6.283185307179586;
vec2 spin(vec2 v,float a) { return v*cos(a)+vec2(-v.y,v.x)*sin(a); }
vec3 eddy(vec3 d, vec3 axis, float radius) {
    vec3 r=d/max(0.001,radius);
    return 2.0*cross(axis,r)*exp(-dot(r,r));
}
uint permuteBits(uint h){
    uint a=(h^(h>>16u))*2246822519u;
    uint b=(a^(a>>13u))*3266489917u;
    return b^(b>>16u);
}
float unitHash(uint bits){return float(permuteBits(bits)>>8u)/16777216.0;}
vec4 textureColor(vec2 p) {
    ivec2 size=textureSize(diffuseTex,0);
    ivec2 px=clamp(ivec2(p*vec2(size)),ivec2(0),size-ivec2(1));
    return texelFetch(diffuseTex,px,0);
}
vec2 flowAt(vec2 p, vec2 size) {
    vec2 q = clamp(p - vec2(0.5), vec2(0.0), size - vec2(1.0));
    ivec2 a = ivec2(floor(q));
    ivec2 b = min(a + ivec2(1), ivec2(size) - ivec2(1));
    vec2 f = fract(q);
    vec2 first = mix(texelFetch(velocityTex, a, 0).xy, texelFetch(velocityTex, ivec2(b.x, a.y), 0).xy, f.x);
    vec2 last = mix(texelFetch(velocityTex, ivec2(a.x, b.y), 0).xy, texelFetch(velocityTex, b, 0).xy, f.x);
    return mix(first, last, f.y);
}

// Reconstruct the collocated transport velocity from the staggered faces.
// The implicit west and south faces have zero normal velocity.
vec4 previousInk(vec2 p, vec2 size) {
    vec2 q = clamp(p - vec2(0.5), vec2(0.0), size - vec2(1.0));
    ivec2 a = ivec2(floor(q));
    ivec2 b = min(a + ivec2(1), ivec2(size) - ivec2(1));
    vec2 f = fract(q);
    vec4 first = mix(texelFetch(dyeTex, a, 0), texelFetch(dyeTex, ivec2(b.x, a.y), 0), f.x);
    vec4 last = mix(texelFetch(dyeTex, ivec2(a.x, b.y), 0), texelFetch(dyeTex, b, 0), f.x);
    return mix(first, last, f.y);
}


vec3 velocityAt(vec3 p) {
    vec2 size=vec2(textureSize(velocityTex,0));
    vec2 q=(p.xy+vec2(0.5))*size;
    vec2 v=vec2(flowAt(q-vec2(0.5,0.0),size).x,flowAt(q-vec2(0.0,0.5),size).y);
    return vec3(60.0*v*clamp(q,vec2(0.0),vec2(1.0))/size,0.0);
}
vec3 inkAt(vec3 p){
    vec2 size=vec2(textureSize(dyeTex,0));
    return previousInk((p.xy+vec2(0.5))*size,size).rgb;
}
vec3 spawnSite(vec3 r,float t) {
    float a=TAU*r.x;
    float h=r.y-0.5;
    float s=sign(r.z-0.5);
    float k=fract(2.0*r.z)-0.5;
    float w=(0.016+0.10*width);
    float x=s*(0.305+0.071*sin(t-0.73*s));
    float y=s*(0.086+0.109*sin(2.0*t+0.82*s));
    vec2 ribbon=spin(vec2(-s*(0.395*r.x),h*w+0.091*sin(8.0*r.x+5.3*k+t)),0.12+0.39*sin(3.0*t-0.9*s));
    vec3 pt=vec3(vec2(x,y)+ribbon-vec2(0.0,0.037),k*0.143+0.116*cos(a+4.9*h));return vec3(spin(pt.xy,rotation * PI / 180.0),pt.z);
}
vec3 wind(vec3 p,float t,float key) {
    vec3 v=velocityAt(p);
    float lift=0.085*sin(10.0*p.x+16.0*p.y+0.71*t+6.0*p.z);
    return vec3(v.xy,lift*min(1.0,2.1*length(v.xy))-0.18*p.z);
}
// Each component is independent of its own coordinate.
vec3 curlWaves(vec3 q,float t) {
    vec3 a=sin(q.yzx*19.0+vec3(1.8*t,t,-2.5*t))+cos(q.zxy*13.0+vec3(t,-1.7*t,1.3*t));
    vec3 b=cos(q.yzx*49.0-vec3(2.0*t))*sin(q.zxy*34.0+vec3(t));
    return 0.53*a+0.44*b;
}
vec3 forceAt(vec3 p,float t,float key){
    vec3 desired=coupling*wind(p,t,key)+jitter*curlWaves(p,t);
    return (1.0+0.19*key)*desired;
}
vec3 inkRamp(float h){
    return mix(mix(vec3(0.10588, 0.14902, 0.45098),vec3(0.09020, 0.64314, 0.84314),smoothstep(0.0,0.45,h)),
               mix(vec3(0.96078, 0.53725, 0.31765),vec3(1.00000, 0.99216, 0.88627),smoothstep(0.69,1.0,h)),smoothstep(0.43,0.71,h));
}

void sendOut(vec4 a,vec4 b,vec4 c,vec4 d){
    outXYZ=a;
    outVel=b;
    outRGBA=c;
    outMemory=d;
}
void main() {
    ivec2 addr=ivec2(gl_FragCoord.xy);

    vec4 xyz=texelFetch(xyzTex,addr,0);
    vec4 vel=texelFetch(velTex,addr,0);
    vec4 rgba=texelFetch(rgbaTex,addr,0);
    vec4 prev=texelFetch(memoryTex,addr,0);
    if (xyz.w<0.5){sendOut(xyz,vel,rgba,vec4(0.0)); return;}
    bool newborn=xyz.w>1.5;
    bool clear=particleReset!=0 || resetState!=0;
    // A negative age marks a temporary diffuse override. Keep birth
    // pigment independent of the map, including while motion is frozen.
    bool frozen=!clear && !newborn && motion<=0.0 && abs(prev.w)>0.0;
    if(frozen && diffuseActive>0.5){
        sendOut(xyz,vel,textureColor(xyz.xy),vec4(prev.rgb,-abs(prev.w))); return;
    }
    if(frozen && prev.w>0.0){sendOut(xyz,vel,rgba,prev); return;}
    uint slot=uint(addr.x+addr.y*textureSize(xyzTex,0).x);
    uint h=permuteBits(slot+uint((vel.w+0.5)*16777215.0));
    vec3 r=vec3(unitHash(h+1u),unitHash(h+79u),unitHash(h+133u));
    float key=vel.w;
    // The host wraps time each loop, while frame counts simulation ticks.
    // Keep the fractional harmonics continuous across that boundary.
    float travelTime=time+floor(float(frame)*deltaTime-time+0.5);
    float t=TAU*(travelTime+phase);
    t=TAU*(phase+0.137*float(seed-1)+travelTime);
    vec3 origin=vec3(0.5,0.5,0.0);
    vec3 p=xyz.xyz-origin;
    vec3 oldV=vel.xyz;
    float relativeAge=abs(prev.w);
    vec3 birth=prev.rgb;
    float zScale=max(0.001,particleDepth);
    if(newborn || clear || relativeAge<=0.0){
        float startAge=unitHash(h+217u);
        vec3 nozzle=spawnSite(r,t);
        nozzle.z*=particleDepth;
        if(particleAdvanced==0){p=mix(p,nozzle,sourceMix);}
        if(particleAdvanced==0){oldV=vec3(0.0);}
        relativeAge=0.002;
        if(prev.w==0.0 || clear){relativeAge=0.075+0.79*startAge;}
        birth=rgba.rgb;
    }
    if(particleAdvanced!=0 && !frozen){p-=oldV/60.0;}
    float dt=motion/60.0;
    vec3 q=vec3(p.xy,p.z/zScale);
    vec3 arrived=vec3(oldV.xy,oldV.z/zScale);
    vec3 start=forceAt(q,t,key);
    vec3 mid=q+0.5*dt*mix(start,arrived,inertia);
    vec3 targetV=forceAt(mid,t+0.00523599*motion,key);
    vec3 v=mix(targetV,arrived,inertia);
    v*=1.35/max(1.35,length(v));
    v.z*=particleDepth;
    vec3 stepVec=dt*v;
    vec3 moved=p+stepVec;
    relativeAge+=dt/(life*(1.0+0.64*key));
    float box=max(abs(moved.x),max(abs(moved.y),abs(moved.z)/zScale));
    float alive=xyz.w;
    if(relativeAge>=1.0 || box>0.498){alive=0.0;}
    float speed=length(v);
    float energy=clamp(speed*1.6,0.0,1.0);
    float tintTime=t;
    float density=0.50+0.50*sin(8.0*moved.x-6.4*moved.y+6.1*moved.z+0.46*tintTime);
    float thermal=0.50+0.50*cos(6.8*q.y+3.1*q.z-2.9*q.x+0.52*tintTime);
    vec3 dye=inkAt(mid);
    vec3 ray=vec3(-0.019,0.041,0.027);
    vec3 shadow=inkAt(mid+ray)+inkAt(mid+ray*2.5)+inkAt(mid+ray*4.7);
    float visibility=0.32+0.93*exp(-0.63*dot(shadow,vec3(0.7,0.88,0.17)));
    float dyeMass=clamp(max(dye.x,dye.y)*1.52+0.43*dye.z,0.0,1.0);
    density=0.22*density+0.78*dyeMass;
    thermal=0.27*thermal+0.73*smoothstep(-0.27,0.27,dye.y-dye.x);
    float height=0.24+0.31*thermal+0.16*density+0.20*energy+0.168*key;
    float beam=clamp(0.52+0.52*moved.y-0.43*moved.x+0.36*moved.z,0.0,1.0);
    float crystal=pow(unitHash(h+381u),31.0);
    vec3 tone=inkRamp(clamp(height-0.085+0.22*crystal,0.0,1.0));
    if (nmExtendedColor) { tone = nmP3ToWorking(tone); }
    tone=mix(birth,tone,shading);

    // Grazing light is broken by two moving shafts. The velocity
    // direction controls the specular response along each streamline.
    vec3 keyLight=normalize(vec3(-0.54+0.23*cos(t),0.78,0.39));
    float cosine=dot(v,keyLight)/max(0.001,speed);
    float glancing=pow(max(0.0,1.0-cosine*cosine),5.0);
    float windowX=4.6*q.x+2.7*q.y+1.8*q.z+0.19*sin(t);
    float band=cos(1.45*windowX+0.8*sin(6.0*q.z+t));
    float scatter=0.23+0.29*beam+0.14*energy+0.29*glancing+0.38*smoothstep(-0.69,0.77,band);
    scatter*=visibility;
    vec3 color=clamp(tone*scatter+glint*crystal*sqrt(max(tone,vec3(0.0))),vec3(0.0),vec3(1.0));
    if (nmExtendedColor) { color = tone*scatter+glint*crystal*sqrt(max(tone,vec3(0.0))); }
    float opacity=(1.0-smoothstep(0.926,1.0,relativeAge))*(1.0-smoothstep(0.449,0.498,box));
    opacity*=smoothstep(0.0,0.04,relativeAge)*clamp(0.32+0.39*density+0.32*energy+crystal,0.0,1.0);
    vec4 pigment=vec4(color*opacity,opacity);
    if(frozen){sendOut(xyz,vel,pigment,vec4(birth,relativeAge)); return;}
    if(diffuseActive>0.5){
        pigment=textureColor(moved.xy+origin.xy);
        relativeAge=-relativeAge;
    }
    sendOut(vec4(moved+origin,alive),vec4(stepVec*60.0,vel.w),pigment,vec4(birth,relativeAge)); return;

}
