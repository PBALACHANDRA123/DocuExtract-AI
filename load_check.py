"""Local-only concurrency and recovery test for the sample endpoint."""
import json, os, platform, tempfile, threading, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import Request,urlopen
import app

class Quiet(app.Handler):
    def log_message(self,*args):
        pass
def main():
    data=Path("public/sample.json").read_bytes()
    expected=json.loads(Path("expected.json").read_text())
    with tempfile.TemporaryDirectory() as d:
        app.DATABASE=str(Path(d)/"runs.sqlite3")
        os.environ["RUN_TOKEN"]="test-only"
        os.environ["STORE_RESULTS"]="1"
        with app.ThreadingHTTPServer(("127.0.0.1",0),Quiet) as server:
            threading.Thread(target=server.serve_forever,daemon=True).start()
            def run(_):
                try:
                    start=time.perf_counter()
                    req=Request(f"http://127.0.0.1:{server.server_port}/api/run",data,
                                {"Content-Type":"application/json","Authorization":"Bearer test-only"})
                    with urlopen(req,timeout=8) as res:
                        if res.status!=200 or json.load(res)!=expected:return None
                    return (time.perf_counter()-start)*1000
                except (OSError,ValueError):return None
            records=[]
            for n in (1,8,32,1):
                with ThreadPoolExecutor(n) as pool:
                    times=sorted(x for x in pool.map(run,range(100)) if x is not None)
                records.append(dict(clients=n,requests=100,failures=100-len(times),
                    p95_success_ms=round(times[(95*len(times)-1)//100],2) if times else None))
            server.shutdown()
    print(json.dumps(dict(python=platform.python_version(),arch=platform.machine(),loopback=True,phases=records),indent=2))
    if any(r["failures"] for r in records):raise SystemExit(1)
if __name__=="__main__":main()
