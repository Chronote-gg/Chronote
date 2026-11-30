"""Build the Linux x86_64 Lambda ZIP using the pinned manylinux FFmpeg distribution."""

import hashlib
import io
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WHEEL = "imageio_ffmpeg-0.6.0-py3-none-manylinux2014_x86_64.whl"
DIGEST = "c7e46fcec401dd990405049d2e2f475e2b397779df2519b544b8aab515195282"
url = f"https://files.pythonhosted.org/packages/py3/i/imageio-ffmpeg/{WHEEL}"
data = (
    Path(sys.argv[1]).read_bytes()
    if len(sys.argv) == 2
    else urllib.request.urlopen(url, timeout=90).read()
)
if hashlib.sha256(data).hexdigest() != DIGEST:
    raise ValueError("Unexpected FFmpeg wheel digest")
with (
    zipfile.ZipFile(io.BytesIO(data)) as wheel,
    zipfile.ZipFile(ROOT / "_infra/recording-mix.zip", "w") as target,
):

    def add(name, payload, mode):
        info = zipfile.ZipInfo(name)
        info.create_system = 3
        info.external_attr = mode << 16
        target.writestr(info, payload, compress_type=zipfile.ZIP_DEFLATED)

    (binary,) = [n for n in wheel.namelist() if "/binaries/ffmpeg-linux" in n]
    add("ffmpeg", wheel.read(binary), 0o100755)
    add("handler.py", (ROOT / "lambda/recording-mix/handler.py").read_bytes(), 0o100644)
    for name in wheel.namelist():
        if "LICENSE" in name.upper():
            add(name, wheel.read(name), 0o100644)
