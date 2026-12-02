"""Distribution boundary regressions; no network or model calls."""
import importlib.util
import json
from pathlib import Path
import tempfile
import sys
import unittest
import zipfile

sys.dont_write_bytecode = True

spec = importlib.util.spec_from_file_location("packager", Path(__file__).resolve().parents[1] / "scripts/package-release.py")
packager = importlib.util.module_from_spec(spec)
spec.loader.exec_module(packager)


class PackagingTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="markperch-package-test-"))
        self.build = self.root / "build"
        self.build.mkdir()
        self.output = self.root / "out"
        (self.root / "docs").mkdir()
        self.guide = self.root / "docs/guide.md"
        for name in ["LICENSE", "THIRD_PARTY_NOTICES.md", "PRIVACY.md", "PRIVACY.en.md", "SECURITY.md"]:
            (self.root / name).write_text("Synthetic " + name)
        (self.root / "licenses").mkdir()
        (self.root / "licenses/dependency.txt").write_text("Synthetic dependency license")
        self.guide.write_text("Install MarkPerch", encoding="utf-8")
        (self.root / "docs/install-guide.en.md").write_text("English installation guide")
        (self.build / "manifest.json").write_text(json.dumps({"version": "0.1.0"}))
        self.script = b'console.log("ok");\n//# sourceMappingURL=background.js.map\n'
        (self.build / "background.js").write_bytes(self.script)
        (self.build / "background.js.map").write_text('/Users/private-owner/debug')

    def run_package(self):
        return packager.package(self.build, self.guide, self.output)

    def test_excludes_maps_and_keeps_runtime(self):
        receipt = self.run_package()
        with zipfile.ZipFile(self.output / receipt["bundle"]) as zipped:
            self.assertFalse(any(n.endswith(".map") for n in zipped.namelist()))
            self.assertEqual(zipped.read("MarkPerch/extension/background.js"), b'console.log("ok");\n\n')
            self.assertEqual(zipped.read("MarkPerch/安装使用.md"), self.guide.read_bytes())
            for name in ["LICENSE", "THIRD_PARTY_NOTICES.md", "PRIVACY.md", "PRIVACY.en.md", "SECURITY.md"]:
                self.assertEqual(zipped.read("MarkPerch/" + name), (self.root / name).read_bytes())
            self.assertEqual(zipped.read("MarkPerch/licenses/dependency.txt"), b"Synthetic dependency license")
            self.assertEqual(zipped.read("MarkPerch/INSTALL.en.md"), b"English installation guide")
        self.assertEqual(receipt["program_files"], 2)
        self.assertFalse((self.output / "MarkPerch/extension/background.js.map").exists())

    def test_rejects_missing_or_symlinked_license(self):
        for name in ["LICENSE", "THIRD_PARTY_NOTICES.md", "PRIVACY.md", "PRIVACY.en.md", "SECURITY.md"]:
            path = self.root / name
            moved = self.root / (name + ".saved")
            path.rename(moved)
            with self.assertRaisesRegex(ValueError, "distribution document"):
                self.run_package()
            path.symlink_to(moved)
            with self.assertRaisesRegex(ValueError, "distribution document"):
                self.run_package()
            # Restore without deleting a file or link.
            path.rename(self.root / (name + ".symlink"))
            moved.rename(path)
        self.assertFalse(self.output.exists())

    def test_preserves_both_browser_locale_catalogs(self):
        for language in ["zh_CN", "en"]:
            path = self.build / "_locales" / language / "messages.json"
            path.parent.mkdir(parents=True)
            path.write_text('{"extensionName":{"message":"Synthetic"}}')
        receipt = self.run_package()
        with zipfile.ZipFile(self.output / receipt["bundle"]) as zipped:
            for language in ["zh_CN", "en"]:
                name = "_locales/" + language + "/messages.json"
                self.assertEqual(zipped.read("MarkPerch/extension/" + name), (self.build / name).read_bytes())
        self.assertEqual(receipt["program_files"], 4)

    def test_rejects_unexpected_files(self):
        (self.build / ".env").write_text("PRIVATE_CONFIG=example")
        with self.assertRaisesRegex(ValueError, "Unexpected"):
            self.run_package()
        self.assertFalse(self.output.exists())

    def test_rejects_paths_in_runtime_or_guide(self):
        for text in ["/Users/private-owner/project", "/home/private-owner/project", "C:\\Users\\private-owner\\project"]:
            with self.subTest(text=text):
                self.guide.write_text(text)
                with self.assertRaisesRegex(ValueError, "Personal filesystem"):
                    self.run_package()
        self.assertFalse(self.output.exists())

    def test_rejects_credential_literal(self):
        (self.build / "background.js").write_text("sk-" + "fake" * 10)
        with self.assertRaisesRegex(ValueError, "Credential-like"):
            self.run_package()

    def test_rejects_symlink(self):
        (self.build / "linked.js").symlink_to(self.guide)
        with self.assertRaisesRegex(ValueError, "Symlinks"):
            self.run_package()

    def test_does_not_overwrite_previous_package(self):
        self.run_package()
        before = {p.name: p.read_bytes() for p in self.output.iterdir() if p.is_file()}
        with self.assertRaisesRegex(ValueError, "already exists"):
            self.run_package()
        self.assertEqual(before, {p.name: p.read_bytes() for p in self.output.iterdir() if p.is_file()})


if __name__ == "__main__":
    unittest.main()
