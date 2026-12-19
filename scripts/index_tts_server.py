"""IndexTTS-2 本地 HTTP 服务 —— 供 s2v 的 voice_provider: index 调用。

用法：
  1. 按上游文档安装 IndexTTS-2（pip 依赖 + 模型权重，见其 README）。
  2. 准备参考音色 wav（零样本克隆），放到任意路径并设环境变量：
       set INDEX_TTS_VOICE=D:\\voices\\narrator.wav
  3. 运行本脚本：python scripts/index_tts_server.py   （默认 127.0.0.1:8777）
  4. s2v 项目 demo.yaml 里写 voice_provider: index

接口：POST /tts  {"text": "...", "emotion": "兴奋"}  →  wav 字节
（IndexTTS-2 的情绪描述词与上游 API 如有变动，改本文件的 synthesize() 即可）
"""
import io
import os
import tempfile

from flask import Flask, request, Response

app = Flask(__name__)
TTS = None
VOICE = os.environ.get("INDEX_TTS_VOICE", "")


def get_tts():
    global TTS
    if TTS is None:
        from indextts.infer_v2 import IndexTTS2  # 按上游安装包调整
        TTS = IndexTTS2(device="cuda:0")
    return TTS


def synthesize(text: str, emotion: str) -> bytes:
    tts = get_tts()
    out = tempfile.mktemp(suffix=".wav")
    kwargs = dict(text=text, output_path=out)
    if VOICE:
        kwargs["spk_audio_prompt"] = VOICE
    if emotion and emotion != "平静":
        kwargs["emo_text"] = emotion  # IndexTTS-2 情绪描述控制
    tts.infer(**kwargs)
    with open(out, "rb") as f:
        data = f.read()
    os.unlink(out)
    return data


@app.post("/tts")
def tts():
    body = request.get_json(force=True)
    data = synthesize(body.get("text", ""), body.get("emotion", ""))
    return Response(data, mimetype="audio/wav")


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.environ.get("S2V_INDEX_TTS_PORT", "8777")))
