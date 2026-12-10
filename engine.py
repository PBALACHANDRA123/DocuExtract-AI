"""Parse invoice text using a strict, reconciled layout."""
from datetime import date
import re

def cents(raw):
    if not re.fullmatch(r"[0-9]{1,9}\.[0-9]{2}", raw):
        raise ValueError("Money fields require two decimal places")
    return int(raw.replace(".", ""))

def evaluate(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("text"), str):
        raise ValueError("Expected invoice text")
    fields = {}
    items = []
    for line in payload["text"].splitlines():
        if not line.strip():
            continue
        key, raw = (part.strip() for part in line.split(":", 1))
        if key == "Item":
            label, quantity, price = (part.strip() for part in raw.split("|"))
            if not label or not re.fullmatch(r"[1-9][0-9]{0,5}", quantity):
                raise ValueError("Invalid item name or quantity")
            items.append({"name": label, "quantity": int(quantity), "unit_cents": cents(price)})
        elif key in {"Invoice", "Date", "Currency", "Total"} and key not in fields:
            fields[key] = raw
        else:
            raise ValueError("Unexpected or duplicate invoice field")
    if len(fields) != 4 or not items or not fields["Invoice"] or not re.fullmatch(r"[A-Z]{3}", fields["Currency"]):
        raise ValueError("Missing or malformed invoice information")
    total = cents(fields["Total"])
    if sum(row["quantity"] * row["unit_cents"] for row in items) != total:
        raise ValueError("Invoice total does not match line items")
    return {"invoice": fields["Invoice"], "date": date.fromisoformat(fields["Date"]).isoformat(),
            "currency": fields["Currency"], "items": items, "total_cents": total}
