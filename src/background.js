// Syed Ishaq B. | ishaqzafar.com

// Background service worker. Responsibilities:
//   1. Inject the region-select overlay on toolbar click or hotkey.
//   2. Capture the visible tab once a region has been selected.
//   3. Hand the screenshot and selection to the offscreen document, which
//      owns the persistent Tesseract worker and does OCR plus clipboard.
//   4. Relay the result back to the originating tab as a toast.

const OFFSCREEN_URL = 'src/offscreen.html';

let creatingOffscreen = null;

async function ensureOffscreenDocument() {
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
  });
  if (existingContexts.length > 0) return;

  // Two quick snips can race here; share one creation promise.
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ['CLIPBOARD', 'WORKERS'],
      justification:
        'Runs an on-device OCR worker (Tesseract.js/WASM) to read text from a ' +
        'screen region and copy the result to the clipboard.',
    });
  }
  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

function flashBadge(tabId) {
  chrome.action.setBadgeText({ text: 'X', tabId });
  setTimeout(() => chrome.action.setBadgeText({ text: '', tabId }), 1500);
}

async function startSnip(tab) {
  if (!tab || !tab.id) return;
  // chrome://, brave://, and store pages block content scripts.
  if (!tab.url || !/^https?:|^file:/.test(tab.url)) {
    flashBadge(tab.id);
    return;
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['src/content.js'],
    });
  } catch (err) {
    flashBadge(tab.id);
  }
}

// With no default_popup declared, both the toolbar click and the Alt+Shift+O
// shortcut (bound to the reserved "_execute_action" command) arrive here.
// "_execute_action" never dispatches chrome.commands.onCommand.
chrome.action.onClicked.addListener((tab) => {
  startSnip(tab);
});

function sendToast(tabId, payload) {
  chrome.tabs.sendMessage(tabId, { type: 'OCR_SHOW_TOAST', ...payload })
    .catch(() => {
      // The tab may have navigated away; nothing to show.
    });
}

async function handleRegionSelected(rect, tab) {
  if (!tab || !tab.id) return;

  try {
    // PNG is lossless; JPEG artefacts around glyph edges hurt OCR.
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
      format: 'png',
    });

    await ensureOffscreenDocument();

    chrome.runtime.sendMessage({
      type: 'OCR_RUN',
      dataUrl,
      rect,
      targetTabId: tab.id,
    });
  } catch (err) {
    sendToast(tab.id, {
      error: String(err && err.message ? err.message : err),
    });
  }
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message.type === 'OCR_REGION_SELECTED') {
    handleRegionSelected(message.rect, sender.tab);
    return false;
  }

  if (message.type === 'OCR_RESULT_FROM_OFFSCREEN' && message.targetTabId) {
    sendToast(message.targetTabId, {
      text: message.text,
      error: message.error,
      directMode: message.directMode,
    });
  }

  return false;
});

// sig: U3llZCBJc2hhcSBCLiB8IGlzaGFxemFmYXIuY29t
