
const { Expo } = require('expo-server-sdk');
const pool = require('../config/db');

const expo = new Expo();

async function getPatientPushToken(patientId) {
  const [rows] = await pool.query(
    'SELECT expo_push_token FROM users WHERE id = ? AND role = ? LIMIT 1',
    [patientId, 'patient']
  );

  return rows[0]?.expo_push_token || null;
}

async function sendPushNotification({ patientId, title, body, data = {} }) {
  try {
    if (!patientId || !title || !body) {
      throw new Error('Patient ID, title, and message are required.');
    }

    const pushToken = await getPatientPushToken(patientId);

    if (!pushToken) {
      return { success: false, message: 'Patient has no registered push token.' };
    }

    if (!Expo.isExpoPushToken(pushToken)) {
      return { success: false, message: 'Invalid Expo push token.' };
    }

    const messages = [{
      to: pushToken,
      sound: 'default',
      title,
      body,
      data,
      priority: 'high',
      channelId: 'default',
    }];

    const tickets = await expo.sendPushNotificationsAsync(messages);

    const ticket = tickets[0];

    if (ticket?.status === 'error') {
      throw new Error(ticket.message || 'Push notification delivery failed.');
    }

    return { success: true, ticket };
  } catch (error) {
    console.error('[Push Notification] Error:', error.message);
    return { success: false, message: error.message };
  }
}

async function sendPrescriptionNotification({ patientId, prescriptionId, medicine }) {
  return sendPushNotification({
    patientId,
    title: 'New Prescription',
    body: `Your dentist has issued a prescription for ${medicine}.`,
    data: { type: 'prescription', prescription_id: prescriptionId },
  });
}

async function sendFollowUpNotification({ patientId, followUpId, followUpDate, reason }) {
  return sendPushNotification({
    patientId,
    title: 'New Follow-up Schedule',
    body: `Your dental follow-up is scheduled for ${followUpDate}. Reason: ${reason}.`,
    data: { type: 'follow_up', follow_up_id: followUpId },
  });
}

async function sendFollowUpReminderNotification({ patientId, followUpId, followUpDate, reason }) {
  return sendPushNotification({
    patientId,
    title: 'Dental Follow-up Reminder',
    body: `Reminder: Your dental follow-up is tomorrow, ${followUpDate}. Reason: ${reason}.`,
    data: { type: 'follow_up_reminder', follow_up_id: followUpId },
  });
}

module.exports = {
  sendPushNotification,
  sendPrescriptionNotification,
  sendFollowUpNotification,
  sendFollowUpReminderNotification,
};