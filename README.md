# Start Fabric

A small, self-contained example for loading a fabric in Artemis or Rubidium. The JSON files, module, and sample models are all included in this repository.

## Get started

1. **Fork this repository** so you have your own copy with all the example files.
2. Open `01-basic.json` to see the basic structure.
3. Open `02-start.json` to see a fuller example with more controls, including the camera, lighting, and scene objects.
4. **Get a URL for a JSON file:** in your fork, open `01-basic.json` or `02-start.json`, click **Raw**, then copy the URL from your browser's address bar. It will look like `https://raw.githubusercontent.com/YOUR-USERNAME/start-fabric/main/02-start.json` (replace the username and file name with your own). Use the matching URL for whichever example you want to load.
5. Paste that HTTPS URL into Artemis or Rubidium to load the example.

The examples refer to `map.wasm` and model files in this repository. Keep those files in place in your fork so the examples can load them. `Resource.sReference` currently has a **127-character limit**, so keep model paths within that length.

## Set up the Scene Maker (editing the spatial fabrics)

The Scene Maker is a web editor for changing the fabric JSON files visually. It runs on Cloudflare Workers and saves changes back to your fork on GitHub.

1. **Sign up for Cloudflare:** create a free account at [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up) and verify your email.
2. **Set up the Scene Maker:** follow [editor-setup.md](editor-setup.md) to create a GitHub token, deploy the Worker, and store the token as a secret.
3. **Start editing:** see [using-the-editor.md](using-the-editor.md) for quickstart steps and a sample save.
