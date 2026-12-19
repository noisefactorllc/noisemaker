const nmExtendedColor: bool = false;

// Extend the highlight shoulder smoothly above diffuse white.
fn nmHighlight(light: vec3f) -> vec3f {
    var excess: vec3f = max(light - vec3f(1.0), vec3f(0.0));
    return sqrt(vec3f(1.0) + excess * (excess / (vec3f(1.0) + excess))) - vec3f(1.0);
}

@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> motion: f32;
@group(0) @binding(6) var<uniform> form: f32;
@group(0) @binding(7) var<uniform> spread: f32;
@group(0) @binding(8) var<uniform> detail: f32;
@group(0) @binding(9) var<uniform> lighting: f32;
@group(0) @binding(10) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(11) var<uniform> viewTanHalfFov: f32;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
fn rigChanged() -> bool {
    return any(viewMatrix[3].xyz != vec3f(0.0, 0.0, -5.0)) ||
        any(viewMatrix[0].xyz != vec3f(1.0, 0.0, 0.0)) ||
        any(viewMatrix[1].xyz != vec3f(0.0, 1.0, 0.0)) ||
        any(viewMatrix[2].xyz != vec3f(0.0, 0.0, 1.0)) ||
        viewTanHalfFov != 0.5773502691896258;
}

fn rigFov() -> f32 {
    return viewTanHalfFov / 0.5773502691896258;
}

