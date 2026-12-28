"""Verify the isolated Stage 10 distribution against the checked-in client."""
from hashlib import sha256
from pathlib import Path
import subprocess
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
ARTIFACTS = ROOT / "stage-10-artifacts"
ARCHIVE = ARTIFACTS / "miy-prostir-stage10-https.zip"
EXPECTED_DIGEST = "7f43ac604985c4497adab196bb76a0cb1169dc2cb8831de4f0b54044b9cecf78"
PACKAGING = {".nojekyll": b"", "config.js": b"window.MP_CONFIG = {};\n"}


def verify():
    digest = sha256(ARCHIVE.read_bytes()).hexdigest()
    assert digest == EXPECTED_DIGEST, digest
    expected = (ARTIFACTS / "zip-files.txt").read_text().splitlines()
    with ZipFile(ARCHIVE) as archive:
        assert len(expected) == len(set(expected)) == 66
        assert sorted(archive.namelist()) == sorted(expected)
        assert archive.testzip() is None
        for name in expected:
            content = PACKAGING.get(name)
            if content is None:
                content = subprocess.check_output(["git", "show", f"HEAD:{name}"], cwd=ROOT)
            assert archive.read(name) == content, name
    print(f"U10: {len(expected)} files, CRC, empty config and client bytes verified; SHA-256 {digest}")


if __name__ == "__main__":
    verify()
