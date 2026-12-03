"""Visual selectors for the native ComfyUI model loaders."""
import asyncio
import json
import logging
import os
import struct
import threading
from pathlib import Path
from urllib.parse import urlencode

from aiohttp import web
import folder_paths
from nodes import CheckpointLoaderSimple, UNETLoader, LoraLoader, LoraLoaderModelOnly
from server import PromptServer

LOG = logging.getLogger('ModelLoaderPlus')
KINDS = {'checkpoints', 'diffusion_models', 'loras'}
IMAGE_PREVIEWS = ('.preview.png', '.preview.jpg', '.preview.jpeg', '.preview.webp', '.preview.gif',
                  '.png', '.jpg', '.jpeg', '.webp', '.gif')
VIDEO_PREVIEWS = ('.preview.mp4', '.preview.webm', '.mp4', '.webm')
VIDEO_TYPES = {'.mp4': 'video/mp4', '.webm': 'video/webm'}
SIDECARS = ('.metadata.json', '.civitai.info', '.json')
MAX_HEADER = 100_000_000
MAX_SIDECAR = 4_000_000
_cache = {}
_lock = threading.Lock()


def _kind(request):
    kind = request.query.get('kind', '')
    if kind not in KINDS:
        raise web.HTTPBadRequest(text='Invalid model category')
    return kind


def _model_path(kind, name):
    # Only names from ComfyUI's own model index may be opened.
    if not name or name not in folder_paths.get_filename_list(kind):
        return None
    path = folder_paths.get_full_path(kind, name)
    return Path(path) if path and os.path.isfile(path) else None


def _preview(path, suffixes=VIDEO_PREVIEWS + IMAGE_PREVIEWS):
    stem = str(path.with_suffix(''))
    for suffix in suffixes:
        candidate = Path(stem + suffix)
        if candidate.is_file():
            return candidate
    return None


def _signature(path):
    try:
        stat = path.stat()
        return (stat.st_mtime_ns, stat.st_size)
    except OSError:
        return None


def _list_models(kind):
    # Scan file names and previews only; never load model tensors here.
    result = []
    for name in sorted(folder_paths.get_filename_list(kind), key=str.casefold):
        raw_path = folder_paths.get_full_path(kind, name)
        if not raw_path:
            continue
        path = Path(raw_path)
        sig = _signature(path)
        if sig is None or not path.is_file():
            continue
        normalized = name.replace('\\', '/')
        parent, _, filename = normalized.rpartition('/')
        preview = _preview(path)
        preview_sig = _signature(preview) if preview else None
        query = urlencode({'kind': kind, 'name': name, 'v': preview_sig[0] if preview_sig else 0})
        is_video = bool(preview and preview.suffix.lower() in VIDEO_TYPES)
        poster = _preview(path, IMAGE_PREVIEWS) if is_video else None
        poster_sig = _signature(poster) if poster else None
        poster_query = urlencode({'kind': kind, 'name': name, 'media': 'image',
                                  'v': poster_sig[0] if poster_sig else 0})
        result.append({'name': name, 'title': Path(filename).stem, 'category': parent,
                       'size': sig[1], 'mtime': sig[0] / 1e9,
                       'preview_url': '/modelloaderplus/preview?' + query if preview else '',
                       'preview_type': 'video' if is_video else 'image' if preview else '',
                       'poster_url': '/modelloaderplus/preview?' + poster_query if poster_sig else ''})
    return result


def _read_sidecar(path):
    try:
        if path.stat().st_size > MAX_SIDECAR:
            return {}
        with path.open('r', encoding='utf-8-sig') as file:
            obj = json.load(file)
            return obj if isinstance(obj, dict) else {}
    except (OSError, ValueError):
        return {}


def _read_header(path):
    if path.suffix.lower() != '.safetensors':
        return {}
    try:
        with path.open('rb') as file:
            raw = file.read(8)
            if len(raw) != 8:
                return {}
            length, = struct.unpack('<Q', raw)
            if length > MAX_HEADER or length > path.stat().st_size - 8:
                return {}
            obj = json.loads(file.read(length))
            meta = obj.get('__metadata__', {}) if isinstance(obj, dict) else {}
            return meta if isinstance(meta, dict) else {}
    except (OSError, ValueError, struct.error):
        return {}


