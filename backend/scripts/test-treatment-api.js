const assert = require('node:assert/strict');
const express = require('express');
const pool = require('../src/config/db');
const { signAccessToken } = require('../src/utils/tokens');

async function main() {
  assert(['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST), 'Tests require local MySQL');
  assert(process.env.DB_NAME === 'dental_clinic_notify_stage_20261213' || /^dental_clinic_restore_qa_\d+$/.test(process.env.DB_NAME), 'Tests require a QA staging or restore database');
  const [accounts] = await pool.query('SELECT id, email FROM users');
  assert(accounts.every((user) => user.email.endsWith('@example.test')), 'QA database contains a non-test account');

  const [result] = await pool.query(
    "INSERT INTO users (role, name, email, password_hash, phone, email_verified) VALUES ('patient', ?, ?, ?, ?, TRUE)",
    ['QA Existing Account', `release.profile.${Date.now()}@example.test`, 'test-only-no-password-login', '09123456789']
  );
  const patientId = result.insertId;
  const app = express();
  app.use(express.json());
  app.use('/api/patients', require('../src/routes/patients'));
  app.use('/api/treatment-courses', require('../src/routes/treatmentCourses'));
  app.use('/api/dental-chart', require('../src/routes/dentalChartRoutes'));
  app.use('/api/prescriptions', require('../src/routes/prescriptionRoutes'));
  app.use('/api/follow-ups', require('../src/routes/followUpRoutes'));
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const token = signAccessToken({ user_id: patientId, role: 'patient', branches: [] });
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    const initial = await fetch(`${base}/patients/me`, { headers });
    assert.equal(initial.status, 200, 'An existing account without a profile must still load');

    const payload = {
      full_name: 'QA Existing Account', email: `release.profile.${Date.now()}@example.test`,
      contact_number: '09123456789', address: 'Staging QA address', sex: 'Male', civil_status: 'Single',
      intake_data: { civil_status: 'Single', health_conditions: [], medical_history: { no_medical_history: true } },
    };
    const savedResponse = await fetch(`${base}/patients/me`, { method: 'PUT', headers, body: JSON.stringify(payload) });
    const saved = await savedResponse.json();
    assert.equal(savedResponse.status, 200, JSON.stringify(saved));
    assert.deepEqual(saved.profile.intake_data, payload.intake_data);

    const { intake_data: intake, ...legacyPayload } = payload;
    const legacyResponse = await fetch(`${base}/patients/me`, { method: 'PUT', headers, body: JSON.stringify(legacyPayload) });
    const legacy = await legacyResponse.json();
    assert.equal(legacyResponse.status, 200, JSON.stringify(legacy));
    assert.deepEqual(legacy.profile.intake_data, intake, 'Older clients must not erase registration answers');
    const denied = await fetch(`${base}/treatment-courses/by-patient/3`, { headers });
    assert.equal(denied.status, 403, 'Patients cannot read another patient treatment');

    const staffHeaders = { ...headers, Authorization: `Bearer ${signAccessToken({ user_id: 1, role: 'receptionist', branches: [1] })}` };
    const courses = await fetch(`${base}/treatment-courses/by-patient/3`, { headers: staffHeaders });
    assert.equal(courses.status, 200, 'Authorized staff can read the treatment plan');
    const invalid = await fetch(`${base}/treatment-courses`, {
      method: 'POST', headers: staffHeaders,
      body: JSON.stringify({ patient_id: 3, treatment_name: 'QA invalid interval', followup_interval_count: -1 }),
    });
    assert.equal(invalid.status, 400, 'Invalid course intervals must be rejected');
    const clinicalChecks = [];
    for (const route of ['dental-chart', 'prescriptions', 'follow-ups']) {
      const publicRead = await fetch(`${base}/${route}/patient/3`);
      assert.equal(publicRead.status, 401, `${route}: public read must require login`);
      const publicWrite = await fetch(`${base}/${route}`, { method: 'POST' });
      assert.equal(publicWrite.status, 401, `${route}: public write must require login`);
      const otherPatient = await fetch(`${base}/${route}/patient/3`, { headers });
      assert.equal(otherPatient.status, 403, `${route}: cross-patient read must fail`);
      const self = await fetch(`${base}/${route}/patient/${patientId}`, { headers });
      assert.equal(self.status, 200, `${route}: patient can read own records`);
      const patientWrite = await fetch(`${base}/${route}`, { method: 'POST', headers, body: '{}' });
      assert.equal(patientWrite.status, 403, `${route}: patient write must fail`);
      const branchStaff = await fetch(`${base}/${route}/patient/3`, { headers: staffHeaders });
      assert.equal(branchStaff.status, 200, `${route}: authorized receptionist read`);
      const wrongBranch = await fetch(`${base}/${route}/patient/3`, { headers: { ...headers, Authorization: `Bearer ${signAccessToken({ user_id: 1, role: 'receptionist', branches: [999] })}` } });
      assert.equal(wrongBranch.status, 403, `${route}: different branch must fail`);
      clinicalChecks.push(route);
    }
    const [prescription] = await pool.query("INSERT INTO prescriptions_tbl (patient_id, dentist_id, medicine_name, dosage, frequency, duration) VALUES (3, 2, 'QA fixture', 'QA', 'QA', 'QA')");
    const wrongDentistHeaders = { ...headers, Authorization: `Bearer ${signAccessToken({ user_id: 999, role: 'dentist', branches: [1] })}` };
    const wrongDentist = await fetch(`${base}/prescriptions/${prescription.insertId}`, { method: 'PUT', headers: wrongDentistHeaders, body: '{}' });
    assert.equal(wrongDentist.status, 403, 'A dentist cannot edit another dentist prescription');
    const assignedDentist = await fetch(`${base}/prescriptions/patient/3`, { headers: { ...headers, Authorization: `Bearer ${signAccessToken({ user_id: 2, role: 'dentist', branches: [1] })}` } });
    assert.equal(assignedDentist.status, 200, 'Assigned dentist can read the patient records');
    const [unchanged] = await pool.query('SELECT id, email FROM users WHERE id IN (?) ORDER BY id', [accounts.map((user) => user.id)]);
    assert.deepEqual(unchanged, accounts.sort((a, b) => a.id - b.id));
    console.log(JSON.stringify({ pass: true, test_patient_id: patientId, checks: ['existing account can add profile', 'intake fields save', 'legacy client preserves intake', 'patient isolation', 'staff access', 'interval validation', 'other accounts unchanged', 'clinical record ownership'], clinical_route_checks: clinicalChecks, clinical_assertions: 23 }, null, 2));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
}).finally(() => pool.end());
