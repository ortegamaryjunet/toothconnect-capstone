const { Expo } = require('expo-server-sdk');
const pool = require('../config/db');

const expo = new Expo();
const ANDROID_PUSH_CHANNEL_ID = 'appointments-high';

function isValidExpoPushToken(token) {
  return typeof token === 'string' && Expo.isExpoPushToken(token);
}

async function getUserPushToken(userId) {
  const [rows] = await pool.query(
    'SELECT push_token FROM users WHERE id = ?',
    [userId]
  );
  if (rows.length === 0) return null;
  return rows[0].push_token;
}

async function getUnreadNotificationCount(userId) {
  const [[row]] = await pool.query(
    'SELECT COUNT(*) AS unread FROM notifications WHERE user_id = ? AND is_read = FALSE',
    [userId]
  );
  return Number(row?.unread || 0);
}

async function sendPushToUser(userId, { title, body, data }) {
  const token = await getUserPushToken(userId);
  if (!token) {
    console.log(`[push] No token registered for user ${userId}, skipping`);
    return { sent: false, reason: 'no_token' };
  }
  if (!isValidExpoPushToken(token)) {
    console.log(`[push] Invalid token format for user ${userId}`);
    return { sent: false, reason: 'invalid_token' };
  }

  const message = {
    to: token,
    sound: 'default',
    channelId: ANDROID_PUSH_CHANNEL_ID,
    priority: 'high',
    title,
    body,
    badge: await getUnreadNotificationCount(userId),
    data: data || {},
  };

  try {
    const chunks = expo.chunkPushNotifications([message]);
    const tickets = [];
    for (const chunk of chunks) {
      const ticketChunk = await expo.sendPushNotificationsAsync(chunk);
      tickets.push(...ticketChunk);
    }
    const ticket = tickets[0];
    if (!ticket || ticket.status !== 'ok') {
      const error = ticket?.details?.error || ticket?.message || 'missing_or_rejected_ticket';
      console.error(`[push] Expo rejected push for user ${userId}: ${error}`);
      return { sent: false, reason: 'expo_rejected', tickets };
    }

    console.log(`[push] Expo accepted push for user ${userId}: "${title}" (ticket ${ticket.id})`);
    const receiptTimer = setTimeout(async () => {
      try {
        const receipts = await expo.getPushNotificationReceiptsAsync([ticket.id]);
        const receipt = receipts[ticket.id];
        if (!receipt || receipt.status !== 'ok') {
          const error = receipt?.details?.error || receipt?.message || 'receipt_not_available';
          console.error(`[push] Expo receipt failed for user ${userId}: ${error} (ticket ${ticket.id})`);
          return;
        }
        console.log(`[push] Expo receipt confirmed for user ${userId} (ticket ${ticket.id})`);
      } catch (err) {
        console.error(`[push] Could not check Expo receipt for user ${userId}: ${err.message}`);
      }
    }, 15 * 60 * 1000);
    receiptTimer.unref?.();

    return { sent: true, tickets };
  } catch (err) {
    console.error(`[push] Failed to send to user ${userId}:`, err.message);
    return { sent: false, reason: 'send_failed', error: err.message };
  }
}

async function sendPushToUsers(userIds, { title, body, data }) {
  const results = [];
  for (const userId of userIds) {
    const res = await sendPushToUser(userId, { title, body, data });
    results.push({ userId, ...res });
  }
  return results;
}

module.exports = {
  sendPushToUser,
  sendPushToUsers,
  isValidExpoPushToken,
};
