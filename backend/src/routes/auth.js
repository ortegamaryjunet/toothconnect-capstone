const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const fs = require('fs');
const multer = require('multer');
const path = require('path');
const pool = require('../config/db');
const {
  signAccessToken,
  generateRefreshToken,
  hashRefreshToken,
  verifyRefreshTokenHash,
  refreshTokenExpiryString,
} = require('../utils/tokens');
const { toMySQLDateTime } = require('../utils/dates');
const { generateOTP, hashOTP, verifyOTPHash, otpExpiryDate } = require('../utils/otp');
const { sendOTPEmail, sendTempPasswordEmail } = require('../services/email');
const { authenticate, requireRole } = require('../middleware/auth');
const { parseDeviceBrowser } = require('../utils/deviceParser');

const router = express.Router();
const staffUploadDir = path.join(__dirname, '../../uploads/staff');
fs.mkdirSync(staffUploadDir, { recursive: true });

const staffUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, staffUploadDir),
    filename: (_req, file, cb) => {
      const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}-${safeName}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const isPhoto = file.fieldname === 'profilePhoto';
    const allowed = isPhoto
      ? ['image/jpeg', 'image/png']
      : ['application/pdf', 'image/jpeg', 'image/png'];
    if (!allowed.includes(file.mimetype)) {
      return cb(new Error(isPhoto ? 'Profile photo must be JPG or PNG.' : 'Supporting documents must be PDF, JPG, or PNG.'));
    }
    cb(null, true);
  },
});
const RESET_PASSWORD_MAX_OTP_ATTEMPTS = 3;
const RESET_PASSWORD_MAX_RESENDS = 3;
const RESET_PASSWORD_COOLDOWN_MINUTES = 5;
const REGISTER_MAX_RESENDS = 3;
const REGISTER_COOLDOWN_MINUTES = 10;
const REGISTER_MAX_OTP_ATTEMPTS = 3;
const REGISTER_LOCKOUT_MINUTES = 5;
const ADMIN_REGISTER_MAX_OTP_ATTEMPTS = 3;
const ADMIN_REGISTER_MAX_RESENDS = 3;
const ADMIN_REGISTER_COOLDOWN_MINUTES = 10;
const LOGIN_MAX_FAILED_ATTEMPTS = 3;
const LOGIN_DEFAULT_LOCKOUT_MINUTES = 15;
const MOBILE_LOGIN_DEFAULT_LOCKOUT_MINUTES = 5;
const LOGIN_LOCKOUT_INCREMENT_MINUTES = 5;

function loginLockoutMessage(minutes) {
  const safeMinutes = Math.max(1, Number(minutes || LOGIN_DEFAULT_LOCKOUT_MINUTES));
  return `Too many login attempts, please try again after ${safeMinutes} mins.`;
}

function getLoginDefaultLockoutMinutes(user) {
  return user?.role === 'patient'
    ? MOBILE_LOGIN_DEFAULT_LOCKOUT_MINUTES
    : LOGIN_DEFAULT_LOCKOUT_MINUTES;
}

function getNextLoginLockoutMinutes(user) {
  const defaultMinutes = getLoginDefaultLockoutMinutes(user);
  const storedMinutes = Number(user.login_lockout_duration_min || defaultMinutes);

  if (user?.role === 'patient') {
    const lockedUntil = user.login_lockout_until ? new Date(user.login_lockout_until) : null;
    const hasExpiredPatientLockout = lockedUntil && lockedUntil.getTime() <= Date.now();

    if (!hasExpiredPatientLockout || Number(user.failed_login_attempts || 0) < LOGIN_MAX_FAILED_ATTEMPTS) {
      return defaultMinutes;
    }
  }

  return Math.max(defaultMinutes, storedMinutes);
}

async function normalizeActiveMobileLoginLockout(user, lockedUntil) {
  const remainingSeconds = Math.max(1, Math.ceil((lockedUntil.getTime() - Date.now()) / 1000));
  const storedMinutes = Number(user.login_lockout_duration_min || LOGIN_DEFAULT_LOCKOUT_MINUTES);
  const looksLikeLegacyFirstLockout =
    storedMinutes === LOGIN_DEFAULT_LOCKOUT_MINUTES + LOGIN_LOCKOUT_INCREMENT_MINUTES &&
    remainingSeconds > MOBILE_LOGIN_DEFAULT_LOCKOUT_MINUTES * 60;

  if (!looksLikeLegacyFirstLockout) {
    return { lockedUntil, remainingSeconds };
  }

  const normalizedLockedUntil = new Date(Date.now() + MOBILE_LOGIN_DEFAULT_LOCKOUT_MINUTES * 60 * 1000);
  await pool.query(
    `UPDATE users
     SET login_lockout_until = ?,
         login_lockout_duration_min = ?
     WHERE id = ?`,
    [
      toMySQLDateTime(normalizedLockedUntil),
      MOBILE_LOGIN_DEFAULT_LOCKOUT_MINUTES + LOGIN_LOCKOUT_INCREMENT_MINUTES,
      user.id,
    ]
  );

  return {
    lockedUntil: normalizedLockedUntil,
    remainingSeconds: MOBILE_LOGIN_DEFAULT_LOCKOUT_MINUTES * 60,
  };
}

function resetPasswordCooldownMessage() {
  return 'Too many failed attempts. Please wait 5 minutes before trying to change your password again.';
}

function resetPasswordMobileLoginMessage() {
  return resetPasswordCooldownMessage();
}

function resetPasswordMobileLoginRetrySeconds() {
  return RESET_PASSWORD_COOLDOWN_MINUTES * 60;
}


function adminRegisterCooldownMessage() {
  return 'Too many failed attempts. Please wait 10 minutes before trying to register an admin account again.';
}

function patientRegisterCooldownMessage(minutes) {
  const safeMinutes = Math.max(1, Number(minutes || REGISTER_LOCKOUT_MINUTES));
  return `Too many failed attempts. Please wait ${safeMinutes} minutes before creating an account`;
}

function getRegisterResendsRemaining(requestCountBeforeNextOtp) {
  return Math.max(0, REGISTER_MAX_RESENDS - Number(requestCountBeforeNextOtp || 0));
}

function getResetPasswordResendsRemaining(requestCountBeforeNextOtp) {
  return Math.max(0, RESET_PASSWORD_MAX_RESENDS - Number(requestCountBeforeNextOtp || 0));
}

async function countResetPasswordOtpRequests(normalizedEmail, resetFlowStartedAtSql = null) {
  const [recentRequests] = resetFlowStartedAtSql
    ? await pool.query(
        `SELECT COUNT(*) AS request_count
         FROM otp_codes
         WHERE LOWER(email) = ?
           AND purpose = 'reset_password'
           AND created_at >= ?`,
        [normalizedEmail, resetFlowStartedAtSql]
      )
    : await pool.query(
        `SELECT COUNT(*) AS request_count
         FROM otp_codes
         WHERE LOWER(email) = ?
           AND purpose = 'reset_password'
           AND created_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)`,
        [normalizedEmail, RESET_PASSWORD_COOLDOWN_MINUTES]
      );

  return Number(recentRequests[0]?.request_count || 0);
}

async function getPatientRegisterLockout(normalizedEmail) {
  const [lockouts] = await pool.query(
    `SELECT otp.consumed_at
     FROM otp_codes otp
     WHERE LOWER(otp.email) = ?
       AND otp.purpose = 'register'
       AND otp.attempts >= ?
       AND otp.consumed_at IS NOT NULL
       AND otp.consumed_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)
       AND (
         SELECT COUNT(*)
         FROM otp_codes req
         WHERE LOWER(req.email) = LOWER(otp.email)
           AND req.purpose = 'register'
           AND req.created_at <= otp.consumed_at
           AND req.created_at > DATE_SUB(otp.consumed_at, INTERVAL ? MINUTE)
       ) >= ?
     ORDER BY otp.consumed_at DESC`,
    [
      normalizedEmail,
      REGISTER_MAX_OTP_ATTEMPTS,
      REGISTER_LOCKOUT_MINUTES,
      REGISTER_COOLDOWN_MINUTES,
      REGISTER_MAX_RESENDS + 1,
    ]
  );

  if (lockouts.length === 0) {
    return null;
  }

  const cooldownMinutes = REGISTER_LOCKOUT_MINUTES;
  const latestLockoutTime = new Date(lockouts[0].consumed_at).getTime();
  const retryAfterSeconds = Math.ceil(
    (latestLockoutTime + cooldownMinutes * 60 * 1000 - Date.now()) / 1000
  );

  if (retryAfterSeconds <= 0) {
    return null;
  }

  return {
    cooldownMinutes,
    retryAfterSeconds,
    cooldownUntil: new Date(Date.now() + retryAfterSeconds * 1000),
  };
}

async function loadUserBranches(userId) {
  const [permanent] = await pool.query(
    'SELECT branch_id FROM user_branches WHERE user_id = ?',
    [userId]
  );
  const [granted] = await pool.query(
    'SELECT branch_id FROM access_grants WHERE user_id = ? AND expires_at > NOW()',
    [userId]
  );
  return [...new Set([
    ...permanent.map((r) => r.branch_id),
    ...granted.map((r) => r.branch_id),
  ])];
}

async function loadUserBranchAffiliationsByUserIds(userIds = []) {
  const ids = (Array.isArray(userIds) ? userIds : [])
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0);

  if (ids.length === 0) return new Map();

  const placeholders = ids.map(() => '?').join(',');
  const [rows] = await pool.query(
    `SELECT user_id, branch_id, is_primary
     FROM user_branches
     WHERE user_id IN (${placeholders})
     ORDER BY is_primary DESC, branch_id ASC`,
    ids
  );

  const byUser = new Map();
  for (const row of rows) {
    const userId = Number(row.user_id);
    if (!byUser.has(userId)) byUser.set(userId, []);
    byUser.get(userId).push({
      branch_id: Number(row.branch_id),
      is_primary: Boolean(row.is_primary),
    });
  }

  return byUser;
}

function normalizeBranchIdList(values = []) {
  return [...new Set(
    (Array.isArray(values) ? values : [])
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value > 0)
  )];
}

async function syncUserBranchAffiliations(conn, userId, homeBranchId, branchIds = []) {
  const id = Number(userId);
  const homeId = Number(homeBranchId);
  if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(homeId) || homeId <= 0) return;

  const finalBranchIds = normalizeBranchIdList([homeId, ...branchIds]);

  await conn.query('UPDATE users SET home_branch_id = ? WHERE id = ?', [homeId, id]);
  await conn.query('DELETE FROM user_branches WHERE user_id = ?', [id]);
  for (const branchId of finalBranchIds) {
    await conn.query(
      'INSERT INTO user_branches (user_id, branch_id, is_primary) VALUES (?, ?, ?)',
      [id, branchId, branchId === homeId]
    );
  }
}

function formatMysqlDate(value) {
  if (!value) return null;
  if (value instanceof Date) {
    const y = value.getUTCFullYear();
    const m = String(value.getUTCMonth() + 1).padStart(2, '0');
    const d = String(value.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value).split('T')[0];
}

function mapStaffProfileRow(row) {
  const documents = Array.isArray(row.supporting_documents)
    ? row.supporting_documents
    : [];

  return {
    id: `E-${String(row.id).padStart(4, '0')}`,
    profileId: row.id,
    userId: row.user_id,
    branchId: row.branch_id,
    branchIds: Array.isArray(row.branch_ids) ? row.branch_ids : [],
    additionalBranchIds: Array.isArray(row.additional_branch_ids) ? row.additional_branch_ids : [],
    branchName: row.branch_name,
    branchAddress: row.branch_address,
    role: row.staff_type,
    lastName: row.last_name,
    firstName: row.first_name,
    middleName: row.middle_name || '',
    nickname: row.nickname || '',
    suffix: row.suffix || '',
    birthday: formatMysqlDate(row.birthday),
    age: row.age || '',
    gender: row.gender || '',
    civilStatus: row.civil_status || '',
    religion: row.religion || '',
    nationality: row.nationality || '',
    homeAddress: row.home_address || '',
    contactNumber: row.contact_number || '',
    email: row.email || '',
    position: row.position || row.staff_type,
    specialization: row.specialization || '',
    workDepartment: row.work_department || '',
    serviceNames: row.service_names || '',
    medicalDegree: row.medical_degree || '',
    licenseNumber: row.license_number || '',
    yearsExperience: row.years_experience || 0,
    skills: row.skills || '',
    startDate: formatMysqlDate(row.start_date),
    employmentType: row.employment_type || '',
    shiftType: row.shift_type || '',
    workDays: row.work_days || '',
    workStartTime: row.work_start_time || '',
    workEndTime: row.work_end_time || '',
    profilePhotoUrl: row.profile_photo_url || '',
    supportingDocuments: documents,
    accessRole: row.user_role
      ? row.user_role === 'dentist' ? 'Dentist' : 'Receptionist' : 'No Web Access',
    status: row.status || 'Active',
    createdAt: row.created_at || null,
  };
}

async function loadDentistScheduleEntriesByDentistIds(dentistIds = []) {
  const ids = (Array.isArray(dentistIds) ? dentistIds : [])
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0);

  if (ids.length === 0) return new Map();

  const placeholders = ids.map(() => '?').join(',');
  const [rows] = await pool.query(
    `SELECT
       ds.dentist_id,
       ds.branch_id,
       b.name AS branch_name,
       b.address AS branch_address,
       ds.weekday,
       ds.start_time,
       ds.end_time
     FROM dentist_schedules ds
     LEFT JOIN branches b ON b.id = ds.branch_id
     WHERE ds.dentist_id IN (${placeholders})
     ORDER BY ds.dentist_id ASC, ds.weekday ASC, ds.branch_id ASC`,
    ids
  );

  const byDentist = new Map();
  for (const row of rows) {
    const dentistId = Number(row.dentist_id);
    if (!byDentist.has(dentistId)) byDentist.set(dentistId, []);
    byDentist.get(dentistId).push({
      branch_id: Number(row.branch_id),
      branch_name: row.branch_name || null,
      branch_address: row.branch_address || null,
      weekday: Number(row.weekday),
      start_time: row.start_time ? String(row.start_time).slice(0, 8) : null,
      end_time: row.end_time ? String(row.end_time).slice(0, 8) : null,
    });
  }

  return byDentist;
}

