import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from '../utils/http.js';

export function createFirebaseService(config) {
  const fb = config.firebase || {};
  let appInstance = null;
  let getAuthFn = null;
  let getFirestoreFn = null;
  let getMessagingFn = null;
  let initError = '';
  let initAttempted = false;

  function isClientEnabled() {
    return Boolean(fb.apiKey && fb.authDomain && fb.projectId);
  }

  function getClientConfig() {
    if (!isClientEnabled()) return null;
    return {
      apiKey: fb.apiKey,
      authDomain: fb.authDomain,
      projectId: fb.projectId,
      ...(fb.storageBucket ? { storageBucket: fb.storageBucket } : {}),
      ...(fb.messagingSenderId ? { messagingSenderId: fb.messagingSenderId } : {}),
      ...(fb.appId ? { appId: fb.appId } : {})
    };
  }

  function getVapidKey() {
    return String(fb.vapidKey || '').trim();
  }

  function isPushConfigured() {
    return Boolean(isClientEnabled() && isAdminConfigured() && getVapidKey());
  }

  function loadServiceAccount() {
    if (fb.serviceAccountJson) {
      return JSON.parse(fb.serviceAccountJson);
    }
    if (fb.serviceAccountPath) {
      const resolvedPath = path.isAbsolute(fb.serviceAccountPath)
        ? fb.serviceAccountPath
        : path.resolve(config.rootDir || process.cwd(), fb.serviceAccountPath);
      if (fs.existsSync(resolvedPath)) {
        return JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
      }
    }
    if (fb.projectId && fb.clientEmail && fb.privateKey) {
      return {
        project_id: fb.projectId,
        client_email: fb.clientEmail,
        private_key: fb.privateKey.replace(/\\n/g, '\n')
      };
    }
    return null;
  }

  async function ensureAdmin() {
    if (fb.verifierOverride) return null;
    if (appInstance) return appInstance;
    if (initAttempted) return null;
    initAttempted = true;

    const serviceAccount = loadServiceAccount();
    if (!serviceAccount) {
      return null;
    }

    try {
      const [{ initializeApp, getApps, cert }, { getAuth }, { getFirestore }, { getMessaging }] = await Promise.all([
        import('firebase-admin/app'),
        import('firebase-admin/auth'),
        import('firebase-admin/firestore'),
        import('firebase-admin/messaging')
      ]);
      getAuthFn = getAuth;
      getFirestoreFn = getFirestore;
      getMessagingFn = getMessaging;
      const appName = `storeguard-${fb.projectId || 'default'}`;
      const existing = getApps().find((a) => a && a.name === appName);
      appInstance = existing || initializeApp(
        { credential: cert(serviceAccount) },
        appName
      );
      return appInstance;
    } catch (err) {
      initError = err.message;
      return null;
    }
  }

  function isAdminConfigured() {
    return Boolean(fb.verifierOverride || loadServiceAccount());
  }

  async function verifyIdToken(idToken) {
    if (!idToken || typeof idToken !== 'string') {
      throw new HttpError(400, 'Firebase ID token is required.');
    }
    if (fb.verifierOverride) {
      return fb.verifierOverride(idToken);
    }
    const app = await ensureAdmin();
    if (!app || !getAuthFn) {
      throw new HttpError(
        503,
        initError || 'Firebase Admin is not configured on the backend. Add FIREBASE_SERVICE_ACCOUNT_PATH (or FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY) to .env.'
      );
    }
    try {
      const decoded = await getAuthFn(app).verifyIdToken(idToken);
      return decoded;
    } catch (err) {
      console.error('[StoreGuard Firebase]', err?.code || err?.message || err);
      const detail = process.env.NODE_ENV !== 'production' && (err?.code || err?.message)
        ? ` (${err.code || err.message})`
        : '';
      throw new HttpError(401, `Invalid or expired Firebase ID token${detail}.`);
    }
  }

  async function syncIncident(incident) {
    if (!fb.syncFirestore || fb.verifierOverride) return false;
    const app = await ensureAdmin();
    if (!app || !getFirestoreFn) return false;
    try {
      const db = getFirestoreFn(app);
      await db
        .collection('stores')
        .doc(incident.storeId)
        .collection('incidents')
        .doc(incident.id)
        .set(incident, { merge: true });
      return true;
    } catch {
      return false;
    }
  }

  async function syncStore(store) {
    if (!fb.syncFirestore || fb.verifierOverride || !store?.id) return false;
    const app = await ensureAdmin();
    if (!app || !getFirestoreFn) return false;
    try {
      const db = getFirestoreFn(app);
      await db.collection('stores').doc(store.id).set(store, { merge: true });
      return true;
    } catch {
      return false;
    }
  }

  async function syncCamera(camera) {
    if (!fb.syncFirestore || fb.verifierOverride || !camera?.id) return false;
    const app = await ensureAdmin();
    if (!app || !getFirestoreFn) return false;
    try {
      const db = getFirestoreFn(app);
      await db
        .collection('stores')
        .doc(camera.storeId)
        .collection('cameras')
        .doc(camera.id)
        .set(camera, { merge: true });
      return true;
    } catch {
      return false;
    }
  }

  async function deleteCamera(storeId, cameraId) {
    if (!fb.syncFirestore || fb.verifierOverride || !storeId || !cameraId) return false;
    const app = await ensureAdmin();
    if (!app || !getFirestoreFn) return false;
    try {
      const db = getFirestoreFn(app);
      await db.collection('stores').doc(storeId).collection('cameras').doc(cameraId).delete();
      return true;
    } catch {
      return false;
    }
  }

  async function sendPushToStore(sqliteDb, storeId, incident) {
    if (!sqliteDb || !storeId || !incident) return { sent: 0 };
    const rows = sqliteDb.prepare(`
      SELECT ft.id, ft.token FROM fcm_tokens ft
      LEFT JOIN notification_settings ns ON ns.user_id = ft.user_id
      WHERE ft.store_id = ? AND COALESCE(ns.enabled, 1) = 1
    `).all(storeId);
    if (!rows.length) return { sent: 0 };

    if (fb.pushOverride) {
      return fb.pushOverride(rows.map((r) => r.token), incident);
    }

    const app = await ensureAdmin();
    if (!app || !getMessagingFn) return { sent: 0 };
    try {
      const messaging = getMessagingFn(app);
      const res = await messaging.sendEachForMulticast({
        tokens: rows.map((r) => r.token),
        notification: {
          title: `Review requested: ${incident.activityLabel}`,
          body: `${incident.cameraName} (${incident.cameraLocation}) flagged an activity for review.`
        },
        data: {
          incidentId: String(incident.id),
          storeId: String(storeId)
        }
      });
      res.responses?.forEach((r, idx) => {
        if (!r.success && /registration-token-not-registered|invalid-argument/i.test(r.error?.code || '')) {
          sqliteDb.prepare('DELETE FROM fcm_tokens WHERE id = ?').run(rows[idx].id);
        }
      });
      return { sent: res.successCount || 0 };
    } catch {
      return { sent: 0 };
    }
  }

  function getStatus() {
    return {
      clientConfigured: isClientEnabled(),
      adminConfigured: isAdminConfigured(),
      pushConfigured: isPushConfigured(),
      firestoreSyncEnabled: Boolean(fb.syncFirestore && isAdminConfigured()),
      projectId: fb.projectId || null,
      error: initError || null
    };
  }

  return {
    isClientEnabled,
    isAdminConfigured,
    isPushConfigured,
    getVapidKey,
    getClientConfig,
    verifyIdToken,
    syncIncident,
    syncStore,
    syncCamera,
    deleteCamera,
    sendPushToStore,
    getStatus
  };
}