fn rigOrigin(eye: vec3f, right: vec3f, up: vec3f, ahead: vec3f, focusDistance: f32) -> vec3f {
    let offset = -viewMatrix[3].xyz;
    let position = vec3f(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    let shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

fn rigDirection(ray: vec3f, right: vec3f, up: vec3f, ahead: vec3f) -> vec3f {
    let localRay = vec3f(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    let worldRay = vec3f(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}


const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

fn grainHash(tile: vec2i) -> f32 {
    var bits: u32 = u32(tile.x)*1597334677u + u32(tile.y)*3812015801u;
    bits = (bits ^ (bits >> 16u))*2246822519u;
    bits = (bits ^ (bits >> 13u))*3266489917u;
    return f32((bits ^ (bits >> 16u)) & 16777215u)/16777216.0;
}
fn gNoise(q: vec2f) -> f32 {
    var i: vec2f = floor(q);
    var u: vec2f = fract(q);
    var w: vec2f = u*u*(vec2f(3.0)-2.0*u);
    var a: f32 = mix(grainHash(vec2i(i)),grainHash(vec2i(i+vec2f(1.0,0.0))),w.x);
    var b: f32 = mix(grainHash(vec2i(i+vec2f(0.0,1.0))),grainHash(vec2i(i+vec2f(1.0))),w.x);
    return mix(a,b,w.y);
}
fn twistXY(q: vec2f, a: f32) -> vec2f {
    return q*cos(a)+vec2f(-q.y,q.x)*sin(a);
}
fn crest(d: f32, w: f32) -> f32 {
    var k: f32 = d/w;
    return exp(-k*k);
}
fn bead(d: f32, w: f32) -> f32 {
    var k: f32 = d/w;
    return sqrt(max(0.0,1.0-k*k));
}
fn groove(d: f32) -> f32 {
    return abs(fract(d+0.5)-0.5);
}
fn edgeCut(d: f32, w: f32) -> f32 {
    return smoothstep(-w,w,d);
}
fn capCenter(q: vec2f, w: f32) -> f32 { return bead(length(q),w); }
fn angleOf(q: vec2f) -> f32 { return atan2(q.y,q.x+0.000001); }
fn stitching(u: f32, d: f32, rate: f32) -> f32 {
    var p: vec2f = vec2f(2.31*groove(u*rate),d*rate*6.9);
    return bead(length(p),1.0);
}
fn oblong(q: vec2f, wh: vec2f, w: f32) -> f32 {
    var d: vec2f = abs(q)-wh;
    return length(max(vec2f(0.0),d))+min(0.0,max(d.x,d.y))-w;
}
fn mCell(q: vec2f) -> vec3f {
    var p: vec2f = fract(q);
    var nearest: f32 = 9.0;
    var nextD: f32 = 9.0;
    var marker: f32 = 0.0;
    for(var j: i32 =0;j<9;j++){
        var offset: vec2f = vec2f(f32(j%3),f32(j/3))-vec2f(1.0);
        var addr: vec2f = floor(q)+offset;
        var ra: f32 = grainHash(vec2i(addr));
        var d: vec2f = offset+vec2f(0.106)+0.788*vec2f(ra,grainHash(vec2i(addr+vec2f(11.0,8.0))))-p;
        var dd: f32 = dot(d,d);
        if(dd<nearest) {
            nextD=nearest;
            nearest=dd;
            marker=ra;
        } else {
            nextD=min(nextD,dd);
        }
    }
    return vec3f(sqrt(nearest),sqrt(nextD)-sqrt(nearest),marker);
}
fn skin(elevation: f32, dye: f32, accent: f32) -> vec3f {
    return clamp(vec3f(elevation,dye,accent),vec3f(0.0),vec3f(1.0));
}

fn substrate(q: vec2f) -> vec3f {
    var p: vec2f = twistXY(q,0.51);
    var layer: f32 = 24.0*p.y + 3.16*sin(13.0*p.x+8.0*p.y)+11.0*gNoise(p*6.6);
    var sheet: f32 = 0.5+0.5*cos(layer+0.73*gNoise(p*47.0));
    var scaleLine: f32 = crest(groove(0.97*layer+0.53*gNoise(p*33.0)),0.124);
    var crystal: f32 = gNoise(q*167.0);
    return vec3f(0.14*scaleLine+0.21*sheet+0.103*crystal,sheet,scaleLine);
}
fn profile(q: vec2f, t: f32) -> vec3f {
    var x: f32 = q.x;
    var y: f32 = q.y;
    var arrival: f32 = 12.1*length(q-vec2f(-0.24,-0.67));
    var localPhase: f32 = t - arrival;
    var u: f32 = motion * sin(localPhase);
    var v: f32 = motion * cos(2.0 * t - 0.61 * arrival + 0.35);
    var d: vec2f = q-vec2f(-0.24,-0.67);
    var a: f32 = angleOf(d);
    var r: f32 = length(d)+0.023*cos(22.0*a+u)+0.013*sin(39.0*a+v);
    var l: f32 = groove(4.3*r);
    var fan: f32 = 0.5+0.5*cos(52.0*a+r);
    return skin(0.27+0.34*fract(4.3*r)+0.16*bead(l,0.084)+0.074*fan,fan,crest(l,0.045));
}
fn probe(q: vec2f, t: f32) -> vec3f {
    var baseLayer: vec3f = profile(q,t);

    var coord: vec2f = q*vec2f(6.8,6.95)+vec2f(0.07*sin(5.0*q.y),0.16*motion*cos(t+3.1*q.x));
    var cell: vec2f = floor(coord);
    var ra: f32 = grainHash(vec2i(cell));
    var local: vec2f = fract(coord)-vec2f(0.5)-0.29*(vec2f(ra,grainHash(vec2i(cell+vec2f(1.0))))-vec2f(0.5));
    var radius: f32 = (0.042+0.226*ra*ra)*(1.0 - 0.43 * motion * (1.0 + sin(t + TAU * ra - 0.81 * cell.x)))*0.71000;
    var rain: f32 = bead(length(local),radius)*smoothstep(0.29,0.54,ra);
    return vec3f(baseLayer.x+0.53*radius*rain,baseLayer.y,baseLayer.z+1.75*rain);
}
// Continue the perspective divide smoothly through grazing angles.
fn sheetFront(z: f32, edge: f32) -> f32 {
    if (z >= edge) { return z; }
    return 0.5 * edge * (1.0 + 1.0 / (3.0 - 2.0 * z / edge));
}

fn sheetRay(ray: vec3f, eye: vec3f) -> vec3f {
    // Extend along the authored optical axis to keep the same film coordinates.
    var axial: f32 = -ray.z / eye.z;
    if (axial >= 0.2) { return ray; }
    return ray - eye * (sheetFront(axial, 0.2) - axial);
}

struct SheetView { eye: vec3f, ray: vec3f, ahead: vec3f }

fn sheetView(eye: vec3f, ray: vec3f, up: vec3f, distanceToSheet: f32) -> SheetView {
    // The effect's own rotation has already been applied to the film.
    var roll: f32 = rotation * PI / 180.0;
    var cameraRight: vec3f = vec3f(cos(roll), sin(roll) * up.yz);
    var cameraUp: vec3f = vec3f(-sin(roll), cos(roll) * up.yz);
    var ahead: vec3f = -eye / distanceToSheet;
    var movedEye: vec3f = rigOrigin(eye, cameraRight, cameraUp, ahead, distanceToSheet);
    movedEye.z = sheetFront(movedEye.z, 0.5 * eye.z);
    var filmRay: vec3f = (ray + eye) * rigFov() - eye;
    var movedRay: vec3f = sheetRay(rigDirection(filmRay, cameraRight, cameraUp, ahead), eye);
    var forward: vec3f = rigDirection(ahead, cameraRight, cameraUp, ahead);
    return SheetView(movedEye, movedRay, forward);
}

fn scene(p: vec2f, t: f32) -> vec4f {
    var wind: vec2f = motion * vec2f(0.28 * cos(2.0 * t - 0.57), 0.41 * sin(t));
    var lens: f32 = (0.69 + 0.62*spread)/sheetFront(1.0-0.14800*p.y, 0.2);
    var heading: f32 = -0.33161;
    var plane: vec2f = twistXY(p*lens,heading);
    var thickness: f32 = 0.14200*(0.43+1.11*form);
    var slant: vec2f = twistXY(vec2f(0.19,-0.381),heading);
    var focusShift: f32 = 0.0;
    if (rigChanged()) {
        // Calibrate the tilted sheet to its authored projection p / (1 - tilt * p.y).
        var span: f32 = 0.69 + 0.62 * spread;
        var tiltRatio: f32 = 1.88 * 0.14800;
        var cs: f32 = 1.0 / sqrt(1.0 + tiltRatio * tiltRatio);
        var sn: f32 = tiltRatio * cs;
        var distanceToSheet: f32 = span * 1.88 * cs;
        var eye: vec3f = distanceToSheet * vec3f(0.0, -sn, cs);
        var up: vec3f = vec3f(0.0, cs, sn);
        var ray: vec3f = span * (vec3f(p.x, 0.0, 0.0) + up * (cs * p.y)) - eye;
        var camera: SheetView = sheetView(eye, ray, up, distanceToSheet);
        var along: f32 = camera.eye.z / -camera.ray.z;
        var hit: vec2f = camera.eye.xy + along * camera.ray.xy;
        plane = twistXY(hit, heading);

        // Keep the painted relief bias and add the incidence change at the same hit.
        var oldSlope: vec2f = (eye.xy - hit) / eye.z;
        var newSlope: vec2f = camera.ray.xy / camera.ray.z;
        slant += twistXY(newSlope - oldSlope, heading);
        lens = span * rigFov() * along;

        // The objective consumes a private, normalized focus channel.
        var offsetY: f32 = 0.14800 * p.y;
        var reference: f32 = distanceToSheet * (1.0 + offsetY / sheetFront(1.0 - offsetY, 0.2));
        focusShift = (along * dot(camera.ray, camera.ahead) - reference) / span;
    }
    var travel: vec2f = slant*thickness;
    var ceilingH: f32 = 1.15;
    var floorH: f32 = 0.0;
    // Find the first height crossing nm_from above, then refine inside it.
    for(var ix: i32 =0;ix<10;ix++) {
        var testH: f32 = 1.15-0.115*f32(ix+1);
        var surfaceH: f32 = probe(plane+travel*(testH-0.5),t).x;
        if(surfaceH>=testH) {
            floorH=testH;
            break;
        }
        ceilingH=testH;
    }
    for(var iz: i32 =0;iz<4;iz++) {
        var checkH: f32 = 0.5*(ceilingH+floorH);
        if(probe(plane+travel*(checkH-0.5),t).x>=checkH) {
            floorH=checkH;
        } else {
            ceilingH=checkH;
        }
    }
    var q: vec2f = plane+travel*(0.5*(ceilingH+floorH)-0.5);
    var sampleAt: vec3f = probe(q,t);
    var h: f32 = sampleAt.x;
    var matte: f32 = sampleAt.y;
    var mark: f32 = min(1.0,sampleAt.z);
    var droplet: f32 = smoothstep(0.01,0.59,sampleAt.z-profile(q,t).z);
    var e: f32 = max(0.00076,0.78*lens/(fullResolution.y*zoom));
    var dx: vec2f = vec2f(e,0.0);
    var dy: vec2f = vec2f(0.0,e);
    var x1: f32 = probe(q-dx,t).x;
    var x2: f32 = probe(q+dx,t).x;
    var y1: f32 = probe(q-dy,t).x;
    var y2: f32 = probe(q+dy,t).x;
    var gradient: vec2f = 0.5*thickness*vec2f(x2-x1,y2-y1);
    var wear: f32 = clamp((4.0*h-x1-x2-y1-y2)*0.75,0.0,1.0);
    var grainCoord: vec2f = twistXY(q,-0.70300)*0.74000;
    var grain: vec3f = substrate(grainCoord);
    var tooth: vec2f = vec2f(substrate(grainCoord+twistXY(dx,-0.70300)).x-grain.x,substrate(grainCoord+twistXY(dy,-0.70300)).x-grain.x);
    var slope: vec2f = (gradient+(1.0-droplet)*tooth*(0.00054+0.0035*detail))/e;
    var normalV: vec3f = normalize(vec3f(-slope,1.0));
    var eyeDir: vec3f = normalize(vec3f(slant,1.0));
    var lamp: vec2f = twistXY(vec2f(-0.78,0.59),heading+0.26661)+0.54*wind;
    var keyDir: vec3f = normalize(vec3f(lamp,0.56+0.19*wind.y));
    var sideDir: vec3f = normalize(vec3f(-keyDir.y,keyDir.x,0.0));
    var fillDir: vec3f = normalize(vec3f(-keyDir.xy,0.34));
    var halfV: vec3f = normalize(keyDir+eyeDir);
    var nv: f32 = clamp(dot(normalV,eyeDir),0.0,1.0);
    var nl: f32 = clamp(dot(normalV,keyDir),0.0,1.0);
    var nh: f32 = clamp(dot(normalV,halfV),0.0,1.0);
    var horizon: f32 = 0.0;
    var cavity: f32 = 0.0;
    var reach: f32 = 0.009;
    for(var im: i32 =0;im<5;im++){
        var occluder: f32 = probe(q+reach*keyDir.xy,t).x;
        var offsetH: f32 = thickness*(occluder-h)/reach;
        horizon=max(horizon,offsetH-keyDir.z);
        cavity+=max(0.0,occluder-h);
        reach*=2.081;
    }
    var occlusion: f32 = clamp(0.53+0.63*h-0.29*cavity,0.13,1.0);
    var visibility: f32 = 1.0-0.91*smoothstep(-0.03,0.336,horizon);
    var lightTone: vec3f = vec3f(0.24460, 0.76744, 0.66526);
    var trimTone: vec3f = vec3f(1.00000, 0.82796, 0.54737);
    var pigment: f32 = clamp(0.027+0.49*matte+0.32*h+0.22*grain.y+0.12*wear,0.0,1.0);
    var albedo: vec3f = mix(vec3f(0.00701, 0.02131, 0.09172),lightTone,pigment*pigment);
    albedo = mix(albedo,trimTone,0.87*mark*(1.0-droplet));
    var liquid: f32 = clamp(0.71000*(0.22+0.5*grain.y+0.41*(1.0-h))+droplet,0.0,1.0);
    var rough: f32 = clamp(0.24500+0.19*(grain.x-0.23)-0.26*liquid-0.072*mark,0.098,0.86);
    var fresnel: f32 = pow(1.0-nv,4.0);
    var spec: f32 = pow(nh,3.7/(rough*rough));
    var reflection: vec3f = reflect(-eyeDir,normalV);
    var windowLight: f32 = crest(dot(reflection,sideDir)-0.11*wind.x,0.029+0.53*rough)*smoothstep(-0.04,0.64,dot(reflection,keyDir));
    var rim: f32 = pow(max(0.0,dot(reflection,fillDir)),13.0);
    var reflectance: vec3f = mix(vec3f(0.079+0.24*fresnel+0.063*liquid),albedo,0.29000);
    var shine: vec3f = reflectance*(3.32*spec+1.38*windowLight*(1.0-rough));

    var prism: f32 = 1.9*(1.0-nv)+0.61*grain.y+0.19*matte+0.11*grain.z+0.12*nl;
    var film: vec3f = vec3f(0.72)+0.28*cos(TAU*(vec3f(prism)+vec3f(0.12,0.42,0.71)));
    albedo *= 1.32*film;
    shine += film*0.59*pow(nh,21.0)*(0.41+grain.y);
    albedo *= 1.0-0.32*liquid;
    shine += liquid*vec3f(0.953,0.977,1.0)*(0.29*windowLight+0.45*rim+0.41*spec);
    var bounce: f32 = max(0.0,dot(normalV,fillDir));
    var fill: vec3f = albedo*(0.113+0.29*bounce)*vec3f(0.77,0.88,1.2);
    var keyLight: vec3f = visibility*vec3f(1.0,0.934,0.824)*(albedo*nl*1.09470+shine);
    var edgeLight: vec3f = vec3f(0.53,0.73,1.0)*rim*(0.049+0.26*fresnel+0.12180);
    var lit: vec3f = occlusion*(fill+(0.26+1.46*lighting)*(keyLight+edgeLight));
    var color: vec3f = sqrt(max(vec3f(0.0),vec3f(1.0)-exp(-1.56*lit)));
    var zDepth: f32 = clamp(0.574 + 0.25600*p.y+0.041*p.x-1.16*h*thickness + focusShift,0.0,1.0);
    if (nmExtendedColor) { return vec4f(color + nmHighlight(1.56 * lit), zDepth); }
    return vec4f(color,zDepth);
}

fn renderAt(coord: vec2f) -> vec4f {
    let uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    let theta = rotation * PI / 180.0;
    let p = cos(theta) * uv + sin(theta) * vec2f(-uv.y, uv.x);
    let t = TAU * fract(select(time + phase, phase, motion == 0.0));
    return scene(p, t);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
