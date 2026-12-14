// Content script: draws a full-page dim overlay and lets the user drag a
// selection rectangle. Sends the rectangle (CSS pixels, relative to the
// viewport) to the background script and gets out of the way. Screenshot
// capture, cropping, and OCR all happen outside this script, since content
// scripts cannot call chrome.tabs.captureVisibleTab or hold a long-lived
// Tesseract worker reliably.

(() => {
  // Guard against a second injection while an overlay is already open.
  if (window.__ocrSnipActive) return;
  window.__ocrSnipActive = true;

  const OVERLAY_ID = 'ocr-snip-overlay-root';
  const existing = document.getElementById(OVERLAY_ID);
  if (existing) existing.remove();

  const root = document.createElement('div');
  root.id = OVERLAY_ID;
  Object.assign(root.style, {
    position: 'fixed',
    inset: '0',
    zIndex: '2147483647',
    cursor: 'crosshair',
    background: 'rgba(0, 0, 0, 0.15)',
    userSelect: 'none',
  });

  const selectionBox = document.createElement('div');
  Object.assign(selectionBox.style, {
    position: 'fixed',
    border: '1.5px solid #4f9dfd',
    background: 'rgba(79, 157, 253, 0.15)',
    display: 'none',
    boxShadow: '0 0 0 4000px rgba(0, 0, 0, 0.35)',
    pointerEvents: 'none',
  });

  const hint = document.createElement('div');
  hint.textContent = 'Drag to select a region. Press Esc to cancel.';
  Object.assign(hint.style, {
    position: 'fixed',
    top: '16px',
    left: '50%',
    transform: 'translateX(-50%)',
    background: '#1a1a1a',
    color: '#fff',
    padding: '6px 14px',
    borderRadius: '6px',
    fontFamily: '-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif',
    fontSize: '13px',
    pointerEvents: 'none',
  });

  root.appendChild(selectionBox);
  root.appendChild(hint);
  document.documentElement.appendChild(root);

  let startX = 0;
  let startY = 0;
  let dragging = false;

  function clamp(val, min, max) {
    return Math.min(Math.max(val, min), max);
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      cleanup();
    }
  }

  function cleanup() {
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('mouseup', onMouseUp, true);
    root.remove();
    window.__ocrSnipActive = false;
  }

  // Resolves after the browser has painted at least one frame without the
  // overlay, so the screenshot shows the page and not the dim mask or the
  // blue selection border.
  function afterRepaint() {
    return new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  }

  function currentBox(e) {
    const curX = clamp(e.clientX, 0, window.innerWidth);
    const curY = clamp(e.clientY, 0, window.innerHeight);
    return {
      left: Math.min(startX, curX),
      top: Math.min(startY, curY),
      width: Math.abs(curX - startX),
      height: Math.abs(curY - startY),
    };
  }

  root.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    Object.assign(selectionBox.style, {
      display: 'block',
      left: `${startX}px`,
      top: `${startY}px`,
      width: '0px',
      height: '0px',
    });
  });

  root.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const box = currentBox(e);
    Object.assign(selectionBox.style, {
      left: `${box.left}px`,
      top: `${box.top}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
    });
  });

  async function onMouseUp(e) {
    if (!dragging) return;
    dragging = false;

    const box = currentBox(e);
    cleanup();

    // Ignore accidental clicks and tiny drags.
    if (box.width < 4 || box.height < 4) return;

    await afterRepaint();

    chrome.runtime.sendMessage({
      type: 'OCR_REGION_SELECTED',
      rect: {
        ...box,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        devicePixelRatio: window.devicePixelRatio || 1,
      },
    });
  }

  window.addEventListener('mouseup', onMouseUp, true);
  window.addEventListener('keydown', onKeyDown, true);
})();

// The toast listener is installed once per page load, independent of the
// overlay guard above.
if (!window.__ocrToastListenerInstalled) {
  window.__ocrToastListenerInstalled = true;

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type !== 'OCR_SHOW_TOAST') return;
    showOcrToast(message);
  });
}

function showOcrToast({ text, error, directMode }) {
  const TOAST_ID = 'ocr-snip-toast';
  const existing = document.getElementById(TOAST_ID);
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.id = TOAST_ID;
  Object.assign(toast.style, {
    position: 'fixed',
    bottom: '24px',
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: '2147483647',
    background: error ? '#3a1414' : '#14231a',
    color: error ? '#ff9d9d' : '#9dffbf',
    border: `1px solid ${error ? '#5c2222' : '#255c3a'}`,
    borderRadius: '8px',
    padding: '10px 16px',
    fontFamily: '-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif',
    fontSize: '13px',
    maxWidth: '480px',
    boxShadow: '0 4px 16px rgba(0,0,0,0.3)',
    whiteSpace: 'pre-wrap',
  });

  if (error) {
    toast.textContent = `OCR Snip: ${error}`;
  } else {
    const preview = text.length > 120 ? `${text.slice(0, 120)}…` : text;
    const mode = directMode ? '\n(Canvas protection detected, used direct mode)' : '';
    toast.textContent = `Copied to clipboard: ${preview}${mode}`;
  }

  document.documentElement.appendChild(toast);
  setTimeout(() => toast.remove(), directMode ? 5000 : 3500);
}
