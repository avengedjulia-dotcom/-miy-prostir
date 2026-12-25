"""Verify the isolated Stage 8.3 distribution against the checked-in client."""
from hashlib import sha256
from pathlib import Path
import subprocess
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
ARTIFACTS = ROOT / "stage-8.3-artifacts"
ARCHIVE = ARTIFACTS / "miy-prostir-stage83-https.zip"
EXPECTED_DIGEST = "e0149e160997a6c042b7e2545023312f55b6493acda5edc2514185c54139db54"
PACKAGING = {".nojekyll": b"", "config.js": b"window.MP_CONFIG = {};\n"}


def verify():
    digest = sha256(ARCHIVE.read_bytes()).hexdigest()
    assert digest == EXPECTED_DIGEST, digest
    expected = (ARTIFACTS / "zip-files.txt").read_text().splitlines()
    with ZipFile(ARCHIVE) as archive:
        assert len(expected) == len(set(expected)) == 65
        assert sorted(archive.namelist()) == sorted(expected)
        assert archive.testzip() is None
        for name in expected:
            content = PACKAGING.get(name)
            if content is None:
                content = subprocess.check_output(["git", "show", f"HEAD:{name}"], cwd=ROOT)
            assert archive.read(name) == content, name
    print(f"S20: {len(expected)} files, CRC, empty config and client bytes verified; SHA-256 {digest}")


if __name__ == "__main__":
    verify()
