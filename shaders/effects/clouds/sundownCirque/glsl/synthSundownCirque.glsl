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

vec4 cloudHash(uvec4 key) {
    uvec4 x = (key ^ (key >> uvec4(16u))) * 2246822519u;
    x = (x ^ (x >> uvec4(13u))) * 3266489917u;
    return vec4((x ^ (x >> uvec4(16u))) & uvec4(65535u)) * (1.0 / 65535.0);
}

float cloudNoiseZ(vec3 q, uint maskZ) {
    uvec3 id = uvec3(ivec3(floor(q)));
    uint key = id.x * 1597334677u + id.y * 3812015801u;
    uvec4 plane = uvec4(key, key + 1597334677u, key + 3812015801u, key + 1114383182u);
    uint z0 = (id.z & maskZ) * 2798796415u;
    uint z1 = ((id.z + 1u) & maskZ) * 2798796415u;
    vec3 f = fract(q);
    vec3 w = f * f * (vec3(3.0) - 2.0 * f);
    vec4 a = mix(cloudHash(plane + uvec4(z0)), cloudHash(plane + uvec4(z1)), w.z);
    vec2 b = mix(a.xy, a.zw, w.y);
    return mix(b.x, b.y, w.x);
}

float cloudNoise(vec3 q) {
    return cloudNoiseZ(q, 0xffffffffu);
}

// Orthonormal rotation between octaves breaks up the lattice axes.
vec3 cloudTurn(vec3 q) {
    return vec3(0.8 * q.y + 0.6 * q.z,
            -0.8 * q.x + 0.36 * q.y - 0.48 * q.z,
            -0.6 * q.x - 0.48 * q.y + 0.64 * q.z);
}

float cloudRandom(uvec2 tile) {
    uint x = tile.x * 1597334677u + tile.y * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    return float((x ^ (x >> 13u)) & 65535u) * (1.0 / 65535.0);
}


