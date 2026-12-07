import { BRANCH, REPO } from "./config.js";
import {
  allocId,
  blankFabric,
  contains,
  detach,
  findParent,
  listDir,
  nodeClass,
  nodeId,
  safeJsonPath,
  sceneOf,
  stripComments,
  restoreComments,
  ensureTransform,
  toReference,
  walk,
} from "./fabric.js";
import { createViewport } from "./viewport.js";
import * as THREE from "three";

const fileSelect = document.querySelector("#file");
const jsonBox = document.querySelector("#json");
const inspector = document.querySelector("#inspector");
const hideCommentsInput = document.querySelector("#hide-comments-input");
const hideCommentsLabel = document.querySelector("#hide-comments");
const tree = document.querySelector("#tree");
const grid = document.querySelector("#grid");
const crumbs = document.querySelector("#crumbs");
const status = document.querySelector("#status");
const statsPanel = document.querySelector("#stats-panel");

const state = {
  paths: [],
  assets: [],
  assetDir: "assets",
  path: "",
  doc: null,
  selected: null,
  dirty: false,
  suppress: false,
  showStats: false,
  thumbnails: new Map(),
  panel: "json",
  hideComments: true,
  rotationDisplay: "quaternion",
  space: "local",
  editingField: false,
};

const view = createViewport(document.querySelector("#view"), {
  repoRoot: () => new URL("../", import.meta.url),
  jsonPath: () => state.path || "scene.json",
  onTransform: () => noteSceneChange(),
  onPick: (node) => select(node, "view"),
  onStats: () => renderStats(),
  onEditStart: () => checkpoint(),
});

const notice = document.querySelector("#notice");

function setStatus(text) {
  status.textContent = text;
}

let noticeTimer = 0;

function notify(message) {
  window.clearTimeout(noticeTimer);
  notice.replaceChildren();
  const text = document.createElement("span");
  text.textContent = message;
  notice.append(text);
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "Dismiss";
  close.addEventListener("click", () => {
    window.clearTimeout(noticeTimer);
    notice.hidden = true;
  });
  notice.append(close);
  notice.hidden = false;
  noticeTimer = window.setTimeout(() => {
    notice.hidden = true;
  }, 10000);
}

function markDirty() {
  state.dirty = true;
  setStatus(`Editing ${state.path || "untitled"}`);
}

function publishDocument() {
  window.clearTimeout(jsonBox.timer);
  if (state.doc) view.pullTransforms(sceneOf(state.doc));
  state.suppress = true;
  jsonBox.value = JSON.stringify(state.hideComments ? stripComments(state.doc) : state.doc, null, 3);
  state.suppress = false;
  if (state.panel === "json") revealSelection(false);
}

function writeJson() {
  publishDocument();
}

function noteSceneChange() {
  publishDocument();
  markDirty();
  renderTree();
  renderStats();
  renderInspector();
  updateHistoryButtons();
}

const history = [];
let historyAt = -1;
let applyingHistory = false;

function resetHistory() {
  history.length = 0;
  historyAt = -1;
  if (state.doc) {
    history.push(JSON.stringify(state.doc));
    historyAt = 0;
  }
  updateHistoryButtons();
}

function checkpoint() {
  if (applyingHistory || !state.doc) return;
  const snap = JSON.stringify(state.doc);
  if (history[historyAt] === snap) {
    if (historyAt < history.length - 1) history.splice(historyAt + 1);
  } else {
    history.splice(historyAt + 1);
    history.push(snap);
    historyAt = history.length - 1;
    if (history.length > 80) {
      history.shift();
      historyAt -= 1;
    }
  }
  updateHistoryButtons();
}

function applyHistory() {
  const doc = JSON.parse(history[historyAt]);
  const selectedId = nodeId(state.selected);
  applyingHistory = true;
  state.doc = doc;
  view.setDocument(doc, { keepSelection: false });
  let selected = sceneOf(doc);
  walk(sceneOf(doc), (node) => {
    if (nodeId(node) === selectedId) selected = node;
  });
  select(selected, "history");
  publishDocument();
  markDirty();
  applyingHistory = false;
  updateHistoryButtons();
}

function canUndo() {
  if (!state.doc || historyAt < 0) return false;
  if (JSON.stringify(state.doc) !== history[historyAt]) return true;
  return historyAt > 0;
}

function undo() {
  if (!canUndo()) return;
  const snap = JSON.stringify(state.doc);
  if (history[historyAt] !== snap) {
    history.splice(historyAt + 1);
    history.push(snap);
  } else {
    historyAt -= 1;
  }
  applyHistory();
}

