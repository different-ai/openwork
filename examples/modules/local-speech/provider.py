"""Local audio.transcribe@1 service. Use a trusted, already downloaded checkpoint."""
import hmac
import json
import os
import re
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
import torch
import whisper


def serve():
    token = os.environ["SPEECH_TOKEN"]
    if not re.fullmatch("[A-Za-z0-9_-]{32,256}", token):
        raise ValueError("SPEECH_TOKEN must be a fresh 32–256 character base64url value")
    path = Path(os.environ.get("SPEECH_CHECKPOINT", "~/.cache/whisper/base.en.pt")).expanduser()
    if not path.is_file():
        raise ValueError("Set SPEECH_CHECKPOINT to an existing local Whisper checkpoint")
    torch.set_num_threads(min(4, os.cpu_count() or 1))
    model = whisper.load_model(str(path.resolve()), device="cpu")
    available = threading.BoundedSemaphore()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass  # No audio, text or credentials in logs.

        def do_POST(self):
            self.connection.settimeout(5)
            if self.path != "/v1/transcribe":
                return self.send_error(404)
            if not hmac.compare_digest(self.headers.get("Authorization", "").encode(), b"Bearer " + token.encode()):
                return self.send_error(401)
            size = self.headers.get("Content-Length", "")
            if self.headers.get("Content-Type") != "audio/webm" or not re.fullmatch("[0-9]{1,7}", size):
                return self.send_error(400)
            if not 0 < int(size) <= 2 * 1024 * 1024:
                return self.send_error(413)
            if not available.acquire(blocking=False):
                return self.send_error(429)
            try:
                content = self.rfile.read(int(size))
                if len(content) != int(size):
                    return self.send_error(400)
                # Decode one bounded audio stream through pipes. No shell or input paths.
                result = subprocess.run([
                    "ffmpeg", "-nostdin", "-loglevel", "error", "-protocol_whitelist", "pipe",
                    "-threads", "1", "-f", "webm", "-i", "pipe:0", "-vn", "-t", "31",
                    "-ac", "1", "-ar", "16000", "-f", "f32le", "pipe:1",
                ], input=content, capture_output=True, timeout=5, check=True)
                samples = np.frombuffer(result.stdout, dtype="<f4").copy()
                if not 0 < samples.size <= 16000 * 30.25 or not np.isfinite(samples).all():
                    return self.send_error(422)
                text = model.transcribe(samples, temperature=0, fp16=False, verbose=None)["text"].strip()
                if not text:
                    return self.send_error(422)
                body = json.dumps({"text": text}).encode()
                self.send_response(200)
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except (subprocess.SubprocessError, ValueError, RuntimeError):
                self.send_error(422)
            finally:
                available.release()

    with ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("SPEECH_PORT", 0))), Handler) as server:
        print(json.dumps({"port": server.server_port}), flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    serve()
