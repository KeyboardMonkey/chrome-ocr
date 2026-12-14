# chrome-ocr

A super light weight OCR browser extension for Chrome / Brave.

Drag-select any region of a page, including text baked into images, canvas,
or video, and the recognized text lands on your clipboard. Recognition runs
fully on-device through Tesseract.js (WebAssembly). No network calls, no API
key, nothing leaves the machine.

## Install (unpacked)

1. Open `brave://extensions` (or `chrome://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this repository folder (the one that
   contains `manifest.json`).
4. Pin the extension icon.

## Use

- Click the toolbar icon or press `Alt+Shift+O`.
- Drag a rectangle over the text and release.
- The text is copied and a toast at the bottom of the page shows a preview.
- `Esc` cancels a selection.

The first snip of a browser session takes 1 to 3 seconds while the OCR
engine loads. Later snips are fast.

## Brave and canvas fingerprinting protection

Brave alters the output of script-level canvas reads (`getImageData`,
`toDataURL`, `toBlob`, `convertToBlob`) to resist fingerprinting. At the
strict level the readback is replaced with random pixels, which turns any
OCR pipeline that crops through a canvas into gibberish.

Since 1.1.0 the extension checks canvas readback once per session:

- **Readback exact:** the selection is cropped and upscaled through a canvas,
  which gives the best accuracy on small text.
- **Readback altered:** the untouched screenshot PNG goes straight to
  Tesseract, which crops it internally. No canvas is involved. The toast then
  says "Canvas protection detected, used direct mode".

Direct mode skips the 2x upscale, so very small text (under about 12 px) is
read less reliably. Zooming the page in before snipping compensates.

## Known browser quirks

- **`Alt+Shift+O` does nothing after first install.** A known Chromium issue
  with the reserved `_execute_action` command. Open
  `brave://extensions/shortcuts`, enter the same shortcut again, then reload
  the extension. The toolbar icon always works.
- The extension cannot run on `chrome://`, `brave://`, or web store pages.
  The browser blocks extensions there; the icon flashes an `X` badge.

## What is on disk

About 11.6 MB: the Tesseract WASM engine in SIMD and non-SIMD builds (about
3.8 MB each, chosen at runtime by CPU support) and the English
`tessdata_fast` model (about 3.9 MB). Each engine file embeds its WASM
binary as base64, so no separate `.wasm` files are needed. See
`LICENSE-THIRD-PARTY.txt` for attribution.
