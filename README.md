<p align="center"><img src="assets/logo.png" width="88" alt="Framehound"></p>

<h1 align="center">Framehound</h1>
<p align="center">Sniffs out where images and videos came from, and brings them home.</p>

A Chrome extension for reverse image and video search on **Yandex**, **Google Lens** and **Bing**, with video downloads, screenshots and image tools built in. No build step, no account, no tracking.

## Features

**Search**
- **Video scan:** splits a video on the page or on your computer into scenes. Click a scene to search it, or select several to open them together in one tab group.
- **Current frame:** searches the frame that is on screen right now.
- **Images:** right-click any image to search it on one engine or all of them.
- **Screenshots:** select a region of the page and search it.

**Download**
- **A button on hover:** point at a video and a download button appears beside it. Pick a quality, or audio only.
- **Finds the real source:** handles MP4, HLS and DASH, joins separate audio and saves one MP4 without re-encoding.
- **YouTube:** uses the yt-dlp installed on your computer ([setup](#youtube-downloads)).

**Image tools**
- **Crop and mirror:** search, copy or download part of an image, or a flipped copy.
- **Full-page screenshot:** captures the whole page, top to bottom.

The interface follows your system's light or dark theme and is currently in Turkish.

## Install

1. Download or clone this repository.
2. Go to `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the folder.
4. Refresh tabs that were already open.

## Usage

| What | How |
|---|---|
| Scan a video | Popup, right-click a video, or `Alt+Shift+F` |
| Search the current frame | Popup → choose an engine, or right-click the video |
| Search an image | Right-click it → *Framehound* |
| Search a region of the screen | Popup, right-click menu, or `Alt+Shift+S` |
| Capture the full page | Popup, right-click menu, or `Alt+Shift+P` |
| Download a video | Point at it and click the button that appears |
| Scan a local video | Popup → *Bilgisayardan video aç*, or drop the file on that page |

Scan detail, the download button and the shortcuts can be changed in the popup's settings.

## YouTube downloads

These need [yt-dlp](https://github.com/yt-dlp/yt-dlp) and, for high qualities, ffmpeg. Browsers don't let extensions run programs, so connect it once (macOS and Linux):

```bash
python3 native/install.py
```

This adds a small helper that only Framehound can call and that only accepts YouTube video ids. Files are saved to `~/Downloads`. Undo it with `python3 native/install.py --remove`.

If YouTube asks you to *"confirm you're not a bot"*, update yt-dlp, turn off your VPN, or try again later.

## Notes

- None of these search engines has a public API. Framehound uses the upload endpoints of their own websites, which may change without notice.
- Frames from CORS-protected videos are taken from a screenshot of the tab. DRM-protected videos can't be captured.
- Local files are never uploaded. Only the frames you search are sent to a search engine.
- DRM-protected videos and live streams can't be downloaded. If Framehound isn't sure which stream belongs to a video, it asks.
- Only download videos you have the right to.
- Keep the tab in front during a full-page capture. Extremely long pages are cut at the bottom.
- For videos opened via `file://`, enable **Allow access to file URLs** in the extension's settings.

## Credits

Downloaded streams are repackaged into MP4 with [Mediabunny](https://github.com/Vanilagy/mediabunny) (MPL-2.0, bundled in `vendor/`).