function redo() {
  if (historyAt >= history.length - 1) return;
  historyAt += 1;
  applyHistory();
}

function updateHistoryButtons() {
  const undoButton = document.querySelector("#undo");
  const redoButton = document.querySelector("#redo");
  if (undoButton) undoButton.disabled = !canUndo();
  if (redoButton) redoButton.disabled = historyAt >= history.length - 1;
}

function deleteNode(node) {
  const root = sceneOf(state.doc);
  if (!node || !root || node === root) {
    setStatus("The root cannot be deleted");
    return;
  }
  checkpoint();
  const parent = findParent(root, node) || root;
  detach(root, node);
  view.setDocument(state.doc, { keepSelection: false });
  select(parent, "tree");
  noteSceneChange();
}

function liveNode(node) {
  const id = nodeId(node);
  if (!id) return node;
  let found = node;
  walk(sceneOf(state.doc), (current) => {
    if (nodeId(current) === id) found = current;
  });
  return found;
}

function commitPose(node, partial) {
  const current = liveNode(node);
  const pose = { ...view.readPose(current), ...partial };
  state.selected = current;
  state.editingField = true;
  let applied = false;
  try {
    applied = view.writePose(current, pose);
  } finally {
    state.editingField = false;
  }
  if (applied) return;
  const transform = ensureTransform(current);
  transform.Position = pose.position.map((value) => round(value, 4));
  transform.Rotation = pose.quaternion.map((value) => round(value, 4));
  transform.Scale = pose.scale.map((value) => round(value, 4));
  noteSceneChange();
}

function revealSelection(highlight) {
  if (state.panel !== "json" || !state.selected) return;
  const needle = `"Self": "${nodeId(state.selected)}"`;
  const index = jsonBox.value.indexOf(needle);
  if (index < 0) return;
  const line = jsonBox.value.slice(0, index).split("\n").length - 1;
  const lineHeight = parseFloat(getComputedStyle(jsonBox).lineHeight) || 18;
  jsonBox.scrollTop = Math.max(0, line * lineHeight - jsonBox.clientHeight * 0.25);
  if (highlight) jsonBox.setSelectionRange(index, index + needle.length);
}

function confirmDiscard() {
  return !state.dirty || window.confirm("Discard unsaved edits?");
}

async function repoPaths() {
  try {
    const response = await fetch("/api/tree", { cache: "no-store" });
    if (response.ok) return (await response.json()).paths ?? [];
  } catch {
    // The static page lists the public repository until the Worker is deployed.
  }
  for (const ref of [BRANCH, "main"]) {
    const response = await fetch(`https://api.github.com/repos/${REPO}/git/trees/${ref}?recursive=1`);
    if (!response.ok) continue;
    const data = await response.json();
    return (data.tree ?? []).filter((item) => item.type === "blob").map((item) => item.path);
  }
  return [];
}

async function readFile(path) {
  const fromRepo = await fetch(`/api/file?path=${encodeURIComponent(path)}`, { cache: "no-store" });
  if (fromRepo.ok) return fromRepo.text();
  let response = await fetch(`https://raw.githubusercontent.com/${REPO}/${BRANCH}/${path}`, { cache: "no-store" });
  if (!response.ok) {
    response = await fetch(`https://raw.githubusercontent.com/${REPO}/main/${path}`, { cache: "no-store" });
  }
  if (!response.ok) throw new Error(`Could not load ${path}`);
  return response.text();
}

function jsonChoices() {
  return state.paths
    .filter((path) => path.endsWith(".json") && !path.startsWith("editor/"))
    .sort((a, b) => a.localeCompare(b));
}

function fillFiles() {
  const selected = state.path;
  fileSelect.replaceChildren();
  for (const path of jsonChoices()) {
    const option = document.createElement("option");
    option.value = path;
    option.textContent = path;
    fileSelect.appendChild(option);
  }
  if (selected && [...fileSelect.options].some((option) => option.value === selected)) {
    fileSelect.value = selected;
  }
}

const savedInSession = new Set();

function rememberSaved(path) {
  if (!path) return;
  savedInSession.add(path);
  if (!state.paths.includes(path)) state.paths.push(path);
  state.assets = state.paths.filter((item) => /\.(json|wasm|glb|gltf)$/i.test(item) && !item.startsWith("editor/") && !item.startsWith("worker/"));
  fillFiles();
}

function renderTree() {
  const root = sceneOf(state.doc);
  tree.replaceChildren();
  if (!root) {
    tree.textContent = "This file has no Data.Scene.";
    return;
  }
  tree.append(renderNode(root, 0));
}

