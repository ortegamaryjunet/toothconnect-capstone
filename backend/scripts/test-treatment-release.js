const assert = require('node:assert/strict');
const path = require('node:path');
const mysql = require('mysql2/promise');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const { planMigration } = require('./migrate-treatment-release');

async function main() {
  if (!['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST)) {
    throw new Error('Release migration tests require a local MySQL server.');
  }
  const database = `dental_clinic_release_qa_${Date.now()}`;
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    multipleStatements: true,
  });
  try {
    // This uniquely named fixture database never copies a real account or patient.
    await connection.query('CREATE DATABASE ??', [database]);
    await connection.query('USE ??', [database]);
    await connection.query(`
      CREATE TABLE users (id INT PRIMARY KEY, email VARCHAR(150), role VARCHAR(30));
      CREATE TABLE branches (id INT PRIMARY KEY);
      CREATE TABLE patient_profile (user_id INT PRIMARY KEY, civil_status VARCHAR(50), full_name VARCHAR(100));
      CREATE TABLE pending_registrations (id INT PRIMARY KEY);
      CREATE TABLE notifications (id INT PRIMARY KEY, user_id INT, type VARCHAR(50), title VARCHAR(255), body TEXT, related_type VARCHAR(50), related_id INT, is_read BOOLEAN);
      INSERT INTO users VALUES (1, 'existing-patient@example.test', 'patient');
      INSERT INTO branches VALUES (1);
      INSERT INTO patient_profile VALUES (1, 'Single', 'Existing QA Patient');
      INSERT INTO notifications VALUES (1, 1, 'existing', 'Existing record', 'Keep this record', NULL, NULL, FALSE);
    `);
    const [usersBefore] = await connection.query('SELECT id, email, role FROM users');
    const [profilesBefore] = await connection.query('SELECT user_id, civil_status, full_name FROM patient_profile');
    const [notificationsBefore] = await connection.query('SELECT * FROM notifications');

    const initial = await planMigration(connection);
    assert(initial.length > 0);
    for (const step of initial) await connection.query(step.sql);
    assert.equal((await planMigration(connection)).length, 0, 'A rerun must have no DDL to execute');
    const [usersAfter] = await connection.query('SELECT id, email, role FROM users');
    const [profilesAfter] = await connection.query('SELECT user_id, civil_status, full_name FROM patient_profile');
    const [notificationsAfter] = await connection.query('SELECT * FROM notifications');
    assert.deepEqual(usersAfter, usersBefore, 'Existing accounts must survive unchanged');
    assert.deepEqual(profilesAfter, profilesBefore, 'Existing profile values must survive unchanged');
    assert.deepEqual(notificationsAfter, notificationsBefore, 'Existing notifications must survive unchanged');

    await connection.query("ALTER TABLE treatment_courses MODIFY COLUMN payment_frequency ENUM('weekly','biweekly','monthly') NULL");
    await connection.query("INSERT INTO treatment_courses (patient_id, branch_id, created_by, treatment_name, payment_frequency) VALUES (1, 1, 1, 'Existing QA course', 'monthly')");
    const upgrade = await planMigration(connection);
    assert.deepEqual(upgrade.map((step) => step.description), ['Add daily payment frequency']);
    for (const step of upgrade) await connection.query(step.sql);
    const [[course]] = await connection.query('SELECT payment_frequency FROM treatment_courses');
    assert.equal(course.payment_frequency, 'monthly');
    assert.equal((await planMigration(connection)).length, 0);

    console.log(JSON.stringify({
      pass: true,
      fixture_database: database,
      checks: ['fresh migration', 'idempotent rerun', 'existing account preserved', 'existing profile preserved', 'existing notification preserved', 'daily frequency upgrade preserves monthly course'],
    }, null, 2));
  } finally {
    await connection.end();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
