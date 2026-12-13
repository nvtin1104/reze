import * as T from "three";
import { styleAvatar } from "./rezeShader";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { clone } from "three/addons/utils/SkeletonUtils.js";

export type Model = "anime" | "natural";
export type Outfit = "classic" | "street" | "sport" | "cafe" | "shift";

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const assets = new Map<Outfit, Promise<T.Group>>();
const unit = .054;

export function loadPet(outfit: Outfit) {
  let pending = assets.get(outfit);
  if (!pending) {
    pending = loader.loadAsync(`/models/reze-${outfit}.glb`).then(({scene,animations})=>{
      if (!scene.getObjectByName("Head")) throw new Error("Missing Reze skeleton");
      scene.animations=animations;
      return scene;
    }).catch(error=>{assets.delete(outfit);throw error;});
    assets.set(outfit,pending);
  }
  return pending;
}

export function createPet(canvas: HTMLCanvasElement, asset:T.Group, shared?: T.WebGLRenderer) {
  const avatar = clone(asset);
  const releaseStyle=styleAvatar(avatar);
  const joint = (name:string) => {
    const node=avatar.getObjectByName(name);
    if(!node) throw new Error("Missing joint: "+name);
    return node;
  };
  const body=joint("Hips"), chest=joint("Chest"), head=joint("Head");
  const fringe=joint("Fringe"), bun=joint("Bun"), mouth=joint("Mouth");
  const eyes=[joint("EyeR"),joint("EyeL")];
  // Keep a curved lash visible when the eye bone flattens during a blink.
  const lashMaterial=new T.MeshBasicMaterial({color:0x332132});
  const lashes=eyes.map((eye,i)=>{
    const side=i===0?-1:1;
    const path=new T.CatmullRomCurve3([-.68,-.35,0,.34,.71].map(x=>
      new T.Vector3(side*x*unit,(.14*x*x-.046)*unit,(.226-.22*x*x)*unit)));
    const lash=new T.Mesh(new T.TubeGeometry(path,20,.034*unit,6),lashMaterial);
    lash.position.copy(eye.position);
    lash.quaternion.copy(eye.quaternion);
    head.add(lash);
    return lash;
  });
  // Sample imported quaternion tracks at the ledge solver's clock, independently
  // for every instance (wardrobe, thumbnails and live pet).
  const motion = new Map(asset.animations.filter(clip=>clip.name!=="Idle").map(clip=>[
    clip.name, clip.tracks.filter(track=>track.name.endsWith(".quaternion")).map(track=>({
      bone:joint(track.name.split(".")[0]),
      sample:new T.QuaternionLinearInterpolant(track.times,track.values,4),
      duration:clip.duration
    }))
  ]));
  const trajectory=asset.animations.find(c=>c.name==="Jump")?.tracks.find(track=>track.name==="Hips.position");
  const jumpHeight=trajectory && new T.LinearInterpolant(trajectory.times,trajectory.values,3);
  const targetRotation=new T.Quaternion();
  function animate(name:string,u:number,weight:number){
    if(weight<=0) return;
    for(const {bone,sample,duration} of motion.get(name)??[]){
      targetRotation.fromArray(sample.evaluate(duration*u)).normalize();
      bone.quaternion.slerp(targetRotation,weight*(bone.name.startsWith("Hand") ? .5 : 1));
    }
  }
  const limbs=[-1,1].map(s=>{
    const side=s>0?"L":"R";
    return {s,arm:joint("UpperArm"+side),elbow:joint("Forearm"+side),hand:joint("Hand"+side),
      leg:joint("Thigh"+side),knee:joint("Shin"+side),foot:joint("Foot"+side)};
  });
  const cloth=avatar.getObjectByName("Apron") as T.Mesh | undefined;
  const base=cloth?.geometry.attributes.position;
  if(cloth) cloth.geometry=cloth.geometry.clone();

  // Mesh compression may reorder vertices. Recover the drape from rest coordinates.
  function drape(){
    if(!cloth || !base) return;
    const pos=cloth.geometry.attributes.position;
    // The apron hangs from the Hips with the hip joints at y=0, z=0 and the knees 7.78
    // below. Above the knee it turns with the leading thigh around the hip, easing in
    // over the crease so it folds over the lap; below the knee it falls straight down.
    const [left,right]=limbs, knee=7.78;
    const lead=Math.min(left.leg.rotation.x,right.leg.rotation.x);
    for(let i=0;i<pos.count;i++){
      const x=base.getX(i)/unit,y=base.getY(i)/unit,z=base.getZ(i)/unit,length=Math.max(0,-y);
      const mix=T.MathUtils.clamp(.5+x/3,0,1);
      const own=right.leg.rotation.x*(1-mix)+left.leg.rotation.x*mix;
      const thigh=Math.min(0,.8*lead+.2*own)*T.MathUtils.smoothstep(length,0,2.5);
      const along=Math.min(length,knee), c=Math.cos(thigh), s=Math.sin(thigh);
      const ny=-along*c-z*s-Math.max(0,length-knee), nz=-along*s+z*c;
      pos.setXYZ(i,x*unit,y>0 ? y*unit : ny*unit,y>0 ? z*unit : nz*unit);
    }
    pos.needsUpdate=true;
    cloth.geometry.computeVertexNormals();
  }
  const renderer = shared ?? new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setSize(352, 352, false);
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-20, 20, 20, -20, 1, 120);
  camera.position.set(0, 16, 72);
  const key = new T.DirectionalLight(0xffeee2, 2.09);
  key.position.set(-4, 7, 5);
  const rim = new T.DirectionalLight(0xccbbff, 2.6);
  rim.position.set(3, 4, -4);
  const fill = new T.DirectionalLight(0xfff5ea,.72);
  fill.position.set(3,1,6);
  scene.add(key, rim, fill, new T.HemisphereLight(0xfffaff, 0xe0caff, 1.58));

  const stage=new T.Group();
  stage.scale.setScalar(1/unit);
  stage.add(avatar);
  scene.add(stage);
  const sole=new T.Vector3();
  avatar.traverse(node=>{if(node instanceof T.SkinnedMesh) node.frustumCulled=false;});
  return {
    // rest 0..1 lowers into the seated pose; swing 0..1 turns it into sitting on an
    // edge, still, with the legs hanging. lookX/lookY -1..1 point the gaze toward screen
    // right/down: the head turns a little and the eyes shift in their sockets.
    draw(t:number, walk:number, yaw:number, jump:number, rest:number, wave:number, click:number, phase=t*9, progress=t%1, airborne=jump, preview=false, swing=0, lookX=0, lookY=0) {
      const attend=(1-walk)*(1-jump);
      const stride = Math.sin(phase)*walk;
      const ease=T.MathUtils.smoothstep;
      const sit=ease(rest,0,1), roll=0, curl=0;
      const lean=Math.sin(Math.PI*sit);
      const brace=Math.sin(Math.PI*roll);
      const breath=Math.sin(t*2.8)*(1-roll)+Math.sin(t*1.65)*roll;
      const idle=(1-walk)*(1-jump)*(1-sit)*(1-wave);
      const sway=.024*Math.sin(t*1.42)*idle;
      stage.rotation.y=preview ? yaw : 0;
      if(preview) yaw=0;
      // On an edge the hips sit 8.5 units higher in the frame; the caller lowers the layer to match.
      body.position.y = (16 + click*1.45 - 13.5*sit + .55*roll + 8.5*swing)*unit;
      if(preview && jump && jumpHeight && trajectory){
        const y=jumpHeight.evaluate(progress*trajectory.times[trajectory.times.length-1])[1];
        body.position.y+=Math.max(0,y-16*unit)*airborne;
      }
      body.position.x = (.14*walk*Math.cos(phase)+sway*5+1.2*roll)*unit;
      chest.rotation.set(.018*breath+.35*lean*(1-swing)+.09*sit+.07*roll,
        -.106*stride-.16*brace,sway-.066*wave+.16*brace+.012*breath);
      body.rotation.set(.045*walk, yaw*(1-sit)+.052*stride-.48*sit,
        roll*1.56+.025*walk*Math.cos(phase), "ZXY");
      // Face straight out from the edge.
      body.rotation.y*=1-swing;
      head.rotation.set(.12*lean+.1*roll-.12*click-.075*walk-.012*breath+.2*lookY*attend,
        -yaw*(.36*walk+.31*jump+.18*wave)+.21*sit*(1-roll)*(1-swing)+.38*lookX*attend,
        .16*wave+.024*breath-.065*roll-.12*brace-sway*.6);
      bun.rotation.z=.18*stride-.09*lean-.08*brace;
      for (const {s,arm,elbow,hand,leg,knee,foot} of limbs) {
        const upper=s===1;
        const swingThigh=-1.5, swingShin=.16;
        const thigh=T.MathUtils.lerp(-1.46*sit+(upper ? .87 : .62)*curl,swingThigh,swing);
        const shin=T.MathUtils.lerp(1.35*sit-(upper ? .96 : 1.16)*curl,swingShin,swing);
        leg.rotation.set(thigh,0,s*(.09*sit*(1-curl)*(1-swing)+.03*swing)+.04*curl);
        knee.rotation.set(shin-thigh,0,0);
        foot.rotation.set(-shin+.27*curl,0,0);
        hand.rotation.set(0,s*(.34+.32*sit),s*.063);
        // Hands rest on the edge beside the hips while swinging.
        arm.rotation.set((-.52*lean-.82*sit)*(1-swing)-.3*swing+(upper ? -.55 : -1.02)*roll+(upper?0:1.02)*brace,
          0,s*(.17+.52*click+.14*lean+.08*sit-.03*swing)+sway);
        elbow.rotation.set(-.17-(.79*sit+.63*roll)*(1-swing)-.25*swing+(upper?0:.73)*brace,0,-s*.42*sit*(1-swing));
      }
      animate("Walk",phase/(2*Math.PI)%1,walk);
      animate("Wave",progress,wave);
      animate("Jump",progress,jump);
      // Align the lowest shoe with the ledge instead of guessing the hip bob.
      if (walk > 0 || rest > 0 || jump > 0) {
        let floor=Infinity;
        for(const {foot} of limbs){
          foot.updateWorldMatrix(true,false);
          for(const z of [-.76,1.99]){
            sole.set(0,-1.08*unit,z*unit).applyMatrix4(foot.matrixWorld);
            floor=Math.min(floor,sole.y);
          }
        }
        const target=click*1.45;
        // Transfer support to the hip as the shoes lift off the ledge.
        const correction=target-floor;
        const contact=correction>0 ? 1 : 1-ease(rest,.5,.78);
        body.position.y+=correction*unit*contact*(1-airborne);
      }
      const blink=1-T.MathUtils.smoothstep(Math.abs(t%4-3.86),0,.135);
      eyes.forEach((eye,i)=>{
        const closed=Math.max(i===0?click:0,blink);
        const lid=T.MathUtils.smoothstep(closed,.68,.96);
        eye.scale.y=Math.max(.002,.88*(1-closed));
        eye.position.x=lashes[i].position.x+.13*unit*lookX;
        eye.position.y=lashes[i].position.y-.07*unit*lookY;
        eye.position.z=lashes[i].position.z-.43*unit*lid;
        lashes[i].visible=lid>0;
        lashes[i].scale.y=lid;
      });
      mouth.scale.y=1+.34*click+.19*wave;
      fringe.rotation.z=.022*stride+.006*breath-.034*roll-.045*lean;
      drape();
      renderer.render(scene,camera);
    },
    frame(portrait: boolean) {
      camera.zoom = portrait ? 3.42 : 1;
      camera.position.y = portrait ? 26.4 : 16;
      camera.updateProjectionMatrix();
    },
    dispose() {
      cloth?.geometry.dispose();
      releaseStyle();
      lashMaterial.dispose();
      lashes.forEach(lash=>lash.geometry.dispose());
      const skeletons=new Set<T.Skeleton>();
      avatar.traverse(node=>{if(node instanceof T.SkinnedMesh) skeletons.add(node.skeleton);});
      skeletons.forEach(s=>s.dispose());
      if (shared) return;
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}

// Reuse one context to render all five wardrobe thumbnails.
// Used by scripts/reze-thumbs.mjs to refresh web/public/models/thumbs.
export async function outfitImages(ids: Outfit[]) {
  const models = await Promise.all(ids.map(loadPet));
  const renderer = new T.WebGLRenderer({ alpha:true, antialias:true });
  const images: Partial<Record<Outfit,string>> = {};
  try {
    for(const id of ids) {
      const pet = createPet(renderer.domElement,models[ids.indexOf(id)],renderer);
      try {
        pet.draw(.45,0,id === "street" ? -.62 : -.16,0,0,0,0);
        images[id] = renderer.domElement.toDataURL();
      } finally { pet.dispose(); }
    }
  } finally {
    renderer.dispose();
    renderer.forceContextLoss();
  }
  return images;
}
