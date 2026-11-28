"""Stand-in for NINA's Advanced API with a simulated mount.

HTTP (CORS enabled):  /v2/api/version, /v2/api/equipment/camera/capture (logs only),
                      /__pos  (test hook: current star offset from frame centre, pixels)
Websocket:            ws://127.0.0.1:1888/v2/mount  messages {"direction": "...", "rate": r}
                      Motion continues until rate 0 arrives or 2 s pass without a command
                      (the documented safety stop).
Usage: python3 mount_mock.py [honour_stop|ignore_stop] [start_dx] [start_dy] [port]
"""
import asyncio, json, math, sys, time
from websockets.asyncio.server import serve
from websockets.datastructures import Headers
from websockets.http11 import Response

HONOUR_STOP = (sys.argv[1] if len(sys.argv) > 1 else "honour_stop") == "honour_stop"
pos = [float(sys.argv[2]) if len(sys.argv) > 2 else 150.0, float(sys.argv[3]) if len(sys.argv) > 3 else -90.0]
PORT = int(sys.argv[4]) if len(sys.argv) > 4 else 1888
K = 1500.0                      # pixels per (rate unit x second)
ROT = math.radians(30)          # camera rotation relative to RA/Dec
DIRS = {"east": (1, 0), "west": (-1, 0), "north": (0, 1), "south": (0, -1)}
state = {"dir": None, "rate": 0.0, "last": 0.0, "msgs": 0}


def velocity():
    ex, ny = DIRS[state["dir"]]
    # RA axis -> image direction (cos, sin); Dec axis -> perpendicular, mirrored (typical Newtonian flip)
    vx = ex * math.cos(ROT) + ny * math.sin(ROT)
    vy = ex * math.sin(ROT) - ny * math.cos(ROT)
    return vx * K * state["rate"], vy * K * state["rate"]


async def ticker():
    t = time.time()
    while True:
        await asyncio.sleep(0.02)
        now = time.time(); dt = now - t; t = now
        if state["dir"] and state["rate"] > 0 and now - state["last"] < 2.0:
            vx, vy = velocity(); pos[0] += vx * dt; pos[1] += vy * dt


def http_reply(body, status=200):
    data = json.dumps(body).encode()
    return Response(status, "OK", Headers({"Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Content-Length": str(len(data))}), data)


def process_request(connection, request):
    path = request.path.split("?")[0]
    if path == "/v2/mount":
        return None  # websocket upgrade
    if path == "/__pos":
        q = request.path.split("?", 1)[1] if "?" in request.path else ""
        if q.startswith("set="):
            x, y = q[4:].split(","); pos[0], pos[1] = float(x), float(y)
        return http_reply({"pos": pos, "msgs": state["msgs"]})
    if path == "/v2/api/version":
        return http_reply({"Response": "2.2.13.0", "Success": True, "StatusCode": 200, "Error": "", "Type": "API"})
    if path == "/v2/api/equipment/camera/capture":
        return http_reply({"Response": "Capture finished", "Success": True, "StatusCode": 200, "Error": "", "Type": "API"})
    return http_reply({"Success": False, "Error": "unknown"}, 404)


async def handler(ws):
    async for raw in ws:
        m = json.loads(raw)
        if m.get("direction") not in DIRS or not isinstance(m.get("rate"), (int, float)):
            continue
        state["msgs"] += 1
        if m["rate"] == 0:
            if HONOUR_STOP: state["dir"] = None
            continue
        state.update(dir=m["direction"], rate=float(m["rate"]), last=time.time())


async def main():
    asyncio.create_task(ticker())
    async with serve(handler, "127.0.0.1", PORT, process_request=process_request):
        await asyncio.Future()

asyncio.run(main())