function renderNode(node, depth) {
  const row = document.createElement("div");
  row.className = "node";
  if (node === state.selected) row.classList.add("selected");
  row.style.paddingLeft = `${8 + depth * 14}px`;
  row.draggable = node !== sceneOf(state.doc);
  row.dataset.id = nodeId(node);
  const cls = document.createElement("span");
  cls.className = "cls";
  cls.textContent = nodeClass(node) || "?";
  const label = document.createElement("span");
  label.textContent = node.Name || nodeId(node);
  row.append(cls, label);
  if (node !== sceneOf(state.doc)) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "node-delete";
    remove.textContent = "Delete";
    remove.addEventListener("click", (event) => {
      event.stopPropagation();
      deleteNode(node);
    });
    row.append(remove);
  }
  row.addEventListener("click", () => select(node, "tree"));
  row.addEventListener("dragstart", (event) => {
    event.dataTransfer.setData("application/x-fabric-node", nodeId(node));
    event.dataTransfer.effectAllowed = "move";
  });
  row.addEventListener("dragover", (event) => {
    event.preventDefault();
    row.classList.add("drop");
  });
  row.addEventListener("dragleave", () => row.classList.remove("drop"));
  row.addEventListener("drop", (event) => {
    event.preventDefault();
    row.classList.remove("drop");
    acceptDrop(node, event);
  });
  const wrap = document.createElement("div");
  wrap.append(row);
  for (const child of node.aChildren ?? []) wrap.append(renderNode(child, depth + 1));
  return wrap;
}

function acceptDrop(parentNode, event) {
  const asset = event.dataTransfer.getData("application/x-fabric-asset");
  if (asset) {
    addAsset(asset, parentNode);
    return;
  }
  const id = event.dataTransfer.getData("application/x-fabric-node");
  if (!id) return;
  let node = null;
  walk(sceneOf(state.doc), (current) => {
    if (nodeId(current) === id) node = current;
  });
  if (!node || node === parentNode || contains(node, parentNode)) return;
  moveNode(node, parentNode);
}

function moveNode(node, parentNode) {
  checkpoint();
  const root = sceneOf(state.doc);
  detach(root, node);
  if (!parentNode.aChildren) parentNode.aChildren = [];
  parentNode.aChildren.push(node);
  if (!view.reparent(node, parentNode)) noteSceneChange();
  select(node, "tree");
}

function select(node, source) {
  state.selected = node;
  view.select(node);
  renderTree();
  renderStats();
  renderInspector();
  if (state.panel === "json") revealSelection(source !== "json");
  setStatus(`${node.Name || "Node"} ${nodeId(node)}`);
}

function round(value, places) {
  const factor = 10 ** places;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function eulerDegrees(quaternion) {
  const euler = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().fromArray(quaternion), "XYZ");
  return [euler.x, euler.y, euler.z].map((radian) => radian * 180 / Math.PI);
}

function quaternionFromEuler(degrees) {
  const euler = new THREE.Euler(
    degrees[0] * Math.PI / 180,
    degrees[1] * Math.PI / 180,
    degrees[2] * Math.PI / 180,
    "XYZ",
  );
  return new THREE.Quaternion().setFromEuler(euler).toArray();
}

const FRAME_LABEL = { local: "Local", parent: "Parent", world: "World" };

function renderInspector(force) {
  if (!force && (state.editingField || inspector.contains(document.activeElement))) return;
  inspector.replaceChildren();
  const node = state.selected;
  if (!node) {
    inspector.textContent = "Select an object.";
    return;
  }
  const pose = view.readPose(node);
  const frame = document.createElement("div");
  frame.className = `frame-banner ${pose.space}`;
  const title = document.createElement("div");
  title.textContent = `${FRAME_LABEL[pose.space] || pose.space} frame`;
  const note = document.createElement("p");
  note.className = "frame-note";
  note.textContent = "Edits are stored as the node's local transform.";
  frame.append(title, note);
  inspector.append(frame);

  const fields = document.createElement("div");
  fields.className = "fields";
  fields.append(textField("Name", node.Name || "", (value) => {
    node.Name = value;
    noteSceneChange();
  }));
  fields.append(readOnlyField("Id", nodeId(node)));
  if (node.Resource) {
    fields.append(textField("Model", node.Resource.sReference || "", (value) => {
      node.Resource.sReference = value;
      view.setDocument(state.doc, { keepSelection: true });
      noteSceneChange();
    }));
  }
  if (nodeClass(node) === "L") {
    fields.append(textField("Brightness", String(node.fBrightness ?? 1), (value) => {
      node.fBrightness = Number(value);
      view.setDocument(state.doc, { keepSelection: true });
      noteSceneChange();
    }));
    fields.append(textField("Color", node.fColor || "FFFFFF", (value) => {
      node.fColor = value;
      view.setDocument(state.doc, { keepSelection: true });
      noteSceneChange();
    }));
  }
  inspector.append(fields);

  inspector.append(vectorFields("Position", pose.position, 3, (position) => {
    commitPose(node, { position });
  }, [0, 0, 0]));
  inspector.append(rotationFields(pose, (quaternion) => {
    commitPose(node, { quaternion });
  }));
  inspector.append(vectorFields("Scale", pose.scale, 3, (scale) => {
    commitPose(node, { scale });
  }, [1, 1, 1]));
}

