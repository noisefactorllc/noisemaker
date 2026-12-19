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

fn spawnSite(r: vec3f, t: f32) -> vec3f {
    var y: f32 = (floor(13.0*r.y)+fract(r.y*13.0)*(0.078+0.28*u.width))/13.0-0.5;
    var x: f32 = 0.964*(r.x-0.5);
    var spine: f32 = 0.136*sin(11.0*y+5.0*x+t);
    var c: vec2f = vec2f(x+0.047*sin(9.0*y+t),0.594*y+0.038*sin(7.0*x+5.0*spine+t));
    var d: vec2f = (fract(c/vec2f(0.327,0.212)+vec2f(0.5))-vec2f(0.5))*vec2f(0.327,0.212);
    var bend: vec2f = d*(max(1.0,0.059/max(0.0001,length(d)))-1.0);
    return vec3f(vec2f(x,0.594*y)+bend,spine+0.097*(r.z-0.5));
}
fn wind(p: vec3f, t: f32, key: f32) -> vec3f {
    var c: vec2f = p.xy+vec2f(0.047*sin(9.0*p.y+t),0.038*sin(7.0*p.x+5.0*p.z+t));
    var d: vec2f = (fract(c/vec2f(0.327,0.212)+vec2f(0.5))-vec2f(0.5))*vec2f(0.327,0.212);
    var n: vec2f = d/max(0.0001,length(d));
    var boundary: f32 = 1.0-smoothstep(0.036,0.081,length(d));
    var v: vec2f = vec2f(0.306+key*0.117,0.022)-boundary*n*(min(0.0,0.38*n.x)-0.126);
    return vec3f(v,u.swirl*0.186*sin(25.0*p.y+15.0*p.x+t));
}
// Each component is independent nm_of its own coordinate.
fn curlWaves(q: vec3f, t: f32) -> vec3f {
    var a: vec3f =sin(q.yzx*19.0+vec3f(1.8*t,t,-2.5*t))+cos(q.zxy*13.0+vec3f(t,-1.7*t,1.3*t));
    var b: vec3f =cos(q.yzx*49.0-vec3f(2.0*t))*sin(q.zxy*34.0+vec3f(t));
    return 0.53*a+0.44*b;
}
fn forceAt(p: vec3f, t: f32, key: f32) -> vec3f {
    let front = 2.0*t - (12.3*abs(p.x)-9.3*p.y+4.4*p.z);
    let surge = cos(front)*cos(4.3*p.x-2.1*p.y+t);
    var desired: vec3f = u.coupling*((1.0+0.48*surge)*wind(p,t,key) + surge*vec3f(-0.31*p.x,0.04,0.058))
        + u.jitter*curlWaves(p,t);
    return (1.0+0.19*key)*desired;
}
fn inkRamp(h: f32) -> vec3f {
    return mix(mix(vec3f(0.15294, 0.18039, 0.67843),vec3f(0.01961, 0.35686, 0.73333),smoothstep(0.0,0.45,h)),
               mix(vec3f(0.25098, 0.95686, 0.63137),vec3f(1.00000, 0.54118, 0.80784),smoothstep(0.69,1.0,h)),smoothstep(0.43,0.71,h));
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
    var clear: bool =u.particleReset!=0;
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
