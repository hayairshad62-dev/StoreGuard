import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';

export function initDatabase(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS stores (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      owner_id TEXT NOT NULL,
      pipeline_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('owner', 'staff')),
      store_id TEXT NOT NULL,
      email_verified INTEGER NOT NULL DEFAULT 0,
      phone_verified INTEGER NOT NULL DEFAULT 0,
      two_step_enabled INTEGER NOT NULL DEFAULT 0,
      theme TEXT NOT NULL DEFAULT 'light' CHECK(theme IN ('light', 'dark')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL,
      user_agent TEXT NOT NULL DEFAULT '',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS two_step_challenges (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS password_resets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS email_verifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS phone_verifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      phone TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS fcm_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      store_id TEXT NOT NULL,
      token TEXT NOT NULL UNIQUE,
      user_agent TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS staff_invitations (
      id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL,
      email TEXT NOT NULL,
      invited_by_user_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('Pending', 'Active')),
      user_id TEXT,
      created_at TEXT NOT NULL,
      accepted_at TEXT,
      UNIQUE(store_id, email),
      FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE,
      FOREIGN KEY (invited_by_user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS cameras (
      id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL,
      name TEXT NOT NULL,
      location TEXT NOT NULL,
      ip_address TEXT NOT NULL,
      port INTEGER NOT NULL,
      username TEXT NOT NULL,
      encrypted_password TEXT NOT NULL,
      protocol TEXT NOT NULL CHECK(protocol IN ('RTSP', 'HTTP', 'HTTPS', 'WEBCAM')),
      stream_path TEXT NOT NULL DEFAULT '/',
      status TEXT NOT NULL CHECK(status IN ('configured', 'connected', 'disconnected')),
      last_checked_at TEXT,
      last_check_message TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS camera_settings (
      store_id TEXT PRIMARY KEY,
      detection_enabled INTEGER NOT NULL DEFAULT 1,
      video_quality TEXT NOT NULL DEFAULT 'Auto' CHECK(video_quality IN ('Auto', 'High', 'Medium', 'Low')),
      confidence_threshold REAL NOT NULL DEFAULT 0.70,
      storage_retention_days INTEGER NOT NULL DEFAULT 30,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notification_settings (
      user_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 1,
      vibration INTEGER NOT NULL DEFAULT 1,
      flashing INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS incidents (
      id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL,
      camera_id TEXT,
      camera_name TEXT NOT NULL,
      camera_location TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      activity_label TEXT NOT NULL,
      confidence_score REAL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'reviewed')),
      is_sample INTEGER NOT NULL DEFAULT 0,
      snapshot_filename TEXT,
      clip_filename TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE,
      FOREIGN KEY (camera_id) REFERENCES cameras(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY,
      incident_id TEXT NOT NULL,
      store_id TEXT NOT NULL,
      reviewer_user_id TEXT,
      reviewer_name TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending', 'reviewed')),
      notes TEXT NOT NULL DEFAULT '',
      reviewed_at TEXT NOT NULL,
      FOREIGN KEY (incident_id) REFERENCES incidents(id) ON DELETE CASCADE,
      FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE,
      FOREIGN KEY (reviewer_user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      store_id TEXT NOT NULL,
      incident_id TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE,
      FOREIGN KEY (incident_id) REFERENCES incidents(id) ON DELETE CASCADE
    );
  `);

  migrateCamerasTable(db);
  migrateUsersTable(db);

  return db;
}

function migrateUsersTable(db) {
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('firebase_uid')) {
    db.exec('ALTER TABLE users ADD COLUMN firebase_uid TEXT;');
  }
}

function migrateCamerasTable(db) {
  const schemaRow = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cameras'"
  ).get();
  if (!schemaRow?.sql) return;

  const hasWebcam = schemaRow.sql.includes("'WEBCAM'");
  const cols = db.prepare('PRAGMA table_info(cameras)').all().map((c) => c.name);
  const hasStreamPath = cols.includes('stream_path');
  if (hasWebcam && hasStreamPath) return;

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN;');
  try {
    db.exec(`
      CREATE TABLE cameras_migrated (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL,
        name TEXT NOT NULL,
        location TEXT NOT NULL,
        ip_address TEXT NOT NULL,
        port INTEGER NOT NULL,
        username TEXT NOT NULL,
        encrypted_password TEXT NOT NULL,
        protocol TEXT NOT NULL CHECK(protocol IN ('RTSP', 'HTTP', 'HTTPS', 'WEBCAM')),
        stream_path TEXT NOT NULL DEFAULT '/',
        status TEXT NOT NULL CHECK(status IN ('configured', 'connected', 'disconnected')),
        last_checked_at TEXT,
        last_check_message TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE
      );
    `);
    const selectStreamPath = hasStreamPath ? "COALESCE(stream_path, '/')" : "'/'";
    db.exec(`
      INSERT INTO cameras_migrated (
        id, store_id, name, location, ip_address, port, username,
        encrypted_password, protocol, stream_path, status,
        last_checked_at, last_check_message, created_at, updated_at
      )
      SELECT
        id, store_id, name, location, ip_address, port, username,
        encrypted_password, protocol, ${selectStreamPath}, status,
        last_checked_at, last_check_message, created_at, updated_at
      FROM cameras;
    `);
    db.exec('DROP TABLE cameras;');
    db.exec('ALTER TABLE cameras_migrated RENAME TO cameras;');
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

export function createSampleIncidentForStore(db, storeId) {
  const now = new Date().toISOString();
  const id = `inc_sample_${crypto.randomUUID().slice(0, 8)}`;
  db.prepare(`
    INSERT INTO incidents (
      id, store_id, camera_id, camera_name, camera_location,
      occurred_at, activity_label, confidence_score, status, is_sample,
      snapshot_filename, clip_filename, created_at
    ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, 'pending', 1, NULL, NULL, ?)
  `).run(
    id,
    storeId,
    'Camera 02',
    'Snacks aisle',
    now,
    'Possible packaging interaction',
    0.78,
    now
  );
  return id;
}
