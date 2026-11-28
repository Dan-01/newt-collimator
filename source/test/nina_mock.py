"""Minimal stand-in for NINA's Advanced API: /v2/api/version and /equipment/camera/capture."""
import json, sys, time
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlparse, parse_qs
CORS = sys.argv[1] == "cors"
LOG = sys.argv[2]
import glob, os, base64
HERE = os.path.dirname(os.path.abspath(__file__))
FRAMES = sorted(glob.glob(os.path.join(HERE, "small*.fits")))
HISTORY = []   # list of (path, iso time); oldest first, like NINA
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        u = urlparse(self.path); q = {k: v[0] for k, v in parse_qs(u.query).items()}
        if u.path == "/v2/api/version": body = {"Response": "2.2.13.0", "Success": True, "StatusCode": 200, "Error": "", "Type": "API"}
        elif u.path == "/v2/api/equipment/camera/capture":
            open(LOG, "a").write(json.dumps(q) + "\n")
            HISTORY.append((FRAMES[len(HISTORY) % len(FRAMES)], time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(time.time() + len(HISTORY)))))
            if q.get("waitForResult") == "true": time.sleep(float(q.get("duration", 1)))
            body = {"Response": "Capture finished", "Success": True, "StatusCode": 200, "Error": "", "Type": "API"}
        elif u.path == "/v2/api/image-history":
            if q.get("count") == "true": body = {"Response": len(HISTORY), "Success": True}
            else:
                i = int(q.get("index", 0)); body = {"Response": [{"Date": HISTORY[i][1], "ImageType": "SNAPSHOT"}], "Success": True}
        elif u.path.startswith("/v2/api/image/"):
            i = int(u.path.rsplit("/", 1)[1]); data = open(HISTORY[i][0], "rb").read()
            self.send_response(200); self.send_header("Content-Type", "application/octet-stream")
            if CORS: self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers(); self.wfile.write(data); return
        elif u.path == "/__add":   # test hook: pretend NINA took an image
            HISTORY.append((FRAMES[len(HISTORY) % len(FRAMES)], time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(time.time() + len(HISTORY)))))
            body = {"Success": True, "Response": len(HISTORY)}
        else: body = {"Success": False, "Error": "unknown"}
        data = json.dumps(body).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json")
        if CORS: self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers(); self.wfile.write(data)
HTTPServer(("127.0.0.1", 1888), H).serve_forever()
