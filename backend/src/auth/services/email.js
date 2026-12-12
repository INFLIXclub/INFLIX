const FROM_EMAIL =
  process.env.RESEND_FROM_EMAIL || 'INFLIX <onboarding@resend.dev>';

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);
}

export async function sendAuthCodeEmail({ to, code, purpose }) {
  const apiKey = process.env.RESEND_API_KEY;

  if (!apiKey) throw new Error('RESEND_API_KEY is not configured.');

  if (!to || !/^\d{6}$/.test(code)) {
    throw new Error('A valid recipient and six-digit code are required.');
  }

  const isVerification = purpose === 'email_verification';

  if (!isVerification && purpose !== 'password_reset') {
    throw new Error('Unsupported authentication email purpose.');
  }

  const subject = isVerification
    ? 'Verify your INFLIX account'
    : 'Reset your INFLIX password';

  const heading = isVerification
    ? 'Verify your email'
    : 'Reset your password';

  const description = isVerification
    ? 'Enter this code to verify your INFLIX account.'
    : 'Enter this code to reset your INFLIX password.';

  const safeCode = escapeHtml(code);

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: FROM_EMAIL,
      to: [to],
      subject,
      html: `
        <div style="background:#000;color:#fff;padding:40px 24px;font-family:Arial,sans-serif;text-align:center">
          <div style="max-width:440px;margin:0 auto">
            <p style="font-size:13px;letter-spacing:5px;color:#aaa">INFLIX</p>
            <h1 style="font-size:27px;margin:32px 0 12px">${heading}</h1>
            <p style="color:#aaa;line-height:1.6">${description}</p>
            <div style="margin:30px 0;padding:20px;background:#111;border:1px solid #333;border-radius:14px;font-size:32px;letter-spacing:10px;font-weight:bold">${safeCode}</div>
            <p style="color:#888;font-size:13px">This code expires in 15 minutes. If you didn't request it, you can ignore this email.</p>
            <p style="color:#666;font-size:12px;margin-top:40px">INFLIX · Watch together</p>
          </div>
        </div>
      `,
      text: `${heading}\n\n${description}\n\nYour code: ${code}\n\nThis code expires in 15 minutes.`,
    }),
  });

  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      `Email delivery failed (${response.status}): ${result.message || 'Unknown Resend error.'}`,
    );
  }

  return { id: result.id };
}




export async function sendFeedbackEmail({ category, message, email, createdAt }) {
  const apiKey = process.env.RESEND_API_KEY;
  const to = process.env.FEEDBACK_TO_EMAIL;

  if (!apiKey) throw new Error('RESEND_API_KEY is not configured.');
  if (!to) throw new Error('FEEDBACK_TO_EMAIL is not configured.');

  const safeCategory = escapeHtml(category);
  const safeMessage = escapeHtml(message);
  const safeEmail = escapeHtml(email || 'Not provided');
  const submittedAt = escapeHtml(
    new Date(createdAt * 1000).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
    }),
  );

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: FROM_EMAIL,
      to: [to],
      subject: `New INFLIX feedback — ${safeCategory}`,
      html: `
        <div style="background:#080808;color:#f5f5f5;padding:32px;font-family:Arial,sans-serif">
          <div style="max-width:560px;margin:auto">
            <p style="color:#f04460;letter-spacing:4px;font-size:13px">INFLIX</p>
            <h2>New feedback received</h2>
            <p style="color:#aaa">Category: <strong style="color:#fff">${safeCategory}</strong></p>
            <div style="background:#181818;border:1px solid #333;border-radius:12px;padding:20px;white-space:pre-wrap;line-height:1.6">${safeMessage}</div>
            <p style="color:#aaa">Sender email: ${safeEmail}</p>
            <p style="color:#aaa">Submitted: ${submittedAt}</p>
          </div>
        </div>
      `,
      text: `New INFLIX feedback\nCategory: ${category}\n\n${message}\n\nSender email: ${email || 'Not provided'}\nSubmitted: ${submittedAt}`,
    }),
  });

  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      `Feedback email failed (${response.status}): ${result.message || 'Unknown Resend error.'}`,
    );
  }

  return { id: result.id };
}
