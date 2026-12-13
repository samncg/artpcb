import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { FR4_EDGE, SURFACES, MASKS } from '../engine/materials.js';

const srgb = (c) => new THREE.Color().setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace);
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const BACKDROPS = {
  mat: { color: 0x51636e, bg: 0x435560, speckle: true, rough: 0.95 },
  studio: { color: 0xd9dcde, bg: 0xcfd3d6, speckle: false, rough: 0.7 },
  dark: { color: 0x26292c, bg: 0x1e2124, speckle: false, rough: 0.6 },
  // the page's own ground, so the board sits on ncgg.dev's black (or light grey)
  page: { color: 0x0c0c0c, bg: 0x000000, speckle: false, rough: 0.55 },
  pageLight: { color: 0xe4e4e4, bg: 0xf2f2f2, speckle: false, rough: 0.8 },
};

function panel(scene, w, h, intensity, pos, color = 0xffffff) {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide }),
  );
  m.position.set(...pos);
  m.lookAt(0, 0, 0);
  scene.add(m);
}

function envScene(kind) {
  if (kind === 'room') return new RoomEnvironment();
  const scene = new THREE.Scene();
  // Room: darker floor, mid-grey walls and ceiling so metals pick up gradients
  const room = new THREE.Mesh(
    new THREE.BoxGeometry(80, 40, 80),
    new THREE.MeshBasicMaterial({ color: kind === 'window' ? 0x24272b : 0x4a4f55, side: THREE.BackSide }),
  );
  room.position.y = 12;
  scene.add(room);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshBasicMaterial({ color: 0x23272b }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -7.9;
  scene.add(floor);
  if (kind === 'window') {
    panel(scene, 40, 26, 7, [-30, 12, -10], 0xf2f6ff);
    panel(scene, 50, 50, 0.6, [0, 31, 0]);
    panel(scene, 14, 12, 1.4, [28, 8, 18], 0xffe2c0);
  } else {
    // big overhead softbox, tilted toward the camera side
    panel(scene, 30, 20, 1.7, [0, 31, -8]);
    // tall softbox behind the board: where a top-down glossy surface reflects
    panel(scene, 40, 16, 4.5, [0, 18, -36]);
    // strip lights left and right
    panel(scene, 6, 28, 3.6, [-36, 14, 6]);
    panel(scene, 6, 26, 2.6, [36, 12, -8], 0xfff0de);
    // white bounce card in front, low
    panel(scene, 44, 10, 1.3, [0, 3, 36]);
  }
  return scene;
}

function speckleTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#7f8f99';
  g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 9000; i++) {
    const v = Math.random();
    g.fillStyle = v < 0.5 ? `rgba(40,52,60,${0.25 + v * 0.4})` : `rgba(190,200,206,${(v - 0.5) * 0.45})`;
    const s = Math.random() < 0.9 ? 1 : 2;
    g.fillRect(Math.random() * 512, Math.random() * 512, s, s);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.repeat.set(8000 / 45, 8000 / 45); // one tile every 45 mm
  t.anisotropy = 8;
  return t;
}

function contactTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.filter = 'blur(18px)';
  g.fillStyle = '#000';
  g.fillRect(40, 40, 176, 176);
  const t = new THREE.CanvasTexture(c);
  return t;
}

function wallGeometry(poly, t, cx, cy) {
  const n = poly.length / 2;
  const pos = [], nor = [];
  const segN = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dx = poly[j * 2] - poly[i * 2], dy = poly[j * 2 + 1] - poly[i * 2 + 1];
    const L = Math.hypot(dx, dy) || 1;
    segN.push([dy / L, -dx / L]);
  }
  const vN = [];
  for (let i = 0; i < n; i++) {
    const a = segN[(i + n - 1) % n], b = segN[i];
    const dot = a[0] * b[0] + a[1] * b[1];
    if (dot > 0.82) {
      const x = a[0] + b[0], y = a[1] + b[1], L = Math.hypot(x, y) || 1;
      vN.push({ smooth: true, n: [x / L, y / L] });
    } else vN.push({ smooth: false });
  }
  const top = t / 2, bot = -t / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const px = poly[i * 2] - cx, pz = poly[i * 2 + 1] - cy;
    const qx = poly[j * 2] - cx, qz = poly[j * 2 + 1] - cy;
    const np = vN[i].smooth ? vN[i].n : segN[i];
    const nq = vN[j].smooth ? vN[j].n : segN[i];
    const A = [px, top, pz], B = [qx, top, qz], C = [qx, bot, qz], D = [px, bot, pz];
    pos.push(...A, ...B, ...C, ...A, ...C, ...D);
    nor.push(np[0], 0, np[1], nq[0], 0, nq[1], nq[0], 0, nq[1], np[0], 0, np[1], nq[0], 0, nq[1], np[0], 0, np[1]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return g;
}

