"""Offline round trip through the same Python reader used by the editor."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from pptx import Presentation
from pptx.util import Inches


class PptxReadTest(unittest.TestCase):
    def test_pages_and_unicode(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "两页 [demo].pptx"
            deck = Presentation()
            labels = ["第一页 100%", "Page 2 / 演示"]
            for label in labels:
                page = deck.slides.add_slide(deck.slide_layouts[6])
                page.shapes.add_textbox(Inches(1), Inches(1), Inches(4), Inches(1)).text = label
            deck.save(path)
            result = subprocess.run(
                [sys.executable, str(Path(__file__).with_name("read_pptx.py")), str(path)],
                check=True, capture_output=True
            )
            self.assertEqual(json.loads(result.stdout), [
                {"slide": i, "texts": [text], "joined": text}
                for i, text in enumerate(labels, 1)
            ])


if __name__ == "__main__":
    unittest.main()
