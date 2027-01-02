# /// script
# requires-python = ">=3.12"
# dependencies = ["fonttools==4.59.0"]
# ///
"""Writes assets/fonts/ContentIcons.ttf, the Phosphor icons that stand inside of a sentence.

Run it after a change of GLYPHS here or in src/shared/mentions/mentionGlyphs.ts:
./manage.py toolbox uv run --no-project --script src/mobile/scripts/content-icons-font.py
"""

import re
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.misc.transform import Transform
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.svgLib.path import parse_path

MOBILE = Path(__file__).resolve().parent.parent
ICONS = MOBILE / "node_modules/phosphor-react-native/src/defs"
FONT = MOBILE / "assets/fonts/ContentIcons.ttf"
WEIGHT = "bold"

GLYPHS = {
    0xE000: "FileText",
    0xE001: "File",
    0xE002: "FolderSimple",
    0xE003: "CheckSquare",
    0xE004: "Kanban",
    0xE005: "CalendarBlank",
    0xE006: "ChatCircle",
    0xE007: "ChatText",
    0xE008: "Phone",
    0xE009: "Door",
    0xE00A: "Tag",
    0xE00B: "Robot",
    0xE00C: "Timer",
    0xE00D: "LinkSimple",
    0xE00E: "Lock",
    0xE00F: "Trash",
}

UNITS = 1000
VIEW_BOX = 256
# The drawing fills about three quarters of its box. Its middle stands at half the height of a
# capital letter, and the box stays inside of the line of Roboto and San Francisco.
SIZE = 1080
SIDE = 940
MIDDLE = 356
ASCENT, DESCENT = 880, 200


def outline(icon: str) -> str:
    source = (ICONS / f"{icon}.tsx").read_text()
    weight = source.split(f"'{WEIGHT}',", 1)[1].split("</>", 1)[0]
    return " ".join(re.findall(r' d="([^"]+)"', weight))


def draw(icon: str):
    scale = SIZE / VIEW_BOX
    place = Transform(
        scale, 0, 0, -scale, (SIDE - SIZE) / 2, MIDDLE + SIZE / 2
    )
    glyph = TTGlyphPen(None)
    parse_path(outline(icon), TransformPen(Cu2QuPen(glyph, max_err=1), place))
    return glyph.glyph()


def main() -> None:
    names = {code: f"uni{code:04X}" for code in GLYPHS}
    glyphs = {".notdef": TTGlyphPen(None).glyph()}
    glyphs |= {names[code]: draw(icon) for code, icon in GLYPHS.items()}

    font = FontBuilder(UNITS, isTTF=True)
    font.setupGlyphOrder(list(glyphs))
    font.setupCharacterMap(names)
    font.setupGlyf(glyphs)
    font.setupHorizontalMetrics(
        {name: (SIDE, getattr(glyph, "xMin", 0)) for name, glyph in glyphs.items()}
    )
    font.setupHorizontalHeader(ascent=ASCENT, descent=-DESCENT)
    font.setupNameTable(
        {
            "familyName": "ContentIcons",
            "styleName": "Regular",
            "copyright": "Phosphor Icons, MIT License, https://github.com/phosphor-icons",
        }
    )
    font.setupOS2(
        sTypoAscender=ASCENT, sTypoDescender=-DESCENT, usWinAscent=ASCENT, usWinDescent=DESCENT
    )
    font.setupPost()
    FONT.parent.mkdir(exist_ok=True)
    font.save(FONT)
    print(f"{FONT} {FONT.stat().st_size} bytes")


main()
