const express = require('express');
const fs = require('fs');
const multer = require('multer');
const path = require('path');
const pool = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');
const { parseDeviceBrowser } = require('../utils/deviceParser');

const router = express.Router();

const attachmentUploadDir = path.join(__dirname, '../../uploads/treatment-plan-attachments');
const allowedAttachmentTypes = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
]);

if (!fs.existsSync(attachmentUploadDir)) {
  fs.mkdirSync(attachmentUploadDir, { recursive: true });
}

const upload = multer({
  storage: multer.diskStorage({
    destination(_req, _file, cb) {
      cb(null, attachmentUploadDir);
    },
    filename(_req, file, cb) {
      const ext = path.extname(file.originalname || '').toLowerCase();
      const safeBase = path
        .basename(file.originalname || 'attachment', ext)
        .replace(/[^a-zA-Z0-9_-]/g, '-')
        .slice(0, 60);
      cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}-${safeBase}${ext}`);
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter(_req, file, cb) {
    if (!allowedAttachmentTypes.has(String(file.mimetype || '').toLowerCase())) {
      return cb(new Error('Only image and PDF attachments are allowed.'));
    }
    cb(null, true);
  },
});

router.use(authenticate);

// Save treatment-plan activities in the shared audit_logs table.
// Audit failures are logged but do not interrupt the main treatment-plan action.
async function logTreatmentPlanAudit(req, {
  action,
  description,
  importantDetails = 'N/A',
  patientId = null,
  dentistId = null,
  branchId = null,
  extraDetails = {},
}) {
  try {
    const userId = req.user?.user_id || req.user?.id;

    if (!userId) {
      console.error('[treatment-plan audit] Missing authenticated user ID.');
      return;
    }

    const platform = 'web';
    const userAgent = req.headers['user-agent'] || '';
    const deviceBrowser = String(
      parseDeviceBrowser(userAgent, platform, req.headers['x-app-os']) || userAgent || ''
    ).slice(0, 120);

    let resolvedBranchId =
      branchId ||
      req.user?.branch_id ||
      req.user?.home_branch_id ||
      null;

    if (!resolvedBranchId && patientId) {
      const query = dentistId
        ? `SELECT branch_id FROM appointments
           WHERE patient_id = ? AND dentist_id = ?
           ORDER BY id DESC LIMIT 1`
        : `SELECT branch_id FROM appointments
           WHERE patient_id = ?
           ORDER BY id DESC LIMIT 1`;
      const queryParams = dentistId ? [patientId, dentistId] : [patientId];
      const [appointments] = await pool.query(query, queryParams);
      resolvedBranchId = appointments[0]?.branch_id || null;
    }

    await pool.query(
      `INSERT INTO audit_logs
        (user_id, action, device_browser, log_status, branch_id, details)
       VALUES (?, ?, ?, 'success', ?, ?)`,
      [
        userId,
        String(action || 'treatment_activity').slice(0, 100),
        deviceBrowser || null,
        resolvedBranchId,
        JSON.stringify({
          description,
          importantDetails,
          module: 'Patient Records',
          patient_id: patientId,
          dentist_id: dentistId,
          ...extraDetails,
        }),
      ]
    );
  } catch (error) {
    console.error('[treatment-plan audit]', error);
  }
}

async function getAppointmentForTreatment({ appointmentId, patientId, dentistId, role }) {
  const [rows] = await pool.query(
    `SELECT id, patient_id, dentist_id, branch_id
     FROM appointments
     WHERE id = ? AND patient_id = ?
     LIMIT 1`,
    [appointmentId, patientId]
  );

  if (!rows.length) return null;
  const appointment = rows[0];
  if (role === 'dentist' && Number(appointment.dentist_id) !== Number(dentistId)) {
    return null;
  }
  if (dentistId && Number(appointment.dentist_id) !== Number(dentistId)) {
    return null;
  }
  return appointment;
}

async function loadPlanForAccess(planId, user) {
  const [rows] = await pool.query(
    `SELECT tp.*, a.branch_id
     FROM treatment_plans tp
     LEFT JOIN appointments a ON a.id = tp.appointment_id
     WHERE tp.id = ?
     LIMIT 1`, 
    [planId]
  );

  if (rows.length === 0) return null;

  const plan = rows[0];
  const role = user.role;
  const userId = user.user_id || user.id;
  const userBranches = user.branches || [];

  if (role === 'patient' && Number(plan.patient_id) !== Number(userId)) {
    const err = new Error('You can only view your own treatment plan attachments');
    err.statusCode = 403;
    throw err;
  }

  if (role === 'dentist') {
    const [check] = await pool.query(
      `SELECT 1 FROM appointments WHERE id = ? AND dentist_id = ? AND patient_id = ? LIMIT 1`,
      [plan.appointment_id, userId, plan.patient_id]
    );
    if (check.length === 0) {
      const err = new Error('You have no appointments with this patient');
      err.statusCode = 403;
      throw err;
    }
  }

  if (role === 'receptionist' && userBranches.length > 0) {
    const [check] = await pool.query(
      `SELECT 1 FROM appointments
       WHERE id = ? AND patient_id = ? AND branch_id IN (${userBranches.map(() => '?').join(',')})
       LIMIT 1`,
      [plan.appointment_id, plan.patient_id, ...userBranches]
    );
    if (check.length === 0) {
      const err = new Error('No appointments at your branch for this patient');
      err.statusCode = 403;
      throw err;
    }
  }

  return plan;
}

async function listAttachments(planIds) {
  if (!Array.isArray(planIds) || planIds.length === 0) return {};

  const [attachments] = await pool.query(
    `SELECT id, treatment_plan_id, file_name, file_url, mime_type, file_size, uploaded_at
     FROM treatment_plan_attachments
     WHERE treatment_plan_id IN (${planIds.map(() => '?').join(',')})
     ORDER BY uploaded_at DESC, id DESC`,
    planIds
  );

  return attachments.reduce((acc, attachment) => {
    const key = attachment.treatment_plan_id;
    if (!acc[key]) acc[key] = [];
    acc[key].push(attachment);
    return acc;
  }, {});
}

router.get('/by-patient/:patientId', async (req, res) => {
  const patientId = parseInt(req.params.patientId, 10);
  const role = req.user.role;
  const userId = req.user.user_id || req.user.id;
  const userBranches = req.user.branches || [];

  try {
    if (role === 'patient') {
      if (patientId !== userId) {
        return res.status(403).json({ message: 'You can only view your own treatment plans' });
      }
    }

    if (role === 'dentist') {
      const [check] = await pool.query(
        `SELECT 1 FROM appointments WHERE dentist_id = ? AND patient_id = ? LIMIT 1`,
        [userId, patientId]
      );
      if (check.length === 0) {
        return res.status(403).json({ message: 'You have no appointments with this patient' });
      }
    }

    if (role === 'receptionist') {
      if (userBranches.length > 0) {
        const [check] = await pool.query(
          `SELECT 1 FROM appointments
           WHERE patient_id = ? AND branch_id IN (${userBranches.map(() => '?').join(',')})
           LIMIT 1`,
          [patientId, ...userBranches]
        );
        if (check.length === 0) {
          return res.status(403).json({ message: 'No appointments at your branch for this patient' });
        }
      }
    }

    const [rows] = await pool.query(
      `SELECT
         tp.id, tp.appointment_id, tp.patient_id, tp.dentist_id, tp.tooth_number,
         tp.planned_treatment, tp.status, tp.notes, tp.date_completed,
         tp.created_at, tp.updated_at,
         d.name AS dentist_name
       FROM treatment_plans tp
       JOIN users d ON d.id = tp.dentist_id
       WHERE tp.patient_id = ?
       ORDER BY tp.tooth_number ASC, tp.created_at DESC`,
      [patientId]
    );

    const attachmentsByPlan = await listAttachments(rows.map((row) => row.id));
    const plans = rows.map((row) => ({
      ...row,
      attachments: attachmentsByPlan[row.id] || [],
      attachment_count: (attachmentsByPlan[row.id] || []).length,
    }));

    res.json({ patient_id: patientId, plans });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/', requireRole('dentist', 'admin'), async (req, res) => {
  const { appointment_id, patient_id, tooth_number, planned_treatment, status, notes, date_completed } = req.body;
  const userId = req.user.user_id || req.user.id;
  const role = req.user.role;

  if (!appointment_id || !patient_id || !tooth_number || !planned_treatment) {
    return res.status(400).json({ message: 'appointment_id, patient_id, tooth_number, and planned_treatment are required' });
  }

  if (tooth_number < 11 || tooth_number > 48) {
    return res.status(400).json({ message: 'tooth_number must be valid FDI notation (11–48)' });
  }

  const allowedStatuses = ['planned', 'in_progress', 'completed'];
  const planStatus = status && allowedStatuses.includes(status) ? status : 'planned';

  try {
    const dentistId = role === 'admin'
      ? Number(req.body.dentist_id || userId)
      : Number(userId);
    const appointment = await getAppointmentForTreatment({
      appointmentId: Number(appointment_id),
      patientId: Number(patient_id),
      dentistId,
      role,
    });
    if (!appointment) {
      return res.status(400).json({ message: 'The selected appointment does not match this patient and dentist.' });
    }

    const [result] = await pool.query(
      `INSERT INTO treatment_plans
         (appointment_id, patient_id, dentist_id, tooth_number, planned_treatment, status, notes, date_completed)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        appointment.id,
        patient_id,
        dentistId,
        tooth_number,
        planned_treatment.trim(),
        planStatus,
        notes ? notes.trim() : null,
        date_completed || null,
      ]
    );

    await logTreatmentPlanAudit(req, {
      action: 'treatment_created',
      description: `Created treatment plan for tooth ${tooth_number}.`,
      importantDetails: `Patient ID: ${patient_id} | Tooth: ${tooth_number} | Treatment: ${planned_treatment.trim()} | Status: ${planStatus}`,
      patientId: patient_id,
      dentistId,
      branchId: appointment.branch_id,
      extraDetails: {
        appointment_id: appointment.id,
        treatment_plan_id: result.insertId,
        tooth_number,
        status: planStatus,
        planned_treatment: planned_treatment.trim(),
      },
    });

    res.status(201).json({ id: result.insertId, appointment_id: appointment.id, message: 'Treatment plan created' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/bulk', requireRole('dentist', 'admin'), async (req, res) => {
  const { appointment_id, patient_id, tooth_numbers, planned_treatment, status, notes, date_completed } = req.body;
  const userId = req.user.user_id || req.user.id;
  const role = req.user.role;

  if (!appointment_id || !patient_id || !Array.isArray(tooth_numbers) || tooth_numbers.length === 0 || !planned_treatment) {
    return res.status(400).json({ message: 'appointment_id, patient_id, tooth_numbers (array), and planned_treatment are required' });
  }

  const validTeeth = tooth_numbers.filter(t => Number.isInteger(t) && t >= 11 && t <= 48);
  if (validTeeth.length === 0) {
    return res.status(400).json({ message: 'No valid FDI tooth numbers provided (11–48)' });
  }

  const allowedStatuses = ['planned', 'in_progress', 'completed'];
  const planStatus = status && allowedStatuses.includes(status) ? status : 'planned';

  try {
    const dentistId = role === 'admin'
      ? Number(req.body.dentist_id || userId)
      : Number(userId);
    const appointment = await getAppointmentForTreatment({
      appointmentId: Number(appointment_id),
      patientId: Number(patient_id),
      dentistId,
      role,
    });
    if (!appointment) {
      return res.status(400).json({ message: 'The selected appointment does not match this patient and dentist.' });
    }
    const cleanTreatment = planned_treatment.trim();
    const cleanNotes = notes ? notes.trim() : null;

    const values = validTeeth.map(tooth => [
      appointment.id,
      patient_id,
      dentistId,
      tooth,
      cleanTreatment,
      planStatus,
      cleanNotes,
      date_completed || null,
    ]);

    const [bulkResult] = await pool.query(
      `INSERT INTO treatment_plans
         (appointment_id, patient_id, dentist_id, tooth_number, planned_treatment, status, notes, date_completed)
       VALUES ?`,
      [values]
    );

    await logTreatmentPlanAudit(req, {
      action: 'treatment_created',
      description: `Created ${validTeeth.length} treatment plans.`,
      importantDetails: `Patient ID: ${patient_id} | Teeth: ${validTeeth.join(', ')} | Treatment: ${cleanTreatment} | Status: ${planStatus}`,
      patientId: patient_id,
      dentistId,
      branchId: appointment.branch_id,
      extraDetails: {
        appointment_id: appointment.id,
        created_count: validTeeth.length,
        tooth_numbers: validTeeth,
        first_insert_id: bulkResult.insertId || null,
        status: planStatus,
        planned_treatment: cleanTreatment,
      },
    });

    res.status(201).json({ appointment_id: appointment.id, message: `${validTeeth.length} treatment plans created` });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.patch('/:id', requireRole('dentist', 'admin'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const userId = req.user.user_id || req.user.id;
  const role = req.user.role;
  const { planned_treatment, status, notes, date_completed } = req.body;

  try {
    const [rows] = await pool.query('SELECT * FROM treatment_plans WHERE id = ?', [id]);
    if (rows.length === 0) return res.status(404).json({ message: 'Plan not found' });
    const plan = rows[0];

    if (role === 'dentist' && Number(plan.dentist_id) !== Number(userId)) {
      return res.status(403).json({ message: 'You can only edit your own treatment plans' });
    }

    const allowedStatuses = ['planned', 'in_progress', 'completed'];
    const planStatus = status && allowedStatuses.includes(status) ? status : plan.status;

    const updatedTreatment = planned_treatment
      ? planned_treatment.trim()
      : plan.planned_treatment;
    const updatedNotes = notes !== undefined
      ? (notes ? notes.trim() : null)
      : plan.notes;
    const updatedDateCompleted = date_completed !== undefined
      ? (date_completed || null)
      : plan.date_completed;

    const changes = {};
    if (updatedTreatment !== plan.planned_treatment) {
      changes.planned_treatment = {
        before: plan.planned_treatment,
        after: updatedTreatment,
      };
    }
    if (planStatus !== plan.status) {
      changes.status = { before: plan.status, after: planStatus };
    }
    if (updatedNotes !== plan.notes) {
      changes.notes_updated = true;
    }
    if (String(updatedDateCompleted || '') !== String(plan.date_completed || '')) {
      changes.date_completed = {
        before: plan.date_completed || null,
        after: updatedDateCompleted,
      };
    }

    await pool.query(
      `UPDATE treatment_plans
       SET planned_treatment = ?,
           status = ?,
           notes = ?,
           date_completed = ?
       WHERE id = ?`,
      [updatedTreatment, planStatus, updatedNotes, updatedDateCompleted, id]
    );

    await logTreatmentPlanAudit(req, {
      action: 'treatment_updated',
      description: `Updated treatment plan for tooth ${plan.tooth_number}.`,
      importantDetails: `Treatment Plan ID: ${id} | Patient ID: ${plan.patient_id} | Tooth: ${plan.tooth_number} | Status: ${plan.status} to ${planStatus}`,
      patientId: plan.patient_id,
      dentistId: plan.dentist_id,
      extraDetails: {
        treatment_plan_id: id,
        tooth_number: plan.tooth_number,
        previous_status: plan.status,
        new_status: planStatus,
        changes,
      },
    });

    res.json({ message: 'Treatment plan updated' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/:id', requireRole('dentist', 'admin'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const userId = req.user.user_id || req.user.id;
  const role = req.user.role;

  try {
    const [rows] = await pool.query('SELECT * FROM treatment_plans WHERE id = ?', [id]);
    if (rows.length === 0) return res.status(404).json({ message: 'Plan not found' });
    const plan = rows[0];

    if (role === 'dentist' && Number(plan.dentist_id) !== Number(userId)) {
      return res.status(403).json({ message: 'You can only delete your own treatment plans' });
    }

    await pool.query('DELETE FROM treatment_plans WHERE id = ?', [id]);

    await logTreatmentPlanAudit(req, {
      action: 'treatment_deleted',
      description: `Deleted treatment plan for tooth ${plan.tooth_number}.`,
      importantDetails: `Treatment Plan ID: ${id} | Patient ID: ${plan.patient_id} | Tooth: ${plan.tooth_number} | Treatment: ${plan.planned_treatment}`,
      patientId: plan.patient_id,
      dentistId: plan.dentist_id,
      extraDetails: {
        treatment_plan_id: id,
        tooth_number: plan.tooth_number,
        planned_treatment: plan.planned_treatment,
        previous_status: plan.status,
      },
    });

    res.json({ message: 'Treatment plan deleted' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/:id/attachments', async (req, res) => {
  const planId = parseInt(req.params.id, 10);

  try {
    const plan = await loadPlanForAccess(planId, req.user);
    if (!plan) return res.status(404).json({ message: 'Plan not found' });

    const attachmentsByPlan = await listAttachments([planId]);
    res.json({ attachments: attachmentsByPlan[planId] || [] });
  } catch (err) {
    console.error(err);
    res.status(err.statusCode || 500).json({ message: err.message || 'Server error' });
  }
});

router.post(
  '/:id/attachments',
  requireRole('dentist'),
  upload.array('attachments', 10),
  async (req, res) => {
    const planId = parseInt(req.params.id, 10);

    try {
      const plan = await loadPlanForAccess(planId, req.user);
      if (!plan) return res.status(404).json({ message: 'Plan not found' });

      if (Number(plan.dentist_id) !== Number(req.user.user_id || req.user.id)) {
        return res.status(403).json({ message: 'You can only add attachments to your own treatment plans' });
      }

      if (!req.files || req.files.length === 0) {
        return res.status(400).json({ message: 'At least one attachment is required' });
      }

      const values = req.files.map((file) => [
        planId,
        req.user.user_id,
        file.originalname,
        `/uploads/treatment-plan-attachments/${file.filename}`,
        file.mimetype,
        file.size,
      ]);

      await pool.query(
        `INSERT INTO treatment_plan_attachments
           (treatment_plan_id, uploaded_by, file_name, file_url, mime_type, file_size)
         VALUES ?`,
        [values]
      );

      await logTreatmentPlanAudit(req, {
        action: 'treatment_attachments_uploaded',
        description: `Uploaded ${req.files.length} attachment${req.files.length === 1 ? '' : 's'} to a treatment plan.`,
        importantDetails: `Treatment Plan ID: ${planId} | Patient ID: ${plan.patient_id} | Files: ${req.files.map((file) => file.originalname).join(', ')}`,
        patientId: plan.patient_id,
        dentistId: plan.dentist_id,
        branchId: plan.branch_id,
        extraDetails: {
          treatment_plan_id: planId,
          attachment_count: req.files.length,
          file_names: req.files.map((file) => file.originalname),
        },
      });

      const attachmentsByPlan = await listAttachments([planId]);
      res.status(201).json({
        message: 'Attachments uploaded',
        attachments: attachmentsByPlan[planId] || [],
      });
    } catch (err) {
      if (req.files) {
        req.files.forEach((file) => {
          fs.unlink(file.path, () => {});
        });
      }
      console.error(err);
      res.status(err.statusCode || 500).json({ message: err.message || 'Server error' });
    }
  }
);

router.delete('/attachments/:attachmentId', requireRole('dentist'), async (req, res) => {
  const attachmentId = parseInt(req.params.attachmentId, 10);

  try {
    const [rows] = await pool.query(
      `SELECT tpa.*, tp.dentist_id, tp.patient_id
       FROM treatment_plan_attachments tpa
       JOIN treatment_plans tp ON tp.id = tpa.treatment_plan_id
       WHERE tpa.id = ?`,
      [attachmentId]
    );

    if (rows.length === 0) return res.status(404).json({ message: 'Attachment not found' });

    const attachment = rows[0];
    if (attachment.dentist_id !== req.user.user_id && attachment.uploaded_by !== req.user.user_id) {
      return res.status(403).json({ message: 'You can only delete attachments from your own treatment plans' });
    }

    await pool.query('DELETE FROM treatment_plan_attachments WHERE id = ?', [attachmentId]);

    await logTreatmentPlanAudit(req, {
      action: 'treatment_attachment_deleted',
      description: 'Deleted an attachment from a treatment plan.',
      importantDetails: `Attachment ID: ${attachmentId} | Treatment Plan ID: ${attachment.treatment_plan_id} | File: ${attachment.file_name}`,
      patientId: attachment.patient_id || null,
      dentistId: attachment.dentist_id,
      extraDetails: {
        attachment_id: attachmentId,
        treatment_plan_id: attachment.treatment_plan_id,
        file_name: attachment.file_name,
      },
    });

    if (attachment.file_url) {
      const relativePath = String(attachment.file_url).replace(/^\/uploads\//, '');
      const filePath = path.join(__dirname, '../../uploads', relativePath);
      fs.unlink(filePath, () => {});
    }

    res.json({ message: 'Attachment deleted' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;