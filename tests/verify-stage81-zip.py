"""Verify the isolated Stage 8.1 distribution against the checked-in client."""
from hashlib import sha256
from pathlib import Path
import subprocess
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
ARTIFACTS = ROOT / "stage-8.1-artifacts"
ARCHIVE = ARTIFACTS / "miy-prostir-stage81-https.zip"
EXPECTED_DIGEST = "d5656ca3d3da80bff4e5b7f8b7433e17c6291f2d260c2007a5bdd41d64fbc369"
PACKAGING = {".nojekyll": b"", "config.js": b"window.MP_CONFIG = {};\n"}


def verify():
    digest = sha256(ARCHIVE.read_bytes()).hexdigest()
    assert digest == EXPECTED_DIGEST, digest
    expected = (ARTIFACTS / "zip-files.txt").read_text().splitlines()
    with ZipFile(ARCHIVE) as archive:
        assert len(expected) == len(set(expected)) == 63
        assert sorted(archive.namelist()) == sorted(expected)
        assert archive.testzip() is None
        for name in expected:
            content = PACKAGING.get(name)
            if content is None:
                content = subprocess.check_output(["git", "show", f"HEAD:{name}"], cwd=ROOT)
            assert archive.read(name) == content, name
    print(f"Q20: {len(expected)} files, CRC, empty config and client bytes verified; SHA-256 {digest}")


if __name__ == "__main__":
    verify()
