function headers(env, extra) {
  return {
    Accept: "application/vnd.github+json",
    "User-Agent": "start-fabric-editor",
    "X-GitHub-Api-Version": "2026-03-10",
    ...(env.GITHUB_TOKEN ? { Authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}),
    ...extra,
  };
}

function safeJsonPath(path) {
  return safeDataPath(path) && path.endsWith(".json");
}

function safeDataPath(path) {
  if (typeof path !== "string" || path.includes("..") || path.startsWith("/") || path.includes("\\")) return false;
  if (!/^[A-Za-z0-9._/-]+$/.test(path)) return false;
  if (path.startsWith("editor/") || path.startsWith("worker/")) return false;
  return path.startsWith("assets/") || path.startsWith("modules/") || path.endsWith(".json");
}

function contentType(path) {
  if (path.endsWith(".json") || path.endsWith(".gltf")) return "application/json; charset=utf-8";
  if (path.endsWith(".wasm")) return "application/wasm";
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
  return "application/octet-stream";
}

function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function contentsUrl(env, path) {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return `https://api.github.com/repos/${env.GITHUB_REPO}/contents/${encoded}?ref=${encodeURIComponent(env.GITHUB_BRANCH)}`;
}

async function readJson(env, url) {
  const path = url.searchParams.get("path");
  if (!safeJsonPath(path)) {
    return Response.json({ error: "path must be a JSON file inside the repository" }, { status: 400 });
  }
  const response = await fetch(contentsUrl(env, path), {
    headers: headers(env, { Accept: "application/vnd.github.raw+json" }),
  });
  if (!response.ok) {
    return Response.json(
      { error: `GitHub could not read ${path} (${response.status})` },
      { status: 502 },
    );
  }
  return new Response(response.body, {
    headers: {
      "Content-Type": contentType(path),
      "Cache-Control": "no-store",
    },
  });
}

async function readRaw(env, url) {
  const path = url.searchParams.get("path");
  if (!safeDataPath(path)) {
    return Response.json({ error: "path is outside the fabric data" }, { status: 400 });
  }
  const response = await fetch(contentsUrl(env, path), {
    headers: headers(env, { Accept: "application/vnd.github.raw+json" }),
  });
  if (!response.ok) {
    return Response.json(
      { error: `GitHub could not read ${path} (${response.status})` },
      { status: 502 },
    );
  }
  return new Response(response.body, {
    headers: {
      "Content-Type": contentType(path),
      "Cache-Control": "no-store",
    },
  });
}

async function listTree(env) {
  const url = `https://api.github.com/repos/${env.GITHUB_REPO}/git/trees/${env.GITHUB_BRANCH}?recursive=1`;
  const response = await fetch(url, { headers: headers(env) });
  if (!response.ok) {
    return Response.json(
      { error: `GitHub tree request failed (${response.status})` },
      { status: 502 },
    );
  }
  const data = await response.json();
  const paths = (data.tree ?? [])
    .filter((item) => item.type === "blob")
    .map((item) => item.path);
  return Response.json({ paths }, {
    headers: { "Cache-Control": "no-store" },
  });
}

async function saveJson(env, request) {
  if (!env.GITHUB_TOKEN) {
    return Response.json(
      { error: "GITHUB_TOKEN is not set on the Worker. The editor will download the JSON instead." },
      { status: 501 },
    );
  }
  const body = await request.json();
  if (!safeJsonPath(body.path) || typeof body.content !== "string") {
    return Response.json({ error: "path must be a JSON file inside the repository" }, { status: 400 });
  }

  const endpoint = contentsUrl(env, body.path);
  const current = await fetch(endpoint, {
    headers: headers(env),
  });
  let sha;
  if (current.status === 200) {
    sha = (await current.json()).sha;
  } else if (current.status !== 404) {
    return Response.json(
      { error: `GitHub could not read ${body.path} (${current.status})` },
      { status: 502 },
    );
  }

  const commit = await fetch(endpoint.split("?")[0], {
    method: "PUT",
    headers: headers(env, { "Content-Type": "application/json" }),
    body: JSON.stringify({
      message: `Update ${body.path}`,
      content: toBase64(body.content),
      branch: env.GITHUB_BRANCH,
      ...(sha ? { sha } : {}),
    }),
  });
  if (!commit.ok) {
    const detail = await commit.text();
    return Response.json(
      { error: `GitHub rejected the save (${commit.status}): ${detail.slice(0, 300)}` },
      { status: 502 },
    );
  }
  const saved = await commit.json();
  return Response.json({
    ok: true,
    path: body.path,
    branch: env.GITHUB_BRANCH,
    url: saved.commit?.html_url ?? null,
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/api/tree") return listTree(env);
    if (request.method === "GET" && url.pathname === "/api/file") return readJson(env, url);
    if (request.method === "GET" && url.pathname === "/api/raw") return readRaw(env, url);
    if (request.method === "POST" && url.pathname === "/api/save") return saveJson(env, request);
    return new Response("Not found", { status: 404 });
  },
};
