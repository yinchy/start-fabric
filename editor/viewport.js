import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { ensureTransform, nodeClass, nodeId, parseColor, walk } from "./fabric.js";

function round(value) {
  const rounded = Math.round(value * 10000) / 10000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function measure(root) {
  let tris = 0;
  let verts = 0;
  const images = new Set();
  root.traverse((object) => {
    if (!object.isMesh || !object.geometry) return;
    const position = object.geometry.getAttribute("position");
    if (position) verts += position.count;
    tris += object.geometry.index ? object.geometry.index.count / 3 : (position?.count ?? 0) / 3;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      for (const key of ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "emissiveMap"]) {
        const image = material[key]?.image;
        if (image?.width && image?.height) images.add(image);
      }
    }
  });
  let tex = 0;
  for (const image of images) tex += image.width * image.height * 4;
  return { tris, verts, tex };
}

function disposeTree(object) {
  object.traverse((child) => {
    child.geometry?.dispose();
    const materials = child.material
      ? (Array.isArray(child.material) ? child.material : [child.material])
      : [];
    for (const material of materials) {
      for (const key in material) {
        if (material[key]?.isTexture) material[key].dispose();
      }
      material.dispose?.();
    }
  });
}

export function createViewport(container, hooks) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x1c2430);
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 500);
  camera.up.set(0, 0, 1);
  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.target.set(0, 0, 1.2);

  const grid = new THREE.GridHelper(20, 20, 0x3d4654, 0x2a313c);
  grid.rotation.x = Math.PI / 2;
  scene.add(grid);
  scene.add(new THREE.AxesHelper(1));

  const content = new THREE.Group();
  scene.add(content);
  const lights = new THREE.Group();
  scene.add(lights);

  const dummy = new THREE.Object3D();
  scene.add(dummy);
  const gizmo = new TransformControls(camera, renderer.domElement);
  scene.add(gizmo.getHelper());

  const loader = new GLTFLoader();
  const objects = new Map();
  const selectionBox = new THREE.BoxHelper(new THREE.Object3D(), 0xe0a45c);
  selectionBox.visible = false;
  scene.add(selectionBox);

  const state = {
    doc: null,
    root: null,
    selected: null,
    mode: "translate",
    space: "local",
    generation: 0,
    camKey: "",
    dragging: false,
    rotateOffset: new THREE.Quaternion(),
    startWorldPos: new THREE.Vector3(),
    startWorldQuat: new THREE.Quaternion(),
    startWorldScale: new THREE.Vector3(1, 1, 1),
    startParentQuat: new THREE.Quaternion(),
    rotationCenter: "local",
    positionStep: 0.5,
    rotationStep: 5,
    orbitPivot: new THREE.Vector3(),
    orbitOffset: new THREE.Vector3(),
    startDummyQuat: new THREE.Quaternion(),
  };

  let shiftDown = false;
  window.addEventListener("keydown", (event) => {
    if (event.key === "Shift") shiftDown = true;
  });
  window.addEventListener("keyup", (event) => {
    if (event.key === "Shift") shiftDown = false;
  });
  window.addEventListener("blur", () => {
    shiftDown = false;
  });

  function jsonBase() {
    return new URL(hooks.jsonPath() || "scene.json", hooks.repoRoot());
  }

  function modelUrl(reference) {
    const absolute = new URL(reference, jsonBase());
    const root = new URL(hooks.repoRoot());
    if (absolute.origin !== root.origin) return absolute.href;
    const path = decodeURIComponent(absolute.pathname.replace(/^\//, ""));
    return new URL(`api/raw?path=${encodeURIComponent(path)}`, root).href;
  }

  function selectedObject() {
    return state.selected ? objects.get(state.selected) : null;
  }

  function writeTransform(object, node) {
    const transform = ensureTransform(node);
    transform.Position = object.position.toArray().map(round);
    transform.Rotation = object.quaternion.toArray().map(round);
    transform.Scale = object.scale.toArray().map(round);
    hooks.onTransform();
  }

  function composeIntoParent(object, worldPos, worldQuat, worldScale) {
    object.parent.updateWorldMatrix(true, false);
    const world = new THREE.Matrix4().compose(worldPos, worldQuat, worldScale);
    const local = new THREE.Matrix4().copy(object.parent.matrixWorld).invert().multiply(world);
    local.decompose(object.position, object.quaternion, object.scale);
    object.updateMatrixWorld(true);
  }

  function captureParentGesture(object) {
    object.parent.updateWorldMatrix(true, false);
    object.updateWorldMatrix(true, false);
    const parentQuat = object.parent.getWorldQuaternion(new THREE.Quaternion());
    const childWorld = object.getWorldQuaternion(new THREE.Quaternion());
    state.rotateOffset.copy(parentQuat).invert().multiply(childWorld);
    state.startParentQuat.copy(parentQuat);
    object.getWorldPosition(state.startWorldPos);
    state.startWorldQuat.copy(childWorld);
    object.getWorldScale(state.startWorldScale);
  }

  function applyParentGizmo() {
    const object = selectedObject();
    if (!object) return;
    const worldPos = new THREE.Vector3();
    const worldQuat = new THREE.Quaternion();
    const worldScale = new THREE.Vector3();
    if (state.mode === "translate") {
      worldPos.copy(dummy.position);
      worldQuat.copy(state.startWorldQuat);
      worldScale.copy(state.startWorldScale);
    } else if (state.mode === "rotate") {
      worldPos.copy(state.startWorldPos);
      worldQuat.copy(dummy.quaternion).multiply(state.rotateOffset);
      worldScale.copy(state.startWorldScale);
    } else {
      const origin = state.startWorldPos;
      const parentQuat = state.startParentQuat;
      const start = new THREE.Matrix4().compose(origin, state.startWorldQuat, state.startWorldScale);
      const translation = new THREE.Matrix4().makeTranslation(origin.x, origin.y, origin.z);
      const inverseTranslation = new THREE.Matrix4().makeTranslation(-origin.x, -origin.y, -origin.z);
      const rotation = new THREE.Matrix4().makeRotationFromQuaternion(parentQuat);
      const inverseRotation = new THREE.Matrix4().makeRotationFromQuaternion(parentQuat.clone().invert());
      const scale = new THREE.Matrix4().makeScale(dummy.scale.x, dummy.scale.y, dummy.scale.z);
      const world = translation
        .multiply(rotation)
        .multiply(scale)
        .multiply(inverseRotation)
        .multiply(inverseTranslation)
        .multiply(start);
      world.decompose(worldPos, worldQuat, worldScale);
    }
    composeIntoParent(object, worldPos, worldQuat, worldScale);
  }

  function snapValue(value, step) {
    if (!(step > 0)) return value;
    return Math.round(value / step) * step;
  }

  function snapWorldPosition(object) {
    object.updateWorldMatrix(true, false);
    const worldPos = object.getWorldPosition(new THREE.Vector3());
    const step = state.positionStep;
    worldPos.x = snapValue(worldPos.x, step);
    worldPos.y = snapValue(worldPos.y, step);
    worldPos.z = snapValue(worldPos.z, step);
    const worldQuat = object.getWorldQuaternion(new THREE.Quaternion());
    const worldScale = object.getWorldScale(new THREE.Vector3());
    composeIntoParent(object, worldPos, worldQuat, worldScale);
  }

  function snapEuler(object) {
    const step = state.rotationStep * Math.PI / 180;
    if (state.space === "world") {
      object.updateWorldMatrix(true, false);
      const worldPos = object.getWorldPosition(new THREE.Vector3());
      const worldQuat = object.getWorldQuaternion(new THREE.Quaternion());
      const worldScale = object.getWorldScale(new THREE.Vector3());
      const euler = new THREE.Euler().setFromQuaternion(worldQuat, "XYZ");
      euler.x = snapValue(euler.x, step);
      euler.y = snapValue(euler.y, step);
      euler.z = snapValue(euler.z, step);
      worldQuat.setFromEuler(euler);
      composeIntoParent(object, worldPos, worldQuat, worldScale);
      return;
    }
    const euler = new THREE.Euler().setFromQuaternion(object.quaternion, "XYZ");
    euler.x = snapValue(euler.x, step);
    euler.y = snapValue(euler.y, step);
    euler.z = snapValue(euler.z, step);
    object.quaternion.setFromEuler(euler);
    object.updateMatrixWorld(true);
  }

  function orbiting() {
    return state.mode === "rotate" && state.rotationCenter !== "local";
  }

  function rotationPivot(object) {
    if (state.rotationCenter === "world") return new THREE.Vector3();
    return object.parent.getWorldPosition(new THREE.Vector3());
  }

  function alignDummy(object) {
    object.parent.updateWorldMatrix(true, false);
    object.updateWorldMatrix(true, false);
    dummy.scale.set(1, 1, 1);
    if (orbiting()) dummy.position.copy(rotationPivot(object));
    else dummy.position.setFromMatrixPosition(object.matrixWorld);
    if (state.space === "world") dummy.quaternion.identity();
    else if (state.space === "parent") dummy.quaternion.copy(object.parent.getWorldQuaternion(new THREE.Quaternion()));
    else dummy.quaternion.copy(object.getWorldQuaternion(new THREE.Quaternion()));
    dummy.updateMatrixWorld(true);
  }

  function captureOrbit(object) {
    object.parent.updateWorldMatrix(true, false);
    object.updateWorldMatrix(true, false);
    state.orbitPivot.copy(rotationPivot(object));
    object.getWorldPosition(state.startWorldPos);
    state.orbitOffset.copy(state.startWorldPos).sub(state.orbitPivot);
    object.getWorldQuaternion(state.startWorldQuat);
    object.getWorldScale(state.startWorldScale);
    state.startDummyQuat.copy(dummy.quaternion);
  }

  function applyOrbitRotation() {
    const object = selectedObject();
    if (!object) return;
    const worldDelta = dummy.quaternion.clone().multiply(state.startDummyQuat.clone().invert());
    const worldPos = state.orbitPivot.clone().add(state.orbitOffset.clone().applyQuaternion(worldDelta));
    const worldQuat = worldDelta.clone().multiply(state.startWorldQuat);
    composeIntoParent(object, worldPos, worldQuat, state.startWorldScale);
  }

  function syncDummy(object) {
    alignDummy(object);
  }

  function attachGizmo() {
    const object = selectedObject();
    if (!object) {
      gizmo.detach();
      selectionBox.visible = false;
      return;
    }
    gizmo.setMode(state.mode);
    const useDummy = state.space === "parent" || orbiting();
    if (useDummy) {
      alignDummy(object);
      gizmo.attach(dummy);
      gizmo.setSpace(state.space === "world" ? "world" : "local");
    } else {
      gizmo.attach(object);
      gizmo.setSpace(state.space === "local" ? "local" : "world");
    }
    selectionBox.setFromObject(object);
    selectionBox.visible = true;
  }

  function applyDrag() {
    const object = selectedObject();
    if (!object || !state.dragging) return;
    if (orbiting()) applyOrbitRotation();
    else if (state.space === "parent") applyParentGizmo();
    if (shiftDown && state.mode === "translate") snapWorldPosition(object);
    if (shiftDown && state.mode === "rotate") snapEuler(object);
    writeTransform(object, state.selected);
    selectionBox.setFromObject(object);
  }

  gizmo.addEventListener("objectChange", applyDrag);

  let pressedGizmo = false;
  renderer.domElement.addEventListener("pointerdown", (event) => {
    state.pointerStart = [event.clientX, event.clientY];
    if (event.shiftKey) shiftDown = true;
    pressedGizmo = Boolean(gizmo.axis);
    if (!pressedGizmo) return;
    state.dragging = true;
    orbit.enabled = false;
    hooks.onEditStart?.();
    const object = selectedObject();
    if (!object) return;
    if (orbiting()) captureOrbit(object);
    else if (state.space === "parent") captureParentGesture(object);
  });

  function clearGroup(group) {
    for (const child of [...group.children]) {
      group.remove(child);
      disposeTree(child);
    }
  }

  function addBound(object, node) {
    const [width, depth, height] = node.Bound?.Max ?? [1, 1, 1];
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(width, depth, height),
      new THREE.MeshStandardMaterial({ color: 0x8aa0b8, roughness: 0.7 }),
    );
    mesh.position.z = height / 2;
    mesh.userData.node = node;
    object.add(mesh);
    object.userData.stats = measure(mesh);
  }

  function orientGltf(gltfScene) {
    // glTF is Y-up. +90° about X maps +Y onto fabric +Z, so a base at y = 0 sits on z = 0.
    gltfScene.rotation.x = Math.PI / 2;
    gltfScene.updateMatrix();
    return gltfScene;
  }

  function addModel(object, node, generation) {
    const reference = node.Resource?.sReference;
    if (!reference) {
      if (nodeClass(node) === "P") addBound(object, node);
      return;
    }
    loader.load(modelUrl(reference), (gltf) => {
      if (generation !== state.generation) return;
      gltf.scene.traverse((child) => {
        child.userData.node = node;
      });
      orientGltf(gltf.scene);
      object.add(gltf.scene);
      object.userData.stats = measure(gltf.scene);
      if (state.selected === node) selectionBox.setFromObject(object);
      hooks.onStats();
    }, undefined, () => {
      if (generation !== state.generation) return;
      if (nodeClass(node) === "P") addBound(object, node);
      hooks.onStats();
    });
  }

  function addSceneLight(object, node) {
    const color = parseColor(node.fColor);
    const brightness = Number(node.fBrightness ?? 1);
    if (node.sKind === "directional") {
      const bulb = new THREE.DirectionalLight(color, brightness);
      bulb.position.set(-4, 0, 0);
      const target = new THREE.Object3D();
      object.add(bulb, target);
      bulb.target = target;
      const arrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), 1.2, color);
      arrow.raycast = () => {};
      object.add(arrow);
      return;
    }
    object.add(new THREE.PointLight(color, brightness, 0, 2));
    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(0.08, 12, 8),
      new THREE.MeshBasicMaterial({ color }),
    );
    marker.userData.node = node;
    object.add(marker);
  }

  function buildNode(node, parent, generation) {
    const object = new THREE.Group();
    object.name = node.Name || nodeId(node);
    const transform = node.Transform;
    object.position.fromArray(transform?.Position ?? [0, 0, 0]);
    object.quaternion.fromArray(transform?.Rotation ?? [0, 0, 0, 1]);
    object.scale.fromArray(transform?.Scale ?? [1, 1, 1]);
    object.userData.node = node;
    object.userData.stats = { tris: 0, verts: 0, tex: 0 };
    parent.add(object);
    objects.set(node, object);
    const cls = nodeClass(node);
    if (cls === "P" || cls === "T") addModel(object, node, generation);
    if (cls === "L") addSceneLight(object, node);
    for (const child of node.aChildren ?? []) buildNode(child, object, generation);
  }

  function showPrimary(doc) {
    clearGroup(lights);
    const primary = doc.Primary ?? {};
    renderer.setClearColor(parseColor(primary.rgbBackground, 0x1c2430));
    if (primary.Ambient) {
      lights.add(new THREE.AmbientLight(
        parseColor(primary.Ambient.fColor),
        Number(primary.Ambient.fBrightness ?? 0.3),
      ));
    } else {
      lights.add(new THREE.AmbientLight(0xffffff, 0.35));
    }
    const directional = primary.Directional;
    if (!directional) return;
    const travel = new THREE.Vector3(1, 0, 0).applyQuaternion(
      new THREE.Quaternion().fromArray(directional.Rotation ?? [0, 0, 0, 1]),
    );
    const sun = new THREE.DirectionalLight(
      parseColor(directional.fColor, 0xfff4e0),
      Number(directional.fBrightness ?? 0.9),
    );
    sun.position.copy(travel).multiplyScalar(-8);
    sun.target.position.set(0, 0, 0);
    lights.add(sun, sun.target);
  }

  function applyCamera(cameraNode, force) {
    const key = JSON.stringify(cameraNode ?? null);
    if (!force && key === state.camKey) return;
    state.camKey = key;
    const position = cameraNode?.Position ?? [-4, 0, 1.2];
    const rotation = cameraNode?.Rotation ?? [0, 0, 0, 1];
    const fabric = new THREE.Quaternion().fromArray(rotation);
    camera.up.copy(new THREE.Vector3(0, 0, 1).applyQuaternion(fabric));
    camera.position.fromArray(position);
    const forward = new THREE.Vector3(1, 0, 0).applyQuaternion(fabric);
    orbit.target.copy(camera.position).addScaledVector(forward, 4);
    orbit.update();
  }

  function findById(id) {
    let found = null;
    walk(state.root, (node) => {
      if (nodeId(node) === id) found = node;
    });
    return found;
  }

  function setDocument(doc, options = {}) {
    state.doc = doc;
    state.root = doc?.Data?.Scene ?? null;
    const previous = options.keepSelection ? nodeId(state.selected) : "";
    state.generation += 1;
    objects.clear();
    clearGroup(content);
    gizmo.detach();
    selectionBox.visible = false;
    showPrimary(doc ?? {});
    if (!state.root) return;
    buildNode(state.root, content, state.generation);
    applyCamera(doc.Primary?.Camera, options.forceCamera === true);
    state.selected = previous ? findById(previous) : state.root;
    attachGizmo();
  }

  function select(node) {
    state.selected = node && objects.has(node) ? node : null;
    attachGizmo();
  }

  function setMode(mode) {
    state.mode = mode;
    attachGizmo();
  }

  function setSpace(space) {
    state.space = space;
    attachGizmo();
  }

  function reparent(node, parentNode) {
    const object = objects.get(node);
    const parent = objects.get(parentNode);
    if (!object || !parent || node === state.root) return false;
    scene.updateMatrixWorld(true);
    parent.attach(object);
    writeTransform(object, node);
    attachGizmo();
    return true;
  }

  function ownStats(node) {
    return objects.get(node)?.userData.stats ?? { tris: 0, verts: 0, tex: 0 };
  }

  function totalStats(node) {
    const total = { ...ownStats(node) };
    for (const child of node?.aChildren ?? []) {
      const childTotal = totalStats(child);
      total.tris += childTotal.tris;
      total.verts += childTotal.verts;
      total.tex += childTotal.tex;
    }
    return total;
  }

  renderer.domElement.addEventListener("pointerup", (event) => {
    const start = state.pointerStart;
    const usedGizmo = pressedGizmo;
    pressedGizmo = false;
    state.dragging = false;
    state.pointerStart = null;
    orbit.enabled = true;
    if (!start || usedGizmo) return;
    const [x, y] = start;
    if ((event.clientX - x) ** 2 + (event.clientY - y) ** 2 > 9) return;
    const rect = renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(content.children, true);
    for (const hit of hits) {
      let current = hit.object;
      while (current && !current.userData.node) current = current.parent;
      if (current?.userData.node) {
        hooks.onPick(current.userData.node);
        return;
      }
    }
  });

  function resize() {
    const width = container.clientWidth || 1;
    const height = container.clientHeight || 1;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  }
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();

  function frame() {
    requestAnimationFrame(frame);
    const object = selectedObject();
    if (object && selectionBox.visible) selectionBox.setFromObject(object);
    orbit.update();
    renderer.render(scene, camera);
  }
  frame();

  const thumbRenderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true,
  });
  thumbRenderer.setSize(96, 96, false);
  thumbRenderer.outputColorSpace = THREE.SRGBColorSpace;
  const thumbLoader = new GLTFLoader();

  function thumbnail(reference) {
    return new Promise((resolve) => {
      thumbLoader.load(modelUrl(reference), (gltf) => {
        const thumbScene = new THREE.Scene();
        orientGltf(gltf.scene);
        thumbScene.add(gltf.scene);
        const box = new THREE.Box3().setFromObject(gltf.scene);
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3()).length() || 1;
        const thumbCamera = new THREE.PerspectiveCamera(30, 1, 0.01, size * 20);
        thumbCamera.up.set(0, 0, 1);
        thumbCamera.position.set(center.x + size, center.y - size, center.z + size * 0.7);
        thumbCamera.lookAt(center);
        thumbScene.add(new THREE.AmbientLight(0xffffff, 0.7));
        const sun = new THREE.DirectionalLight(0xffffff, 1.2);
        sun.position.set(size, -size, size * 2);
        thumbScene.add(sun);
        thumbRenderer.render(thumbScene, thumbCamera);
        const url = thumbRenderer.domElement.toDataURL("image/png");
        disposeTree(gltf.scene);
        resolve(url);
      }, undefined, () => resolve(""));
    });
  }

  function readPose(node) {
    const object = objects.get(node);
    const transform = node?.Transform ?? {};
    if (!object || state.space !== "world") {
      return {
        space: state.space,
        position: [...(object ? object.position.toArray() : transform.Position ?? [0, 0, 0])],
        quaternion: [...(object ? object.quaternion.toArray() : transform.Rotation ?? [0, 0, 0, 1])],
        scale: [...(object ? object.scale.toArray() : transform.Scale ?? [1, 1, 1])],
      };
    }
    object.updateWorldMatrix(true, false);
    return {
      space: "world",
      position: object.getWorldPosition(new THREE.Vector3()).toArray(),
      quaternion: object.getWorldQuaternion(new THREE.Quaternion()).toArray(),
      scale: object.getWorldScale(new THREE.Vector3()).toArray(),
    };
  }

  function writePose(node, pose) {
    const object = objects.get(node);
    if (!object) return false;
    if ([...pose.position, ...pose.quaternion, ...pose.scale].some((value) => !Number.isFinite(value))) return false;
    const position = new THREE.Vector3().fromArray(pose.position);
    const quaternion = new THREE.Quaternion().fromArray(pose.quaternion).normalize();
    const scale = new THREE.Vector3().fromArray(pose.scale);
    if (state.space === "world") composeIntoParent(object, position, quaternion, scale);
    else {
      object.position.copy(position);
      object.quaternion.copy(quaternion);
      object.scale.copy(scale);
      object.updateMatrixWorld(true);
    }
    writeTransform(object, node);
    if (state.selected === node) {
      selectionBox.setFromObject(object);
      if (state.space === "parent") syncDummy(object);
      attachGizmo();
    }
    return true;
  }

  function setRotationCenter(center) {
    state.rotationCenter = center;
    attachGizmo();
  }

  function setSnapSteps(positionStep, rotationStep) {
    if (positionStep > 0) state.positionStep = positionStep;
    if (rotationStep > 0) state.rotationStep = rotationStep;
  }

  function pullTransforms(root) {
    walk(root, (node) => {
      const object = objects.get(node);
      if (!object) return;
      const transform = ensureTransform(node);
      transform.Position = object.position.toArray().map(round);
      transform.Rotation = object.quaternion.toArray().map(round);
      transform.Scale = object.scale.toArray().map(round);
    });
  }

  return {
    setDocument,
    select,
    setMode,
    setSpace,
    reparent,
    ownStats,
    totalStats,
    thumbnail,
    resize,
    readPose,
    writePose,
    pullTransforms,
    setRotationCenter,
    setSnapSteps,
  };
}
