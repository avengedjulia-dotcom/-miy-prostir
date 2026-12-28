"""Build the isolated Stage 10 bundle with a deterministic manifest."""
from hashlib import sha256
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parents[1]
artifacts = root / "stage-10-artifacts"
target = artifacts / "miy-prostir-stage10-https.zip"
overrides = {".nojekyll": b"", "config.js": b"window.MP_CONFIG = {};\n"}
with ZipFile(target, "w") as archive:
    for name in (artifacts / "zip-files.txt").read_text().splitlines():
        content = overrides[name] if name in overrides else (root / name).read_bytes()
        entry = ZipInfo(name)
        entry.external_attr = 0o100644 << 16
        archive.writestr(entry, content, compress_type=ZIP_DEFLATED, compresslevel=9)
print(sha256(target.read_bytes()).hexdigest())
