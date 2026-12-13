
const { sendPushToUser } = require('./push');

async function sendPushNotification({ patientId, title, body, data = {} }) {
  try {
    if (!patientId || !title || !body) {
      throw new Error('Patient ID, title, and message are required.');
    }

    const result = await sendPushToUser(patientId, { title, body, data });
    return {
      ...result,
      success: result.sent,
      ticket: result.tickets?.[0],
      message: result.sent ? undefined : result.error || result.reason,
    };
  } catch (error) {
    console.error('[Push Notification] Error:', error.message);
    return { success: false, sent: false, message: error.message };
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
