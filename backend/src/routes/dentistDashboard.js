const express = require('express');
const pool = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');

const router = express.Router();

router.use(authenticate);

let scheduleRequestCancelledStatusReady = false;
let scheduleRequestRejectionReasonReady = false;

const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

function getUserId(req) {
  return req.user?.user_id || req.user?.id;
}


function getAuditModule(action) {
  const normalizedAction = String(action || '').toLowerCase();

  const moduleMap = {
    login_success: 'Authentication',
    login_failed: 'Authentication',
    logout: 'Authentication',
    password_changed: 'Authentication',

    appointment_created: 'Appointments',
    appointment_cancelled: 'Appointments',
    appointment_status_changed: 'Appointments',
    appointment_consumption: 'Inventory',
    appointment_consumption_updated: 'Inventory',

    inventory_item_added: 'Inventory',
    inventory_item_created: 'Inventory',
    inventory_item_updated: 'Inventory',
    inventory_item_deleted: 'Inventory',
    inventory_restock: 'Inventory',
    inventory_purchase_expense: 'Inventory',
    service_kit_managed: 'Inventory',

    payment_recorded_by_staff: 'Payments',
    payment_status_updated: 'Payments',
    payment_receipt_reupload_enabled: 'Payments',
    payment_amount_updated: 'Payments',

    treatment_created: 'Patient Records',
    treatment_deleted: 'Patient Records',
  };

  if (normalizedAction.startsWith('schedule_request_')) {
    return 'Schedule Requests';
  }

  if (
    normalizedAction.startsWith('clinic_logo_') ||
    normalizedAction.startsWith('web_login_terms_')
  ) {
    return 'System Settings';
  }

  return moduleMap[normalizedAction] || 'Other';
}

function formatAuditDeviceBrowser(userAgent) {
  if (!userAgent) return 'N/A';

  const ua = String(userAgent).trim();
  const normalizedUA = ua.toLowerCase();

  // Preserve values that are already formatted.
  if (normalizedUA.includes(' / ')) {
    return ua;
  }

  let browser = null;
  let os = null;

  // Browser detection.
  if (normalizedUA.includes('edg/')) {
    browser = 'Microsoft Edge';
  } else if (normalizedUA.includes('opr/') || normalizedUA.includes('opera')) {
    browser = 'Opera';
  } else if (normalizedUA.includes('firefox/')) {
    browser = 'Firefox';
  } else if (normalizedUA.includes('samsungbrowser/')) {
    browser = 'Samsung Internet';
  } else if (normalizedUA.includes('chrome/')) {
    browser = 'Chrome';
  } else if (normalizedUA.includes('safari/')) {
    browser = 'Safari';
  }

  // Operating system detection.
  if (
    normalizedUA.includes('windows nt') ||
    normalizedUA.includes('windows')
  ) {
    os = 'Windows';
  } else if (
    normalizedUA.includes('iphone') ||
    normalizedUA.includes('ipad') ||
    normalizedUA.includes('ipod')
  ) {
    os = 'iOS';
  } else if (normalizedUA.includes('android')) {
    os = 'Android';
  } else if (
    normalizedUA.includes('macintosh') ||
    normalizedUA.includes('mac os')
  ) {
    os = 'macOS';
  } else if (normalizedUA.includes('linux')) {
    os = 'Linux';
  }

  // Do not hide the original value if detection fails.
  if (!browser && !os) return ua;

  return `${browser || 'Unknown Browser'} / ${os || 'Unknown OS'}`;
}


