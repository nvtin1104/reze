import * as T from "three";

// Keep the GLB's vertex paint portable. In the web viewer add ink edges,
// stepped hair highlights and a softer light ramp for the face.
export function styleAvatar(avatar:T.Object3D) {
  const materials:T.Material[]=[];
  const outlines:T.SkinnedMesh[]=[];
  avatar.traverse(obj=>{
    if(!(obj instanceof T.Mesh)) return;
    const paint = obj.material.clone() as T.MeshStandardMaterial;
    obj.material=paint;
    materials.push(paint);
    paint.onBeforeCompile=shader=>{
      shader.fragmentShader=shader.fragmentShader.replace("#include <opaque_fragment>",`
        vec3 albedo = diffuseColor.rgb;
        float keyLight = dot(normal, normalize(vec3(-0.43, 0.69, 0.78)));
        float lightBand = smoothstep(0.04,0.14,keyLight);
        float skinMask = smoothstep(0.14,0.4,albedo.r-albedo.b);
        // Chestnut hair: warm but far darker than skin, iris gold or freckles.
        float hairMask = smoothstep(0.02,0.05,albedo.r-albedo.b) *
                         (1.0-smoothstep(0.22,0.32,albedo.r));
        vec3 shadowTint = mix(vec3(.57,.55,.69), vec3(.91,.63,.67),skinMask);
        vec3 toon = albedo * mix(shadowTint,vec3(1.04,1.01,1.03),lightBand);
        float edge = 1.0 - max(0.,normal.z);
        float silk = (1.-smoothstep(.012,.1,abs(normal.y-.42+.11*normal.x)))
                     * smoothstep(.26,.82,normal.z);
        toon += hairMask * vec3(.085,.052,.03) * silk;
        toon += smoothstep(.56,.94,edge) * smoothstep(-.1,.72,normal.x)
                * vec3(.071,.058,.112);
        outgoingLight = mix(toon,outgoingLight,.23);
        #include <opaque_fragment>
      `);
    };
    if(!(obj instanceof T.SkinnedMesh)) return;
    const ink = new T.MeshBasicMaterial({color:0x2e1f1e,side:T.BackSide,vertexColors:true});
    materials.push(ink);
    ink.onBeforeCompile=shader=>{
      shader.vertexShader=shader.vertexShader.replace("#include <begin_vertex>",`
        #include <begin_vertex>
        float facialDetail = step(1.32,position.y) * step(.07,position.z);
        transformed += normal * mix(.00172,.00018,facialDetail);
      `);
      shader.fragmentShader=shader.fragmentShader.replace("#include <color_fragment>","");
    };
    const edge=new T.SkinnedMesh(obj.geometry,ink);
    edge.bind(obj.skeleton,obj.bindMatrix);
    edge.frustumCulled=false;
    edge.position.copy(obj.position);
    edge.quaternion.copy(obj.quaternion);
    edge.scale.copy(obj.scale);
    edge.renderOrder=1;
    outlines.push(edge);
  });
  for(const edge of outlines) avatar.add(edge);
  return ()=>materials.forEach(m=>m.dispose());
}
