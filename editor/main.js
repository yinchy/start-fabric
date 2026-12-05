import { BRANCH, REPO } from "./config.js";
import {
  allocId,
  blankFabric,
  contains,
  detach,
  listDir,
  nodeClass,
  nodeId,
  safeJsonPath,
  sceneOf,
  toReference,
  walk,
} from "./fabric.js";
import { createViewport } from "./viewport.js";

const fileSelect = document.querySelector("#file");
const jsonBox = document.querySelector("#json");
const tree = document.querySelector("#tree");
const grid = document.querySelector("#grid");
const crumbs = document.querySelector("#crumbs");
const status = document.querySelector("#status");
const statsPanel = document.querySelector("#stats-panel");

const state = {
  paths: [],
  assets: [],
  assetDir: "",
  path: "",
  doc: null,
  selected: null,
  dirty: false,
  suppress: false,
  showStats: false,
  thumbnails: new Map(),
};

const view = createViewport(document.querySelector("#view"), {
  repoRoot: () => new URL("../", import.meta.url),
  jsonPath: () => state.path || "scene.json",
  onTransform: () => {
    writeJson();
    markDirty();
    renderStats();
  },
  onPick: (node) => select(node, "view"),
  onStats: () => renderStats(),
});

const notice = document.querySelector("#notice");

function setStatus(text) {
  status.textContent = text;
}

function notify(message, url) {
  notice.replaceChildren();
  const text = document.createElement("span");
  text.textContent = message;
  notice.append(text);
  if (url) {
    const link = document.createElement("a");
    link.href = url;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = "View commit";
    notice.append(link);
  }
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "Dismiss";
  close.addEventListener("click", () => {
    notice.hidden = true;
  });
  notice.append(close);
  notice.hidden = false;
}

function markDirty() {
  state.dirty = true;
  setStatus(`Editing ${state.path || "untitled"}`);
}

function writeJson() {
  state.suppress = true;
  jsonBox.value = JSON.stringify(state.doc, null, 3);
  state.suppress = false;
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

function fillFiles() {
  const jsonFiles = state.paths.filter((path) => path.endsWith(".json") && !path.startsWith("editor/"));
  fileSelect.replaceChildren();
  for (const path of jsonFiles) {
    const option = document.createElement("option");
    option.value = path;
    option.textContent = path;
    fileSelect.appendChild(option);
  }
  if (state.path && ![...fileSelect.options].some((option) => option.value === state.path)) {
    const option = document.createElement("option");
    option.value = state.path;
    option.textContent = state.path;
    fileSelect.appendChild(option);
  }
  if (state.path) fileSelect.value = state.path;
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
  const root = sceneOf(state.doc);
  if (!view.reparent(node, parentNode)) return;
  detach(root, node);
  if (!parentNode.aChildren) parentNode.aChildren = [];
  parentNode.aChildren.push(node);
  select(node, "tree");
  writeJson();
  markDirty();
}

function select(node, source) {
  state.selected = node;
  view.select(node);
  renderTree();
  renderStats();
  const id = nodeId(node);
  const needle = `"Self": "${id}"`;
  const index = jsonBox.value.indexOf(needle);
  if (index >= 0 && source === "tree") jsonBox.setSelectionRange(index, index + needle.length);
  setStatus(`${node.Name || "Node"} ${id}`);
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

function openDocument(doc, path, forceCamera) {
  state.doc = doc;
  state.path = path;
  state.selected = sceneOf(doc);
  state.dirty = false;
  fillFiles();
  writeJson();
  view.setDocument(doc, { forceCamera, keepSelection: false });
  renderTree();
  renderAssets();
  if (state.selected) select(state.selected, "load");
  setStatus(`Loaded ${path}`);
}

async function loadPath(path) {
  const text = await readFile(path);
  const doc = JSON.parse(text);
  if (!sceneOf(doc)) throw new Error(`${path} has no Data.Scene`);
  openDocument(doc, path, true);
}

function addNode(node, parentNode) {
  const root = sceneOf(state.doc);
  const parent = parentNode || state.selected || root;
  if (!parent.aChildren) parent.aChildren = [];
  parent.aChildren.push(node);
  view.setDocument(state.doc, { keepSelection: false });
  select(node, "tree");
  writeJson();
  markDirty();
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
  state.paths = await repoPaths();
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

async function save() {
  if (!state.doc || !safeJsonPath(state.path)) {
    setStatus("Choose a .json path inside the repository before saving");
    return;
  }
  const content = JSON.stringify(state.doc, null, 3);
  const response = await fetch("/api/save", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: state.path, content }),
  });
  if (response.ok) {
    const payload = await response.json();
    state.dirty = false;
    const branch = payload.branch || "GitHub";
    const message = `Saved ${payload.path} to ${branch}.`;
    setStatus(message);
    notify(message, payload.url);
    return;
  }
  download(state.path, content);
  const payload = await response.json().catch(() => ({}));
  state.dirty = false;
  setStatus(payload.error || `Downloaded ${state.path}. The save endpoint is not available yet.`);
}

document.querySelector("#reload").addEventListener("click", async () => {
  if (!confirmDiscard()) return;
  try {
    await loadPath(fileSelect.value);
  } catch (error) {
    setStatus(error.message);
  }
});

document.querySelector("#new").addEventListener("click", () => {
  if (!confirmDiscard()) return;
  const path = window.prompt("JSON path in the repository", "03-scene.json");
  if (!path) return;
  if (!safeJsonPath(path)) {
    setStatus("Use a simple path ending in .json");
    return;
  }
  const name = path.split("/").pop().replace(/\.json$/i, "");
  openDocument(blankFabric(name), path, true);
  markDirty();
});

document.querySelector("#save").addEventListener("click", () => {
  save().catch((error) => setStatus(error.message));
});

for (const button of document.querySelectorAll("[data-mode]")) {
  button.addEventListener("click", () => {
    view.setMode(button.dataset.mode);
    document.querySelectorAll("[data-mode]").forEach((item) => {
      item.classList.toggle("active", item === button);
    });
  });
}
for (const button of document.querySelectorAll("[data-space]")) {
  button.addEventListener("click", () => {
    view.setSpace(button.dataset.space);
    document.querySelectorAll("[data-space]").forEach((item) => {
      item.classList.toggle("active", item === button);
    });
  });
}
document.querySelector("[data-mode=translate]").classList.add("active");
document.querySelector("[data-space=local]").classList.add("active");

document.querySelector("#add-point").addEventListener("click", () => addLight("point"));
document.querySelector("#add-dir").addEventListener("click", () => addLight("directional"));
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
      const doc = JSON.parse(jsonBox.value);
      if (!sceneOf(doc)) throw new Error("Data.Scene is missing");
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
  if (event.target === jsonBox) return;
  const modes = { w: "translate", e: "rotate", r: "scale" };
  const mode = modes[event.key.toLowerCase()];
  if (!mode) return;
  view.setMode(mode);
  document.querySelectorAll("[data-mode]").forEach((button) => {
    button.classList.toggle("active", button.dataset.mode === mode);
  });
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
