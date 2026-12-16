import os
import runpy
import tempfile
import unittest
import zipfile
from pathlib import Path

archive_binary = runpy.run_path(str(Path(__file__).resolve().parents[2] / "build.py"))["archive_binary"]


class ReleaseArchiveTests(unittest.TestCase):
    def test_zip_ignores_local_file_metadata(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            binary = root / "binary"
            binary.write_bytes(b"release binary")
            for platform, member in (("macos", "vylk"), ("windows", "vylk.exe")):
                with self.subTest(platform=platform):
                    archive = root / f"vylk-1.0.0-{platform}-amd64.zip"
                    copies = []
                    for timestamp, mode in ((1600000000, 0o755), (1700000000, 0o700)):
                        os.utime(binary, (timestamp, timestamp))
                        binary.chmod(mode)
                        archive_binary(binary, platform, "amd64", member, "1.0.0", root)
                        copies.append(archive.read_bytes())
                    self.assertEqual(copies[0], copies[1])
                    with zipfile.ZipFile(archive) as package:
                        self.assertEqual(package.namelist(), [member])
                        self.assertEqual(package.read(member), binary.read_bytes())
                        info = package.getinfo(member)
                        self.assertEqual(info.external_attr >> 16, 0o100755)
                        self.assertEqual(info.compress_type, zipfile.ZIP_DEFLATED)
