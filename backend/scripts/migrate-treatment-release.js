const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

function argument(name) {
  return process.argv.slice(2).find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
}

async function columns(connection, table) {
  const [rows] = await connection.query(
    'SELECT COLUMN_NAME, COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
    [table]
  );
  return new Map(rows.map((row) => [row.COLUMN_NAME, row.COLUMN_TYPE]));
}

async function planMigration(connection) {
  const plan = [];
  const tables = {};
  for (const table of ['users', 'branches', 'patient_profile', 'pending_registrations', 'notifications', 'treatment_courses', 'treatment_course_installments', 'dental_chart_tbl', 'prescriptions_tbl', 'follow_up_tbl', 'patient_notifications_tbl']) {
    tables[table] = await columns(connection, table);
  }
  for (const [table, required] of Object.entries({
    users: ['id'],
    branches: ['id'],
    patient_profile: ['user_id', 'civil_status'],
    pending_registrations: ['id'],
    notifications: ['user_id', 'type', 'title', 'body', 'related_type', 'related_id', 'is_read'],
  })) {
    for (const column of required) {
      if (!tables[table].has(column)) throw new Error(`Missing prerequisite ${table}.${column}; review the existing database schema first.`);
    }
  }

  if (!tables.treatment_courses.size || !tables.treatment_course_installments.size) {
    plan.push({
      description: 'Create missing treatment course/installment tables',
      sql: fs.readFileSync(path.join(__dirname, '..', 'migrations', '20261212_treatment_courses.sql'), 'utf8'),
    });
  }
  const clinicalColumns = {
    dental_chart_tbl: ['chart_id', 'patient_id', 'dentist_id', 'tooth_scope', 'tooth_numbers', 'procedure_treatment', 'before_image', 'after_image', 'notes', 'uploaded_at', 'updated_at'],
    prescriptions_tbl: ['prescription_id', 'patient_id', 'dentist_id', 'medicine_name', 'dosage', 'frequency', 'duration', 'instructions', 'prescribed_at'],
    follow_up_tbl: ['follow_up_id', 'patient_id', 'dentist_id', 'follow_up_date', 'reason', 'notes', 'status', 'reminder_sent_at', 'created_at', 'updated_at'],
    patient_notifications_tbl: ['notification_id', 'patient_id', 'title', 'message', 'notification_type', 'related_id', 'is_read', 'email_status', 'push_status', 'created_at'],
  };
  if (Object.keys(clinicalColumns).some((table) => !tables[table].size)) {
    plan.push({
      description: 'Create missing latest-main clinical tables',
      sql: fs.readFileSync(path.join(__dirname, '..', 'migrations', '20261214_clinical_tables.sql'), 'utf8'),
    });
  }
  for (const [table, required] of Object.entries(clinicalColumns)) {
    if (!tables[table].size) continue;
    for (const column of required) {
      if (!tables[table].has(column)) throw new Error(`Existing ${table} has an incompatible schema: missing ${column}.`);
    }
  }
  for (const [table, required] of Object.entries({
    treatment_courses: ['id', 'patient_id', 'branch_id', 'dentist_id', 'created_by', 'treatment_name', 'status', 'followup_interval_count', 'followup_interval_unit', 'next_checkup_due', 'total_amount', 'down_payment', 'installment_amount', 'payment_frequency', 'installment_count', 'first_payment_due', 'notes', 'created_at', 'updated_at'],
    treatment_course_installments: ['id', 'course_id', 'installment_number', 'due_date', 'amount', 'status', 'payment_method', 'reference_number', 'paid_at', 'recorded_by', 'created_at', 'updated_at'],
  })) {
    if (!tables[table].size) continue;
    for (const column of required) {
      if (!tables[table].has(column)) throw new Error(`Existing ${table} has an incompatible schema: missing ${column}.`);
    }
  }

  const frequencyType = tables.treatment_courses.get('payment_frequency');
  if (frequencyType && frequencyType !== "enum('daily','weekly','biweekly','monthly')") {
    if (frequencyType !== "enum('weekly','biweekly','monthly')") {
      throw new Error('Unexpected treatment payment frequency type; refusing to replace its existing values.');
    }
    plan.push({ description: 'Add daily payment frequency', sql: "ALTER TABLE treatment_courses MODIFY COLUMN payment_frequency ENUM('daily','weekly','biweekly','monthly') NULL" });
  }

  for (const [table, name, definition] of [
    ['patient_profile', 'intake_data', 'JSON NULL'],
    ['pending_registrations', 'patient_intake', 'JSON NULL'],
    ['users', 'failed_login_attempts', 'INT NOT NULL DEFAULT 0'],
    ['users', 'login_lockout_until', 'DATETIME NULL'],
    ['users', 'login_lockout_duration_min', 'INT NOT NULL DEFAULT 15'],
    ['treatment_courses', 'checkup_reminder_sent_for', 'DATE NULL'],
    ['treatment_course_installments', 'reminder_sent_for_due_date', 'DATE NULL'],
  ]) {
    if (!tables[table].has(name)) {
      plan.push({ description: `Add ${table}.${name}`, sql: `ALTER TABLE \`${table}\` ADD COLUMN \`${name}\` ${definition}` });
    }
  }
  const [indexes] = await connection.query(
    'SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?',
    ['treatment_courses', 'idx_treatment_courses_checkup_reminder']
  );
  if (!indexes.length) {
    plan.push({ description: 'Add checkup reminder lookup index', sql: 'ALTER TABLE treatment_courses ADD INDEX idx_treatment_courses_checkup_reminder (status, next_checkup_due, checkup_reminder_sent_for)' });
  }
  return plan;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const production = process.argv.includes('--production');
  const database = process.env.DB_NAME;
  if (!process.env.DB_HOST || !process.env.DB_USER || !database) throw new Error('DB_HOST, DB_USER and DB_NAME must identify the intended database.');
  if (apply && argument('database') !== database) throw new Error('Apply requires --database=<exact DB_NAME> to confirm the target.');
  if (apply && !process.argv.includes('--backup-confirmed')) throw new Error('Apply requires --backup-confirmed after verifying a restorable backup.');
  if (production && process.env.DROP_RISK_ASSESSMENTS_ON_STARTUP === 'true') throw new Error('Disable DROP_RISK_ASSESSMENTS_ON_STARTUP before a production release.');
  if (production && (process.env.MOCK_EMAIL === 'true' || !process.env.RESEND_API_KEY || !process.env.RESEND_FROM)) {
    throw new Error('Production requires real email mode and configured RESEND_API_KEY / RESEND_FROM.');
  }

  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
    multipleStatements: true,
  });
  try {
    await connection.query('SET SESSION lock_wait_timeout = 10');
    const plan = await planMigration(connection);
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'check', database, steps: plan.map((step) => step.description) }, null, 2));
    if (!apply) return;
    // MySQL DDL commits independently. Each step is detected again on a rerun.
    for (const step of plan) {
      console.log(step.description);
      await connection.query(step.sql);
    }
    const remaining = await planMigration(connection);
    if (remaining.length) throw new Error('Migration is incomplete; rerun check mode to review remaining steps.');
    console.log('Treatment/profile schema is ready. Existing account and patient rows were not modified.');
  } finally {
    await connection.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}

module.exports = { planMigration };
