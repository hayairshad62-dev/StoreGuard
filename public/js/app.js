const $ = (s, root = document) => root.querySelector(s);
const page = document.body.dataset.page;
const PUBLIC_PAGES = new Set(['index', 'login', 'signup', 'forgot']);

const icons = {
  home: '<svg viewBox="0 0 24 24"><path d="m3 10 9-7 9 7v11h-6v-7H9v7H3z"/></svg>',
  incidents: '<svg viewBox="0 0 24 24"><path d="M12 3 2.8 20h18.4L12 3Z"/><path d="M12 9v5m0 3h.01"/></svg>',
  cameras: '<svg viewBox="0 0 24 24"><path d="M4 7h4l2-2h4l2 2h4v13H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  profile: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c.5-4.5 3.2-7 8-7s7.5 2.5 8 7"/></svg>',
  camera: '<svg viewBox="0 0 24 24"><path d="M4 7h4l2-2h4l2 2h4v13H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  shield: '<svg viewBox="0 0 100 120"><path d="M50 5 90 20v45q0 30-40 50Q10 95 10 65V20Z" fill="none" stroke="currentColor" stroke-width="3.5"/><circle cx="50" cy="58" r="19" fill="none" stroke="currentColor" stroke-width="3"/><circle cx="50" cy="58" r="7" fill="currentColor"/></svg>'
};

const API_BASE = (() => {
  if (location.protocol === 'file:') return 'http://127.0.0.1:3000';
  const isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (isLocal && location.port && location.port !== '3000') {
    return `${location.protocol}//${location.hostname}:3000`;
  }
  return '';
})();

const nav = active => `<nav class="bottom-nav">
  <a class="${active === 'home' ? 'active' : ''}" href="home.html">${icons.home}<span>Home</span></a>
  <a class="${active === 'incidents' ? 'active' : ''}" href="incidents.html">${icons.incidents}<span>Incidents</span></a>
  <a class="${active === 'cameras' ? 'active' : ''}" href="cameras.html">${icons.cameras}<span>Cameras</span></a>
  <a class="${active === 'profile' ? 'active' : ''}" href="profile.html">${icons.profile}<span>Profile</span></a>
</nav>`;

const header = (title, sub = '', back = '') =>
  `<header class="page-header">${back ? `<a class="back-link" href="${back}">‹ Back</a>` : ''}<h1>${esc(title)}</h1><p>${esc(sub)}</p></header>`;

const empty = (icon, title, desc, ctaLabel = 'Add camera', ctaHref = 'add-camera.html') =>
  `<section class="empty-card"><div class="empty-icon">${icons[icon] || icons.camera}</div><h2>${esc(title)}</h2><p>${esc(desc)}</p>${ctaHref ? `<a class="btn" href="${ctaHref}" style="display:block;text-decoration:none">${esc(ctaLabel)}</a>` : ''}</section>`;

const row = (icon, title, sub, url) =>
  `<a class="menu-row" href="${url}"><span class="menu-icon">${icons[icon] || icons.profile}</span><span class="menu-copy"><strong>${esc(title)}</strong><small>${esc(sub)}</small></span><span class="chevron">›</span></a>`;

const field = (label, name, placeholder = '', type = 'text', value = '', extra = '') =>
  `<div class="form-group"><label for="${name}">${esc(label)}</label><input class="field" id="${name}" name="${name}" type="${type}" placeholder="${esc(placeholder)}" value="${esc(value)}" ${extra}></div>`;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

function toast(msg) {
  let t = $('.toast');
  if (t) t.remove();
  t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), 3200);
}

function setPage(html) {
  $('#app').innerHTML = html;
}

function applyTheme(value) {
  const dark = value === 'dark';
  localStorage.setItem('sgTheme', dark ? 'dark' : 'light');
  document.body.classList.toggle('dark', dark);
}

function showFormError(containerSelector, message) {
  const el = $(containerSelector);
  if (!el) return;
  el.textContent = message;
  el.hidden = !message;
}

function formatTime(iso) {
  if (!iso) return 'Unknown time';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString();
}

const activePreviews = new Map();

function stopPreview(camId) {
  const entry = activePreviews.get(camId);
  if (!entry) return;
  entry.stopped = true;
  if (entry.timer) clearInterval(entry.timer);
  if (entry.timeout) clearTimeout(entry.timeout);
  if (entry.stream) {
    entry.stream.getTracks().forEach(t => t.stop());
  }
  activePreviews.delete(camId);
}

function stopAllPreviews() {
  for (const camId of Array.from(activePreviews.keys())) {
    stopPreview(camId);
  }
}

window.addEventListener('beforeunload', stopAllPreviews);

async function loadProtectedImage(imgEl, apiPath) {
  if (!imgEl || !apiPath) return;
  try {
    const token = getAuthToken();
    const res = await fetch(`${API_BASE}${apiPath}`, {
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    imgEl.onload = () => URL.revokeObjectURL(url);
    imgEl.src = url;
  } catch {
    // Keep fallback src
  }
}

function getAuthToken() {
  return sessionStorage.getItem('sgToken') || '';
}

function setAuthToken(token) {
  if (token) {
    sessionStorage.setItem('sgToken', token);
  } else {
    sessionStorage.removeItem('sgToken');
  }
}

async function api(path, options = {}) {
  const token = getAuthToken();
  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {})
      },
      ...options
    });
  } catch {
    throw new Error(
      `Cannot connect to the StoreGuard backend (${API_BASE || location.origin}). Run "npm start" or double-click start.bat, then open http://127.0.0.1:3000.`
    );
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

async function loadSession() {
  try {
    return await api('/api/auth/me', { method: 'GET' });
  } catch {
    return null;
  }
}

async function render() {
  applyTheme(localStorage.getItem('sgTheme') || 'light');

  const session = await loadSession();
  const user = session?.user || null;

  if (user?.theme) {
    applyTheme(user.theme);
  }

  if (!PUBLIC_PAGES.has(page) && !user) {
    location.replace('login.html');
    return;
  }

let sharedAudioCtx = null;

function getSharedAudioCtx() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctx();
  }
  return sharedAudioCtx;
}

function unlockAlertAudio() {
  try {
    const ctx = getSharedAudioCtx();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      ctx.resume().then(() => {
        const bar = $('#alertEnableBar');
        if (bar && ctx.state === 'running' && (!('Notification' in window) || Notification.permission !== 'default')) {
          bar.remove();
        }
      }).catch(() => {});
    }
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + 0.02);
    return ctx.state === 'running';
  } catch {
    return false;
  }
}

document.addEventListener('pointerdown', unlockAlertAudio, { passive: true });
document.addEventListener('touchstart', unlockAlertAudio, { passive: true });
document.addEventListener('keydown', unlockAlertAudio, { passive: true });

async function playAlertBuzzer() {
  try {
    const ctx = getSharedAudioCtx();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    if (ctx.state !== 'running') return false;
    const now = ctx.currentTime + 0.02;
    [980, 740, 980, 740].forEach((freq, i) => {
      const t0 = now + i * 0.22;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(0.28, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.19);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.20);
    });
    return true;
  } catch {
    return false;
  }
}

const notifiedIncidentIds = new Set();

function hydrateProtectedImages(root = document) {
  root.querySelectorAll('img[data-auth-src]').forEach((imgEl) => {
    const src = imgEl.getAttribute('data-auth-src');
    if (src) loadProtectedImage(imgEl, src);
  });
}

async function ensureServiceWorkerReady() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    let reg = await navigator.serviceWorker.getRegistration('/');
    if (!reg) {
      reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    }
    return await navigator.serviceWorker.ready;
  } catch {
    return null;
  }
}

async function ensureNotificationPermission() {
  if (!('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'default') {
    try {
      return await Notification.requestPermission();
    } catch {
      return Notification.permission;
    }
  }
  return Notification.permission;
}

async function registerFcmPush({ interactive = false } = {}) {
  try {
    if (!('Notification' in window) || !('serviceWorker' in navigator)) return 'unsupported';
    const secureOk = window.isSecureContext || /^(localhost|127\.0\.0\.1)$/i.test(location.hostname);
    if (!secureOk) return 'insecure';

    let perm = Notification.permission;
    if (perm === 'default' && interactive) {
      perm = await ensureNotificationPermission();
    }
    if (perm !== 'granted') return perm;

    const fbInfo = await api('/api/auth/firebase-config').catch(() => null);
    if (!fbInfo?.pushEnabled || !fbInfo?.config || !fbInfo?.vapidKey) {
      return 'unconfigured';
    }

    const swUrl = `/firebase-messaging-sw.js?cfg=${encodeURIComponent(JSON.stringify(fbInfo.config))}`;
    const reg = await navigator.serviceWorker.register(swUrl);
    const [{ initializeApp, getApps }, { getMessaging, getToken, onMessage }] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging.js')
    ]);
    const app = getApps().length ? getApps()[0] : initializeApp(fbInfo.config);
    const messaging = getMessaging(app);
    const fcmToken = await getToken(messaging, {
      vapidKey: fbInfo.vapidKey,
      serviceWorkerRegistration: reg
    });
    if (fcmToken) {
      localStorage.setItem('sgFcmToken', fcmToken);
      await api('/api/notifications/fcm-token', {
        method: 'POST',
        body: JSON.stringify({ token: fcmToken })
      }).catch(() => {});
    }
    if (!window.__sgFcmForegroundBound) {
      window.__sgFcmForegroundBound = true;
      onMessage(messaging, (payload) => {
        const incId = payload?.data?.incidentId || '';
        triggerLocalAlertFeedback({
          title: payload?.notification?.title || 'StoreGuard Alert',
          body: payload?.notification?.body || 'Suspicious activity flagged for review.',
          incidentId: incId
        });
      });
    }
    return fcmToken ? 'registered' : 'no-token';
  } catch {
    return 'error';
  }
}

async function unregisterFcmPush() {
  const fcmToken = localStorage.getItem('sgFcmToken');
  if (!fcmToken) return;
  localStorage.removeItem('sgFcmToken');
  await api('/api/notifications/fcm-token', {
    method: 'DELETE',
    body: JSON.stringify({ token: fcmToken })
  }).catch(() => {});
}

function getAlertSeenKey(userId) {
  return `sgAlertedIds_${userId || 'anon'}`;
}

function wasIncidentAlerted(userId, incidentId) {
  if (!incidentId) return false;
  if (notifiedIncidentIds.has(incidentId)) return true;
  try {
    const raw = localStorage.getItem(getAlertSeenKey(userId));
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) && arr.includes(incidentId);
  } catch {
    return false;
  }
}

