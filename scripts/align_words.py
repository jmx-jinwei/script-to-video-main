"""词级对轴脚本 —— faster-whisper 把每页配音对齐到字/词。

用法：python align_words.py <manifest.json>
manifest: {"language": "en"|null, "pages": [{"wav": "...", "out": "..."}]}
输出：每个 out 写 JSON 数组 [{w, s, e}]（词 + 页内相对秒）。
模型 'small' int8 CPU 推理；首次运行会自动下载权重（~180MB）。
"""
import sys
import json
from faster_whisper import WhisperModel


def main():
    manifest = json.load(open(sys.argv[1], encoding="utf-8"))
    model = WhisperModel(
        manifest.get("model", "small"), device="cpu", compute_type="int8"
    )
    language = manifest.get("language") or None
    for page in manifest["pages"]:
        segs, _info = model.transcribe(
            page["wav"],
            word_timestamps=True,
            language=language,
            vad_filter=True,
            beam_size=1,
        )
        words = []
        for seg in segs:
            for w in seg.words or []:
                token = (w.word or "").strip()
                if token:
                    words.append(
                        {"w": token, "s": round(w.start, 3), "e": round(w.end, 3)}
                    )
        with open(page["out"], "w", encoding="utf-8") as f:
            json.dump(words, f, ensure_ascii=False)
        print("aligned", page["out"], len(words), "words")


if __name__ == "__main__":
    main()
