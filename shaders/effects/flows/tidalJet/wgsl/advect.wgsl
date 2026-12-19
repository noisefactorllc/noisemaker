const nmExtendedColor: bool = false;

// Linear Display P3 to linear sRGB (D65).
fn nmP3Linear(c: vec3f) -> vec3f {
    return vec3f(dot(c.rg, vec2f(1.22493995, -0.224940095)),
                dot(c.rg, vec2f(-0.042056822, 1.04205693)),
                dot(c, vec3f(-0.019637657, -0.078635984, 1.09827363)));
}

// Keep the authored primaries through the optics, then return signed, encoded sRGB.
fn nmP3ToWorking(c: vec3f) -> vec3f {
    var m: vec3f = abs(c);
    var decoded: vec3f = sign(c) * select(pow((m + vec3f(0.055)) / 1.055, vec3f(2.4)), m / 12.92, m <= vec3f(0.04045));
    var rgb: vec3f = nmP3Linear(decoded);
    m = abs(rgb);
    return sign(rgb) * select(1.055 * pow(m, vec3f(1.0 / 2.4)) - vec3f(0.055), m * 12.92, m <= vec3f(0.0031308));
}

struct Uniforms {
    particleDepth: f32,
    particleAdvanced: i32,
    particleReset: i32,
    diffuseActive: f32,
    time: f32,
    frame: i32,
    deltaTime: f32,
    motion: f32,
    phase: f32,
    width: f32,
    swirl: f32,
    jitter: f32,
    life: f32,
    sourceMix: f32,
    inertia: f32,
    coupling: f32,
    shading: f32,
    glint: f32,
    resetState: i32,
    seed: i32,
    rotation: f32,
}
struct AgentOutputs {
    @location(0) xyz: vec4f,
    @location(1) vel: vec4f,
    @location(2) rgba: vec4f,
    @location(3) memory: vec4f,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var xyzTex: texture_2d<f32>;
@group(0) @binding(2) var velTex: texture_2d<f32>;
@group(0) @binding(3) var rgbaTex: texture_2d<f32>;
@group(0) @binding(4) var memoryTex: texture_2d<f32>;
@group(0) @binding(5) var diffuseTex: texture_2d<f32>;
@group(0) @binding(6) var velocityTex: texture_2d<f32>;
@group(0) @binding(7) var dyeTex: texture_2d<f32>;

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.283185307179586;
fn spin(v: vec2f, a: f32) -> vec2f { return v*cos(a)+vec2f(-v.y,v.x)*sin(a); }
fn eddy(d: vec3f, axis: vec3f, radius: f32) -> vec3f {
    var r: vec3f =d/max(0.001,radius);
    return 2.0*cross(axis,r)*exp(-dot(r,r));
}
fn permuteBits(h: u32) -> u32 {
    var a: u32 =(h^(h>>16u))*2246822519u;
    var b: u32 =(a^(a>>13u))*3266489917u;
    return b^(b>>16u);
}
fn unitHash(bits: u32) -> f32 {return f32(permuteBits(bits)>>8u)/16777216.0;}
fn textureColor(p: vec2f) -> vec4f {
    var size: vec2i =vec2i(textureDimensions(diffuseTex, 0));
    var px: vec2i =clamp(vec2i(p*vec2f(size)),vec2i(0),size-vec2i(1));
    return textureLoad(diffuseTex,px,0);
}
fn flowAt(p: vec2f, size: vec2f) -> vec2f {
    var q: vec2f = clamp(p - vec2f(0.5), vec2f(0.0), size - vec2f(1.0));
    var a: vec2i = vec2i(floor(q));
    var b: vec2i = min(a + vec2i(1), vec2i(size) - vec2i(1));
    var f: vec2f = fract(q);
    var first: vec2f = mix(textureLoad(velocityTex, a, 0).xy, textureLoad(velocityTex, vec2i(b.x, a.y), 0).xy, f.x);
    var last: vec2f = mix(textureLoad(velocityTex, vec2i(a.x, b.y), 0).xy, textureLoad(velocityTex, b, 0).xy, f.x);
    return mix(first, last, f.y);
}

// Reconstruct the collocated transport velocity nm_from the staggered faces.
// The implicit west and south faces have zero normal velocity.
fn previousInk(p: vec2f, size: vec2f) -> vec4f {
    var q: vec2f = clamp(p - vec2f(0.5), vec2f(0.0), size - vec2f(1.0));
    var a: vec2i = vec2i(floor(q));
    var b: vec2i = min(a + vec2i(1), vec2i(size) - vec2i(1));
    var f: vec2f = fract(q);
    var first: vec4f = mix(textureLoad(dyeTex, a, 0), textureLoad(dyeTex, vec2i(b.x, a.y), 0), f.x);
    var last: vec4f = mix(textureLoad(dyeTex, vec2i(a.x, b.y), 0), textureLoad(dyeTex, b, 0), f.x);
    return mix(first, last, f.y);
}


fn velocityAt(p: vec3f) -> vec3f {
    var size: vec2f =vec2f(vec2i(textureDimensions(velocityTex, 0)));
    var q: vec2f =(p.xy+vec2f(0.5))*size;
    var v: vec2f =vec2f(flowAt(q-vec2f(0.5,0.0),size).x,flowAt(q-vec2f(0.0,0.5),size).y);
    return vec3f(60.0*v*clamp(q,vec2f(0.0),vec2f(1.0))/size,0.0);
}
fn inkAt(p: vec3f) -> vec3f {
    var size: vec2f =vec2f(vec2i(textureDimensions(dyeTex, 0)));
    return previousInk((p.xy+vec2f(0.5))*size,size).rgb;
}
fn spawnSite(r: vec3f, t: f32) -> vec3f {
    var a: f32 =TAU*r.x;
    var h: f32 =r.y-0.5;
    var s: f32 =sign(r.z-0.5);
    var k: f32 =fract(2.0*r.z)-0.5;
    var w: f32 =(0.016+0.10*u.width);
    var x: f32 =s*(0.305+0.071*sin(t-0.73*s));
    var y: f32 =s*(0.086+0.109*sin(2.0*t+0.82*s));
    var ribbon: vec2f =spin(vec2f(-s*(0.395*r.x),h*w+0.091*sin(8.0*r.x+5.3*k+t)),0.12+0.39*sin(3.0*t-0.9*s));
    var pt: vec3f =vec3f(vec2f(x,y)+ribbon-vec2f(0.0,0.037),k*0.143+0.116*cos(a+4.9*h));return vec3f(spin(pt.xy,u.rotation * PI / 180.0),pt.z);
}
fn wind(p: vec3f, t: f32, key: f32) -> vec3f {
    var v: vec3f =velocityAt(p);
    var lift: f32 =0.085*sin(10.0*p.x+16.0*p.y+0.71*t+6.0*p.z);
    return vec3f(v.xy,lift*min(1.0,2.1*length(v.xy))-0.18*p.z);
}
// Each component is independent nm_of its own coordinate.
fn curlWaves(q: vec3f, t: f32) -> vec3f {
    var a: vec3f =sin(q.yzx*19.0+vec3f(1.8*t,t,-2.5*t))+cos(q.zxy*13.0+vec3f(t,-1.7*t,1.3*t));
    var b: vec3f =cos(q.yzx*49.0-vec3f(2.0*t))*sin(q.zxy*34.0+vec3f(t));
    return 0.53*a+0.44*b;
}
fn forceAt(p: vec3f, t: f32, key: f32) -> vec3f {
    var desired: vec3f =u.coupling*wind(p,t,key)+u.jitter*curlWaves(p,t);
    return (1.0+0.19*key)*desired;
}
fn inkRamp(h: f32) -> vec3f {
    return mix(mix(vec3f(0.10588, 0.14902, 0.45098),vec3f(0.09020, 0.64314, 0.84314),smoothstep(0.0,0.45,h)),
               mix(vec3f(0.96078, 0.53725, 0.31765),vec3f(1.00000, 0.99216, 0.88627),smoothstep(0.69,1.0,h)),smoothstep(0.43,0.71,h));
}

@fragment
fn main(@builtin(position) fragCoord: vec4f) -> AgentOutputs {
    let addr = vec2i(fragCoord.xy);

    var xyz: vec4f =textureLoad(xyzTex,addr,0);
    var vel: vec4f =textureLoad(velTex,addr,0);
    var rgba: vec4f =textureLoad(rgbaTex,addr,0);
    var prev: vec4f =textureLoad(memoryTex,addr,0);
    if (xyz.w<0.5){return AgentOutputs(xyz,vel,rgba,vec4f(0.0));}
    var newborn: bool =xyz.w>1.5;
    var clear: bool =u.particleReset!=0 || u.resetState!=0;
    // A negative age marks a temporary diffuse nm_override. Keep birth
    // pigment independent nm_of the map, including while u.motion is frozen.
    var frozen: bool =!clear && !newborn && u.motion<=0.0 && abs(prev.w)>0.0;
    if(frozen && u.diffuseActive>0.5){
        return AgentOutputs(xyz,vel,textureColor(xyz.xy),vec4f(prev.rgb,-abs(prev.w)));
    }
    if(frozen && prev.w>0.0){return AgentOutputs(xyz,vel,rgba,prev);}
    var slot: u32 =u32(addr.x+addr.y*vec2i(textureDimensions(xyzTex, 0)).x);
    var h: u32 =permuteBits(slot+u32((vel.w+0.5)*16777215.0));
    var r: vec3f =vec3f(unitHash(h+1u),unitHash(h+79u),unitHash(h+133u));
    var key: f32 =vel.w;
    // The host wraps u.time each loop, while u.frame counts simulation ticks.
    // Keep the fractional harmonics continuous across that boundary.
    var travelTime: f32 =u.time+floor(f32(u.frame)*u.deltaTime-u.time+0.5);
    var t: f32 =TAU*(travelTime+u.phase);
    t=TAU*(u.phase+0.137*f32(u.seed-1)+travelTime);
    var origin: vec3f =vec3f(0.5,0.5,0.0);
    var p: vec3f =xyz.xyz-origin;
    var oldV: vec3f =vel.xyz;
    var relativeAge: f32 =abs(prev.w);
    var birth: vec3f =prev.rgb;
    var zScale: f32 =max(0.001,u.particleDepth);
    if(newborn || clear || relativeAge<=0.0){
        var startAge: f32 =unitHash(h+217u);
        var nozzle: vec3f =spawnSite(r,t);
        nozzle.z*=u.particleDepth;
        if(u.particleAdvanced==0){p=mix(p,nozzle,u.sourceMix);}
        if(u.particleAdvanced==0){oldV=vec3f(0.0);}
        relativeAge=0.002;
        if(prev.w==0.0 || clear){relativeAge=0.075+0.79*startAge;}
        birth=rgba.rgb;
    }
    if(u.particleAdvanced!=0 && !frozen){p-=oldV/60.0;}
    var dt: f32 =u.motion/60.0;
    var q: vec3f =vec3f(p.xy,p.z/zScale);
    var arrived: vec3f =vec3f(oldV.xy,oldV.z/zScale);
    var start: vec3f =forceAt(q,t,key);
    var mid: vec3f =q+0.5*dt*mix(start,arrived,u.inertia);
    var targetV: vec3f =forceAt(mid,t+0.00523599*u.motion,key);
    var v: vec3f =mix(targetV,arrived,u.inertia);
    v*=1.35/max(1.35,length(v));
    v.z*=u.particleDepth;
    var stepVec: vec3f =dt*v;
    var moved: vec3f =p+stepVec;
    relativeAge+=dt/(u.life*(1.0+0.64*key));
    var box: f32 =max(abs(moved.x),max(abs(moved.y),abs(moved.z)/zScale));
    var alive: f32 =xyz.w;
    if(relativeAge>=1.0 || box>0.498){alive=0.0;}
    var speed: f32 =length(v);
    var energy: f32 =clamp(speed*1.6,0.0,1.0);
    var tintTime: f32 =t;
    var density: f32 =0.50+0.50*sin(8.0*moved.x-6.4*moved.y+6.1*moved.z+0.46*tintTime);
    var thermal: f32 =0.50+0.50*cos(6.8*q.y+3.1*q.z-2.9*q.x+0.52*tintTime);
    var dye: vec3f =inkAt(mid);
    var ray: vec3f =vec3f(-0.019,0.041,0.027);
    var shadow: vec3f =inkAt(mid+ray)+inkAt(mid+ray*2.5)+inkAt(mid+ray*4.7);
    var visibility: f32 =0.32+0.93*exp(-0.63*dot(shadow,vec3f(0.7,0.88,0.17)));
    var dyeMass: f32 =clamp(max(dye.x,dye.y)*1.52+0.43*dye.z,0.0,1.0);
    density=0.22*density+0.78*dyeMass;
    thermal=0.27*thermal+0.73*smoothstep(-0.27,0.27,dye.y-dye.x);
    var height: f32 =0.24+0.31*thermal+0.16*density+0.20*energy+0.168*key;
    var beam: f32 =clamp(0.52+0.52*moved.y-0.43*moved.x+0.36*moved.z,0.0,1.0);
    var crystal: f32 =pow(unitHash(h+381u),31.0);
    var tone: vec3f =inkRamp(clamp(height-0.085+0.22*crystal,0.0,1.0));
    if (nmExtendedColor) { tone = nmP3ToWorking(tone); }
    tone=mix(birth,tone,u.shading);

    // Grazing light is broken by two moving shafts. The velocity
    // direction controls the specular response along each streamline.
    var keyLight: vec3f =normalize(vec3f(-0.54+0.23*cos(t),0.78,0.39));
    var cosine: f32 =dot(v,keyLight)/max(0.001,speed);
    var glancing: f32 =pow(max(0.0,1.0-cosine*cosine),5.0);
    var windowX: f32 =4.6*q.x+2.7*q.y+1.8*q.z+0.19*sin(t);
    var band: f32 =cos(1.45*windowX+0.8*sin(6.0*q.z+t));
    var scatter: f32 =0.23+0.29*beam+0.14*energy+0.29*glancing+0.38*smoothstep(-0.69,0.77,band);
    scatter*=visibility;
    var color: vec3f =clamp(tone*scatter+u.glint*crystal*sqrt(max(tone,vec3f(0.0))),vec3f(0.0),vec3f(1.0));
    if (nmExtendedColor) { color = tone*scatter+u.glint*crystal*sqrt(max(tone,vec3f(0.0))); }
    var opacity: f32 =(1.0-smoothstep(0.926,1.0,relativeAge))*(1.0-smoothstep(0.449,0.498,box));
    opacity*=smoothstep(0.0,0.04,relativeAge)*clamp(0.32+0.39*density+0.32*energy+crystal,0.0,1.0);
    var pigment: vec4f =vec4f(color*opacity,opacity);
    if(frozen){return AgentOutputs(xyz,vel,pigment,vec4f(birth,relativeAge));}
    if(u.diffuseActive>0.5){
        pigment=textureColor(moved.xy+origin.xy);
        relativeAge=-relativeAge;
    }
    return AgentOutputs(vec4f(moved+origin,alive),vec4f(stepVec*60.0,vel.w),pigment,vec4f(birth,relativeAge));

}
