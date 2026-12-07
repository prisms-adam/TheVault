"""Back up the configured Vault database and media, or clear stale upload files."""
import os
from contextlib import closing
from pathlib import Path
import sqlite3
import stat
import sys
import tempfile
import time
from urllib.parse import unquote
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED


def connect(url):
    if not url.startswith("file:"):
        raise ValueError("Expected a SQLite file in DATABASE_URL")
    filename = unquote(url[5:].split("?", 1)[0])
    database = (Path("prisma") / filename).resolve(strict=True)
    return sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)


def backup(db, destination):
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        stage = Path(temp)
        snapshot = stage / "dev.db"
        with closing(sqlite3.connect(snapshot)) as saved:
            db.backup(saved)
            row = saved.execute("SELECT value FROM Setting WHERE key = 'upload_directory'").fetchone()
        media = Path(row[0] if row else "uploads").resolve(strict=True)
        if not media.is_dir() or destination.resolve().is_relative_to(media):
            raise ValueError("The backup folder must be outside the media directory")
        archive = stage / "archive.zip"
        with ZipFile(archive, "x") as output:
            output.write(snapshot, "prisma/dev.db", compress_type=ZIP_DEFLATED)
            output.write(media, "uploads/")
            def on_error(error):
                raise error
            for folder, _, names in os.walk(media, onerror=on_error):
                for name in names:
                    source = Path(folder) / name
                    output.write(source, Path("uploads") / source.relative_to(media), compress_type=ZIP_STORED)
        with ZipFile(archive) as check:
            if check.testzip() or not {"prisma/dev.db", "uploads/"}.issubset(check.namelist()):
                raise ValueError("The backup archive failed verification")
        final = destination / f"vault_backup_{time.strftime('%Y%m%d_%H%M%S')}_{stage.name}.zip"
        archive.chmod(0o600)
        archive.rename(final)
    print(f"Backup saved to {final}")


def clean(db):
    directory = Path("temp")
    cutoff = time.time() - 24 * 60 * 60
    if not directory.exists():
        print("Removed 0 stale temporary uploads.")
        return
    paths = db.execute("SELECT originalPath FROM Video WHERE originalPath IS NOT NULL AND status IN ('PROCESSING', 'ERROR')")
    protected = {Path(filename).resolve() for (filename,) in paths}
    removed = 0
    for candidate in directory.iterdir():
        try:
            info = candidate.lstat()
            if stat.S_ISREG(info.st_mode) and info.st_mtime < cutoff and candidate.resolve() not in protected:
                candidate.unlink()
                removed += 1
        except FileNotFoundError:
            continue
    print(f"Removed {removed} stale temporary upload{'s' if removed != 1 else ''}.")


if __name__ == "__main__":
    action, url, backup_dir = sys.argv[1:]
    with closing(connect(url)) as connection:
        if action == "backup":
            backup(connection, Path(backup_dir))
        elif action == "clean":
            clean(connection)
