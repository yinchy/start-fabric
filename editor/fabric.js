export function sceneOf(doc) {
  return doc?.Data?.Scene ?? null;
}

export function nodeClass(node) {
  const self = node?.Head?.Self ?? "";
  return self.split("-")[0] || "";
}

export function nodeId(node) {
  return node?.Head?.Self ?? "";
}

export function walk(node, fn) {
  if (!node) return;
  fn(node);
  for (const child of node.aChildren ?? []) walk(child, fn);
}

export function findParent(root, target) {
  for (const child of root?.aChildren ?? []) {
    if (child === target) return root;
    const found = findParent(child, target);
    if (found) return found;
  }
  return null;
}

export function contains(node, target) {
  if (node === target) return true;
  for (const child of node?.aChildren ?? []) {
    if (contains(child, target)) return true;
  }
  return false;
}

export function detach(root, node) {
  const parent = findParent(root, node);
  if (!parent?.aChildren) return false;
  parent.aChildren = parent.aChildren.filter((child) => child !== node);
  return true;
}

export function allocId(root, cls) {
  let max = 0;
  walk(root, (node) => {
    const match = String(node.Head?.Self ?? "").match(new RegExp(`^${cls}-(\\d+)$`));
    if (match) max = Math.max(max, Number(match[1]));
  });
  return `${cls}-${max + 1}`;
}

export function ensureTransform(node) {
  if (!node.Transform) node.Transform = {};
  const transform = node.Transform;
  if (!transform.Position) transform.Position = [0, 0, 0];
  if (!transform.Rotation) transform.Rotation = [0, 0, 0, 1];
  if (!transform.Scale) transform.Scale = [1, 1, 1];
  return transform;
}

export function blankFabric(container) {
  return {
    Container: container,
    Services: {},
    Modules: [{ sUrl: "modules/map.wasm" }],
    Primary: {
      rgbBackground: "1C2430",
      Camera: {
        Position: [-4, 0, 1.2],
        Rotation: [0, 0, 0, 1],
      },
      Ambient: { fBrightness: 0.35, fColor: "FFFFFF" },
      Directional: {
        fBrightness: 0.9,
        fColor: "FFF4E0",
        Rotation: [0, 0.4226, 0, 0.9063],
      },
    },
    Data: {
      Scene: {
        Head: { Self: "R-1" },
        Name: "Root",
        aChildren: [],
      },
    },
  };
}

export function toReference(jsonPath, assetPath) {
  const from = jsonPath.split("/").slice(0, -1);
  const to = assetPath.split("/");
  let index = 0;
  while (index < from.length && index < to.length && from[index] === to[index]) index += 1;
  return from.slice(index).map(() => "..").concat(to.slice(index)).join("/");
}

export function parseColor(value, fallback = 0xffffff) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return fallback;
  const hex = value.trim().replace(/^0x/i, "").replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return fallback;
  return Number.parseInt(hex, 16);
}

export function listDir(paths, dir) {
  const folders = new Set();
  const files = [];
  const prefix = dir ? `${dir}/` : "";
  for (const path of paths) {
    if (prefix && !path.startsWith(prefix)) continue;
    const rest = prefix ? path.slice(prefix.length) : path;
    const slash = rest.indexOf("/");
    if (slash === -1) {
      if (/\.(json|wasm|glb|gltf)$/i.test(rest)) files.push(path);
    } else {
      folders.add(prefix + rest.slice(0, slash));
    }
  }
  return {
    folders: [...folders].sort(),
    files: files.sort(),
  };
}

export function stripComments(value) {
  if (Array.isArray(value)) return value.map(stripComments);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "comment") continue;
    out[key] = stripComments(child);
  }
  return out;
}

export function restoreComments(edited, original) {
  if (Array.isArray(edited)) {
    const source = Array.isArray(original) ? original : [];
    return edited.map((item, index) => restoreComments(item, source[index]));
  }
  if (!edited || typeof edited !== "object") return edited;
  const source = original && typeof original === "object" && !Array.isArray(original) ? original : {};
  const out = {};
  if (Object.prototype.hasOwnProperty.call(source, "comment") && !Object.prototype.hasOwnProperty.call(edited, "comment")) {
    out.comment = source.comment;
  }
  for (const [key, child] of Object.entries(edited)) {
    out[key] = key === "comment" ? child : restoreComments(child, source[key]);
  }
  return out;
}

export function safeJsonPath(path) {
  return typeof path === "string" &&
    !path.includes("..") &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    /^[A-Za-z0-9._/-]+\.json$/.test(path);
}
