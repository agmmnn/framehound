<p align="center"><img src="assets/logo-512.png" width="88" alt="Framehound"></p>

<h1 align="center">Framehound</h1>
<p align="center">Sniffs out where a video came from, frame by frame.</p>

A Chrome extension that splits videos into scenes and reverse-searches the key frames on **Yandex**, **Google Lens** and **Bing**. It also works on images and screenshots.

## Features

- **Video scan:** splits a video on the page or on your computer into scenes and picks one frame from each.
- **Quick search:** searches the frame that is on screen right now, in one click.
- **Image search:** right-click any image to search it.
- **Screenshot search:** captures the tab and lets you search a selected region.
- **Crop / mirror:** search only part of a frame, or a horizontally flipped copy.
- **Batch open:** selected frames open together in a single tab group.

## Install

1. Go to `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select this folder.

## Usage

| What | How |
|---|---|
| Scan a video | Popup → *Scan the video on this page*, right-click a video, or `Alt+Shift+F` |
| Local video | Popup → *Open a video from your computer…*, or drop the file on the results page |
| Current frame | Popup → *Quick search* |
| Image | Right-click an image → *Framehound: search image* |
| Screenshot | Popup, right-click the page, or `Alt+Shift+S` |

## Notes

- None of these search engines has a public API. Framehound uses the upload endpoints of their own websites, which may change without notice.
- Frames from CORS-protected videos are taken from a screenshot of the tab. DRM-protected videos can't be captured.
- Local files are never uploaded. Only the frames you search are sent to a search engine.
- For videos opened via `file://`, enable **Allow access to file URLs** in the extension's settings.
- The interface is currently in Turkish.
