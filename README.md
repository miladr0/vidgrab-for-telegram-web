<p align="center">
  <img src="icons/icon128.png" width="128" height="128" alt="VidGrab for Telegram Web icon">
</p>

# VidGrab for Telegram Web

A lightweight Chrome/Edge extension that adds a **DOWNLOAD VIDEO** button under
every video in [Telegram Web](https://web.telegram.org) — including videos that
only show a thumbnail and have not been played yet — and saves the original
file (original name, original quality) with live progress.

No account, no server, no tracking: everything runs locally in your browser
using Telegram Web's own session.

## Demo

Click the poster below to watch the 10-second demo
([direct MP4](docs/vidgrab-demo.mp4)), recorded on the public
[@durov Telegram channel](https://t.me/durov): the pink **DOWNLOAD VIDEO**
button under a video turns purple with live progress
(**Downloading… %**) while the file downloads and then green
(**Downloaded**) when it finishes.

[![Watch the VidGrab demo: button downloading progress](docs/demo-poster.png)](docs/vidgrab-demo.mp4)

## Features

- **Button under every video** — detects video bubbles even before Telegram
  loads the `<video>` element (thumbnail + duration only).
- **Original file** — resolves the media through Telegram Web's managers and
  downloads the exact document (same filename, same bytes).
- **No need to play first** — the stream URL is built from the document
  record, so unloaded videos download directly.
- **Fast & resumable-style transfer** — parallel byte-range requests with
  retries and a progress label on the button.
- **Smart fallbacks** — if direct resolution fails it tries Telegram's own
  download manager, the already-loaded `<video>` source, and finally
  force-loading the thumbnail to capture its source.
- **Albums** — multi-video bubbles are downloaded item by item.
- **Tiny footprint** — Manifest V3, two plain scripts, no libraries, no
  build step, no permissions beyond access to `web.telegram.org`.

## Install (unpacked)

1. Clone/download this repository.
2. Open `chrome://extensions` (or `edge://extensions`).
3. Enable **Developer mode**.
4. Click **Load unpacked** and select this folder.
5. Open or refresh a [Telegram Web](https://web.telegram.org) tab.

After loading, a pink **DOWNLOAD VIDEO** button appears under each video
message. Click it and wait for the progress to finish — the file is saved to
your browser's download folder.

> After changing any code, click the extension's **reload** icon on
> `chrome://extensions` and refresh the Telegram Web tab (already-open tabs
> keep running the old content script until refreshed).

## How it works

```
content.js  — finds video message bubbles, injects the button, reports
              progress back to it.
inject.js   — runs in the page context (needed to reach Telegram's
              managers): resolves the message to its document, builds the
              /k/stream/ URL, downloads it in byte ranges, and saves the
              file. Falls back to Telegram's download manager and to
              force-loading the video element when needed.
```

Two details make it reliable where naive implementations fail:

- Telegram's `getMessageByPeer()` requires a **numeric** message id and the
  peer id from `data-peer-id`; a string id silently returns nothing.
- Most video bubbles have **no `<video>` element** until interacted with, so
  detection must look at the bubble itself, not just video tags.

## Privacy

- No data leaves your machine except normal requests to Telegram Web itself.
- No analytics, no ads, no external servers, no account.
- Permissions: only `host_permissions` for `https://web.telegram.org/*`
  (content script + one page-context script).

## Limitations

- Built primarily for Telegram Web **K** (`/k/`); Telegram Web A (`/a/`) is
  supported via generic fallbacks (loaded-video source / force-load).
- Very large files are held in memory while downloading (browser `Blob`);
  close other heavy tabs for multi-hundred-MB videos.
- Telegram changes its UI/managers from time to time; if a button stops
  appearing, check the page console for `[vidgrab]` messages.
- Please only download content you have the right to save, and respect
  Telegram's terms and copyright.

## Files

| File | Purpose |
| --- | --- |
| `manifest.json` | MV3 manifest (name, icons, permissions) |
| `content.js` | Button injection + bubble detection (content script) |
| `inject.js` | Page-context resolver/downloader |
| `icons/` | Extension icons (PNG 16–128 + SVG source) |
| `docs/` | Demo video (`vidgrab-demo.mp4`) and poster image |

## License

MIT — see [LICENSE](LICENSE).
