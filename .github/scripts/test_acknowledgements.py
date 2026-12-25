import tempfile
import unittest
from contextlib import redirect_stderr
from io import StringIO
from pathlib import Path
from unittest import mock

import acknowledgements
from acknowledgements import AcknowledgementsError, Project

MIT = "Copyright (c) 2020 Someone\r\n\r\nPermission is hereby granted, free of charge, to any person   \r\n"
BSD = "Redistribution and use in source and binary forms, with or without modification"


class LicenseTests(unittest.TestCase):
    def test_names_licenses_by_their_text(self):
        cases = {
            "MIT": MIT,
            "ISC": "Permission to use, copy, modify, and/or distribute this software",
            "Apache-2.0": "Apache License\nVersion 2.0, January 2004",
            "BSD-3-Clause": f"{BSD}\nNeither the name of the copyright holder",
            "BSD-2-Clause": BSD,
        }
        for spdx, text in cases.items():
            self.assertEqual(acknowledgements.license_of("p", text), spdx)

    def test_refuses_a_license_it_cannot_name(self):
        with self.assertRaisesRegex(AcknowledgementsError, "p: unrecognized license"):
            acknowledgements.license_of("p", "All rights reserved.")

    def test_reads_license_files_main_one_first(self):
        with tempfile.TemporaryDirectory() as folder:
            for name in ("README.md", "NOTICE", "LICENSE-GO", "COPYING", "LICENSE", "PATENTS"):
                (Path(folder) / name).write_text(name)
            texts = acknowledgements.license_texts("p", Path(folder))
        self.assertEqual(
            [name for name, _ in texts], ["LICENSE", "LICENSE-GO", "COPYING", "NOTICE", "PATENTS"]
        )

    def test_refuses_a_project_without_license_files(self):
        with tempfile.TemporaryDirectory() as folder:
            (Path(folder) / "README.md").write_text("hi")
            with self.assertRaisesRegex(AcknowledgementsError, "p: no license file"):
                acknowledgements.license_texts("p", Path(folder))


class RenderTests(unittest.TestCase):
    def test_writes_a_header_then_each_license_file(self):
        project = Project("@scure/bip39", "2.4.0", "https://example.test", "the browser app",
                          (("LICENSE", MIT), ("NOTICE", "Notice.\n\n")))
        self.assertEqual(project.file_name, "scure-bip39.txt")
        self.assertEqual(
            project.render(),
            "Project: @scure/bip39\nVersion: 2.4.0\nLicense: MIT\nSource: https://example.test\n"
            "Used by: the browser app\n\n--- LICENSE ---\n\n"
            "Copyright (c) 2020 Someone\n\nPermission is hereby granted, free of charge, to any person\n\n"
            "--- NOTICE ---\n\nNotice.\n",
        )


class FolderTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.folder = Path(self.temp.name)
        for name in acknowledgements.MANUAL:
            (self.folder / name).write_text("kept by hand\n")
        (self.folder / "README.md").write_text("readme\n")

    def tearDown(self):
        self.temp.cleanup()

    def test_write_replaces_generated_files_and_keeps_hand_kept_ones(self):
        (self.folder / "gone.txt").write_text("removed dependency\n")
        (self.folder / "kept.txt").write_text("old\n")
        acknowledgements.write(self.folder, {"kept.txt": "new\n", "added.txt": "added\n"})
        found = {path.name: path.read_text() for path in self.folder.iterdir()}
        expected = {name: "kept by hand\n" for name in acknowledgements.MANUAL}
        expected |= {"README.md": "readme\n", "kept.txt": "new\n", "added.txt": "added\n"}
        self.assertEqual(found, expected)
        self.assertEqual(acknowledgements.differences(self.folder, {"kept.txt": "new\n", "added.txt": "added\n"}), [])

    def test_check_lists_every_difference(self):
        (self.folder / acknowledgements.MANUAL[0]).unlink()
        (self.folder / "stale.txt").write_text("old\n")
        (self.folder / "gone.txt").write_text("removed\n")
        problems = acknowledgements.differences(self.folder, {"stale.txt": "new\n", "new.txt": "new\n"})
        self.assertEqual(problems, [
            f"missing hand-kept file {acknowledgements.MANUAL[0]}",
            "missing new.txt",
            "out of date stale.txt",
            "not shipped gone.txt",
        ])

    def test_main_check_fails_and_says_how_to_fix(self):
        with mock.patch.object(acknowledgements, "FOLDER", self.folder), \
                mock.patch.object(acknowledgements, "expected_files", return_value={"new.txt": "x\n"}):
            errors = StringIO()
            with redirect_stderr(errors):
                self.assertEqual(acknowledgements.main(["--check"]), 1)
            self.assertIn(acknowledgements.REGENERATE, errors.getvalue())
            self.assertFalse((self.folder / "new.txt").exists())
            self.assertEqual(acknowledgements.main([]), 0)
            self.assertEqual(acknowledgements.main(["--check"]), 0)

    def test_generated_files_may_not_replace_hand_kept_ones(self):
        clash = Project("go", "1", "https://go.dev", "the server", (("LICENSE", MIT),))
        with mock.patch.object(acknowledgements, "go_projects", return_value=[clash]), \
                mock.patch.object(acknowledgements, "npm_projects", return_value=[]):
            with self.assertRaisesRegex(AcknowledgementsError, "hand-kept ones: go.txt"):
                acknowledgements.expected_files()


if __name__ == "__main__":
    unittest.main()
