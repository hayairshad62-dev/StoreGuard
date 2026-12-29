import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { decryptSecret } from './crypto.js';
import { HttpError } from './http.js';

let cachedFfmpeg = null;

function findWindowsFfmpegCandidates() {
  if (process.platform !== 'win32') return [];
  const candidates = [];
  const localApp = process.env.LOCALAPPDATA || '';
  if (localApp) {
    const wingetRoot = path.join(localApp, 'Microsoft', 'WinGet', 'Packages');
    try {
      for (const entry of fs.readdirSync(wingetRoot)) {
        if (!entry.toLowerCase().startsWith('gyan.ffmpeg')) continue;
        const pkgDir = path.join(wingetRoot, entry);
        for (const sub of fs.readdirSync(pkgDir)) {
          const bin = path.join(pkgDir, sub, 'bin', 'ffmpeg.exe');
          if (fs.existsSync(bin)) candidates.push(bin);
        }
      }
    } catch {
      // Ignore missing WinGet directory
    }
  }
  candidates.push('C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe');
  return candidates;
}

export function detectFfmpeg() {
  if (cachedFfmpeg !== null) return cachedFfmpeg;
  const candidates = [process.env.FFMPEG_PATH || 'ffmpeg', ...findWindowsFfmpegCandidates()];
  for (const bin of candidates) {
    if (!bin) continue;
    try {
      const res = spawnSync(bin, ['-version'], { timeout: 2000, stdio: 'ignore' });
      if (res.status === 0) {
        cachedFfmpeg = bin;
        return cachedFfmpeg;
      }
    } catch {
      // Try next candidate
    }
  }
  cachedFfmpeg = '';
  return cachedFfmpeg;
}

export function captureCameraClip(ctx, cam, outputPath, durationSec = 4, timeoutMs = 12000) {
  const ffmpegBin = detectFfmpeg();
  if (!ffmpegBin || cam.protocol === 'WEBCAM') {
    return Promise.resolve(false);
  }
  const { cleanUrl, authUrl, basicAuth } = buildCameraConnectionInfo(cam, ctx.config.encryptionKey);
  const args = [];
  if (cam.protocol === 'RTSP') {
    args.push('-rtsp_transport', 'tcp', '-i', authUrl);
  } else {
    args.push('-headers', `Authorization: ${basicAuth}\r\n`, '-i', cleanUrl);
  }
  args.push(
    '-t', String(durationSec),
    '-map', '0:v:0',
    '-map', '0:a?',
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '96k',
    '-movflags', '+faststart',
    '-y',
    outputPath
  );

  return new Promise((resolve) => {
    const proc = spawn(ffmpegBin, args, { stdio: ['ignore', 'ignore', 'ignore'] });
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      resolve(false);
    }, timeoutMs);
    proc.on('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 && fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0);
    });
  });
}

export function normalizeStreamPath(rawPath = '/') {
  const trimmed = String(rawPath || '').trim();
  if (!trimmed) return '/';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

export function buildCameraConnectionInfo(cam, encryptionKey) {
  const password = decryptSecret(cam.encrypted_password, encryptionKey);
  const streamPath = normalizeStreamPath(cam.stream_path || '/');
  const scheme = cam.protocol === 'HTTPS' ? 'https' : cam.protocol === 'HTTP' ? 'http' : 'rtsp';
  const cleanUrl = `${scheme}://${cam.ip_address}:${cam.port}${streamPath}`;
  const authUrl = `${scheme}://${encodeURIComponent(cam.username)}:${encodeURIComponent(password)}@${cam.ip_address}:${cam.port}${streamPath}`;
  const basicAuth = 'Basic ' + Buffer.from(`${cam.username}:${password}`).toString('base64');
  return { cleanUrl, authUrl, basicAuth, streamPath };
}

/**
 * Extract the first complete JPEG image (FFD8..FFD9) from a buffer.
 */
export function extractFirstJpegFromBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  const start = buf.indexOf(Buffer.from([0xff, 0xd8]));
  if (start === -1) return null;
  const end = buf.indexOf(Buffer.from([0xff, 0xd9]), start + 2);
  if (end === -1) return null;
  return buf.subarray(start, end + 2);
}

