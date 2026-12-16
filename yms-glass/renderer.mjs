/* Liquid Glass UI optics (MIT), Bilal Abdullah Gürşen; see LICENSE.
 * Port of the rounded SDF and RGB-split bend in engine.ts @ eb79ea775ff7f099145a2731c4468dc756337fbf.
 * This is not the full upstream library. Texture is restricted to one control's synthetic labels. */
const vert=`#version 300 es
void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(p*2.-1.,0.,1.);}`;
const frag=`#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uSize;
uniform vec4 uLens;
uniform float uRadius,uScale;
out vec4 color;
vec2 toUv(vec2 p){return p/uSize;}
vec3 backdrop(vec2 uv,float lod){return textureLod(uTex,clamp(uv,vec2(0.),vec2(1.)),lod).rgb;}
vec3 bent(vec2 p, vec2 bend, float split, float lod) {
  return vec3(
    backdrop(toUv(p + bend * (1.0 + split)), lod).r,
    backdrop(toUv(p + bend), lod).g,
    backdrop(toUv(p + bend * (1.0 - split)), lod).b);
}
float roundRect(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

void main(){
  vec2 p=vec2(gl_FragCoord.x,uSize.y-gl_FragCoord.y);
  vec2 q=p-uLens.xy; float d=roundRect(q,uLens.zw,uRadius);
  if(d>1.)discard;
  vec2 way=normalize(vec2(roundRect(q+vec2(.75,0.),uLens.zw,uRadius)-d,
      roundRect(q+vec2(0.,.75),uLens.zw,uRadius)-d)+1e-6);
  float x=clamp(-d/(8.*uScale),0.,1.);
  float pull=6.*uScale*(1.-sqrt((2.-x)*x));
  vec3 rgb=bent(uLens.xy+q/1.025,-way*pull,.10,0.);
  float rim=(1.-smoothstep(0.,2.*uScale,abs(d)))*(.09+.13*max(0.,-way.y));
  color=vec4(mix(rgb,vec3(1.),rim),1.-smoothstep(0.,1.,d));
}`;
let canvas,gl,program,texture,paint,uniforms,active;
function init(){
  if(program)return !gl.isContextLost();
  canvas=document.createElement('canvas');
  canvas.setAttribute('aria-hidden','true');
  canvas.setAttribute('data-yms-liquid-surface','');
  Object.assign(canvas.style,{position:'absolute',inset:'0',width:'100%',height:'100%',pointerEvents:'none',zIndex:'3',borderRadius:'inherit'});
  gl=canvas.getContext('webgl2',{alpha:true,antialias:false,premultipliedAlpha:false});
  if(!gl)return false;
  const compile=(type,source)=>{const shader=gl.createShader(type);gl.shaderSource(shader,source);gl.compileShader(shader);
    if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS)){gl.deleteShader(shader);return null;}return shader;};
  const v=compile(gl.VERTEX_SHADER,vert),f=compile(gl.FRAGMENT_SHADER,frag);
  if(!v||!f)return false;
  const p=gl.createProgram();gl.attachShader(p,v);gl.attachShader(p,f);gl.linkProgram(p);gl.deleteShader(v);gl.deleteShader(f);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)){gl.deleteProgram(p);return false;}
  texture=gl.createTexture();paint=document.createElement('canvas');
  uniforms=Object.fromEntries(['uSize','uLens','uRadius','uScale'].map(k=>[k,gl.getUniformLocation(p,k)]));program=p;
  canvas.addEventListener('webglcontextlost',()=>active?.());
  return true;
}
export function playYmsLens({group,from,to,parts,width,height,track,radius,done}){
  if(!init())return;
  active?.();
  const scale=Math.min(devicePixelRatio||1,2);
  const w=Math.ceil(width*scale),h=Math.ceil(height*scale);
  if(w>1040||h>192)return;
  canvas.width=paint.width=w;canvas.height=paint.height=h;
  const ctx=paint.getContext('2d');if(!ctx)return;
  ctx.scale(scale,scale);ctx.fillStyle=track;ctx.fillRect(0,0,width,height);
  ctx.textAlign='center';ctx.textBaseline='middle';
  for(const p of parts){ctx.font=p.font;ctx.fillStyle=p.color;ctx.fillText(p.label,p.x+p.width/2,p.y+p.height/2,p.width);}
  gl.useProgram(program);gl.bindTexture(gl.TEXTURE_2D,texture);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,paint);
  gl.viewport(0,0,w,h);gl.uniform2f(uniforms.uSize,w,h);gl.uniform1f(uniforms.uScale,scale);
  let raf=0,stopped=false;
  const stop=()=>{if(stopped)return;stopped=true;cancelAnimationFrame(raf);canvas.remove();if(active===stop)active=null;done();};
  const a=parts[from],b=parts[to],start=performance.now();
  const draw=time=>{
    if(time-start>=250||!group.isConnected||document.hidden||gl.isContextLost()){stop();return;}
    const progress=1-Math.pow(1-Math.max(0,(time-start)/250),3);
    const m=k=>(a[k]+(b[k]-a[k])*progress)*scale;
    gl.uniform4f(uniforms.uLens,m('x')+m('width')/2,m('y')+m('height')/2,m('width')/2,m('height')/2);
    gl.uniform1f(uniforms.uRadius,Math.min(radius*scale,m('height')/2,m('width')/2));
    gl.drawArrays(gl.TRIANGLES,0,3);raf=requestAnimationFrame(draw);
  };
  // Do not insert into the segmented group: its update code counts direct children.
  const holder=group.parentElement;
  if(!holder)return;
  const rect=group.getBoundingClientRect(),parent=holder.getBoundingClientRect();
  if(getComputedStyle(holder).position==='static')return;
  const factor=rect.width/group.offsetWidth;
  Object.assign(canvas.style,{left:(rect.left-parent.left)/factor+'px',top:(rect.top-parent.top)/factor+'px',width:group.offsetWidth+'px',height:group.offsetHeight+'px'});
  holder.append(canvas);active=stop;draw(start);return stop;
}
