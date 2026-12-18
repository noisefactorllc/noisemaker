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
uniform float angle;
uniform float phase;
uniform float motion;
uniform float form;
uniform float spread;
uniform float detail;
uniform float lighting;
out vec4 fragColor;

const float TAU = 6.28318530718;

vec2 abRotate(vec2 u,float a){
    return cos(a)*u+sin(a)*vec2(-u.y,u.x);
}
float abHash(vec2 p){
    vec3 u = fract(p.xyx*vec3(0.1031,0.1030,0.0973));
    u += vec3(dot(u,u.yzx+vec3(39.17)));
    return fract((u.x+u.y)*u.z);
}
float abNoise(vec2 p){
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f*f*f*(f*(f*6.0-vec2(15.0))+vec2(10.0));
    float a = mix(abHash(i),abHash(i+vec2(1.0,0.0)),u.x);
    float b = mix(abHash(i+vec2(0.0,1.0)),abHash(i+vec2(1.0)),u.x);
    return mix(a,b,u.y);
}
float abCloud(vec2 p){
    vec2 u = abRotate(p*2.12,0.72)+vec2(3.7,8.1);
    vec2 v = abRotate(u*2.07,-0.43)+vec2(8.6,4.3);
    return abNoise(p)*0.537+abNoise(u)*0.267+abNoise(v)*0.131+abNoise(v*2.11)*0.065;
}
vec2 abCurl(vec2 p,float a){
    vec2 flow = vec2(cos(a),sin(a));
    float x = abCloud(p+flow*0.54+vec2(11.4,3.7));
    float y = abCloud(abRotate(p,1.81)-flow*0.46);
    return vec2(y-0.5,0.5-x);
}
float abVelvet(float h,float widthV){
    float v = h/max(0.00001,widthV);
    return exp(-v*v);
}
float abPulse(vec2 p){
    return exp(-dot(p,p));
}
vec3 abShade(float d,vec3 a,vec3 b,vec3 c){
    vec3 mid = mix(a,b,smoothstep(0.04,0.62,d));
    return mix(mid,c,smoothstep(0.58,1.0,d));
}
vec4 abOver(vec4 under,vec3 tint,float alpha,float z){
    float w = clamp(alpha,0.0,1.0);
    return mix(under,vec4(tint,z),w);
}
vec4 abGlow(vec4 under,vec3 tint,float amount,float z){
    float intensity = max(0.0,amount);
    return vec4(under.rgb+tint*intensity,mix(under.w,z,1.0-exp(-intensity)));
}
vec2 abSwirl(vec2 p,float a,float power){
    float m = dot(p,p);
    return abRotate(p,power/(1.0+m*4.21)+0.23*sin(a+m*2.41));
}
vec4 scene(vec2 p,float t){
    vec3 A = vec3(0.00012,0.00440,0.01112);
    vec3 B = vec3(0.00120,0.13100,0.10397);
    vec3 C = vec3(0.00703,0.37073,0.24046);
    vec3 D = vec3(0.12536,0.76521,0.43805);
    vec3 E = vec3(0.95645,1.00000,0.58822);
    vec2 l = vec2(cos(t),sin(t));
    float gain = 0.54+0.92*form;
    float soft = 0.58+0.84*spread;
    vec2 q = p*(0.82+0.36*form);
    vec4 ink = vec4(A,0.8);
    q = abRotate(p-vec2(-0.21000,0.09000),0.00000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    q += abCurl(q*2.13000,t)*(0.26000*gain);
    {
        float signal = 0.0;
        vec2 directionV = vec2(0.85,0.52);
        for(int j=0;j<6;j++){
            float k = float(j);
            directionV = abRotate(directionV,1.78+0.19*sin(k+t));
            float x = dot(directionV,q);
            float y = dot(directionV.yx*vec2(1.0,-1.0),q);
            signal += sin(16.50000*(length(vec2(x-.39+.09*sin(t+k),y)))+k*1.69+sin(t+k)*1.61);
        }
        signal *= 0.40825;
        vec3 dye = abShade(0.46+0.39*signal,B,C,D);
        ink = abOver(ink,dye,abPulse(q*1.73),0.47+0.14*sin(signal));
    }
    {
        vec2 rel = abRotate(q-vec2(-0.32000,0.10000),0.00000)/(vec2(0.44000,0.74000)*soft);
        float energy = 0.41000*abPulse(rel);
        ink = abGlow(ink,B,energy,0.38000);
    }
    q = abRotate(p-vec2(-0.06000,0.11000),0.00000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    q = abSwirl(q,t,-1.73000*gain);
    {
        vec2 u = abRotate(q,0.62000);
        vec3 beam = vec3(0.0);
        for(int j=0;j<9;j++){
            float k = float(j)/8.0-.5;
            float h = u.y+k*0.53000*(.78+u.x*.37)+.13*sin(u.x*5.21+t+k*3.0);
            float flash = abVelvet(h,.036*soft)*abVelvet(u.x+.27*cos(t+k),.74);
            beam += abShade(.5+k,B,E,D)*flash;
        }
        ink = abGlow(ink,beam,0.48000,.36);
    }
    float luminanceV = 0.56+0.77*lighting;
    float grain = (abHash(floor(p*fullResolution.y))-0.5)*0.006*detail;
    vec3 col = max(ink.rgb*luminanceV,vec3(0.0));
    if (nmExtendedColor) { return vec4(max(vec3(0.0), pow(vec3(1.0)-exp(-1.57*col),vec3(0.53)) + nmHighlight(1.57 * col) + vec3(grain)), clamp(ink.w,0.06,0.98)); }
    col = pow(vec3(1.0)-exp(-1.57*col),vec3(0.53));
    return vec4(clamp(col+vec3(grain),vec3(0.0),vec3(1.0)),clamp(ink.w,0.06,0.98));
}

vec4 renderAt(vec2 coord) {
    vec2 uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    float theta = TAU * angle;
    vec2 p = cos(theta) * uv + sin(theta) * vec2(-uv.y, uv.x);
    float t = TAU * fract(motion == 0.0 ? phase : time + phase);
    return scene(p, t);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
