const express = require('express');
const pool = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');
const { createTreatmentNotification, sendTreatmentPush } = require('../services/treatmentCourseNotifications');

const router = express.Router();
router.use(authenticate);

const STAFF_ROLES = ['admin', 'dentist', 'receptionist'];
const PAYMENT_METHODS = ['cash', 'ewallet', 'bank_transfer', 'card'];
const INTERVAL_UNITS = ['day', 'week', 'month'];
const PAYMENT_FREQUENCIES = ['daily', 'weekly', 'biweekly', 'monthly'];

function validDate(value, optional = false) {
  if (optional && (value === null || value === undefined || value === '')) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function money(value, optional = false) {
  if (optional && (value === null || value === undefined || value === '')) return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 && amount <= 99999999.99
    ? Math.round(amount * 100) / 100
    : null;
}

function dueDateFor(firstDue, frequency, index) {
  const date = new Date(`${firstDue}T00:00:00.000Z`);
  if (frequency === 'daily') {
    date.setUTCDate(date.getUTCDate() + index);
    return date.toISOString().slice(0, 10);
  }
  if (frequency === 'weekly' || frequency === 'biweekly') {
    date.setUTCDate(date.getUTCDate() + index * (frequency === 'weekly' ? 7 : 14));
    return date.toISOString().slice(0, 10);
  }

  const day = date.getUTCDate();
  const monthStart = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + index, 1));
  const monthEndDay = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 0)).getUTCDate();
  monthStart.setUTCDate(Math.min(day, monthEndDay));
  return monthStart.toISOString().slice(0, 10);
}

async function assertStaffPatientAccess(user, patientId, branchId = null) {
  if (user.role === 'admin') return true;

  const branches = (Array.isArray(user.branches) ? user.branches : [])
    .map(Number)
    .filter(Number.isInteger);
  if (!branches.length || (branchId && !branches.includes(Number(branchId)))) return false;

  const params = [patientId];
  let condition = `patient_id = ? AND branch_id IN (${branches.map(() => '?').join(',')})`;
  params.push(...branches);
  if (user.role === 'dentist') {
    condition += ' AND dentist_id = ?';
    params.push(user.user_id);
  }
  if (branchId) {
    condition += ' AND branch_id = ?';
    params.push(branchId);
  }
  const [rows] = await pool.query(
    `SELECT 1 FROM appointments WHERE ${condition} LIMIT 1`,
    params
  );
  return rows.length > 0;
}

async function loadCourses(patientId) {
  const [courses] = await pool.query(
    `SELECT tc.*, d.name AS dentist_name
     FROM treatment_courses tc
     LEFT JOIN users d ON d.id = tc.dentist_id
     WHERE tc.patient_id = ?
     ORDER BY FIELD(tc.status, 'active', 'paused', 'completed'), tc.created_at DESC`,
    [patientId]
  );
  if (!courses.length) return [];

  const ids = courses.map((course) => course.id);
  const [installments] = await pool.query(
    `SELECT id, course_id, installment_number, due_date, amount, status,
            payment_method, reference_number, paid_at
     FROM treatment_course_installments
     WHERE course_id IN (${ids.map(() => '?').join(',')})
     ORDER BY course_id, installment_number`,
    ids
  );
  const byCourse = installments.reduce((result, row) => {
    (result[row.course_id] ||= []).push(row);
    return result;
  }, {});
  return courses.map((course) => ({
    ...course,
    installments: byCourse[course.id] || [],
  }));
}

router.get('/by-patient/:patientId', requireRole(...STAFF_ROLES, 'patient'), async (req, res) => {
  const patientId = Number.parseInt(req.params.patientId, 10);
  if (!Number.isInteger(patientId) || patientId < 1) {
    return res.status(400).json({ message: 'A valid patient ID is required.' });
  }
  if (req.user.role === 'patient' && req.user.user_id !== patientId) {
    return res.status(403).json({ message: 'You can only view your own treatment courses.' });
  }
  try {
    if (req.user.role !== 'patient' && !(await assertStaffPatientAccess(req.user, patientId))) {
      return res.status(403).json({ message: 'You do not have access to this patient.' });
    }
    res.json({ patient_id: patientId, courses: await loadCourses(patientId) });
  } catch (err) {
    console.error('[treatment-courses] list failed:', err.message);
    res.status(500).json({ message: 'Unable to load treatment courses.' });
  }
});

