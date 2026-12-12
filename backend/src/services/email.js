const { Resend } = require('resend');

let resend = null;

if (process.env.RESEND_API_KEY && process.env.MOCK_EMAIL !== 'true') {
  resend = new Resend(process.env.RESEND_API_KEY);
}

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);
}

async function sendEmail({ to, subject, html, text }) {
  if (process.env.MOCK_EMAIL === 'true') {
    console.log('\n=== MOCK EMAIL ===');
    console.log('To:', to);
    console.log('Subject:', subject);
    console.log('Text:', text);
    console.log('==================\n');
    return { mocked: true };
  }

  if (!resend) {
    throw new Error('Email service not configured. Check RESEND_API_KEY.');
  }

  if (!process.env.RESEND_FROM) {
    throw new Error('RESEND_FROM is missing from your environment variables.');
  }

  const { data, error } = await resend.emails.send({
    from: process.env.RESEND_FROM,
    to,
    subject,
    html,
    text,
  });

  if (error) {
    throw new Error(`Resend error: ${error.message}`);
  }

  return data;
}

async function sendOTPEmail({ to, code, purpose }) {
  const purposeText = purpose === 'register'
    ? 'verify your email and complete registration'
    : 'reset your password';

  const subject = purpose === 'register'
    ? 'Verify your email'
    : 'Reset your password';

  const html = `
    <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
      <h2>${subject}</h2>
      <p>Use this code to ${purposeText}:</p>
      <p style="font-size: 32px; font-weight: bold; letter-spacing: 4px; background: #f4f4f4; padding: 16px; text-align: center; border-radius: 8px;">
        ${escapeHtml(code)}
      </p>
      <p style="color: #666; font-size: 14px;">
        This code expires in ${escapeHtml(process.env.OTP_EXPIRES_MIN || '5')} minutes.
      </p>
    </div>
  `;

  const text = `${subject}\n\nUse this code to ${purposeText}: ${code}\n\nThis code expires in ${process.env.OTP_EXPIRES_MIN || '5'} minutes.`;

  return sendEmail({ to, subject, html, text });
}

async function sendTempPasswordEmail({ to, name, tempPassword }) {
  const html = `
    <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
      <h2>Your account is ready</h2>
      <p>Hi ${escapeHtml(name)},</p>
      <p>An admin has created your account. Use this temporary password to log in.</p>
      <p style="font-size: 18px; font-weight: bold; background: #f4f4f4; padding: 12px; border-radius: 8px;">
        ${escapeHtml(tempPassword)}
      </p>
      <p>You will be asked to set a new password on your first login.</p>
    </div>
  `;

  const text = `Hi ${name},\n\nAn admin has created your account. Use this temporary password to log in: ${tempPassword}\n\nYou will be asked to set a new password on your first login.`;

  return sendEmail({
    to,
    subject: 'Your account is ready',
    html,
    text,
  });
}

async function sendPrescriptionEmail({
  to,
  patientName,
  dentistName,
  medicine,
  dosage,
  frequency,
  duration,
  instructions,
  prescribedAt,
}) {
  const subject = 'New Dental Prescription - ToothConnect';

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #333;">
      <h2 style="color: #8a6508;">Your Dental Prescription</h2>
      <p>Hello ${escapeHtml(patientName)},</p>
      <p>Your dentist has issued a new prescription through ToothConnect.</p>

      <div style="padding: 18px; background: #fff9e8; border: 1px solid #e6c56b; border-radius: 10px;">
        <p><strong>Medicine:</strong> ${escapeHtml(medicine)}</p>
        <p><strong>Dosage:</strong> ${escapeHtml(dosage)}</p>
        <p><strong>Frequency:</strong> ${escapeHtml(frequency)}</p>
        <p><strong>Duration:</strong> ${escapeHtml(duration)}</p>
        <p><strong>Instructions:</strong> ${escapeHtml(instructions || 'No additional instructions')}</p>
        <p><strong>Dentist:</strong> ${escapeHtml(dentistName || 'Your dentist')}</p>
        <p><strong>Date:</strong> ${escapeHtml(prescribedAt)}</p>
      </div>

      <p>Please follow the instructions provided by your dentist. Contact your dental clinic if you have questions.</p>
      <p>Thank you,<br><strong>ToothConnect</strong></p>
    </div>
  `;

  const text = `
Hello ${patientName},

Your dentist has issued a new prescription.

Medicine: ${medicine}
Dosage: ${dosage}
Frequency: ${frequency}
Duration: ${duration}
Instructions: ${instructions || 'No additional instructions'}
Dentist: ${dentistName || 'Your dentist'}
Date: ${prescribedAt}

Please contact your dental clinic if you have questions.

ToothConnect
  `;

  return sendEmail({ to, subject, html, text });
}

async function sendFollowUpEmail({
  to,
  patientName,
  dentistName,
  followUpDate,
  reason,
  notes,
}) {
  const subject = 'Dental Follow-up Appointment - ToothConnect';

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #333;">
      <h2 style="color: #8a6508;">Your Dental Follow-up</h2>
      <p>Hello ${escapeHtml(patientName)},</p>
      <p>Your dentist has recommended a follow-up visit.</p>

      <div style="padding: 18px; background: #fff9e8; border: 1px solid #e6c56b; border-radius: 10px;">
        <p><strong>Follow-up Date:</strong> ${escapeHtml(followUpDate)}</p>
        <p><strong>Reason:</strong> ${escapeHtml(reason)}</p>
        <p><strong>Dentist:</strong> ${escapeHtml(dentistName || 'Your dentist')}</p>
        ${notes ? `<p><strong>Notes:</strong> ${escapeHtml(notes)}</p>` : ''}
      </div>

      <p>Please contact your dental clinic if you need to change your appointment.</p>
      <p>Thank you,<br><strong>ToothConnect</strong></p>
    </div>
  `;

  const text = `
Hello ${patientName},

Your dentist has recommended a follow-up visit.

Follow-up Date: ${followUpDate}
Reason: ${reason}
Dentist: ${dentistName || 'Your dentist'}
${notes ? `Notes: ${notes}` : ''}

Please contact your dental clinic if you need to change your appointment.

ToothConnect
  `;

  return sendEmail({ to, subject, html, text });
}

async function sendFollowUpReminderEmail({
  to,
  patientName,
  followUpDate,
  reason,
}) {
  const subject = 'Upcoming Dental Follow-up Reminder - ToothConnect';

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #333;">
      <h2 style="color: #8a6508;">Follow-up Reminder</h2>
      <p>Hello ${escapeHtml(patientName)},</p>
      <p>This is a reminder of your upcoming dental follow-up.</p>

      <div style="padding: 18px; background: #fff9e8; border: 1px solid #e6c56b; border-radius: 10px;">
        <p><strong>Date:</strong> ${escapeHtml(followUpDate)}</p>
        <p><strong>Reason:</strong> ${escapeHtml(reason)}</p>
      </div>

      <p>We look forward to seeing you.</p>
      <p>Thank you,<br><strong>ToothConnect</strong></p>
    </div>
  `;

  const text = `
Hello ${patientName},

This is a reminder of your upcoming dental follow-up.

Date: ${followUpDate}
Reason: ${reason}

ToothConnect
  `;

  return sendEmail({ to, subject, html, text });
}

module.exports = {
  sendEmail,
  sendOTPEmail,
  sendTempPasswordEmail,
  sendPrescriptionEmail,
  sendFollowUpEmail,
  sendFollowUpReminderEmail,
};