// The local coordinates below are in the same frame as the sun,
// wind, optical length, and both shadow rays and primary rays.
float bank(vec3 q,float h,float bend) {
    return h-q.y+bend*sin(1.6*q.x+1.38*q.z)+0.074*cos(q.z*2.8-0.7*q.x);
}
float plume(vec3 p,float x,float z,float level,float reach,float width,float shear) {
    float y=(p.y-level)/reach;
    vec2 axis=vec2(p.x-x-shear*y+0.09*sin(5.0*y),p.z-z);
    return min(min(reach*(1.0-y),y*reach),width*(0.68+0.44*y)-length(axis));
}
float lens(vec3 p,float x,float y,float z,float w,float h,float d) {
    vec3 a=(p-vec3(x,y,z))/vec3(w,h,d);
    return (1.0-length(a))*min(0.74,0.109+h);
}
float wall(vec3 p,float angle,float front,float h,float depth) {
    float incline=p.z-front-angle*p.x;
    return min(h-p.y,depth-abs(incline+0.28*sin(2.8*p.x+p.y)));
}
float vault(vec3 p,float w,float y,float z,float spreadY,float width) {
    float rad=length(vec2(p.x/w,(p.y-y)/spreadY));
    return min(width-abs(rad-1.0),0.93-abs(p.z-z));
}
float rolls(vec3 p,float gap,float y,float slope,float tiltX) {
    vec2 a=vec2((p.z+tiltX*p.x)/gap,p.y-y+slope*p.x);
    float r=(fract(a.x)-0.5)*gap;
    return gap*0.294-length(vec2(r,1.34*a.y));
}
float skirt(vec3 p,float y,float radius,float x,float z,float slope) {
    float r=length(vec2(p.x-x,(p.z-z)*1.17));
    return min(radius-r,0.126-abs(y-p.y-r*r*slope));
}
float funnel(vec3 p,float x,float z,float low,float slope) {
    float h=clamp(p.y-low,0.0,1.58);
    float r=length(vec2(p.x-x+0.163*sin(h*4.19),p.z-z));
    return min(0.093+h*h*slope-r,p.y-low);
}
float vents(vec3 p,float stepX,float stepZ,float base,float phaseX) {
    vec2 v=vec2(p.x/stepX,p.z/stepZ)+vec2(phaseX,0.7);
    vec2 id=floor(v);
    vec2 xy=fract(v)-vec2(0.5);
    float cap=base+0.304*cos(21.1*id.x+41.53*id.y);
    return 0.328-length(vec3(xy,(p.y-cap)*0.75));
}
float filament(vec3 p,float y,float slope,float period,float depth) {
    float a=p.y-y-slope*p.x;
    float curve=0.172*sin(p.z*period+p.x*1.37)+0.049*sin(5.0*p.x-3.11*p.z);
    return depth-abs(a-curve);
}
float torusCloud(vec3 p,float x,float z,float y,float d,float w) {
    float r=length(vec2(p.x-x,p.z-z));
    return w-length(vec2(r-d,(p.y-y)*0.85));
}
float tooth(vec3 q,float speed,float y) {
    float ridge=cos(2.3*q.x+q.z*1.42+speed)+0.48*sin(5.3*q.x-1.94*q.z);
    return min(y-q.y+0.352*ridge,q.y-y+0.484);
}
float spiralCloud(vec3 p,float x,float z,float base,float w,float spin) {
    vec2 v=vec2(p.x-x,p.z-z);
    float r=length(v);
    float turn=sin(atan(v.y,v.x+0.00001)*2.0+spin*r);
    return min(w+0.212*turn-abs(p.y-base),min(r-0.318,2.45-r));
}
float climate(vec3 p,vec3 wind) {
    float x=p.x;
    float y=p.y;
    float z=p.z;
    float a=wind.x;
    float b=wind.z;
    return max(min(torusCloud(p,-0.341,3.136,0.012,1.497,0.614),z-1.741+0.414*x),min(tooth(p,b,0.062),-x-1.419));
}
float vapor(vec3 p,float pulsePhase,bool coarse) {
    float rim = length(p.xz - vec2(-0.341, 3.136));
    float rimWave = sin(pulsePhase - 3.849 * rim - 0.866 * p.y);
    float spill = sin(2.0 * pulsePhase + 3.76 * p.y + 1.53 * p.z);
    vec3 wind = motion * vec3(0.23 * rimWave, 0.36 * spill, 0.26 * rimWave - 0.13 * spill);
    vec3 q = p + vec3(0.29 * wind.x, 0.41 * wind.y, 0.18 * wind.z);
    float d=climate(q,wind)+0.585*(form-0.5);
    if (d < -0.57) {return 0.0;}
    float turn=0.59*q.y+0.17*cos(3.1*q.y+wind.x)+0.291*wind.z; vec2 v=vec2(q.x,q.z-2.72); v=cos(turn)*v+sin(turn)*vec2(-v.y,v.x); q.x=v.x;q.z=v.y+2.72;
    vec3 coarsePos=cloudTurn(q*vec3(2.25597,2.84916,2.89556)+wind)+vec3(12.00000,0.00000,6.30000);
    vec3 mid=cloudTurn(coarsePos*2.23+wind*1.76);
    float b=d+1.00000*(0.764*cloudNoise(coarsePos)+0.372*cloudNoise(mid)-0.590);
    if (coarse) {return smoothstep(-0.15,0.36,b);}
    if (b<-0.21) {return 0.0;}
    vec3 small=cloudTurn(2.21*mid-wind*2.3);
    float travelPhase = 4.0 * (pulsePhase / TAU);
    vec3 current = vec3(q.x * 7.1, q.z * 8.7, 6.44 * rim - travelPhase);
    float billow = mix(cloudNoise(small), cloudNoiseZ(current, 3u), motion);
    b+=1.00000*(0.21*(billow-0.46)+(0.04+detail*0.073)*(cloudNoise(2.13*cloudTurn(small)+wind*6.12)-0.53));
    if(detail>0.43){b+=0.058*(cloudNoise(4.37*small-wind*3.3)-0.5);}
    return smoothstep(-0.074,0.271,b);
}
vec4 scene(vec2 p,float t) {
    float pulsePhase = t + 3.83500;
    vec3 wind = motion * vec3(0.36 * sin(pulsePhase), 0.14 * sin(2.0 * pulsePhase - 0.72), 0.26 * sin(pulsePhase - 0.59 * cos(pulsePhase)));
    vec3 sun=normalize(vec3(-0.16700+0.936*(spread-0.5),0.17297,1.0));
    vec3 eye=vec3(0.11700,0.31800,0.0);
    float rollAngle=0.05200;
    vec2 viewP=cos(rollAngle)*p+sin(rollAngle)*vec2(-p.y,p.x);
    if (rigChanged()) {
        viewP *= rigFov();
    }
    vec3 ray=normalize(vec3(viewP.x,viewP.y+ -0.06800,1.20300));
    if (rigChanged()) {
        vec3 rigRight = vec3(cos(rollAngle), sin(rollAngle), 0.0);
        vec3 rigUp = vec3(-sin(rollAngle), cos(rollAngle), 0.0);
        vec3 rigAhead = vec3(0.0, 0.0, 1.0);
        eye = rigOrigin(eye, rigRight, rigUp, rigAhead, 2.89);
        ray = rigDirection(ray, rigRight, rigUp, rigAhead);
    }
        vec3 sunColor=vec3(1.08480,0.54182,0.40439);
    float mu=clamp(dot(ray,sun),0.0,1.0);
    vec3 sky=mix(vec3(0.97638,0.27673,0.28089),vec3(0.07773,0.01917,0.11659),smoothstep(-0.174,0.436,ray.y));
    float halo=0.31*exp(12.0*(mu-1.0))+1.48*exp(113.0*(mu-1.0));
    sky+=sunColor*(1.00000*halo+5.4*smoothstep(0.99934,0.99961,mu))*(0.28+lighting);
    float highLayer=cloudNoise(vec3(ray.x*3.7+wind.x*0.23,ray.y*13.17+1.73*ray.x,2.03+wind.y));
    float highRipple=cloudNoise(vec3(ray.x*16.0,ray.y*49.11+4.62*ray.x,4.2+wind.y));
    float stream=smoothstep(0.51,0.921,0.76*highLayer+0.24*highRipple);
    sky=mix(sky,sunColor*0.62+0.61*sky,0.49*stream);
    float terrainSeed=8.16000;vec3 shadeColor=vec3(0.18298,0.04028,0.09861);
    float land=ray.x*1.28+terrainSeed;
float farRidge=0.22*cloudNoise(vec3(land*3.06,4.07,0.7))+0.076*cloudNoise(vec3(land*11.8,5.0,9.08))+0.024*cloudNoise(vec3(land*45.3,9.32,3.0))+0.01*cloudNoise(vec3(land*119.0,2.0,1.0))-0.201;
float slope=0.177*cloudNoise(vec3(land*4.17,2.16,4.85))+0.064*cloudNoise(vec3(land*12.33,7.2,0.6))+0.02*cloudNoise(vec3(land*65.9,2.0,1.0))-0.249;
float farFace=cloudNoise(vec3(land*28.7+ray.y*10.4,ray.y*9.3,1.1));
vec3 ridgeColor=mix(shadeColor,sky,0.31+0.32*smoothstep(-0.04,0.17,farRidge-ray.y));
ridgeColor+=sunColor*(0.46*farFace*exp(-23.0*abs(farRidge-ray.y))+0.068*halo);
sky=mix(ridgeColor,sky,smoothstep(-0.004,0.006,ray.y-farRidge));
vec3 baseColor=mix(shadeColor*0.81,sky,0.13+0.42*smoothstep(0.0,0.24,slope-ray.y));
baseColor+=sunColor*(0.119*exp(-33.0*abs(ray.y-slope))*farFace);
sky=mix(baseColor,sky,smoothstep(-0.003,0.003,ray.y-slope));
    float trans=1.0;
    float depth=0.0;
    vec3 scatter=vec3(0.0);
    float stepLen=4.64/(58.0+floor(24.0*detail));
    float travel=0.57+stepLen*(0.4+0.2*cloudRandom(uvec2(ivec2(floor(p * fullResolution.y)))));
    float lobe=0.34+0.167/pow(max(0.115,1.493-1.369*mu),1.5);
    for(int j=0;j<82;j++){
        if (travel>=5.21||trans<0.007){break;}
        vec3 q=eye+travel*ray;
        float rho=vapor(q,pulsePhase,false)*smoothstep(0.59,1.16,travel)*(1.0-smoothstep(4.62,5.21,travel));
        if(rho>0.002){
            float nearD=vapor(q+sun*0.101,pulsePhase,true);
            float midD=vapor(q+sun*0.298,pulsePhase,true);
            float farD=vapor(q+sun*0.725,pulsePhase,true);
            float highD=vapor(q+vec3(0.0,0.28,0.0),pulsePhase,true);
            float thick=7.57*(0.033*rho+0.127*nearD+0.30*midD+0.472*farD);
            float horizonLight=1.0-0.56*smoothstep(0.13,0.87,highD);
            float direct=exp(-thick);
            float bounce=exp(-0.331*thick);
            vec3 light=vec3(0.18298,0.04028,0.09861)*(0.44+0.84*smoothstep(-0.64,0.81,q.y));
            light*=horizonLight;
            light+=sunColor*((0.54+1.48*lighting)*lobe*direct+0.21700*bounce+0.063*pow(max(0.0,1.0-rho),2.0));

            float loss=1.0-exp(-7.80200*rho*stepLen);
            scatter+=mix(light,sky*0.66,0.143*smoothstep(1.49,4.8,travel))*(loss*trans);
            depth+=loss*trans*(0.208+0.126*travel);
            trans*=1.0-loss;
        }
        if(j%5==1 && rho<0.04){
            float shade=vapor(q+sun*0.764,pulsePhase,true);
            float beam=exp(-3.59*shade)*pow(mu,8.0);
            scatter+=sunColor*(0.067*stepLen*beam*trans*lighting);
        }
        travel+=stepLen;
    }
    vec3 color=scatter+sky*trans;
    if (nmExtendedColor) { return vec4(sqrt(vec3(1.0)-exp(-max(color,vec3(0.0))*(1.06+lighting*0.51))) + nmHighlight(color * (1.06 + lighting * 0.51)), clamp(depth+trans*0.942,0.0,1.0)); }
    return vec4(sqrt(vec3(1.0)-exp(-max(color,vec3(0.0))*(1.06+lighting*0.51))),clamp(depth+trans*0.942,0.0,1.0));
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