function readOnlyField(label, value) {
  const wrap = document.createElement("label");
  wrap.textContent = label;
  const input = document.createElement("input");
  input.value = value;
  input.readOnly = true;
  wrap.append(input);
  return wrap;
}

function textField(label, value, onCommit) {
  const wrap = document.createElement("label");
  wrap.textContent = label;
  const input = document.createElement("input");
  input.value = value;
  input.addEventListener("change", () => onCommit(input.value));
  wrap.append(input);
  return wrap;
}

function vectorFields(title, values, count, onCommit, defaults) {
  const block = document.createElement("div");
  const head = document.createElement("div");
  head.className = "vec-head";
  const heading = document.createElement("strong");
  heading.textContent = title;
  const resetAll = document.createElement("button");
  resetAll.type = "button";
  resetAll.tabIndex = -1;
  resetAll.textContent = "Reset";
  head.append(heading, resetAll);
  const grid = document.createElement("div");
  grid.className = "vec";
  const labels = ["X", "Y", "Z", "W"];
  const axes = ["axis-x", "axis-y", "axis-z", "axis-w"];
  const next = values.slice(0, count).map((value) => round(value, 4));
  const inputs = [];
  const commitAt = (index, value) => {
    next[index] = value;
    inputs[index].value = String(value);
    onCommit(next.slice());
  };
  resetAll.addEventListener("click", () => {
    for (let index = 0; index < count; index += 1) {
      next[index] = defaults[index];
      inputs[index].value = String(defaults[index]);
    }
    onCommit(defaults.slice());
  });
  for (let index = 0; index < count; index += 1) {
    const name = document.createElement("span");
    name.className = axes[index];
    name.textContent = labels[index];
    const input = document.createElement("input");
    input.type = "number";
    input.step = "any";
    input.value = String(next[index]);
    inputs.push(input);
    const commit = () => {
      const raw = input.value.trim();
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(raw)) return;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) return;
      const current = inputs.map((field, fieldIndex) => {
        if (fieldIndex === index) return parsed;
        const text = field.value.trim();
        if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) return next[fieldIndex];
        const number = Number(text);
        return Number.isFinite(number) ? number : next[fieldIndex];
      });
      current.forEach((value, fieldIndex) => {
        next[fieldIndex] = value;
      });
      onCommit(current);
    };
    input.addEventListener("input", commit);
    input.addEventListener("change", commit);
    const resetOne = document.createElement("button");
    resetOne.type = "button";
    resetOne.tabIndex = -1;
    resetOne.textContent = "Reset";
    resetOne.addEventListener("click", () => commitAt(index, defaults[index]));
    grid.append(name, input, resetOne);
  }
  block.append(head, grid);
  return block;
}

function rotationFields(pose, onCommit) {
  const block = document.createElement("div");
  const row = document.createElement("div");
  row.className = "side-bar";
  const heading = document.createElement("strong");
  heading.textContent = "Rotation";
  for (const [id, label] of [["quaternion", "Quaternion"], ["euler", "Euler °"]]) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.classList.toggle("active", state.rotationDisplay === id);
    button.addEventListener("click", () => {
      state.rotationDisplay = id;
      inspector.blur();
      renderInspector(true);
    });
    row.append(button);
  }
  block.append(heading, row);
  if (state.rotationDisplay === "euler") {
    block.append(vectorFields("XYZ degrees", eulerDegrees(pose.quaternion), 3, (degrees) => {
      onCommit(quaternionFromEuler(degrees));
    }, [0, 0, 0]));
  } else {
    block.append(vectorFields("XYZW", pose.quaternion, 4, (quaternion) => {
      onCommit(quaternion);
    }, [0, 0, 0, 1]));
  }
  return block;
}

