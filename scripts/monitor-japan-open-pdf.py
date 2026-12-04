import hashlib
import io
import json
import logging
import re
import sys
import unicodedata


STROKES = {"自由形": "FR", "背泳ぎ": "BK", "平泳ぎ": "BR", "バタフライ": "FL", "個人メドレー": "IM"}
COLUMNS = [("M", "SCM"), ("M", "LCM"), ("F", "SCM"), ("F", "LCM")]
TIME = re.compile(r"(?:(\d{1,2}):)?([0-5]\d)\.(\d{2})")


def extract(body):
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(body), strict=True)
    if reader.is_encrypted or not 2 <= len(reader.pages) <= 20:
        raise ValueError("unverified page layout")
    if any(len(page.images) for page in reader.pages[:2]):
        raise ValueError("unverified images")
    first, second = [unicodedata.normalize("NFKC", page.extract_text(
        extraction_mode="layout", layout_mode_space_vertically=False,
    )) for page in reader.pages[:2]]
    if "ジャパンオープン2026(50m)" not in first:
        raise ValueError("edition mismatch")
    lead, standard = second.split("(2)標準記録")
    table, _ = standard.split("(3)申込金", 1)
    lines = [line for line in table.splitlines() if line.strip()]
    notes = [line.strip() for line in lines if line.lstrip().startswith("※")]
    layout = [line for line in lines if not line.lstrip().startswith("※")]
    conditions = hashlib.sha256(" ".join((first + "\n" + lead + "\n" + "\n".join(notes)).split()).encode()).hexdigest()
    if len(layout) != 19 or layout[0].split() != ["種目", "男", "子", "女", "子"]:
        raise ValueError("invalid table layout")
    headings = list(re.finditer(r"短水路|長水路", layout[1]))
    if [match.group() for match in headings] != ["短水路", "長水路", "短水路", "長水路"]:
        raise ValueError("invalid course headings")
    rows = []
    seen = set()
    stroke = None
    for line in layout[2:]:
        match = re.fullmatch(r"(.*?)\s+(50|100|200|400|800|1500)m(\s+.+)", line)
        if not match:
            raise ValueError("invalid distance")
        label = "".join(match[1].split())
        if label:
            stroke = STROKES[label]
        if not stroke:
            raise ValueError("missing stroke")
        event = stroke + "_" + match[2]
        entries = list(TIME.finditer(line, match.start(3)))
        if TIME.sub("", match[3]).strip() or not entries:
            raise ValueError("invalid time")
        for entry in entries:
            column = min(range(4), key=lambda index: abs(headings[index].start() - entry.start()))
            if abs(headings[column].start() - entry.start()) > 5 or (event, column) in seen:
                raise ValueError("unverified table column")
            seen.add((event, column))
            gender, course = COLUMNS[column]
            time_ms = (int(entry[1] or 0) * 6000 + int(entry[2]) * 100 + int(entry[3])) * 10
            rows.append(dict(eventCode=event, ageMin=0, ageMax=99, course=course, gender=gender, timeMs=time_ms))
    if len(rows) != 64:
        raise ValueError("invalid coverage")
    return dict(conditions=conditions, rows=rows)


if __name__ == "__main__":
    logging.disable(logging.CRITICAL)
    try:
        print(json.dumps(extract(sys.stdin.buffer.read(8 * 1024 * 1024 + 1))))
    except ImportError:
        print('{"code":"paper_unavailable"}')
    except Exception:
        print('{"code":"paper_disagrees"}')
