import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ingestIncidentDetection, pruneExpiredEvidence } from './incidentService.js';
import { createYoloBridge } from './yoloBridge.js';
import { decodeImageBase64 } from '../routes/cameras.js';
import { HttpError } from '../utils/http.js';
import { captureCameraClip, detectFfmpeg, fetchCameraSnapshot } from '../utils/stream.js';

const DEFAULT_COOLDOWN_MS = 15000;
const DEFAULT_INTERVAL_MS = 2500;

export function computeFrameChangeScore(prevBuf, currBuf) {
  if (!prevBuf || !currBuf || !prevBuf.length || !currBuf.length) return 0;
  if (Buffer.compare(prevBuf, currBuf) === 0) return 0;

  const minLen = Math.min(prevBuf.length, currBuf.length);
  const maxLen = Math.max(prevBuf.length, currBuf.length);
  const sizeDelta = (maxLen - minLen) / maxLen;

  const startOffset = Math.min(256, Math.floor(minLen * 0.1));
  const span = Math.max(1, minLen - startOffset);
  const samples = Math.min(256, span);
  let totalDiff = 0;

  for (let i = 0; i < samples; i++) {
    const idx = startOffset + Math.floor((i * span) / samples);
    totalDiff += Math.abs(prevBuf[idx] - currBuf[idx]) / 255;
  }

  const byteScore = totalDiff / samples;
  // Combine payload byte divergence and compressed size delta into 0..1 confidence
  const combined = Math.min(1, byteScore * 2.2 + sizeDelta * 1.4);
  return Number(combined.toFixed(3));
}

