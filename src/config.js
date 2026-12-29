import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');

function loadEnvFile() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvFile();

export function createConfig(overrides = {}) {
  const dataDir = overrides.dataDir || process.env.STOREGUARD_DATA_DIR || path.join(ROOT_DIR, 'data');
  const evidenceDir = path.join(dataDir, 'evidence');
  fs.mkdirSync(evidenceDir, { recursive: true });

  const secretPath = path.join(dataDir, '.secret');
  let encryptionKeyHex = overrides.encryptionKey || process.env.STOREGUARD_ENCRYPTION_KEY || '';
  if (!encryptionKeyHex) {
    if (fs.existsSync(secretPath)) {
      encryptionKeyHex = fs.readFileSync(secretPath, 'utf8').trim();
    } else {
      encryptionKeyHex = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(secretPath, encryptionKeyHex, { mode: 0o600 });
    }
  }

  const encryptionKey = Buffer.from(
    crypto.createHash('sha256').update(encryptionKeyHex).digest()
  );

  const port = Number(overrides.port ?? process.env.PORT ?? 3000);
  const host = overrides.host || process.env.HOST || '127.0.0.1';

  return {
    port,
    host,
    appBaseUrl: overrides.appBaseUrl || process.env.APP_BASE_URL || `http://${host}:${port}`,
    rootDir: ROOT_DIR,
    publicDir: path.join(ROOT_DIR, 'public'),
    dataDir,
    evidenceDir,
    dbPath: overrides.dbPath || path.join(dataDir, 'storeguard.db'),
    encryptionKey,
    pipelineKey: overrides.pipelineKey ?? process.env.STOREGUARD_PIPELINE_KEY ?? '',
    yoloAnalyzerOverride: overrides.yoloAnalyzer || null,
    yoloVideoTesterOverride: overrides.yoloVideoTester || null,
    trustProxy: (overrides.trustProxy ?? process.env.TRUST_PROXY) === true ||
      (overrides.trustProxy ?? process.env.TRUST_PROXY) === 'true',
    authRateLimitMax: Number(overrides.authRateLimitMax ?? process.env.AUTH_RATE_LIMIT_MAX ?? 60),
    loginLockoutMax: Number(overrides.loginLockoutMax ?? process.env.LOGIN_LOCKOUT_MAX ?? 8),
    sessionTtlMs: Number(process.env.SESSION_TTL_DAYS || 7) * 24 * 60 * 60 * 1000,
    cookieSecure: process.env.COOKIE_SECURE === 'true',
    firebase: {
      apiKey: overrides.firebase?.apiKey ?? process.env.FIREBASE_API_KEY ?? '',
      authDomain: overrides.firebase?.authDomain ?? process.env.FIREBASE_AUTH_DOMAIN ?? '',
      projectId: overrides.firebase?.projectId ?? process.env.FIREBASE_PROJECT_ID ?? '',
      storageBucket: overrides.firebase?.storageBucket ?? process.env.FIREBASE_STORAGE_BUCKET ?? '',
      messagingSenderId: overrides.firebase?.messagingSenderId ?? process.env.FIREBASE_MESSAGING_SENDER_ID ?? '',
      appId: overrides.firebase?.appId ?? process.env.FIREBASE_APP_ID ?? '',
      vapidKey: overrides.firebase?.vapidKey ?? process.env.FIREBASE_VAPID_KEY ?? '',
      serviceAccountPath: overrides.firebase?.serviceAccountPath ?? process.env.FIREBASE_SERVICE_ACCOUNT_PATH ?? '',
      serviceAccountJson: overrides.firebase?.serviceAccountJson ?? process.env.FIREBASE_SERVICE_ACCOUNT_JSON ?? '',
      clientEmail: overrides.firebase?.clientEmail ?? process.env.FIREBASE_CLIENT_EMAIL ?? '',
      privateKey: overrides.firebase?.privateKey ?? process.env.FIREBASE_PRIVATE_KEY ?? '',
      syncFirestore: (overrides.firebase?.syncFirestore ?? process.env.FIREBASE_SYNC_FIRESTORE) === true ||
        (overrides.firebase?.syncFirestore ?? process.env.FIREBASE_SYNC_FIRESTORE) === 'true',
      verifierOverride: overrides.firebaseVerifier || null,
      pushOverride: overrides.firebasePushOverride || null
    },
    onvifDiscoverOverride: overrides.onvifDiscoverOverride || null,
    onvifPtzOverride: overrides.onvifPtzOverride || null,
    smtp: {
      host: overrides.smtp?.host ?? process.env.SMTP_HOST ?? '',
      port: Number(overrides.smtp?.port ?? process.env.SMTP_PORT ?? 587),
      secure: (overrides.smtp?.secure ?? process.env.SMTP_SECURE) === true ||
        (overrides.smtp?.secure ?? process.env.SMTP_SECURE) === 'true',
      user: overrides.smtp?.user ?? process.env.SMTP_USER ?? '',
      pass: overrides.smtp?.pass ?? process.env.SMTP_PASS ?? '',
      from: overrides.smtp?.from ?? process.env.SMTP_FROM ?? process.env.SMTP_USER ?? '',
      alertEmails: (overrides.smtp?.alertEmails ?? process.env.SMTP_ALERT_EMAILS) === true ||
        (overrides.smtp?.alertEmails ?? process.env.SMTP_ALERT_EMAILS) === 'true',
      transportOverride: overrides.mailerTransport || null
    },
    twilio: {
      accountSid: overrides.twilio?.accountSid ?? process.env.TWILIO_ACCOUNT_SID ?? '',
      authToken: overrides.twilio?.authToken ?? process.env.TWILIO_AUTH_TOKEN ?? '',
      fromNumber: overrides.twilio?.fromNumber ?? process.env.TWILIO_FROM_NUMBER ?? '',
      transportOverride: overrides.smsTransport || null
    }
  };
}