function markIncidentAlerted(userId, incidentId) {
  if (!incidentId) return;
  notifiedIncidentIds.add(incidentId);
  try {
    const key = getAlertSeenKey(userId);
    const raw = localStorage.getItem(key);
    const arr = raw ? JSON.parse(raw) : [];
    const next = Array.isArray(arr) ? arr.filter((x) => x !== incidentId) : [];
    next.push(incidentId);
    if (next.length > 100) next.splice(0, next.length - 100);
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
}

function showLiveAlertPopup({ title, body, incidentId = '', snapshotUrl = '' }) {
  const appEl = $('#app');
  if (!appEl || page === 'login' || page === 'signup' || page === 'index' || page === 'forgot') return;
  let banner = $('#liveAlertBanner');
  if (banner) banner.remove();
  banner = document.createElement('section');
  banner.id = 'liveAlertBanner';
  banner.className = 'live-alert-banner';
  const imgUrl = snapshotUrl ? `${API_BASE}${snapshotUrl}` : '';
  banner.innerHTML = `
    <div class="live-alert-head">
      <span class="badge danger">LIVE THEFT ALERT</span>
      <button class="btn btn-outline btn-sm" id="dismissLiveAlert" type="button" style="width:auto;padding:4px 9px">Dismiss</button>
    </div>
    <strong style="display:block;font-size:15px;margin-bottom:3px">${esc(title)}</strong>
    <p class="muted" style="margin:0">${esc(body)}</p>
    ${imgUrl ? `<img id="liveAlertFrameImg" src="${esc(imgUrl)}" data-auth-src="${esc(snapshotUrl)}" alt="Detected incident frame">` : ''}
    <div class="camera-actions" style="margin-top:8px">
      ${incidentId ? `<a class="btn btn-sm" href="incident-details.html?id=${encodeURIComponent(incidentId)}" style="text-decoration:none">Open theft frame & review</a>` : ''}
      <button class="btn btn-outline btn-sm" id="replaySirenBtn" type="button">Sound siren</button>
    </div>`;

  const headerEl = appEl.querySelector('.page-header');
  if (headerEl && headerEl.nextSibling) {
    appEl.insertBefore(banner, headerEl.nextSibling);
  } else {
    appEl.prepend(banner);
  }
  const frameImg = $('#liveAlertFrameImg', banner);
  if (frameImg && snapshotUrl) {
    loadProtectedImage(frameImg, snapshotUrl);
  }
  $('#dismissLiveAlert', banner).onclick = () => banner.remove();
  $('#replaySirenBtn', banner).onclick = async () => {
    unlockAlertAudio();
    await playAlertBuzzer();
  };
}

async function triggerLocalAlertFeedback({
  title,
  body,
  incidentId = '',
  snapshotUrl = '',
  userId = '',
  prefs = { enabled: true, vibration: true, flashing: true }
}) {
  if (incidentId) {
    if (userId ? wasIncidentAlerted(userId, incidentId) : notifiedIncidentIds.has(incidentId)) return;
    if (userId) markIncidentAlerted(userId, incidentId);
    else notifiedIncidentIds.add(incidentId);
  }
  if (!prefs.enabled) return;

  toast(`${title} — ${body}`);
  showLiveAlertPopup({ title, body, incidentId, snapshotUrl });
  playAlertBuzzer();

  if (prefs.vibration && navigator.vibrate) navigator.vibrate([250, 100, 250, 100, 250]);
  if (prefs.flashing) {
    const appEl = $('#app');
    appEl?.classList.remove('flash-alert');
    void appEl?.offsetWidth;
    appEl?.classList.add('flash-alert');
  }

  if ('Notification' in window && Notification.permission === 'granted') {
    const targetUrl = incidentId ? `/incident-details.html?id=${encodeURIComponent(incidentId)}` : '/home.html';
    const notifOpts = {
      body,
      icon: '/icons/icon-192.png',
      ...(snapshotUrl ? { image: `${API_BASE}${snapshotUrl}` } : {}),
      tag: incidentId || 'storeguard-alert',
      requireInteraction: true,
      vibrate: [250, 100, 250],
      data: { url: targetUrl, incidentId }
    };
    let shownViaSw = false;
    try {
      const reg = await ensureServiceWorkerReady();
      if (reg && reg.showNotification) {
        await reg.showNotification(title, notifOpts);
        shownViaSw = true;
      }
    } catch {
      shownViaSw = false;
    }
    if (!shownViaSw) {
      try {
        const n = new Notification(title, notifOpts);
        if (incidentId) {
          n.onclick = () => {
            window.focus();
            location.href = `incident-details.html?id=${encodeURIComponent(incidentId)}`;
          };
        }
      } catch {
        // Ignore notification errors in restricted contexts
      }
    }
  }
}

  if (user && !window.__sgEventsConnected) {
    window.__sgEventsConnected = true;
    window.__sgUserId = user.id;
    window.__sgNotifPrefs = { enabled: true, vibration: true, flashing: true };

    const handleIncomingIncident = (inc) => {
      if (!inc || !inc.id || inc.isSample) return;
      const prefs = window.__sgNotifPrefs || { enabled: true, vibration: true, flashing: true };
      triggerLocalAlertFeedback({
        title: `StoreGuard Alert: ${inc.activityLabel}`,
        body: `${inc.cameraName}${inc.cameraLocation ? ` (${inc.cameraLocation})` : ''}${inc.confidenceScore != null ? ` · ${Math.round(inc.confidenceScore * 100)}%` : ''}`,
        incidentId: inc.id,
        snapshotUrl: inc.snapshotUrl || '',
        userId: user.id,
        prefs
      });
      if (page === 'home' || page === 'incidents') {
        render().catch(() => {});
      }
    };

    (async () => {
      ensureServiceWorkerReady().catch(() => {});
      if ('Notification' in window && Notification.permission === 'granted') {
        registerFcmPush().catch(() => {});
      }
      try {
        const notifPrefs = await api('/api/settings/notifications');
        if (notifPrefs?.settings) {
          window.__sgNotifPrefs = {
            ...notifPrefs.settings,
            flashing: true
          };
        }
      } catch {
        // Keep defaults
      }

      let activeEs = null;
      let stopped = false;
      const connectSse = async () => {
        if (stopped) return;
        try {
          const { eventToken } = await api('/api/events/token', { method: 'POST', body: '{}' });
          if (stopped) return;
          activeEs = new EventSource(`${API_BASE}/api/events?et=${encodeURIComponent(eventToken)}`);
          activeEs.addEventListener('incident:created', (ev) => {
            let inc = null;
            try { inc = JSON.parse(ev.data)?.incident; } catch {}
            handleIncomingIncident(inc);
          });
          activeEs.onerror = () => {
            try { activeEs?.close(); } catch {}
            activeEs = null;
            if (!stopped) setTimeout(connectSse, 5000);
          };
        } catch {
          if (!stopped) setTimeout(connectSse, 6000);
        }
      };
      connectSse();

      const syncNotifications = async () => {
        if (stopped) return;
        try {
          const [notifRes, prefsRes] = await Promise.all([
            api('/api/notifications'),
            api('/api/settings/notifications').catch(() => null)
          ]);
          if (prefsRes?.settings) {
            window.__sgNotifPrefs = { ...prefsRes.settings, flashing: true };
          }
          const nowMs = Date.now();
          const list = Array.isArray(notifRes?.notifications) ? notifRes.notifications : [];
          for (const n of list) {
            if (!n.incidentId || n.isRead) continue;
            const ageMs = nowMs - Date.parse(n.createdAt || '');
            if (Number.isNaN(ageMs) || ageMs > 10 * 60 * 1000) continue;
            if (wasIncidentAlerted(user.id, n.incidentId)) continue;
            handleIncomingIncident({
              id: n.incidentId,
              activityLabel: n.activityLabel || n.title.replace(/^Review requested:\s*/i, ''),
              cameraName: n.cameraName || 'Store Camera',
              cameraLocation: n.cameraLocation || '',
              confidenceScore: n.confidenceScore,
              snapshotUrl: n.snapshotUrl || '',
              isSample: false
            });
            break;
          }
        } catch {
          // Ignore transient poll errors
        }
      };
      syncNotifications();
      const pollId = setInterval(syncNotifications, 4000);
      window.addEventListener('beforeunload', () => {
        stopped = true;
        clearInterval(pollId);
        try { activeEs?.close(); } catch {}
      });
    })();
  }

  if (page === 'index') {
    if (user) {
      location.replace('home.html');
      return;
    }
    if (localStorage.getItem('sgWelcomed') === 'yes') {
      location.replace('login.html');
      return;
    }
    setPage(`<main class="welcome">
      <section class="brand">
        <div class="brand-logo">${icons.shield}</div>
        <h1>StoreGuard</h1>
        <p>Surveillance made easy</p>
      </section>
      <section class="welcome-panel">
        <p>Know what’s happening in your store, even when you’re away.</p>
        <a class="btn" href="login.html" id="getStarted" style="display:block;text-align:center;text-decoration:none">Get started</a>
        <p class="note">Alerts are prompts for you to review, never accusations.</p>
      </section>
    </main>`);
    $('#getStarted').onclick = () => localStorage.setItem('sgWelcomed', 'yes');
    return;
  }

  if (page === 'login') {
    if (user) {
      location.replace('home.html');
      return;
    }
    setPage(`<main class="auth-wrap">
      <div class="auth-logo">
        <div class="brand-logo">${icons.shield}</div>
        <h2>StoreGuard</h2>
        <p class="muted">Welcome back</p>
      </div>
      <div id="loginError" class="form-error" hidden></div>
      <form id="loginForm">
        ${field('Email address', 'email', 'Enter your email', 'email')}
        ${field('Password', 'password', 'Enter your password', 'password')}
        <button class="btn" type="submit">Sign In</button>
      </form>
      <form id="twoStepForm" hidden>
        <p class="note" id="twoStepPrompt"></p>
        ${field('6-digit verification code', 'twoStepCode', 'Enter 6-digit code', 'text')}
        <button class="btn" type="submit">Verify & Sign In</button>
      </form>
      <p style="text-align:center">or</p>
      <button class="btn btn-outline" id="google" type="button">Continue with Google</button>
      <p class="muted" style="text-align:center;margin-top:22px">Don't have an account? <a href="signup.html">Create account</a></p>
      <p style="text-align:center"><a href="forgot-password.html">Forgot password?</a></p>
    </main>`);

    let activeChallengeId = null;

    $('#loginForm').onsubmit = async e => {
      e.preventDefault();
      showFormError('#loginError', '');
      const email = $('#email').value.trim();
      const password = $('#password').value;
      if (!email || !password) {
        showFormError('#loginError', 'Enter your email and password.');
        return;
      }
      try {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password })
        });
        if (res.requiresTwoStep) {
          activeChallengeId = res.challengeId;
          $('#loginForm').hidden = true;
          $('#twoStepForm').hidden = false;
          $('#twoStepPrompt').textContent = res.devVerificationCode
            ? `Two-step verification enabled. Local dev code: ${res.devVerificationCode}`
            : res.message;
          return;
        }
        if (res.token) setAuthToken(res.token);
        localStorage.setItem('sgWelcomed', 'yes');
        location.href = 'home.html';
      } catch (err) {
        showFormError('#loginError', err.message);
      }
    };

    $('#twoStepForm').onsubmit = async e => {
      e.preventDefault();
      showFormError('#loginError', '');
      try {
        const res = await api('/api/auth/verify-two-step', {
          method: 'POST',
          body: JSON.stringify({
            challengeId: activeChallengeId,
            code: $('#twoStepCode').value.trim()
          })
        });
        if (res.token) setAuthToken(res.token);
        localStorage.setItem('sgWelcomed', 'yes');
        location.href = 'home.html';
      } catch (err) {
        showFormError('#loginError', err.message);
      }
    };

    const completeFirebaseLogin = async (idToken) => {
      const res = await api('/api/auth/firebase', {
        method: 'POST',
        body: JSON.stringify({ idToken })
      });
      if (res.token) setAuthToken(res.token);
      localStorage.setItem('sgWelcomed', 'yes');
      if (res.joinedViaInvitation) toast('Joined store as staff member.');
      location.href = 'home.html';
    };

    const loadFirebaseClient = async () => {
      const fbInfo = await api('/api/auth/firebase-config');
      if (!fbInfo.enabled || !fbInfo.config) {
        const missing = !fbInfo.clientConfigured
          ? 'Firebase Web Config (FIREBASE_API_KEY, FIREBASE_AUTH_DOMAIN, FIREBASE_PROJECT_ID)'
          : 'Firebase Service Account (FIREBASE_SERVICE_ACCOUNT_PATH or client email/private key)';
        throw new Error(`Configure ${missing} in .env to enable Google Sign-In.`);
      }
      const [{ initializeApp, getApps }, authMod] = await Promise.all([
        import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js'),
        import('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js')
      ]);
      const fbApp = getApps().length ? getApps()[0] : initializeApp(fbInfo.config);
      const fbAuth = authMod.getAuth(fbApp);
      return { fbAuth, authMod };
    };

    // Handle redirect return if popup fell back to redirect
    loadFirebaseClient().then(async ({ fbAuth, authMod }) => {
      const redirectResult = await authMod.getRedirectResult(fbAuth);
      if (redirectResult?.user) {
        const idToken = await redirectResult.user.getIdToken();
        await completeFirebaseLogin(idToken);
      }
    }).catch(() => {});

    $('#google').onclick = async () => {
      const btn = $('#google');
      btn.disabled = true;
      btn.textContent = 'Signing in with Google...';
      showFormError('#loginError', '');
      try {
        const { fbAuth, authMod } = await loadFirebaseClient();
        const provider = new authMod.GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        try {
          const cred = await authMod.signInWithPopup(fbAuth, provider);
          const idToken = await cred.user.getIdToken();
          await completeFirebaseLogin(idToken);
        } catch (popupErr) {
          if (popupErr?.code === 'auth/popup-blocked' || popupErr?.code === 'auth/operation-not-supported-in-this-environment') {
            await authMod.signInWithRedirect(fbAuth, provider);
            return;
          }
          throw popupErr;
        }
      } catch (err) {
        let msg = err.message || 'Google sign-in failed.';
        if (err?.code === 'auth/unauthorized-domain') {
          msg = `Domain "${location.hostname}" is not authorized in Firebase. Open http://localhost:3000 or add "${location.hostname}" under Firebase Authentication → Settings → Authorized domains.`;
        } else if (err?.code === 'auth/operation-not-allowed') {
          msg = 'Google Sign-In is still disabled in Firebase Console → Authentication → Sign-in method.';
        }
        showFormError('#loginError', msg);
        btn.disabled = false;
        btn.textContent = 'Continue with Google';
      }
    };
    return;
  }

  if (page === 'signup') {
    if (user) {
      location.replace('home.html');
      return;
    }
    const inviteEmail = new URLSearchParams(location.search).get('email') || '';
    setPage(`${header('Create account', 'Enter your details', 'login.html')}
      <main class="content">
        <div id="signupError" class="form-error" hidden></div>
        <form id="signup">
          ${field('Full name', 'name', 'Your name')}
          ${field('Email address', 'email', 'name@example.com', 'email', inviteEmail)}
          ${field('Password', 'password', 'At least 8 characters', 'password')}
          <button class="btn" type="submit">Create account</button>
        </form>
        <p class="note">Creating a new account registers a store owner unless your email was invited by an existing store owner.</p>
      </main>`);

    $('#signup').onsubmit = async e => {
      e.preventDefault();
      showFormError('#signupError', '');
      const name = $('#name').value.trim();
      const email = $('#email').value.trim();
      const password = $('#password').value;
      if (!name || !email || password.length < 8) {
        showFormError('#signupError', 'Enter your full name, email, and a password of at least 8 characters.');
        return;
      }
      try {
        const res = await api('/api/auth/signup', {
          method: 'POST',
          body: JSON.stringify({ name, email, password })
        });
        if (res.token) setAuthToken(res.token);
        localStorage.setItem('sgWelcomed', 'yes');
        if (res.joinedViaInvitation) {
          toast('Joined store as staff member.');
        }
        location.href = 'home.html';
      } catch (err) {
        showFormError('#signupError', err.message);
      }
    };
    return;
  }

  if (page === 'forgot') {
    const tokenParam = new URLSearchParams(location.search).get('token') || '';
    setPage(`${header('Forgot password', 'Reset your login password', 'login.html')}
      <main class="content">
        <div id="forgotError" class="form-error" hidden></div>
        <form id="forgot">
          ${field('Email address', 'email', 'Enter your account email', 'email')}
          <button class="btn" type="submit">Send reset link</button>
        </form>
        <form id="resetForm" ${tokenParam ? '' : 'hidden'} style="margin-top:16px">
          <p class="note" id="resetInfo">${tokenParam ? 'Enter your new password below.' : ''}</p>
          ${field('Reset token', 'resetToken', 'Paste reset token', 'text', tokenParam)}
          ${field('New password', 'newPassword', 'At least 8 characters', 'password')}
          <button class="btn" type="submit">Reset password</button>
        </form>
      </main>`);

    $('#forgot').onsubmit = async e => {
      e.preventDefault();
      showFormError('#forgotError', '');
      try {
        const res = await api('/api/auth/forgot-password', {
          method: 'POST',
          body: JSON.stringify({ email: $('#email').value.trim() })
        });
        $('#resetForm').hidden = false;
        $('#resetInfo').textContent = res.devResetToken
          ? `Local dev mode reset token (email delivery not configured): ${res.devResetToken}`
          : res.message;
        toast(res.message);
      } catch (err) {
        showFormError('#forgotError', err.message);
      }
    };

    $('#resetForm').onsubmit = async e => {
      e.preventDefault();
      showFormError('#forgotError', '');
      try {
        const res = await api('/api/auth/reset-password', {
          method: 'POST',
          body: JSON.stringify({
            token: $('#resetToken').value.trim(),
            newPassword: $('#newPassword').value
          })
        });
        toast(res.message);
        setTimeout(() => location.href = 'login.html', 900);
      } catch (err) {
        showFormError('#forgotError', err.message);
      }
    };
    return;
  }

  if (page === 'home') {
    const [{ store, summary }, notifData] = await Promise.all([
      api('/api/store'),
      api('/api/notifications')
    ]);
    const hasConnected = summary.connectedCameras > 0;
    const cameraStatus = hasConnected
      ? `${summary.connectedCameras} camera${summary.connectedCameras > 1 ? 's' : ''} connected`
      : summary.cameraCount
        ? `${summary.cameraCount} camera${summary.cameraCount > 1 ? 's' : ''} configured (offline/unreachable)`
        : 'No cameras connected';

    const audioLocked = !sharedAudioCtx || sharedAudioCtx.state !== 'running';
    const notifPending = 'Notification' in window && Notification.permission === 'default';
    const alertSetupHtml = (audioLocked || notifPending)
      ? `<div class="alert-enable-bar" id="alertEnableBar">
           <div>
             <strong>Enable live alert buzzer & notifications</strong>
             <span>Tap once on this device so alerts ring out loud automatically.</span>
           </div>
           <button class="btn btn-sm" id="enableLiveAlertsBtn" type="button" style="width:auto;white-space:nowrap">Enable</button>
         </div>`
      : '';

    const notifHtml = notifData.notifications.length
      ? `<section class="list-card" style="padding:12px">
           <div class="staff-heading" style="margin-bottom:8px">
             <strong>Recent alerts (${notifData.unreadCount} unread)</strong>
             ${notifData.unreadCount ? '<button class="btn btn-outline btn-sm" id="markReadBtn" type="button">Mark read</button>' : ''}
           </div>
           ${notifData.notifications.slice(0, 3).map(n => `
             <a class="menu-row" style="min-height:auto;padding:10px 0" href="incident-details.html?id=${encodeURIComponent(n.incidentId)}">
               ${n.snapshotUrl ? `<img class="alert-thumb" src="${esc(API_BASE + n.snapshotUrl)}" data-auth-src="${esc(n.snapshotUrl)}" alt="Alert frame">` : ''}
               <span class="menu-copy">
                 <strong>${esc(n.title)}</strong>
                 <small>${esc(n.message)}</small>
               </span>
               <span class="chevron">›</span>
             </a>`).join('')}
         </section>`
      : '';

    const cameraCard = summary.cameraCount
      ? empty(
          'camera',
          hasConnected ? `${store.name || 'Store'} monitoring active` : 'Camera setup saved',
          hasConnected
            ? 'Cameras are reachable by the backend. Open Cameras to test connections or Incidents to review alerts.'
            : 'Camera credentials are securely stored on the backend, but no camera stream is currently reachable.',
          'View cameras',
          'cameras.html'
        )
      : empty(
          'camera',
          'Add your first camera',
          'StoreGuard needs a camera to watch your store. Add one to start getting alerts here.',
          'Add camera',
          'add-camera.html'
        );

    setPage(`${header('Home', store.name || '')}
      <main class="content">
        ${alertSetupHtml}
        <div class="header-status"><span class="dot ${hasConnected ? 'ok' : ''}"></span>${esc(cameraStatus)}</div>
        <div class="stats">
          <div class="stat"><strong>${summary.cameraCount}</strong>Cameras</div>
          <div class="stat"><strong>${summary.pendingIncidents}</strong>New alerts</div>
          <div class="stat"><strong>${summary.reviewedIncidents}</strong>Reviewed</div>
        </div>
        ${notifHtml}
        ${cameraCard}
      </main>
      ${nav('home')}`);
    hydrateProtectedImages();

    const enableLiveBtn = $('#enableLiveAlertsBtn');
    if (enableLiveBtn) {
      enableLiveBtn.onclick = async () => {
        unlockAlertAudio();
        await playAlertBuzzer();
        const perm = await ensureNotificationPermission();
        if (perm === 'granted') {
          ensureServiceWorkerReady().catch(() => {});
          registerFcmPush({ interactive: false }).catch(() => {});
        }
        $('#alertEnableBar')?.remove();
        toast(perm === 'granted' ? 'Live buzzer & notifications enabled on this device.' : 'Live buzzer sound enabled.');
      };
    }

    const markBtn = $('#markReadBtn');
    if (markBtn) {
      markBtn.onclick = async () => {
        await api('/api/notifications/read-all', { method: 'POST', body: '{}' });
        render();
      };
    }
    return;
  }

  if (page === 'incidents') {
    const { incidents } = await api('/api/incidents');
    const audioLocked = !sharedAudioCtx || sharedAudioCtx.state !== 'running';
    const notifPending = 'Notification' in window && Notification.permission === 'default';
    const alertSetupHtml = (audioLocked || notifPending)
      ? `<div class="alert-enable-bar" id="alertEnableBar">
           <div>
             <strong>Enable live alert buzzer & notifications</strong>
             <span>Tap once so incoming alerts sound immediately on this device.</span>
           </div>
           <button class="btn btn-sm" id="enableLiveAlertsBtn" type="button" style="width:auto;white-space:nowrap">Enable</button>
         </div>`
      : '';
    const body = incidents.length
      ? incidents.map(inc => {
          const badgeClass = inc.status === 'reviewed' ? '' : 'warn';
          const badgeText = inc.isSample
            ? (inc.status === 'reviewed' ? 'Sample · reviewed' : 'Sample · review required')
            : (inc.status === 'reviewed' ? 'Reviewed' : 'Review required');
          const conf = inc.confidenceScore != null ? ` · Confidence ${Math.round(inc.confidenceScore * 100)}%` : '';
          return `<a class="incident-card" href="incident-details.html?id=${encodeURIComponent(inc.id)}" style="display:block;color:inherit;text-decoration:none">
            <span class="badge ${badgeClass}">${esc(badgeText)}</span>
            <h2>${esc(inc.activityLabel)}</h2>
            <p class="muted">${esc(inc.cameraName)} · ${esc(inc.cameraLocation)}${esc(conf)}</p>
            <p class="muted">${inc.isSample ? 'Example timestamp' : 'Detected'}: ${esc(formatTime(inc.occurredAt))}</p>
            ${inc.snapshotUrl ? `<img class="incident-thumb" src="${esc(API_BASE + inc.snapshotUrl)}" data-auth-src="${esc(inc.snapshotUrl)}" alt="Detected frame">` : ''}
            <p class="note">${inc.isSample ? 'Sample record for demonstration. ' : ''}Review the activity and context; an AI alert is not proof of wrongdoing.</p>
          </a>`;
        }).join('')
      : empty('incidents', 'No incidents recorded', 'No alerts have been flagged for review yet.', '', '');

    setPage(`${header('Incidents', 'Alerts from your cameras')}
      <main class="content">${alertSetupHtml}${body}</main>
      ${nav('incidents')}`);
    hydrateProtectedImages();
    const enableLiveBtn = $('#enableLiveAlertsBtn');
    if (enableLiveBtn) {
      enableLiveBtn.onclick = async () => {
        unlockAlertAudio();
        await playAlertBuzzer();
        const perm = await ensureNotificationPermission();
        if (perm === 'granted') {
          ensureServiceWorkerReady().catch(() => {});
          registerFcmPush({ interactive: false }).catch(() => {});
        }
        $('#alertEnableBar')?.remove();
        toast(perm === 'granted' ? 'Live buzzer & notifications enabled on this device.' : 'Live buzzer sound enabled.');
      };
    }
    return;
  }

  if (page === 'incident-details') {
    const idParam = new URLSearchParams(location.search).get('id');
    let incidentId = idParam;
    if (!incidentId) {
      const list = await api('/api/incidents');
      incidentId = list.incidents[0]?.id || '';
    }
    if (!incidentId) {
      setPage(`${header('Incident details', 'Review this activity', 'incidents.html')}
        <main class="content"><p class="muted">No incident found.</p></main>${nav('incidents')}`);
      return;
    }

    const { incident, reviews } = await api(`/api/incidents/${encodeURIComponent(incidentId)}`);
    const isReviewed = incident.status === 'reviewed';
    const badgeText = incident.isSample
      ? (isReviewed ? 'Sample · reviewed' : 'Sample · review required')
      : (isReviewed ? 'Reviewed' : 'Review required');

    setPage(`${header('Incident details', 'Review this activity', 'incidents.html')}
      <main class="content">
        <div class="incident-card">
          <span class="badge ${isReviewed ? '' : 'warn'}">${esc(badgeText)}</span>
          <h2>${esc(incident.activityLabel)}</h2>
          <p class="muted">${esc(incident.cameraName)} · ${esc(incident.cameraLocation)}</p>
          <p class="muted">Timestamp: ${esc(formatTime(incident.occurredAt))}</p>
          ${incident.confidenceScore != null ? `<p class="muted">Model confidence: ${Math.round(incident.confidenceScore * 100)}%</p>` : ''}
          ${incident.snapshotUrl ? `<img class="evidence-img" id="evidenceImg" src="${esc(API_BASE + incident.snapshotUrl)}" alt="Incident snapshot">` : ''}
          ${incident.clipUrl ? `<video class="evidence-img" id="evidenceClip" controls preload="metadata" src="${esc(API_BASE + incident.clipUrl)}"></video>` : ''}
          <p class="note">${incident.isSample ? 'This is a sample incident. ' : ''}Review the video and context before deciding whether any action is needed. An AI alert is not proof of wrongdoing.</p>
          ${reviews.length ? `<div class="info-panel"><div><strong>Latest review</strong><small>${esc(reviews[0].reviewerName)} · ${esc(formatTime(reviews[0].reviewedAt))}${reviews[0].notes ? ' — ' + esc(reviews[0].notes) : ''}</small></div></div>` : ''}
          <div class="form-group">
            <label for="reviewNotes">Review notes (optional)</label>
            <textarea class="field" id="reviewNotes" placeholder="Add context or follow-up notes..."></textarea>
          </div>
          <button class="btn" id="reviewBtn" type="button">${isReviewed ? 'Update review' : 'Mark as reviewed'}</button>
        </div>
      </main>
      ${nav('incidents')}`);

    if (incident.snapshotUrl && getAuthToken()) {
      loadProtectedImage($('#evidenceImg'), incident.snapshotUrl);
    }
    if (incident.clipUrl && getAuthToken()) {
      loadProtectedImage($('#evidenceClip'), incident.clipUrl);
    }

    $('#reviewBtn').onclick = async () => {
      try {
        const res = await api(`/api/incidents/${encodeURIComponent(incident.id)}/review`, {
          method: 'POST',
          body: JSON.stringify({ notes: $('#reviewNotes').value })
        });
        toast(res.message);
        render();
      } catch (err) {
        toast(err.message);
      }
    };
    return;
  }

  if (page === 'cameras') {
    stopAllPreviews();
    const [{ cameras }, { worker }] = await Promise.all([
      api('/api/cameras'),
      api('/api/worker/status')
    ]);
    const isOwner = user.role === 'owner';

    const workerHtml = `<section class="worker-panel">
      <div class="worker-head">
        <div>
          <strong>AI Detection Worker (${worker.mode === 'yolo' ? 'YOLOv8 AI' : 'Motion'})</strong>
          <div class="worker-stats">
            Frames analyzed: ${worker.framesAnalyzed} · Alerts created: ${worker.alertsCreated}
          </div>
        </div>
        <span class="badge ${worker.running ? '' : 'warn'}">${worker.running ? 'Monitoring' : 'Idle'}</span>
      </div>
      <p class="note" style="margin:6px 0 0">${worker.yoloAvailable
        ? (worker.mode === 'yolo'
            ? 'YOLOv8 AI object & retail activity detection active (person, bags, items).'
            : 'Fast motion mode active. Switch to YOLOv8 AI for person/object recognition.')
        : 'Motion detection ready. Install ultralytics in ai-worker/.venv for YOLOv8 AI.'}
        ${worker.ffmpegAvailable ? ' RTSP decode ready (FFmpeg).' : ''}</p>
      ${isOwner ? `<div class="camera-actions">
        <button class="btn btn-sm" id="toggleWorkerBtn" type="button">${worker.running ? 'Stop monitoring' : 'Start monitoring'}</button>
        ${worker.yoloAvailable ? `<button class="btn btn-outline btn-sm" id="toggleModeBtn" type="button">${worker.mode === 'yolo' ? 'Use Motion mode' : 'Use YOLOv8 AI'}</button>` : ''}
      </div>` : ''}
      ${worker.recentLogs?.length ? `<div class="worker-logs">${worker.recentLogs.slice(0, 3).map(l => `<div>• ${esc(l.cameraName)}: ${esc(l.message)}</div>`).join('')}</div>` : ''}
    </section>`;

    const testVideoHtml = worker.yoloAvailable ? `<section class="worker-panel">
      <strong>Upload Video for AI Check</strong>
      <p class="note" style="margin:4px 0 8px">Upload an <code>.mp4</code> clip to check if StoreGuard triggers an alert or stays quiet.</p>
      <div class="form-group" style="margin-bottom:8px">
        <input class="field" id="testVideoInput" type="file" accept="video/*,.mp4,.avi,.mov,.mkv,.webm" style="padding:9px">
      </div>
      <label class="note" style="display:flex;align-items:center;gap:6px;margin-bottom:8px;cursor:pointer">
        <input type="checkbox" id="testVideoSave" checked> Save to Incidents if alert triggers
      </label>
      <div class="camera-actions" style="margin-top:0">
        <button class="btn btn-sm" id="runTestVideoBtn" type="button">Analyze uploaded video</button>
      </div>
      <div id="testVideoResult" style="margin-top:10px" hidden></div>
    </section>` : '';

    const body = cameras.length
      ? cameras.map(c => {
          const badgeClass = c.status === 'connected' ? '' : (c.status === 'disconnected' ? 'danger' : 'warn');
          const statusLabel = c.status.charAt(0).toUpperCase() + c.status.slice(1);
          const endpointLabel = c.protocol === 'WEBCAM'
            ? `${c.location} · Browser device webcam`
            : `${c.location} · ${c.protocol} (${c.ipAddress}:${c.port}${c.streamPath && c.streamPath !== '/' ? c.streamPath : ''})`;
          return `<article class="camera-card" data-cam-id="${esc(c.id)}">
            <div class="camera-card-top">
              <span class="menu-icon">${icons.camera}</span>
              <div class="menu-copy">
                <strong>${esc(c.name)}</strong>
                <small>${esc(endpointLabel)}</small>
              </div>
              <span class="badge ${badgeClass}">${esc(statusLabel)}</span>
            </div>
            <p class="muted" style="margin:8px 0 0">${esc(c.lastCheckMessage || 'Credentials encrypted on backend.')}</p>
            <div class="camera-actions">
              <button class="btn btn-sm" data-live="${esc(c.id)}" data-protocol="${esc(c.protocol)}" type="button">Live view</button>
              ${c.protocol !== 'WEBCAM' ? `<button class="btn btn-outline btn-sm" data-test="${esc(c.id)}" type="button">Test connection</button>` : ''}
              ${isOwner ? `<button class="staff-remove" data-delete="${esc(c.id)}" type="button">Remove</button>` : ''}
            </div>
            <div class="camera-preview" id="preview-${esc(c.id)}" hidden></div>
          </article>`;
        }).join('')
      : empty('camera', 'No cameras added', 'Add an IP camera or device webcam to stream live video and run AI detection.', 'Add camera', 'add-camera.html');

    setPage(`${header('Cameras', 'Cameras watching your store')}
      <main class="content">
        ${workerHtml}
        ${testVideoHtml}
        ${body}
        ${cameras.length ? '<a class="btn" href="add-camera.html" style="display:block;text-align:center;text-decoration:none">Add another camera</a>' : ''}
      </main>
      ${nav('cameras')}`);

    const toggleWorkerBtn = $('#toggleWorkerBtn');
    if (toggleWorkerBtn) {
      toggleWorkerBtn.onclick = async () => {
        toggleWorkerBtn.disabled = true;
        try {
          const endpoint = worker.running ? '/api/worker/stop' : '/api/worker/start';
          const res = await api(endpoint, { method: 'POST', body: '{}' });
          toast(res.message);
          render();
        } catch (err) {
          toast(err.message);
          toggleWorkerBtn.disabled = false;
        }
      };
    }

    const toggleModeBtn = $('#toggleModeBtn');
    if (toggleModeBtn) {
      toggleModeBtn.onclick = async () => {
        toggleModeBtn.disabled = true;
        try {
          const nextMode = worker.mode === 'yolo' ? 'motion' : 'yolo';
          const res = await api('/api/worker/mode', {
            method: 'POST',
            body: JSON.stringify({ mode: nextMode })
          });
          toast(res.message);
          render();
        } catch (err) {
          toast(err.message);
          toggleModeBtn.disabled = false;
        }
      };
    }

    const runTestVideoBtn = $('#runTestVideoBtn');
    if (runTestVideoBtn) {
      runTestVideoBtn.onclick = async () => {
        unlockAlertAudio();
        const file = $('#testVideoInput')?.files?.[0];
        if (!file) {
          toast('Choose a video file (.mp4, .avi, .mov) first.');
          return;
        }
        runTestVideoBtn.disabled = true;
        runTestVideoBtn.textContent = 'Analyzing video...';
        const resBox = $('#testVideoResult');
        resBox.hidden = false;
        resBox.innerHTML = '<p class="note">Running Pose-LSTM & YOLOv8 across video frames...</p>';

        try {
          const createInc = $('#testVideoSave')?.checked ? '1' : '0';
          const token = getAuthToken();
          const [resp, notifRes] = await Promise.all([
            fetch(
              `${API_BASE}/api/worker/test-video?filename=${encodeURIComponent(file.name)}&createIncident=${createInc}`,
              {
                method: 'POST',
                credentials: 'include',
                headers: {
                  'Content-Type': 'application/octet-stream',
                  ...(token ? { Authorization: `Bearer ${token}` } : {})
                },
                body: file
              }
            ),
            api('/api/settings/notifications').catch(() => ({ settings: { enabled: true, vibration: true, flashing: true } })),
            ensureNotificationPermission().catch(() => 'default')
          ]);
          const data = await resp.json();
          if (!resp.ok) throw new Error(data?.error || `Upload failed (${resp.status})`);

        if (data.alertTriggered) {
          const prefs = notifRes?.settings || { enabled: true, vibration: true, flashing: true };
          triggerLocalAlertFeedback({
            title: `StoreGuard Alert: ${data.activityLabel}`,
            body: `Detected in ${file.name} (${Math.round((data.confidenceScore || 0) * 100)}%)`,
            incidentId: data.incident?.id || '',
            snapshotUrl: data.incident?.snapshotUrl || '',
            userId: user.id,
            prefs: { ...prefs, enabled: true, flashing: true }
          });
        } else {
            toast(data.message);
          }

          resBox.innerHTML = `
            <div style="border-top:1px solid #cbd5e1;padding-top:10px">
              <span class="badge ${data.alertTriggered ? 'danger' : ''}">
                ${data.alertTriggered ? 'BUZZED · ALERT & NOTIFICATION SENT' : 'QUIET · NO ALERT'}
              </span>
              <p class="muted" style="margin:6px 0 2px"><strong>Prediction:</strong> ${esc(data.activityLabel)} (<code>${esc(data.predictedClass)}</code>)</p>
              <p class="muted" style="margin:0 0 6px"><strong>Confidence:</strong> ${Math.round((data.confidenceScore || 0) * 100)}% (threshold ${Math.round((data.threshold || 0.7) * 100)}%) · Frames checked: ${data.framesAnalyzed}</p>
              ${data.previewSnapshotBase64 ? `<img class="evidence-img" src="${esc(data.previewSnapshotBase64)}" alt="Analyzed video frame">` : ''}
              ${data.incident ? `<a class="btn btn-outline btn-sm" href="incident-details.html?id=${encodeURIComponent(data.incident.id)}" style="display:inline-block;text-decoration:none">Open incident details</a>` : ''}
            </div>`;
        } catch (err) {
          resBox.innerHTML = `<div class="form-error">${esc(err.message)}</div>`;
        } finally {
          runTestVideoBtn.disabled = false;
          runTestVideoBtn.textContent = 'Analyze uploaded video';
        }
      };
    }

    async function startLivePreview(camId, protocol, btn) {
      const box = $(`#preview-${camId}`);
      if (!box) return;
      if (!box.hidden) {
        stopPreview(camId);
        box.hidden = true;
        box.innerHTML = '';
        btn.textContent = 'Live view';
        return;
      }

      box.hidden = false;
      btn.textContent = 'Stop preview';

      if (protocol === 'WEBCAM') {
        unlockAlertAudio();
        ensureNotificationPermission().catch(() => {});
        if (!navigator.mediaDevices?.getUserMedia) {
          box.innerHTML = '<small>Camera access requires HTTPS or localhost in this browser.</small>';
          return;
        }
        if (isOwner && worker.yoloAvailable && worker.mode !== 'yolo') {
          try {
            const mRes = await api('/api/worker/mode', {
              method: 'POST',
              body: JSON.stringify({ mode: 'yolo' })
            });
            worker.mode = mRes.worker?.mode || 'yolo';
            const modeBtn = $('#toggleModeBtn');
            if (modeBtn) modeBtn.textContent = 'Use Motion mode';
            toast('YOLOv8 Pose-LSTM live monitoring active.');
          } catch {
            // Keep current mode if switch fails
          }
        }
        box.innerHTML = `
          <div class="camera-preview-head">
            <span class="live-pill">● LIVE · WEBCAM (${worker.mode === 'yolo' ? 'YOLOv8 AI' : 'Motion'})</span>
            <label style="display:flex;align-items:center;gap:5px;cursor:pointer">
              <input type="checkbox" id="detect-${esc(camId)}" checked> Auto-alert
            </label>
          </div>
          <video class="camera-preview-media" id="vid-${esc(camId)}" autoplay playsinline muted></video>
          <div class="camera-preview-foot">
            <div class="motion-row" style="width:100%">
              <span>${worker.mode === 'yolo' ? 'AI' : 'Motion'}</span>
              <div class="motion-bar"><div class="motion-fill" id="mbar-${esc(camId)}"></div></div>
              <span id="mpct-${esc(camId)}">0%</span>
            </div>
          </div>
          <div class="note" id="ydet-${esc(camId)}" style="color:#cbd5e1;margin-top:6px">Auto-scanning live frames... Step back so head, arms & waist/bag are visible.</div>`;

        try {
          let stream;
          try {
            stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
          } catch {
            stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          }
          const video = $(`#vid-${camId}`);
          if (!video) {
            stream.getTracks().forEach(t => t.stop());
            return;
          }
          video.srcObject = stream;
          const canvas = document.createElement('canvas');
          canvas.width = 480;
          canvas.height = 270;
          const ctx2d = canvas.getContext('2d', { willReadFrequently: true });
          let prevPixels = null;
          let tickCount = 0;
          const previewEntry = { stream, timer: null, timeout: null, stopped: false };
          activePreviews.set(camId, previewEntry);

          const sendFrame = async (score, force = false) => {
            if (!video.videoWidth || previewEntry.stopped) return;
            ctx2d.drawImage(video, 0, 0, canvas.width, canvas.height);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
            const payload = {
              cameraId: camId,
              snapshotBase64: dataUrl,
              force
            };
            if (worker.mode !== 'yolo') {
              payload.motionScore = score;
              payload.activityLabel = force ? 'Manual camera capture review' : 'Webcam motion activity';
            }
            const res = await api('/api/worker/analyze-frame', {
              method: 'POST',
              body: JSON.stringify(payload)
            });
            const detEl = $(`#ydet-${camId}`);
            if (detEl && worker.mode === 'yolo') {
              const primary = res.detections?.[0];
              const pctTxt = primary?.confidence ? `${Math.round(primary.confidence * 100)}%` : '';
              const statusTxt = res.activityLabel
                ? `AI: ${res.activityLabel}${pctTxt ? ` (${pctTxt})` : ''}`
                : (primary ? `Detected: ${primary.label} (${pctTxt})` : 'AI: Waiting for clear upper-body pose in frame...');
              detEl.textContent = res.reason && /cooldown/i.test(res.reason)
                ? `${statusTxt} · Cooldown active`
                : statusTxt;
            }
            if (worker.mode === 'yolo') {
              const aiPct = Math.round(((res.score || res.detections?.[0]?.confidence) || 0) * 100);
              const bar = $(`#mbar-${camId}`);
              const pctEl = $(`#mpct-${camId}`);
              if (bar) {
                bar.style.width = `${aiPct}%`;
                bar.style.background = res.score >= 0.7 ? '#ef4444' : '#34d399';
              }
              if (pctEl) pctEl.textContent = `${aiPct}%`;
            }
            if (res.created) {
              const inc = res.incident || {};
              triggerLocalAlertFeedback({
                title: `StoreGuard Alert: ${inc.activityLabel || res.activityLabel || 'Suspicious activity'}`,
                body: `${inc.cameraName || 'Device Webcam'} (${Math.round(((res.score ?? inc.confidenceScore) || 0) * 100)}%)`,
                incidentId: inc.id || ''
              });
            } else if (force && res.reason) {
              toast(res.reason);
            }
          };

          const runSequentialAi = async () => {
            if (previewEntry.stopped || !$(`#vid-${camId}`)) return;
            const autoDetect = $(`#detect-${camId}`)?.checked;
            if (autoDetect && worker.mode === 'yolo' && video.videoWidth) {
              try {
                await sendFrame(0, false);
              } catch (err) {
                const detEl = $(`#ydet-${camId}`);
                if (detEl && err?.message) detEl.textContent = `AI initializing: ${err.message}`;
              }
            }
            if (!previewEntry.stopped && $(`#vid-${camId}`)) {
              previewEntry.timeout = setTimeout(runSequentialAi, worker.mode === 'yolo' ? 250 : 1000);
            }
          };
          previewEntry.timeout = setTimeout(runSequentialAi, 300);

          previewEntry.timer = setInterval(async () => {
            if (!video.videoWidth || !$(`#vid-${camId}`)) return;
            ctx2d.drawImage(video, 0, 0, canvas.width, canvas.height);
            const curr = ctx2d.getImageData(0, 0, canvas.width, canvas.height).data;
            let score = 0;
            if (prevPixels) {
              let diffSum = 0;
              const step = 16;
              let count = 0;
              for (let i = 0; i < curr.length; i += step) {
                const l1 = (curr[i] + curr[i + 1] + curr[i + 2]) / 3;
                const l2 = (prevPixels[i] + prevPixels[i + 1] + prevPixels[i + 2]) / 3;
                diffSum += Math.abs(l1 - l2) / 255;
                count += 1;
              }
              const raw = diffSum / Math.max(1, count);
              score = Math.min(0.99, Number((raw * 4.5).toFixed(2)));
            }
            prevPixels = new Uint8ClampedArray(curr);

            if (worker.mode !== 'yolo') {
              const pct = Math.round(score * 100);
              const bar = $(`#mbar-${camId}`);
              const pctEl = $(`#mpct-${camId}`);
              if (bar) {
                bar.style.width = `${pct}%`;
                bar.style.background = pct >= 70 ? '#f3b43f' : '#34d399';
              }
              if (pctEl) pctEl.textContent = `${pct}%`;
              tickCount += 1;
              const autoDetect = $(`#detect-${camId}`)?.checked;
              if (autoDetect && (score >= 0.6 || tickCount % 5 === 0)) {
                try {
                  await sendFrame(score, false);
                } catch {
                  // Ignore transient upload errors
                }
              }
            }
          }, 1000);
        } catch (err) {
          box.innerHTML = `<small>Unable to access webcam: ${esc(err.message)}</small>`;
          btn.textContent = 'Live view';
        }
        return;
      }

      box.innerHTML = `
        <div class="camera-preview-head">
          <span class="live-pill">● LIVE · ${esc(protocol)}</span>
          <span id="streamStatus-${esc(camId)}">Connecting...</span>
        </div>
        <img class="camera-preview-media" id="img-${esc(camId)}" alt="Camera live stream">
        <div class="camera-preview-foot">
          <small id="streamNote-${esc(camId)}">Streaming through backend proxy</small>
          <button class="btn btn-outline btn-sm" id="snap-${esc(camId)}" type="button">Snapshot</button>
        </div>
        <div class="ptz-pad" id="ptz-${esc(camId)}">
          <button type="button" data-ptz="left" title="Pan left">◀</button>
          <button type="button" data-ptz="up" title="Tilt up">▲</button>
          <button type="button" data-ptz="down" title="Tilt down">▼</button>
          <button type="button" data-ptz="right" title="Pan right">▶</button>
          <button type="button" data-ptz="zoomIn" title="Zoom in">Zoom +</button>
          <button type="button" data-ptz="zoomOut" title="Zoom out">Zoom −</button>
          <button type="button" data-ptz="stop" title="Stop PTZ">Stop</button>
        </div>`;

      try {
        const { streamToken } = await api(`/api/cameras/${encodeURIComponent(camId)}/stream-token`, {
          method: 'POST',
          body: '{}'
        });
        const img = $(`#img-${camId}`);
        const statusEl = $(`#streamStatus-${camId}`);
        const noteEl = $(`#streamNote-${camId}`);
        if (!img) return;
        img.onload = () => {
          if (statusEl) statusEl.textContent = 'Streaming';
        };
        img.onerror = async () => {
          if (statusEl) statusEl.textContent = 'Stream unavailable';
          try {
            const snapRes = await fetch(`${API_BASE}/api/cameras/${encodeURIComponent(camId)}/snapshot`, {
              credentials: 'include',
              headers: getAuthToken() ? { Authorization: `Bearer ${getAuthToken()}` } : {}
            });
            if (!snapRes.ok) {
              const errJson = await snapRes.json().catch(() => ({}));
              if (noteEl && errJson.error) noteEl.textContent = errJson.error;
            }
          } catch {
            // Keep default message
          }
        };
        img.src = `${API_BASE}/api/cameras/${encodeURIComponent(camId)}/stream?st=${encodeURIComponent(streamToken)}`;
        activePreviews.set(camId, { stream: null, timer: null });

        $(`#snap-${camId}`).onclick = async () => {
          const snapImg = $(`#img-${camId}`);
          if (snapImg) {
            await loadProtectedImage(snapImg, `/api/cameras/${encodeURIComponent(camId)}/snapshot?t=${Date.now()}`);
            toast('Snapshot refreshed.');
          }
        };

        $(`#ptz-${camId}`)?.querySelectorAll('[data-ptz]').forEach(pbtn => {
          pbtn.onclick = async () => {
            try {
              const res = await api(`/api/cameras/${encodeURIComponent(camId)}/ptz`, {
                method: 'POST',
                body: JSON.stringify({ action: pbtn.dataset.ptz })
              });
              toast(res.message);
            } catch (err) {
              toast(err.message);
            }
          };
        });
      } catch (err) {
        box.innerHTML = `<small>${esc(err.message)}</small>`;
      }
    }

    document.querySelectorAll('[data-live]').forEach(btn => {
      btn.onclick = () => startLivePreview(btn.dataset.live, btn.dataset.protocol, btn);
    });

    document.querySelectorAll('[data-test]').forEach(btn => {
      btn.onclick = async () => {
        btn.disabled = true;
        btn.textContent = 'Testing...';
        try {
          const res = await api(`/api/cameras/${encodeURIComponent(btn.dataset.test)}/test`, {
            method: 'POST',
            body: '{}'
          });
          toast(res.probe.message);
          render();
        } catch (err) {
          toast(err.message);
          btn.disabled = false;
          btn.textContent = 'Test connection';
        }
      };
    });

    document.querySelectorAll('[data-delete]').forEach(btn => {
      btn.onclick = async () => {
        stopPreview(btn.dataset.delete);
        try {
          await api(`/api/cameras/${encodeURIComponent(btn.dataset.delete)}`, { method: 'DELETE' });
          toast('Camera removed.');
          render();
        } catch (err) {
          toast(err.message);
        }
      };
    });
    return;
  }

  if (page === 'add-camera') {
    setPage(`${header('Add camera', 'Enter camera details', 'cameras.html')}
      <main class="content">
        <div id="cameraError" class="form-error" hidden></div>
        ${user.role === 'owner' ? `<div style="margin-bottom:12px">
          <button class="btn btn-outline" id="discoverBtn" type="button">Scan network for ONVIF cameras</button>
          <div id="discoverList" style="margin-top:8px"></div>
        </div>` : ''}
        <form id="addCamera">
          ${field('Camera name', 'camName', 'Camera 01')}
          ${field('Location', 'camLocation', 'Entrance')}
          <div class="form-group">
            <label for="protocol">Connection protocol</label>
            <select class="field" id="protocol">
              <option value="RTSP">RTSP (IP Camera)</option>
            </select>
          </div>
          <div id="networkFields">
            ${field('IP address', 'ip', '192.168.1.105')}
            <div class="two-col">
              ${field('Port', 'port', '554', 'number', '554')}
              ${field('Username', 'username', 'admin')}
            </div>
            ${field('Password', 'camPassword', 'Camera password', 'password')}
            ${field('Stream path (optional)', 'streamPath', '/stream1 or /h264Preview_01_main', 'text', '/')}
          </div>
          <div class="info-panel">
            <span class="menu-icon">i</span>
            <div><strong>Connection status</strong><small id="connectionStatus">Not tested yet</small></div>
          </div>
          <button class="btn" type="submit">Connect camera</button>
          <p class="note">Camera credentials are encrypted at rest on the backend and never returned to the browser.</p>
        </form>
      </main>
      ${nav('cameras')}`);

    const defaultPorts = { RTSP: '554', HTTP: '8080', HTTPS: '443' };
    const discoverBtn = $('#discoverBtn');
    if (discoverBtn) {
      discoverBtn.onclick = async () => {
        discoverBtn.disabled = true;
        discoverBtn.textContent = 'Scanning LAN...';
        try {
          const { cameras: found } = await api('/api/cameras/discover', { method: 'POST', body: '{}' });
          const list = $('#discoverList');
          if (!found.length) {
            list.innerHTML = '<p class="note">No ONVIF cameras responded on the local network.</p>';
          } else {
            list.innerHTML = found.map((c, idx) => `
              <button class="btn btn-outline btn-sm" style="margin:4px 4px 0 0" type="button" data-pick="${idx}">
                ${esc(c.name)} (${esc(c.ipAddress)})
              </button>`).join('');
            list.querySelectorAll('[data-pick]').forEach(b => {
              b.onclick = () => {
                const pick = found[Number(b.dataset.pick)];
                $('#camName').value = pick.name;
                $('#protocol').value = 'RTSP';
                $('#protocol').onchange();
                $('#ip').value = pick.ipAddress;
                $('#port').value = String(pick.rtspPort || 554);
                $('#streamPath').value = pick.streamPath || '/stream1';
                toast(`Selected ${pick.ipAddress}. Enter camera username and password.`);
              };
            });
          }
        } catch (err) {
          toast(err.message);
        } finally {
          discoverBtn.disabled = false;
          discoverBtn.textContent = 'Scan network for ONVIF cameras';
        }
      };
    }

    $('#protocol').onchange = () => {
      const proto = $('#protocol').value;
      const isWebcam = proto === 'WEBCAM';
      $('#networkFields').hidden = isWebcam;
      if (!isWebcam && defaultPorts[proto]) {
        const curPort = $('#port').value;
        if (!curPort || Object.values(defaultPorts).includes(curPort)) {
          $('#port').value = defaultPorts[proto];
        }
      }
      $('#connectionStatus').textContent = isWebcam
        ? 'Uses this device’s browser camera for live preview and AI motion detection.'
        : 'Not tested yet';
    };

    $('#addCamera').onsubmit = async e => {
      e.preventDefault();
      showFormError('#cameraError', '');
      const protocol = $('#protocol').value;
      const isWebcam = protocol === 'WEBCAM';
      const payload = {
        name: $('#camName').value.trim(),
        location: $('#camLocation').value.trim(),
        protocol,
        ...(isWebcam
          ? {}
          : {
              ipAddress: $('#ip').value.trim(),
              port: Number($('#port').value),
              username: $('#username').value.trim(),
              password: $('#camPassword').value,
              streamPath: $('#streamPath').value.trim() || '/'
            })
      };
      if (!payload.name || !payload.location || (!isWebcam && (!payload.ipAddress || !payload.username || !payload.password))) {
        showFormError('#cameraError', 'Please complete all camera details.');
        return;
      }
      $('#connectionStatus').textContent = isWebcam
        ? 'Saving device webcam...'
        : 'Testing connection from backend...';
      try {
        const res = await api('/api/cameras', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        $('#connectionStatus').textContent = res.probe.message;
        toast(res.message);
        setTimeout(() => location.href = 'cameras.html', 900);
      } catch (err) {
        $('#connectionStatus').textContent = 'Connection check failed';
        showFormError('#cameraError', err.message);
      }
    };
    return;
  }

  if (page === 'profile') {
    const roleLabel = user.role === 'owner' ? 'Store owner' : 'Staff member';
    setPage(`${header('Profile', 'Your account')}
      <main class="content">
        <div class="owner-card">
          <div class="avatar">${esc(user.name.charAt(0).toUpperCase())}</div>
          <div>
            <strong>${esc(user.name)}</strong>
            <small>${esc(user.email)} · ${esc(roleLabel)}</small>
          </div>
        </div>
        <div class="list-card">
          ${row('profile', 'Store details', 'Name, phone number and address', 'store-details.html')}
          ${row('profile', 'Account', 'Your login details', 'account.html')}
          ${row('profile', 'Settings', 'App preferences', 'settings.html')}
          ${row('shield', 'Staff Management', 'Invite staff and manage store access', 'staff-management.html')}
        </div>
        <button class="btn btn-outline" id="logout" type="button">Log out</button>
      </main>
      ${nav('profile')}`);

    $('#logout').onclick = async () => {
      await unregisterFcmPush();
      await api('/api/auth/logout', { method: 'POST', body: '{}' });
      setAuthToken('');
      location.href = 'login.html';
    };
    return;
  }

  if (page === 'staff-management') {
    const { canManage, staff } = await api('/api/staff');

    setPage(`${header('Staff Management', 'Invite and manage people who can access your store', 'profile.html')}
      <main class="content">
        <section class="staff-intro">
          <h2>Manage store access</h2>
          <p>Invite employees using their email address. Each employee should use their own account. Staff members share access to review store incidents.</p>
        </section>
        ${canManage ? `
          <section class="staff-panel">
            <h2>Invite a staff member</h2>
            <form id="inviteStaffForm">
              <div class="form-group">
                <label for="staffEmail">Staff email address</label>
                <input class="field" id="staffEmail" type="email" placeholder="employee@example.com" required>
              </div>
              <button class="btn" type="submit">Send invitation</button>
              <p class="note" id="inviteMessage">Invited staff can sign up on the Create account page using this exact email to join your store.</p>
            </form>
          </section>` : `
          <section class="staff-panel">
            <h2>Store team</h2>
            <p class="note">Only the store owner can invite or remove staff members.</p>
          </section>`}
        <section class="staff-panel">
          <div class="staff-heading">
            <div><h2>Staff members</h2><p class="note">View invitation and membership status.</p></div>
            <span class="staff-count" id="staffCount">${staff.length}</span>
          </div>
          <div id="staffList">
            ${staff.length ? staff.map(person => `
              <article class="staff-member">
                <div class="staff-avatar">${esc((person.name || person.email).charAt(0).toUpperCase())}</div>
                <div class="staff-person">
                  <strong>${esc(person.name ? `${person.name} (${person.email})` : person.email)}</strong>
                  <small>Invited ${esc(new Date(person.createdAt).toLocaleDateString())}</small>
                </div>
                <span class="staff-status ${person.status === 'Active' ? 'active' : 'pending'}">${esc(person.status)}</span>
                ${canManage ? `<button class="staff-remove" data-remove="${esc(person.id)}" type="button">Remove</button>` : ''}
              </article>`).join('') : '<div class="staff-empty">No staff members yet. Send an invitation to get started.</div>'}
          </div>
        </section>
        <section class="staff-access-note">
          <strong>Access rules</strong>
          <ul>
            <li>The store owner can invite and remove staff.</li>
            <li>Each staff member has an individual account.</li>
            <li>Authorised staff can view and review shared incidents.</li>
          </ul>
        </section>
      </main>
      ${nav('profile')}`);

    if (canManage) {
      $('#inviteStaffForm').onsubmit = async e => {
        e.preventDefault();
        try {
          const res = await api('/api/staff/invite', {
            method: 'POST',
            body: JSON.stringify({ email: $('#staffEmail').value.trim() })
          });
          toast(res.message);
          render();
        } catch (err) {
          toast(err.message);
        }
      };

      document.querySelectorAll('[data-remove]').forEach(btn => {
        btn.onclick = async () => {
          try {
            const res = await api(`/api/staff/${encodeURIComponent(btn.dataset.remove)}`, {
              method: 'DELETE'
            });
            toast(res.message);
            render();
          } catch (err) {
            toast(err.message);
          }
        };
      });
    }
    return;
  }

  if (page === 'store-details') {
    const { store } = await api('/api/store');
    const isOwner = user.role === 'owner';
    const readonlyAttr = isOwner ? '' : 'readonly';

    setPage(`${header('Store details', 'Name, phone number and address', 'profile.html')}
      <main class="content">
        <form id="storeForm">
          ${field('Store name', 'storeName', 'Store name', 'text', store.name, readonlyAttr)}
          ${field('Phone number', 'phone', '9876543210', 'tel', store.phone, readonlyAttr)}
          <div class="form-group">
            <label for="address">Address</label>
            <textarea class="field" id="address" placeholder="Store address" ${readonlyAttr}>${esc(store.address)}</textarea>
          </div>
          ${isOwner ? '<button class="btn" type="submit">Save details</button>' : '<p class="note">Only the store owner can edit store details.</p>'}
          ${isOwner && store.pipelineKey ? `<p class="note" style="margin-top:12px">AI Pipeline Key: <code>${esc(store.pipelineKey)}</code></p>` : ''}
        </form>
      </main>
      ${nav('profile')}`);

    if (isOwner) {
      $('#storeForm').onsubmit = async e => {
        e.preventDefault();
        try {
          const res = await api('/api/store', {
            method: 'PUT',
            body: JSON.stringify({
              name: $('#storeName').value.trim(),
              phone: $('#phone').value.trim(),
              address: $('#address').value.trim()
            })
          });
          toast(res.message);
        } catch (err) {
          toast(err.message);
        }
      };
    }
    return;
  }

  if (page === 'account') {
    setPage(`${header('Account', 'Your login details', 'profile.html')}
      <main class="content">
        <div class="list-card">
          ${row('profile', 'Edit account details', 'Name, email and phone number', 'edit-account.html')}
          ${row('profile', 'Change password', 'Update your password', 'change-password.html')}
          ${row('shield', 'Login & security', 'Security and verification', 'security.html')}
          ${row('shield', 'Two-step verification', 'Add an extra layer of security', 'two-step.html')}
        </div>
        <div class="list-card">
          ${row('incidents', 'Delete account', 'Permanently delete your account', 'delete-account.html')}
        </div>
      </main>
      ${nav('profile')}`);
    return;
  }

  if (page === 'edit-account') {
    setPage(`${header('Edit account details', 'Name, email and phone number', 'account.html')}
      <main class="content">
        <form id="edit">
          ${field('Full name', 'fullName', 'Full name', 'text', user.name)}
          ${field('Email address', 'email', 'Email address', 'email', user.email)}
          <div class="form-group">
            <label>Phone number</label>
            <div class="phone-field">
              <span class="phone-code">+91</span>
              <input class="field" id="phone" placeholder="Phone number" value="${esc(user.phone)}">
            </div>
          </div>
          <button class="btn" type="submit">Save changes</button>
        </form>
      </main>
      ${nav('profile')}`);

    $('#edit').onsubmit = async e => {
      e.preventDefault();
      try {
        const res = await api('/api/account', {
          method: 'PUT',
          body: JSON.stringify({
            name: $('#fullName').value.trim(),
            email: $('#email').value.trim(),
            phone: $('#phone').value.trim()
          })
        });
        toast(res.message);
      } catch (err) {
        toast(err.message);
      }
    };
    return;
  }

  if (page === 'change-password') {
    setPage(`${header('Change password', 'Update your password', 'account.html')}
      <main class="content">
        <form id="pw">
          ${field('Current password', 'current', 'Enter current password', 'password')}
          ${field('New password', 'newPw', 'At least 8 characters', 'password')}
          ${field('Confirm new password', 'confirm', 'Enter new password again', 'password')}
          <div class="spacer"></div>
          <button class="btn" type="submit">Update password</button>
        </form>
      </main>
      ${nav('profile')}`);

    $('#pw').onsubmit = async e => {
      e.preventDefault();
      if ($('#newPw').value.length < 8 || $('#newPw').value !== $('#confirm').value) {
        toast('Check that passwords match and contain at least 8 characters.');
        return;
      }
      try {
        const res = await api('/api/auth/change-password', {
          method: 'POST',
          body: JSON.stringify({
            currentPassword: $('#current').value,
            newPassword: $('#newPw').value
          })
        });
        $('#pw').reset();
        toast(res.message);
      } catch (err) {
        toast(err.message);
      }
    };
    return;
  }

  if (page === 'security') {
    setPage(`${header('Login & security', 'Security and verification', 'account.html')}
      <main class="content">
        <div class="list-card">
          <div class="menu-row">
            <div class="menu-copy">
              <strong>Email verification</strong>
              <small>${user.emailVerified ? 'Verified' : 'Not verified'}</small>
            </div>
            <button class="btn btn-sm" id="verifyEmailBtn" type="button" ${user.emailVerified ? 'disabled' : ''}>${user.emailVerified ? 'Verified' : 'Verify'}</button>
          </div>
          <div id="emailCodeBox" hidden style="padding:12px;border-bottom:2px solid #222">
            ${field('6-digit email verification code', 'emailCodeInput', 'Enter code')}
            <button class="btn btn-sm" id="confirmEmailBtn" type="button">Confirm code</button>
          </div>
          <div class="menu-row">
            <div class="menu-copy">
              <strong>Phone verification</strong>
              <small>${user.phoneVerified ? 'Verified' : 'Not verified'}</small>
            </div>
            <button class="btn btn-sm" id="verifyPhoneBtn" type="button" ${user.phoneVerified ? 'disabled' : ''}>${user.phoneVerified ? 'Verified' : 'Verify'}</button>
          </div>
          <div id="phoneCodeBox" hidden style="padding:12px">
            ${field('6-digit SMS verification code', 'phoneCodeInput', 'Enter SMS code')}
            <button class="btn btn-sm" id="confirmPhoneBtn" type="button">Confirm SMS code</button>
          </div>
        </div>
        <button class="btn btn-outline" id="logoutOthersBtn" type="button">Log out of all other devices</button>
      </main>
      ${nav('profile')}`);

    $('#verifyEmailBtn').onclick = async () => {
      try {
        const res = await api('/api/account/verify-email', { method: 'POST', body: '{}' });
        toast(res.message);
        if (res.requiresCode) {
          $('#emailCodeBox').hidden = false;
        } else {
          render();
        }
      } catch (err) {
        toast(err.message);
      }
    };
    $('#confirmEmailBtn').onclick = async () => {
      try {
        const res = await api('/api/account/confirm-email', {
          method: 'POST',
          body: JSON.stringify({ code: $('#emailCodeInput').value.trim() })
        });
        toast(res.message);
        render();
      } catch (err) {
        toast(err.message);
      }
    };
    $('#verifyPhoneBtn').onclick = async () => {
      try {
        const res = await api('/api/account/verify-phone', { method: 'POST', body: '{}' });
        toast(res.message);
        if (res.requiresCode) {
          $('#phoneCodeBox').hidden = false;
        } else {
          render();
        }
      } catch (err) {
        toast(err.message);
      }
    };
    $('#confirmPhoneBtn').onclick = async () => {
      try {
        const res = await api('/api/account/confirm-phone', {
          method: 'POST',
          body: JSON.stringify({ code: $('#phoneCodeInput').value.trim() })
        });
        toast(res.message);
        render();
      } catch (err) {
        toast(err.message);
      }
    };
    $('#logoutOthersBtn').onclick = async () => {
      try {
        const res = await api('/api/auth/logout-others', { method: 'POST', body: '{}' });
        toast(res.message);
      } catch (err) {
        toast(err.message);
      }
    };
    return;
  }

  if (page === 'two-step') {
    setPage(`${header('Two-step verification', 'Add an extra layer of security', 'account.html')}
      <main class="content">
        <div class="list-card" style="padding:14px">
          <div class="switch-row">
            <div>
              <strong>Two-step verification</strong>
              <small>When enabled, you’ll enter a code each time you log in, as well as your password.</small>
            </div>
            <input class="switch" id="twoStep" type="checkbox" ${user.twoStepEnabled ? 'checked' : ''}>
          </div>
        </div>
        <button class="btn" id="saveTwo" type="button">Save</button>
      </main>
      ${nav('profile')}`);

    $('#saveTwo').onclick = async () => {
      try {
        const res = await api('/api/account/two-step', {
          method: 'PUT',
          body: JSON.stringify({ enabled: $('#twoStep').checked })
        });
        toast(res.message);
      } catch (err) {
        toast(err.message);
      }
    };
    return;
  }

  if (page === 'delete-account') {
    setPage(`${header('Delete account', 'Permanently delete your account', 'account.html')}
      <main class="content">
        <div class="list-card" style="padding:13px">
          <strong>This can’t be undone</strong>
          <p class="note">Deleting your account permanently removes your account${user.role === 'owner' ? ' and your store data' : ''}.</p>
          <div class="form-group">
            <label for="confirmDelete">Type DELETE to confirm</label>
            <input class="field" id="confirmDelete" placeholder="DELETE">
          </div>
          <button class="btn btn-danger" id="deleteBtn" type="button" disabled>Delete my account</button>
          <div class="spacer"></div>
          <a href="account.html" class="btn btn-outline" style="display:block;text-align:center;text-decoration:none">Cancel</a>
        </div>
      </main>
      ${nav('profile')}`);

    $('#confirmDelete').oninput = () => {
      $('#deleteBtn').disabled = $('#confirmDelete').value !== 'DELETE';
    };
    $('#deleteBtn').onclick = async () => {
      try {
        await api('/api/auth/account', {
          method: 'DELETE',
          body: JSON.stringify({ confirmation: 'DELETE' })
        });
        setAuthToken('');
        location.href = 'login.html';
      } catch (err) {
        toast(err.message);
      }
    };
    return;
  }

  if (page === 'settings') {
    const dark = user.theme === 'dark';
    setPage(`${header('Settings', 'App preferences', 'profile.html')}
      <main class="content">
        <div class="list-card" style="padding:13px;margin-bottom:9px">
          <strong>App theme</strong>
          <p class="note">Choose how StoreGuard looks.</p>
          <div class="segment">
            <button id="light" class="${!dark ? 'selected' : ''}" type="button">Light mode</button>
            <button id="dark" class="${dark ? 'selected' : ''}" type="button">Dark mode</button>
          </div>
        </div>
        <div class="list-card">
          ${row('camera', 'Camera settings', 'Detection, video quality and storage', 'camera-settings.html')}
          ${row('incidents', 'Notification settings', 'Notification, vibration and flashing', 'notification-settings.html')}
        </div>
      </main>
      ${nav('profile')}`);

    const setTheme = async mode => {
      applyTheme(mode);
      $('#light').classList.toggle('selected', mode === 'light');
      $('#dark').classList.toggle('selected', mode === 'dark');
      await api('/api/account/theme', {
        method: 'PUT',
        body: JSON.stringify({ theme: mode })
      });
    };
    $('#light').onclick = () => setTheme('light');
    $('#dark').onclick = () => setTheme('dark');
    return;
  }

  if (page === 'camera-settings') {
    const { canEdit, settings } = await api('/api/settings/camera');
    setPage(`${header('Camera settings', 'Configure your camera preferences', 'settings.html')}
      <main class="content">
        <div class="list-card" style="padding:13px">
          <div class="switch-row">
            <div><strong>Detection enabled</strong><small>Allow the AI system to flag activities for review.</small></div>
            <input class="switch" id="detEnabled" type="checkbox" ${settings.detectionEnabled ? 'checked' : ''} ${canEdit ? '' : 'disabled'}>
          </div>
          <div class="switch-row">
            <div><strong>Video quality</strong><small>Choose stream quality in the connected camera system.</small></div>
            <select class="field" id="videoQuality" style="width:120px" ${canEdit ? '' : 'disabled'}>
              ${['Auto', 'High', 'Medium', 'Low'].map(q => `<option ${settings.videoQuality === q ? 'selected' : ''}>${q}</option>`).join('')}
            </select>
          </div>
          <div class="switch-row">
            <div><strong>Alert threshold</strong><small>Minimum confidence score (0.10 – 0.99) to create an incident.</small></div>
            <input class="field" id="threshold" type="number" step="0.05" min="0.1" max="0.99" style="width:90px" value="${esc(settings.confidenceThreshold)}" ${canEdit ? '' : 'disabled'}>
          </div>
          <div class="switch-row">
            <div><strong>Storage retention</strong><small>Days to keep incident snapshots and clips.</small></div>
            <input class="field" id="retention" type="number" min="1" max="365" style="width:90px" value="${esc(settings.storageRetentionDays)}" ${canEdit ? '' : 'disabled'}>
          </div>
        </div>
        ${canEdit ? '<button class="btn" id="saveCamSettings" type="button">Save settings</button>' : '<p class="note">Only the store owner can modify camera settings.</p>'}
      </main>
      ${nav('profile')}`);

    if (canEdit) {
      $('#saveCamSettings').onclick = async () => {
        try {
          const res = await api('/api/settings/camera', {
            method: 'PUT',
            body: JSON.stringify({
              detectionEnabled: $('#detEnabled').checked,
              videoQuality: $('#videoQuality').value,
              confidenceThreshold: Number($('#threshold').value),
              storageRetentionDays: Number($('#retention').value)
            })
          });
          toast(res.message);
        } catch (err) {
          toast(err.message);
        }
      };
    }
    return;
  }

  if (page === 'notification-settings') {
    const { settings } = await api('/api/settings/notifications');
    const perm = 'Notification' in window ? Notification.permission : 'unsupported';
    setPage(`${header('Notification settings', 'How you’re alerted', 'settings.html')}
      <main class="content">
        <div class="list-card" style="padding:13px">
          <div class="switch-row">
            <div><strong>Notification</strong><small>Get an alert when something suspicious is flagged for review.</small></div>
            <input class="switch" id="nEnabled" type="checkbox" ${settings.enabled ? 'checked' : ''}>
          </div>
          <div class="switch-row">
            <div><strong>Vibration</strong><small>Vibrate your phone when an alert arrives.</small></div>
            <input class="switch" id="nVib" type="checkbox" ${settings.vibration ? 'checked' : ''}>
          </div>
          <div class="switch-row">
            <div><strong>Flashing</strong><small>Flash your phone’s light when an alert arrives, where supported.</small></div>
            <input class="switch" id="nFlash" type="checkbox" ${settings.flashing ? 'checked' : ''}>
          </div>
        </div>
        <div class="info-panel" style="justify-content:space-between">
          <div>
            <strong>Browser notification banner</strong>
            <small id="browserPermLabel">Status: ${esc(perm)}</small>
          </div>
          <button class="btn btn-outline btn-sm" id="enableBrowserNotifBtn" type="button">${perm === 'granted' ? 'Enabled' : 'Allow'}</button>
        </div>
        <button class="btn" id="saveNotifBtn" type="button">Save preferences</button>
      </main>
      ${nav('profile')}`);

    $('#enableBrowserNotifBtn').onclick = async () => {
      unlockAlertAudio();
      const p = await ensureNotificationPermission();
      $('#browserPermLabel').textContent = `Status: ${p}`;
      if (p === 'granted') {
        ensureServiceWorkerReady().catch(() => {});
      }
      const pushStatus = p === 'granted' ? await registerFcmPush({ interactive: true }) : p;
      toast(
        pushStatus === 'registered'
          ? 'Browser & closed-tab push notifications enabled.'
          : p === 'granted'
            ? 'Browser & mobile notifications enabled.'
            : `Permission status: ${p}`
      );
    };

    $('#saveNotifBtn').onclick = async () => {
      unlockAlertAudio();
      try {
        if ($('#nEnabled').checked) {
          const p = await ensureNotificationPermission();
          if (p === 'granted') {
            ensureServiceWorkerReady().catch(() => {});
            await registerFcmPush({ interactive: false });
          }
        }
        const res = await api('/api/settings/notifications', {
          method: 'PUT',
          body: JSON.stringify({
            enabled: $('#nEnabled').checked,
            vibration: $('#nVib').checked,
            flashing: $('#nFlash').checked
          })
        });
        if (res.settings) {
          window.__sgNotifPrefs = { ...res.settings, flashing: true };
        }
        toast(res.message);
      } catch (err) {
        toast(err.message);
      }
    };
  }
}

render().catch(err => {
  console.error(err);
  toast(err.message || 'Unable to load page.');
});
