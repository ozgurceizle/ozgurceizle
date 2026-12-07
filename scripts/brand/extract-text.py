"""Host Grotesk (OFL, @fontsource-variable/host-grotesk) harflerini SVG path'e çevirir.

Marka görselleri font kurulu olmayan her yerde aynı görünsün diye yazılar
path olarak saklanır. Çıktı: brand/source/text.json
Gerekenler: pip install fonttools brotli
Çalıştır:  python scripts/brand/extract-text.py
"""
import json, pathlib
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = pathlib.Path(__file__).resolve().parents[2]
FONTS = ROOT / "node_modules/@fontsource-variable/host-grotesk/files"

TEXTS = {
    "wordmark": ("Özgürce İzle", 700, -0.02),
    "tagline": ("Reklamsız. Açık kaynak. Her ekranda.", 500, 0.0),
}

def load(weight):
    # Değişken fonttan istenen kalınlıkta sabit bir kesim çıkar.
    return [instantiateVariableFont(TTFont(FONTS / f"host-grotesk-{sub}-wght-normal.woff2"), {"wght": weight})
            for sub in ("latin", "latin-ext")]

out = {}
for key, (text, weight, track) in TEXTS.items():
    fonts = load(weight)
    upm = fonts[0]["head"].unitsPerEm
    x, glyphs = 0.0, []
    for ch in text:
        for f in fonts:
            cmap = f.getBestCmap()
            if ord(ch) in cmap:
                gn, gs = cmap[ord(ch)], f.getGlyphSet()
                break
        else:
            raise SystemExit(f"Host Grotesk {weight} içinde yok: {ch!r}")
        pen = SVGPathPen(gs, ntos=lambda v: f"{v:.1f}".rstrip("0").rstrip("."))
        gs[gn].draw(TransformPen(pen, (1, 0, 0, -1, round(x, 1), 0)))
        d = pen.getCommands()
        if d:
            glyphs.append({"ch": ch, "d": d, "x": round(x, 1), "adv": f["hmtx"][gn][0]})
        x += f["hmtx"][gn][0] + track * upm
    os2 = fonts[0]["OS/2"]
    out[key] = {
        "text": text, "weight": weight, "upm": upm,
        "width": round(x - track * upm, 1),
        "capHeight": os2.sCapHeight, "ascender": os2.sTypoAscender, "descender": os2.sTypoDescender,
        "glyphs": glyphs,
    }

(ROOT / "brand/source/text.json").write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
print("brand/source/text.json yazıldı")
