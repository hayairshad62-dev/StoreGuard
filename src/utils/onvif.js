import crypto from 'node:crypto';
import dgram from 'node:dgram';

const WS_DISCOVERY_ADDR = '239.255.255.250';
const WS_DISCOVERY_PORT = 3702;

export function parseWsDiscoveryResponse(xmlText, rinfoAddress = '') {
  const text = String(xmlText || '');
  const xaddrsMatch = /<(?:[\w-]+:)?XAddrs[^>]*>([^<]+)<\/(?:[\w-]+:)?XAddrs>/i.exec(text);
  const scopesMatch = /<(?:[\w-]+:)?Scopes[^>]*>([^<]+)<\/(?:[\w-]+:)?Scopes>/i.exec(text);
  const xaddrs = xaddrsMatch ? xaddrsMatch[1].trim().split(/\s+/) : [];
  const scopes = scopesMatch ? scopesMatch[1].trim().split(/\s+/) : [];

  let ipAddress = rinfoAddress;
  let onvifPort = 80;
  for (const addr of xaddrs) {
    try {
      const u = new URL(addr);
      if (u.hostname) ipAddress = u.hostname;
      if (u.port) onvifPort = Number(u.port);
      else if (u.protocol === 'https:') onvifPort = 443;
      break;
    } catch {
      // Try next URL
    }
  }
  if (!ipAddress) return null;

  let name = `ONVIF Camera (${ipAddress})`;
  for (const s of scopes) {
    const m = /onvif:\/\/www\.onvif\.org\/name\/(.+)$/i.exec(s);
    if (m) {
      name = decodeURIComponent(m[1]).replace(/_/g, ' ');
      break;
    }
  }

  return {
    name,
    ipAddress,
    onvifPort,
    rtspPort: 554,
    protocol: 'RTSP',
    streamPath: '/stream1',
    xaddrs
  };
}

export function discoverOnvifCameras(timeoutMs = 1800) {
  return new Promise((resolve) => {
    const found = new Map();
    let socket;
    try {
      socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch {
      resolve([]);
      return;
    }

    const msgId = `uuid:${crypto.randomUUID()}`;
    const probeXml = `<?xml version="1.0" encoding="UTF-8"?>
<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope"
  xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing"
  xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery"
  xmlns:dn="http://www.onvif.org/ver10/network/wsdl">
  <e:Header>
    <w:MessageID>${msgId}</w:MessageID>
    <w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>
    <w:Action a:mustUnderstand="true" xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action>
  </e:Header>
  <e:Body>
    <d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe>
  </e:Body>
</e:Envelope>`;

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      try {
        socket.close();
      } catch {
        // Ignore
      }
      resolve(Array.from(found.values()));
    };

    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();

    socket.on('error', () => {
      clearTimeout(timer);
      finish();
    });

    socket.on('message', (msg, rinfo) => {
      const parsed = parseWsDiscoveryResponse(msg.toString('utf8'), rinfo.address);
      if (parsed && !found.has(parsed.ipAddress)) {
        found.set(parsed.ipAddress, parsed);
      }
    });

    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
        const buf = Buffer.from(probeXml, 'utf8');
        socket.send(buf, 0, buf.length, WS_DISCOVERY_PORT, WS_DISCOVERY_ADDR);
      } catch {
        clearTimeout(timer);
        finish();
      }
    });
  });
}

function buildWsseHeader(username, password) {
  const nonceRaw = crypto.randomBytes(16);
  const created = new Date().toISOString();
  const digest = crypto
    .createHash('sha1')
    .update(Buffer.concat([nonceRaw, Buffer.from(created, 'utf8'), Buffer.from(password, 'utf8')]))
    .digest('base64');
  const nonceB64 = nonceRaw.toString('base64');
  const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;'
  }[c]));

  return `<s:Header>
    <Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
      <UsernameToken>
        <Username>${esc(username)}</Username>
        <Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd#PasswordDigest">${digest}</Password>
        <Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd#Base64Binary">${nonceB64}</Nonce>
        <Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${created}</Created>
      </UsernameToken>
    </Security>
  </s:Header>`;
}

const PTZ_VECTORS = {
  left: { x: -0.5, y: 0, z: 0 },
  right: { x: 0.5, y: 0, z: 0 },
  up: { x: 0, y: 0.5, z: 0 },
  down: { x: 0, y: -0.5, z: 0 },
  zoomIn: { x: 0, y: 0, z: 0.5 },
  zoomOut: { x: 0, y: 0, z: -0.5 },
  stop: null
};

export async function sendOnvifPtzCommand({
  ipAddress,
  port,
  username,
  password,
  action,
  profileToken = 'Profile_1',
  servicePath = '/onvif/ptz_service'
}) {
  if (!(action in PTZ_VECTORS)) {
    throw new Error('Invalid PTZ action.');
  }
  const vec = PTZ_VECTORS[action];
  const bodyXml = vec === null
    ? `<Stop xmlns="http://www.onvif.org/ver20/ptz/wsdl">
        <ProfileToken>${profileToken}</ProfileToken>
        <PanTilt>true</PanTilt>
        <Zoom>true</Zoom>
      </Stop>`
    : `<ContinuousMove xmlns="http://www.onvif.org/ver20/ptz/wsdl">
        <ProfileToken>${profileToken}</ProfileToken>
        <Velocity>
          <PanTilt x="${vec.x}" y="${vec.y}" xmlns="http://www.onvif.org/ver10/schema"/>
          <Zoom x="${vec.z}" xmlns="http://www.onvif.org/ver10/schema"/>
        </Velocity>
        <Timeout>PT2S</Timeout>
      </ContinuousMove>`;

  const envelope = `<?xml version="1.0" encoding="UTF-8"?>
<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">
  ${buildWsseHeader(username, password)}
  <s:Body>${bodyXml}</s:Body>
</s:Envelope>`;

  const targetPort = Number(port) === 554 ? 80 : Number(port) || 80;
  const cleanPath = servicePath.startsWith('/') ? servicePath : `/${servicePath}`;
  const url = `http://${ipAddress}:${targetPort}${cleanPath}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/soap+xml; charset=utf-8'
    },
    body: envelope,
    signal: AbortSignal.timeout(3000)
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Camera ONVIF PTZ returned HTTP ${res.status}`);
  }
  return { ok: true, action, responseLength: text.length };
}
