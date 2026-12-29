"""Local, read-only example of the OpenWork backend protocol. Standard library only."""

import hmac
import json
import os
import re
import signal
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

LIMIT = 1_048_576
IDENTIFIER = re.compile(r"[A-Za-z0-9][A-Za-z0-9_:-]{0,95}")
JSON_TYPE = re.compile(r'application/json(?:[ \t]*;[ \t]*charset[ \t]*=[ \t]*(?:utf-8|"utf-8"))?', re.I | re.ASCII)
DESCRIPTOR = Path(__file__).with_name("meetings.json").read_bytes()
SPEC = json.loads(DESCRIPTOR)
STORAGE = {
    ("demo", "office", "alex"): {
        "m1": {"id": "m1", "title": "Planning", "notes": "Review the launch checklist."}
    }
}


def searchMeetings(records, query):
    query = query.strip().casefold()
    return [{"id": row["id"], "title": row["title"]} for row in records.values()
            if query and query in row["title"].casefold()]


def getMeeting(records, id):
    return records.get(id)


HANDLERS = {"searchMeetings": searchMeetings, "getMeeting": getMeeting}


def invoke(call):
    if not isinstance(call, dict) or set(call) != {
        "protocol", "id", "revision", "name", "requestId", "actor", "permissions", "input"
    }:
        raise ValueError()
    if any(call[key] != SPEC[key] for key in ("protocol", "id", "revision")):
        raise ValueError()
    request_id = call["requestId"]
    fn = next((f for f in SPEC["functions"] if f["name"] == call["name"]), None)
    if not fn or fn["name"] not in HANDLERS or not isinstance(request_id, str) or not IDENTIFIER.fullmatch(request_id):
        raise ValueError()

    actor = call["actor"]
    if not isinstance(actor, dict) or set(actor) != {
        "organizationId", "installationId", "memberId", "actorId", "kind"
    } or not all(isinstance(v, str) and IDENTIFIER.fullmatch(v) for v in actor.values()):
        raise PermissionError()
    scope = (actor["organizationId"], actor["installationId"], actor["memberId"])
    person = actor["kind"] == "person" and actor["actorId"] == actor["memberId"]
    delegated = (actor["kind"] == "agent" and actor["actorId"] == "assistant"
                 and actor["actorId"] != actor["memberId"] and fn["tool"])
    if not (person or delegated) or scope not in STORAGE:
        raise PermissionError()
    if not call["permissions"] == fn["permissions"] == ["storage.read"]:
        raise PermissionError()

    # Both example functions require exactly one named string argument.
    args = call["input"]
    if not isinstance(args, dict) or args.keys() != fn["input"]["properties"].keys() or not all(
        isinstance(value, str) for value in args.values()
    ):
        raise ValueError()
    result = HANDLERS[fn["name"]](STORAGE[scope], **args)
    audit = {"actor": actor, "name": fn["name"], "requestId": request_id}
    print(json.dumps(audit), file=sys.stderr, flush=True)
    return json.dumps({"requestId": request_id, "result": result}).encode()


def unique_object(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError()
    return obj


class Service(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, *_):
        pass

    def send_error(self, code, *args, **kwargs):
        self.reply(code)

    def reply(self, status, body=b"{}"):
        if len(body) > LIMIT:
            status, body = 413, b"{}"
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def authorized(self):
        values = self.headers.get_all("Authorization", [])
        return len(values) == 1 and hmac.compare_digest(values[0].encode(), self.server.credential)

    def do_GET(self):
        if not self.authorized():
            return self.reply(401)
        if self.path != "/v1/describe":
            return self.reply(404)
        self.reply(200, DESCRIPTOR)

    def do_POST(self):
        if not self.authorized():
            return self.reply(401)
        if self.path != "/v1/invoke":
            return self.reply(404)
        types = self.headers.get_all("Content-Type", [])
        if len(types) != 1 or not JSON_TYPE.fullmatch(types[0].strip()):
            return self.reply(415)
        lengths = self.headers.get_all("Content-Length", [])
        if "Transfer-Encoding" in self.headers or len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,7}", lengths[0]):
            return self.reply(400)
        size = int(lengths[0])
        if size > LIMIT:
            # Closing a socket with a full receive queue can reset the connection
            # before the caller sees the 413. Discard a bounded amount of the
            # upload in small chunks. Never parse or keep oversized requests.
            self.close_connection = True
            self.reply(413)
            remaining = min(size, 2 * LIMIT)
            self.connection.settimeout(0.5)
            try:
                while remaining:
                    chunk = self.rfile.read(min(remaining, 65_536))
                    if not chunk:
                        break
                    remaining -= len(chunk)
            except OSError:
                pass
            return
        try:
            data = self.rfile.read(size)
            if len(data) != size:
                return self.reply(400)
            body = invoke(json.loads(data.decode("utf-8"), object_pairs_hook=unique_object))
        except PermissionError:
            return self.reply(403)
        except (ValueError, RecursionError):
            return self.reply(400)
        self.reply(200, body)


def stop(*_):
    raise KeyboardInterrupt()


if __name__ == "__main__":
    token = os.environ.get("OPENWORK_BACKEND_TOKEN", "")
    if not re.fullmatch(r"[A-Za-z0-9._~+/-]+=*", token):
        sys.exit("Provide a bearer token in OPENWORK_BACKEND_TOKEN.")
    signal.signal(signal.SIGTERM, stop)
    with ThreadingHTTPServer(("127.0.0.1", 0), Service) as server:
        server.credential = ("Bearer " + token).encode()
        print("http://127.0.0.1:" + str(server.server_port), flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
