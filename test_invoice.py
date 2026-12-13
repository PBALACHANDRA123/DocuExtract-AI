import json, unittest
from pathlib import Path
from engine import evaluate

class InvoiceTests(unittest.TestCase):
    def test_review_cases(self):
        text=json.loads(Path("public/sample.json").read_text())["text"]
        for invalid in [text.replace("241.00","240.00"),text.replace("12-10","02-30"),
                        text+"\nInvoice: duplicate",text.split("Total")[0]]:
            with self.assertRaises(ValueError):
                evaluate({"text":invalid})
