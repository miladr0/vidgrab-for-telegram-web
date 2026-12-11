(() => {
  const DL_EVENT = 'vidgrab:download';
  const STATUS_EVENT = 'vidgrab:status';
  const BTN_CLASS = 'vidgrab-download-btn';
  const WRAP_CLASS = 'vidgrab-wrap';
  const STYLE_ID = 'vidgrab-style';

  function injectPageScript() {
    if (document.getElementById('vidgrab-inject')) return;
    const s = document.createElement('script');
    s.id = 'vidgrab-inject';
    s.src = chrome.runtime.getURL('inject.js');
    s.onload = () => s.remove();
    (document.head || document.documentElement).appendChild(s);
  }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .${WRAP_CLASS} { display: block; width: 100%; text-align: center; padding: 2px 0 4px; }
      .${BTN_CLASS} {
        display: inline-block;
        width: 50%;
        min-width: 170px;
        max-width: 420px;
        margin: 2px auto;
        padding: 6px 10px;
        border: 0;
        border-radius: 8px;
        background: linear-gradient(135deg, #7c3aed 0%, #a855f7 48%, #ec4899 100%);
        box-shadow: 0 4px 16px rgba(147, 51, 234, .35);
        color: #fff;
        font: 600 12px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
        letter-spacing: .04em;
        cursor: pointer;
      }
      .${BTN_CLASS}:hover { filter: brightness(1.08); }
      .${BTN_CLASS}[data-state="downloading"] {
        background-image:
          repeating-linear-gradient(45deg, rgba(255,255,255,.16) 0 14px, rgba(255,255,255,0) 14px 28px),
          linear-gradient(90deg, #5b21b6 0%, #7c3aed var(--vidgrab-p, 0%), #a855f7 var(--vidgrab-p, 0%), #ec4899 100%);
        background-size: 56px 100%, 100% 100%;
        animation: vidgrab-stripes .9s linear infinite;
      }
      @keyframes vidgrab-stripes { to { background-position: 56px 0, 0 0; } }
      .${BTN_CLASS}[data-state="done"] { background: linear-gradient(135deg, #10b981, #059669); box-shadow: 0 4px 16px rgba(16,185,129,.35); }
      .${BTN_CLASS}[data-state="error"] { background: linear-gradient(135deg, #ef4444, #dc2626); box-shadow: 0 4px 16px rgba(239,68,68,.35); }
    `;
    document.head.appendChild(style);
  }

  // Bubble root for an element inside a message.
  function bubbleRoot(el) {
    if (!el || !el.closest) return null;
    return (
      el.closest('.bubble[data-mid], .bubble[data-message-id]') ||
      el.closest('.bubble') ||
      el.closest('[data-mid]') ||
      el.closest('[data-message-id]') ||
      null
    );
  }

  function getMid(bubble) {
    if (!bubble) return '';
    return (
      bubble.getAttribute?.('data-mid') ||
      bubble.getAttribute?.('data-message-id') ||
      bubble.closest?.('[data-mid]')?.getAttribute?.('data-mid') ||
      ''
    );
  }

  function getPeer(bubble) {
    const fromBubble =
      bubble?.getAttribute?.('data-peer-id') ||
      bubble?.querySelector?.('[data-peer-id]')?.getAttribute?.('data-peer-id');
    if (fromBubble) return fromBubble;
    const header = document.querySelector(
      'div.chat.active div.chat-info [data-peer-id], #column-center .chat-info [data-peer-id], .chat-info [data-peer-id]'
    );
    if (header) return header.getAttribute('data-peer-id') || '';
    return location.hash.replace(/^#/, '');
  }

  // A video message in Telegram Web K is a `.bubble.video` even before it is
  // loaded: it then contains only a thumbnail (img.media-photo), a play
  // button and a `.video-time` span, with NO <video> element yet. The old
  // version only looked for <video>, so it missed most videos.
  function isVideoBubble(bubble) {
    if (!bubble) return false;
    if (bubble.classList?.contains('video')) return true;
    if (bubble.querySelector('video, .video-time, .video-duration, .media-video')) return true;
    return false;
  }

  function mediaCount(bubble) {
    const albums = bubble.querySelectorAll('.album-item').length;
    if (albums > 1) return albums;
    return bubble.querySelectorAll('.attachment.media-container, .media-container').length || 1;
  }

  function setBtnState(btn, state, text) {
    btn.dataset.state = state || '';
    btn.textContent = text;
  }

  function upsertButton(bubble) {
    if (!bubble || !bubble.isConnected) return;

    const existingWrap = bubble.querySelector(':scope > .' + WRAP_CLASS) ||
      bubble.querySelector('.bubble-content-wrapper > .' + WRAP_CLASS) ||
      bubble.querySelector('.' + WRAP_CLASS);

    if (!isVideoBubble(bubble)) {
      existingWrap?.remove();
      return;
    }

    if (existingWrap) {
      const btn = existingWrap.querySelector('.' + BTN_CLASS);
      if (btn) {
        btn.dataset.mid = getMid(bubble);
        btn.dataset.peer = getPeer(bubble);
      }
      return;
    }

    const mid = getMid(bubble);
    const peer = getPeer(bubble);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = BTN_CLASS;
    btn.dataset.mid = mid;
    btn.dataset.peer = peer;
    btn.dataset.state = 'idle';
    btn.textContent = 'DOWNLOAD VIDEO';
    btn.title = 'Download this video';

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const currentMid = getMid(bubble) || btn.dataset.mid || '';
      const currentPeer = getPeer(bubble) || btn.dataset.peer || '';
      const v = bubble.querySelector('video');
      const src = v?.currentSrc || v?.src || '';
      const taskId = 'vidgrab_' + (currentMid || 'video') + '_' + Date.now();
      btn.dataset.taskId = taskId;
      setBtnState(btn, 'downloading', 'Preparing...');
      document.dispatchEvent(
        new CustomEvent(DL_EVENT, {
          detail: {
            taskId,
            mid: currentMid,
            peer: currentPeer,
            src,
            filename: '',
            mediaCount: mediaCount(bubble),
          },
        })
      );
    });

    const wrap = document.createElement('div');
    wrap.className = WRAP_CLASS;
    wrap.appendChild(btn);

    // Same place the reference extension puts its button: inside the
    // bubble-content-wrapper, after the bubble-content.
    const anchor =
      bubble.querySelector('.bubble-content-wrapper') ||
      bubble.querySelector('.bubble-content') ||
      bubble;
    anchor.appendChild(wrap);
  }

  function collectBubbles(root) {
    const out = new Set();
    const scope = root && root.querySelectorAll ? root : document;
    scope.querySelectorAll?.('.bubble, [data-mid], [data-message-id]').forEach((el) => {
      const b = bubbleRoot(el);
      if (b) out.add(b);
    });
    scope.querySelectorAll?.('video, .video-time, .video-duration').forEach((el) => {
      const b = bubbleRoot(el);
      if (b) out.add(b);
    });
    // If root itself is a bubble / video container.
    if (root instanceof Element) {
      const b = bubbleRoot(root);
      if (b) out.add(b);
      if (isVideoBubble(root) && (root.classList.contains('bubble') || root.hasAttribute('data-mid'))) {
        out.add(root);
      }
    }
    return out;
  }

  function scan(root = document) {
    collectBubbles(root).forEach(upsertButton);
  }

  function onStatus(e) {
    const d = e.detail || {};
    if (!d.taskId) return;
    const btn = document.querySelector(
      '.' + BTN_CLASS + '[data-task-id="' + String(d.taskId).replace(/"/g, '\\"') + '"]'
    );
    if (!btn) return;
    if (d.status === 'resolving') {
      btn.style.setProperty('--vidgrab-p', '0%');
      setBtnState(btn, 'downloading', 'Resolving...');
    } else if (d.status === 'downloading') {
      if (typeof d.progress === 'number') {
        btn.style.setProperty('--vidgrab-p', Math.max(0, Math.min(100, d.progress)) + '%');
      }
      const p = typeof d.progress === 'number' ? ' ' + Math.floor(d.progress) + '%' : '';
      setBtnState(btn, 'downloading', 'Downloading...' + p);
    } else if (d.status === 'done') {
      setBtnState(btn, 'done', 'Downloaded');
      setTimeout(() => {
        if (btn.dataset.state === 'done') setBtnState(btn, 'idle', 'DOWNLOAD VIDEO');
      }, 4000);
    } else if (d.status === 'error') {
      setBtnState(btn, 'error', 'Download failed - retry');
      btn.title = d.message || 'Download failed';
      setTimeout(() => {
        if (btn.dataset.state === 'error') setBtnState(btn, 'idle', 'DOWNLOAD VIDEO');
      }, 5000);
    }
  }

  function start() {
    ensureStyle();
    injectPageScript();
    scan(document);
    document.addEventListener(STATUS_EVENT, onStatus);

    let queued = false;
    const queueScan = () => {
      if (queued) return;
      queued = true;
      setTimeout(() => {
        queued = false;
        scan(document);
      }, 250);
    };

    const obs = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes || []) {
          if (node instanceof Element) {
            queueScan();
            return;
          }
        }
      }
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });

    // Telegram virtualizes / re-renders bubbles while scrolling.
    setInterval(() => scan(document), 2000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
