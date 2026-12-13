const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const senderSource = fs.readFileSync(path.join(__dirname, '..', 'src/services/push.js'), 'utf8');
const adapterSource = fs.readFileSync(path.join(__dirname, '..', 'src/services/pushNotificationService.js'), 'utf8');

async function sender(options = {}) {
  const { token = 'ExponentPushToken[test]', ticket = { status: 'ok', id: 'test-id' }, failure, receipt = { status: 'ok' } } = options;
  let checkReceipt;
  const messages = [];
  const logs = [];
  class Expo {
    static isExpoPushToken(value) { return value.startsWith('ExponentPushToken['); }
    chunkPushNotifications(values) { messages.push(...values); return [values]; }
    async sendPushNotificationsAsync() { if (failure) throw new Error(failure); return ticket ? [ticket] : []; }
    async getPushNotificationReceiptsAsync() { return { 'test-id': receipt }; }
  }
  const pool = { query: async (sql) => sql.includes('SELECT push_token') ? [[{ push_token: token }]] : [[{ unread: 2 }]] };
  const context = {
    module: { exports: {} },
    require: (name) => name === 'expo-server-sdk' ? { Expo } : pool,
    console: { log: (value) => logs.push(value), error: (value) => logs.push(value) },
    setTimeout: (callback) => { checkReceipt = callback; return { unref() {} }; },
  };
  vm.runInNewContext(senderSource, context);
  const result = await context.module.exports.sendPushToUser(3, { title: 'QA notification', body: 'Test' });
  return { result, messages, logs, checkReceipt };
}

async function main() {
  let test = await sender({ token: null });
  assert.equal(test.result.reason, 'no_token');
  test = await sender({ token: 'invalid-private-token' });
  assert.equal(test.result.reason, 'invalid_token');
  assert(!test.logs.join().includes('invalid-private-token'));
  test = await sender({ ticket: { status: 'error', details: { error: 'DeviceNotRegistered' } } });
  assert.equal(test.result.sent, false);
  assert.equal(test.result.reason, 'expo_rejected');
  test = await sender({ ticket: null });
  assert.equal(test.result.sent, false);
  test = await sender({ failure: 'network unavailable' });
  assert.equal(test.result.reason, 'send_failed');
  test = await sender();
  assert.equal(test.result.sent, true);
  assert.equal(test.messages[0].channelId, 'appointments-high');
  await test.checkReceipt();
  assert(test.logs.some((line) => line.includes('receipt confirmed')));
  test = await sender({ receipt: { status: 'error', details: { error: 'InvalidCredentials' } } });
  await test.checkReceipt();
  assert(test.logs.some((line) => line.includes('InvalidCredentials')));

  let response = { sent: true, tickets: [{ status: 'ok', id: 'adapter-ticket' }] };
  let recipient;
  const context = {
    module: { exports: {} }, console: { error() {} },
    require: () => ({ sendPushToUser: async (id) => { recipient = id; return response; } }),
  };
  vm.runInNewContext(adapterSource, context);
  const adapter = context.module.exports;
  const success = await adapter.sendPrescriptionNotification({ patientId: 3, prescriptionId: 1, medicine: 'QA medicine' });
  assert.equal(recipient, 3);
  assert.equal(success.sent, true);
  assert.equal(success.success, true);
  response = { sent: false, reason: 'no_token' };
  const rejected = await adapter.sendFollowUpNotification({ patientId: 3, followUpId: 1, followUpDate: '2026-12-15', reason: 'QA checkup' });
  assert.equal(rejected.sent, false);
  assert.equal(rejected.success, false);
  assert.equal(rejected.message, 'no_token');
  console.log('PASS: 7 push sender cases and 2 prescription/follow-up adapter cases. No external pushes sent.');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
