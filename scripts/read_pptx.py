"""
PPTX content extractor — reads text from each slide of a .pptx file.
Output: JSON array to stdout, one object per slide.
"""
import sys, os, json, io, glob

# Force UTF-8 output
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')

def read_pptx(pptx_path):
    from pptx import Presentation
    prs = Presentation(pptx_path)
    slides = []
    for i, slide in enumerate(prs.slides):
        texts = []
        for shape in slide.shapes:
            if shape.has_text_frame:
                for para in shape.text_frame.paragraphs:
                    text = para.text.strip()
                    if text:
                        texts.append(text)
        slides.append({
            "slide": i + 1,
            "texts": texts,
            "joined": "\n".join(texts)
        })
    return slides

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: read_pptx.py <pptx_file>", file=sys.stderr)
        sys.exit(1)

    pptx_path = sys.argv[1]
    if not os.path.exists(pptx_path):
        print(f"File not found: {pptx_path}", file=sys.stderr)
        sys.exit(1)

    slides = read_pptx(pptx_path)
    json.dump(slides, sys.stdout, ensure_ascii=False, indent=2)
