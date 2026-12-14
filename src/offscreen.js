// Owns the persistent Tesseract.js worker so the WASM engine and language
// model load once per browser session, not once per snip. Also performs the
// crop and the clipboard write, since both need DOM APIs that the background
// service worker does not have.
//
// Brave adds noise to every script-level canvas readback (getImageData,
// toDataURL, toBlob, convertToBlob) as a fingerprinting defence. At the
// default level a few low bits change; at the strict level the readback is
// replaced with random data, so any OCR pipeline that crops through a canvas
// reads pure noise and returns gibberish. This file therefore checks once
// per session whether canvas readback is exact:
//   - exact:    crop and upscale through a canvas (best accuracy on small text)
//   - tampered: hand the untouched screenshot PNG to Tesseract and let it crop
//               internally via its `rectangle` option, so no canvas is involved.

const { createWorker } = Tesseract;

let workerPromise = null;
let canvasCheckPromise = null;

function getWorker() {
  if (!workerPromise) {
    workerPromise = createWorker('eng', 1, {
      workerPath: chrome.runtime.getURL('lib/worker.min.js'),
      corePath: chrome.runtime.getURL('lib/'),
      langPath: chrome.runtime.getURL('lib/'),
      gzip: false,
      legacyCore: false,
      legacyLang: false,
      // The model ships inside the extension, so an IndexedDB copy adds 4 MB
      // of duplicate storage and a stale-cache failure mode for no gain.
      cacheMethod: 'none',
      // MV3 extension_pages CSP rejects blob: worker URLs, which is the
      // Tesseract.js default. Load worker.min.js as a plain extension URL.
      workerBlobURL: false,
    });
  }
  return workerPromise;
}

// Draws a known pixel pattern and reads it back. Any difference means the
// browser is altering canvas output and the canvas crop path is unsafe.
function canvasReadbackIsExact() {
  if (!canvasCheckPromise) {
    canvasCheckPromise = Promise.resolve()
      .then(() => {
        const size = 32;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const expected = new Uint8ClampedArray(size * size * 4);
        for (let i = 0; i < size * size; i += 1) {
          expected[i * 4] = (i * 7) & 255;
          expected[i * 4 + 1] = (i * 13) & 255;
          expected[i * 4 + 2] = (i * 29) & 255;
          expected[i * 4 + 3] = 255;
        }
        ctx.putImageData(new ImageData(expected, size, size), 0, 0);
        const actual = ctx.getImageData(0, 0, size, size).data;
        for (let i = 0; i < expected.length; i += 1) {
          if (actual[i] !== expected[i]) return false;
        }
        return true;
      })
      .catch(() => false);
  }
  return canvasCheckPromise;
}

function loadImageFromDataUrl(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode the screenshot.'));
    img.src = dataUrl;
  });
}

// Converts the CSS-pixel selection into screenshot pixels. The scale comes
// from the real screenshot width divided by the viewport width, which stays
// correct under page zoom, OS display scaling, and browsers whose reported
// devicePixelRatio does not match the capture resolution.
function toImageBox(img, rect) {
  const imgW = img.naturalWidth;
  const imgH = img.naturalHeight;
  const scale = rect.viewportWidth > 0
    ? imgW / rect.viewportWidth
    : (rect.devicePixelRatio || 1);

  const left = Math.max(0, Math.floor(rect.left * scale));
  const top = Math.max(0, Math.floor(rect.top * scale));
  const right = Math.min(imgW, Math.ceil((rect.left + rect.width) * scale));
  const bottom = Math.min(imgH, Math.ceil((rect.top + rect.height) * scale));

  if (right - left < 2 || bottom - top < 2) return null;
  return { left, top, width: right - left, height: bottom - top };
}

function cropViaCanvas(img, box) {
  // Upscale short crops; Tesseract reads small UI text better when the
  // glyphs are taller.
  const upscale = box.height < 200 ? 2 : 1;
  const canvas = document.getElementById('crop-canvas');
  canvas.width = box.width * upscale;
  canvas.height = box.height * upscale;

  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(
    img,
    box.left, box.top, box.width, box.height,
    0, 0, box.width * upscale, box.height * upscale,
  );
  return canvas.toDataURL('image/png');
}

async function copyToClipboard(text) {
  const helper = document.getElementById('clipboard-helper');
  helper.value = text;
  helper.select();
  helper.setSelectionRange(0, text.length);
  const ok = document.execCommand('copy');
  if (!ok) {
    await navigator.clipboard.writeText(text);
  }
}

function report(targetTabId, payload) {
  chrome.runtime.sendMessage({
    type: 'OCR_RESULT_FROM_OFFSCREEN',
    targetTabId,
    ...payload,
  });
}

async function runOcr(dataUrl, rect, targetTabId) {
  try {
    const img = await loadImageFromDataUrl(dataUrl);
    const box = toImageBox(img, rect);
    if (!box) {
      report(targetTabId, { error: 'The selection is outside the captured area.' });
      return;
    }

    const [worker, canvasIsExact] = await Promise.all([
      getWorker(),
      canvasReadbackIsExact(),
    ]);

    const { data } = canvasIsExact
      ? await worker.recognize(cropViaCanvas(img, box))
      : await worker.recognize(dataUrl, { rectangle: box });

    const text = (data.text || '').trim();
    if (!text) {
      report(targetTabId, { error: 'No text detected in that region.' });
      return;
    }

    await copyToClipboard(text);
    report(targetTabId, { text, directMode: !canvasIsExact });
  } catch (err) {
    report(targetTabId, {
      error: String(err && err.message ? err.message : err),
    });
  }
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'OCR_RUN') {
    runOcr(message.dataUrl, message.rect, message.targetTabId);
  }
  return false;
});

// Warm the engine and run the canvas check as soon as the document opens so
// the first snip of a session does not wait on WASM and model loading.
getWorker().catch(() => {});
canvasReadbackIsExact();
