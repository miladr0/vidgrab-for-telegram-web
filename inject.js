// Injected into the page context so it can reach Telegram's own managers.
// v1.1 fixes over v1.0:
//  * getMessageByPeer() needs a NUMERIC mid (string always returned undefined)
//  * peer id must come from data-peer-id (not only the URL hash)
//  * with a resolved document we can build the /k/stream/ URL directly,
//    so unloaded (thumbnail-only) videos download without being played first
//  * original file name from the document / stream URL
(() => {
  if (window.__vidgrabInjectedVersion === '1.3.0') return;
  window.__vidgrabInjectedVersion = '1.3.0';

  const DL_EVENT = 'vidgrab:download';
  const STATUS_EVENT = 'vidgrab:status';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function emit(taskId, status, extra = {}) {
    document.dispatchEvent(new CustomEvent(STATUS_EVENT, { detail: { taskId, status, ...extra } }));
  }

  function safeName(name) {
    return (name || 'telegram-video.mp4').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 180) || 'telegram-video.mp4';
  }

  function withSuffix(filename, suffix) {
    const dot = filename.lastIndexOf('.');
    if (dot > 0) return filename.slice(0, dot) + suffix + filename.slice(dot);
    return filename + suffix;
  }

  function triggerSave(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName(filename);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  }

  function getManagers() {
    return window.rootScope?.managers || null;
  }

  function peerCandidates(peerHint) {
    const out = [];
    const add = (v) => {
      if (v == null || v === '') return;
      const s = String(v);
      if (!out.includes(s)) out.push(s);
    };
    add(peerHint);
    add(document.querySelector('.bubble[data-peer-id]')?.getAttribute('data-peer-id'));
    add(
      document
        .querySelector(
          'div.chat.active div.chat-info [data-peer-id], #column-center .chat-info [data-peer-id], .chat-info [data-peer-id]'
        )
        ?.getAttribute('data-peer-id')
    );
    add(location.hash.replace(/^#/, ''));
    return out;
  }

  function findBubble(mid) {
    if (!mid) return null;
    const esc = CSS.escape(String(mid));
    return (
      document.querySelector('.bubble[data-mid="' + esc + '"]') ||
      document.querySelector('[data-mid="' + esc + '"]') ||
      document.querySelector('[data-message-id="' + esc + '"]') ||
      document.querySelector('.bubble[data-message-id="' + esc + '"]') ||
      null
    );
  }

  async function resolveViaManager(mid, peerHint) {
    const amm = getManagers()?.appMessagesManager;
    if (!amm || typeof amm.getMessageByPeer !== 'function' || !mid) return null;

    const midNum = Number(mid);
    const midArg = Number.isFinite(midNum) ? midNum : mid;
    const candidates = peerCandidates(peerHint);

    for (const pid of candidates) {
      try {
        const msg = await amm.getMessageByPeer(pid, midArg);
        if (msg?.media) {
          return { msg, media: msg.media, doc: msg.media.document || msg.media.webpage?.document || null, pid };
        }
      } catch (e) {
        console.warn('[vidgrab] getMessageByPeer failed', pid, midArg, e);
      }
    }

    // One refresh pass (mirrors the reference extension's forceRefresh path).
    for (const pid of candidates) {
      try {
        if (typeof amm.reloadMessages === 'function') {
          await amm.reloadMessages(pid, [midArg]);
        }
        const msg = await amm.getMessageByPeer(pid, midArg);
        if (msg?.media) {
          return { msg, media: msg.media, doc: msg.media.document || msg.media.webpage?.document || null, pid };
        }
      } catch (e) {
        // ignore, caller falls back to DOM methods
      }
    }
    return null;
  }

  function buildStreamUrl(doc) {
    if (!doc?.id) return null;

    if (location.pathname.startsWith('/a/')) {
      return {
        url: location.origin + '/a/progressive/document' + doc.id,
        fileName: doc.file_name || doc.fileName || '',
      };
    }

    let fr = doc.file_reference ?? doc.fileReference ?? [];
    if (!Array.isArray(fr)) {
      try {
        fr = Array.from(fr);
      } catch (_) {
        fr = [];
      }
    }
    const params = {
      dcId: doc.dc_id ?? doc.dcId,
      location: {
        _: 'inputDocumentFileLocation',
        id: String(doc.id),
        access_hash: String(doc.access_hash ?? doc.accessHash ?? ''),
        file_reference: fr,
      },
      size: doc.size,
      mimeType: doc.mime_type || doc.mimeType || 'video/mp4',
      fileName: doc.file_name || doc.fileName || '',
    };
    return {
      url: location.origin + '/k/stream/' + encodeURIComponent(JSON.stringify(params)),
      fileName: params.fileName,
    };
  }

  function fileNameFromStreamUrl(src) {
    try {
      const i = String(src).indexOf('/stream/');
      if (i < 0) return '';
      const raw = String(src).slice(i + '/stream/'.length).split('?')[0];
      const parsed = JSON.parse(decodeURIComponent(raw));
      return parsed.fileName || parsed.filename || '';
    } catch (_) {
      return '';
    }
  }

  async function downloadByUrl(src, filename, taskId) {
    emit(taskId, 'downloading', { progress: 0 });
    if (src.startsWith('blob:')) {
      const res = await fetch(src);
      if (!res.ok) throw new Error('Fetch failed: ' + res.status);
      const blob = await res.blob();
      triggerSave(blob, filename);
      return blob.size;
    }

    const probe = await fetch(src, { headers: { Range: 'bytes=0-' } });
    if (probe.status !== 200 && probe.status !== 206) {
      throw new Error('HTTP ' + probe.status);
    }
    const ct = (probe.headers.get('Content-Type') || 'video/mp4').split(';')[0].trim() || 'video/mp4';
    const mime = ct.startsWith('video/') ? ct : 'video/mp4';
    const cr = probe.headers.get('Content-Range') || '';
    const m = cr.match(/bytes\s+(\d+)-(\d+)\/(\d+)/);
    const headerTotal = Number(probe.headers.get('Content-Length') || 0) || 0;

    // Server ignored Range and is sending the whole file in this response.
    if (probe.status === 200 || !m) {
      const parts = [];
      let received = 0;
      if (probe.body?.getReader) {
        const reader = probe.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          parts.push(value);
          received += value.length;
          if (headerTotal > 0) {
            emit(taskId, 'downloading', { progress: Math.min(99, (received / headerTotal) * 100) });
          }
        }
      } else {
        parts.push(new Uint8Array(await probe.arrayBuffer()));
      }
      const blob = new Blob(parts, { type: mime });
      triggerSave(blob, filename);
      return blob.size;
    }

    const total = Number(m[3]);
    const first = await probe.arrayBuffer();
    if (first.byteLength >= total) {
      const blob = new Blob([first], { type: mime });
      triggerSave(blob, filename);
      return blob.size;
    }

    // Telegram's stream endpoint answers a Range request with one segment.
    // Use its length as the segment size (same trick as the reference ext.)
    // and fetch the remaining segments in parallel.
    const segmentSize = first.byteLength || 1024 * 1024;
    const segmentCount = Math.ceil(total / segmentSize);
    const parts = new Array(segmentCount);
    parts[0] = first;
    let received = first.byteLength;
    emit(taskId, 'downloading', { progress: Math.min(99, (received / total) * 100) });

    let nextIndex = 1;
    async function fetchSegment(index) {
      const start = index * segmentSize;
      const end = Math.min(start + segmentSize - 1, total - 1);
      let lastErr;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const r = await fetch(src, { headers: { Range: 'bytes=' + start + '-' + end } });
          if (r.status !== 200 && r.status !== 206) throw new Error('HTTP ' + r.status);
          const buf = await r.arrayBuffer();
          if (!buf.byteLength) throw new Error('Empty segment at ' + start);
          return buf;
        } catch (e) {
          lastErr = e;
          await sleep(500 * (attempt + 1));
        }
      }
      throw lastErr || new Error('Segment failed at ' + start);
    }

    async function worker() {
      while (nextIndex < segmentCount) {
        const index = nextIndex++;
        const buf = await fetchSegment(index);
        parts[index] = buf;
        received += buf.byteLength;
        emit(taskId, 'downloading', { progress: Math.min(99, (received / total) * 100) });
      }
    }

    await Promise.all(Array.from({ length: Math.min(8, segmentCount - 1) }, worker));

    const blob = new Blob(parts, { type: mime });
    triggerSave(blob, filename);
    return blob.size;
  }

  async function downloadViaTelegramManager(resolved) {
    const dl = getManagers()?.appDownloadManager || window.appDownloadManager;
    if (!dl || !resolved?.media) throw new Error('Telegram download manager unavailable');
    const attempts = [
      () => dl.downloadToDisc({ media: resolved.media, message: resolved.msg }),
      () => dl.downloadMediaToDisc({ media: resolved.media, message: resolved.msg }),
      () => dl.downloadToDisc({ media: resolved.media }),
    ];
    let lastErr;
    for (const fn of attempts) {
      if (typeof fn !== 'function') continue;
      try {
        await fn();
        return true;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('Telegram download manager failed');
  }

  function videoSrcOf(video) {
    if (!video) return '';
    return (video.currentSrc || video.src || video.querySelector?.('source')?.src || '').trim();
  }

  async function waitForVideoSrc(container, timeoutMs = 12000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const inContainer = container?.querySelector?.('video');
      const src = videoSrcOf(inContainer);
      if (src && !src.startsWith('data:')) return { src, video: inContainer };

      const viewerVideo = document.querySelector(
        '.media-viewer-movers video, .MediaViewerSlide--active video, #stories-viewer video'
      );
      const viewerSrc = videoSrcOf(viewerVideo);
      if (viewerSrc && !viewerSrc.startsWith('data:')) return { src: viewerSrc, video: viewerVideo };

      await sleep(250);
    }
    return null;
  }

  // Clicking the thumbnail/play affordance makes Telegram create the
  // <video> (or open the viewer). Used only as a fallback.
  async function forceLoadVideo(container, timeoutMs = 12000) {
    const existing = container?.querySelector?.('video');
    const existingSrc = videoSrcOf(existing);
    if (existingSrc) return { src: existingSrc, video: existing };

    const viewerBefore = !!document.querySelector('.media-viewer-movers, .MediaViewerSlide--active');
    const clickable =
      container?.querySelector?.('.video-play, button.btn-circle, .media-inner, .album-item-media, .attachment, img.media-photo, canvas.media-photo') ||
      container;
    try {
      clickable?.click();
    } catch (_) {}

    const found = await waitForVideoSrc(container, timeoutMs);
    if (found) {
      try {
        found.video.pause();
      } catch (_) {}
      if (!viewerBefore && document.querySelector('.media-viewer-movers, .MediaViewerSlide--active')) {
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true })
        );
      }
    }
    return found;
  }

  async function downloadAlbum(bubble, taskId) {
    let containers = Array.from(bubble.querySelectorAll('.album-item'));
    if (containers.length < 2) {
      containers = Array.from(
        bubble.querySelectorAll('.attachment.media-container, .media-container')
      ).filter((c) => c.querySelector('.video-time, .video-duration, video, img.media-photo'));
    }
    if (containers.length < 2) return 0;

    let done = 0;
    for (let i = 0; i < containers.length; i++) {
      const found = await forceLoadVideo(containers[i]);
      if (!found?.src) continue;
      const base = safeName(fileNameFromStreamUrl(found.src) || 'telegram-video-' + (i + 1) + '.mp4');
      await downloadByUrl(found.src, withSuffix(base, '-' + (i + 1)), taskId);
      done++;
    }
    return done;
  }

  async function handleDownload(detail) {
    const taskId = detail.taskId || String(detail.mid || Date.now());
    const mid = String(detail.mid || '');
    const peerHint = detail.peer || '';
    const filenameHint = detail.filename || '';
    const mediaCount = Number(detail.mediaCount || 0);

    try {
      emit(taskId, 'resolving', { progress: 0 });
      const bubble = findBubble(mid);
      const directSrc = String(
        detail.src || videoSrcOf(bubble?.querySelector?.('video')) || ''
      ).trim();

      if (mediaCount > 1 && bubble) {
        const n = await downloadAlbum(bubble, taskId);
        if (n > 0) {
          emit(taskId, 'done', { progress: 100, files: n });
          return;
        }
      }

      // 1) Resolve via Telegram's managers (numeric mid!) and build the
      //    stream URL ourselves. Works for thumbnail-only videos too.
      const resolved = await resolveViaManager(mid, peerHint);
      const built = resolved?.doc ? buildStreamUrl(resolved.doc) : null;
      if (built?.url) {
        const filename = safeName(
          built.fileName || filenameHint || fileNameFromStreamUrl(built.url) || 'telegram-' + (mid || 'video') + '.mp4'
        );
        try {
          const size = await downloadByUrl(built.url, filename, taskId);
          emit(taskId, 'done', { progress: 100, size });
          return;
        } catch (e) {
          console.warn('[vidgrab] stream download failed, trying Telegram manager:', e);
          try {
            await downloadViaTelegramManager(resolved);
            emit(taskId, 'done', { progress: 100 });
            return;
          } catch (e2) {
            console.warn('[vidgrab] Telegram manager download failed:', e2);
          }
        }
      }

      // 2) The bubble already has a loaded <video>.
      if (directSrc) {
        const filename = safeName(
          filenameHint ||
            fileNameFromStreamUrl(directSrc) ||
            resolved?.doc?.file_name ||
            'telegram-' + (mid || 'video') + '.mp4'
        );
        const size = await downloadByUrl(directSrc, filename, taskId);
        emit(taskId, 'done', { progress: 100, size });
        return;
      }

      // 3) Manager object exists but no document URL could be built.
      if (resolved?.media) {
        try {
          await downloadViaTelegramManager(resolved);
          emit(taskId, 'done', { progress: 100 });
          return;
        } catch (_) {}
      }

      // 4) Force Telegram to load the video, then download its source.
      if (bubble) {
        const found = await forceLoadVideo(bubble);
        if (found?.src) {
          const filename = safeName(
            filenameHint || fileNameFromStreamUrl(found.src) || 'telegram-' + (mid || 'video') + '.mp4'
          );
          const size = await downloadByUrl(found.src, filename, taskId);
          emit(taskId, 'done', { progress: 100, size });
          return;
        }
      }

      throw new Error(
        'Could not resolve a download URL for this video. Try playing the video once, then click DOWNLOAD VIDEO again.'
      );
    } catch (err) {
      console.error('[vidgrab] download failed', err);
      emit(taskId, 'error', { message: err?.message || String(err) });
    }
  }

  document.addEventListener(DL_EVENT, (e) => {
    handleDownload(e.detail || {});
  });

  console.log('[vidgrab] inject ready (v1.3.0)');
})();
