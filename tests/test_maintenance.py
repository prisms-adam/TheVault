"""Exercise the Linux maintenance command in a disposable Vault checkout."""
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import tempfile
import time
import unittest
from zipfile import ZipFile


REPO = Path(__file__).resolve().parents[1]


class MaintenanceTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.project = Path(temp.name) / "Vault fixture"
        scripts = self.project / "scripts"
        scripts.mkdir(parents=True)
        for name in ("vault-admin.sh", "maintenance.py"):
            shutil.copy2(REPO / "scripts" / name, scripts / name)
        (self.project / "node_modules").symlink_to(REPO / "node_modules", target_is_directory=True)
        (self.project / "prisma").mkdir()
        self.media = self.project / "media"
        self.media.mkdir()
        self.backups = Path(temp.name) / "backups"
        (self.project / ".env").write_text('DATABASE_URL="file:./archive.db"\n')
        self.db = sqlite3.connect(self.project / "prisma" / "archive.db")
        self.addCleanup(self.db.close)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript("CREATE TABLE Setting(key TEXT, value TEXT);"
                              "CREATE TABLE Video(originalPath TEXT, status TEXT);")
        self.db.execute("INSERT INTO Setting VALUES ('upload_directory', 'media')")
        self.db.commit()

    def run_command(self, action, check=True):
        env = dict(os.environ, BACKUP_DIR=str(self.backups))
        env.pop("DATABASE_URL", None)
        return subprocess.run(
            ["bash", str(self.project / "scripts" / "vault-admin.sh"), action],
            cwd=self.project.parent, env=env, text=True, capture_output=True, check=check,
        )

    def test_restore_includes_committed_wal_data_and_configured_media(self):
        (self.project / "dev.db").write_bytes(b"unrelated database at the old path")
        (self.media / "clip.ts").write_bytes(b"saved video")
        self.db.execute("INSERT INTO Video VALUES ('clip.mp4', 'PUBLIC')")
        self.db.commit()
        self.run_command("backup")
        archive, = self.backups.glob("*.zip")
        with ZipFile(archive) as saved:
            self.assertEqual(saved.read("uploads/clip.ts"), b"saved video")
            restored = saved.extract("prisma/dev.db", self.project.parent / "restore")
        db = sqlite3.connect(restored)
        self.addCleanup(db.close)
        self.assertEqual(db.execute("PRAGMA integrity_check").fetchone(), ("ok",))
        self.assertEqual(db.execute("SELECT * FROM Video").fetchone(), ("clip.mp4", "PUBLIC"))

    def test_incomplete_backups_are_not_published(self):
        self.media.rmdir()
        self.assertNotEqual(self.run_command("backup", check=False).returncode, 0)
        self.assertFalse(list(self.backups.glob("*.zip")))
        (self.project / ".env").write_text('DATABASE_URL="file:./absent.db"\n')
        self.assertNotEqual(self.run_command("backup", check=False).returncode, 0)
        self.assertFalse((self.project / "prisma" / "absent.db").exists())

    def test_clean_preserves_fresh_uploads_and_retryable_originals(self):
        folder = self.project / "temp"
        folder.mkdir()
        old = time.time() - 2 * 86400
        for name in ("orphan", "fresh", "processing", "failed"):
            source = folder / name
            source.write_bytes(b"video")
            if name != "fresh":
                os.utime(source, (old, old))
        self.db.executemany("INSERT INTO Video VALUES (?, ?)", [
            ("temp/processing", "PROCESSING"), (str(folder / "failed"), "ERROR"),
        ])
        self.db.commit()
        self.assertIn("Removed 1 stale temporary upload.", self.run_command("clean").stdout)
        self.assertEqual({p.name for p in folder.iterdir()}, {"fresh", "processing", "failed"})
        self.assertIn("Removed 0 stale temporary uploads.", self.run_command("clean").stdout)
