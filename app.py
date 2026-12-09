from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse
from pathlib import Path
from core import run
import json
app=FastAPI()
@app.get('/',response_class=HTMLResponse)
def home(): return Path(__file__).with_name('index.html').read_text()
@app.post('/run')
async def execute(request:Request):
    body=bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body)>65536: raise HTTPException(413,'Payload too large')
    try:
        data=json.loads(body)
        if not isinstance(data,dict): raise ValueError()
        return run(data)
    except (ValueError,TypeError,KeyError,OverflowError): raise HTTPException(400,'Invalid input')
