#!/usr/bin/env python3
"""Connects Framehound to the yt-dlp installed on this computer (macOS, Linux).

  python3 native/install.py              install
  python3 native/install.py --remove     uninstall
  python3 native/install.py --id <id>    if the extension was loaded from elsewhere
"""
import argparse
import hashlib
import json
import shutil
import sys
from pathlib import Path

NAME = "com.framehound.ytdlp"
HOME = Path.home()
REPO = Path(__file__).resolve().parent.parent

if sys.platform == "darwin":
    BASE = HOME / "Library/Application Support"
    BROWSERS = ["Google/Chrome", "Google/Chrome Beta", "Google/Chrome Canary", "Chromium", "BraveSoftware/Brave-Browser", "Microsoft Edge", "Vivaldi"]
    TARGET = BASE / "Framehound"
elif sys.platform.startswith("linux"):
    BASE = HOME / ".config"
    BROWSERS = ["google-chrome", "google-chrome-beta", "chromium", "BraveSoftware/Brave-Browser", "microsoft-edge", "vivaldi"]
    TARGET = HOME / ".local/share/framehound"
else:
    sys.exit("Bu kurulum yalnızca macOS ve Linux'ta çalışır.")


def unpacked_id(path):
    """Chrome derives an unpacked extension's id from its folder path."""
    digest = hashlib.sha256(str(path).encode()).hexdigest()[:32]
    return "".join(chr(ord("a") + int(c, 16)) for c in digest)


parser = argparse.ArgumentParser(description="Framehound için yt-dlp bağlantısı")
parser.add_argument("--id", default=unpacked_id(REPO), help="eklenti kimliği (chrome://extensions)")
parser.add_argument("--profile-dir", type=Path, help="tek bir tarayıcı veri klasörüne kur")
parser.add_argument("--remove", action="store_true", help="kaldır")
args = parser.parse_args()

folders = [args.profile_dir] if args.profile_dir else [BASE / b for b in BROWSERS if (BASE / b).is_dir()]
host = TARGET / "ytdlp_host"

if args.remove:
    for folder in folders:
        (folder / "NativeMessagingHosts" / f"{NAME}.json").unlink(missing_ok=True)
    host.unlink(missing_ok=True)
    print("Kaldırıldı.")
    sys.exit()

if not folders:
    sys.exit("Desteklenen bir tarayıcı bulunamadı.")

# Copied out of the repo with a fixed interpreter, since Chrome's PATH is minimal.
TARGET.mkdir(parents=True, exist_ok=True)
host.write_text(f"#!{sys.executable}\n" + (REPO / "native/ytdlp_host.py").read_text("utf-8"), "utf-8")
host.chmod(0o755)
manifest = {
    "name": NAME,
    "description": "Framehound yt-dlp bridge",
    "path": str(host),
    "type": "stdio",
    "allowed_origins": [f"chrome-extension://{args.id}/"],
}
for folder in folders:
    target = folder / "NativeMessagingHosts"
    target.mkdir(exist_ok=True)
    (target / f"{NAME}.json").write_text(json.dumps(manifest, indent=2))
    print("Kuruldu:", folder)
print("Eklenti kimliği:", args.id)
if not shutil.which("yt-dlp"):
    print("Uyarı: yt-dlp bulunamadı. Kurmak için: brew install yt-dlp")