function renderStats() {
  if (!state.showStats || !state.selected) {
    statsPanel.hidden = true;
    return;
  }
  const own = view.ownStats(state.selected);
  const total = view.totalStats(state.selected);
  statsPanel.hidden = false;
  statsPanel.replaceChildren(statBlock("This node", own), statBlock("With descendants", total));
}

function statBlock(title, stats) {
  const block = document.createElement("div");
  const heading = document.createElement("strong");
  heading.textContent = title;
  block.append(heading);
  for (const line of [
    `${Math.round(stats.tris).toLocaleString()} tris`,
    `${Math.round(stats.verts).toLocaleString()} verts`,
    `${formatBytes(stats.tex)} textures`,
  ]) {
    const row = document.createElement("div");
    row.textContent = line;
    block.append(row);
  }
  return block;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

function openDocument(doc, path, forceCamera, loadedFromRepo) {
  state.doc = doc;
  state.path = path;
  state.loadedFromRepo = loadedFromRepo === true;
  state.replaceConfirmed = null;
  state.selected = sceneOf(doc);
  state.dirty = false;
  fillFiles();
  writeJson();
  view.setDocument(doc, { forceCamera, keepSelection: false });
  renderTree();
  renderAssets();
  if (state.selected) select(state.selected, "load");
  setStatus(`Loaded ${path}`);
  resetHistory();
}

async function loadPath(path) {
  const text = await readFile(path);
  const doc = JSON.parse(text);
  if (!sceneOf(doc)) throw new Error(`${path} has no Data.Scene`);
  openDocument(doc, path, true, true);
}

function addNode(node, parentNode) {
  checkpoint();
  const root = sceneOf(state.doc);
  const parent = parentNode || state.selected || root;
  if (!parent.aChildren) parent.aChildren = [];
  parent.aChildren.push(node);
  view.setDocument(state.doc, { keepSelection: false });
  select(node, "tree");
  noteSceneChange();
}

function addAsset(assetPath, parentNode) {
  const root = sceneOf(state.doc);
  if (!root) return;
  const reference = toReference(state.path || "scene.json", assetPath);
  if (reference.length > 127) {
    setStatus(`${reference} is longer than the 127 character model path limit`);
    return;
  }
  const name = assetPath.split("/").pop().replace(/\.glb$/i, "");
  addNode({
    Head: { Self: allocId(root, "P") },
    Name: name,
    Resource: { sReference: reference },
    Transform: {
      Position: [0, 0, 0],
      Rotation: [0, 0, 0, 1],
      Scale: [1, 1, 1],
    },
  }, parentNode);
}

function addLight(kind) {
  const root = sceneOf(state.doc);
  if (!root) return;
  addNode({
    Head: { Self: allocId(root, "L") },
    Name: kind === "directional" ? "Directional light" : "Point light",
    sKind: kind,
    fBrightness: kind === "point" ? 2 : 1,
    fColor: "FFFFFF",
    Transform: {
      Position: kind === "point" ? [1, -1, 2] : [0, 0, 2],
      Rotation: [0, 0, 0, 1],
      Scale: [1, 1, 1],
    },
  });
}

function renderCrumbs() {
  crumbs.replaceChildren();
  const root = document.createElement("button");
  root.type = "button";
  root.textContent = BRANCH;
  root.addEventListener("click", () => {
    state.assetDir = "";
    renderAssets();
  });
  crumbs.append(root);
  if (!state.assetDir) return;
  const parts = state.assetDir.split("/");
  parts.forEach((part, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = part;
    button.addEventListener("click", () => {
      state.assetDir = parts.slice(0, index + 1).join("/");
      renderAssets();
    });
    crumbs.append(button);
  });
}

function openListedFile(file) {
  const lower = file.toLowerCase();
  if (lower.endsWith(".glb") || lower.endsWith(".gltf")) {
    addAsset(file);
    return;
  }
  if (lower.endsWith(".json")) {
    if (!confirmDiscard()) return;
    loadPath(file).catch((error) => setStatus(error.message));
    return;
  }
  setStatus(`${file} is on ${BRANCH}`);
}

function renderAssets() {
  renderCrumbs();
  const { folders, files } = listDir(state.assets, state.assetDir);
  grid.replaceChildren();
  for (const folder of folders) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "asset folder";
    button.textContent = folder.split("/").pop();
    button.addEventListener("click", () => {
      state.assetDir = folder;
      renderAssets();
    });
    grid.append(button);
  }
  for (const file of files) {
    const lower = file.toLowerCase();
    const card = document.createElement("button");
    card.type = "button";
    card.className = "asset";
    card.draggable = lower.endsWith(".glb") || lower.endsWith(".gltf");
    const img = document.createElement("img");
    img.alt = "";
    const cached = state.thumbnails.get(file);
    if (cached) img.src = cached;
    const name = document.createElement("span");
    name.textContent = file.split("/").pop();
    card.append(img, name);
    card.addEventListener("click", () => openListedFile(file));
    card.addEventListener("dragstart", (event) => {
      if (!card.draggable) return;
      event.dataTransfer.setData("application/x-fabric-asset", file);
    });
    grid.append(card);
    if (!cached && card.draggable) {
      const reference = toReference(state.path || "scene.json", file);
      view.thumbnail(reference).then((url) => {
        if (!url) return;
        state.thumbnails.set(file, url);
        img.src = url;
      });
    }
  }
}