// Reusable audit logging function
async function logAudit(req, {
  action,
  description,
  importantDetails = 'N/A',
  branchId = null,
  status = 'success',
}) {
  try {
    const userId = getUserId(req);

    if (!userId) {
      console.error('[audit-log] Missing user ID. Audit record was skipped.');
      return;
    }

    const deviceBrowser = String(
      req.headers['user-agent'] || ''
    ).slice(0, 120);

    const resolvedBranchId =
      branchId ||
      req.user?.branch_id ||
      req.user?.home_branch_id ||
      null;

    await pool.query(
      `INSERT INTO audit_logs
        (user_id, action, device_browser, log_status, branch_id, details)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        userId,
        String(action || 'activity').slice(0, 100),
        deviceBrowser || null,
        status,
        resolvedBranchId,
        JSON.stringify({
          description,
          importantDetails,
        }),
      ]
    );
  } catch (error) {
    // Audit logging errors should not interrupt the main operation.
    console.error('[audit-log]', error);
  }
}

function formatTime12h(timeStr) {
  if (!timeStr) return '';

  const [hh, mm] = String(timeStr).split(':');
  const h = parseInt(hh, 10);
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;

  return `${h12}:${mm} ${period}`;
}

function normalizeDateKey(value) {
  const raw = String(value || '').slice(0, 10);

  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '';
}

function formatAppointmentDateTime(value) {
  if (!value) {
    return { date: '-', time: '-' };
  }

  const parsed = new Date(value);

  if (Number.isNaN(parsed.getTime())) {
    return {
      date: String(value).slice(0, 10),
      time: '-',
    };
  }

  return {
    date: parsed.toLocaleDateString('en-PH', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }),
    time: parsed.toLocaleTimeString('en-PH', {
      hour: 'numeric',
      minute: '2-digit',
    }),
  };
}

async function ensureScheduleRequestCancelledStatus() {
  if (scheduleRequestCancelledStatusReady) {
    return;
  }

  await pool.query(
    `ALTER TABLE schedule_requests
     MODIFY status ENUM('pending', 'approved', 'rejected', 'cancelled')
     NOT NULL DEFAULT 'pending'`
  );

  scheduleRequestCancelledStatusReady = true;
}

async function ensureScheduleRequestRejectionReasonColumn() {
  if (scheduleRequestRejectionReasonReady) {
    return;
  }

  try {
    await pool.query(
      `ALTER TABLE schedule_requests
       ADD COLUMN rejection_reason TEXT NULL AFTER reason`
    );
  } catch (err) {
    if (err.code !== 'ER_DUP_FIELDNAME') {
      throw err;
    }
  }

  scheduleRequestRejectionReasonReady = true;
}

async function ensureScheduleRequestReviewSchema() {
  await ensureScheduleRequestCancelledStatus();
  await ensureScheduleRequestRejectionReasonColumn();
}

async function notifyDentistAboutRequestDecision(
  dentistId,
  status,
  requestType,
  rejectionReason = ''
) {
  const title =
    status === 'approved'
      ? 'Schedule request approved'
      : 'Schedule request rejected';

  const reasonText = String(rejectionReason || '').trim();

  const body =
    status === 'rejected' && reasonText
      ? `Your ${requestType === 'leave' ? 'leave' : 'schedule transfer'} request was rejected. Reason: ${reasonText}`
      : `Your ${requestType === 'leave' ? 'leave' : 'schedule transfer'} request was ${status}.`;

  await pool.query(
    `INSERT INTO notifications
      (user_id, type, title, body, related_type)
     VALUES (?, ?, ?, ?, ?)`,
    [
      dentistId,
      `schedule_request_${status}`,
      title,
      body,
      'schedule_request',
    ]
  );
}

// DENTIST DASHBOARD
router.get('/', requireRole('dentist'), async (req, res) => {
  const dentistId = getUserId(req);

  try {
    const [[totals]] = await pool.query(
      `SELECT
         COUNT(*) AS totalAppointments,
         COUNT(DISTINCT patient_id) AS totalPatients
       FROM appointments
       WHERE dentist_id = ?`,
      [dentistId]
    );

    const [[{ newPatients }]] = await pool.query(
      `SELECT COUNT(DISTINCT patient_id) AS newPatients
       FROM appointments
       WHERE dentist_id = ?
         AND YEAR(start_time) = YEAR(CURDATE())
         AND MONTH(start_time) = MONTH(CURDATE())
         AND patient_id NOT IN (
           SELECT DISTINCT patient_id
           FROM appointments
           WHERE dentist_id = ?
             AND start_time < DATE_FORMAT(CURDATE(), '%Y-%m-01')
         )`,
      [dentistId, dentistId]
    );

    const [[{ returningPatients }]] = await pool.query(
      `SELECT COUNT(*) AS returningPatients
       FROM (
         SELECT patient_id
         FROM appointments
         WHERE dentist_id = ?
         GROUP BY patient_id
         HAVING COUNT(*) > 1
       ) t`,
      [dentistId]
    );

    const [ageRows] = await pool.query(
      `SELECT
         SUM(CASE
           WHEN TIMESTAMPDIFF(YEAR, pp.birthday, CURDATE()) <= 12
           THEN 1 ELSE 0
         END) AS childCount,

         SUM(CASE
           WHEN TIMESTAMPDIFF(YEAR, pp.birthday, CURDATE()) BETWEEN 13 AND 19
           THEN 1 ELSE 0
         END) AS teenCount,

         SUM(CASE
           WHEN TIMESTAMPDIFF(YEAR, pp.birthday, CURDATE()) BETWEEN 20 AND 59
           THEN 1 ELSE 0
         END) AS adultCount,

         SUM(CASE
           WHEN TIMESTAMPDIFF(YEAR, pp.birthday, CURDATE()) >= 60
           THEN 1 ELSE 0
         END) AS olderCount

       FROM (
         SELECT DISTINCT patient_id
         FROM appointments
         WHERE dentist_id = ?
       ) a
       LEFT JOIN patient_profile pp ON pp.user_id = a.patient_id`,
      [dentistId]
    );

    const [[ratings]] = await pool.query(
      `SELECT
         AVG(rating) AS averageRating,
         SUM(CASE WHEN rating = 5 THEN 1 ELSE 0 END) AS r5,
         SUM(CASE WHEN rating = 4 THEN 1 ELSE 0 END) AS r4,
         SUM(CASE WHEN rating = 3 THEN 1 ELSE 0 END) AS r3,
         SUM(CASE WHEN rating = 2 THEN 1 ELSE 0 END) AS r2,
         SUM(CASE WHEN rating = 1 THEN 1 ELSE 0 END) AS r1,
         COUNT(*) AS totalRatings
       FROM patient_feedback
       WHERE dentist_id = ?`,
      [dentistId]
    );

    const [upcoming] = await pool.query(
      `SELECT
         a.id,
         a.start_time,
         a.status,
         u.name AS patientName,
         s.name AS service
       FROM appointments a
       JOIN users u ON u.id = a.patient_id
       JOIN services s ON s.id = a.service_id
       WHERE a.dentist_id = ?
         AND a.start_time >= NOW()
         AND a.status = 'scheduled'
       ORDER BY a.start_time ASC
       LIMIT 10`,
      [dentistId]
    );

    const [feedback] = await pool.query(
      `SELECT
         pf.id,
         pf.feedback,
         pf.rating,
         pf.submitted_at,
         u.name AS patientName
       FROM patient_feedback pf
       JOIN users u ON u.id = pf.patient_id
       WHERE pf.dentist_id = ?
       ORDER BY pf.submitted_at DESC
       LIMIT 5`,
      [dentistId]
    );

    const [[todaySummary]] = await pool.query(
      `SELECT
         COUNT(*) AS totalToday,
         SUM(CASE WHEN status = 'scheduled' THEN 1 ELSE 0 END) AS scheduled,
         SUM(CASE WHEN status = 'arrived' THEN 1 ELSE 0 END) AS waiting,
         SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
         SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled
       FROM appointments
       WHERE dentist_id = ?
         AND DATE(start_time) = CURDATE()`,
      [dentistId]
    );

    const [followUpPatients] = await pool.query(
      `SELECT
         tp.patient_id,
         u.name AS patientName,
         COUNT(*) AS pendingTreatments
       FROM treatment_plans tp
       JOIN users u ON u.id = tp.patient_id
       WHERE tp.dentist_id = ?
         AND tp.status IN ('planned', 'in_progress')
       GROUP BY tp.patient_id, u.name
       ORDER BY MAX(tp.updated_at) DESC
       LIMIT 5`,
      [dentistId]
    );

    const [recentTreatments] = await pool.query(
      `SELECT
         tp.id,
         tp.patient_id,
         u.name AS patientName,
         tp.planned_treatment AS treatment,
         tp.tooth_number,
         tp.status,
         tp.date_completed
       FROM treatment_plans tp
       JOIN users u ON u.id = tp.patient_id
       WHERE tp.dentist_id = ?
       ORDER BY tp.updated_at DESC
       LIMIT 5`,
      [dentistId]
    );

    const totalRatings = Number(ratings?.totalRatings || 0);

    const pct = (n) =>
      totalRatings
        ? Math.round((Number(n || 0) / totalRatings) * 100)
        : 0;

    return res.json({
      totalPatients: Number(totals?.totalPatients || 0),
      totalAppointments: Number(totals?.totalAppointments || 0),
      newPatients: Number(newPatients || 0),
      returningPatients: Number(returningPatients || 0),
      todaySummary,
      followUpPatients,
      recentTreatments,
      childCount: Number(ageRows[0]?.childCount || 0),
      teenCount: Number(ageRows[0]?.teenCount || 0),
      adultCount: Number(ageRows[0]?.adultCount || 0),
      olderCount: Number(ageRows[0]?.olderCount || 0),
      averageRating: ratings?.averageRating
        ? Number(ratings.averageRating).toFixed(1)
        : 0,
      rating5: pct(ratings?.r5),
      rating4: pct(ratings?.r4),
      rating3: pct(ratings?.r3),
      rating2: pct(ratings?.r2),
      rating1: pct(ratings?.r1),

      upcomingAppointments: upcoming.map((a) => ({
        id: a.id,
        time: new Date(a.start_time).toLocaleTimeString('en-PH', {
          hour: '2-digit',
          minute: '2-digit',
        }),
        patientName: a.patientName,
        service: a.service,
        status: a.status,
      })),

      feedbackList: feedback.map((f) => ({
        id: f.id,
        patientName: f.patientName,
        message: f.feedback || '',
        date: new Date(f.submitted_at).toLocaleDateString('en-PH'),
        rating: f.rating,
      })),
    });
  } catch (err) {
    console.error('[dentist-dashboard]', err);
    return res.status(500).json({ message: 'Server error' });
  }
});

// ======================================================
// DENTIST SCHEDULE
// ======================================================

router.get('/schedule', requireRole('dentist'), async (req, res) => {
  const dentistId = getUserId(req);

  try {
    const [scheduleRows] = await pool.query(
      `SELECT
         ds.weekday,
         ds.start_time,
         ds.end_time,
         b.name AS branchName,
         b.address AS branchAddress
       FROM dentist_schedules ds
       JOIN branches b ON b.id = ds.branch_id
       WHERE ds.dentist_id = ?
       ORDER BY ds.weekday ASC`,
      [dentistId]
    );

    const [profileRows] = await pool.query(
      `SELECT b.name AS branchName
       FROM staff_profile sp
       LEFT JOIN branches b ON b.id = sp.branch_id
       WHERE sp.user_id = ?
       LIMIT 1`,
      [dentistId]
    );

    const branchName =
      profileRows[0]?.branchName ||
      scheduleRows[0]?.branchName ||
      'N/A';

    const scheduleMap = {};

    for (const row of scheduleRows) {
      if (!scheduleMap[row.weekday]) {
        scheduleMap[row.weekday] = {
          startTime: row.start_time,
          endTime: row.end_time,
          branchAddress: row.branchAddress || null,
        };
      }
    }

    const weeklySchedule = DAY_NAMES.map((day, idx) => {
      const entry = scheduleMap[idx];

      if (entry) {
        return {
          day,
          status: 'Working',
          time: `${formatTime12h(entry.startTime)} - ${formatTime12h(entry.endTime)}`,
          branchAddress: entry.branchAddress,
        };
      }

      return {
        day,
        status: 'Off',
        time: '-',
        branchAddress: null,
      };
    });

    const workingDays =
      DAY_NAMES.filter((_, idx) => scheduleMap[idx]).join(', ') || 'N/A';

    const firstRow = scheduleRows[0];

    const workingTime = firstRow
      ? `${formatTime12h(firstRow.start_time)} - ${formatTime12h(firstRow.end_time)}`
      : 'N/A';

    const todayWeekday = new Date().getDay();
    const todayBranchAddress =
      scheduleMap[todayWeekday]?.branchAddress || null;

    return res.json({
      branchName,
      workingDays,
      workingTime,
      weeklySchedule,
      todayBranchAddress: todayBranchAddress || 'Off',
    });
  } catch (err) {
    console.error('[dentist-schedule]', err);
    return res.status(500).json({ message: 'Server error' });
  }
});

// ======================================================
// DENTIST SUBMITS SCHEDULE REQUEST
// ======================================================

router.post('/schedule-requests', requireRole('dentist'), async (req, res) => {
  const dentistId = getUserId(req);

  const {
    request_type,
    date_from,
    date_to,
    reason,
    requested_branch_id,
    transfer_type,
    duration,
  } = req.body;

  if (!request_type || !['leave', 'transfer'].includes(request_type)) {
    return res.status(400).json({ message: 'Invalid request_type' });
  }

  if (request_type === 'leave' && (!date_from || !date_to)) {
    return res.status(400).json({
      message: 'date_from and date_to are required for leave requests',
    });
  }

  if (request_type === 'leave') {
    const fromKey = normalizeDateKey(date_from);
    const toKey = normalizeDateKey(date_to);

    if (!fromKey || !toKey || toKey < fromKey) {
      return res.status(400).json({
        message: 'Invalid leave date range.',
      });
    }
  }

  if (request_type === 'transfer' && !requested_branch_id) {
    return res.status(400).json({
      message: 'requested_branch_id is required for transfer requests',
    });
  }

  try {
    if (request_type === 'leave') {
      const [pendingRows] = await pool.query(
        `SELECT id, date_from, date_to
         FROM schedule_requests
         WHERE dentist_id = ?
           AND request_type = 'leave'
           AND status = 'pending'
         ORDER BY submitted_at DESC
         LIMIT 1`,
        [dentistId]
      );

      if (pendingRows.length > 0) {
        return res.status(409).json({
          message: 'You already have a pending leave request awaiting admin approval.',
          pendingLeaveRequest: pendingRows[0],
        });
      }
    }

    const [result] = await pool.query(
      `INSERT INTO schedule_requests
        (dentist_id, request_type, date_from, date_to, reason,
         requested_branch_id, transfer_type, duration)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        dentistId,
        request_type,
        date_from || null,
        date_to || null,
        reason || null,
        requested_branch_id || null,
        transfer_type || null,
        duration || null,
      ]
    );

    const requestId = result.insertId;

    const [[dentistRow]] = await pool.query(
      `SELECT name FROM users WHERE id = ?`,
      [dentistId]
    );

    const dentistName = dentistRow?.name || 'A dentist';
    const requestLabel = request_type === 'leave' ? 'leave' : 'transfer';

    const [admins] = await pool.query(
      `SELECT id
       FROM users
       WHERE LOWER(role) = 'admin'
         AND LOWER(status) = 'active'`
    );

    for (const admin of admins) {
      await pool.query(
        `INSERT INTO notifications
          (user_id, type, title, body, related_type, related_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          admin.id,
          'schedule_request',
          request_type === 'leave'
            ? 'New Leave Request'
            : 'New Transfer Request',
          `${dentistName} submitted a ${requestLabel} request. Please review and take action.`,
          'schedule_request',
          requestId,
        ]
      );
    }

    await logAudit(req, {
      action: 'schedule_request_created',
      description: `Submitted a ${requestLabel} request`,
      importantDetails: `Request ID: ${requestId}`,
    });

    return res.status(201).json({
      id: requestId,
      message: 'Request submitted',
    });
  } catch (err) {
    console.error('[schedule-requests POST]', err);
    return res.status(500).json({ message: 'Server error' });
  }
});

// ======================================================
// CHECK LEAVE REQUEST APPOINTMENT CONFLICTS
// ======================================================

router.get('/schedule-requests/leave-conflicts', requireRole('dentist'), async (req, res) => {
  const dentistId = getUserId(req);
  const dateFrom = normalizeDateKey(req.query.date_from);
  const dateTo = normalizeDateKey(req.query.date_to);

  if (!dateFrom || !dateTo || dateTo < dateFrom) {
    return res.status(400).json({
      message: 'Valid date_from and date_to are required.',
    });
  }

  try {
    const [rows] = await pool.query(
      `SELECT
         a.id,
         a.start_time,
         a.status,
         p.name AS patient_name,
         s.name AS service_name,
         b.name AS branch_name
       FROM appointments a
       JOIN users p ON p.id = a.patient_id
       LEFT JOIN services s ON s.id = a.service_id
       LEFT JOIN branches b ON b.id = a.branch_id
       WHERE a.dentist_id = ?
         AND a.status IN ('scheduled', 'arrived')
         AND DATE(a.start_time) BETWEEN ? AND ?
       ORDER BY a.start_time ASC`,
      [dentistId, dateFrom, dateTo]
    );

    return res.json({
      conflicts: rows.map((row) => {
        const when = formatAppointmentDateTime(row.start_time);

        return {
          id: row.id,
          date: when.date,
          time: when.time,
          rawDate: String(row.start_time || '').slice(0, 10),
          patientName: row.patient_name || 'Patient',
          serviceName: row.service_name || 'Appointment',
          branchName: row.branch_name || '',
          status: row.status,
        };
      }),
    });
  } catch (err) {
    console.error('[leave conflicts GET]', err);
    return res.status(500).json({
      message: 'Failed to check leave appointments.',
    });
  }
});

// ======================================================
// DENTIST PATIENT VISITS
// ======================================================

router.get('/patient-visits', requireRole('dentist'), async (req, res) => {
  const dentistId = getUserId(req);
  const month = parseInt(req.query.month, 10) || new Date().getMonth() + 1;
  const year = parseInt(req.query.year, 10) || new Date().getFullYear();

  try {
    const [rows] = await pool.query(
      `SELECT
         a.patient_id,
         DAY(a.start_time) AS day_of_month,
         CASE
           WHEN fa.first_appt >= DATE_FORMAT(a.start_time, '%Y-%m-01')
           THEN 'new'
           ELSE 'returning'
         END AS visit_type
       FROM appointments a
       JOIN (
         SELECT patient_id, MIN(start_time) AS first_appt
         FROM appointments
         WHERE dentist_id = ?
         GROUP BY patient_id
       ) fa ON fa.patient_id = a.patient_id
       WHERE a.dentist_id = ?
         AND YEAR(a.start_time) = ?
         AND MONTH(a.start_time) = ?
         AND a.status != 'cancelled'`,
      [dentistId, dentistId, year, month]
    );

    const daysInMonth = new Date(year, month, 0).getDate();
    const weekCount = Math.ceil(daysInMonth / 7);
    const newPatients = Array(weekCount).fill(0);
    const returningPatients = Array(weekCount).fill(0);

    for (const row of rows) {
      const weekIdx = Math.floor((row.day_of_month - 1) / 7);

      if (row.visit_type === 'new') {
        newPatients[weekIdx] += 1;
      } else {
        returningPatients[weekIdx] += 1;
      }
    }

    return res.json({ newPatients, returningPatients });
  } catch (err) {
    console.error('[dentist-patient-visits]', err);
    return res.status(500).json({ message: 'Server error' });
  }
});

// ======================================================
// GET DENTIST SCHEDULE REQUESTS
// ======================================================

router.get('/schedule-requests', requireRole('dentist'), async (req, res) => {
  const dentistId = getUserId(req);

  try {
    await ensureScheduleRequestRejectionReasonColumn();

    const [rows] = await pool.query(
      `SELECT
         sr.id,
         sr.request_type,
         sr.status,
         sr.date_from,
         sr.date_to,
         sr.reason,
         sr.rejection_reason,
         sr.transfer_type,
         sr.duration,
         sr.submitted_at,
         b.name AS requested_branch_name
       FROM schedule_requests sr
       LEFT JOIN branches b ON b.id = sr.requested_branch_id
       WHERE sr.dentist_id = ?
       ORDER BY sr.submitted_at DESC`,
      [dentistId]
    );

    return res.json(rows);
  } catch (err) {
    console.error('[schedule-requests GET]', err);
    return res.status(500).json({ message: 'Server error' });
  }
});

// ======================================================
// DENTIST CANCELS LEAVE REQUEST
// ======================================================

router.patch('/schedule-requests/:id/cancel', requireRole('dentist'), async (req, res) => {
  const requestId = Number.parseInt(req.params.id, 10);
  const dentistId = getUserId(req);

  if (!requestId) {
    return res.status(400).json({ message: 'Invalid request id.' });
  }

  try {
    await ensureScheduleRequestReviewSchema();

    const [existingRows] = await pool.query(
      `SELECT id, dentist_id, request_type, status
       FROM schedule_requests
       WHERE id = ?
         AND dentist_id = ?
       LIMIT 1`,
      [requestId, dentistId]
    );

    if (!existingRows.length) {
      return res.status(404).json({
        message: 'Leave request not found.',
      });
    }

    const request = existingRows[0];

    if (request.request_type !== 'leave') {
      return res.status(400).json({
        message: 'Only leave requests can be cancelled.',
      });
    }

    if (request.status !== 'pending') {
      return res.status(400).json({
        message: 'Only pending leave requests can be cancelled.',
      });
    }

    await pool.query(
      `UPDATE schedule_requests
       SET status = 'cancelled'
       WHERE id = ?
         AND dentist_id = ?`,
      [requestId, dentistId]
    );

    await logAudit(req, {
      action: 'schedule_request_cancelled',
      description: 'Cancelled a pending leave request',
      importantDetails: `Request ID: ${requestId}`,
    });

    return res.json({
      message: 'Leave request cancelled successfully.',
    });
  } catch (error) {
    console.error('[cancel leave request]', error);
    return res.status(500).json({
      message: 'Failed to cancel leave request.',
    });
  }
});

// ======================================================
// ADMIN GETS SCHEDULE REQUESTS

router.get('/admin/schedule-requests', requireRole('admin'), async (req, res) => {
  const status = String(req.query.status || '').trim().toLowerCase();

  try {
    await ensureScheduleRequestReviewSchema();

    const conditions = [];
    const params = [];

    if (status) {
      conditions.push('sr.status = ?');
      params.push(status);
    }

    const whereClause = conditions.length
      ? `WHERE ${conditions.join(' AND ')}`
      : '';

    const [rows] = await pool.query(
      `SELECT
         sr.id,
         sr.dentist_id,
         sr.request_type,
         sr.status,
         sr.date_from,
         sr.date_to,
         sr.reason,
         sr.rejection_reason,
         sr.requested_branch_id,
         sr.transfer_type,
         sr.duration,
         sr.submitted_at,
         u.name AS dentist_name,
         home_branch.address AS current_branch_address,
         requested_branch.name AS requested_branch_name
       FROM schedule_requests sr
       JOIN users u ON u.id = sr.dentist_id
       LEFT JOIN branches home_branch ON home_branch.id = u.home_branch_id
       LEFT JOIN branches requested_branch ON requested_branch.id = sr.requested_branch_id
       ${whereClause}
       ORDER BY
         CASE WHEN sr.status = 'pending' THEN 0 ELSE 1 END,
         sr.submitted_at DESC`,
      params
    );

    const dentistIds = [...new Set(rows.map((r) => r.dentist_id))];
    const dentistWorkdays = {};

    if (dentistIds.length > 0) {
      const [scheduleRows] = await pool.query(
        `SELECT dentist_id, weekday
         FROM dentist_schedules
         WHERE dentist_id IN (?)`,
        [dentistIds]
      );

      for (const s of scheduleRows) {
        if (!dentistWorkdays[s.dentist_id]) {
          dentistWorkdays[s.dentist_id] = new Set();
        }

        dentistWorkdays[s.dentist_id].add(Number(s.weekday));
      }
    }

    function countWorkingDays(dateFrom, dateTo, workdays) {
      if (!dateFrom || !dateTo || !workdays || workdays.size === 0) {
        return null;
      }

      let count = 0;
      const cur = new Date(`${dateFrom} 00:00:00`);
      const end = new Date(`${dateTo} 00:00:00`);

      while (cur <= end) {
        if (workdays.has(cur.getDay())) {
          count++;
        }

        cur.setDate(cur.getDate() + 1);
      }

      return count;
    }

    const enrichedRows = rows.map((r) => {
      const workdays = dentistWorkdays[r.dentist_id];

      const working_days =
        r.date_from && r.date_to
          ? countWorkingDays(
              String(r.date_from).slice(0, 10),
              String(r.date_to).slice(0, 10),
              workdays
            )
          : null;

      return {
        ...r,
        working_days,
      };
    });

    return res.json({ requests: enrichedRows });
  } catch (err) {
    console.error('[admin schedule-requests GET]', err);
    return res.status(500).json({ message: 'Server error' });
  }
});

// ADMIN APPROVES OR REJECTS SCHEDULE REQUEST
router.patch('/admin/schedule-requests/:id', requireRole('admin'), async (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const status = String(req.body.status || '').trim().toLowerCase();
  const rejectionReason = String(req.body.rejection_reason || '').trim();

  if (!id) {
    return res.status(400).json({ message: 'Invalid request id' });
  }

  if (!['approved', 'rejected'].includes(status)) {
    return res.status(400).json({
      message: 'status must be approved or rejected',
    });
  }

  if (status === 'rejected' && !rejectionReason) {
    return res.status(400).json({
      message: 'Rejection reason is required.',
    });
  }

  try {
    await ensureScheduleRequestReviewSchema();

    const [existingRows] = await pool.query(
      `SELECT id, dentist_id, request_type, status
       FROM schedule_requests
       WHERE id = ?
       LIMIT 1`,
      [id]
    );

    if (!existingRows.length) {
      return res.status(404).json({
        message: 'Schedule request not found',
      });
    }

    const request = existingRows[0];

    if (request.status === status) {
      return res.json({
        message: `Request already ${status}.`,
      });
    }

    await pool.query(
      `UPDATE schedule_requests
       SET status = ?,
           rejection_reason = ?,
           reviewed_at = CURRENT_TIMESTAMP,
           reviewed_by = ?
       WHERE id = ?`,
      [
        status,
        status === 'rejected' ? rejectionReason : null,
        getUserId(req),
        id,
      ]
    );

    await notifyDentistAboutRequestDecision(
      request.dentist_id,
      status,
      request.request_type,
      rejectionReason
    );

    await logAudit(req, {
      action: `schedule_request_${status}`,
      description: `${status === 'approved' ? 'Approved' : 'Rejected'} a dentist ${request.request_type} request`,
      importantDetails: `Request ID: ${id}${status === 'rejected' ? ` | Reason: ${rejectionReason}` : ''}`,
    });

    return res.json({
      message: `Request ${status}.`,
    });
  } catch (err) {
    console.error('[admin schedule-requests PATCH]', err);
    return res.status(500).json({ message: 'Server error' });
  }
});

// ADMIN AUDIT LOGS
router.get('/admin/audit-logs', requireRole('admin'), async (req, res) => {
  const { from, to } = req.query;

  try {
    const conditions = [
      "LOWER(TRIM(u.role)) IN ('admin', 'dentist', 'receptionist')",
    ];

    const params = [];

    if (from) {
      conditions.push('DATE(al.created_at) >= ?');
      params.push(from);
    }

    if (to) {
      conditions.push('DATE(al.created_at) <= ?');
      params.push(to);
    }

    const [rows] = await pool.query(
      `SELECT
         al.id,
         al.action,
         al.created_at,
         al.device_browser,
         al.log_status,
         al.branch_id,
         al.via_grant,
         al.details,
         u.name AS user_name,
         u.role AS user_role
       FROM audit_logs al
       INNER JOIN users u ON u.id = al.user_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY al.created_at DESC
       LIMIT 500`,
      params
    );

    // Standard descriptions for authentication activities.
    // These override older or inconsistent saved descriptions.
    const authenticationDetails = {
      login_success: {
        description: 'Successfully logged in',
        importantDetails: 'Staff account login',
      },
      login_failed: {
        description: 'Failed login attempt',
        importantDetails: 'Unsuccessful login attempt',
      },
      logout: {
        description: 'Successfully logged out',
        importantDetails: 'Staff account logout',
      },
      password_changed: {
        description: 'Changed account password',
        importantDetails: 'Password updated',
      },
    };

    // Fallback descriptions for older records without saved details.
    const actionDescriptions = {
      appointment_created: 'Receptionist created a new appointment.',
      appointment_cancelled: 'Receptionist cancelled an appointment.',
      appointment_status_changed: 'Receptionist updated the appointment status.',

      payment_recorded_by_staff: 'Staff recorded a payment.',
      payment_status_updated: 'Staff updated the payment status.',
      payment_receipt_reupload_enabled: 'Staff enabled receipt re-upload.',
      payment_amount_updated: 'Staff updated the payment amount.',

      treatment_created: 'Added a treatment record.',
      treatment_deleted: 'Deleted a treatment record.',

      inventory_item_added: 'Added an inventory item.',
      inventory_item_updated: 'Updated an inventory item.',
      inventory_item_deleted: 'Deleted an inventory item.',
      inventory_restock: 'Restocked an inventory item.',
      inventory_purchase_expense: 'Recorded an inventory purchase expense.',

      schedule_request_created: 'Dentist submitted a schedule request.',
      schedule_request_cancelled: 'Dentist cancelled a pending leave request.',
      schedule_request_approved: 'Approved a dentist schedule request.',
      schedule_request_rejected: 'Rejected a dentist schedule request.',

      clinic_logo_uploaded: 'Uploaded the clinic logo.',
      clinic_logo_saved: 'Updated the clinic logo.',
      clinic_logo_removed: 'Removed the clinic logo.',

      web_login_terms_updated: 'Updated staff login Terms and Conditions.',
      web_login_terms_removed: 'Removed staff login Terms and Conditions.',
    };

    const actionImportantDetails = {
      appointment_created: 'New appointment was added to the clinic schedule.',
      appointment_cancelled: 'Appointment was marked as cancelled.',
      appointment_status_changed: 'Appointment status was changed successfully.',

      payment_recorded_by_staff: 'Payment was recorded successfully.',
      payment_status_updated: 'Payment status was updated.',
      payment_receipt_reupload_enabled: 'Receipt upload was re-enabled.',
      payment_amount_updated: 'Payment amount was updated.',

      treatment_created: 'New treatment information was saved.',
      treatment_deleted: 'Treatment information was deleted.',

      inventory_item_added: 'New inventory item was added.',
      inventory_item_updated: 'Inventory item information was updated.',
      inventory_item_deleted: 'Inventory item was removed.',
      inventory_restock: 'Inventory stock quantity was increased.',
      inventory_purchase_expense: 'Inventory purchase expense was recorded.',

      schedule_request_created: 'A new dentist schedule request was submitted.',
      schedule_request_cancelled: 'Pending dentist leave request was cancelled.',
      schedule_request_approved: 'Dentist schedule request was approved.',
      schedule_request_rejected: 'Dentist schedule request was rejected.',

      clinic_logo_uploaded: 'New clinic logo was uploaded.',
      clinic_logo_saved: 'Clinic logo settings were saved.',
      clinic_logo_removed: 'Clinic logo was removed.',

      web_login_terms_updated: 'Staff login Terms and Conditions were updated.',
      web_login_terms_removed: 'Staff login Terms and Conditions were removed.',
    };

    const logs = rows.map((row) => {
      let details = row.details || {};

      // Parse JSON audit details.
      if (typeof details === 'string') {
        try {
          details = JSON.parse(details);
        } catch {
          details = {};
        }
      }

      if (
        !details ||
        typeof details !== 'object' ||
        Array.isArray(details)
      ) {
        details = {};
      }

      const action = String(row.action || '').toLowerCase();

      const authDetails = authenticationDetails[action];

      // Keep already formatted browser values.
      const storedDeviceBrowser = String(row.device_browser || '').trim();

      const deviceBrowser = !storedDeviceBrowser
        ? 'N/A'
        : storedDeviceBrowser.includes(' / ')
          ? storedDeviceBrowser
          : formatAuditDeviceBrowser(storedDeviceBrowser);

      return {
        ...row,

        // Authentication descriptions always use consistent labels.
        description: authDetails?.description || details.description || details.activityDetails || actionDescriptions[action] || 'No activity details available',

        important_details: authDetails?.importantDetails || details.importantDetails || details.important_details || details.important_details_text || actionImportantDetails[action] || 'N/A',

        module: getAuditModule(action),

        device_browser: deviceBrowser,

        log_status: row.log_status || 'success',
      };
    });

    return res.json({ logs });
  } catch (err) {
    console.error('[admin audit-logs]', err);

    return res.status(500).json({
      message: 'Server error',
    });
  }
});

module.exports = router;