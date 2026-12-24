"""Framehound native messaging host: runs the user's own yt-dlp.

Chrome starts it per download and talks JSON over stdin/stdout. It accepts only
a YouTube video id with a quality choice, and never goes through a shell. When Chrome
closes the connection (cancel, browser quit), the download is stopped.
"""
import json
import os
import re
import shutil
import signal
import struct
import subprocess
import sys
import threading

EXTRA_PATH = ["/opt/homebrew/bin", "/usr/local/bin", os.path.expanduser("~/.local/bin"), os.path.expanduser("~/.deno/bin")]
MARK = "FRAMEHOUND"
SORT = "res,ext:mp4:m4a"  # highest resolution, and MP4 when there is a choice


def read():
    head = sys.stdin.buffer.read(4)
    if len(head) < 4:
        return None
    return json.loads(sys.stdin.buffer.read(struct.unpack("=I", head)[0]))


def send(**message):
    data = json.dumps(message).encode()
    sys.stdout.buffer.write(struct.pack("=I", len(data)) + data)
    sys.stdout.buffer.flush()


def clean_error(text):
    line = next((x for x in reversed(text.splitlines()) if x.startswith("ERROR:")), text.strip()[-200:])
    return re.sub(r"^ERROR:\s*(\[[^\]]+\]\s*[\w-]+:\s*)?", "", line)[:200] or "bilinmeyen hata"


def menu_from(info):
    """One entry per quality. yt-dlp lists formats from worst to best."""
    size = lambda f: (f.get("filesize") or f.get("filesize_approx") or 0) if f else 0
    formats = info.get("formats") or []
    video = [f for f in formats if f.get("vcodec") not in (None, "none") and f.get("height")]
    sound = [f for f in formats if f.get("acodec") not in (None, "none") and f.get("vcodec") == "none"]
    audio = next((f for f in reversed(sound) if f.get("ext") == "m4a"), sound[-1] if sound else None)
    items = {}
    for f in reversed(video):
        extra = size(audio) if f.get("acodec") == "none" else 0
        short = min(f["height"], f.get("width") or f["height"])
        items.setdefault(short, {"id": f["height"], "label": f"{short}p", "size": size(f) and size(f) + extra})
    return {
        "items": [items[k] for k in sorted(items, reverse=True)],
        "audio": {"size": size(audio)} if audio else None,
    }


def main():
    message = read() or {}
    video_id = message.get("id")
    if not isinstance(video_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
        return send(error="Geçersiz video kimliği.")

    action, choice = message.get("action"), message.get("choice")
    if action not in ("list", "get") or not (choice in (None, "audio") or type(choice) is int):
        return send(error="Geçersiz istek.")

    # Chrome starts us with a minimal PATH.
    env = dict(os.environ, PATH=os.pathsep.join([*EXTRA_PATH, os.environ.get("PATH", "")]), PYTHONIOENCODING="utf-8")
    ytdlp = shutil.which("yt-dlp", path=env["PATH"])
    if not ytdlp:
        return send(error="yt-dlp bulunamadı.")

    common = [ytdlp, "--ignore-config", "--no-playlist", "-S", SORT]
    url = f"https://www.youtube.com/watch?v={video_id}"
    if action == "list":
        command = [*common, "--no-warnings", "-J", "--", url]
    elif choice == "audio":
        command = [*common, "-f", "ba[ext=m4a]/ba"]
    elif choice:
        command = [*common, "-f", f"bv*[height={choice}]+ba/b[height={choice}]", "--merge-output-format", "mp4/mkv"]
    else:
        command = [*common, "--merge-output-format", "mp4/mkv"]
    if action == "get":
        kind = "ses" if choice == "audio" else "%(height)sp"
        command += [
            "--newline", "--progress", "--no-simulate",
            "--progress-template", f"download:{MARK} %(progress._percent_str)s",
            "--print", f"after_move:{MARK} done",
            "-P", os.path.expanduser("~/Downloads"), "-o", f"%(title).120B {kind} [%(id)s].%(ext)s",
            "--", url,
        ]
    process = subprocess.Popen(
        command, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE if action == "list" else subprocess.STDOUT,
        text=True, encoding="utf-8", errors="replace", start_new_session=True,
    )

    def stop_when_disconnected():
        while read() is not None:
            pass
        try:
            os.killpg(process.pid, signal.SIGTERM)  # yt-dlp and its ffmpeg
        except ProcessLookupError:
            pass

    threading.Thread(target=stop_when_disconnected, daemon=True).start()

    if action == "list":
        out, err = process.communicate()
        if process.returncode:
            return send(error=f"yt-dlp: {clean_error(err)}")
        return send(menu=menu_from(json.loads(out)))

    error, done, part, last = None, False, 0, 0.0
    for line in process.stdout:
        line = line.strip()
        if line == f"{MARK} done":
            done = True
        elif match := re.fullmatch(rf"{MARK}\s+([\d.]+)%", line):
            value = float(match[1])
            if value < last:
                part += 1  # video and audio come one after the other
            last = value
            send(percent=int(value * (1 if choice == "audio" else 0.9)) if part == 0 else int(90 + value * 0.09))
        elif line.startswith("ERROR:"):
            error = clean_error(line)
    code = process.wait()
    if code == 0:
        # No "done" line means the same file was already there.
        send(done="İndirildi." if done else "Bu video zaten indirilmiş.")
    else:
        send(error=f"yt-dlp: {error or f'çıkış kodu {code}'}")


if __name__ == "__main__":
    try:
        main()
    except BrokenPipeError:
        pass
    os._exit(0)  # the reader thread may still be blocked on stdin
