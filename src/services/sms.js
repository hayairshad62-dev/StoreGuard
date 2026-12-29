export function createSmsService(config) {
  const twilio = config.twilio || {};

  function isConfigured() {
    return Boolean(
      twilio.transportOverride ||
      (twilio.accountSid && twilio.authToken && twilio.fromNumber)
    );
  }

  async function sendSms({ to, body }) {
    if (!isConfigured()) {
      return { sent: false, reason: 'Twilio SMS is not configured.' };
    }
    if (twilio.transportOverride) {
      return twilio.transportOverride({ to, body });
    }

    const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(twilio.accountSid)}/Messages.json`;
    const auth = 'Basic ' + Buffer.from(`${twilio.accountSid}:${twilio.authToken}`).toString('base64');
    const form = new URLSearchParams({
      To: to,
      From: twilio.fromNumber,
      Body: body
    });

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: auth,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: form.toString(),
        signal: AbortSignal.timeout(8000)
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { sent: false, reason: json?.message || `Twilio HTTP ${res.status}` };
      }
      return { sent: true, sid: json.sid || 'sent' };
    } catch (err) {
      return { sent: false, reason: err.message };
    }
  }

  function sendVerificationCode({ to, code }) {
    return sendSms({
      to,
      body: `StoreGuard AI verification code: ${code}. Expires in 15 minutes.`
    });
  }

  function getStatus() {
    return {
      configured: isConfigured(),
      provider: isConfigured() ? 'twilio' : null,
      fromNumber: twilio.fromNumber || null
    };
  }

  return {
    isConfigured,
    sendSms,
    sendVerificationCode,
    getStatus
  };
}