async function refreshListing() {
  const listed = await repoPaths();
  for (const path of savedInSession) {
    if (!listed.includes(path)) listed.push(path);
  }
  state.paths = listed;
  state.assets = state.paths.filter((path) => /\.(json|wasm|glb|gltf)$/i.test(path) && !path.startsWith("editor/") && !path.startsWith("worker/"));
  fillFiles();
  renderAssets();
}

function download(path, content) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
  link.href = url;
  link.download = path.split("/").pop();
  link.click();
  URL.revokeObjectURL(url);
}

async function fileExists(path) {
  if (state.paths.includes(path) || savedInSession.has(path)) return true;
  const response = await fetch(`/api/file?path=${encodeURIComponent(path)}`, { cache: "no-store" });
  return response.ok;
}

function confirmReplace(path) {
  return window.confirm(`${path} already exists on ${BRANCH}. Saving will replace that file. Continue?`);
}

function directoryOf(path) {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

function repoPathFrom(reference, jsonPath) {
  const stack = directoryOf(jsonPath).split("/").filter(Boolean);
  for (const part of reference.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

function retargetReference(reference, fromPath, toPath) {
  if (typeof reference !== "string" || !reference || /^(https?:|data:|blob:)/i.test(reference)) return reference;
  return toReference(toPath, repoPathFrom(reference, fromPath || toPath));
}

function retargetDocument(doc, fromPath, toPath) {
  walk(sceneOf(doc), (node) => {
    if (typeof node.Resource?.sReference === "string") {
      node.Resource.sReference = retargetReference(node.Resource.sReference, fromPath, toPath);
    }
  });
  if (Array.isArray(doc.Modules)) {
    for (const module of doc.Modules) {
      if (module && typeof module.sUrl === "string") module.sUrl = retargetReference(module.sUrl, fromPath, toPath);
    }
  }
}

function suggestSaveAsPath(path) {
  if (!path) return "03-scene.json";
  const slash = path.lastIndexOf("/");
  const dir = slash === -1 ? "" : path.slice(0, slash + 1);
  const file = path.slice(slash + 1).replace(/\.json$/i, "");
  const next = file.endsWith("-copy") ? `${file}-2` : `${file}-copy`;
  return `${dir}${next}.json`;
}

function referenceTooLong(doc) {
  let tooLong = false;
  walk(sceneOf(doc), (node) => {
    const reference = node.Resource?.sReference;
    if (typeof reference === "string" && reference.length > 127) tooLong = true;
  });
  return tooLong;
}

async function postSave(path, doc) {
  notify("Saving in progress");
  const content = JSON.stringify(doc, null, 3);
  const response = await fetch("/api/save", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path, content }),
  });
  if (response.ok) {
    return { ok: true, payload: await response.json(), content };
  }
  return { ok: false, payload: await response.json().catch(() => ({})), content };
}

function adoptSaved(path, doc, reloadView) {
  const selectedId = nodeId(state.selected);
  state.doc = doc;
  state.path = path;
  state.loadedFromRepo = true;
  state.replaceConfirmed = path;
  if (reloadView) {
    view.setDocument(doc, { keepSelection: true });
    let selected = sceneOf(doc);
    walk(sceneOf(doc), (node) => {
      if (nodeId(node) === selectedId) selected = node;
    });
    state.selected = selected;
    view.select(selected);
    resetHistory();
  }
  state.dirty = false;
  writeJson();
  renderTree();
  renderStats();
  rememberSaved(path);
  refreshListing().catch(() => fillFiles());
}

function reportSaved(path, result) {
  const branch = result.payload.branch || "GitHub";
  const message = `Saved ${result.payload.path || path} to ${branch}.`;
  setStatus(message);
  notify(message);
}

