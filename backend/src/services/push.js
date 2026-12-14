const { Expo } = require('expo-server-sdk');
const pool = require('../config/db');

const expo = new Expo();
const ANDROID_PUSH_CHANNEL_ID = 'appointments-high';

function isValidExpoPushToken(token) {
  return typeof token === 'string' && Expo.isExpoPushToken(token);
}

async function getUserPushToken(userId) {
  const [rows] = await pool.execute('SELECT push_token FROM users WHERE id = ? LIMIT 1', [userId]);
  return rows.length > 0 ? rows[0].push_token : null;
}

async function getUnreadNotificationCount(userId) {
  const [[row]] = await pool.execute('SELECT COUNT(*) AS unread FROM notifications WHERE user_id = ? AND is_read = FALSE', [userId]);
  return Number(row?.unread || 0);
}

async function sendPushToUser(userId, { title, body, data = {} }) {
  try {
    if (!userId || !title || !body) return { sent: false, reason: 'missing_required_fields', error: 'User ID, title, and body are required.' };

    const token = await getUserPushToken(userId);

    if (!token) {
      console.log(`[push] No token registered for user ${userId}.`);
      return { sent: false, reason: 'no_token' };
    }

    if (!isValidExpoPushToken(token)) {
      console.log(`[push] Invalid Expo token for user ${userId}.`);
      return { sent: false, reason: 'invalid_token' };
    }

    let badge = 0;

    try {
      badge = await getUnreadNotificationCount(userId);
    } catch (error) {
      console.error(`[push] Failed to retrieve unread count for user ${userId}:`, error.message);
    }

    const message = { to: token, sound: 'default', channelId: ANDROID_PUSH_CHANNEL_ID, priority: 'high', title, body, badge, data };
    const chunks = expo.chunkPushNotifications([message]);
    const tickets = [];

    for (const chunk of chunks) {
      const ticketChunk = await expo.sendPushNotificationsAsync(chunk);
      tickets.push(...ticketChunk);
    }

    const ticket = tickets[0];

    if (!ticket || ticket.status !== 'ok') {
      const error = ticket?.details?.error || ticket?.message || 'missing_or_rejected_ticket';
      console.error(`[push] Expo rejected notification for user ${userId}:`, error);

      if (ticket?.details?.error === 'DeviceNotRegistered') await pool.execute('UPDATE users SET push_token = NULL WHERE id = ?', [userId]);

      return { sent: false, reason: 'expo_rejected', error, tickets };
    }

    console.log(`[push] Expo accepted notification for user ${userId}. Ticket: ${ticket.id}`);
    return { sent: true, tickets, ticket };
  } catch (error) {
    console.error(`[push] Failed to send notification to user ${userId}:`, error.message);
    return { sent: false, reason: 'send_failed', error: error.message };
  }
}

async function checkPushReceipt(ticketId, userId) {
  try {
    if (!ticketId) return null;

    const receipts = await expo.getPushNotificationReceiptsAsync([ticketId]);
    const receipt = receipts[ticketId];

    if (!receipt) {
      console.log(`[push] Receipt not available for ticket ${ticketId}.`);
      return null;
    }

    if (receipt.status !== 'ok') {
      const error = receipt.details?.error || receipt.message || 'receipt_failed';
      console.error(`[push] Receipt failed for user ${userId}:`, error);

      if (receipt.details?.error === 'DeviceNotRegistered') await pool.execute('UPDATE users SET push_token = NULL WHERE id = ?', [userId]);

      return { success: false, error };
    }

    console.log(`[push] Receipt confirmed for user ${userId}.`);
    return { success: true };
  } catch (error) {
    console.error(`[push] Receipt check failed for user ${userId}:`, error.message);
    return { success: false, error: error.message };
  }
}

async function sendPushToUsers(userIds, { title, body, data = {} }) {
  const results = [];

  for (const userId of userIds) {
    const result = await sendPushToUser(userId, { title, body, data });
    results.push({ userId, ...result });
  }

  return results;
}

module.exports = { sendPushToUser, sendPushToUsers, isValidExpoPushToken, getUserPushToken, getUnreadNotificationCount, checkPushReceipt };