async function replaceDentistSchedules(dentistId, scheduleEntries = []) {
  const id = Number(dentistId);
  if (!Number.isInteger(id) || id <= 0) {
    const err = new Error('Invalid dentist id');
    err.statusCode = 400;
    throw err;
  }

  const entries = Array.isArray(scheduleEntries) ? scheduleEntries : [];
  const cleaned = entries.map(normalizeScheduleEntry).filter(Boolean);

  if (entries.length > 0 && cleaned.length === 0) {
    const err = new Error('Invalid schedule_entries');
    err.statusCode = 400;
    throw err;
  }

  assertScheduleEntriesDoNotOverlap(cleaned);

  const [[dentist]] = await pool.query(
    'SELECT id, role, home_branch_id FROM users WHERE id = ? LIMIT 1',
    [id]
  );
  if (!dentist || dentist.role !== 'dentist') {
    const err = new Error('Dentist not found');
    err.statusCode = 404;
    throw err;
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    await conn.query('DELETE FROM dentist_schedules WHERE dentist_id = ?', [id]);

    if (cleaned.length > 0) {
      await conn.query(
        `INSERT INTO dentist_schedules (dentist_id, branch_id, weekday, start_time, end_time)
         VALUES ${cleaned.map(() => '(?, ?, ?, ?, ?)').join(', ')}`,
        cleaned.flatMap((row) => [id, row.branch_id, row.weekday, row.start_time, row.end_time])
      );

      const extraBranches = [...new Set(cleaned.map((row) => row.branch_id))].filter(
        (b) => Number(b) !== Number(dentist.home_branch_id)
      );
      for (const branchId of extraBranches) {
        await conn.query(
          'INSERT IGNORE INTO user_branches (user_id, branch_id, is_primary) VALUES (?, ?, FALSE)',
          [id, branchId]
        );
      }
    }

    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

function normalizeScheduleEntry(entry) {
  const branchId = Number(entry?.branch_id ?? entry?.branchId);
  const weekday = Number(entry?.weekday);
  const startTime = entry?.start_time || entry?.startTime;
  const endTime = entry?.end_time || entry?.endTime;

  if (!Number.isInteger(branchId) || branchId <= 0) return null;
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) return null;
  if (!startTime || !endTime) return null;

  return {
    branch_id: branchId,
    weekday,
    start_time: normalizeScheduleTime(startTime),
    end_time: normalizeScheduleTime(endTime),
  };
}

function normalizeScheduleTime(value) {
  const match = String(value || '').match(/^(\d{1,2}):(\d{2})/);
  if (!match) return String(value || '').trim();
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

function timeToMinutes(value) {
  const [hour, minute] = String(value || '').split(':').map((part) => Number(part));
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

function assertScheduleEntriesDoNotOverlap(entries = []) {
  const byWeekday = new Map();

  for (const entry of entries) {
    const start = timeToMinutes(entry.start_time);
    const end = timeToMinutes(entry.end_time);

    if (start === null || end === null || start >= end) {
      const err = new Error('Schedule start time must be before end time.');
      err.statusCode = 400;
      throw err;
    }

    if (!byWeekday.has(entry.weekday)) byWeekday.set(entry.weekday, []);
    byWeekday.get(entry.weekday).push({ ...entry, start, end });
  }

  for (const [weekday, rows] of byWeekday.entries()) {
    rows.sort((a, b) => a.start - b.start);

    for (let index = 1; index < rows.length; index += 1) {
      if (rows[index].start < rows[index - 1].end) {
        const err = new Error(
          `${formatScheduleLockDay({ weekday })} has overlapping branch schedule times.`
        );
        err.statusCode = 400;
        throw err;
      }
    }
  }
}

function formatScheduleLockDay(lock) {
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return dayNames[Number(lock.weekday)] || `weekday ${lock.weekday}`;
}

function schedulesForWeekday(entries, weekday) {
  return entries
    .map(normalizeScheduleEntry)
    .filter((entry) => entry && Number(entry.weekday) === Number(weekday))
    .map((entry) => `${entry.branch_id}|${entry.start_time}|${entry.end_time}`)
    .sort();
}

function sameScheduleList(a, b) {
  if (a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

async function getDentistScheduleLocks(dentistId) {
  const [rows] = await pool.query(
    `SELECT
       a.branch_id,
       b.name AS branch_name,
       b.address AS branch_address,
       DAYOFWEEK(a.start_time) - 1 AS weekday,
       COUNT(*) AS appointment_count,
       MIN(a.start_time) AS next_appointment_at
     FROM appointments a
     JOIN branches b ON b.id = a.branch_id
     WHERE a.dentist_id = ?
       AND a.status IN ('scheduled', 'arrived')
     GROUP BY a.branch_id, b.name, b.address, DAYOFWEEK(a.start_time) - 1
     ORDER BY weekday ASC, b.name ASC`,
    [dentistId]
  );

  return rows.map((row) => ({
    branch_id: Number(row.branch_id),
    branch_name: row.branch_name || '',
    branch_address: row.branch_address || '',
    weekday: Number(row.weekday),
    day_name: formatScheduleLockDay(row),
    appointment_count: Number(row.appointment_count || 0),
    next_appointment_at: row.next_appointment_at || null,
  }));
}

async function assertDentistScheduleChangeAllowed(dentistId, nextScheduleEntries, nextBranchId, currentBranchId) {
  const locks = await getDentistScheduleLocks(dentistId);
  if (locks.length === 0) return;

  const normalizedNextBranchId = Number(nextBranchId || 0);
  const normalizedCurrentBranchId = Number(currentBranchId || 0);
  const hasCurrentBranchAppointments = locks.some(
    (lock) => Number(lock.branch_id) === normalizedCurrentBranchId
  );

  if (
    normalizedNextBranchId > 0 &&
    normalizedCurrentBranchId > 0 &&
    normalizedNextBranchId !== normalizedCurrentBranchId &&
    hasCurrentBranchAppointments
  ) {
    const branchLock = locks.find((lock) => Number(lock.branch_id) === normalizedCurrentBranchId);
    const branchName = branchLock?.branch_address || branchLock?.branch_name || 'the assigned branch';
    const err = new Error(
      `Assigned Branch cannot be changed because this dentist still has active appointments in ${branchName}. Complete or mark those appointments first.`
    );
    err.statusCode = 409;
    throw err;
  }

  if (!Array.isArray(nextScheduleEntries)) return;

  const [currentRows] = await pool.query(
    `SELECT branch_id, weekday, start_time, end_time
     FROM dentist_schedules
     WHERE dentist_id = ?`,
    [dentistId]
  );

  const lockedWeekdays = [...new Set(locks.map((lock) => Number(lock.weekday)))];
  const changedDays = lockedWeekdays.filter((weekday) => {
    const currentForDay = schedulesForWeekday(currentRows, weekday);
    const nextForDay = schedulesForWeekday(nextScheduleEntries, weekday);
    return !sameScheduleList(currentForDay, nextForDay);
  });

  if (changedDays.length > 0) {
    const labels = changedDays.map((weekday) => formatScheduleLockDay({ weekday })).join(', ');
    const err = new Error(
      `${labels} cannot be edited because this dentist has active appointments on ${changedDays.length === 1 ? 'that day' : 'those days'}. Complete or mark those appointments first.`
    );
    err.statusCode = 409;
    throw err;
  }
}

function extractCity(address) {
  if (!address) return null;
  const parts = String(address).split(',').map((p) => p.trim()).filter(Boolean);
  return parts[parts.length - 1] || null;
}

function normalizeNullable(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text || null;
}

function normalizeInt(value, fallback = 0) {
  const text = normalizeNullable(value);
  if (text === null) return fallback;
  const parsed = Number.parseInt(text, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

function normalizeSpecializationList(value) {
  const values = Array.isArray(value)
    ? value
    : String(value || '')
        .split(',')
        .map((item) => item.trim());

  return [...new Set(
    values
      .map((item) => String(item || '').trim())
      .filter(Boolean)
  )];
}

async function ensureDentistSpecializationsTable(conn = pool) {
  await conn.query(`
    CREATE TABLE IF NOT EXISTS dentist_specializations (
      dentist_id INT NOT NULL,
      specialization VARCHAR(100) NOT NULL,
      PRIMARY KEY (dentist_id, specialization),
      FOREIGN KEY (dentist_id) REFERENCES users(id) ON DELETE CASCADE,
      INDEX idx_dentist_specializations_name (specialization)
    )
  `);
}

async function loadDentistSpecializationsByDentistIds(dentistIds = []) {
  const ids = (Array.isArray(dentistIds) ? dentistIds : [])
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0);

  if (ids.length === 0) return new Map();

  await ensureDentistSpecializationsTable();
  const placeholders = ids.map(() => '?').join(',');
  const [rows] = await pool.query(
    `SELECT dentist_id, specialization
     FROM dentist_specializations
     WHERE dentist_id IN (${placeholders})
     ORDER BY specialization ASC`,
    ids
  );

  const byDentist = new Map();
  for (const row of rows) {
    const dentistId = Number(row.dentist_id);
    if (!byDentist.has(dentistId)) byDentist.set(dentistId, []);
    byDentist.get(dentistId).push(row.specialization);
  }

  return byDentist;
}

async function replaceDentistSpecializationsAndServices(dentistId, specializationValues = []) {
  const id = Number(dentistId);
  if (!Number.isInteger(id) || id <= 0) {
    const err = new Error('Invalid dentist id');
    err.statusCode = 400;
    throw err;
  }

  const specializations = normalizeSpecializationList(specializationValues);
  await ensureDentistSpecializationsTable();
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    await conn.query('DELETE FROM dentist_specializations WHERE dentist_id = ?', [id]);
    await conn.query('DELETE FROM dentist_services WHERE dentist_id = ?', [id]);

    if (specializations.length > 0) {
      await conn.query(
        `INSERT INTO dentist_specializations (dentist_id, specialization)
         VALUES ${specializations.map(() => '(?, ?)').join(', ')}`,
        specializations.flatMap((specialization) => [id, specialization])
      );

      const [services] = await conn.query(
        `SELECT id FROM services
         WHERE status = 'Active'
           AND category IN (${specializations.map(() => '?').join(',')})`,
        specializations
      );

      if (services.length > 0) {
        await conn.query(
          `INSERT IGNORE INTO dentist_services (dentist_id, service_id)
           VALUES ${services.map(() => '(?, ?)').join(', ')}`,
          services.flatMap((service) => [id, service.id])
        );
      }
    }

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

function staffPayloadToDb(payload = {}, { allowStatus = false } = {}) {
  const firstName = normalizeNullable(payload.first_name ?? payload.firstName);
  const lastName = normalizeNullable(payload.last_name ?? payload.lastName);

  return {
    branch_id: payload.branch_id ?? payload.branchId ?? null,
    first_name: firstName,
    middle_name: normalizeNullable(payload.middle_name ?? payload.middleName),
    last_name: lastName,
    nickname: normalizeNullable(payload.nickname),
    suffix: normalizeNullable(payload.suffix),
    birthday: normalizeNullable(payload.birthday),
    age: normalizeInt(payload.age, null),
    gender: normalizeNullable(payload.gender),
    civil_status: normalizeNullable(payload.civil_status ?? payload.civilStatus),
    religion: normalizeNullable(payload.religion),
    nationality: normalizeNullable(payload.nationality),
    home_address: normalizeNullable(payload.home_address ?? payload.homeAddress),
    contact_number: normalizeNullable(payload.contact_number ?? payload.contactNumber),
    email: normalizeNullable(payload.email),
    position: normalizeNullable(payload.position),
    specialization: normalizeNullable(payload.specialization),
    work_department: normalizeNullable(payload.work_department ?? payload.workDepartment),
    medical_degree: normalizeNullable(payload.medical_degree ?? payload.medicalDegree),
    license_number: normalizeNullable(payload.license_number ?? payload.licenseNumber),
    years_experience: normalizeInt(payload.years_experience ?? payload.yearsExperience, 0),
    skills: normalizeNullable(payload.skills),
    start_date: normalizeNullable(payload.start_date ?? payload.startDate),
    employment_type: normalizeNullable(payload.employment_type ?? payload.employmentType),
    shift_type: normalizeNullable(payload.shift_type ?? payload.shiftType),
    work_days: Array.isArray(payload.work_days)
      ? payload.work_days.join(', ')
      : normalizeNullable(payload.work_days ?? payload.workDays),
    work_start_time: normalizeNullable(payload.work_start_time ?? payload.workStartTime),
    work_end_time: normalizeNullable(payload.work_end_time ?? payload.workEndTime),
    status: allowStatus ? normalizeNullable(payload.status) : null,
  };
}

async function fetchStaffProfileBy(whereClause, params) {
  const [rows] = await pool.query(
    `SELECT
       sp.*,
       u.role AS user_role,
       b.name AS branch_name,
       b.address AS branch_address,
       GROUP_CONCAT(svc.name ORDER BY svc.name SEPARATOR ', ') AS service_names
     FROM staff_profile sp
     LEFT JOIN users u ON u.id = sp.user_id
     LEFT JOIN branches b ON b.id = sp.branch_id
     LEFT JOIN dentist_services ds ON ds.dentist_id = sp.user_id
     LEFT JOIN services svc ON svc.id = ds.service_id
     WHERE ${whereClause}
     GROUP BY sp.id
     LIMIT 1`,
    params
  );

  if (!rows[0]) return null;

  const mapped = mapStaffProfileRow(rows[0]);
  if (rows[0].user_role === 'dentist' && mapped.userId) {
    try {
      const branchAffiliations = await loadUserBranchAffiliationsByUserIds([mapped.userId]);
      const branchIds = (branchAffiliations.get(Number(mapped.userId)) || [])
        .map((row) => row.branch_id);
      mapped.branchIds = branchIds;
      mapped.additionalBranchIds = branchIds.filter((branchId) => Number(branchId) !== Number(mapped.branchId));
    } catch (_) {
      mapped.branchIds = mapped.branchId ? [Number(mapped.branchId)] : [];
      mapped.additionalBranchIds = [];
    }

    try {
      const schedulesByDentist = await loadDentistScheduleEntriesByDentistIds([mapped.userId]);
      mapped.scheduleEntries = schedulesByDentist.get(Number(mapped.userId)) || [];
    } catch (_) {
      mapped.scheduleEntries = [];
    }

    try {
      const specializationsByDentist = await loadDentistSpecializationsByDentistIds([mapped.userId]);
      const specializations =
        specializationsByDentist.get(Number(mapped.userId)) ||
        normalizeSpecializationList(mapped.workDepartment || mapped.specialization);
      mapped.specializations = specializations;
      if (specializations.length > 0) {
        mapped.specialization = specializations.join(', ');
        mapped.workDepartment = specializations.join(', ');
      }
    } catch (_) {
      mapped.specializations = normalizeSpecializationList(mapped.workDepartment || mapped.specialization);
    }
  }

  return mapped;
}

async function attachSupportingDocuments(profiles) {
  const list = Array.isArray(profiles) ? profiles : [profiles].filter(Boolean);
  const ids = list.map((profile) => Number(profile.profileId || profile.id)).filter(Boolean);
  if (ids.length === 0) return profiles;

  const [rows] = await pool.query(
    `SELECT id, staff_profile_id, file_name, file_url, mime_type, file_size, uploaded_at
     FROM staff_profile_documents
     WHERE staff_profile_id IN (${ids.map(() => '?').join(',')})
     ORDER BY uploaded_at DESC, id DESC`,
    ids
  );

  const byProfile = new Map();
  rows.forEach((row) => {
    const current = byProfile.get(row.staff_profile_id) || [];
    current.push({
      id: row.id,
      file_name: row.file_name,
      file_url: row.file_url,
      mime_type: row.mime_type,
      file_size: row.file_size,
      uploaded_at: row.uploaded_at,
    });
    byProfile.set(row.staff_profile_id, current);
  });

  list.forEach((profile) => {
    profile.supportingDocuments = byProfile.get(Number(profile.profileId || profile.id)) || [];
  });

  return profiles;
}

function parseMultipartJson(req, key, fallback = {}) {
  const value = req.body?.[key];
  if (!value) return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function staffFileUrl(file) {
  return file ? `/uploads/staff/${file.filename}` : null;
}

async function saveStaffDocuments(staffProfileId, files = []) {
  if (!staffProfileId || files.length === 0) return;

  await pool.query(
    `INSERT INTO staff_profile_documents
       (staff_profile_id, file_name, file_url, mime_type, file_size, uploaded_by)
     VALUES ${files.map(() => '(?, ?, ?, ?, ?, ?)').join(', ')}`,
    files.flatMap((file) => [
      staffProfileId,
      file.originalname,
      staffFileUrl(file),
      file.mimetype,
      file.size,
      file.uploadedBy || null,
    ])
  );
}

function parseMaybeJson(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function normalizeStaffBody(body = {}) {
  const normalized = { ...body };
  [
    'branchIds',
    'branch_ids',
    'schedule_entries',
    'specializations',
    'work_days',
    'removeDocumentIds',
    'remove_document_ids',
    'removeProfilePhoto',
    'remove_profile_photo',
  ].forEach((key) => {
    if (normalized[key] !== undefined) {
      normalized[key] = parseMaybeJson(normalized[key], normalized[key]);
    }
  });
  return normalized;
}

async function updateStaffProfile(profileId, payload, { allowBranch = false, allowStatus = false } = {}) {
  const profile = staffPayloadToDb(payload, { allowStatus });

  if (!profile.first_name || !profile.last_name) {
    const err = new Error('First name and last name are required');
    err.statusCode = 400;
    throw err;
  }

  const [existingProfileRows] = await pool.query(
    'SELECT user_id FROM staff_profile WHERE id = ? LIMIT 1',
    [profileId]
  );

  if (existingProfileRows.length === 0) {
    const err = new Error('Staff profile not found');
    err.statusCode = 404;
    throw err;
  }

  const linkedUserId = existingProfileRows[0].user_id;

  if (linkedUserId && profile.email) {
    const [duplicates] = await pool.query(
      'SELECT id FROM users WHERE email = ? AND id <> ? LIMIT 1',
      [profile.email, linkedUserId]
    );

    if (duplicates.length > 0) {
      const err = new Error('Email is already used by another account');
      err.statusCode = 409;
      throw err;
    }
  }

  const fields = [
    'first_name = ?',
    'middle_name = ?',
    'last_name = ?',
    'nickname = ?',
    'suffix = ?',
    'birthday = ?',
    'age = ?',
    'gender = ?',
    'civil_status = ?',
    'religion = ?',
    'nationality = ?',
    'home_address = ?',
    'contact_number = ?',
    'email = ?',
    'position = ?',
    'specialization = ?',
    'work_department = ?',
    'medical_degree = ?',
    'license_number = ?',
    'years_experience = ?',
    'skills = ?',
    'start_date = ?',
    'employment_type = ?',
    'shift_type = ?',
    'work_days = ?',
    'work_start_time = ?',
    'work_end_time = ?',
  ];
  const values = [
    profile.first_name,
    profile.middle_name,
    profile.last_name,
    profile.nickname,
    profile.suffix,
    profile.birthday,
    profile.age,
    profile.gender,
    profile.civil_status,
    profile.religion,
    profile.nationality,
    profile.home_address,
    profile.contact_number,
    profile.email,
    profile.position,
    profile.specialization,
    profile.work_department,
    profile.medical_degree,
    profile.license_number,
    profile.years_experience,
    profile.skills,
    profile.start_date,
    profile.employment_type,
    profile.shift_type,
    profile.work_days,
    profile.work_start_time,
    profile.work_end_time,
  ];

  if (allowBranch && profile.branch_id) {
    fields.push('branch_id = ?');
    values.push(profile.branch_id);
  }

  if (allowStatus && ['Active', 'Inactive', 'Archived'].includes(profile.status)) {
    fields.push('status = ?');
    values.push(profile.status);
  }

  if (payload.profile_photo_url !== undefined) {
    fields.push('profile_photo_url = ?');
    values.push(payload.profile_photo_url || null);
  }

  values.push(profileId);

  const [result] = await pool.query(
    `UPDATE staff_profile SET ${fields.join(', ')} WHERE id = ?`,
    values
  );

  if (result.affectedRows === 0) {
    const err = new Error('Staff profile not found');
    err.statusCode = 404;
    throw err;
  }

  const [profileRows] = await pool.query(
    `SELECT sp.user_id, sp.first_name, sp.middle_name, sp.last_name, sp.email, sp.contact_number
     FROM staff_profile sp
     WHERE sp.id = ?`,
    [profileId]
  );

  const updated = profileRows[0];
  if (updated?.user_id) {
    const fullName = [updated.first_name, updated.middle_name, updated.last_name]
      .filter(Boolean)
      .join(' ');

    await pool.query(
      `UPDATE users
       SET name = ?, email = COALESCE(?, email), phone = ?
       WHERE id = ?`,
      [fullName, updated.email, updated.contact_number || null, updated.user_id]
    );
  }
}

async function issueTokens(user, platform, userAgent) {
  const branches = await loadUserBranches(user.id);

  const accessToken = signAccessToken({
    user_id: user.id,
    role: user.role,
    branches,
  });

  const refreshToken = generateRefreshToken();
  const refreshHash = await hashRefreshToken(refreshToken);
  const expiresAt = refreshTokenExpiryString(platform);

  await pool.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, platform, expires_at, last_used_at, user_agent)
     VALUES (?, ?, ?, ?, NOW(), ?)`,
    [user.id, refreshHash, platform, expiresAt, userAgent || null]
  );

  return { accessToken, refreshToken, branches };
}

function setRefreshCookie(res, token) {
  const maxAge = parseInt(process.env.JWT_REFRESH_WEB_IDLE_MIN, 10) * 60 * 1000;
  res.cookie('refresh_token', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge,
    path: '/api/auth',
  });
}

async function loadBranchesWithStats() {
  const [rows] = await pool.query(
    `SELECT
       b.id,
       b.name,
       b.address,
       b.phone,
       b.contact_person,
       DATE_FORMAT(b.date_opened, '%Y-%m-%d') AS date_opened,
       b.operating_hours,
       CASE
         WHEN b.date_opened IS NULL THEN b.years_active
         ELSE GREATEST(YEAR(CURDATE()) - YEAR(b.date_opened), 0)
       END AS years_active,
       b.status,
       (
         SELECT COUNT(*)
         FROM users u
         JOIN user_branches ub ON ub.user_id = u.id
         WHERE u.role = 'dentist'
           AND u.status = 'Active'
           AND ub.branch_id = b.id
       ) AS dentist_count,
       (
         SELECT COUNT(*)
         FROM services s
       ) AS service_count
     FROM branches b
     ORDER BY b.name ASC`
  );

  return rows;
}

function calculateYearsActive(dateOpened) {
  const openedYear = Number(String(dateOpened || '').slice(0, 4));

  if (!openedYear) {
    return null;
  }

  return String(Math.max(0, new Date().getFullYear() - openedYear));
}

async function loadServices() {
  const [rows] = await pool.query(
    `SELECT
       id,
       name,
       category,
       price,
       duration_min,
       time_buffer_min,
       status
     FROM services
     ORDER BY name ASC`
  );

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    category: row.category || 'General Dentistry',
    price: Number(row.price || 0),
    duration: row.duration_min,
    duration_min: row.duration_min,
    time_buffer_min: Number(row.time_buffer_min ?? 30),
    status: row.status || 'Active',
  }));
}

function isValidServiceText(value) {
  return /^[a-zA-Z\s()\-]+$/.test(String(value || '').trim());
}

router.get('/branches', async (req, res) => {
  try {
    const branches = await loadBranchesWithStats();
    res.json({ branches });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/services', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const services = await loadServices();
    res.json({ services });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

// Returns distinct service categories available at a branch (via dentists assigned there).
// Falls back to all categories when the branch has no dentists with linked services yet.
router.get('/branch-services/:branchId', authenticate, requireRole('admin'), async (req, res) => {
  const branchId = parseInt(req.params.branchId, 10);
  if (!branchId) {
    return res.status(400).json({ message: 'Invalid branch ID' });
  }
  try {
    const [rows] = await pool.query(
      `SELECT DISTINCT s.category
       FROM services s
       JOIN dentist_services ds ON ds.service_id = s.id
       JOIN user_branches ub ON ub.user_id = ds.dentist_id
       WHERE ub.branch_id = ?
         AND s.status = 'Active'
       ORDER BY s.category ASC`,
      [branchId]
    );
    let categories = rows.map((r) => r.category).filter(Boolean);
    if (categories.length === 0) {
      const [allRows] = await pool.query(
        `SELECT DISTINCT category FROM services WHERE status = 'Active' ORDER BY category ASC`
      );
      categories = allRows.map((r) => r.category).filter(Boolean);
    }
    res.json({ categories });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/services', authenticate, requireRole('admin'), async (req, res) => {
  const { name, category, price, duration, duration_min, time_buffer_min, status = 'Active' } = req.body;
  const durationMin = Number(duration_min || duration);
  const bufferMin = Number.isFinite(Number(time_buffer_min)) ? Number(time_buffer_min) : 30;
  const servicePrice = Number(price);

  if (!name || !category || !Number.isFinite(servicePrice) || !Number.isFinite(durationMin) || !status) {
    return res.status(400).json({
      message: 'Service name, category, price, duration, and status are required',
    });
  }

  if (!isValidServiceText(name) || !isValidServiceText(category)) {
    return res.status(400).json({
      message: 'Service name and category can only contain letters, spaces, parentheses, and hyphen',
    });
  }

  if (!['Active', 'Inactive', 'Discontinued'].includes(status)) {
    return res.status(400).json({ message: 'Invalid service status' });
  }
  if (!Number.isFinite(bufferMin) || bufferMin < 0) {
    return res.status(400).json({ message: 'Time buffer must be a non-negative number' });
  }

  try {
    const [result] = await pool.query(
      `INSERT INTO services (name, category, price, duration_min, time_buffer_min, status)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [name, category, servicePrice, durationMin, bufferMin, status]
    );

    const services = await loadServices();
    res.status(201).json({ id: result.insertId, services });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.patch('/services/:id', authenticate, requireRole('admin'), async (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const { name, category, price, duration, duration_min, time_buffer_min, status } = req.body;
  const durationMin = Number(duration_min || duration);
  const bufferMin = Number.isFinite(Number(time_buffer_min)) ? Number(time_buffer_min) : 30;
  const servicePrice = Number(price);

  if (Number.isNaN(id)) {
    return res.status(400).json({ message: 'Invalid service id' });
  }

  if (!name || !category || !Number.isFinite(servicePrice) || !Number.isFinite(durationMin) || !status) {
    return res.status(400).json({
      message: 'Service name, category, price, duration, and status are required',
    });
  }

  if (!isValidServiceText(name) || !isValidServiceText(category)) {
    return res.status(400).json({
      message: 'Service name and category can only contain letters, spaces, parentheses, and hyphen',
    });
  }

  if (!['Active', 'Inactive', 'Discontinued'].includes(status)) {
    return res.status(400).json({ message: 'Invalid service status' });
  }
  if (!Number.isFinite(bufferMin) || bufferMin < 0) {
    return res.status(400).json({ message: 'Time buffer must be a non-negative number' });
  }

  try {
    const [result] = await pool.query(
      `UPDATE services
       SET name = ?,
           category = ?,
           price = ?,
           duration_min = ?,
           time_buffer_min = ?,
           status = ?
       WHERE id = ?`,
      [name, category, servicePrice, durationMin, bufferMin, status, id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Service not found' });
    }

    const services = await loadServices();
    res.json({ services });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/branches', authenticate, requireRole('admin'), async (req, res) => {
  const {
    name,
    address,
    phone,
    contact_person,
    date_opened,
    operating_hours,
    status = 'Active',
  } = req.body;
  const trimmedPhone = String(phone || '').trim();
  const yearsActive = calculateYearsActive(date_opened);

  if (!name || !address || !trimmedPhone || !status) {
    return res.status(400).json({ message: 'This field is required' });
  }

  if (!/^09\d{9}$/.test(trimmedPhone) && !/^\+[1-9]\d{7,14}$/.test(trimmedPhone)) {
    return res.status(400).json({ message: 'Contact number does not match the selected country code.' });
  }

  try {
    const [result] = await pool.query(
      `INSERT INTO branches
       (name, address, phone, contact_person, date_opened, operating_hours, years_active, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name,
        address,
        trimmedPhone,
        contact_person || null,
        date_opened || null,
        operating_hours || null,
        yearsActive,
        status,
      ]
    );

    await pool.query(
      `INSERT IGNORE INTO user_branches (user_id, branch_id, is_primary)
       VALUES (?, ?, FALSE)`,
      [req.user.user_id, result.insertId]
    );

    const branches = await loadBranchesWithStats();
    res.status(201).json({ id: result.insertId, branches });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.patch('/branches/:id', authenticate, requireRole('admin'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const {
    name,
    address,
    phone,
    contact_person,
    date_opened,
    operating_hours,
    status,
  } = req.body;
  const trimmedPhone = String(phone || '').trim();
  const yearsActive = calculateYearsActive(date_opened);

  if (Number.isNaN(id)) {
    return res.status(400).json({ message: 'Invalid branch id' });
  }
  if (!name || !address || !trimmedPhone || !status) {
    return res.status(400).json({ message: 'This field is required' });
  }

  if (!/^09\d{9}$/.test(trimmedPhone) && !/^\+[1-9]\d{7,14}$/.test(trimmedPhone)) {
    return res.status(400).json({ message: 'Contact number does not match the selected country code.' });
  }

  try {
    const [result] = await pool.query(
      `UPDATE branches
       SET name = ?,
           address = ?,
           phone = ?,
           contact_person = ?,
           date_opened = ?,
           operating_hours = ?,
           years_active = ?,
           status = ?
       WHERE id = ?`,
      [
        name,
        address,
        trimmedPhone,
        contact_person || null,
        date_opened || null,
        operating_hours || null,
        yearsActive,
        status,
        id,
      ]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Branch not found' });
    }

    const branches = await loadBranchesWithStats();
    res.json({ branches });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/register/start', async (req, res) => {
  const { email, name, password, phone, branch_id, platform = 'mobile', is_resend = false } = req.body;
  const patientIntake = req.body.patient_intake && typeof req.body.patient_intake === 'object' && !Array.isArray(req.body.patient_intake)
    ? req.body.patient_intake
    : null;
  const patientIntakeJson = patientIntake ? JSON.stringify(patientIntake) : null;
  if (!email || !name || !password) {
    return res.status(400).json({ message: 'Email, name, and password are required' });
  }
  if (String(name).trim().length > 100) {
    return res.status(400).json({ message: 'Name must be 100 characters or fewer.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ message: 'Password must be at least 8 characters' });
  }

  if (!branch_id) {
    return res.status(400).json({ message: 'branch_id is required' });
  }

  if (req.body.patient_intake != null && (!patientIntake || patientIntakeJson.length > 30000)) {
    return res.status(400).json({ message: 'Patient information is invalid or too large.' });
  }

  if (patientIntake) {
    const contact = String(patientIntake.contact_number || '').trim();
    const contactDigits = contact.replace(/\D/g, '');
    const birthday = String(patientIntake.birthday || '');
    const birthdayDate = /^\d{4}-\d{2}-\d{2}$/.test(birthday) ? new Date(`${birthday}T00:00:00Z`) : null;
    const validBirthday = birthdayDate && !Number.isNaN(birthdayDate.getTime()) && birthdayDate.toISOString().slice(0, 10) === birthday && birthdayDate <= new Date();
    const effectiveDate = String(patientIntake.effective_date || '');
    const effectiveDateValue = /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) ? new Date(`${effectiveDate}T00:00:00Z`) : null;
    const validEffectiveDate = !effectiveDate || (effectiveDateValue && !Number.isNaN(effectiveDateValue.getTime()) && effectiveDateValue.toISOString().slice(0, 10) === effectiveDate);
    const ageValue = patientIntake.age == null || patientIntake.age === '' ? null : Number(patientIntake.age);
    if (!patientIntake.first_name || !patientIntake.last_name || !validBirthday ||
        !['Female', 'Male'].includes(patientIntake.gender) ||
        !['Single', 'Married', 'Widowed', 'Divorced', 'Separated'].includes(patientIntake.civil_status) ||
        contactDigits.length < 7 || contactDigits.length > 15 || !/^[+0-9()\s-]+$/.test(contact) ||
        !String(patientIntake.home_address || '').trim() ||
        ageValue === null || !Number.isInteger(ageValue) || ageValue < 0 || ageValue > 130 ||
        !validEffectiveDate) {
      return res.status(400).json({ message: 'Please check the required patient information and correct any invalid values.' });
    }
  }

  const [branchCheck] = await pool.query('SELECT id FROM branches WHERE id = ?', [branch_id]);
  if (branchCheck.length === 0) {
    return res.status(400).json({ message: 'Invalid branch_id' });
  }

  try {
    const normalizedEmail = email.trim().toLowerCase();
    const [existing] = await pool.query('SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1', [normalizedEmail]);
    if (existing.length > 0) {
      return res.status(409).json({ message: 'An account with this email already exists' });
    }

    const [activePendings] = await pool.query(
      `SELECT id, created_at
       FROM pending_registrations
       WHERE LOWER(email) = ? AND intended_role = 'patient' AND expires_at > NOW()
       ORDER BY id DESC LIMIT 1`,
      [normalizedEmail]
    );

    if (is_resend && activePendings.length === 0) {
      return res.status(400).json({
        message: 'Registration session expired. Please start over.',
        resend_attempts_remaining: 0,
      });
    }

    let requestCountBeforeNextOtp = 0;
    if (is_resend) {
      const [recentRequests] = await pool.query(
        `SELECT COUNT(*) AS request_count
         FROM otp_codes
         WHERE LOWER(email) = ?
           AND purpose = 'register'
           AND created_at >= DATE_SUB(?, INTERVAL 30 SECOND)`,
        [normalizedEmail, activePendings[0].created_at]
      );
      requestCountBeforeNextOtp = Number(recentRequests[0]?.request_count || 0);
    }

    const registerOtpRequestLimit = REGISTER_MAX_RESENDS + 1;
    if (platform === 'mobile' && !is_resend) {
      const lockout = await getPatientRegisterLockout(normalizedEmail);
      if (lockout) {
        return res.status(429).json({
          message: patientRegisterCooldownMessage(lockout.cooldownMinutes),
          login_message: patientRegisterCooldownMessage(lockout.cooldownMinutes),
          retry_after_seconds: lockout.retryAfterSeconds,
          cooldown_until: lockout.cooldownUntil,
          locked: true,
        });
      }
    }

    if (requestCountBeforeNextOtp >= registerOtpRequestLimit) {
      return res.status(429).json({
        message: 'OTP resend limit reached. Please wait before requesting another code.',
        retry_after_seconds: REGISTER_COOLDOWN_MINUTES * 60,
        resend_attempts_remaining: 0,
      });
    }

    const code = generateOTP();
    const codeHash = await hashOTP(code);
    const expiresAt = otpExpiryDate();

    await pool.query(
      `UPDATE otp_codes SET consumed_at = NOW()
       WHERE LOWER(email) = ? AND purpose = 'register' AND consumed_at IS NULL`,
      [normalizedEmail]
    );
    await pool.query(
      `INSERT INTO otp_codes (email, code_hash, purpose, expires_at, attempts) VALUES (?, ?, 'register', ?, 0)`,
      [normalizedEmail, codeHash, expiresAt]
    );

    const passwordHash = await bcrypt.hash(password, 10);
    const pendingExpires = toMySQLDateTime(new Date(Date.now() + 30 * 60 * 1000));

    if (is_resend && activePendings.length > 0) {
      await pool.query(
        `UPDATE pending_registrations
         SET name = ?, phone = ?, branch_id = ?, password_hash = ?, patient_intake = ?, expires_at = ?
         WHERE id = ?`,
        [name, phone || null, branch_id, passwordHash, patientIntakeJson, pendingExpires, activePendings[0].id]
      );
    } else {
      await pool.query(`DELETE FROM pending_registrations WHERE LOWER(email) = ? AND intended_role = 'patient'`, [normalizedEmail]);
      await pool.query(
        `INSERT INTO pending_registrations (email, name, phone, branch_id, password_hash, intended_role, expires_at, patient_intake) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [normalizedEmail, name, phone || null, branch_id, passwordHash, 'patient', pendingExpires, patientIntakeJson]
      );
    }

    await sendOTPEmail({ to: normalizedEmail, code, purpose: 'register' });

    res.json({
      message: 'OTP sent. Check your email.',
      resend_attempts_remaining: getRegisterResendsRemaining(requestCountBeforeNextOtp),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/register/verify', async (req, res) => {
  const { email, code, platform = 'mobile' } = req.body;
  if (!email || !code) {
    return res.status(400).json({ message: 'Email and code are required' });
  }

  try {
    const normalizedEmail = email.trim().toLowerCase();
    const [otps] = await pool.query(
      `SELECT * FROM otp_codes
       WHERE LOWER(email) = ? AND purpose = 'register' AND consumed_at IS NULL AND expires_at > NOW()
       ORDER BY id DESC LIMIT 1`,
      [normalizedEmail]
    );
    if (otps.length === 0) {
      return res.status(400).json({ message: 'OTP is invalid' });
    }

    const [activePendings] = await pool.query(
      `SELECT id, created_at
       FROM pending_registrations
       WHERE LOWER(email) = ? AND intended_role = 'patient' AND expires_at > NOW()
       ORDER BY id DESC LIMIT 1`,
      [normalizedEmail]
    );

    const otp = otps[0];
    const maxAttempts = REGISTER_MAX_OTP_ATTEMPTS;
    if (otp.attempts >= maxAttempts) {
      const [recentRequests] = await pool.query(
        `SELECT COUNT(*) AS request_count
         FROM otp_codes
         WHERE LOWER(email) = ?
           AND purpose = 'register'
           AND created_at >= DATE_SUB(?, INTERVAL 30 SECOND)`,
        [normalizedEmail, activePendings[0]?.created_at || otp.created_at]
      );
      const usedAllResends = Number(recentRequests[0]?.request_count || 0) >= REGISTER_MAX_RESENDS + 1;
      await pool.query('UPDATE otp_codes SET consumed_at = NOW() WHERE id = ?', [otp.id]);

      if (platform === 'mobile' && !usedAllResends) {
        return res.status(400).json({
          message: 'OTP verification failed. Please request a new code.',
          code_exhausted: true,
          attempts_remaining: 0,
        });
      }

      const lockout = await getPatientRegisterLockout(normalizedEmail);
      return res.status(429).json({
        message: platform === 'mobile'
          ? 'Too many incorrect attempts. You will be redirected to the login page in 5 seconds.'
          : resetPasswordCooldownMessage(),
        login_message: lockout
          ? patientRegisterCooldownMessage(lockout.cooldownMinutes)
          : patientRegisterCooldownMessage(REGISTER_LOCKOUT_MINUTES),
        retry_after_seconds: lockout?.retryAfterSeconds,
        cooldown_until: lockout?.cooldownUntil,
        cooldown_minutes: lockout?.cooldownMinutes,
        locked: platform === 'mobile',
      });
    }

    const ok = await verifyOTPHash(code, otp.code_hash);
    if (!ok) {
      const nextAttempts = Number(otp.attempts || 0) + 1;
      if (nextAttempts >= maxAttempts) {
        await pool.query('UPDATE otp_codes SET attempts = ?, consumed_at = NOW() WHERE id = ?', [nextAttempts, otp.id]);
        const [recentRequests] = await pool.query(
          `SELECT COUNT(*) AS request_count
           FROM otp_codes
           WHERE LOWER(email) = ?
             AND purpose = 'register'
             AND created_at >= DATE_SUB(?, INTERVAL 30 SECOND)`,
          [normalizedEmail, activePendings[0]?.created_at || otp.created_at]
        );
        const usedAllResends = Number(recentRequests[0]?.request_count || 0) >= REGISTER_MAX_RESENDS + 1;

        if (platform === 'mobile' && usedAllResends) {
          const lockout = await getPatientRegisterLockout(normalizedEmail);
          return res.status(429).json({
            message: 'Too many incorrect attempts. You will be redirected to the login page in 5 seconds.',
            login_message: patientRegisterCooldownMessage(lockout?.cooldownMinutes),
            retry_after_seconds: lockout?.retryAfterSeconds,
            cooldown_until: lockout?.cooldownUntil,
            cooldown_minutes: lockout?.cooldownMinutes,
            locked: true,
          });
        }

        return res.status(400).json({
          message: 'OTP verification failed. Please request a new code.',
          code_exhausted: true,
          attempts_remaining: 0,
        });
      }

      await pool.query('UPDATE otp_codes SET attempts = ? WHERE id = ?', [nextAttempts, otp.id]);
      const attemptsRemaining = maxAttempts - nextAttempts;
      return res.status(400).json({
        message: `Invalid code. You have ${attemptsRemaining} OTP verification attempts remaining.`,
        attempts_remaining: attemptsRemaining,
      });
    }

    const [pendings] = await pool.query(
      `SELECT * FROM pending_registrations
       WHERE email = ? AND intended_role = 'patient' AND expires_at > NOW()
       ORDER BY id DESC LIMIT 1`,
      [normalizedEmail]
    );
    if (pendings.length === 0) {
      return res.status(400).json({ message: 'No pending registration found. Start over.' });
    }
    const pending = pendings[0];

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [result] = await connection.query(
        `INSERT INTO users (role, name, email, password_hash, phone, email_verified)
         VALUES ('patient', ?, ?, ?, ?, TRUE)`,
        [pending.name, normalizedEmail, pending.password_hash, pending.phone]
      );
      const userId = result.insertId;
      const patientBranchId = pending.branch_id;
      let patientIntake = pending.patient_intake || null;
      if (typeof patientIntake === 'string') {
        try {
          patientIntake = JSON.parse(patientIntake);
        } catch {
          patientIntake = null;
        }
      }

      if (patientIntake && typeof patientIntake === 'object' && !Array.isArray(patientIntake)) {
        const fullName = String(patientIntake.full_name || pending.name).trim().slice(0, 100);
        const contact = String(patientIntake.contact_number || pending.phone || '').trim().slice(0, 30);
        const medicalSummary = JSON.stringify({
          medicalHistory: patientIntake.medical_history || {},
          healthConditions: patientIntake.health_conditions || [],
          "women'sHealth": patientIntake.womens_health || {},
        });
        const dentalSummary = JSON.stringify({
          none: Boolean(patientIntake.dental_history_none),
          previousDentist: patientIntake.previous_dentist || '',
          lastDentalVisit: patientIntake.last_dental_visit || '',
        });
        await connection.query(
          `INSERT INTO patient_profile (
             user_id, full_name, email, contact_number, address, birthday, age,
             nationality, occupation, sex, civil_status, medical_conditions, allergies,
             medications, dental_history, intake_data
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            userId,
            fullName,
            normalizedEmail,
            contact,
            String(patientIntake.home_address || '').trim().slice(0, 255),
            patientIntake.birthday || null,
            patientIntake.age === '' || patientIntake.age == null ? null : Number(patientIntake.age),
            String(patientIntake.nationality || '').trim().slice(0, 100) || null,
            String(patientIntake.occupation || '').trim().slice(0, 100) || null,
            patientIntake.gender || null,
            patientIntake.civil_status,
            medicalSummary,
            JSON.stringify(patientIntake.allergies || []),
            JSON.stringify(patientIntake.medications || {}),
            dentalSummary,
            JSON.stringify(patientIntake),
          ]
        );
      }

      if (patientBranchId) {
        await connection.query(
          'UPDATE users SET home_branch_id = ? WHERE id = ?',
          [patientBranchId, userId]
        );
        await connection.query(
          'INSERT INTO user_branches (user_id, branch_id) VALUES (?, ?)',
          [userId, patientBranchId]
        );
      }

      await connection.query(`DELETE FROM pending_registrations WHERE LOWER(email) = ?`, [normalizedEmail]);
      await connection.query('UPDATE otp_codes SET consumed_at = NOW() WHERE id = ?', [otp.id]);
      await connection.commit();
    } catch (transactionError) {
      await connection.rollback();
      throw transactionError;
    } finally {
      connection.release();
    }

    res.json({
      message: 'Registration successful. Please log in.',
      email: normalizedEmail,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});


router.post('/login', async (req, res) => {
  const { email, password } = req.body;
  const platform = String(req.body.platform || 'mobile').toLowerCase();

  if (!email || !password) {
    return res.status(400).json({ message: 'Email and password are required' });
  }

  if (!['web', 'mobile'].includes(platform)) {
    return res.status(400).json({ message: 'Invalid platform' });
  }

  const normalizedEmail = String(email).trim().toLowerCase();

  try {
    const [users] = await pool.query(
      `SELECT u.id, u.role, u.name, u.email, u.password_hash, u.status,
              u.must_change_password, u.email_verified, u.home_branch_id,
              u.created_at, u.failed_login_attempts, u.login_lockout_until,
              u.login_lockout_duration_min, b.address AS home_branch_address
       FROM users u
       LEFT JOIN branches b ON b.id = u.home_branch_id
       WHERE LOWER(u.email) = ?`,
      [normalizedEmail]
    );

    if (users.length === 0) {
      return res.status(401).json({ message: 'Incorrect email or password.' });
    }

    const user = users[0];
    const userAgent = req.headers['user-agent'];
    const deviceBrowser = parseDeviceBrowser(
      userAgent,
      platform,
      req.headers['x-app-os']
    );

    const logAuthActivity = async ({
      action,
      status,
      description,
      importantDetails,
    }) => {
      try {
        await pool.query(
          `INSERT INTO audit_logs
            (user_id, action, device_browser, log_status, details)
           VALUES (?, ?, ?, ?, ?)`,
          [
            user.id,
            action,
            deviceBrowser || null,
            status,
            JSON.stringify({
              description,
              importantDetails,
              platform,
            }),
          ]
        );
      } catch (auditError) {
        console.error('[login audit log]', auditError);
      }
    };

    const lockedUntil = user.login_lockout_until
      ? new Date(user.login_lockout_until)
      : null;

    if (
      user.role === 'patient' &&
      lockedUntil &&
      lockedUntil.getTime() > Date.now()
    ) {
      const activeLockout = await normalizeActiveMobileLoginLockout(
        user,
        lockedUntil
      );

      const remainingMinutes = Math.max(
        1,
        Math.ceil(activeLockout.remainingSeconds / 60)
      );

      return res.status(423).json({
        message: loginLockoutMessage(remainingMinutes),
        locked: true,
        lockout_until: activeLockout.lockedUntil,
        retry_after_seconds: activeLockout.remainingSeconds,
      });
    }

    if (
      user.role === 'patient' &&
      lockedUntil &&
      lockedUntil.getTime() <= Date.now()
    ) {
      user.failed_login_attempts = 0;

      await pool.query(
        `UPDATE users
         SET failed_login_attempts = 0,
             login_lockout_until = NULL
         WHERE id = ?`,
        [user.id]
      );
    }

    if (platform === 'mobile' && user.role !== 'patient') {
      return res.status(403).json({
        message: 'Staff log in via the web app',
      });
    }

    if (platform === 'web' && user.role === 'patient') {
      return res.status(403).json({
        message: 'Patients use the mobile app to log in',
      });
    }

    const passwordIsValid = await bcrypt.compare(
      password,
      user.password_hash
    );

    if (!passwordIsValid) {
      await logAuthActivity({
        action: 'login_failed',
        status: 'failed',
        description: 'Failed login attempt due to an incorrect password.',
        importantDetails: 'Incorrect password',
      });

      if (user.role !== 'patient') {
        return res.status(401).json({
          message: 'Incorrect email or password.',
        });
      }

      const nextAttempts = Number(user.failed_login_attempts || 0) + 1;

      if (nextAttempts >= LOGIN_MAX_FAILED_ATTEMPTS) {
        const lockoutMinutes = getNextLoginLockoutMinutes(user);
        const lockedUntilNext = new Date(
          Date.now() + lockoutMinutes * 60 * 1000
        );

        await pool.query(
          `UPDATE users
           SET failed_login_attempts = ?,
               login_lockout_until = ?,
               login_lockout_duration_min = ?
           WHERE id = ?`,
          [
            nextAttempts,
            toMySQLDateTime(lockedUntilNext),
            lockoutMinutes + LOGIN_LOCKOUT_INCREMENT_MINUTES,
            user.id,
          ]
        );

        return res.status(423).json({
          message: loginLockoutMessage(lockoutMinutes),
          locked: true,
          lockout_until: lockedUntilNext,
          retry_after_seconds: lockoutMinutes * 60,
        });
      }

      await pool.query(
        `UPDATE users
         SET failed_login_attempts = ?,
             login_lockout_until = NULL
         WHERE id = ?`,
        [nextAttempts, user.id]
      );

      return res.status(401).json({
        message: 'Incorrect email or password.',
        attempts_remaining: LOGIN_MAX_FAILED_ATTEMPTS - nextAttempts,
      });
    }

    if (user.status !== 'Active') {
      return res.status(403).json({
        message: 'Account is inactive',
      });
    }

    if (user.role === 'patient' && !user.email_verified) {
      return res.status(403).json({
        message: 'Email not verified. Please complete registration.',
      });
    }

    if (user.role === 'patient') {
      await pool.query(
        `UPDATE users
         SET failed_login_attempts = 0,
             login_lockout_until = NULL,
             login_lockout_duration_min = ?
         WHERE id = ?`,
        [getLoginDefaultLockoutMinutes(user), user.id]
      );
    }

    const { accessToken, refreshToken, branches } = await issueTokens(
      user,
      platform,
      userAgent
    );

    if (platform === 'web') {
      setRefreshCookie(res, refreshToken);
    }

    await logAuthActivity({
      action: 'login_success',
      status: 'success',
      description: 'Successfully logged in',
      importantDetails: 'Staff account login',
    });

    return res.json({
      accessToken,
      refreshToken: platform === 'mobile' ? refreshToken : undefined,
      user: {
        id: user.id,
        role: user.role,
        name: user.name,
        email: user.email,
        home_branch_id: user.home_branch_id || null,
        home_branch_city: extractCity(user.home_branch_address),
        branches,
        must_change_password: !!user.must_change_password,
        created_at: user.created_at,
      },
    });
  } catch (err) {
    console.error('[login]', err);
    return res.status(500).json({ message: 'Server error' });
  }
});

router.post('/refresh', async (req, res) => {
  const platform = req.body.platform || (req.cookies?.refresh_token ? 'web' : 'mobile');
  const submittedToken = platform === 'web' ? req.cookies?.refresh_token : req.body.refreshToken;
  if (!submittedToken) {
    return res.status(401).json({ message: 'No refresh token provided' });
  }

  try {
    const [tokens] = await pool.query(
      `SELECT id, user_id, token_hash FROM refresh_tokens
       WHERE platform = ? AND revoked_at IS NULL AND expires_at > NOW()`,
      [platform]
    );

    let matched = null;
    for (const t of tokens) {
      if (await verifyRefreshTokenHash(submittedToken, t.token_hash)) {
        matched = t;
        break;
      }
    }
    if (!matched) {
      return res.status(401).json({ message: 'Invalid or expired refresh token' });
    }

    const [users] = await pool.query(
      'SELECT id, role, status, home_branch_id FROM users WHERE id = ?',
      [matched.user_id]
    );
    if (users.length === 0) {
      return res.status(401).json({ message: 'User not found' });
    }
    const user = users[0];

    if (user.status !== 'Active') {
      await pool.query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = ?', [matched.id]);
      return res.status(403).json({ message: 'Account is inactive' });
    }

    await pool.query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = ?', [matched.id]);
    const { accessToken, refreshToken, branches } = await issueTokens(user, platform, req.headers['user-agent']);

    if (platform === 'web') setRefreshCookie(res, refreshToken);

    res.json({
      accessToken,
      refreshToken: platform === 'mobile' ? refreshToken : undefined,
      user: {
        id: user.id,
        role: user.role,
        home_branch_id: user.home_branch_id || null,
        branches,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/logout', authenticate, async (req, res) => {
  const platform = String(
    req.body?.platform || (req.cookies?.refresh_token ? 'web' : 'mobile')
  ).trim().toLowerCase();

  if (!['web', 'mobile'].includes(platform)) {
    return res.status(400).json({ message: 'Invalid platform' });
  }

  // issueTokens() signs the access token with the user_id claim.
  const userId = Number(req.user?.user_id || req.user?.id);

  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(401).json({ message: 'Not authenticated' });
  }

  const submittedToken = platform === 'web'
    ? req.cookies?.refresh_token
    : req.body?.refreshToken;

  try {
    const deviceBrowser = parseDeviceBrowser(
      req.headers['user-agent'],
      platform,
      req.headers['x-app-os']
    );

    // Confirm this is a staff account before creating a staff audit entry.
    const [users] = await pool.query(
      `SELECT id, role FROM users WHERE id = ? LIMIT 1`,
      [userId]
    );

    if (!users.length) {
      return res.status(401).json({ message: 'User not found' });
    }

    const userRole = String(users[0].role || '').trim().toLowerCase();

    if (!['admin', 'dentist', 'receptionist'].includes(userRole)) {
      return res.status(403).json({ message: 'Staff account required' });
    }

    // Write the audit row before attempting refresh-token revocation.
    const [auditResult] = await pool.query(
      `INSERT INTO audit_logs
        (user_id, action, device_browser, log_status, details)
       VALUES (?, 'logout', ?, 'success', ?)`,
      [
        userId,
        String(deviceBrowser || '').slice(0, 120) || null,
        JSON.stringify({
          description: 'Successfully logged out',
          importantDetails: 'Staff account logout',
          platform,
          logout_type: 'manual',
        }),
      ]
    );

    // Revoke only the submitted refresh token. A revoke failure does not
    // undo the audit record that has already been written.
    if (submittedToken) {
      try {
        const [tokens] = await pool.query(
          `SELECT id, token_hash
           FROM refresh_tokens
           WHERE user_id = ?
             AND platform = ?
             AND revoked_at IS NULL`,
          [userId, platform]
        );

        for (const token of tokens) {
          if (await verifyRefreshTokenHash(submittedToken, token.token_hash)) {
            await pool.query(
              `UPDATE refresh_tokens
               SET revoked_at = NOW()
               WHERE id = ? AND user_id = ? AND platform = ?`,
              [token.id, userId, platform]
            );
            break;
          }
        }
      } catch (tokenError) {
        console.error('[logout refresh-token revoke]', tokenError);
      }
    }

    if (platform === 'web') {
      res.clearCookie('refresh_token', {
        path: '/api/auth',
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
      });
    }

    return res.json({
      message: 'Logged out',
      audit_logged: Boolean(auditResult?.insertId),
      audit_id: auditResult?.insertId || null,
    });
  } catch (err) {
    console.error('[logout audit logging]', err);
    return res.status(500).json({
      message: 'Unable to complete logout. Audit logging failed.',
    });
  }
});

router.post('/check-email', async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ message: 'Email is required' });

  const normalizedEmail = email.trim().toLowerCase();
  const allowedRoles = ['admin', 'dentist', 'receptionist'];

  try {
    const [users] = await pool.query(
      'SELECT id, role FROM users WHERE LOWER(email) = ? LIMIT 1',
      [normalizedEmail]
    );

    if (users.length === 0 || !allowedRoles.includes(users[0].role)) {
      return res.status(404).json({ message: 'Email does not exist' });
    }

    const role = users[0].role.charAt(0).toUpperCase() + users[0].role.slice(1);
    res.json({ role });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/forgot-password', async (req, res) => {
  const { email, platform = 'web', is_resend = false, reset_flow_started_at } = req.body;

  if (!email) {
    return res.status(400).json({ message: 'Email is required' });
  }

  try {
    const normalizedEmail = email.trim().toLowerCase();

    const [users] = await pool.query(
      'SELECT id, role FROM users WHERE LOWER(email) = ? LIMIT 1',
      [normalizedEmail]
    );

    const allowedRoles = ['admin', 'dentist', 'receptionist'];

    if (users.length === 0) {
      if (platform === 'mobile') {
        return res.status(404).json({ message: 'Email Address does not exist.' });
      }

      return res.json({
        message: 'If an account exists, an OTP has been sent.',
      });
    }

    if (platform === 'web' && !allowedRoles.includes(users[0].role)) {
      return res.status(404).json({ message: 'Email does not exist' });
    }

    const resetFlowStartedAt = is_resend && reset_flow_started_at
      ? new Date(reset_flow_started_at)
      : new Date();
    const resetFlowStartedAtSql = toMySQLDateTime(
      Number.isNaN(resetFlowStartedAt.getTime()) ? new Date() : resetFlowStartedAt
    );
    let requestCountBeforeNextOtp = 0;

    if (is_resend) {
      requestCountBeforeNextOtp = await countResetPasswordOtpRequests(
        normalizedEmail,
        resetFlowStartedAtSql
      );
    }

    const resetOtpRequestLimit = RESET_PASSWORD_MAX_RESENDS + 1;
    if (requestCountBeforeNextOtp >= resetOtpRequestLimit) {
      return res.status(429).json({
        message: 'OTP resend limit reached. Please wait before requesting another code.',
        retry_after_seconds: RESET_PASSWORD_COOLDOWN_MINUTES * 60,
        resend_attempts_remaining: 0,
      });
    }

    const code = generateOTP();
    const codeHash = await hashOTP(code);
    const expiresAt = otpExpiryDate();

    await pool.query(
      `UPDATE otp_codes 
       SET consumed_at = NOW()
       WHERE LOWER(email) = ? 
       AND purpose = 'reset_password' 
       AND consumed_at IS NULL`,
      [normalizedEmail]
    );

    await pool.query(
      `INSERT INTO otp_codes (email, code_hash, purpose, expires_at) 
       VALUES (?, ?, 'reset_password', ?)`,
      [normalizedEmail, codeHash, expiresAt]
    );

    await sendOTPEmail({
      to: normalizedEmail,
      code,
      purpose: 'reset_password',
    });

    res.json({
      message: 'OTP has been sent to your email.',
      email: normalizedEmail,
      resend_attempts_remaining: getResetPasswordResendsRemaining(requestCountBeforeNextOtp),
      reset_flow_started_at: resetFlowStartedAtSql,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/reset-password/verify', async (req, res) => {
  const { email, code, reset_flow_started_at } = req.body;
  if (!email || !code) {
    return res.status(400).json({ message: 'Email and code are required' });
  }

  try {
    const normalizedEmail = email.trim().toLowerCase();
    const [otps] = await pool.query(
      `SELECT * FROM otp_codes
       WHERE email = ? AND purpose = 'reset_password' AND consumed_at IS NULL AND expires_at > NOW()
       ORDER BY id DESC LIMIT 1`,
      [normalizedEmail]
    );

    if (otps.length === 0) {
      return res.status(400).json({ message: 'OTP is invalid' });
    }

    const otp = otps[0];
    const maxAttempts = RESET_PASSWORD_MAX_OTP_ATTEMPTS;
    const resetFlowStartedAt = reset_flow_started_at ? new Date(reset_flow_started_at) : null;
    const resetFlowStartedAtSql = resetFlowStartedAt && !Number.isNaN(resetFlowStartedAt.getTime())
      ? toMySQLDateTime(resetFlowStartedAt)
      : null;
    if (otp.attempts >= maxAttempts) {
      const usedAllResends =
        (await countResetPasswordOtpRequests(normalizedEmail, resetFlowStartedAtSql)) >=
        RESET_PASSWORD_MAX_RESENDS + 1;
      await pool.query('UPDATE otp_codes SET consumed_at = NOW() WHERE id = ?', [otp.id]);
      if (!usedAllResends) {
        return res.status(400).json({
          message: 'OTP verification failed. Please request a new code.',
          code_exhausted: true,
          attempts_remaining: 0,
        });
      }

      return res.status(429).json({
        message: 'OTP verification failed. Too many incorrect attempts. You will be redirected to the login page in 5 seconds.',
        login_message: resetPasswordMobileLoginMessage(),
        login_retry_after_seconds: resetPasswordMobileLoginRetrySeconds(),
        retry_after_seconds: RESET_PASSWORD_COOLDOWN_MINUTES * 60,
        cooldown_until: new Date(Date.now() + RESET_PASSWORD_COOLDOWN_MINUTES * 60 * 1000),
        locked: true,
      });
    }

    const ok = await verifyOTPHash(code, otp.code_hash);
    if (!ok) {
      const nextAttempts = Number(otp.attempts || 0) + 1;
      if (nextAttempts >= maxAttempts) {
        const usedAllResends =
          (await countResetPasswordOtpRequests(normalizedEmail, resetFlowStartedAtSql)) >=
          RESET_PASSWORD_MAX_RESENDS + 1;

        await pool.query('UPDATE otp_codes SET attempts = ?, consumed_at = NOW() WHERE id = ?', [nextAttempts, otp.id]);
        if (!usedAllResends) {
          return res.status(400).json({
            message: 'OTP verification failed. Please request a new code.',
            code_exhausted: true,
            attempts_remaining: 0,
          });
        }

        return res.status(429).json({
          message: 'OTP verification failed. Too many incorrect attempts. You will be redirected to the login page in 5 seconds.',
          login_message: resetPasswordMobileLoginMessage(),
          login_retry_after_seconds: resetPasswordMobileLoginRetrySeconds(),
          retry_after_seconds: RESET_PASSWORD_COOLDOWN_MINUTES * 60,
          cooldown_until: new Date(Date.now() + RESET_PASSWORD_COOLDOWN_MINUTES * 60 * 1000),
          locked: true,
        });
      }

      await pool.query('UPDATE otp_codes SET attempts = ? WHERE id = ?', [nextAttempts, otp.id]);
      const attemptsRemaining = maxAttempts - nextAttempts;
      return res.status(400).json({
        message: `Invalid code. You have ${attemptsRemaining} OTP verification attempts remaining.`,
        attempts_remaining: attemptsRemaining,
      });
    }

    res.json({ message: 'OTP verified.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/reset-password', async (req, res) => {
  const { email, code, newPassword } = req.body;
  if (!email || !code || !newPassword) {
    return res.status(400).json({ message: 'Email, code, and new password are required' });
  }
  if (!/^[a-zA-Z0-9]+$/.test(newPassword)) {
    return res.status(400).json({ message: 'Password must not contain special characters' });
  }
  if (newPassword.length < 8 || !/[a-zA-Z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
    return res.status(400).json({ message: 'Password must be at least 8 characters and contain a letter and number' });
  }

  try {
    const [otps] = await pool.query(
      `SELECT * FROM otp_codes
       WHERE email = ? AND purpose = 'reset_password' AND consumed_at IS NULL AND expires_at > NOW()
       ORDER BY id DESC LIMIT 1`,
      [email]
    );
    if (otps.length === 0) {
      return res.status(400).json({ message: 'OTP is invalid' });
    }
    const otp = otps[0];
    const maxAttempts = RESET_PASSWORD_MAX_OTP_ATTEMPTS;
    if (otp.attempts >= maxAttempts) {
      await pool.query('UPDATE otp_codes SET consumed_at = NOW() WHERE id = ?', [otp.id]);
      return res.status(429).json({ message: resetPasswordCooldownMessage() });
    }

    const ok = await verifyOTPHash(code, otp.code_hash);
    if (!ok) {
      const nextAttempts = Number(otp.attempts || 0) + 1;
      if (nextAttempts >= maxAttempts) {
        await pool.query('UPDATE otp_codes SET attempts = ?, consumed_at = NOW() WHERE id = ?', [nextAttempts, otp.id]);
        return res.status(429).json({ message: resetPasswordCooldownMessage() });
      }

      await pool.query('UPDATE otp_codes SET attempts = ? WHERE id = ?', [nextAttempts, otp.id]);
      return res.status(400).json({ message: 'Invalid code' });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    await pool.query(
      'UPDATE users SET password_hash = ?, must_change_password = FALSE WHERE email = ?',
      [passwordHash, email]
    );
    await pool.query('UPDATE otp_codes SET consumed_at = NOW() WHERE id = ?', [otp.id]);
    await pool.query(
      `UPDATE refresh_tokens SET revoked_at = NOW()
       WHERE user_id = (SELECT id FROM users WHERE email = ?) AND revoked_at IS NULL`,
      [email]
    );

    const [resetUser] = await pool.query('SELECT id FROM users WHERE email = ? LIMIT 1', [email]);
    if (resetUser.length > 0) {
      const appOs = req.headers['x-app-os'];
      const resetPlatform = req.body.platform || (appOs ? 'mobile' : 'web');
      const resetDeviceBrowser = parseDeviceBrowser(req.headers['user-agent'], resetPlatform, appOs);
      pool.query(
        `INSERT INTO audit_logs (user_id, action, device_browser, log_status) VALUES (?, 'password_changed', ?, 'success')`,
        [resetUser[0].id, resetDeviceBrowser]
      ).catch(() => {});
    }

    res.json({ message: 'Password reset successful. Please log in.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/admin-register/start', async (req, res) => {
  const { email, name, password } = req.body;
  if (!email || !name || !password) {
    return res.status(400).json({ message: 'Email, name, and password are required' });
  }
  if (!/^[a-zA-Z0-9]+$/.test(password)) {
    return res.status(400).json({ message: 'Password must not contain special characters' });
  }
  if (password.length < 8 || !/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    return res.status(400).json({ message: 'Password must be at least 8 characters and contain a letter and number' });
  }

  try {
    const normalizedEmail = email.trim().toLowerCase();
    const [admins] = await pool.query(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`);
    if (admins.length > 0) {
      return res.status(403).json({ message: 'An admin already exists. Contact your existing admin.' });
    }

    const [existing] = await pool.query('SELECT id FROM users WHERE LOWER(email) = ?', [normalizedEmail]);
    if (existing.length > 0) {
      return res.status(409).json({ message: 'Email already registered' });
    }

    const [cooldowns] = await pool.query(
      `SELECT
         TIMESTAMPDIFF(SECOND, NOW(), DATE_ADD(consumed_at, INTERVAL ? MINUTE)) AS retry_after_seconds,
         DATE_ADD(consumed_at, INTERVAL ? MINUTE) AS cooldown_until
       FROM otp_codes
       WHERE LOWER(email) = ?
         AND purpose = 'register'
         AND attempts >= ?
         AND consumed_at IS NOT NULL
         AND consumed_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)
         AND (
           SELECT COUNT(*)
           FROM otp_codes req
           WHERE LOWER(req.email) = LOWER(otp_codes.email)
             AND req.purpose = 'register'
             AND req.created_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)
         ) >= ?
       ORDER BY consumed_at DESC
       LIMIT 1`,
      [
        ADMIN_REGISTER_COOLDOWN_MINUTES,
        ADMIN_REGISTER_COOLDOWN_MINUTES,
        normalizedEmail,
        ADMIN_REGISTER_MAX_OTP_ATTEMPTS,
        ADMIN_REGISTER_COOLDOWN_MINUTES,
        ADMIN_REGISTER_COOLDOWN_MINUTES,
        ADMIN_REGISTER_MAX_RESENDS + 1,
      ]
    );

    if (cooldowns.length > 0) {
      const retryAfterSeconds = Math.max(0, Number(cooldowns[0].retry_after_seconds || 0));
      return res.status(429).json({
        message: adminRegisterCooldownMessage(),
        retry_after_seconds: retryAfterSeconds,
        cooldown_until: cooldowns[0].cooldown_until,
      });
    }

    const [recentRequests] = await pool.query(
      `SELECT COUNT(*) AS request_count
       FROM otp_codes
       WHERE LOWER(email) = ?
         AND purpose = 'register'
         AND created_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)`,
      [normalizedEmail, ADMIN_REGISTER_COOLDOWN_MINUTES]
    );
    const adminOtpRequestLimit = ADMIN_REGISTER_MAX_RESENDS + 1;
    if (Number(recentRequests[0]?.request_count || 0) >= adminOtpRequestLimit) {
      return res.status(429).json({
        message: 'OTP resend limit reached. Please wait before requesting another code.',
        retry_after_seconds: ADMIN_REGISTER_COOLDOWN_MINUTES * 60,
      });
    }

    const code = generateOTP();
    const codeHash = await hashOTP(code);
    const expiresAt = otpExpiryDate();

    await pool.query(
      `UPDATE otp_codes SET consumed_at = NOW()
       WHERE email = ? AND purpose = 'register' AND consumed_at IS NULL`,
      [normalizedEmail]
    );
    await pool.query(
      `INSERT INTO otp_codes (email, code_hash, purpose, expires_at) VALUES (?, ?, 'register', ?)`,
      [normalizedEmail, codeHash, expiresAt]
    );

    const passwordHash = await bcrypt.hash(password, 10);
    const pendingExpires = toMySQLDateTime(new Date(Date.now() + 30 * 60 * 1000));

    await pool.query(`DELETE FROM pending_registrations WHERE email = ? AND intended_role = 'admin'`, [normalizedEmail]);
    await pool.query(
      `INSERT INTO pending_registrations (email, name, password_hash, intended_role, expires_at)
       VALUES (?, ?, ?, 'admin', ?)`,
      [normalizedEmail, name, passwordHash, pendingExpires]
    );

    await sendOTPEmail({ to: normalizedEmail, code, purpose: 'register' });
    res.json({ message: 'OTP sent. Check your email.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/admin-register/verify', async (req, res) => {
  const { email, code, platform = 'web' } = req.body;
  if (!email || !code) return res.status(400).json({ message: 'Email and code are required' });

  try {
    const normalizedEmail = email.trim().toLowerCase();
    const [otps] = await pool.query(
      `SELECT * FROM otp_codes
       WHERE email = ? AND purpose = 'register' AND consumed_at IS NULL AND expires_at > NOW()
       ORDER BY id DESC LIMIT 1`,
      [normalizedEmail]
    );
    if (otps.length === 0) return res.status(400).json({ message: 'OTP is invalid' });
    const otp = otps[0];
    const maxAttempts = ADMIN_REGISTER_MAX_OTP_ATTEMPTS;
    if (otp.attempts >= maxAttempts) {
      const [recentRequests] = await pool.query(
        `SELECT COUNT(*) AS request_count
         FROM otp_codes
         WHERE LOWER(email) = ?
           AND purpose = 'register'
           AND created_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)`,
        [normalizedEmail, ADMIN_REGISTER_COOLDOWN_MINUTES]
      );
      const usedAllResends = Number(recentRequests[0]?.request_count || 0) >= ADMIN_REGISTER_MAX_RESENDS + 1;
      await pool.query('UPDATE otp_codes SET consumed_at = NOW() WHERE id = ?', [otp.id]);
      if (!usedAllResends) {
        return res.status(400).json({
          message: 'OTP verification failed. Please request a new code.',
          code_exhausted: true,
        });
      }

      return res.status(429).json({
        message: 'OTP verification failed. Too many incorrect attempts. You will be redirected to the login page in 5 seconds.',
        retry_after_seconds: ADMIN_REGISTER_COOLDOWN_MINUTES * 60,
        cooldown_until: new Date(Date.now() + ADMIN_REGISTER_COOLDOWN_MINUTES * 60 * 1000),
        locked: true,
      });
    }

    const ok = await verifyOTPHash(code, otp.code_hash);
    if (!ok) {
      const nextAttempts = Number(otp.attempts || 0) + 1;
      if (nextAttempts >= maxAttempts) {
        const [recentRequests] = await pool.query(
          `SELECT COUNT(*) AS request_count
           FROM otp_codes
           WHERE LOWER(email) = ?
             AND purpose = 'register'
             AND created_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)`,
          [normalizedEmail, ADMIN_REGISTER_COOLDOWN_MINUTES]
        );
        const usedAllResends = Number(recentRequests[0]?.request_count || 0) >= ADMIN_REGISTER_MAX_RESENDS + 1;

        await pool.query('UPDATE otp_codes SET attempts = ?, consumed_at = NOW() WHERE id = ?', [nextAttempts, otp.id]);
        if (!usedAllResends) {
          return res.status(400).json({
            message: 'OTP verification failed. Please request a new code.',
            code_exhausted: true,
          });
        }

        return res.status(429).json({
          message: 'OTP verification failed. Too many incorrect attempts. You will be redirected to the login page in 5 seconds.',
          retry_after_seconds: ADMIN_REGISTER_COOLDOWN_MINUTES * 60,
          cooldown_until: new Date(Date.now() + ADMIN_REGISTER_COOLDOWN_MINUTES * 60 * 1000),
          locked: true,
        });
      }

      await pool.query('UPDATE otp_codes SET attempts = ? WHERE id = ?', [nextAttempts, otp.id]);
      return res.status(400).json({ message: 'Invalid code' });
    }

    const [pendings] = await pool.query(
      `SELECT * FROM pending_registrations
       WHERE email = ? AND intended_role = 'admin' AND expires_at > NOW()
       ORDER BY id DESC LIMIT 1`,
      [normalizedEmail]
    );
    if (pendings.length === 0) return res.status(400).json({ message: 'No pending registration. Start over.' });
    const pending = pendings[0];

    const [result] = await pool.query(
      `INSERT INTO users (role, name, email, password_hash, email_verified)
       VALUES ('admin', ?, ?, ?, TRUE)`,
      [pending.name, normalizedEmail, pending.password_hash]
    );
    const userId = result.insertId;

    await pool.query(`DELETE FROM pending_registrations WHERE email = ?`, [normalizedEmail]);

    const [branches] = await pool.query('SELECT id FROM branches');
    for (const b of branches) {
      await pool.query(
        `INSERT INTO user_branches (user_id, branch_id, is_primary) VALUES (?, ?, ?)`,
        [userId, b.id, false]
      );
    }

    await pool.query('UPDATE otp_codes SET consumed_at = NOW() WHERE id = ?', [otp.id]);

    const user = { id: userId, role: 'admin' };
    const { accessToken, refreshToken, branches: userBranches } = await issueTokens(user, platform, req.headers['user-agent']);
    setRefreshCookie(res, refreshToken);

    res.json({
      accessToken,
      user: { id: userId, role: 'admin', name: pending.name, email: normalizedEmail, branches: userBranches },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/users', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT
         u.id,
         u.name,
         u.email,
         u.role,
         u.home_branch_id,
         u.status AS account_status,
         u.created_at,
         u.must_change_password,
         sp.status AS staff_status,
         sp.staff_type,
         sp.branch_id,
         b.name AS branch_name,
         b.address AS branch_address
       FROM users u
       LEFT JOIN staff_profile sp ON sp.user_id = u.id
       LEFT JOIN branches b ON b.id = COALESCE(sp.branch_id, u.home_branch_id)
       ORDER BY u.created_at DESC`
    );

    res.json({
      users: rows.map((row) => ({
        id: row.id,
        fullName: row.name,
        email: row.email,
        role: row.role.charAt(0).toUpperCase() + row.role.slice(1),
        branch_id: row.branch_id || row.home_branch_id,
        branch_name: row.branch_name,
        branch_address: row.branch_address,
        created: row.created_at,
        status: row.account_status || 'Active',
        must_change_password: !!row.must_change_password,
      })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/users', authenticate, requireRole('admin'), async (req, res) => {
  const { fullName, email, role, branch_id, password, status = 'Active' } = req.body;
  const normalizedRole = String(role || '').toLowerCase();
  const temporaryPassword = String(password || '').trim();

  if (!fullName || !email || !normalizedRole) {
    return res.status(400).json({ message: 'Full name, email, and access role are required' });
  }
  if (!['admin', 'dentist', 'receptionist', 'patient'].includes(normalizedRole)) {
    return res.status(400).json({ message: 'Invalid access role' });
  }
  if (['dentist', 'receptionist', 'patient'].includes(normalizedRole) && !branch_id) {
    return res.status(400).json({ message: 'Branch is required for this role' });
  }
  if (!['Active', 'Inactive'].includes(status)) {
    return res.status(400).json({ message: 'Invalid account status' });
  }
  if (!temporaryPassword) {
    return res.status(400).json({ message: 'Password is required' });
  }

  try {
    const [existing] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
    if (existing.length > 0) {
      return res.status(409).json({ message: 'Email already in use' });
    }

    const passwordHash = await bcrypt.hash(temporaryPassword, 10);
    const homeBranchId = branch_id || null;

    const [result] = await pool.query(
      `INSERT INTO users (role, home_branch_id, name, email, password_hash, status, email_verified, must_change_password)
       VALUES (?, ?, ?, ?, ?, ?, TRUE, ?)`,
      [normalizedRole, homeBranchId, fullName, email, passwordHash, status, false]
    );

    if (homeBranchId) {
      await pool.query(
        `INSERT INTO user_branches (user_id, branch_id, is_primary)
         VALUES (?, ?, TRUE)`,
        [result.insertId, homeBranchId]
      );
    }

    res.status(201).json({
      message: 'User account created.',
      tempPassword: temporaryPassword,
      user: {
        id: result.insertId,
        fullName,
        email,
        role: normalizedRole.charAt(0).toUpperCase() + normalizedRole.slice(1),
        branch_id: homeBranchId,
        status,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.patch('/users/:id', authenticate, requireRole('admin'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { fullName, email, role, branch_id, status } = req.body;
  const normalizedRole = String(role || '').toLowerCase();

  if (Number.isNaN(id)) {
    return res.status(400).json({ message: 'Invalid user id' });
  }
  if (!fullName || !email || !normalizedRole || !status) {
    return res.status(400).json({ message: 'Full name, email, access role, and status are required' });
  }
  if (!['admin', 'dentist', 'receptionist', 'patient'].includes(normalizedRole)) {
    return res.status(400).json({ message: 'Invalid access role' });
  }
  if (!['Active', 'Inactive'].includes(status)) {
    return res.status(400).json({ message: 'Invalid account status' });
  }
  if (['dentist', 'receptionist', 'patient'].includes(normalizedRole) && !branch_id) {
    return res.status(400).json({ message: 'Branch is required for this role' });
  }

  try {
    const [existing] = await pool.query(
      'SELECT id FROM users WHERE email = ? AND id <> ?',
      [email, id]
    );
    if (existing.length > 0) {
      return res.status(409).json({ message: 'Email already in use' });
    }

    const homeBranchId = branch_id || null;
    const [result] = await pool.query(
      `UPDATE users
       SET role = ?,
           home_branch_id = ?,
           name = ?,
           email = ?,
           status = ?
       WHERE id = ?`,
      [normalizedRole, homeBranchId, fullName, email, status, id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'User not found' });
    }

    await pool.query('DELETE FROM user_branches WHERE user_id = ?', [id]);
    if (homeBranchId) {
      await pool.query(
        `INSERT INTO user_branches (user_id, branch_id, is_primary)
         VALUES (?, ?, TRUE)`,
        [id, homeBranchId]
      );
    }

    if (status === 'Inactive') {
      await pool.query(
        `UPDATE refresh_tokens SET revoked_at = NOW()
         WHERE user_id = ? AND revoked_at IS NULL`,
        [id]
      );
    }

    res.json({ message: 'User account updated' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/staff-profiles', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT
         sp.*,
         u.role AS user_role,
         b.name AS branch_name,
         b.address AS branch_address
       FROM staff_profile sp
       LEFT JOIN users u ON u.id = sp.user_id
       LEFT JOIN branches b ON b.id = sp.branch_id
       ORDER BY sp.created_at DESC`
    );

    const dentistUserIds = rows
      .filter((row) => row.user_role === 'dentist' && row.user_id)
      .map((row) => row.user_id);

    const schedulesByDentist = await loadDentistScheduleEntriesByDentistIds(dentistUserIds);
    const specializationsByDentist = await loadDentistSpecializationsByDentistIds(dentistUserIds);
    const branchAffiliationsByDentist = await loadUserBranchAffiliationsByUserIds(dentistUserIds);

    const employees = rows.map((row) => {
        const mapped = mapStaffProfileRow(row);
        if (row.user_role === 'dentist') {
          const branchIds = (branchAffiliationsByDentist.get(Number(row.user_id)) || [])
            .map((branch) => branch.branch_id);
          mapped.branchIds = branchIds;
          mapped.additionalBranchIds = branchIds.filter((branchId) => Number(branchId) !== Number(mapped.branchId));
          mapped.scheduleEntries = schedulesByDentist.get(Number(row.user_id)) || [];
          const specializations =
            specializationsByDentist.get(Number(row.user_id)) ||
            normalizeSpecializationList(mapped.workDepartment || mapped.specialization);
          mapped.specializations = specializations;
          if (specializations.length > 0) {
            mapped.specialization = specializations.join(', ');
            mapped.workDepartment = specializations.join(', ');
          }
        }
        return mapped;
      });

    await attachSupportingDocuments(employees);

    res.json({ employees });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/staff-profile/me', authenticate, requireRole('dentist', 'receptionist'), async (req, res) => {
  try {
    const profile = await fetchStaffProfileBy('sp.user_id = ?', [req.user.user_id]);
    if (!profile) return res.status(404).json({ message: 'Staff profile not found' });
    await attachSupportingDocuments(profile);
    res.json({ profile });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/staff-profiles/:id/schedule-locks', authenticate, requireRole('admin'), async (req, res) => {
  const profileId = Number.parseInt(req.params.id, 10);

  if (Number.isNaN(profileId)) {
    return res.status(400).json({ message: 'Invalid staff profile id' });
  }

  try {
    const [rows] = await pool.query(
      `SELECT sp.user_id, sp.branch_id, u.role
       FROM staff_profile sp
       LEFT JOIN users u ON u.id = sp.user_id
       WHERE sp.id = ?
       LIMIT 1`,
      [profileId]
    );

    const profile = rows[0] || null;
    if (!profile) {
      return res.status(404).json({ message: 'Staff profile not found' });
    }

    if (profile.role !== 'dentist' || !profile.user_id) {
      return res.json({
        hasLocks: false,
        branchLocked: false,
        lockedWeekdays: [],
        locks: [],
      });
    }

    const locks = await getDentistScheduleLocks(profile.user_id);
    const branchLocked = locks.some(
      (lock) => Number(lock.branch_id) === Number(profile.branch_id)
    );

    return res.json({
      hasLocks: locks.length > 0,
      branchLocked,
      lockedWeekdays: [...new Set(locks.map((lock) => Number(lock.weekday)))],
      locks,
    });
  } catch (err) {
    console.error('[staff schedule locks]', err);
    return res.status(500).json({ message: 'Server error' });
  }
});

router.patch(
  '/staff-profile/me',
  authenticate,
  requireRole('dentist', 'receptionist'),
  staffUpload.fields([
    { name: 'profilePhoto', maxCount: 1 },
    { name: 'supportingDocuments', maxCount: 10 },
  ]),
  async (req, res) => {
  try {
    const body = normalizeStaffBody(req.body || {});
    const profilePhotoFile = req.files?.profilePhoto?.[0] || null;
    const documentFiles = (req.files?.supportingDocuments || []).map((file) => ({
      ...file,
      uploadedBy: req.user.user_id,
    }));
    const removeDocumentIds = (Array.isArray(body.removeDocumentIds)
      ? body.removeDocumentIds
      : Array.isArray(body.remove_document_ids)
        ? body.remove_document_ids
        : [])
      .map((id) => Number(id))
      .filter(Boolean);

    if (profilePhotoFile) {
      body.profile_photo_url = staffFileUrl(profilePhotoFile);
    }
    if (body.removeProfilePhoto === true || body.remove_profile_photo === true) {
      body.profile_photo_url = null;
    }

    const current = await fetchStaffProfileBy('sp.user_id = ?', [req.user.user_id]);
    if (!current) return res.status(404).json({ message: 'Staff profile not found' });

    await updateStaffProfile(current.profileId, { ...current, ...body }, {
      allowBranch: false,
      allowStatus: false,
    });

    if (removeDocumentIds.length > 0) {
      await pool.query(
        `DELETE FROM staff_profile_documents
         WHERE staff_profile_id = ?
           AND id IN (${removeDocumentIds.map(() => '?').join(',')})`,
        [current.profileId, ...removeDocumentIds]
      );
    }

    await saveStaffDocuments(current.profileId, documentFiles);

    const profile = await fetchStaffProfileBy('sp.id = ?', [current.profileId]);
    await attachSupportingDocuments(profile);
    res.json({ message: 'Staff profile updated.', profile });
  } catch (err) {
    console.error(err);
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Server error' });
  }
});

router.patch(
  '/staff-profiles/:id',
  authenticate,
  requireRole('admin'),
  staffUpload.fields([
    { name: 'profilePhoto', maxCount: 1 },
    { name: 'supportingDocuments', maxCount: 10 },
  ]),
  async (req, res) => {
  const profileId = Number.parseInt(req.params.id, 10);
  const body = normalizeStaffBody(req.body || {});
  const profilePhotoFile = req.files?.profilePhoto?.[0] || null;
  const documentFiles = (req.files?.supportingDocuments || []).map((file) => ({
    ...file,
    uploadedBy: req.user.user_id,
  }));
  const removeDocumentIds = (Array.isArray(body.removeDocumentIds)
    ? body.removeDocumentIds
    : Array.isArray(body.remove_document_ids)
      ? body.remove_document_ids
      : [])
    .map((id) => Number(id))
    .filter(Boolean);

  if (profilePhotoFile) {
    body.profile_photo_url = staffFileUrl(profilePhotoFile);
  }
  if (body.removeProfilePhoto === true || body.remove_profile_photo === true) {
    body.profile_photo_url = null;
  }

  if (Number.isNaN(profileId)) {
    return res.status(400).json({ message: 'Invalid staff profile id' });
  }

  try {
    const wantsScheduleUpdate = Array.isArray(body?.schedule_entries);
    const wantsSpecializationUpdate =
      body?.specializations !== undefined ||
      body?.specialization !== undefined ||
      body?.workDepartment !== undefined ||
      body?.work_department !== undefined;
    const wantsBranchUpdate =
      body?.branchId !== undefined || body?.branch_id !== undefined;
    let linkedUserIdForSchedule = null;
    let currentBranchIdForSchedule = null;
    let linkedUserRole = null;

    if (wantsScheduleUpdate || wantsBranchUpdate || wantsSpecializationUpdate) {
      const [urows] = await pool.query(
        `SELECT u.id, u.role, sp.branch_id
         FROM staff_profile sp
         LEFT JOIN users u ON u.id = sp.user_id
         WHERE sp.id = ?
         LIMIT 1`,
        [profileId]
      );
      const u = urows[0] || null;
      if (!u) {
        return res.status(404).json({ message: 'Staff profile not found' });
      }
      if (wantsScheduleUpdate && u.role !== 'dentist') {
        return res.status(400).json({ message: 'Only dentists have schedules' });
      }

      if (u.role === 'dentist' && u.id) {
        linkedUserIdForSchedule = u.id;
        currentBranchIdForSchedule = u.branch_id;
      }
      linkedUserRole = u.role;
    }

    if (linkedUserIdForSchedule && (wantsScheduleUpdate || wantsBranchUpdate)) {
      await assertDentistScheduleChangeAllowed(
        linkedUserIdForSchedule,
        body.schedule_entries,
        body.branchId ?? body.branch_id,
        currentBranchIdForSchedule
      );
    }

    await updateStaffProfile(profileId, body, {
      allowBranch: true,
      allowStatus: true,
    });

    if (wantsScheduleUpdate && linkedUserIdForSchedule) {
      await replaceDentistSchedules(linkedUserIdForSchedule, body.schedule_entries);
    }

    if (wantsSpecializationUpdate && linkedUserIdForSchedule && linkedUserRole === 'dentist') {
      await replaceDentistSpecializationsAndServices(
        linkedUserIdForSchedule,
        body.specializations ??
          body.workDepartment ??
          body.work_department ??
          body.specialization
      );
    }

    if (linkedUserIdForSchedule && linkedUserRole === 'dentist') {
      const nextHomeBranchId = Number(body.branchId ?? body.branch_id ?? currentBranchIdForSchedule);
      const requestedBranchIds = normalizeBranchIdList(body.branchIds ?? body.branch_ids ?? []);
      const scheduleBranchIds = Array.isArray(body.schedule_entries)
        ? body.schedule_entries.map((entry) => entry?.branch_id ?? entry?.branchId)
        : [];
      await syncUserBranchAffiliations(
        pool,
        linkedUserIdForSchedule,
        nextHomeBranchId,
        [...requestedBranchIds, ...scheduleBranchIds]
      );
    }

    if (removeDocumentIds.length > 0) {
      await pool.query(
        `DELETE FROM staff_profile_documents
         WHERE staff_profile_id = ?
           AND id IN (${removeDocumentIds.map(() => '?').join(',')})`,
        [profileId, ...removeDocumentIds]
      );
    }

    await saveStaffDocuments(profileId, documentFiles);

    const profile = await fetchStaffProfileBy('sp.id = ?', [profileId]);
    await attachSupportingDocuments(profile);
    res.json({ message: 'Staff profile updated.', profile });
  } catch (err) {
    console.error(err);
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Server error' });
  }
});

router.post(
  '/staff-profiles',
  authenticate,
  requireRole('admin'),
  staffUpload.fields([
    { name: 'profilePhoto', maxCount: 1 },
    { name: 'supportingDocuments', maxCount: 10 },
  ]),
  async (req, res) => {
  const staffProfile = parseMultipartJson(req, 'staffProfile', req.body?.staffProfile || {});
  const branch_id = req.body?.branch_id || req.body?.branchId;
  const profilePhotoFile = req.files?.profilePhoto?.[0] || null;
  const documentFiles = req.files?.supportingDocuments || [];

  if (!branch_id) {
    return res.status(400).json({ message: 'Assigned branch is required' });
  }
  if (!staffProfile.first_name || !staffProfile.last_name || !staffProfile.staff_type) {
    return res.status(400).json({ message: 'First name, last name, and staff type are required' });
  }

  try {
    const [result] = await pool.query(
      `INSERT INTO staff_profile (
         user_id, branch_id, staff_type,
         first_name, middle_name, last_name, nickname, suffix,
         birthday, age, gender, civil_status, religion, nationality,
         home_address, contact_number, email,
         position, specialization, work_department, medical_degree, license_number,
         years_experience, skills, start_date, employment_type, shift_type,
         work_days, work_start_time, work_end_time, profile_photo_url, status
       )
       VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active')`,
      [
        branch_id,
        staffProfile.staff_type,
        staffProfile.first_name,
        staffProfile.middle_name || null,
        staffProfile.last_name,
        staffProfile.nickname || null,
        staffProfile.suffix || null,
        staffProfile.birthday || null,
        staffProfile.age || null,
        staffProfile.gender || null,
        staffProfile.civil_status || null,
        staffProfile.religion || null,
        staffProfile.nationality || null,
        staffProfile.home_address || null,
        staffProfile.contact_number || null,
        staffProfile.email || null,
        staffProfile.position || staffProfile.staff_type,
        staffProfile.specialization || null,
        staffProfile.work_department || null,
        staffProfile.medical_degree || null,
        staffProfile.license_number || null,
        staffProfile.years_experience || 0,
        staffProfile.skills || null,
        staffProfile.start_date || null,
        staffProfile.employment_type || null,
        staffProfile.shift_type || null,
        Array.isArray(staffProfile.work_days) ? staffProfile.work_days.join(', ') : staffProfile.work_days || null,
        staffProfile.work_start_time || null,
        staffProfile.work_end_time || null,
        staffFileUrl(profilePhotoFile),
      ]
    );

    await saveStaffDocuments(result.insertId, documentFiles);

    res.status(201).json({
      message: 'Staff profile created.',
      id: result.insertId,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post(
  '/staff',
  authenticate,
  requireRole('admin'),
  staffUpload.fields([
    { name: 'profilePhoto', maxCount: 1 },
    { name: 'supportingDocuments', maxCount: 10 },
  ]),
  async (req, res) => {
  const {
    email,
    name,
    role,
    home_branch_id,
    phone,
    password,
    department,
  } = req.body;
  const branch_ids = parseMultipartJson(req, 'branch_ids', req.body?.branch_ids || []);
  const staffProfile = parseMultipartJson(req, 'staffProfile', req.body?.staffProfile || {});
  const profilePhotoFile = req.files?.profilePhoto?.[0] || null;
  const documentFiles = req.files?.supportingDocuments || [];
  if (!email || !name || !role || !home_branch_id || !branch_ids?.length) {
    return res.status(400).json({ message: 'Missing required fields' });
  }
  if (!['dentist', 'receptionist'].includes(role)) {
    return res.status(400).json({ message: 'Role must be dentist or receptionist' });
  }

  try {
    const [existing] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
    if (existing.length > 0) return res.status(409).json({ message: 'Email already in use' });

    const tempPassword = password || crypto.randomBytes(6).toString('base64').replace(/[+/=]/g, '').slice(0, 10) + '!1';
    const passwordHash = await bcrypt.hash(tempPassword, 10);

    const [result] = await pool.query(
      `INSERT INTO users (role, home_branch_id, name, email, password_hash, phone, email_verified, must_change_password)
       VALUES (?, ?, ?, ?, ?, ?, TRUE, ?)`,
      [role, home_branch_id, name, email, passwordHash, phone || null, !password]
    );
    const userId = result.insertId;

    for (const branchId of branch_ids) {
      await pool.query(
        `INSERT INTO user_branches (user_id, branch_id, is_primary) VALUES (?, ?, ?)`,
        [userId, branchId, branchId === home_branch_id]
      );
    }

    const firstName = staffProfile.first_name || name.split(' ')[0] || name;
    const lastName = staffProfile.last_name || name.split(' ').slice(1).join(' ') || name;
    const staffType = role === 'dentist' ? 'Dentist' : 'Receptionist';

    const [staffResult] = await pool.query(
      `INSERT INTO staff_profile (
         user_id, branch_id, staff_type,
         first_name, middle_name, last_name, nickname, suffix,
         birthday, age, gender, civil_status, religion, nationality,
         home_address, contact_number, email,
         position, specialization, work_department, medical_degree, license_number,
         years_experience, skills, start_date, employment_type, shift_type,
         work_days, work_start_time, work_end_time, profile_photo_url, status
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active')`,
      [
        userId,
        home_branch_id,
        staffType,
        firstName,
        staffProfile.middle_name || null,
        lastName,
        staffProfile.nickname || null,
        staffProfile.suffix || null,
        staffProfile.birthday || null,
        staffProfile.age || null,
        staffProfile.gender || null,
        staffProfile.civil_status || null,
        staffProfile.religion || null,
        staffProfile.nationality || null,
        staffProfile.home_address || null,
        phone || staffProfile.contact_number || null,
        email,
        staffProfile.position || staffType,
        staffProfile.specialization || null,
        staffProfile.work_department || null,
        staffProfile.medical_degree || null,
        staffProfile.license_number || null,
        staffProfile.years_experience || 0,
        staffProfile.skills || null,
        staffProfile.start_date || null,
        staffProfile.employment_type || null,
        staffProfile.shift_type || null,
        Array.isArray(staffProfile.work_days) ? staffProfile.work_days.join(', ') : staffProfile.work_days || null,
        staffProfile.work_start_time || null,
        staffProfile.work_end_time || null,
        staffFileUrl(profilePhotoFile),
      ]
    );
    const staffProfileId = staffResult.insertId;

    await saveStaffDocuments(staffProfileId, documentFiles);

    if (role === 'dentist') {
      const DAY_TO_WEEKDAY = {
        Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3,
        Thursday: 4, Friday: 5, Saturday: 6,
      };

      const scheduleEntries = Array.isArray(staffProfile.schedule_entries)
        ? staffProfile.schedule_entries
        : [];

      // New path: optional per-day branch schedules.
      if (scheduleEntries.length > 0) {
        const cleanedScheduleEntries = scheduleEntries
          .map((entry) => normalizeScheduleEntry({
            ...entry,
            branch_id: entry.branch_id || home_branch_id,
            weekday: Number.isInteger(entry.weekday)
              ? entry.weekday
              : DAY_TO_WEEKDAY[String(entry.day || '').trim()],
            start_time: entry.start_time || staffProfile.work_start_time || null,
            end_time: entry.end_time || staffProfile.work_end_time || null,
          }))
          .filter(Boolean);

        if (cleanedScheduleEntries.length === 0) {
          const err = new Error('Invalid schedule_entries');
          err.statusCode = 400;
          throw err;
        }

        assertScheduleEntriesDoNotOverlap(cleanedScheduleEntries);

        for (const entry of cleanedScheduleEntries) {
          const branchId = Number(entry.branch_id);

          await pool.query(
            'INSERT INTO dentist_schedules (dentist_id, branch_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?, ?)',
            [userId, branchId, entry.weekday, entry.start_time, entry.end_time]
          );

          // Ensure the dentist is associated with any additional branches used in schedules.
          if (branchId !== Number(home_branch_id)) {
            await pool.query(
              'INSERT IGNORE INTO user_branches (user_id, branch_id, is_primary) VALUES (?, ?, FALSE)',
              [userId, branchId]
            );
          }
        }
      } else {
        // Backward-compatible path: all selected days use the home branch.
        const days = Array.isArray(staffProfile.work_days)
          ? staffProfile.work_days
          : String(staffProfile.work_days || '').split(',').map((d) => d.trim()).filter(Boolean);
        const workStart = staffProfile.work_start_time || null;
        const workEnd = staffProfile.work_end_time || null;
        if (days.length > 0 && workStart && workEnd) {
          for (const dayName of days) {
            const weekday = DAY_TO_WEEKDAY[dayName];
            if (weekday !== undefined) {
              await pool.query(
                'INSERT INTO dentist_schedules (dentist_id, branch_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?, ?)',
                [userId, home_branch_id, weekday, workStart, workEnd]
              );
            }
          }
        }
      }

      await replaceDentistSpecializationsAndServices(
        userId,
        staffProfile.specializations ??
          staffProfile.work_departments ??
          staffProfile.work_department ??
          department
      );
    }

    if (!password) {
      await sendTempPasswordEmail({ to: email, name, tempPassword });
    }

    res.json({
      message: password ? 'Staff account created.' : 'Staff account created. Temporary password sent by email.',
      tempPassword,
      user: { id: userId, role, name, email, home_branch_id, branch_ids },
    });
  } catch (err) {
    console.error(err);
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Server error' });
  }
});

router.get('/me', authenticate, async (req, res) => {
  const [users] = await pool.query(
    `SELECT u.id, u.role, u.name, u.email, u.phone, u.status, u.home_branch_id,
            u.profile_photo_url, u.created_at, u.must_change_password, b.address AS home_branch_address
     FROM users u
     LEFT JOIN branches b ON b.id = u.home_branch_id
     WHERE u.id = ?`,
    [req.user.user_id]
  );
  if (users.length === 0) return res.status(404).json({ message: 'User not found' });
  const branches = await loadUserBranches(req.user.user_id);
  const u = users[0];
  res.json({ ...u, home_branch_city: extractCity(u.home_branch_address), branches });
});

router.post('/me/password-reuse', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const password = String(req.body?.password || '');

    if (!password) {
      return res.json({ reusesCurrentPassword: false });
    }

    const [users] = await pool.query(
      `SELECT password_hash
       FROM users
       WHERE id = ? AND role = 'admin'
       LIMIT 1`,
      [req.user.user_id]
    );

    const user = users[0] || null;
    if (!user) return res.status(404).json({ message: 'User not found' });

    const reusesCurrentPassword = await bcrypt.compare(password, user.password_hash || '');
    res.json({ reusesCurrentPassword });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.patch(
  '/me',
  authenticate,
  requireRole('admin'),
  staffUpload.fields([{ name: 'profilePhoto', maxCount: 1 }]),
  async (req, res) => {
  const body = normalizeStaffBody(req.body || {});
  const profilePhotoFile = req.files?.profilePhoto?.[0] || null;

  try {
    const [currentRows] = await pool.query(
      `SELECT id, role, name, email, phone, status, profile_photo_url, password_hash
       FROM users
       WHERE id = ? AND role = 'admin'
       LIMIT 1`,
      [req.user.user_id]
    );

    const current = currentRows[0] || null;
    if (!current) return res.status(404).json({ message: 'User not found' });

    const merged = { ...current, ...body };
    if (profilePhotoFile) {
      merged.profile_photo_url = staffFileUrl(profilePhotoFile);
    }
    if (body.removeProfilePhoto === true || body.remove_profile_photo === true) {
      merged.profile_photo_url = null;
    }

  const { password = '' } = merged;
  const trimmedName = String(merged.name || '').trim();
  const trimmedEmail = String(merged.email || '').trim();
  const trimmedPhone = String(merged.phone || '').trim();
  const status = merged.status || 'Active';

  if (!trimmedName || !trimmedEmail || !trimmedPhone || !status) {
    return res.status(400).json({ message: 'This field is required' });
  }

  if (/[0-9]/.test(trimmedName)) {
    return res.status(400).json({ message: 'Numbers are not allowed.' });
  }

  if (!/^[a-zA-Z\s]+$/.test(trimmedName)) {
    return res.status(400).json({ message: 'Special characters are not allowed.' });
  }

  if (!/^09\d{9}$/.test(trimmedPhone) && !/^\+[1-9]\d{7,14}$/.test(trimmedPhone)) {
    return res.status(400).json({ message: 'Contact number does not match the selected country code.' });
  }

  if (!['Active', 'Inactive'].includes(status)) {
    return res.status(400).json({ message: 'Invalid account status' });
  }

  if (password) {
    if (!/^[a-zA-Z0-9]+$/.test(password)) {
      return res.status(400).json({ message: 'Password must not contain spaces or special characters.' });
    }

    if (password.length < 8 || !/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
      return res.status(400).json({
        message: 'Password must be at least 8 characters and contain a letter and number',
      });
    }

    const matchesCurrentPassword = await bcrypt.compare(password, current.password_hash || '');
    if (matchesCurrentPassword) {
      return res.status(400).json({
        message: 'New password must be different from your current password.',
      });
    }
  }

    const [existing] = await pool.query(
      'SELECT id FROM users WHERE email = ? AND id <> ?',
      [trimmedEmail, req.user.user_id]
    );

    if (existing.length > 0) {
      return res.status(409).json({ message: 'Email already in use' });
    }

    const updateFields = [
      'name = ?',
      'email = ?',
      'phone = ?',
      'status = ?',
    ];
    const updateParams = [trimmedName, trimmedEmail, trimmedPhone, status];

    if (profilePhotoFile || body.removeProfilePhoto === true || body.remove_profile_photo === true) {
      updateFields.push('profile_photo_url = ?');
      updateParams.push(merged.profile_photo_url || null);
    }

    if (password) {
      const passwordHash = await bcrypt.hash(password, 10);
      updateFields.push('password_hash = ?', 'must_change_password = FALSE');
      updateParams.push(passwordHash);
    }

    updateParams.push(req.user.user_id);

    await pool.query(
      `UPDATE users
       SET ${updateFields.join(', ')}
       WHERE id = ? AND role = 'admin'`,
      updateParams
    );

    if (password) {
      const adminDeviceBrowser = parseDeviceBrowser(req.headers['user-agent'], 'web', null);
      pool.query(
        `INSERT INTO audit_logs (user_id, action, device_browser, log_status) VALUES (?, 'password_changed', ?, 'success')`,
        [req.user.user_id, adminDeviceBrowser]
      ).catch(() => {});
    }

    const [users] = await pool.query(
      `SELECT id, role, name, email, phone, status, profile_photo_url, home_branch_id, created_at, must_change_password
       FROM users
       WHERE id = ?`,
      [req.user.user_id]
    );

    const branches = await loadUserBranches(req.user.user_id);

    res.json({
      message: 'Admin account updated.',
      user: { ...users[0], branches },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/staff-profile/me/previous-work', authenticate, requireRole('dentist', 'receptionist'), async (req, res) => {
  try {
    const profile = await fetchStaffProfileBy('sp.user_id = ?', [req.user.user_id]);
    if (!profile) return res.status(404).json({ message: 'Staff profile not found' });
    const [rows] = await pool.query(
      `SELECT id, company_name, company_address, position, specialization,
              start_month, end_month, responsibilities, reason_for_leaving, created_at
       FROM staff_previous_work
       WHERE staff_profile_id = ?
       ORDER BY COALESCE(start_month, '0000-00-00') DESC, id DESC`,
      [profile.profileId]
    );
    res.json({ previousWork: rows });
  } catch (err) {
    console.error('[staff-previous-work GET]', err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/staff-profile/me/previous-work', authenticate, requireRole('dentist', 'receptionist'), async (req, res) => {
  const { company_name, company_address, position, specialization, start_month, end_month, responsibilities, reason_for_leaving } = req.body;
  if (!company_name) return res.status(400).json({ message: 'Company name is required' });
  try {
    const profile = await fetchStaffProfileBy('sp.user_id = ?', [req.user.user_id]);
    if (!profile) return res.status(404).json({ message: 'Staff profile not found' });
    const toMonthDate = (val) => {
      if (!val) return null;
      return /^\d{4}-\d{2}$/.test(val) ? `${val}-01` : val;
    };
    const [result] = await pool.query(
      `INSERT INTO staff_previous_work
         (staff_profile_id, company_name, company_address, position, specialization,
          start_month, end_month, responsibilities, reason_for_leaving)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        profile.profileId,
        company_name,
        company_address || null,
        position || null,
        specialization || null,
        toMonthDate(start_month),
        toMonthDate(end_month),
        responsibilities || null,
        reason_for_leaving || null,
      ]
    );
    res.status(201).json({ id: result.insertId, message: 'Work history added' });
  } catch (err) {
    console.error('[staff-previous-work POST]', err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/staff-profile/me/previous-work/:id', authenticate, requireRole('dentist', 'receptionist'), async (req, res) => {
  const entryId = Number.parseInt(req.params.id, 10);
  if (!entryId) return res.status(400).json({ message: 'Invalid id' });
  
  try {
    const profile = await fetchStaffProfileBy('sp.user_id = ?', [req.user.user_id]);
    if (!profile) return res.status(404).json({ message: 'Staff profile not found' });
    const [rows] = await pool.query(
      'SELECT id FROM staff_previous_work WHERE id = ? AND staff_profile_id = ?',
      [entryId, profile.profileId]
    );
    
    if (!rows.length) return res.status(404).json({ message: 'Work history entry not found' });
    await pool.query('DELETE FROM staff_previous_work WHERE id = ?', [entryId]);
    res.json({ message: 'Work history deleted' });
  } catch (err) {
    console.error('[staff-previous-work DELETE]', err);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;