function faceGeometry(W, H, y, up, cx, cy) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-cx, y, -cy, W - cx, y, -cy, W - cx, y, H - cy, -cx, y, H - cy], 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute([0, up ? 1 : -1, 0, 0, up ? 1 : -1, 0, 0, up ? 1 : -1, 0, 0, up ? 1 : -1, 0], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  g.setIndex(up ? [0, 3, 2, 0, 2, 1] : [0, 2, 3, 0, 1, 2]);
  return g;
}

export class Viewer3D {
  constructor(container) {
    this.container = container;
    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' }));
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.AgXToneMapping;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(r.domElement);
    r.domElement.setAttribute('aria-label', '3D preview of the board. Drag to orbit, scroll to zoom.');
    r.domElement.setAttribute('role', 'img');

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(30, 1, 1, 8000);
    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.addEventListener('change', () => (this.dirty = true));

    this.pmrem = new THREE.PMREMGenerator(r);
    this.envCache = {};

    this.key = new THREE.DirectionalLight(0xffffff, 2);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(4096, 4096);
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 0.05;
    this.key.shadow.radius = 4;
    this.scene.add(this.key, this.key.target);

    this.groundMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0, envMapIntensity: 0.5 });
    this.speckle = speckleTexture();
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(8000, 8000), this.groundMat);
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);

    this.contact = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ color: 0x000000, alphaMap: contactTexture(), transparent: true, opacity: 0.55, depthWrite: false }),
    );
    this.contact.rotation.x = -Math.PI / 2;
    this.contact.position.y = 0.02;
    this.contact.renderOrder = 1;
    this.scene.add(this.contact);

    this.pivot = new THREE.Group(); // flips around the board's centre
    this.scene.add(this.pivot);

    const faceMat = () =>
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff, roughness: 1, metalness: 1, clearcoat: 1, clearcoatRoughness: 0.06,
        alphaTest: 0.5, envMapIntensity: 1,
      });
    this.topMat = faceMat();
    this.botMat = faceMat();
    this.edgeMat = new THREE.MeshStandardMaterial({ color: srgb(FR4_EDGE), roughness: 0.78, metalness: 0 });
    this.npthMat = new THREE.MeshStandardMaterial({ color: srgb(FR4_EDGE).multiplyScalar(0.8), roughness: 0.85, side: THREE.BackSide });
    this.pthMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3, metalness: 1, side: THREE.BackSide });
    this.topDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, alphaTest: 0.5 });
    this.botDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, alphaTest: 0.5 });

    this.view = {};
    this.flipped = false;
    this.anim = null;
    this.dirty = true;
    this.size = 100;
    this.thickness = 1.6;

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.resize();
    this.setView({ env: 'softbox', backdrop: 'mat', exposure: 1, lightAz: 35, lightEl: 55, lightIntensity: 2.2, relief: 1.6, tone: 'agx' });
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }

  resize() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  envMap(kind) {
    if (!this.envCache[kind]) {
      const sc = envScene(kind);
      this.envCache[kind] = this.pmrem.fromScene(sc, kind === 'room' ? 0.04 : 0.02).texture;
    }
    return this.envCache[kind];
  }

  setView(v) {
    this.view = { ...this.view, ...v };
    const V = this.view;
    const r = this.renderer;
    r.toneMapping = V.tone === 'aces' ? THREE.ACESFilmicToneMapping : V.tone === 'neutral' ? THREE.NeutralToneMapping : THREE.AgXToneMapping;
    r.toneMappingExposure = V.exposure;
    this.scene.environment = this.envMap(V.env || 'softbox');
    const az = THREE.MathUtils.degToRad(V.lightAz), el = THREE.MathUtils.degToRad(V.lightEl);
    this.scene.environmentRotation.set(0, -az + THREE.MathUtils.degToRad(35), 0);
    this.scene.environmentIntensity = V.env === 'window' ? 1.15 : 1;
    const R = this.size * 2.2;
    this.key.position.set(Math.cos(el) * Math.sin(az) * R, Math.sin(el) * R, Math.cos(el) * Math.cos(az) * R);
    this.key.intensity = V.lightIntensity;
    const bd = V.backdrop === 'page' && this.theme === 'light' ? BACKDROPS.pageLight : BACKDROPS[V.backdrop] || BACKDROPS.page;
    this.groundMat.color.set(bd.speckle ? 0xffffff : bd.color);
    this.groundMat.map = bd.speckle ? this.speckle : null;
    if (bd.speckle) this.groundMat.color.set(0x8a9aa4);
    this.groundMat.roughness = bd.rough;
    this.groundMat.needsUpdate = true;
    this.scene.background = new THREE.Color(bd.bg);
    this.scene.fog = new THREE.Fog(bd.bg, this.size * 3.5, this.size * 11);
    for (const m of [this.topMat, this.botMat]) m.normalScale.set(V.relief, V.relief);
    this.controls.autoRotate = !!V.autoRotate && !reduceMotion();
    this.controls.autoRotateSpeed = 0.8;
    this.dirty = true;
  }

  setTheme(t) {
    if (this.theme === t) return;
    this.theme = t;
    if (this.view && this.view.env) this.setView({});
  }

  setFinish(f) {
    const glossy = f.sheen !== 'matte';
    for (const m of [this.topMat, this.botMat]) m.clearcoatRoughness = glossy ? 0.06 : 0.45;
    const s = SURFACES[f.surface] || SURFACES.enig;
    this.pthMat.color.copy(srgb(s.color));
    this.pthMat.roughness = s.rough + 0.05;
    this.maskColor = (MASKS[f.mask] || MASKS.green).fr4;
    this.dirty = true;
  }

  setBoard(scene) {
    const { W, H } = scene;
    const t = Math.max(0.4, scene.thickness || 1.6);
    // centre on the outline itself (a cut-out may not fill the image frame)
    const p = scene.outline.poly;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < p.length; i += 2) {
      x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]);
      y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]);
    }
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, bw = x1 - x0, bh = y1 - y0;
    const newSize = Math.max(bw, bh);
    const ratio = this.board ? newSize / this.size : 1;
    const sizeChanged = Math.abs(this.size - newSize) > 1e-6 || !this.board;
    this.size = newSize;
    this.thickness = t;
    if (this.board) {
      this.pivot.remove(this.board);
      this.board.traverse((o) => o.geometry && o.geometry.dispose());
    }
    const g = new THREE.Group();
    const top = new THREE.Mesh(faceGeometry(W, H, t / 2, true, cx, cy), this.topMat);
    const bot = new THREE.Mesh(faceGeometry(W, H, -t / 2, false, cx, cy), this.botMat);
    top.customDepthMaterial = this.topDepth;
    bot.customDepthMaterial = this.botDepth;
    const walls = new THREE.Mesh(wallGeometry(p, t, cx, cy), this.edgeMat);
    for (const m of [top, bot, walls]) { m.castShadow = true; m.receiveShadow = true; }
    g.add(top, bot, walls);
    const cyl = new THREE.CylinderGeometry(1, 1, 1, 28, 1, true);
    const addBarrels = (holes, mat) => {
      if (!holes.length) return;
      const im = new THREE.InstancedMesh(cyl, mat, holes.length);
      const m4 = new THREE.Matrix4();
      holes.forEach((h, i) => {
        m4.makeScale(h.d / 2, t * 0.999, h.d / 2);
        m4.setPosition(h.x - cx, 0, h.y - cy);
        im.setMatrixAt(i, m4);
      });
      im.instanceMatrix.needsUpdate = true;
      g.add(im);
    };
    addBarrels(scene.pth, this.pthMat);
    addBarrels(scene.npth, this.npthMat);
    this.board = g;
    this.pivot.add(g);
    this.pivot.position.set(0, t / 2 + 0.01, 0);
    this.contact.scale.set(bw * 1.55, bh * 1.55, 1);
    const s = this.size;
    const sh = this.key.shadow.camera;
    sh.left = -s; sh.right = s; sh.top = s; sh.bottom = -s;
    sh.near = s * 0.2; sh.far = s * 6;
    sh.updateProjectionMatrix();
    this.controls.target.set(0, t / 2, 0);
    this.controls.minDistance = s * 0.18;
    this.controls.maxDistance = s * 5;
    if (sizeChanged) {
      this.setView({});
      if (!this.hasFramed) { this.preset('angle', true); this.hasFramed = true; }
      else if (ratio > 1.3 || ratio < 0.77) this.preset('angle');
    }
    this.dirty = true;
  }

  setTextures(tex) {
    const make = (data, w, h, color) => {
      const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
      t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.generateMipmaps = true;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.magFilter = THREE.LinearFilter;
      t.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
      t.needsUpdate = true;
      return t;
    };
    const apply = (mat, depth, s) => {
      for (const k of ['map', 'roughnessMap', 'normalMap']) if (mat[k]) mat[k].dispose();
      const albedo = make(s.albedo, s.w, s.h, true);
      const pbr = make(s.pbr, s.w, s.h, false);
      const normal = make(s.normal, s.w, s.h, false);
      mat.map = albedo;
      mat.roughnessMap = pbr;
      mat.metalnessMap = pbr;
      mat.clearcoatMap = pbr;
      mat.normalMap = normal;
      mat.needsUpdate = true;
      depth.map = albedo;
      depth.needsUpdate = true;
    };
    apply(this.topMat, this.topDepth, tex.top);
    apply(this.botMat, this.botDepth, tex.bottom);
    this.dirty = true;
  }

  fitDistance() {
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const aspect = Math.max(0.5, this.camera.aspect);
    const span = this.size * 1.15;
    return Math.max(span / (2 * Math.tan(fov / 2)), span / (2 * Math.tan(fov / 2) * aspect));
  }

  preset(name, instant = false) {
    const d = this.fitDistance();
    const presets = {
      angle: { phi: 48, theta: 18, k: 0.92 },
      top: { phi: 0.2, theta: 0, k: 0.86 },
      low: { phi: 74, theta: -32, k: 0.8 },
      detail: { phi: 58, theta: 30, k: 0.42 },
    };
    const p = presets[name] || presets.angle;
    const sph = new THREE.Spherical(d * p.k, THREE.MathUtils.degToRad(p.phi), THREE.MathUtils.degToRad(p.theta));
    const to = new THREE.Vector3().setFromSpherical(sph).add(this.controls.target);
    this.animateCamera(to, instant);
  }

  animateCamera(to, instant) {
    if (instant || reduceMotion()) {
      this.camera.position.copy(to);
      this.camera.lookAt(this.controls.target);
      this.controls.update();
      this.dirty = true;
      return;
    }
    const from = this.camera.position.clone();
    const t0 = performance.now();
    this.anim = (now) => {
      const k = Math.min(1, (now - t0) / 650);
      const e = 1 - Math.pow(1 - k, 3);
      this.camera.position.lerpVectors(from, to, e);
      this.camera.lookAt(this.controls.target);
      if (k >= 1) this.anim = null;
    };
  }

  flip() {
    this.flipped = !this.flipped;
    const target = this.flipped ? Math.PI : 0;
    const from = this.pivot.rotation.z;
    if (reduceMotion()) { this.pivot.rotation.z = target; this.dirty = true; return this.flipped; }
    const t0 = performance.now();
    const lift = this.size * 0.35;
    const base = this.thickness / 2 + 0.01;
    this.flipAnim = (now) => {
      const k = Math.min(1, (now - t0) / 900);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      this.pivot.rotation.z = from + (target - from) * e;
      this.pivot.position.y = base + Math.sin(Math.PI * k) * lift;
      if (k >= 1) { this.flipAnim = null; this.pivot.position.y = base; }
    };
    return this.flipped;
  }

  loop(now) {
    requestAnimationFrame(this.loop);
    if (this.anim) { this.anim(now); this.dirty = true; }
    if (this.flipAnim) { this.flipAnim(now); this.dirty = true; }
    if (this.controls.update()) this.dirty = true;
    if (this.controls.autoRotate) this.dirty = true;
    if (!this.dirty || this.paused) return;
    this.dirty = false;
    this.renderer.render(this.scene, this.camera);
  }

  async snapshot(scale = 2) {
    const r = this.renderer;
    const pr = r.getPixelRatio();
    r.setPixelRatio(Math.min(4, pr * scale));
    this.resize();
    r.render(this.scene, this.camera);
    const blob = await new Promise((res) => r.domElement.toBlob(res, 'image/png'));
    r.setPixelRatio(pr);
    this.resize();
    this.dirty = true;
    return blob;
  }
}
