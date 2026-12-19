#!/usr/bin/env python3
"""
VibeVoice batch runner — loads the VibeVoice-Realtime model once and synthesizes
a batch of text chunks into WAV files. Invoked by lib/tts-vibevoice.js.

Input (stdin, JSON):
    {
      "model_path": "microsoft/VibeVoice-Realtime-0.5B",
      "speaker": "Carter",
      "device": "auto",            // auto | cuda | mps | cpu
      "cfg_scale": 1.5,
      "chunks": [
        {"id": "p00", "txt_path": "/abs/path/p00.txt", "out_path": "/abs/path/p00.wav"},
        ...
      ]
    }

Output (stdout, line-delimited JSON):
    {"id": "p00", "ok": true,  "duration": 4.12}
    {"id": "p01", "ok": false, "error": "…"}

Requires:
    pip install -e .[streamingtts]   # from the microsoft/VibeVoice repo
"""

import copy
import json
import os
import sys
import traceback


def log(msg):
    sys.stderr.write(f"[vibevoice_runner] {msg}\n")
    sys.stderr.flush()


def resolve_device(requested):
    import torch
    if requested == "auto" or not requested:
        if torch.cuda.is_available():
            return "cuda"
        if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
            return "mps"
        return "cpu"
    if requested == "mpx":
        requested = "mps"
    if requested == "mps" and not torch.backends.mps.is_available():
        log("MPS not available, falling back to CPU")
        return "cpu"
    return requested


def load_model(model_path, device):
    import torch
    from vibevoice.modular.modeling_vibevoice_streaming_inference import (
        VibeVoiceStreamingForConditionalGenerationInference,
    )
    from vibevoice.processor.vibevoice_streaming_processor import (
        VibeVoiceStreamingProcessor,
    )

    if device == "mps":
        dtype, attn = torch.float32, "sdpa"
    elif device == "cuda":
        dtype, attn = torch.bfloat16, "flash_attention_2"
    else:
        dtype, attn = torch.float32, "sdpa"

    log(f"loading model {model_path} on {device} ({dtype}, {attn})")
    processor = VibeVoiceStreamingProcessor.from_pretrained(model_path)

    def _load(attn_impl):
        kwargs = dict(torch_dtype=dtype, attn_implementation=attn_impl)
        if device == "cuda":
            kwargs["device_map"] = "cuda"
        elif device == "cpu":
            kwargs["device_map"] = "cpu"
        model = VibeVoiceStreamingForConditionalGenerationInference.from_pretrained(
            model_path, **kwargs
        )
        if device == "mps":
            model.to("mps")
        return model

    try:
        model = _load(attn)
    except Exception as e:
        if attn == "flash_attention_2":
            log(f"flash_attention_2 failed ({e}); falling back to sdpa")
            model = _load("sdpa")
        else:
            raise

    model.eval()
    model.set_ddpm_inference_steps(num_steps=5)
    return processor, model


def load_voice(speaker_name, device):
    """Locate the preset .pt voice file bundled with VibeVoice demo/voices/streaming_model."""
    import glob
    import torch
    import vibevoice

    # VibeVoice ships preset voices at demo/voices/streaming_model relative to the repo root.
    # We probe a few likely locations so this runner works whether the user installed via
    # pip install -e . or pip install vibevoice.
    candidates = []
    pkg_dir = os.path.dirname(vibevoice.__file__)
    candidates.append(os.path.join(pkg_dir, "..", "demo", "voices", "streaming_model"))
    candidates.append(os.path.join(pkg_dir, "demo", "voices", "streaming_model"))
    candidates.append(os.path.join(os.getcwd(), "demo", "voices", "streaming_model"))
    env_dir = os.environ.get("VIBEVOICE_VOICES_DIR")
    if env_dir:
        candidates.insert(0, env_dir)

    voices_dir = next((os.path.abspath(c) for c in candidates if os.path.isdir(c)), None)
    if not voices_dir:
        raise RuntimeError(
            "Could not find VibeVoice preset voices. Set VIBEVOICE_VOICES_DIR to "
            "the path of demo/voices/streaming_model from the microsoft/VibeVoice repo."
        )

    pt_files = glob.glob(os.path.join(voices_dir, "**", "*.pt"), recursive=True)
    presets = {os.path.splitext(os.path.basename(p))[0].lower(): p for p in pt_files}

    key = speaker_name.lower()
    path = presets.get(key)
    if path is None:
        # partial match
        matches = [p for k, p in presets.items() if key in k or k in key]
        if len(matches) == 1:
            path = matches[0]
    if path is None:
        available = ", ".join(sorted(presets.keys()))
        raise RuntimeError(f"Speaker '{speaker_name}' not found. Available: {available}")

    log(f"using voice preset {path}")
    return torch.load(path, map_location=device, weights_only=False)


def synthesize_chunk(processor, model, prefilled, text, out_path, device, cfg_scale):
    import torch

    text = (text or "").replace("\u2019", "'").replace("\u201C", '"').replace("\u201D", '"').strip()
    if not text:
        raise RuntimeError("empty text")

    inputs = processor.process_input_with_cached_prompt(
        text=text,
        cached_prompt=prefilled,
        padding=True,
        return_tensors="pt",
        return_attention_mask=True,
    )
    for k, v in inputs.items():
        if torch.is_tensor(v):
            inputs[k] = v.to(device)

    outputs = model.generate(
        **inputs,
        max_new_tokens=None,
        cfg_scale=cfg_scale,
        tokenizer=processor.tokenizer,
        generation_config={"do_sample": False},
        verbose=False,
        all_prefilled_outputs=copy.deepcopy(prefilled),
    )

    if not outputs.speech_outputs or outputs.speech_outputs[0] is None:
        raise RuntimeError("no audio output generated")

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    processor.save_audio(outputs.speech_outputs[0], output_path=out_path)

    sample_rate = 24000
    audio = outputs.speech_outputs[0]
    audio_samples = audio.shape[-1] if len(audio.shape) > 0 else len(audio)
    return audio_samples / sample_rate


def main():
    try:
        payload = json.load(sys.stdin)
    except Exception as e:
        print(json.dumps({"id": "_init", "ok": False, "error": f"bad stdin json: {e}"}))
        sys.exit(1)

    device = resolve_device(payload.get("device", "auto"))
    try:
        processor, model = load_model(payload["model_path"], device)
        prefilled = load_voice(payload["speaker"], device)
    except Exception as e:
        log(traceback.format_exc())
        print(json.dumps({"id": "_init", "ok": False, "error": str(e)}))
        sys.exit(2)

    cfg_scale = float(payload.get("cfg_scale", 1.5))
    for chunk in payload["chunks"]:
        cid = chunk["id"]
        try:
            with open(chunk["txt_path"], "r", encoding="utf-8") as f:
                text = f.read()
            duration = synthesize_chunk(
                processor, model, prefilled, text, chunk["out_path"], device, cfg_scale
            )
            print(json.dumps({"id": cid, "ok": True, "duration": round(duration, 2)}))
        except Exception as e:
            log(traceback.format_exc())
            print(json.dumps({"id": cid, "ok": False, "error": str(e)}))
        sys.stdout.flush()


if __name__ == "__main__":
    main()
