function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

export function createMailerService(config) {
  const smtp = config.smtp || {};
  let transporterPromise = null;

  function isConfigured() {
    return Boolean(smtp.transportOverride || (smtp.host && smtp.user && smtp.pass));
  }

  async function getTransporter() {
    if (smtp.transportOverride) return smtp.transportOverride;
    if (!isConfigured()) return null;
    if (!transporterPromise) {
      transporterPromise = (async () => {
        const mod = await import('nodemailer');
        const nodemailer = mod.default || mod;
        return nodemailer.createTransport({
          host: smtp.host,
          port: smtp.port || 587,
          secure: Boolean(smtp.secure),
          auth: {
            user: smtp.user,
            pass: smtp.pass
          }
        });
      })();
    }
    return transporterPromise;
  }

  async function sendMail({ to, subject, text, html }) {
    if (!isConfigured()) {
      return { sent: false, reason: 'SMTP is not configured.' };
    }
    try {
      const transporter = await getTransporter();
      const info = await transporter.sendMail({
        from: smtp.from || smtp.user || 'no-reply@storeguard.local',
        to,
        subject,
        text,
        html
      });
      return { sent: true, messageId: info?.messageId || 'sent' };
    } catch (err) {
      return { sent: false, reason: err.message };
    }
  }

  function sendStaffInviteEmail({ to, storeName, inviterName, signupUrl }) {
    const safeStore = storeName || 'StoreGuard AI Store';
    return sendMail({
      to,
      subject: `You're invited to join ${safeStore} on StoreGuard AI`,
      text: `${inviterName} invited you to join ${safeStore} as a staff member on StoreGuard AI.\n\nCreate your account using this exact email address (${to}) at:\n${signupUrl}`,
      html: `<p><strong>${escapeHtml(inviterName)}</strong> invited you to join <strong>${escapeHtml(safeStore)}</strong> on StoreGuard AI.</p>
<p>Create your account using this exact email address (<code>${escapeHtml(to)}</code>):</p>
<p><a href="${escapeHtml(signupUrl)}">Create StoreGuard Account</a></p>`
    });
  }

  function sendPasswordResetEmail({ to, resetToken, resetUrl }) {
    return sendMail({
      to,
      subject: 'StoreGuard AI — Password Reset',
      text: `Use this reset link or token (valid for 15 minutes) to reset your StoreGuard AI password:\n\nLink: ${resetUrl}\nToken: ${resetToken}`,
      html: `<p>Use the link or token below (valid for 15 minutes) to reset your StoreGuard AI password:</p>
<p><a href="${escapeHtml(resetUrl)}">Reset Password</a></p>
<p>Reset token: <code>${escapeHtml(resetToken)}</code></p>`
    });
  }

  function sendTwoStepCodeEmail({ to, code }) {
    return sendMail({
      to,
      subject: `Your StoreGuard AI verification code: ${code}`,
      text: `Your 6-digit StoreGuard AI sign-in verification code is: ${code}\n\nThis code expires in 5 minutes.`,
      html: `<p>Your 6-digit StoreGuard AI sign-in verification code is:</p>
<h2 style="letter-spacing:4px">${escapeHtml(code)}</h2>
<p>This code expires in 5 minutes.</p>`
    });
  }

  function sendVerificationCodeEmail({ to, code }) {
    return sendMail({
      to,
      subject: `Verify your StoreGuard AI email: ${code}`,
      text: `Your StoreGuard AI email verification code is: ${code}\n\nThis code expires in 15 minutes.`,
      html: `<p>Your StoreGuard AI email verification code is:</p>
<h2 style="letter-spacing:4px">${escapeHtml(code)}</h2>
<p>This code expires in 15 minutes.</p>`
    });
  }

  function sendIncidentAlertEmail({ to, storeName, incident, detailsUrl }) {
    return sendMail({
      to,
      subject: `[StoreGuard AI] Review requested: ${incident.activityLabel}`,
      text: `${storeName || 'Your store'} flagged an activity for review:\n\nActivity: ${incident.activityLabel}\nCamera: ${incident.cameraName} (${incident.cameraLocation})\nConfidence: ${Math.round((incident.confidenceScore || 0) * 100)}%\nReview here: ${detailsUrl}\n\nAn AI alert is a prompt for review, never proof of wrongdoing.`,
      html: `<p><strong>${escapeHtml(storeName || 'Your store')}</strong> flagged an activity for human review:</p>
<ul>
  <li><strong>Activity:</strong> ${escapeHtml(incident.activityLabel)}</li>
  <li><strong>Camera:</strong> ${escapeHtml(incident.cameraName)} (${escapeHtml(incident.cameraLocation)})</li>
  <li><strong>Confidence:</strong> ${Math.round((incident.confidenceScore || 0) * 100)}%</li>
</ul>
<p><a href="${escapeHtml(detailsUrl)}">Review Incident Details</a></p>
<p><small>An AI alert is a prompt for review, never proof of wrongdoing.</small></p>`
    });
  }

  function getStatus() {
    return {
      configured: isConfigured(),
      host: smtp.host || null,
      port: smtp.port || 587,
      from: smtp.from || smtp.user || null,
      alertEmailsEnabled: Boolean(smtp.alertEmails && isConfigured())
    };
  }

  return {
    isConfigured,
    sendMail,
    sendStaffInviteEmail,
    sendPasswordResetEmail,
    sendTwoStepCodeEmail,
    sendVerificationCodeEmail,
    sendIncidentAlertEmail,
    getStatus
  };
}
