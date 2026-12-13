import tempfile, json, pymupdf
from pathlib import Path
from read_invoice import extract
from engine import evaluate

with tempfile.TemporaryDirectory() as tmp:
    for kind in ["pdf","png"]:
        counts=dict.fromkeys(["invoice","currency","date","items","total_cents"],0)
        review=0
        for n in range(100):
            text=f"Invoice: INV-{1000+n}\nDate: 2026-12-10\nCurrency: INR\nItem: Cable | 2 | {100+n}.50\nTotal: {201+2*n}.00"
            sample=Path(tmp)/("invoice."+kind)
            with pymupdf.open() as doc:
                page=doc.new_page(width=400,height=150)
                page.insert_text((20,25),text,fontsize=16,fontname="cour")
                if kind=="pdf":
                    doc.save(sample)
                else:
                    page.get_pixmap().save(sample)
            result=extract(sample)
            review+=result["review"]
            expected=evaluate(dict(text=text))
            for key in counts:
                counts[key]+=result.get("invoice",{}).get(key)==expected[key]
        print(json.dumps(dict(template=kind,generated=100,exact_fields=counts,review=review)),flush=True)
