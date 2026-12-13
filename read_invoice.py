"""Read trusted local invoices. No upload or persistence."""
import json, subprocess, sys
from pathlib import Path
from engine import evaluate

def extract(path):
    import pymupdf
    if Path(path).stat().st_size > 10000000:
        raise ValueError("File exceeds 10 MB")
    with pymupdf.open(path) as doc:
        if len(doc)!=1:
            raise ValueError("Choose one invoice page")
        page=doc[0]
        text=page.get_text()
        scanned=not text.strip()
        if scanned:
            if page.rect.width*page.rect.height*9 > 20000000:
                raise ValueError("Image too large")
            image=page.get_pixmap(matrix=pymupdf.Matrix(3,3)).tobytes("png")
            text=subprocess.run(["tesseract","stdin","stdout","--psm","6"],
                input=image,stdout=subprocess.PIPE,check=True,timeout=20).stdout.decode()
    try:
        parsed=evaluate({"text":text})
    except ValueError:
        return dict(review=True,raw=text,reason="Check layout, fields and totals")
    return dict(review=scanned,invoice=parsed,raw=text)
if __name__=="__main__":
    print(json.dumps(extract(sys.argv[1]),indent=2))
