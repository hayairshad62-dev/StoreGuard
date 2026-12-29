import net from 'node:net';

/**
 * Probe a camera's TCP endpoint (and send a minimal RTSP/HTTP check when connected)
 * without exposing credentials to the frontend.
 */
export function testCameraConnection({ ipAddress, port, protocol }, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const numericPort = Number(port);
    if (!ipAddress || !Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535) {
      resolve({
        status: 'disconnected',
        reachable: false,
        message: 'Invalid host or port configuration.'
      });
      return;
    }

    let settled = false;
    const socket = net.createConnection({ host: ipAddress, port: numericPort });

    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);

    socket.on('connect', () => {
      if (protocol === 'RTSP') {
        socket.write(`OPTIONS rtsp://${ipAddress}:${numericPort}/ RTSP/1.0\r\nCSeq: 1\r\n\r\n`);
      } else if (protocol === 'HTTP') {
        socket.write(`HEAD / HTTP/1.1\r\nHost: ${ipAddress}\r\nConnection: close\r\n\r\n`);
      }
      finish({
        status: 'connected',
        reachable: true,
        message: `${protocol} endpoint reachable at ${ipAddress}:${numericPort}`
      });
    });

    socket.on('timeout', () => {
      finish({
        status: 'disconnected',
        reachable: false,
        message: `Connection timed out after ${timeoutMs}ms (${ipAddress}:${numericPort})`
      });
    });

    socket.on('error', (err) => {
      finish({
        status: 'disconnected',
        reachable: false,
        message: `Unable to reach ${ipAddress}:${numericPort} (${err.code || err.message})`
      });
    });
  });
}
