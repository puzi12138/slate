import hashlib
import http.server
import io
import os
import pathlib
import subprocess
import sys
import tarfile
import tempfile
import threading
import time

VERSION = "24.19.0"
HEADER = b"/* header fixture */\n"
WINDOWS_LIBRARY = b"library fixture\n"
ARCHIVE_NAME = f"node-v{VERSION}-headers.tar.gz"
CASES = ("file", "remote", "late-tail", "checksum-mismatch")
LATE_TAIL = b"\0" * 8


def digest(data):
    return hashlib.sha256(data).hexdigest()


def make_header_archive():
    first = io.BytesIO()
    with tarfile.open(fileobj=first, mode="w:gz") as pack:
        for name, content in [("node.h", HEADER), ("common.gypi", b"{}\n")]:
            entry = tarfile.TarInfo(f"node-v{VERSION}/include/node/{name}")
            entry.size = len(content)
            pack.addfile(entry, io.BytesIO(content))
    return first.getvalue()


class Fixture(http.server.BaseHTTPRequestHandler):
    archive = make_header_archive()

    def log_message(self, *_):
        pass

    def do_GET(self):
        case, version, artifact = self.path.lstrip("/").split("/", 2)
        if case not in CASES or version != f"v{VERSION}":
            self.send_error(404)
            return

        archive = self.archive + LATE_TAIL if case == "late-tail" else self.archive
        expected_archive_digest = "0" * 64 if case == "checksum-mismatch" else digest(archive)
        if artifact == ARCHIVE_NAME:
            body = archive
        elif artifact == "SHASUMS256.txt":
            body = (
                f"{expected_archive_digest}  {ARCHIVE_NAME}\n"
                f"{digest(WINDOWS_LIBRARY)}  win-x64/node.lib\n"
            ).encode()
        elif artifact == "win-x64/node.lib":
            body = WINDOWS_LIBRARY
        else:
            self.send_error(404)
            return

        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if case == "late-tail" and artifact == ARCHIVE_NAME:
            self.wfile.write(self.archive)
            self.wfile.flush()
            time.sleep(0.3)
            self.wfile.write(LATE_TAIL)
        else:
            self.wfile.write(body)


def check(gyp_bin, root, port):
    pnp_path = pathlib.Path(".pnp.cjs").resolve(strict=True)
    archive_path = root / ARCHIVE_NAME
    archive_path.write_bytes(Fixture.archive)
    env = os.environ.copy()
    env["NO_PROXY"] = "127.0.0.1,localhost"
    env["no_proxy"] = env["NO_PROXY"]

    for case in CASES:
        devdir = root / case
        command = [
            "node", "--require", str(pnp_path), gyp_bin, "install", VERSION,
            f"--devdir={devdir}", f"--dist-url=http://127.0.0.1:{port}/{case}",
        ]
        if os.name == "nt":
            command.append("--arch=x64")
        if case == "file":
            command.append(f"--tarball={archive_path}")
        result = subprocess.run(
            command, env=env, capture_output=True, text=True,
            encoding="utf8", errors="replace", timeout=25,
        )
        output = result.stdout + result.stderr
        header = devdir / VERSION / "include/node/node.h"
        if case == "checksum-mismatch":
            assert result.returncode != 0 and "not match remote" in output, output
            assert not header.exists()
        else:
            assert result.returncode == 0, output
            assert header.read_bytes() == HEADER
            if os.name == "nt":
                assert (devdir / VERSION / "x64/node.lib").read_bytes() == WINDOWS_LIBRARY
        print(case, "PASS")


with tempfile.TemporaryDirectory(prefix="slate-gyp-") as directory:
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server:
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            check(sys.argv[1], pathlib.Path(directory), server.server_port)
        finally:
            server.shutdown()
            thread.join()
