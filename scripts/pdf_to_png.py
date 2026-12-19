"""
PDF to PNG converter — converts each page of a PDF file to a separate PNG.
Uses PyMuPDF (fitz) for reliable PDF rendering.
Usage: pdf_to_png.py <input.pdf> <output_dir>
"""
import sys, os, io

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')

def pdf_to_png(pdf_path, output_dir, dpi=200):
    import fitz  # PyMuPDF
    from PIL import Image
    os.makedirs(output_dir, exist_ok=True)

    doc = fitz.open(pdf_path)
    count = 0
    for i, page in enumerate(doc):
        zoom = dpi / 72.0
        mat = fitz.Matrix(zoom, zoom)
        pix = page.get_pixmap(matrix=mat)
        out_path = os.path.join(output_dir, f"page-{i+1:02d}.png")
        pix.save(out_path)

        # Ensure dimensions are even (required for yuv420p video encoding)
        img = Image.open(out_path)
        w, h = img.size
        if w % 2 != 0 or h % 2 != 0:
            new_w = w - (w % 2)
            new_h = h - (h % 2)
            img = img.resize((new_w, new_h), Image.LANCZOS)
            img.save(out_path)

        count += 1
    doc.close()
    print(f"{count} pages exported to {output_dir}")
    return count

if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("Usage: pdf_to_png.py <input.pdf> <output_dir> [dpi]", file=sys.stderr)
        sys.exit(1)

    pdf_path = sys.argv[1]
    output_dir = sys.argv[2]
    dpi = int(sys.argv[3]) if len(sys.argv) > 3 else 200

    pdf_to_png(pdf_path, output_dir, dpi)
