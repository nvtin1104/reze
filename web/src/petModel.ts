import * as T from "three";

export function createPet(canvas: HTMLCanvasElement) {
  const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setSize(224, 224, false);
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-20, 20, 20, -20, 1, 120);
  camera.position.set(0, 16, 72);
  const key = new T.DirectionalLight(0xffeee2, 2.3);
  key.position.set(-4, 7, 5);
  const rim = new T.DirectionalLight(0xccbbff, 2.6);
  rim.position.set(3, 4, -4);
  scene.add(key, rim, new T.HemisphereLight(0xfffaff, 0xe0caff, 1.85));

  const round = new T.IcosahedronGeometry(1, 1);
  const facet = new T.IcosahedronGeometry(1, 0);
  const taper = new T.CylinderGeometry(.68, 1, 2, 8);
  const lock = new T.ConeGeometry(1, 2, 6).rotateZ(Math.PI);
  const paints = new Map<number, T.MeshStandardMaterial>();
  function joint(parent: T.Object3D, x: number, y: number, z = 0) {
    const g = new T.Group();
    g.position.set(x, y, z);
    parent.add(g);
    return g;
  }
  function part(parent: T.Object3D, color: number, x: number, y: number, z: number,
                w: number, h: number, d: number, shape: T.BufferGeometry = round) {
    if (!paints.has(color)) paints.set(color, new T.MeshStandardMaterial({color, flatShading: true}));
    const mesh = new T.Mesh(shape, paints.get(color));
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    parent.add(mesh);
    return mesh;
  }
  const skin = 0xffd0b6, hair = 0x39315f, dark = 0x241e40, shine = 0x514679;
  const ink = 0x231d34, white = 0xfffaff;
  const body = joint(scene, 0, 8);
  const head = joint(body, 0, 14);
  part(body, white, 0, 4.6, 0, 3.4, 3.2, 2.35, taper);
  part(body, ink, 0, 1, 0, 3.7, 1.6, 2.5, taper);
  part(body, 0x9786aa, 0, 2.25, 2, .6, .4, .3, facet);
  part(body, ink, 0, 7.4, 0, 2.1, .48, 1.95, taper);
  part(body, white, 0, 7.4, 1.85, .32, .36, .25);
  const limbs = [-1, 1].map(s => {
    part(body, ink, s, 6.2, 1.9, 1.45, .75, .45, facet).rotation.z = s * .32;
    part(body, ink, s * .6, 4.7, 2.2, .42, 1.55, .28, taper).rotation.z = s * .23;
    const arm = joint(body, s * 2.85, 6.4);
    part(arm, skin, 0, -2.5, 0, .91, 3.45, 1);
    part(arm, skin, 0, -5.5, 0, .89, 1.18, .88);
    const leg = joint(body, s * 1.65, 0);
    part(leg, ink, 0, -.5, 0, 1.92, 1.1, 2.4, taper);
    part(leg, skin, 0, -2, 0, 1.28, 1.5, 1.35);
    part(leg, 0x322943, 0, -4.85, 0, 1.13, 2.15, 1.15, taper).rotation.z = Math.PI;
    part(leg, 0x382237, 0, -7, .67, 1.38, 1.05, 2.15);
    return { s, arm, leg };
  });

  part(head, skin, 0, -.65, .65, 7.3, 7, 6.6);
  part(head, dark, 0, .65, -1.45, 8.3, 8.15, 7.3);
  part(head, hair, 0, 4.3, -.35, 8.35, 5.2, 7.6);
  const bun = joint(head, 1, -3.8, -7);
  part(bun, hair, 0, 0, 0, 4.4, 3.8, 3.6);
  part(bun, shine, 0, -.6, 0, 4.55, 1.85, 3.72, facet).rotation.z = .45;
  const eyes = [-1, 1].map(s => {
    part(head, skin, s * 6.8, -1.6, 1, 1.2, 1.65, 1);
    part(head, hair, s * 6.75, .3, 1.7, 1.95, 6.45, 3.1);
    part(head, hair, s * 6.15, -.85, 4, 1.65, 6.45, 2.2, lock).rotation.z = -s * .12;
    part(head, 0xff8799, s * 3.9, -3.1, 5.46, 1.17, .48, .34).rotation.y = s * .59;
    const eye = joint(head, s * 2.86, -1.45, 6.58);
    eye.rotation.y = s * .4;
    part(eye, ink, 0, 0, 0, 1.35, 1.84, .48);
    part(eye, ink, s * .25, 1.18, .12, 1.55, .42, .39).rotation.z = s * .14;
    part(eye, 0x108060, 0, -.18, .31, 1.05, 1.37, .36);
    part(eye, 0x6ff8b4, 0, -.92, .54, .83, .56, .2);
    part(eye, white, -.32, .48, .65, .42, .48, .18);
    return eye;
  });
  part(head, hair, -4.2, 3.65, 4.4, 2.95, 4.3, 2.6, lock).rotation.z = -.6;
  part(head, hair, 2.55, 1.75, 6.48, 3.05, 6.95, 1.85, lock).rotation.z = .55;
  part(head, shine, 3.9, 2.78, 5.9, 1.65, 5.8, 1.65, lock).rotation.z = .5;
  const mouth = part(head, 0x973d58, 0, -4.16, 6.29, .78, .24, .27);

  return {
    draw(t: number, walk: number, yaw: number, jump: number, rest: number, wave: number, click: number) {
      const stride = Math.sin(t * 12) * walk;
      const breath = Math.sin(t * 3);
      // Pivot at the hips, lowering the head onto the ledge as she rolls onto her side.
      body.position.y = 8 + Math.abs(stride) * .62 + breath * .13 + click * 2 - rest * 1.6;
      body.position.x = rest * 6;
      body.rotation.set(walk * .12, yaw * (1 - rest), rest * 1.44, "ZXY");
      head.rotation.set(rest * .16 - click * .14, -.22 * yaw, wave * .17 + breath * .035 - rest * .19);
      bun.rotation.z = stride * .35;
      for (const {s, arm, leg} of limbs) {
        leg.rotation.x = s * stride * .77 - jump * (s === 1 ? .96 : -.5) - rest * (s === 1 ? .35 : .7);
        leg.rotation.z = -rest * .23;
        arm.rotation.x = -s * stride * .75 - rest * 1.2;
        arm.rotation.z = s * (.2 + click + jump * .75 + (s === 1 ? wave * (2.25 + .32 * Math.sin(t * 17)) : 0));
      }
      eyes.forEach((eye, i) => {
        eye.scale.y = rest > .6 || (i === 0 && click > .25) || t % 4 > 3.84 ? .1 : 1;
      });
      mouth.scale.y = .24 + click * .7 + wave * .24;
      renderer.render(scene, camera);
    },
    dispose() {
      [round, facet, taper, lock].forEach(g => g.dispose());
      paints.forEach(m => m.dispose());
      renderer.dispose();
    },
  };
}