router.post('/', requireRole(...STAFF_ROLES), async (req, res) => {
  const patientId = Number.parseInt(req.body.patient_id, 10);
  const treatmentName = String(req.body.treatment_name || '').trim();
  const intervalCount = Number(req.body.followup_interval_count || 1);
  const intervalUnit = req.body.followup_interval_unit || 'month';
  const status = req.body.status || 'active';
  const due = req.body.next_checkup_due || null;
  const paymentFrequency = req.body.payment_frequency || null;
  const installmentCount = req.body.installment_count == null || req.body.installment_count === ''
    ? null
    : Number(req.body.installment_count);

  if (!Number.isInteger(patientId) || patientId < 1 || !treatmentName || treatmentName.length > 150) {
    return res.status(400).json({ message: 'Choose a patient and enter a treatment name (up to 150 characters).' });
  }
  if (!Number.isInteger(intervalCount) || intervalCount < 1 || intervalCount > 365 || !INTERVAL_UNITS.includes(intervalUnit)) {
    return res.status(400).json({ message: 'Enter a valid follow-up interval.' });
  }
  if (!['active', 'paused', 'completed'].includes(status) || !validDate(due, true)) {
    return res.status(400).json({ message: 'Enter a valid course status and checkup date.' });
  }

  const totalAmountProvided = req.body.total_amount !== null && req.body.total_amount !== undefined && req.body.total_amount !== '';
  const installmentAmountProvided = req.body.installment_amount !== null && req.body.installment_amount !== undefined && req.body.installment_amount !== '';
  const totalAmount = money(req.body.total_amount, true);
  const downPayment = money(req.body.down_payment ?? 0);
  const installmentAmount = money(req.body.installment_amount, true);
  const firstPaymentDue = req.body.first_payment_due || null;
  const hasPaymentSchedule = installmentCount !== null || installmentAmount !== null || paymentFrequency !== null;

  if ((totalAmountProvided && totalAmount === null) || (installmentAmountProvided && installmentAmount === null) || downPayment === null) {
    return res.status(400).json({ message: 'Enter valid payment amounts.' });
  }
  if (hasPaymentSchedule && (
    !installmentCount || installmentCount < 1 || installmentCount > 60 ||
    !installmentAmount || !PAYMENT_FREQUENCIES.includes(paymentFrequency) ||
    !validDate(firstPaymentDue)
  )) {
    return res.status(400).json({ message: 'A payment schedule needs an installment amount, frequency, 1-60 installments, and a first due date.' });
  }
  if (hasPaymentSchedule && totalAmount !== null && totalAmount <= downPayment) {
    return res.status(400).json({ message: 'The total amount must be greater than the down payment.' });
  }
  if (hasPaymentSchedule && totalAmount !== null && installmentAmount !== null) {
    const principalCents = Math.round((totalAmount - downPayment) * 100);
    const precedingInstallmentsCents = Math.round(installmentAmount * 100) * (installmentCount - 1);
    if (precedingInstallmentsCents >= principalCents) {
      return res.status(400).json({ message: 'The installment amount and count exceed the remaining treatment balance.' });
    }
  }
  if (!hasPaymentSchedule && (totalAmount > 0 || downPayment > 0)) {
    return res.status(400).json({ message: 'Complete the installment schedule or clear the payment amounts.' });
  }

  try {
    if (!(await assertStaffPatientAccess(req.user, patientId))) {
      return res.status(403).json({ message: 'You do not have access to this patient.' });
    }
    const allowedBranches = (Array.isArray(req.user.branches) ? req.user.branches : [])
      .map(Number)
      .filter(Number.isInteger);
    const branchFilter = req.user.role === 'admin'
      ? ''
      : ` AND branch_id IN (${allowedBranches.map(() => '?').join(',')})`;
    const dentistFilter = req.user.role === 'dentist' ? ' AND dentist_id = ?' : '';
    const appointmentParams = [patientId];
    if (req.user.role !== 'admin') appointmentParams.push(...allowedBranches);
    if (req.user.role === 'dentist') appointmentParams.push(req.user.user_id);
    const [appointments] = await pool.query(
      `SELECT branch_id FROM appointments WHERE patient_id = ?${branchFilter}${dentistFilter}
       ORDER BY start_time DESC LIMIT 1`,
      appointmentParams
    );
    if (!appointments.length) return res.status(400).json({ message: 'A clinic branch could not be determined for this patient.' });

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [result] = await conn.query(
        `INSERT INTO treatment_courses
          (patient_id, branch_id, dentist_id, created_by, treatment_name, status,
           followup_interval_count, followup_interval_unit, next_checkup_due,
           total_amount, down_payment, installment_amount, payment_frequency,
           installment_count, first_payment_due, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          patientId,
          appointments[0].branch_id,
          req.user.role === 'dentist' ? req.user.user_id : null,
          req.user.user_id,
          treatmentName,
          status,
          intervalCount,
          intervalUnit,
          due,
          totalAmount,
          downPayment,
          installmentAmount,
          paymentFrequency,
          installmentCount,
          firstPaymentDue,
          String(req.body.notes || '').trim() || null,
        ]
      );

      if (hasPaymentSchedule) {
        let scheduledTotal = 0;
        const rows = [];
        for (let index = 0; index < installmentCount; index += 1) {
          const remaining = totalAmount == null ? null : Math.max(0, totalAmount - downPayment - scheduledTotal);
          const amount = index === installmentCount - 1 && remaining != null
            ? Math.round(remaining * 100) / 100
            : installmentAmount;
          scheduledTotal += amount;
          rows.push([result.insertId, index + 1, dueDateFor(firstPaymentDue, paymentFrequency, index), amount]);
        }
        await conn.query(
          `INSERT INTO treatment_course_installments (course_id, installment_number, due_date, amount) VALUES ?`,
          [rows]
        );
      }
      await conn.commit();
      const courses = await loadCourses(patientId);
      res.status(201).json({ course: courses.find((course) => course.id === result.insertId) });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  } catch (err) {
    console.error('[treatment-courses] create failed:', err.message);
    res.status(500).json({ message: 'Unable to create the treatment course.' });
  }
});

router.patch('/:courseId', requireRole(...STAFF_ROLES), async (req, res) => {
  const courseId = Number.parseInt(req.params.courseId, 10);
  const { status, next_checkup_due: nextCheckupDue } = req.body;
  if (!Number.isInteger(courseId) || courseId < 1) return res.status(400).json({ message: 'A valid course ID is required.' });
  if (status !== undefined && !['active', 'paused', 'completed'].includes(status)) {
    return res.status(400).json({ message: 'Choose a valid course status.' });
  }
  if (nextCheckupDue !== undefined && !validDate(nextCheckupDue, true)) {
    return res.status(400).json({ message: 'Enter a valid next checkup date.' });
  }
  try {
    const [rows] = await pool.query('SELECT * FROM treatment_courses WHERE id = ?', [courseId]);
    if (!rows.length) return res.status(404).json({ message: 'Treatment course not found.' });
    const course = rows[0];
    if (!(await assertStaffPatientAccess(req.user, course.patient_id, course.branch_id))) {
      return res.status(403).json({ message: 'You do not have access to this treatment course.' });
    }
    await pool.query(
      `UPDATE treatment_courses SET status = ?, next_checkup_due = ? WHERE id = ?`,
      [status ?? course.status, nextCheckupDue !== undefined ? nextCheckupDue || null : course.next_checkup_due, courseId]
    );
    res.json({ course: (await loadCourses(course.patient_id)).find((item) => item.id === courseId) });
  } catch (err) {
    console.error('[treatment-courses] update failed:', err.message);
    res.status(500).json({ message: 'Unable to update the treatment course.' });
  }
});

router.patch('/:courseId/installments/:installmentId', requireRole(...STAFF_ROLES), async (req, res) => {
  const courseId = Number.parseInt(req.params.courseId, 10);
  const installmentId = Number.parseInt(req.params.installmentId, 10);
  const { status, payment_method: paymentMethod, reference_number: referenceNumber } = req.body;
  if (!['pending', 'paid', 'waived'].includes(status)) {
    return res.status(400).json({ message: 'Choose a valid installment status.' });
  }
  if (status === 'paid' && !PAYMENT_METHODS.includes(paymentMethod)) {
    return res.status(400).json({ message: 'Choose a payment method to record this installment as paid.' });
  }

  let patientId;
  let paymentNotification;
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      `SELECT i.*, c.patient_id, c.branch_id, c.treatment_name FROM treatment_course_installments i
       JOIN treatment_courses c ON c.id = i.course_id
       WHERE i.id = ? AND i.course_id = ? FOR UPDATE`,
      [installmentId, courseId]
    );
    if (!rows.length) {
      await conn.rollback();
      return res.status(404).json({ message: 'Installment not found.' });
    }
    const installment = rows[0];
    if (!(await assertStaffPatientAccess(req.user, installment.patient_id, installment.branch_id))) {
      await conn.rollback();
      return res.status(403).json({ message: 'You do not have access to this installment.' });
    }
    patientId = installment.patient_id;
    await conn.query(
      `UPDATE treatment_course_installments
       SET status = ?, payment_method = ?, reference_number = ?, paid_at = ?, recorded_by = ?
       WHERE id = ?`,
      [
        status,
        status === 'paid' ? paymentMethod : null,
        status === 'paid' ? String(referenceNumber || '').trim() || null : null,
        status === 'paid' ? new Date() : null,
        status === 'paid' ? req.user.user_id : null,
        installmentId,
      ]
    );
    if (status === 'paid' && installment.status !== 'paid') {
      const amount = Number(installment.amount).toFixed(2);
      const body = `The clinic recorded your PHP ${amount} payment for ${installment.treatment_name || 'your treatment'} (installment ${installment.installment_number}) as successful.`;
      const notificationId = await createTreatmentNotification(conn, {
        userId: patientId,
        type: 'treatment_payment_success',
        title: 'Treatment payment successful',
        body,
        relatedId: courseId,
      });
      paymentNotification = {
        title: 'Treatment payment successful',
        body,
        data: {
          type: 'treatment_payment_success',
          course_id: courseId,
          installment_id: installmentId,
          notification_id: notificationId,
        },
      };
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error('[treatment-courses] installment update failed:', err.message);
    return res.status(500).json({ message: 'Unable to update the installment.' });
  } finally {
    conn.release();
  }

  if (paymentNotification) await sendTreatmentPush(patientId, paymentNotification);
  res.json({ courses: await loadCourses(patientId) });
});

module.exports = router;
