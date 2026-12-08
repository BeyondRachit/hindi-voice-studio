import asyncio
import json
import os
from pathlib import Path
import subprocess
import sys
import urllib.error
import urllib.request

from websockets.asyncio.client import connect

SITE = "wss://hindi-voice-studio.voice-studio-cloud.workers.dev/api/bridge"
LOCAL = "http://127.0.0.1:4181"
HOME = Path(os.environ["LOCALAPPDATA"]) / "CloudVoiceStudio"
CLIENT = urllib.request.build_opener(urllib.request.ProxyHandler({}))
LIMIT = 32 * 1024 * 1024


def local(path, body=None):
    if path not in ("/api/draft", "/api/render", "/api/status"):
        raise ValueError("Invalid Studio route")
    request = urllib.request.Request(
        LOCAL + path,
        data=json.dumps(body, ensure_ascii=False).encode() if body is not None else None,
        headers={"Origin": LOCAL, "Content-Type": "application/json"},
    )
    try:
        response = CLIENT.open(request, timeout=95 if body is not None else 5)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        data = response.read(LIMIT + 1)
        if len(data) > LIMIT:
            raise ValueError("Local Studio result exceeds its size limit")
        return response.status, response.headers, data


def startup():
    try:
        local("/api/status")
    except OSError:
        studio = Path(__file__).resolve().parents[1] / "hindi-voice" / "studio_server.py"
        subprocess.Popen([sys.executable, "-B", str(studio)], cwd=studio.parent,
                         creationflags=subprocess.CREATE_NO_WINDOW,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


async def run_job(socket, job):
    identifier, path = job["id"], job["path"]
    try:
        body = job["body"]
        if path == "/api/draft":
            body["language"] = "Hindi"
        elif path == "/api/render":
            body["engine"] = "google"
        status, headers, data = await asyncio.to_thread(local, path, body)
        if status == 200 and path == "/api/render":
            duration = str(round(float(headers["X-Audio-Duration"])))
            await socket.send(identifier.encode() + duration.rjust(4).encode() + data)
            return
        result = json.loads(data)
    except (OSError, ValueError, KeyError, TypeError):
        status = 503
        result = {"code": "LOCAL_STUDIO", "error": "The laptop Studio did not reply.",
                  "solution": "Open FreeLLMAPI on the laptop and retry."}
    await socket.send(json.dumps({"id": identifier, "status": status, "body": result}))


async def heartbeat(socket):
    while True:
        try:
            status, _, data = await asyncio.to_thread(local, "/api/status")
            ready = status == 200 and json.loads(data).get("router") is True
        except (OSError, ValueError):
            ready = False
        await socket.send(json.dumps({"ready": ready}))
        await asyncio.sleep(12)


async def main():
    token = (HOME / "bridge.key").read_text(encoding="utf-8").strip()
    startup()
    while True:
        try:
            async with connect(SITE, additional_headers={"Authorization": "Bearer " + token},
                               proxy=None, open_timeout=10) as socket:
                tasks = {asyncio.create_task(heartbeat(socket))}
                try:
                    async for message in socket:
                        job = asyncio.create_task(run_job(socket, json.loads(message)))
                        tasks.add(job)
                        job.add_done_callback(tasks.discard)
                finally:
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
        except (OSError, TimeoutError, ValueError, KeyError, TypeError) as error:
            print(f"Connector reconnecting: {type(error).__name__}", flush=True) if sys.stdout else None
        except Exception as error:
            print(f"Connector reconnecting: {type(error).__name__}", flush=True) if sys.stdout else None
        await asyncio.sleep(6)


if __name__ == "__main__":
    asyncio.run(main())