def _metadata(path):
    stem = str(path.with_suffix(''))
    sidecars = [Path(stem + suffix) for suffix in SIDECARS]
    sig = (_signature(path), *(_signature(p) for p in sidecars))
    key = str(path)
    with _lock:
        old = _cache.get(key)
        if old and old[0] == sig:
            return old[1]
        meta = _read_header(path)
        for p in sidecars:
            meta.update(_read_sidecar(p))
        # Avoid dumping huge training logs into the browser.
        result = {}
        for k, v in list(meta.items())[:200]:
            if not isinstance(v, str):
                try:
                    v = json.dumps(v, ensure_ascii=False)
                except (TypeError, ValueError):
                    v = str(v)
            result[str(k)[:256]] = v[:16000]
        if len(_cache) >= 512:
            _cache.pop(next(iter(_cache)))
        _cache[key] = (sig, result)
        return result


@PromptServer.instance.routes.get('/modelloaderplus/models')
async def list_models(request):
    kind = _kind(request)
    try:
        return web.json_response({'models': await asyncio.to_thread(_list_models, kind)})
    except Exception:
        LOG.exception('Model scan failed')
        return web.json_response({'error': 'Could not scan models. See ComfyUI console.'}, status=500)


@PromptServer.instance.routes.get('/modelloaderplus/preview')
async def preview(request):
    kind = _kind(request)
    path = await asyncio.to_thread(_model_path, kind, request.query.get('name', ''))
    media = request.query.get('media', '')
    if media not in ('', 'image'):
        raise web.HTTPBadRequest(text='Invalid media type')
    suffixes = IMAGE_PREVIEWS if media == 'image' else VIDEO_PREVIEWS + IMAGE_PREVIEWS
    asset = await asyncio.to_thread(_preview, path, suffixes) if path else None
    if not asset:
        raise web.HTTPNotFound()
    content_type = VIDEO_TYPES.get(asset.suffix.lower())
    headers = {'Content-Type': content_type} if content_type else {}
    # Versioned preview URLs can be reused by the browser without revalidating.
    sig = await asyncio.to_thread(_signature, asset)
    if sig and request.query.get('v') == str(sig[0]):
        headers['Cache-Control'] = 'private, max-age=86400, immutable'
    return web.FileResponse(asset, headers=headers)


@PromptServer.instance.routes.get('/modelloaderplus/info')
async def info(request):
    kind = _kind(request)
    path = await asyncio.to_thread(_model_path, kind, request.query.get('name', ''))
    if not path:
        raise web.HTTPNotFound()
    return web.json_response({'metadata': await asyncio.to_thread(_metadata, path)})


class CheckpointLoaderPlus(CheckpointLoaderSimple):
    """All checkpoint loading and validation are inherited from ComfyUI."""
    CATEGORY = 'loaders'
    DESCRIPTION = 'Native checkpoint loader with a visual model manager.'


class DiffusionModelLoaderPlus(UNETLoader):
    """Inherits the native diffusion loader, including all weight_dtype options."""
    CATEGORY = 'loaders'
    DESCRIPTION = 'Native diffusion model loader with a visual model manager.'


class LoraLoaderPlus(LoraLoader):
    """Native LoRA loader for MODEL and CLIP with a visual selector."""
    CATEGORY = 'loaders'
    DESCRIPTION = 'Native LoRA loader with a visual model manager.'


class LoraLoaderModelOnlyPlus(LoraLoaderModelOnly):
    """Native model-only LoRA loader with a visual selector."""
    CATEGORY = 'loaders'
    DESCRIPTION = 'Native model-only LoRA loader with a visual model manager.'


NODE_CLASS_MAPPINGS = {
    'CheckpointLoaderPlus': CheckpointLoaderPlus,
    'DiffusionModelLoaderPlus': DiffusionModelLoaderPlus,
    'LoraLoaderPlus': LoraLoaderPlus,
    'LoraLoaderModelOnlyPlus': LoraLoaderModelOnlyPlus,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    'CheckpointLoaderPlus': 'Checkpoint Loader Plus',
    'DiffusionModelLoaderPlus': 'Diffusion Model Loader Plus',
    'LoraLoaderPlus': 'LoRA Loader Plus',
    'LoraLoaderModelOnlyPlus': 'LoRA Loader Model Only Plus',
}
WEB_DIRECTORY = './web'
__all__ = ['NODE_CLASS_MAPPINGS', 'NODE_DISPLAY_NAME_MAPPINGS', 'WEB_DIRECTORY']
