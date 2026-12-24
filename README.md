<p align="center"><img src="assets/logo.png" width="88" alt="Framehound"></p>

<h1 align="center">Framehound</h1>
<p align="center">Sniffs out where images and videos came from.</p>

A Chrome extension for reverse image and video search on **Yandex**, **Google Lens** and **Bing**, with screenshot and image tools built in.

## Features

- **Video scan:** splits a video on the page or on your computer into scenes and picks one frame from each.
- **Download button on every video:** sits just outside the video and opens a menu with all qualities and an audio-only option.
- **Video download:** finds the real stream behind the player (MP4, HLS, DASH), joins separate audio and saves one MP4.
- **Quick search:** searches the frame that is on screen right now, in one click.
- **Image search:** right-click any image to search it on one engine or all of them.
- **Screenshot search:** captures the tab and lets you search a selected region.
- **Full-page screenshot:** captures the whole page, top to bottom, to crop, search or download.
- **Crop / mirror:** search only part of a frame, or a horizontally flipped copy.
- **Batch open:** selected frames open together in a single tab group.

## Install

1. Go to `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select this folder.

## Usage

| What | How |
|---|---|
| Scan a video | Popup → *Scan the video on this page*, right-click a video, or `Alt+Shift+F` |
| Download a video | Click the arrow beside the video, then pick a quality or audio only |
| Local video | Popup → *Open a video from your computer…*, or drop the file on the results page |
| Current frame | Popup → *Quick search* |
| Image | Right-click an image → *Framehound* |
| Screenshot region | Popup, right-click menu, or `Alt+Shift+S` |
| Full page | Popup, right-click menu, or `Alt+Shift+P` |

## Notes

- None of these search engines has a public API. Framehound uses the upload endpoints of their own websites, which may change without notice.
- Frames from CORS-protected videos are taken from a screenshot of the tab. DRM-protected videos can't be captured.
- Local files are never uploaded. Only the frames you search are sent to a search engine.
- DRM-protected videos and live streams can't be downloaded.
- YouTube downloads go through your own [yt-dlp](https://github.com/yt-dlp/yt-dlp). Connect it once with `python3 native/install.py` (macOS, Linux); files are saved to `~/Downloads`.
- Only download videos you have the right to.
- Keep the tab in front during a full-page capture. Extremely long pages are cut at the bottom.
- For videos opened via `file://`, enable **Allow access to file URLs** in the extension's settings.
- The interface is currently in Turkish.

## Credits

Downloaded streams are repackaged into MP4 with [Mediabunny](https://github.com/Vanilagy/mediabunny) (MPL-2.0, bundled in `vendor/`).
