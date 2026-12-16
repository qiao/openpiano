import {
  AdditiveBlending,
  type CanvasTexture,
  HalfFloatType,
  LinearFilter,
  Mesh,
  NoBlending,
  NormalBlending,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  UnsignedByteType,
  Vector2,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three'

/** The lens and the air for one camera angle. */
export interface Optics {
  /** Blur radius, in pixels of a 1920 pixel frame, at twice the focus distance. */
  blur: number
  /** Start of the light beam in the frame, from 0 to 1. It can be outside the frame. */
  sun: [number, number]
  /** A point in the frame on the centre line of the beam. */
  aim: [number, number]
  /** Brightness of the beam and of the dust in it. Use 0 for clear air. */
  haze: number
}

/** The values that change from one frame to the next. */
export interface Exposure {
  /** Distance to the sharp plane in millimetres. */
  focus: number
  /** Zoom on the frame centre. Use 1 for the full frame. */
  scale: number
  /** Score time in seconds. It moves the dust. */
  time: number
  /** Share of this exposure in the frame, from 0 to 1. */
  weight: number
}

export interface Lens {
  setRoll(overlay: CanvasTexture | null): void
  setOptics(optics: Optics): void
  size(width: number, height: number): void
  /** Develop the film buffer and draw it on the canvas. */
  draw(film: WebGLRenderTarget, exposure: Exposure, first: boolean): void
  dispose(): void
}

const vertexShader = /* glsl */ `
varying vec2 v;
void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}
`

// Blur each point by its distance from the sharp plane. Bright points keep
// their energy, so a highlight outside the plane becomes a disc.
const focusShader = /* glsl */ `
varying vec2 v;
uniform sampler2D uColor, uDepth;
uniform float uFocus, uBlur, uScale, uSeed;
float lengthAt(vec2 q){
  float z=texture2D(uDepth,q).r;
  return 60000./(6000.-z*5990.);
}
float amount(float z){
  float ratio=1.-uFocus/z;
  return min(14.,abs(ratio)*uBlur);
}
float dither(vec2 p){
  return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));
}
void main(){
  vec2 p=(v-.5)/uScale+.5;
  vec2 px=vec2(1./1920.,1./1080.);
  float z=lengthAt(p);
  float radius=amount(z);
  vec3 color=texture2D(uColor,p).rgb;
  if(radius>.12){
    vec3 sum=color*color*1.2;
    float divisor=1.2;
    float phase=dither(gl_FragCoord.xy+uSeed*7.)*6.283185;
    #ifdef MOBILE
    int taps=radius<2.4?8:14;
    const int maxTaps=14;
    #else
    int taps=radius<2.4?16:28;
    const int maxTaps=28;
    #endif
    float invTaps=1./float(taps);
    for(int i=0;i<maxTaps;i++){
      if(i>=taps)break;
      float r=sqrt((float(i)+.5)*invTaps);
      float a=float(i)*2.3999632+phase;
      vec2 q=p+px*vec2(cos(a),sin(a))*r*(radius+.5);
      float dz=lengthAt(q);
      vec3 c=texture2D(uColor,q).rgb;
      // A sharp object in front must not spread over the soft area behind it.
      float weight=1.-.93*smoothstep(6.,76.,z-dz)*smoothstep(1.,4.,radius-amount(dz));
      weight*=1.+1.5*smoothstep(.7,1.,max(c.r,max(c.g,c.b)));
      sum+=weight*c*c;
      divisor+=weight;
    }
    color=mix(color,sqrt(sum/divisor),smoothstep(.12,1.42,radius));
  }
  // Keep the distance for the air and the dust. The reciprocal is exact near the lens.
  gl_FragColor=vec4(color,clamp(400./z,0.,1.));
}
`

// Each step halves the image with a wide filter that does not flicker.
const shrinkShader = /* glsl */ `
varying vec2 v;
uniform sampler2D uColor;
uniform vec2 uTexel;
uniform bool uFirst;
vec3 bright(vec2 q){
  vec3 c=texture2D(uColor,q).rgb;
  if(!uFirst)return c;
  // Only a reflection of a lamp in metal, lacquer or ivory starts a glow.
  c*=c;
  float peak=max(c.r,max(c.g,c.b));
  return c*smoothstep(.5,.95,peak)*(1.+1.5*smoothstep(.8,1.,peak));
}
void main(){
  vec2 t=uTexel;
  vec3 a=bright(v+t*vec2(-2.,-2.)),b=bright(v+t*vec2(0.,-2.)),c=bright(v+t*vec2(2.,-2.));
  vec3 d=bright(v+t*vec2(-2.,0.)),e=bright(v),f=bright(v+t*vec2(2.,0.));
  vec3 g=bright(v+t*vec2(-2.,2.)),h=bright(v+t*vec2(0.,2.)),i=bright(v+t*vec2(2.,2.));
  vec3 j=bright(v+t*vec2(-1.,-1.)),k=bright(v+t*vec2(1.,-1.));
  vec3 l=bright(v+t*vec2(-1.,1.)),m=bright(v+t*vec2(1.,1.));
  vec3 sum=e*.125+(a+c+g+i)*.03125+(b+d+f+h)*.0625+(j+k+l+m)*.125;
  gl_FragColor=vec4(sum,1.);
}
`

const growShader = /* glsl */ `
varying vec2 v;
uniform sampler2D uColor;
uniform vec2 uTexel;
uniform float uGain;
void main(){
  vec2 t=uTexel;
  vec3 sum=texture2D(uColor,v).rgb*4.;
  sum+=(texture2D(uColor,v+t*vec2(-1.,0.)).rgb+texture2D(uColor,v+t*vec2(1.,0.)).rgb
    +texture2D(uColor,v+t*vec2(0.,-1.)).rgb+texture2D(uColor,v+t*vec2(0.,1.)).rgb)*2.;
  sum+=texture2D(uColor,v+t*vec2(-1.,-1.)).rgb+texture2D(uColor,v+t*vec2(1.,-1.)).rgb
    +texture2D(uColor,v+t*vec2(-1.,1.)).rgb+texture2D(uColor,v+t*vec2(1.,1.)).rgb;
  gl_FragColor=vec4(sum*uGain/16.,1.);
}
`

// Add the glow, the lit air and the dust, then grade the frame as film.
const printShader = /* glsl */ `
varying vec2 v;
uniform sampler2D uColor, uGlow, uRoll;
uniform bool uShowRoll;
uniform vec2 uSun, uAim;
uniform float uHaze, uFocus, uBlur, uTime, uSeed, uWeight;
float random(vec2 p){
  vec3 t=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
  t+=dot(t,t.yzx+33.33);
  return fract((t.x+t.y)*t.z);
}
vec4 random4(vec2 p){
  vec4 t=fract(vec4(p.xyxy)*vec4(.1031,.1030,.0973,.1099));
  t+=dot(t,t.wzxy+33.33);
  return fract((t.xxyz+t.yzzw)*t.zywx);
}
float wave(float x){
  float i=floor(x),f=fract(x);
  f=f*f*(3.-2.*f);
  return mix(random(vec2(i,7.3)),random(vec2(i+1.,7.3)),f);
}
// The light that the air returns at one point of the frame.
float beam(vec2 p){
  const vec2 shape=vec2(16./9.,1.);
  vec2 rel=(p-uSun)*shape;
  vec2 axis=normalize((uAim-uSun)*shape);
  float along=dot(rel,axis);
  float across=dot(rel,vec2(-axis.y,axis.x));
  float reach=length((uAim-uSun)*shape);
  float angle=across/max(along,.001);
  float core=exp(-pow(angle/.12,2.));
  float skirt=exp(-pow(angle/.3,2.));
  // The density of the dust changes slowly across the beam.
  float drift=.82+.2*wave(angle*9.+uTime*.011)+.12*wave(angle*27.-uTime*.017);
  float fade=smoothstep(0.,reach*.35,along)*(1.-smoothstep(reach*.6,reach*1.4,along));
  return (core*drift+.3*skirt)*fade;
}
// Dust floats in sheets at different distances from the lens.
float dust(vec2 p,float z,float light){
  float sum=0.;
  #ifdef MOBILE
  const int dustLayers=2;
  #else
  const int dustLayers=3;
  #endif
  for(int layer=0;layer<dustLayers;layer++){
    float n=float(layer);
    float depth=560.+n*520.;
    float cells=17.+n*9.;
    vec2 flow=vec2(.013+.006*n,.021-.004*n)*uTime;
    vec2 grid=(p*vec2(16./9.,1.)+flow)*cells+n*19.7;
    vec2 cell=floor(grid);
    vec4 h=random4(cell+n*31.);
    vec2 centre=.5+.3*(h.xy-.5)
      +.16*vec2(sin(uTime*(.21+.3*h.z)+h.w*6.28),cos(uTime*(.17+.26*h.w)+h.z*6.28));
    // A mote outside the sharp plane is a larger and weaker disc.
    float soft=abs(1.-uFocus/depth)*uBlur;
    float radius=min(.19,(.9+soft)*cells/1080.);
    float d=length(fract(grid)-centre);
    float mote=smoothstep(radius,radius*.55,d)/(1.+soft*soft*.55);
    float glint=.45+.55*sin(uTime*(1.3+2.4*h.z)+h.w*40.);
    mote*=step(.52,h.w)*pow(h.z,3.)*glint;
    sum+=mote*step(depth,z);
  }
  return sum*light;
}
void main(){
  vec4 film=texture2D(uColor,v);
  float z=400./max(film.a,.0667);
  vec3 lin=film.rgb*film.rgb;
  // The print glows around its brightest areas, more in red than in blue.
  vec3 glow=texture2D(uGlow,v).rgb;
  lin+=glow*vec3(.05,.046,.04);
  float air=beam(v)*uHaze;
  float far=smoothstep(650.,2300.,z);
  vec3 amber=vec3(1.,.82,.62);
  lin+=amber*air*(.004+.04*far);
  lin+=amber*dust(v,z,.02+air)*uHaze*.4;
  // A weak veil near the lamp lifts the darkest corner.
  vec2 lamp=(v-uSun)*vec2(16./9.,1.);
  lin+=amber*uHaze*.004*far*exp(-dot(lamp,lamp)*.55);
  vec3 color=sqrt(lin);
  // Roll the highlights off without a hard clip.
  color=mix(color,1.-exp(-(color-.74)*3.3)*.26,step(.74,color));
  float lum=dot(color,vec3(.23,.69,.08));
  // The print keeps the tones of the plates. Only the shadows become a little cooler.
  color*=mix(vec3(.985,.997,1.025),vec3(1.),smoothstep(.02,.4,lum));
  vec2 r=(v-.5)*vec2(1.1,.98);
  color*=1.-.34*dot(r,r);
  lum=dot(color,vec3(.23,.69,.08));
  color+=vec3(.004,.008,.011)*exp(-lum*6.);
  float grain=random(gl_FragCoord.xy+uSeed)-.5;
  color+=grain*(.010+.022*min(1.,sqrt(lum)*1.6));
  if(uShowRoll){
    vec4 overlay=texture2D(uRoll,v);
    color=mix(color,overlay.rgb,overlay.a);
  }
  gl_FragColor=vec4(color,uWeight);
}
`

export function createLens(renderer: WebGLRenderer, mobile = false): Lens {
  // Soft gradients in the dark band after a blur at eight bits per channel.
  const type =
    renderer.extensions.has('EXT_color_buffer_float') ||
    renderer.extensions.has('EXT_color_buffer_half_float')
      ? HalfFloatType
      : UnsignedByteType
  const buffer = () =>
    new WebGLRenderTarget(16, 9, {
      type,
      depthBuffer: false,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
    })
  const sharp = buffer()
  const steps = Array.from({ length: mobile ? 4 : 6 }, buffer)
  const defines = mobile ? { MOBILE: 1 } : undefined
  const pass = (
    fragmentShader: string,
    uniforms: ShaderMaterial['uniforms'],
    shaderDefines?: Record<string, number>,
  ) =>
    new ShaderMaterial({
      uniforms,
      defines: shaderDefines,
      vertexShader,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
      blending: NoBlending,
    })
  const focus = pass(
    focusShader,
    {
      uColor: { value: null },
      uDepth: { value: null },
      uFocus: { value: 900 },
      uBlur: { value: 8 },
      uScale: { value: 1 },
      uSeed: { value: 0 },
    },
    defines,
  )
  const shrink = pass(shrinkShader, {
    uColor: { value: null },
    uTexel: { value: new Vector2() },
    uFirst: { value: false },
  })
  const grow = pass(growShader, {
    uColor: { value: null },
    uTexel: { value: new Vector2() },
    uGain: { value: 1 },
  })
  grow.blending = AdditiveBlending
  const print = pass(
    printShader,
    {
      uColor: { value: sharp.texture },
      uGlow: { value: steps[0].texture },
      uRoll: { value: null as CanvasTexture | null },
      uShowRoll: { value: false },
      uSun: { value: new Vector2(-0.3, 1.6) },
      uAim: { value: new Vector2(0.3, 0.6) },
      uHaze: { value: 0 },
      uFocus: focus.uniforms.uFocus,
      uBlur: focus.uniforms.uBlur,
      uTime: { value: 0 },
      uSeed: focus.uniforms.uSeed,
      uWeight: { value: 1 },
    },
    defines,
  )
  // The alpha value mixes the exposures of one frame.
  print.transparent = true
  print.blending = NormalBlending
  const plane = new PlaneGeometry(2, 2)
  const quad = new Mesh(plane, focus)
  quad.frustumCulled = false
  const scene = new Scene()
  scene.add(quad)
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 2)
  function run(material: ShaderMaterial, target: WebGLRenderTarget | null, clear = true) {
    quad.material = material
    renderer.setRenderTarget(target)
    renderer.autoClear = clear
    renderer.render(scene, camera)
    renderer.autoClear = true
  }
  return {
    setRoll(overlay) {
      print.uniforms.uRoll.value = overlay
      print.uniforms.uShowRoll.value = overlay !== null
    },
    setOptics(optics) {
      focus.uniforms.uBlur.value = optics.blur
      print.uniforms.uSun.value.set(...optics.sun)
      print.uniforms.uAim.value.set(...optics.aim)
      print.uniforms.uHaze.value = optics.haze
    },
    size(width, height) {
      sharp.setSize(width, height)
      for (const [i, step] of steps.entries())
        step.setSize(Math.max(2, width >> (i + 1)), Math.max(2, height >> (i + 1)))
    },
    draw(film, exposure, first) {
      focus.uniforms.uColor.value = film.texture
      focus.uniforms.uDepth.value = film.depthTexture
      focus.uniforms.uFocus.value = exposure.focus
      focus.uniforms.uScale.value = exposure.scale
      focus.uniforms.uSeed.value = Math.floor(exposure.time * 24) % 107
      run(focus, sharp)
      let source = sharp
      for (const [i, step] of steps.entries()) {
        shrink.uniforms.uColor.value = source.texture
        shrink.uniforms.uTexel.value.set(1 / source.width, 1 / source.height)
        shrink.uniforms.uFirst.value = i === 0
        run(shrink, step)
        source = step
      }
      // Add each small image to the next larger one. The widest glow is the weakest.
      for (let i = steps.length - 1; i > 0; i--) {
        grow.uniforms.uColor.value = steps[i].texture
        grow.uniforms.uTexel.value.set(1 / steps[i].width, 1 / steps[i].height)
        grow.uniforms.uGain.value = 0.74
        run(grow, steps[i - 1], false)
      }
      print.uniforms.uTime.value = exposure.time
      print.uniforms.uWeight.value = exposure.weight
      run(print, null, first)
    },
    dispose() {
      for (const target of [sharp, ...steps]) target.dispose()
      for (const material of [focus, shrink, grow, print]) material.dispose()
      plane.dispose()
    },
  }
}