async function fetchHttpSnapshot(cam, encryptionKey, timeoutMs = 4000) {
  const { cleanUrl, basicAuth } = buildCameraConnectionInfo(cam, encryptionKey);
  let res;
  try {
    res = await fetch(cleanUrl, {
      headers: {
        Authorization: basicAuth,
        Accept: 'image/*, multipart/x-mixed-replace'
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    throw new HttpError(502, `Unable to fetch camera stream from ${cam.ip_address}:${cam.port} (${err.message})`);
  }

  if (!res.ok) {
    throw new HttpError(502, `Camera returned HTTP ${res.status} at ${cam.stream_path || '/'}`);
  }

  const contentType = (res.headers.get('content-type') || 'image/jpeg').toLowerCase();
  if (contentType.startsWith('image/')) {
    const arr = new Uint8Array(await res.arrayBuffer());
    if (!arr.length) throw new HttpError(502, 'Camera returned an empty snapshot.');
    return { buffer: Buffer.from(arr), contentType: contentType.split(';')[0] };
  }

  if (contentType.includes('multipart/x-mixed-replace') && res.body) {
    const reader = res.body.getReader();
    let collected = Buffer.alloc(0);
    try {
      while (collected.length < 2 * 1024 * 1024) {
        const { done, value } = await reader.read();
        if (done) break;
        collected = Buffer.concat([collected, Buffer.from(value)]);
        const jpeg = extractFirstJpegFromBuffer(collected);
        if (jpeg) {
          return { buffer: jpeg, contentType: 'image/jpeg' };
        }
      }
    } finally {
      reader.cancel().catch(() => {});
    }
    throw new HttpError(502, 'MJPEG stream did not yield a complete JPEG frame.');
  }

  throw new HttpError(502, `Unsupported camera stream content-type: ${contentType}`);
}

function captureRtspSnapshot(cam, encryptionKey, timeoutMs = 5000) {
  const ffmpegBin = detectFfmpeg();
  if (!ffmpegBin) {
    return Promise.reject(new HttpError(
      503,
      'RTSP live frame decoding requires ffmpeg on the host. Use an HTTP/MJPEG camera, Device Webcam, or install ffmpeg.'
    ));
  }
  const { authUrl } = buildCameraConnectionInfo(cam, encryptionKey);
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBin, [
      '-rtsp_transport', 'tcp',
      '-y',
      '-i', authUrl,
      '-frames:v', '1',
      '-f', 'image2',
      '-vcodec', 'mjpeg',
      'pipe:1'
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    const chunks = [];
    let stderr = '';
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new HttpError(504, `Timed out capturing RTSP frame from ${cam.ip_address}:${cam.port}.`));
    }, timeoutMs);

    proc.stdout.on('data', (c) => chunks.push(c));
    proc.stderr.on('data', (c) => { stderr += c.toString(); });
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(new HttpError(502, `Failed to start ffmpeg: ${err.message}`));
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      if (code === 0 && buf.length > 0) {
        resolve({ buffer: buf, contentType: 'image/jpeg' });
      } else {
        reject(new HttpError(502, `RTSP snapshot failed (${stderr.slice(-180).trim() || `exit ${code}`})`));
      }
    });
  });
}

export async function fetchCameraSnapshot(ctx, cam, timeoutMs = 4000) {
  if (cam.protocol === 'WEBCAM') {
    const cached = ctx.liveFrames?.get(cam.id);
    if (!cached) {
      throw new HttpError(404, 'No webcam frame available yet. Open Live view to start streaming.');
    }
    return { buffer: cached.buffer, contentType: cached.contentType || 'image/jpeg' };
  }
  if (cam.protocol === 'HTTP' || cam.protocol === 'HTTPS') {
    return fetchHttpSnapshot(cam, ctx.config.encryptionKey, timeoutMs);
  }
  if (cam.protocol === 'RTSP') {
    return captureRtspSnapshot(cam, ctx.config.encryptionKey, timeoutMs);
  }
  throw new HttpError(400, `Unsupported camera protocol: ${cam.protocol}`);
}

