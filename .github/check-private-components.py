"""Reject private native components in the desktop source tree, including ZIP/TAR members."""
import hashlib
import io
import os
from pathlib import Path
import subprocess
import tarfile
import zipfile

NAMES = {"qn.exe", "qnpy-service.exe"}
HASHES = {
    "a98fee6864972a61209b726e9449e8b32e7729aa4c3b6570715c1bc9ea0c0828",
    "5f3d78bd7d8137be7ae5b7d0f889b4eb0f74d9be7a58e52ea39c952b5c8890a8",
}
LIMIT = 256 * 1024 * 1024


def inspect(name, stream, budget, depth=0):
    if name.replace("\\", "/").split("/")[-1].casefold() in NAMES:
        raise ValueError("private component filename")
    if depth > 8:
        raise ValueError("nested archive limit exceeded")
    data = stream.read(min(LIMIT, budget[0]) + 1)
    budget[0] -= len(data)
    if len(data) > LIMIT or budget[0] < 0:
        raise ValueError("source archive exceeds inspection limit")
    if hashlib.sha256(data).hexdigest() in HASHES:
        raise ValueError("private component content")
    obj = io.BytesIO(data)
    if zipfile.is_zipfile(obj):
        with zipfile.ZipFile(obj) as archive:
            for member in archive.infolist():
                if not member.is_dir():
                    with archive.open(member) as content:
                        inspect(member.filename, content, budget, depth + 1)
    elif name.lower().endswith((".tar", ".tar.gz", ".tgz", ".tar.xz", ".tar.bz2")):
        with tarfile.open(fileobj=obj) as archive:
            for member in archive:
                if member.isfile():
                    with archive.extractfile(member) as content:
                        inspect(member.name, content, budget, depth + 1)


for filename in subprocess.check_output(["git", "ls-files", "-z"]).split(b"\0"):
    if not filename:
        continue
    path = Path(os.fsdecode(filename))
    if path.is_symlink() or not path.is_file():
        continue
    try:
        with path.open("rb") as stream:
            inspect(str(path), stream, [LIMIT])
    except (ValueError, RuntimeError, OSError, tarfile.TarError, zipfile.BadZipFile) as error:
        raise SystemExit(f"{path}: {error}")
