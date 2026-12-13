import json, tempfile, unittest
from pathlib import Path
from export_invoice import export
class Exports(unittest.TestCase):
    def test_csv(self):
        text=json.loads(Path('public/sample.json').read_text())['text'].replace('Cable','=1+1')
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/'out.csv'
            export(text,path)
            self.assertIn("'=1+1,2,12050,24100",path.read_text())
            with self.assertRaises(FileExistsError):
                export(text,path)
    def test_invalid(self):
        with self.assertRaises(ValueError):
            export('Total: 1.00','unused.csv')
