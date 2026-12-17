"""Package the verified bundle for the existing encrypted transfer tool."""
import argparse, base64, gzip, json
from datetime import datetime, timezone
from pathlib import Path
p=argparse.ArgumentParser()
p.add_argument('intent',choices=['preview','apply'])
p.add_argument('input',type=Path)
p.add_argument('output',type=Path)
a=p.parse_args()
data=json.loads(a.input.read_text())
data['intent']=a.intent
data['admitted_at']=datetime.now(timezone.utc).isoformat()
packed=gzip.compress(json.dumps(data,ensure_ascii=False,separators=(',',':')).encode())
with a.output.open('x') as f:
    json.dump({'codec':'gzip-json-v1','data':base64.b64encode(packed).decode('ascii')},f,separators=(',',':'))
a.output.chmod(0o600)