export async function streamCameraMjpeg(ctx, cam, req, res) {
  const boundary = 'storeguardframe';

  if (cam.protocol === 'RTSP') {
    const ffmpegBin = detectFfmpeg();
    if (!ffmpegBin) {
      throw new HttpError(
        503,
        'RTSP live streaming requires ffmpeg on the host. Use an HTTP/MJPEG camera, Device Webcam, or install ffmpeg.'
      );
    }
    const { authUrl } = buildCameraConnectionInfo(cam, ctx.config.encryptionKey);
    res.writeHead(200, {
      'Content-Type': `multipart/x-mixed-replace; boundary=${boundary}`,
      'Cache-Control': 'no-store, no-cache'
    });
    const proc = spawn(ffmpegBin, [
      '-rtsp_transport', 'tcp',
      '-i', authUrl,
      '-vf', 'scale=640:-1',
      '-r', '5',
      '-f', 'mpjpeg',
      '-q:v', '6',
      'pipe:1'
    ], { stdio: ['ignore', 'pipe', 'ignore'] });

    proc.stdout.pipe(res);
    const cleanup = () => proc.kill('SIGKILL');
    req.on('close', cleanup);
    res.on('close', cleanup);
    return;
  }

  if (cam.protocol === 'HTTP' || cam.protocol === 'HTTPS') {
    const { cleanUrl, basicAuth } = buildCameraConnectionInfo(cam, ctx.config.encryptionKey);
    let upstream;
    try {
      upstream = await fetch(cleanUrl, {
        headers: {
          Authorization: basicAuth,
          Accept: 'multipart/x-mixed-replace, image/*'
        },
        signal: AbortSignal.timeout(4500)
      });
    } catch (err) {
      throw new HttpError(502, `Unable to reach camera stream at ${cam.ip_address}:${cam.port} (${err.message})`);
    }
    if (!upstream.ok) {
      throw new HttpError(502, `Camera returned HTTP ${upstream.status} at ${cam.stream_path || '/'}`);
    }
    const ct = upstream.headers.get('content-type') || '';
    if (ct.toLowerCase().includes('multipart/x-mixed-replace') && upstream.body) {
      res.writeHead(200, {
        'Content-Type': ct,
        'Cache-Control': 'no-store, no-cache'
      });
      const reader = upstream.body.getReader();
      let closed = false;
      const stop = () => {
        closed = true;
        reader.cancel().catch(() => {});
      };
      req.on('close', stop);
      res.on('close', stop);
      while (!closed) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!res.destroyed) res.write(Buffer.from(value));
      }
      if (!res.writableEnded) res.end();
      return;
    }

    // Single-image HTTP snapshot camera: poll frames into an MJPEG stream
    const firstBytes = Buffer.from(new Uint8Array(await upstream.arrayBuffer()));
    const firstType = (ct.split(';')[0] || 'image/jpeg').trim();
    res.writeHead(200, {
      'Content-Type': `multipart/x-mixed-replace; boundary=${boundary}`,
      'Cache-Control': 'no-store, no-cache'
    });
    const writeFrame = (buf, mime = 'image/jpeg') => {
      if (res.destroyed || res.writableEnded) return;
      res.write(`--${boundary}\r\nContent-Type: ${mime}\r\nContent-Length: ${buf.length}\r\n\r\n`);
      res.write(buf);
      res.write('\r\n');
    };
    if (firstBytes.length) writeFrame(firstBytes, firstType);

    let active = true;
    const timer = setInterval(async () => {
      if (!active || res.destroyed) return;
      try {
        const snap = await fetchHttpSnapshot(cam, ctx.config.encryptionKey, 2500);
        writeFrame(snap.buffer, snap.contentType);
      } catch {
        // Keep stream alive across transient frame errors
      }
    }, 400);

    const stop = () => {
      active = false;
      clearInterval(timer);
    };
    req.on('close', stop);
    res.on('close', stop);
    return;
  }

  if (cam.protocol === 'WEBCAM') {
    res.writeHead(200, {
      'Content-Type': `multipart/x-mixed-replace; boundary=${boundary}`,
      'Cache-Control': 'no-store, no-cache'
    });
    let lastSentAt = 0;
    const sendLatest = () => {
      if (res.destroyed || res.writableEnded) return;
      const cached = ctx.liveFrames?.get(cam.id);
      if (!cached || cached.updatedAt === lastSentAt) return;
      lastSentAt = cached.updatedAt;
      res.write(`--${boundary}\r\nContent-Type: ${cached.contentType || 'image/jpeg'}\r\nContent-Length: ${cached.buffer.length}\r\n\r\n`);
      res.write(cached.buffer);
      res.write('\r\n');
    };
    sendLatest();
    const timer = setInterval(sendLatest, 250);
    const stop = () => clearInterval(timer);
    req.on('close', stop);
    res.on('close', stop);
    return;
  }

  throw new HttpError(400, 'Streaming not supported for this camera protocol.');
}