async function save() {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  publishDocument();
  if (!state.doc || !safeJsonPath(state.path)) {
    const message = "Choose a .json path inside the repository before saving";
    setStatus(message);
    notify(message);
    return;
  }
  if (!state.loadedFromRepo && state.replaceConfirmed !== state.path && await fileExists(state.path)) {
    if (!confirmReplace(state.path)) {
      const message = `Save cancelled. ${state.path} was not replaced.`;
      setStatus(message);
      notify(message);
      return;
    }
    state.replaceConfirmed = state.path;
  }
  const result = await postSave(state.path, state.doc);
  if (result.ok) {
    adoptSaved(state.path, state.doc, false);
    reportSaved(state.path, result);
    return;
  }
  download(state.path, result.content);
  state.dirty = false;
  const message = result.payload.error || `Downloaded ${state.path}. The save endpoint is not available yet.`;
  setStatus(message);
  notify(message);
}

async function saveAs() {
  if (!state.doc) {
    setStatus("Load or create a scene before saving");
    return;
  }
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  publishDocument();
  const entered = window.prompt("Save the current scene as a JSON path in the repository", suggestSaveAsPath(state.path));
  if (entered == null) return;
  const path = entered.trim();
  if (!path) return;
  if (!safeJsonPath(path)) {
    setStatus("Use a simple path ending in .json");
    return;
  }
  if (path === state.path) {
    await save();
    return;
  }
  const exists = await fileExists(path);
  if (exists && !confirmReplace(path)) {
    setStatus(`Save cancelled. ${path} was not replaced.`);
    return;
  }
  const fromPath = state.path;
  const moved = directoryOf(fromPath || path) !== directoryOf(path);
  const doc = moved ? JSON.parse(JSON.stringify(state.doc)) : state.doc;
  if (moved) retargetDocument(doc, fromPath, path);
  if (referenceTooLong(doc)) {
    const message = "A model path is longer than 127 characters. Save As was not written.";
    setStatus(message);
    notify(message);
    return;
  }
  const result = await postSave(path, doc);
  if (!result.ok) {
    download(path, result.content);
    const message = result.payload.error || `Downloaded ${path}. The save endpoint is not available yet.`;
    setStatus(message);
    notify(message);
    return;
  }
  adoptSaved(path, doc, moved);
  reportSaved(path, result);
}

document.querySelector("#reload").addEventListener("click", async () => {
  if (!confirmDiscard()) return;
  try {
    await loadPath(fileSelect.value);
  } catch (error) {
    setStatus(error.message);
  }
});

document.querySelector("#new").addEventListener("click", async () => {
  if (!confirmDiscard()) return;
  const path = window.prompt("JSON path in the repository", "03-scene.json");
  if (!path) return;
  if (!safeJsonPath(path)) {
    setStatus("Use a simple path ending in .json");
    return;
  }
  const exists = await fileExists(path);
  if (exists && !confirmReplace(path)) {
    setStatus(`Create cancelled. ${path} was not replaced.`);
    return;
  }
  const name = path.split("/").pop().replace(/\.json$/i, "");
  openDocument(blankFabric(name), path, true, false);
  if (exists) state.replaceConfirmed = path;
  markDirty();
});

document.querySelector("#undo").addEventListener("click", undo);
document.querySelector("#redo").addEventListener("click", redo);
document.querySelector("#delete-node").addEventListener("click", () => deleteNode(state.selected));
inspector.addEventListener("focusin", (event) => {
  if (event.target instanceof HTMLInputElement && !event.target.readOnly) checkpoint();
});
document.querySelector("#save").addEventListener("click", () => {
  save().catch((error) => setStatus(error.message));
});
document.querySelector("#save-as").addEventListener("click", () => {
  saveAs().catch((error) => setStatus(error.message));
});

const planesSelect = document.querySelector("#planes");
const centerSelect = document.querySelector("#center");

function updateCenterButtons() {
  const rotating = document.querySelector("[data-mode=rotate]").classList.contains("active");
  centerSelect.disabled = !rotating;
}

for (const button of document.querySelectorAll("[data-mode]")) {
  button.addEventListener("click", () => {
    view.setMode(button.dataset.mode);
    document.querySelectorAll("[data-mode]").forEach((item) => {
      item.classList.toggle("active", item === button);
    });
    updateCenterButtons();
  });
}
planesSelect.addEventListener("change", () => {
  view.setSpace(planesSelect.value);
  state.space = planesSelect.value;
  renderInspector(true);
});
centerSelect.addEventListener("change", () => {
  view.setRotationCenter(centerSelect.value);
});
document.querySelector("[data-mode=translate]").classList.add("active");
updateCenterButtons();

