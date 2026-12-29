import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from '../utils/http.js';

export function resolveYoloPaths(rootDir) {
  const workerDir = path.join(rootDir, 'ai-worker');
  const scriptPath = path.join(workerDir, 'yolo_worker.py');
  const pyWin = path.join(workerDir, '.venv', 'Scripts', 'python.exe');
  const pyUnix = path.join(workerDir, '.venv', 'bin', 'python');
  const pythonPath = fs.existsSync(pyWin) ? pyWin : fs.existsSync(pyUnix) ? pyUnix : '';
  return { pythonPath, scriptPath };
}

export function createYoloBridge(config) {
  let cachedAvailable = false;
  let proc = null;
  let readyPromise = null;
  let bufferText = '';
  const pending = new Map();

  function yoloEnv() {
    return {
      ...process.env,
      YOLO_CONFIG_DIR: path.join(config.rootDir, 'ai-worker', '.ultralytics'),
      YOLO_VERBOSE: 'False'
    };
  }

  function isAvailable() {
    if (config.yoloAnalyzerOverride) return true;
    if (cachedAvailable) return true;
    const { pythonPath, scriptPath } = resolveYoloPaths(config.rootDir);
    if (!pythonPath || !fs.existsSync(scriptPath)) return false;
    try {
      const res = spawnSync(pythonPath, ['-c', 'import ultralytics'], {
        timeout: 10000,
        stdio: 'ignore',
        env: yoloEnv()
      });
      if (res.status === 0) {
        cachedAvailable = true;
        return true;
      }
    } catch {
      // Not installed
    }
    return false;
  }

  function rejectAll(err) {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    pending.clear();
  }

  function ensureStarted() {
    if (readyPromise) return readyPromise;
    const { pythonPath, scriptPath } = resolveYoloPaths(config.rootDir);
    if (!pythonPath || !fs.existsSync(scriptPath)) {
      return Promise.reject(new HttpError(503, 'Python YOLO worker environment not found.'));
    }

    readyPromise = new Promise((resolve, reject) => {
      let settled = false;
      proc = spawn(pythonPath, [scriptPath, '--bridge'], {
        cwd: path.join(config.rootDir, 'ai-worker'),
        env: yoloEnv(),
        stdio: ['pipe', 'pipe', 'pipe']
      });

      const startupTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          stop();
          reject(new HttpError(504, 'Timed out starting Python YOLO worker.'));
        }
      }, 45000);

      let stderrTail = '';
      proc.stderr.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk.toString()).slice(-400);
      });

      proc.stdout.on('data', (chunk) => {
        bufferText += chunk.toString();
        let nlIdx;
        while ((nlIdx = bufferText.indexOf('\n')) !== -1) {
          const line = bufferText.slice(0, nlIdx).trim();
          bufferText = bufferText.slice(nlIdx + 1);
          if (!line) continue;
          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (!settled && msg.ready) {
            settled = true;
            clearTimeout(startupTimer);
            resolve();
            continue;
          }
          if (msg.id && pending.has(msg.id)) {
            const entry = pending.get(msg.id);
            pending.delete(msg.id);
            clearTimeout(entry.timer);
            if (msg.ok) {
              entry.resolve(msg);
            } else {
              entry.reject(new HttpError(500, msg.error || 'YOLO analysis failed.'));
            }
          }
        }
      });

      proc.on('error', (err) => {
        clearTimeout(startupTimer);
        if (!settled) {
          settled = true;
          reject(new HttpError(503, `Failed to start YOLO worker: ${err.message}`));
        }
        rejectAll(new HttpError(503, `YOLO worker error: ${err.message}`));
        stop();
      });

      proc.on('close', (code) => {
        clearTimeout(startupTimer);
        if (!settled) {
          settled = true;
          reject(new HttpError(503, `YOLO worker exited (${code}): ${stderrTail}`));
        }
        rejectAll(new HttpError(503, `YOLO worker exited (${code}).`));
        proc = null;
        readyPromise = null;
      });
    });

    return readyPromise;
  }

  async function analyze(buffer, contentType = 'image/jpeg', options = {}) {
    if (config.yoloAnalyzerOverride) {
      return config.yoloAnalyzerOverride(buffer, contentType, options);
    }
    await ensureStarted();
    if (!proc || !proc.stdin.writable) {
      throw new HttpError(503, 'YOLO worker stdin is not available.');
    }

    const id = crypto.randomUUID();
    const imageBase64 = `data:${contentType || 'image/jpeg'};base64,${buffer.toString('base64')}`;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new HttpError(504, 'YOLO inference timed out.'));
      }, 15000);

      pending.set(id, { resolve, reject, timer });
      proc.stdin.write(
        JSON.stringify({
          id,
          cameraId: options.cameraId || 'bridge',
          imageBase64,
          confMin: options.confMin ?? 0.35,
          alertOnPerson: options.alertOnPerson ?? false
        }) + '\n'
      );
    });
  }

  async function testVideo(videoPath, options = {}) {
    if (config.yoloVideoTesterOverride) {
      return config.yoloVideoTesterOverride(videoPath, options);
    }
    await ensureStarted();
    if (!proc || !proc.stdin.writable) {
      throw new HttpError(503, 'YOLO worker stdin is not available.');
    }
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new HttpError(504, 'Video analysis timed out. Try a shorter clip under 30 seconds.'));
      }, 90000);

      pending.set(id, { resolve, reject, timer });
      proc.stdin.write(
        JSON.stringify({
          id,
          action: 'test_video',
          videoPath: path.resolve(videoPath),
          threshold: options.threshold ?? 0.70,
          frameStep: options.frameStep ?? 4
        }) + '\n'
      );
    });
  }

  function stop() {
    readyPromise = null;
    bufferText = '';
    if (proc) {
      try {
        proc.kill();
      } catch {
        // Ignore
      }
      proc = null;
    }
  }

  return {
    isAvailable,
    isReady: () => Boolean(proc && readyPromise),
    analyze,
    testVideo,
    stop
  };
}
