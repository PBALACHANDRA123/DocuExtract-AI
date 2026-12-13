# DocuExtract AI

Extract and reconcile invoice fields from digital text.

A deterministic parser reads invoice metadata and pipe-separated line items. It validates calendar dates and performs integer-cent reconciliation. The supported text layout is shown in the sample. PDF parsing, OCR, and model inference are outside this implementation.

## Run locally

Use Python 3.11 or later. The core demo uses only the Python standard library.

```sh
python app.py
```

Open http://127.0.0.1:8000 to edit the checked-in sample and run the analysis.

```sh
python -m unittest -v
python benchmark.py
docker build -t portfolio-app .
docker run --rm -p 127.0.0.1:8000:8000 -v portfolio-data:/data portfolio-app
```

## Architecture

```mermaid
flowchart LR
  Browser[Browser] --> API[HTTP JSON API]
  API --> Engine[Analysis engine]
  API --> Store[SQLite run history]
  Tests[Tests and benchmark] --> Engine
```

`POST /api/run` accepts up to 64 KiB of JSON. The example input and expected output are in `public/sample.json` and `expected.json`. SQLite retains the last 100 successful results. The demo uses one shared on-disk store, so use synthetic data. It binds to loopback by default and needs a managed ingress with authentication and request limits for private data or an exposed deployment.

Benchmarks use 100 warm-up calls and 1,000 timed calls against the sample. They exclude HTTP and SQLite overhead. The workflow builds and smoke-tests the image when GitHub Actions executes the workflow.

## Browser demo

[Run the sample engine](https://pbalachandra123.github.io/demos.html?project=DocuExtract-AI). The browser runs the Python engine via WebAssembly. Run locally or use the container for the HTTP API and persistent run history. Successful main-branch CI runs export the smoke-tested image as a GitHub Actions artifact for seven days.

## Local document reader

Install Tesseract with English data and `python -m pip install -r requirements-files.txt`. Run `python read_invoice.py sample.pdf` on a trusted single-page file. A page without a text layer goes through OCR. Check all OCR results and malformed documents manually. Output contains invoice text, so keep it private. The server still takes JSON text only.

Run `OMP_THREAD_LIMIT=1 python eval_files.py` for the [generated document checks](evidence/documents.jsonl). The reference uses the same parser on pristine text. These checks measure preservation through rendering and extraction for one template. They do not establish general invoice accuracy.

## Reviewed line-item exports

Inspect raw OCR text against the source and correct it in a plain text editor before exporting. Run `python export_invoice.py reviewed.txt lines.csv` or use `lines.xlsx` with the optional dependencies. The exporter validates totals again, escapes leading spreadsheet formula markers and refuses to overwrite files. Currency values use integer cents. Browser JSON input supports editing and a CSV download for successful parses.

## Local API controls and load checks

When RUN_TOKEN is set, POST /api/run requires the matching bearer token. Use an API client in this mode. The sample UI sends no credentials. STORE_RESULTS=0 skips SQLite writes for future runs. It does not erase historical results. Neither setting creates user accounts. Keep this development server on loopback with synthetic inputs. Avoid sensitive information in saved runs. Run `python load_check.py` from the repository root to replay the bundled sample against a temporary local SQLite database. See evidence/load.json for measured latency and failures by concurrency level.
