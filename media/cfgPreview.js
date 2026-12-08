import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';

const vscode = acquireVsCodeApi();
const status = document.getElementById('status'), error = document.getElementById('error'), warnings = document.getElementById('warnings');
try {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.outputColorSpace = THREE.SRGBColorSpace;
  document.body.appendChild(renderer.domElement);
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0x30343a);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
  const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = true;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x9299a5, 2));
  const sun = new THREE.DirectionalLight(0xffffff, 2.5); sun.position.set(6, 12, 8); scene.add(sun);
  scene.add(new THREE.GridHelper(20, 20, 0x737b87, 0x4a515b));
  const visibility = { props: true, foliage: false, ground: true, construction: true, ...vscode.getState() };
  let model, state, generation = 0, activeLoadId, queue = Promise.resolve();
  const own = (current, kind, value) => { if (current.disposed) value.dispose(); else current[kind].add(value); return value; };
  function dispose(current) {
    if (!current || current.disposed) return;
    current.disposed = true; scene.remove(current.outline);
    for (const kind of ['geometries', 'ownedMaterials', 'textures']) current[kind].forEach(value => value.dispose());
  }
  function visible(object) { for (let p = object; p; p = p.parent) if (!p.visible) return false; return true; }
  function frame() {
    if (!model) return;
    model.updateWorldMatrix(true, true);
    const box = new THREE.Box3();
    model.traverse(object => { if (object.isMesh && visible(object)) box.expandByObject(object, true); });
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
    const radius = Math.max(size.length() / 2, 0.1);
    const distance = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * Math.max(1, 1 / camera.aspect) * 1.15;
    controls.target.copy(center); camera.position.copy(center).add(new THREE.Vector3(1, 0.75, 1).normalize().multiplyScalar(distance));
    camera.near = Math.max(radius / 1000, 0.001); camera.far = Math.max(100, radius * 100);
    camera.updateProjectionMatrix(); controls.update();
  }
  function applyVisibility() {
    if (!state) return;
    state.nodes.forEach(group => {
      const spec = group.userData.spec;
      if (spec.decal) group.visible = visibility.ground;
      else if (spec.gray) group.visible = visibility.props && (visibility.foliage || !spec.foliage);
    });
    state.outline.visible = visibility.construction;
  }
  for (const name of ['props', 'foliage', 'ground', 'construction']) {
    const checkbox = document.getElementById(name); checkbox.checked = visibility[name];
    checkbox.onchange = () => { visibility[name] = checkbox.checked; vscode.setState(visibility); applyVisibility(); };
  }
  function resize() {
    renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
    state?.ownedMaterials.forEach(material => material.resolution?.set(innerWidth, innerHeight));
  }
  addEventListener('resize', resize); resize();
  renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });
  addEventListener('unload', () => { dispose(state); controls.dispose(); renderer.dispose(); });
  document.getElementById('frame').onclick = frame;
  document.getElementById('refresh').onclick = () => vscode.postMessage({ type: 'refresh' });
  function showWarnings(current, backend = []) {
    const notes = [...new Set([...backend, ...current.notes])]; warnings.hidden = notes.length === 0;
    warnings.querySelector('summary').textContent = `${notes.length} preview warnings`;
    warnings.querySelector('pre').textContent = notes.join('\n');
  }
  function template(url, current) {
    if (!current.meshes.has(url)) current.meshes.set(url, current.loader.loadAsync(url).then(gltf => {
      gltf.scene.traverse(object => {
        if (!object.isMesh) return;
        own(current, 'geometries', object.geometry);
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        object.userData.cfgSlots = materials.map(material => {
          own(current, 'ownedMaterials', material); return gltf.parser.associations.get(material)?.materials ?? 0;
        });
      });
      return gltf.scene;
    }));
    return current.meshes.get(url);
  }
  function image(url, current) {
    if (!current.images.has(url)) current.images.set(url, current.textureLoader.loadAsync(url).then(texture => {
      own(current, 'textures', texture); texture.colorSpace = THREE.SRGBColorSpace; texture.flipY = false;
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping; return texture;
    }));
    return current.images.get(url);
  }
  function materials(specs, decal, current) {
    const key = `${decal}:${JSON.stringify(specs)}`;
    if (!current.materials.has(key)) current.materials.set(key, Promise.all(specs.map(async spec => {
      let map;
      if (spec.texture) {
        try { map = await image(spec.texture, current); }
        catch (e) { current.notes.push(`Could not load diffuse texture: ${e.message}`); }
      }
      return own(current, 'ownedMaterials', new THREE.MeshLambertMaterial({ map, color: new THREE.Color(...spec.color),
        opacity: spec.opacity ?? 1, transparent: decal || (spec.opacity ?? 1) < 1,
        alphaTest: decal ? 0.01 : spec.alphaTest ? 0.5 : 0, side: THREE.DoubleSide,
        depthWrite: true, polygonOffset: decal, polygonOffsetFactor: decal ? -1 : 0, polygonOffsetUnits: decal ? -1 : 0 }));
    })));
    return current.materials.get(key);
  }
  async function load(node, parent, current) {
    const group = new THREE.Group(); group.name = node.name; group.userData.spec = node;
    group.position.fromArray(node.position); group.quaternion.fromArray(node.rotation).normalize(); group.scale.fromArray(node.scale);
    parent.add(group); current.nodes.set(node.id, group);
    if (node.decal) {
      const [x, z] = node.decal.extents, [u0, v0, u1, v1] = node.decal.texCoords;
      const geometry = own(current, 'geometries', new THREE.PlaneGeometry(x * 2, z * 2));
      const uv = geometry.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + (1 - uv.getY(i)) * (v1 - v0));
      const plane = new THREE.Mesh(geometry, current.neutralGround); plane.rotation.x = -Math.PI / 2;
      plane.userData.cfgSlots = [0]; group.add(plane); group.userData.mesh = plane;
    } else if (node.mesh) {
      try {
        const instance = (await template(node.mesh, current)).clone(true);
        instance.traverse(object => {
          if (object.isMesh) object.material = Array.isArray(object.material) ? object.material.map(() => current.gray) : current.gray;
        });
        // Reflect the entire authored transform chain, without mutating shared
        // geometry. Terrain decals have their own UV orientation and stay as-is.
        const reflected = new THREE.Group(); reflected.scale.x = -1; reflected.add(instance);
        group.add(reflected); group.userData.mesh = reflected; current.loadedModels++;
      } catch (e) { current.notes.push(`Could not load ${node.name}: ${e.message}`); }
    }
    const spec = group.userData.spec;
    if (spec.decal) group.visible = visibility.ground;
    else if (spec.gray) group.visible = visibility.props && (visibility.foliage || !spec.foliage);
    for (const child of node.children) await load(child, group, current);
  }
  function outline(polygons, current) {
    const material = own(current, 'ownedMaterials', new LineMaterial({ color: 0xf2c66d, linewidth: 2.5,
      depthTest: false, depthWrite: false, transparent: true, opacity: 0.95 }));
    material.resolution.set(innerWidth, innerHeight);
    for (const points of polygons) {
      if (points.length < 3) continue;
      const positions = [...points, points[0]].flatMap(([x, z]) => [-x, 0.015, z]);
      const geometry = own(current, 'geometries', new LineGeometry().setPositions(positions));
      const line = new Line2(geometry, material); line.renderOrder = 1000; line.frustumCulled = false;
      current.outline.add(line);
    }
    current.outline.visible = visibility.construction;
    const checkbox = document.getElementById('construction'); checkbox.disabled = polygons.length === 0;
    checkbox.title = polygons.length ? 'IFO construction area' : 'No IFO construction area available';
  }
  async function update(data, token) {
    if (token !== generation || data.loadId !== activeLoadId) return;
    if (data.type === 'error') { error.textContent = data.message; status.textContent = 'Preview failed'; return; }
    if (data.type === 'scene') {
      const started = performance.now(), pending = new THREE.Group();
      const current = { nodes: new Map(), notes: [], loadedModels: 0, loader: new GLTFLoader(), textureLoader: new THREE.TextureLoader(),
        meshes: new Map(), images: new Map(), materials: new Map(), geometries: new Set(), ownedMaterials: new Set(), textures: new Set(),
        outline: new THREE.Group(), disposed: false };
      current.gray = own(current, 'ownedMaterials', new THREE.MeshLambertMaterial({ color: 0xb5b8bf, side: THREE.DoubleSide }));
      current.neutralGround = own(current, 'ownedMaterials', new THREE.MeshLambertMaterial({ color: 0x68675e, side: THREE.DoubleSide }));
      try {
        await load(data.root, pending, current);
        if (token !== generation) { dispose(current); return; }
        if (!current.loadedModels && !data.propsPending) throw new Error('No meshes could be displayed. ' + current.notes.join('\n'));
        const first = !model;
        if (model) scene.remove(model);
        dispose(state); model = pending; state = current; scene.add(model, current.outline); applyVisibility(); if (first) frame();
        document.getElementById('ground').disabled = ![...current.nodes.values()].some(n => n.userData.spec.decal);
        document.getElementById('construction').disabled = true;
        renderer.render(scene, camera); status.textContent = 'Loading…'; showWarnings(current, data.warnings);
        // Background webviews can suspend animation frames. The first draw is
        // already submitted; do not hold archive work until the window regains focus.
        await new Promise(resolve => {
          let settled = false;
          const done = () => { if (!settled) { settled = true; clearTimeout(timer); resolve(); } };
          const timer = setTimeout(done, 150);
          requestAnimationFrame(() => requestAnimationFrame(done));
        });
        if (token === generation) vscode.postMessage({ type: 'loaded', loadId: data.loadId, viewMs: performance.now() - started, models: current.loadedModels });
      } catch (e) {
        dispose(current);
        if (token === generation) { error.textContent = e.message; status.textContent = 'Preview failed'; vscode.postMessage({ type: 'failed', loadId: data.loadId, message: e.message }); }
      }
      return;
    }
    if (!state) return;
    const current = state;
    if (data.type === 'materials') {
      const group = current.nodes.get(data.nodeId);
      if (group?.userData.mesh) {
        const replacements = await materials(data.materials, !!group.userData.spec.decal, current);
        if (token !== generation || current.disposed) return;
        group.userData.mesh.traverse(object => {
          if (!object.isMesh) return;
          const slots = object.userData.cfgSlots ?? [0];
          const next = slots.map(slot => replacements[slot] ?? (group.userData.spec.decal ? current.neutralGround : current.gray));
          object.material = Array.isArray(object.material) ? next : next[0];
        });
      }
      showWarnings(current, data.warnings);
    } else if (data.type === 'outline') {
      outline(data.polygons, current); showWarnings(current, data.warnings);
    } else if (data.type === 'prop') {
      const pending = new THREE.Group(), previousCount = current.loadedModels, parent = current.nodes.get(data.parentId);
      if (data.node && parent) {
        await load(data.node, pending, current);
        if (token !== generation) return;
        parent.add(pending); if (!previousCount && current.loadedModels) frame();
      }
      status.textContent = 'Loading…'; showWarnings(current, data.warnings);
    } else if (data.type === 'complete') {
      renderer.render(scene, camera); status.textContent = '';
      showWarnings(current, data.warnings);
      vscode.postMessage({ type: 'completed', loadId: data.loadId, models: current.loadedModels,
        uniqueMeshes: current.meshes.size, uniqueTextures: current.images.size });
    }
  }
  addEventListener('message', ({ data }) => {
    if (data.type === 'loading') {
      activeLoadId = data.loadId; generation++; queue = Promise.resolve(); status.textContent = 'Loading model…'; error.textContent = ''; return;
    }
    if (data.loadId !== activeLoadId) return;
    const token = generation;
    queue = queue.then(() => update(data, token)).catch(e => {
      if (token === generation) { error.textContent = e.message; vscode.postMessage({ type: 'failed', loadId: data.loadId, message: e.message }); }
    });
  });
  vscode.postMessage({ type: 'ready' });
} catch (e) { status.textContent = 'Preview unavailable'; error.textContent = e.message; }