export function createAiWorker(ctx) {
  const storeStates = new Map();
  const yoloBridge = createYoloBridge(ctx.config);

  function getOrCreateState(storeId) {
    let state = storeStates.get(storeId);
    if (!state) {
      state = {
        running: false,
        mode: 'motion',
        intervalMs: DEFAULT_INTERVAL_MS,
        cooldownMs: DEFAULT_COOLDOWN_MS,
        timer: null,
        cycling: false,
        cyclePromise: null,
        startedAt: null,
        lastRunAt: null,
        lastError: '',
        framesAnalyzed: 0,
        alertsCreated: 0,
        prevFrames: new Map(),
        lastWebcamSeenAt: new Map(),
        lastAlertAt: new Map(),
        logs: []
      };
      storeStates.set(storeId, state);
    }
    return state;
  }

  function pushLog(state, cameraName, message) {
    state.logs.unshift({
      at: new Date().toISOString(),
      cameraName,
      message
    });
    if (state.logs.length > 20) state.logs.length = 20;
  }

  function getStoreOrThrow(storeId) {
    const store = ctx.db.prepare('SELECT * FROM stores WHERE id = ?').get(storeId);
    if (!store) throw new HttpError(404, 'Store not found.');
    return store;
  }

  async function evaluateFrame(store, state, cam, buffer, contentType, options = {}) {
    state.framesAnalyzed += 1;
    const useYolo = options.useYolo ?? (state.mode === 'yolo');
    let score = 0;
    let activityLabel = String(options.activityLabel || 'Unusual motion / shelf interaction').trim();
    let evidenceBuffer = buffer;
    let evidenceContentType = contentType;
    let detections = [];

    if (useYolo) {
      const yoloOut = await yoloBridge.analyze(buffer, contentType, {
        cameraId: cam.id,
        confMin: 0.35,
        alertOnPerson: options.alertOnPerson ?? false
      });
      detections = Array.isArray(yoloOut.detections) ? yoloOut.detections : [];
      score = Number(yoloOut.confidenceScore || 0);
      activityLabel = yoloOut.activityLabel || 'YOLO AI detection';
      if (yoloOut.annotatedBase64) {
        const decoded = decodeImageBase64(yoloOut.annotatedBase64);
        evidenceBuffer = decoded.buffer;
        evidenceContentType = decoded.contentType;
      }
      if (!detections.length || score <= 0) {
        return {
          created: false,
          score,
          mode: 'yolo',
          activityLabel,
          detections,
          reason: activityLabel || 'No person or monitored retail object detected.'
        };
      }
    } else {
      const prev = state.prevFrames.get(cam.id);
      const computedScore = computeFrameChangeScore(prev, buffer);
      state.prevFrames.set(cam.id, buffer);
      score = options.confidenceScore !== undefined
        ? Math.max(0, Math.min(1, Number(options.confidenceScore)))
        : computedScore;
    }

    const nowMs = Date.now();
    const lastAlert = state.lastAlertAt.get(cam.id) || 0;
    if (!options.force && nowMs - lastAlert < state.cooldownMs) {
      return {
        created: false,
        score,
        mode: useYolo ? 'yolo' : 'motion',
        activityLabel,
        detections,
        reason: 'Cooldown active for this camera.'
      };
    }

    const result = ingestIncidentDetection(ctx, store, {
      cameraId: cam.id,
      activityLabel,
      confidenceScore: score,
      snapshotBuffer: evidenceBuffer,
      snapshotContentType: evidenceContentType
    });

    if (result.created) {
      state.alertsCreated += 1;
      state.lastAlertAt.set(cam.id, nowMs);
      pushLog(state, cam.name, `${useYolo ? 'YOLO' : 'Motion'} alert (${Math.round(score * 100)}%): ${activityLabel}`);
      if (detectFfmpeg() && cam.protocol !== 'WEBCAM') {
        const clipFilename = `clip_${crypto.randomUUID()}.mp4`;
        const clipPath = path.join(ctx.config.evidenceDir, clipFilename);
        captureCameraClip(ctx, cam, clipPath, 4).then((ok) => {
          if (ok) {
            try {
              ctx.db.prepare('UPDATE incidents SET clip_filename = ? WHERE id = ?')
                .run(clipFilename, result.incident.id);
            } catch {
              // Ignore if db closed
            }
          } else if (fs.existsSync(clipPath)) {
            fs.unlinkSync(clipPath);
          }
        }).catch(() => {});
      }
    }
    return { ...result, score, activityLabel, mode: useYolo ? 'yolo' : 'motion', detections };
  }

  async function runStoreCycle(storeId) {
    const state = getOrCreateState(storeId);
    if (state.cyclePromise) return state.cyclePromise;

    state.cyclePromise = (async () => {
      state.cycling = true;
      state.lastRunAt = new Date().toISOString();

      try {
        const store = ctx.db.prepare('SELECT * FROM stores WHERE id = ?').get(storeId);
        if (!store) {
          stopStore(storeId);
          return;
        }

        const settings = ctx.db.prepare('SELECT * FROM camera_settings WHERE store_id = ?').get(storeId);
        if (!state.lastPruneAt || Date.now() - state.lastPruneAt > 3600000) {
          state.lastPruneAt = Date.now();
          pruneExpiredEvidence(ctx, storeId, settings?.storage_retention_days ?? 30);
        }
        if (settings && !settings.detection_enabled) {
          return;
        }

        const cameras = ctx.db.prepare('SELECT * FROM cameras WHERE store_id = ?').all(storeId);
        const ffmpegReady = Boolean(detectFfmpeg());

        for (const cam of cameras) {
          try {
            if (cam.protocol === 'WEBCAM') {
              const cached = ctx.liveFrames.get(cam.id);
              if (!cached || Date.now() - cached.updatedAt > 15000) continue;
              if (state.lastWebcamSeenAt.get(cam.id) === cached.updatedAt) continue;
              state.lastWebcamSeenAt.set(cam.id, cached.updatedAt);
              await evaluateFrame(store, state, cam, cached.buffer, cached.contentType);
              continue;
            }

            if (cam.protocol === 'RTSP' && !ffmpegReady) {
              continue;
            }

            const { buffer, contentType } = await fetchCameraSnapshot(ctx, cam, 2500);
            await evaluateFrame(store, state, cam, buffer, contentType);
          } catch (err) {
            state.lastError = `${cam.name}: ${err.message}`;
          }
        }
      } finally {
        state.cycling = false;
        state.cyclePromise = null;
      }
    })();

    return state.cyclePromise;
  }

  function setMode(storeId, mode) {
    getStoreOrThrow(storeId);
    const normalized = String(mode || '').toLowerCase();
    if (!['motion', 'yolo'].includes(normalized)) {
      throw new HttpError(400, 'Worker mode must be "motion" or "yolo".');
    }
    if (normalized === 'yolo' && !yoloBridge.isAvailable()) {
      throw new HttpError(
        503,
        'Python YOLO environment (ai-worker/.venv + ultralytics) is not available on this host.'
      );
    }
    const state = getOrCreateState(storeId);
    state.mode = normalized;
    pushLog(state, 'AI Worker', `Detection mode switched to ${normalized.toUpperCase()}.`);
    return getStatus(storeId);
  }

  function startStore(storeId, { intervalMs, cooldownMs, mode } = {}) {
    getStoreOrThrow(storeId);
    const state = getOrCreateState(storeId);
    if (mode) setMode(storeId, mode);
    if (intervalMs) state.intervalMs = Math.max(500, Number(intervalMs));
    if (cooldownMs !== undefined) state.cooldownMs = Math.max(0, Number(cooldownMs));

    if (!state.running) {
      state.running = true;
      state.startedAt = new Date().toISOString();
      state.lastError = '';
      pushLog(state, 'AI Worker', 'Background camera monitoring started.');
      state.timer = setInterval(() => {
        runStoreCycle(storeId).catch((err) => {
          state.lastError = err.message;
        });
      }, state.intervalMs);
      state.timer.unref?.();
      runStoreCycle(storeId).catch((err) => {
        state.lastError = err.message;
      });
    }
    return getStatus(storeId);
  }

  function stopStore(storeId) {
    const state = getOrCreateState(storeId);
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
    if (state.running) {
      state.running = false;
      pushLog(state, 'AI Worker', 'Background camera monitoring stopped.');
    }
    return getStatus(storeId);
  }

  async function analyzeFrame(storeId, payload) {
    const store = getStoreOrThrow(storeId);
    const state = getOrCreateState(storeId);
    const cameraId = String(payload.cameraId || '').trim();
    if (!cameraId) {
      throw new HttpError(400, 'cameraId is required.');
    }
    const cam = ctx.db.prepare('SELECT * FROM cameras WHERE id = ? AND store_id = ?')
      .get(cameraId, storeId);
    if (!cam) {
      throw new HttpError(404, 'Camera not found in this store.');
    }

    const { buffer, contentType } = decodeImageBase64(payload.snapshotBase64);
    ctx.liveFrames.set(cam.id, { buffer, contentType, updatedAt: Date.now() });

    const score = payload.motionScore !== undefined
      ? Number(payload.motionScore)
      : undefined;
    if (score !== undefined && (Number.isNaN(score) || score < 0 || score > 1)) {
      throw new HttpError(400, 'motionScore must be between 0 and 1.');
    }

    return evaluateFrame(store, state, cam, buffer, contentType, {
      confidenceScore: score,
      activityLabel: payload.activityLabel || 'Motion activity detected',
      force: Boolean(payload.force),
      useYolo: payload.useYolo !== undefined ? Boolean(payload.useYolo) : undefined
    });
  }

  async function testUploadedVideo(storeId, { buffer, filename = 'test-clip.mp4', createIncident = true } = {}) {
    const store = getStoreOrThrow(storeId);
    const state = getOrCreateState(storeId);
    if (!yoloBridge.isAvailable()) {
      throw new HttpError(503, 'Python YOLOv8 / Pose-LSTM environment is not available on this host.');
    }

    const settings = ctx.db.prepare('SELECT * FROM camera_settings WHERE store_id = ?').get(storeId);
    const threshold = settings ? settings.confidence_threshold : 0.7;

    const ext = ['.mp4', '.avi', '.mov', '.mkv', '.webm'].includes(path.extname(filename).toLowerCase())
      ? path.extname(filename).toLowerCase()
      : '.mp4';
    const tempPath = path.join(os.tmpdir(), `sg_test_${crypto.randomUUID()}${ext}`);
    fs.writeFileSync(tempPath, buffer);

    try {
      const res = await yoloBridge.testVideo(tempPath, { threshold, frameStep: 4 });
      state.framesAnalyzed += Number(res.framesAnalyzed || 0);

      let incident = null;
      if (res.alertTriggered && createIncident) {
        const ingested = ingestIncidentDetection(ctx, store, {
          cameraName: `Test Upload (${path.basename(filename)})`,
          cameraLocation: 'Video Test Case',
          activityLabel: res.activityLabel || 'Possible bag concealment',
          confidenceScore: res.confidenceScore,
          snapshotBase64: res.annotatedBase64
        });
        if (ingested.created) {
          incident = ingested.incident;
          state.alertsCreated += 1;
          pushLog(state, 'Video Test', `BUZZED (${Math.round(res.confidenceScore * 100)}%): ${res.activityLabel}`);
        }
      } else {
        pushLog(state, 'Video Test', `QUIET (${res.predictedClass} ${Math.round((res.confidenceScore || 0) * 100)}%)`);
      }

      return {
        alertTriggered: Boolean(res.alertTriggered),
        predictedClass: res.predictedClass,
        activityLabel: res.activityLabel,
        confidenceScore: res.confidenceScore,
        threshold,
        framesAnalyzed: res.framesAnalyzed,
        behaviorModelLoaded: Boolean(res.behaviorModelLoaded),
        previewSnapshotBase64: res.annotatedBase64 || null,
        incident,
        message: res.alertTriggered
          ? `ALERT TRIGGERED (${Math.round(res.confidenceScore * 100)}%): ${res.activityLabel}`
          : `No alert triggered — classified as ${res.activityLabel} (${Math.round((res.confidenceScore || 0) * 100)}%).`
      };
    } finally {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // Ignore cleanup failure
      }
    }
  }

  function getStatus(storeId) {
    const state = getOrCreateState(storeId);
    return {
      running: state.running,
      mode: state.mode,
      yoloAvailable: yoloBridge.isAvailable(),
      yoloReady: yoloBridge.isReady(),
      ffmpegAvailable: Boolean(detectFfmpeg()),
      intervalMs: state.intervalMs,
      framesAnalyzed: state.framesAnalyzed,
      alertsCreated: state.alertsCreated,
      startedAt: state.startedAt,
      lastRunAt: state.lastRunAt,
      lastError: state.lastError,
      recentLogs: state.logs
    };
  }

  function stopAll() {
    for (const storeId of storeStates.keys()) {
      stopStore(storeId);
    }
    yoloBridge.stop();
  }

  return {
    setMode,
    startStore,
    stopStore,
    analyzeFrame,
    testUploadedVideo,
    getStatus,
    runStoreCycle,
    stopAll
  };
}
