/* global Hls, shaka */

let hls = null;
let shakaPlayer = null;
let lessons = [];

const videoEl = document.getElementById('hls-video');
const iframeEl = document.getElementById('yt-iframe');
const selectEl = document.getElementById('lessonSelect');
const loadingEl = document.getElementById('video-loading');
const errorEl = document.getElementById('video-error');
const metaEl = document.getElementById('lessonMeta');

// --- Proper CSV parser (handles quoted fields with commas) ---
function parseCSV(text) {
  const rows = [];
  let row = [], cell = '', inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(cell.trim());
        cell = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(cell.trim());
        rows.push(row);
        row = []; cell = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        row.push(cell.trim());
        rows.push(row);
        row = []; cell = '';
      } else {
        cell += ch;
      }
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    rows.push(row);
  }

  const nonEmpty = rows.filter(r => r.some(c => c !== ''));
  if (!nonEmpty.length) return [];

  const headers = nonEmpty[0].map(h => h.replace(/^\uFEFF/, ''));
  return nonEmpty.slice(1).map(r => {
    const obj = {};
    headers.forEach((h, idx) => obj[h] = r[idx] ?? '');
    return obj;
  });
}

// --- Handle /video?url=... wrappers ---
function resolveStreamUrl(rawUrl) {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('/video?url=')) {
    try {
      const encoded = new URLSearchParams(rawUrl.split('?')[1]).get('url');
      return decodeURIComponent(encoded);
    } catch {
      return rawUrl;
    }
  }
  return rawUrl;
}

// --- Convert external DRM license URL to same-origin /api/drm_license?token=... ---
function sameOriginLicenseUrl(drmProxyUrl) {
  if (!drmProxyUrl) return '/api/drm_license';
  try {
    const u = new URL(drmProxyUrl, window.location.origin);
    return `${u.pathname}${u.search}`; // e.g. /api/drm_license?token=...
  } catch {
    return '/api/drm_license';
  }
}

function showLoading(show) {
  loadingEl.classList.toggle('show', show);
}

function showError(msg) {
  if (!msg) {
    errorEl.classList.remove('show');
    errorEl.textContent = '';
    return;
  }
  errorEl.textContent = msg;
  errorEl.classList.add('show');
}

async function resetPlayers() {
  if (hls) {
    hls.destroy();
    hls = null;
  }
  if (shakaPlayer) {
    try { await shakaPlayer.unload(); } catch {}
    try { await shakaPlayer.detach(); } catch {}
    shakaPlayer = null;
  }
  videoEl.pause();
  videoEl.removeAttribute('src');
  videoEl.load();
  videoEl.classList.remove('hidden');
  iframeEl.classList.add('hidden');
  iframeEl.src = '';
}

async function playLesson(lesson) {
  showError('');
  showLoading(true);
  metaEl.textContent = `${lesson.No || ''} — ${lesson.Name || ''} | Date: ${lesson.Date || 'N/A'} | Status: ${lesson.Status || 'N/A'}`;

  await resetPlayers();

  if (!lesson.Stream_URL || lesson.Status === 'FAIL:404' || lesson.Status !== 'OK') {
    showLoading(false);
    showError(`Cannot play this lesson (Status: ${lesson.Status || 'Empty'}).`);
    return;
  }

  const hasDRM = lesson.DRM_Proxy_URL && lesson.DRM_Proxy_URL.trim() !== '';
  const streamUrl = resolveStreamUrl(lesson.Stream_URL.trim());

  try {
    if (hasDRM) {
      // DRM DASH via Shaka Player
      shaka.polyfill.installAll();
      if (!shaka.Player.isBrowserSupported()) {
        throw new Error('DRM/Shaka is not supported in this browser.');
      }

      shakaPlayer = new shaka.Player();
      await shakaPlayer.attach(videoEl);

      const licenseUrl = sameOriginLicenseUrl(lesson.DRM_Proxy_URL.trim());

      shakaPlayer.configure({
        drm: {
          servers: {
            'com.widevine.alpha': licenseUrl,
            'com.microsoft.playready': licenseUrl
          }
        }
      });

      await shakaPlayer.load(streamUrl);
      await videoEl.play();
    } else {
      // Non-DRM HLS via HLS.js
      if (Hls.isSupported()) {
        hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false
        });
        hls.loadSource(streamUrl);
        hls.attachMedia(videoEl);

        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          videoEl.play().catch(() => {});
        });

        hls.on(Hls.Events.ERROR, (_, data) => {
          if (data.fatal) {
            showError(`HLS playback error: ${data.details || data.type}`);
          }
        });
      } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
        // Native HLS (Safari / iOS)
        videoEl.src = streamUrl;
        await videoEl.play();
      } else {
        throw new Error('HLS is not supported in this browser.');
      }
    }
  } catch (err) {
    console.error(err);
    showError(`Playback failed: ${err.message || err}`);
  } finally {
    showLoading(false);
  }
}

function populateSelect(list) {
  selectEl.innerHTML = '';
  list.forEach((lesson, index) => {
    const opt = document.createElement('option');
    opt.value = index;
    opt.textContent = `${lesson.No || index + 1}. ${lesson.Name || 'Untitled'} (${lesson.Status || '?'})`;
    selectEl.appendChild(opt);
  });
}

async function loadCSVFromUrl(url) {
  showError('');
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    lessons = parseCSV(text);
    if (!lessons.length) throw new Error('CSV has no lessons');
    populateSelect(lessons);
    metaEl.textContent = `Loaded ${lessons.length} lessons from ${url}`;
  } catch (err) {
    showError(`Could not load CSV: ${err.message}`);
  }
}

function loadCSVFromText(text, label) {
  lessons = parseCSV(text);
  if (!lessons.length) {
    showError('CSV file contained no valid rows.');
    return;
  }
  populateSelect(lessons);
  metaEl.textContent = `Loaded ${lessons.length} lessons from ${label}`;
}

// --- Events ---
selectEl.addEventListener('change', () => {
  const lesson = lessons[Number(selectEl.value)];
  if (lesson) playLesson(lesson);
});

document.getElementById('reloadBtn').addEventListener('click', () => {
  loadCSVFromUrl('/tst.csv');
});

const fileInput = document.getElementById('csvFileInput');
document.getElementById('pickCsvBtn').addEventListener('click', () => fileInput.click());

fileInput.addEventListener('change', () => {
  const file = fileInput.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => loadCSVFromText(reader.result, file.name);
  reader.readAsText(file);
});

// --- Start ---
loadCSVFromUrl('/tst.csv');