const snapPanel = document.querySelector("#snap-settings");
document.querySelector("#snap-open").addEventListener("click", () => {
  snapPanel.hidden = !snapPanel.hidden;
});
document.querySelector("#snap-close").addEventListener("click", () => {
  snapPanel.hidden = true;
});
function applySnapSettings() {
  const position = Number(document.querySelector("#snap-position").value);
  const rotation = Number(document.querySelector("#snap-rotation").value);
  view.setSnapSteps(position, rotation);
}
document.querySelector("#snap-position").addEventListener("change", applySnapSettings);
document.querySelector("#snap-rotation").addEventListener("change", applySnapSettings);

function featureSoon() {
  notify("Feature coming soon");
}
document.querySelector("#add-point").addEventListener("click", featureSoon);
document.querySelector("#add-dir").addEventListener("click", featureSoon);

function showPanel(panel) {
  state.panel = panel;
  const jsonMode = panel === "json";
  jsonBox.hidden = !jsonMode;
  inspector.hidden = jsonMode;
  hideCommentsLabel.hidden = !jsonMode;
  document.querySelector("#show-json").classList.toggle("active", jsonMode);
  document.querySelector("#show-props").classList.toggle("active", !jsonMode);
  if (jsonMode) {
    publishDocument();
    revealSelection(true);
  } else renderInspector(true);
}

document.querySelector("#show-json").addEventListener("click", () => showPanel("json"));
document.querySelector("#show-props").addEventListener("click", () => showPanel("props"));
inspector.addEventListener("submit", (event) => event.preventDefault());
hideCommentsInput.addEventListener("change", () => {
  state.hideComments = hideCommentsInput.checked;
  writeJson();
  revealSelection(true);
});

document.querySelector("#stats").addEventListener("click", (event) => {
  state.showStats = !state.showStats;
  event.currentTarget.setAttribute("aria-pressed", String(state.showStats));
  event.currentTarget.classList.toggle("active", state.showStats);
  renderStats();
});

jsonBox.addEventListener("input", () => {
  if (state.suppress) return;
  window.clearTimeout(jsonBox.timer);
  jsonBox.timer = window.setTimeout(() => {
    try {
      let doc = JSON.parse(jsonBox.value);
      if (!sceneOf(doc)) throw new Error("Data.Scene is missing");
      if (state.hideComments) doc = restoreComments(doc, state.doc);
      checkpoint();
      const selectedId = nodeId(state.selected);
      state.doc = doc;
      view.setDocument(doc, { keepSelection: true });
      state.selected = null;
      walk(sceneOf(doc), (node) => {
        if (nodeId(node) === selectedId) state.selected = node;
      });
      state.selected ??= sceneOf(doc);
      view.select(state.selected);
      renderTree();
      renderStats();
      markDirty();
    } catch (error) {
      setStatus(error.message);
    }
  }, 300);
});

jsonBox.addEventListener("click", () => {
  const before = jsonBox.value.slice(0, jsonBox.selectionStart);
  const matches = [...before.matchAll(/"Self": "([^"]+)"/g)];
  const id = matches.at(-1)?.[1];
  if (!id || !state.doc) return;
  let node = null;
  walk(sceneOf(state.doc), (current) => {
    if (nodeId(current) === id) node = current;
  });
  if (node && node !== state.selected) select(node, "json");
});

window.addEventListener("keydown", (event) => {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
  const modes = { w: "translate", e: "rotate", r: "scale" };
  const mode = modes[event.key.toLowerCase()];
  if (!mode) return;
  view.setMode(mode);
  document.querySelectorAll("[data-mode]").forEach((button) => {
    button.classList.toggle("active", button.dataset.mode === mode);
  });
  updateCenterButtons();
});

window.addEventListener("keydown", (event) => {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
    const key = event.key.toLowerCase();
    const undoKey = (event.ctrlKey || event.metaKey) && (key === "z" || key === "y");
    if (!undoKey) return;
  }
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && key === "z" && !event.shiftKey) {
    event.preventDefault();
    undo();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && (key === "y" || (key === "z" && event.shiftKey))) {
    event.preventDefault();
    redo();
    return;
  }
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
  if (event.key === "Delete" || event.key === "Backspace") {
    event.preventDefault();
    deleteNode(state.selected);
  }
});

await refreshListing();
const initial = state.paths.includes("02-start.json") ? "02-start.json" : fileSelect.value;
if (initial) {
  try {
    await loadPath(initial);
  } catch (error) {
    setStatus(error.message);
  }
} else {
  setStatus("No JSON files found");
}
