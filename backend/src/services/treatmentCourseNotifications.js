const { sendPushToUser } = require('./push');

async function createTreatmentNotification(executor, {
  userId,
  type,
  title,
  body,
  relatedId,
}) {
  const [result] = await executor.query(
    `INSERT INTO notifications (user_id, type, title, body, related_type, related_id)
     VALUES (?, ?, ?, ?, 'treatment_course', ?)`,
    [userId, type, title, body, relatedId]
  );
  return result.insertId;
}

async function sendTreatmentPush(userId, { title, body, data }) {
  try {
    return await sendPushToUser(userId, { title, body, data });
  } catch (err) {
    console.error('[treatment-notifications] Push failed:', err.message);
    return { sent: false, reason: 'send_failed' };
  }
}

module.exports = { createTreatmentNotification, sendTreatmentPush };
