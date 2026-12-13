"""Export one checked invoice without overwriting existing files."""
import csv, sys
from pathlib import Path
from engine import evaluate

def safe(value):
    if isinstance(value,str) and value.lstrip().startswith(('=', '+','-','@')):
        return "'"+value
    return value

def export(text,path):
    invoice=evaluate({'text':text})
    rows=[['Invoice','Date','Currency','Item','Quantity','Unit cents','Line cents']]
    for line in invoice['items']:
        rows.append([safe(invoice['invoice']),invoice['date'],invoice['currency'],safe(line['name']),
                     line['quantity'],line['unit_cents'],line['quantity']*line['unit_cents']])
    path=Path(path)
    if path.suffix.lower()=='.xlsx':
        from openpyxl import Workbook
        book=Workbook()
        sheet=book.active
        sheet.title='Line items'
        sheet.freeze_panes='A2'
        for row in rows:
            sheet.append(row)
        with path.open('xb') as f:
            book.save(f)
    elif path.suffix.lower()=='.csv':
        with path.open('x',encoding='utf-8-sig',newline='') as f:
            csv.writer(f).writerows(rows)
    else:
        raise ValueError('Choose CSV or XLSX')
if __name__=='__main__':
    export(Path(sys.argv[1]).read_text(encoding='utf-8'),sys.argv[2])
