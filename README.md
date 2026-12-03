# ComfyUI-ModelLoaderPlus

Four native model loaders with a visual manager inspired by ComfyUI-PromptLora.

- **Checkpoint Loader Plus** — MODEL, CLIP, VAE.
- **Diffusion Model Loader Plus** — MODEL and native `weight_dtype` options.
- **LoRA Loader Plus** — MODEL and CLIP, with native `strength_model` and `strength_clip`.
- **LoRA Loader Model Only Plus** — MODEL only, with native `strength_model`.

Click the model field to open the manager. Select a model to close the manager and set the input. The model loads only when ComfyUI executes the node. The original ComfyUI combo widget is preserved, including its native appearance, layout, and workflow serialization. Clicking it in the canvas opens the visual manager instead of the usual dropdown. The pointer hook targets modern ComfyUI frontends; older versions and the optional Vue node renderer have not been tested.

The manager includes folder filters (including the root folder), search, search everywhere, favorites, list and S/M/L cards, sorting, refresh, model size and local metadata. It uses ComfyUI's registered `checkpoints`, `diffusion_models` and `loras` folders, including additional paths. Images and video previews with matching names are shown automatically (PNG, JPG, JPEG, WebP, GIF, MP4, WebM; with or without `.preview` before the extension). Video takes priority, with a matching image used as a poster when available. Visible video cards are preloaded with a two-load background queue; hovering prioritizes playback immediately. Offscreen videos are released, and versioned previews can be cached by the browser. Video cards play silently on hover or keyboard focus and pause when leaving; the information dialog provides playback controls. Metadata is read on demand from safetensors headers and optional local JSON sidecars. No model files are modified, no internet calls are made, and no new Python dependencies are required. Favorites and view preferences are browser-local.

Install by extracting `ComfyUI-ModelLoaderPlus` into `ComfyUI/custom_nodes`, restarting ComfyUI, and refreshing the browser. Find all four nodes under `loaders`. Both LoRA loaders share the same library cache, folder filters and favorites. PromptLora is independent and does not need to be installed.

Version 1.0.0 is based on the user-tested v0.1.5 build without changes to the loader or manager code. Older frontends, the optional Vue renderer and every model architecture have not been independently tested.

## v1.0.0

- First public release, preserving the tested v0.1.5 implementation.
- Add Comfy Registry metadata and MIT licensing.

## v0.1.1

- Reserve a fixed widget row using the frontend DOM widget sizing options and legacy canvas layout sizing.
- Keep selector contents within the reserved area and expand undersized nodes when restoring workflows.
- Preserve native widget order, names, model paths and loader behavior.

## v0.1.2

- Keep the original native model combo instead of replacing it with a DOM widget.
- Intercept canvas clicks to open the existing visual manager.
- Remove all custom node sizing and preserve normal workflow serialization and callbacks.

## v0.1.3

- Detect local MP4 and WebM previews and display them in cards and model information.
- Play video cards on hover without sound; preserve ordinary image previews and support GIF.
- Leave native loader widgets and model loading unchanged.

## v0.1.4

- Add both native LoRA loaders with the shared visual manager and native COMBO widgets.
- Keep native strength controls, input/output types and loading functions.
- Share LoRA favorites and library cache between the two new nodes. Existing checkpoint and diffusion node identifiers and manager settings remain unchanged.

## v0.1.5

- Warm visible video previews before hover, with two simultaneous background startup loads.
- Prioritize hover/focus; release media outside the viewport and when closing or filtering.
- Cache versioned preview URLs without changing model loading or node widgets.
