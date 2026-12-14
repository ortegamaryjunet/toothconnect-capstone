const pool = require('../config/db');
const fs = require('fs');
const path = require('path');

const parseToothNumbers = (value) => {
  if (Array.isArray(value)) return value;

  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  return null;
};

const isValidId = (value) =>
  Number.isInteger(Number(value)) && Number(value) > 0;

const removeUploadedFiles = (files) => {
  if (!files) return;

  const uploaded = [
    ...(files.beforeImage || []),
    ...(files.afterImage || []),
  ];

  uploaded.forEach((file) => {
    if (file?.path && fs.existsSync(file.path)) {
      fs.unlink(file.path, () => {});
    }
  });
};

const deleteStoredImage = (imagePath) => {
  if (!imagePath) return;

  const normalizedPath = String(imagePath).replace(/^\/+/, '');
  const filePath = path.join(__dirname, '..', normalizedPath);

  if (fs.existsSync(filePath)) {
    fs.unlink(filePath, () => {});
  }
};

const getCompletedTreatmentPlan = async ({
  treatmentPlanId,
  appointmentId,
  patientId,
  dentistId,
}) => {
  const [rows] = await pool.execute(
    `SELECT
       tp.id,
       tp.appointment_id,
       tp.patient_id,
       tp.dentist_id,
       tp.tooth_number,
       tp.planned_treatment,
       tp.status
     FROM treatment_plans tp
     WHERE tp.id = ?
       AND tp.appointment_id = ?
       AND tp.patient_id = ?
       AND tp.dentist_id = ?
       AND tp.status = 'completed'
     LIMIT 1`,
    [treatmentPlanId, appointmentId, patientId, dentistId]
  );

  return rows[0] || null;
};

const getTreatmentToothScope = async (plan) => {
  const treatmentName = String(plan.planned_treatment || '').trim();
  const isBraces = /braces/i.test(treatmentName);

  if (isBraces) {
    const [rows] = await pool.execute(`SELECT tooth_number FROM treatment_plans WHERE appointment_id = ? AND patient_id = ? AND dentist_id = ? AND planned_treatment = ? AND status = 'completed' ORDER BY tooth_number ASC`, 
        [plan.appointment_id, plan.patient_id, plan.dentist_id, plan.planned_treatment]);

    return {
      tooth_scope: 'All',
      tooth_numbers: null,
    };
  }

  return {
    tooth_scope: 'Selected',
    tooth_numbers: [Number(plan.tooth_number)],
  };
};

const createDentalChart = async (req, res) => {
  try {
    const { appointment_id, treatment_plan_id, patient_id, dentist_id, notes } = req.body;
    const requiredFields = { appointment_id, treatment_plan_id, patient_id, dentist_id };

    const missingFields = Object.entries(requiredFields).filter(([, value]) => !String(value ?? '').trim()).map(([key]) => key);

    if (missingFields.length > 0) {
      removeUploadedFiles(req.files);
      return res.status(400).json({
        success: false,
        message: 'Appointment, treatment plan, patient, and dentist are required.',
        missingFields,
      });
    }

    if (!isValidId(appointment_id) || !isValidId(treatment_plan_id) || !isValidId(patient_id) || !isValidId(dentist_id)) {
      removeUploadedFiles(req.files);
      return res.status(400).json({
        success: false,
        message: 'Appointment, treatment plan, patient, and dentist IDs must be valid.',
      });
    }

    const [appointments] = await pool.execute(
      `SELECT id, patient_id, dentist_id FROM appointments WHERE id = ? AND patient_id = ? AND dentist_id = ? LIMIT 1`,
      [appointment_id, patient_id, dentist_id]
    );

    if (appointments.length === 0) {
      removeUploadedFiles(req.files);
      return res.status(400).json({
        success: false,
        message: 'The selected appointment does not match this patient and dentist.',
      });
    }

    const plan = await getCompletedTreatmentPlan({
      treatmentPlanId: Number(treatment_plan_id),
      appointmentId: Number(appointment_id),
      patientId: Number(patient_id),
      dentistId: Number(dentist_id),
    });

    if (!plan) {
      removeUploadedFiles(req.files);
      return res.status(400).json({
        success: false,
        message: 'Select a completed treatment plan linked to this appointment.',
      });
    }

    const beforeImage = req.files?.beforeImage?.[0];
    const afterImage = req.files?.afterImage?.[0];

    if (!beforeImage || !afterImage) {
      removeUploadedFiles(req.files);
      return res.status(400).json({
        success: false,
        message: 'Before and after treatment photos are required.',
      });
    }

    const toothScope = await getTreatmentToothScope(plan);
    const procedure = String(plan.planned_treatment || '').trim();

    const [result] = await pool.execute(
      `INSERT INTO dental_chart_tbl (appointment_id, treatment_plan_id, patient_id, dentist_id, tooth_scope, tooth_numbers, procedure_treatment, before_image, after_image, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        appointment_id,
        treatment_plan_id,
        patient_id,
        dentist_id,
        toothScope.tooth_scope,
        toothScope.tooth_numbers ? JSON.stringify(toothScope.tooth_numbers) : null,
        procedure, `/uploads/dental-chart/${beforeImage.filename}`, `/uploads/dental-chart/${afterImage.filename}`,
        notes?.trim() || null,
      ]
    );

    const [savedRows] = await pool.execute(
      `SELECT
         dc.*,
         tp.tooth_number AS treatment_plan_tooth_number,
         tp.planned_treatment,
         tp.status AS treatment_plan_status,
         u.name AS dentist_name
       FROM dental_chart_tbl dc
       LEFT JOIN treatment_plans tp ON tp.id = dc.treatment_plan_id
       LEFT JOIN users u ON u.id = dc.dentist_id
       WHERE dc.chart_id = ?`,
      [result.insertId]
    );

    const record = savedRows[0];

    return res.status(201).json({
      success: true,
      message: 'Tooth photo comparison saved successfully.',
      data: { ...record, tooth_numbers: parseToothNumbers(record.tooth_numbers) },
    });
  } catch (error) {
    removeUploadedFiles(req.files);
    console.error('Create dental chart error:', error);
    console.error('Database error code:', error.code);
    console.error('Database error message:', error.sqlMessage || error.message);

    return res.status(500).json({
      success: false,
      message: process.env.NODE_ENV === 'production' ? 'Failed to save tooth photo comparison.' : error.sqlMessage || error.message || 'Failed to save tooth photo comparison.',
    errorCode: process.env.NODE_ENV === 'production' ? null : error.code || null,
    });
  }
};

const getPatientDentalChart = async (req, res) => {
  try {
    const { patientId } = req.params;

    if (!isValidId(patientId)) {
      return res.status(400).json({ success: false, message: 'A valid patient ID is required.' });
    }

    const [rows] = await pool.execute(
      `SELECT
         dc.*,
         tp.tooth_number AS treatment_plan_tooth_number,
         tp.planned_treatment,
         tp.status AS treatment_plan_status,
         u.name AS dentist_name
       FROM dental_chart_tbl dc
       LEFT JOIN treatment_plans tp ON tp.id = dc.treatment_plan_id
       LEFT JOIN users u ON u.id = dc.dentist_id
       WHERE dc.patient_id = ?
       ORDER BY dc.uploaded_at DESC`,
      [patientId]
    );

    const records = rows.map((record) => ({ ...record, tooth_numbers: parseToothNumbers(record.tooth_numbers) }));
    return res.status(200).json({ success: true, data: records });
  } catch (error) {
    console.error('Get dental chart error:', error);
    console.error('Database error code:', error.code);
    console.error('Database error message:', error.sqlMessage || error.message);

    return res.status(500).json({
      success: false,
      message: process.env.NODE_ENV === 'production' ? 'Failed to retrieve tooth photo comparisons.' : error.sqlMessage || error.message || 'Failed to retrieve tooth photo comparisons.',
      errorCode: process.env.NODE_ENV === 'production' ? null : error.code || null,
    });
  }
};

const getDentalChartById = async (req, res) => {
  try {
    const { chartId } = req.params;

    if (!isValidId(chartId)) {
      return res.status(400).json({ success: false, message: 'A valid photo comparison ID is required.' });
    }

    const [rows] = await pool.execute(
      `SELECT
         dc.*,
         tp.tooth_number AS treatment_plan_tooth_number,
         tp.planned_treatment,
         tp.status AS treatment_plan_status,
         u.name AS dentist_name
       FROM dental_chart_tbl dc
       LEFT JOIN treatment_plans tp ON tp.id = dc.treatment_plan_id
       LEFT JOIN users u ON u.id = dc.dentist_id
       WHERE dc.chart_id = ?
       LIMIT 1`,
      [chartId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Tooth photo comparison not found.' });
    }

    return res.status(200).json({
      success: true,
      data: { ...rows[0], tooth_numbers: parseToothNumbers(rows[0].tooth_numbers) },
    });
  } catch (error) {
    console.error('Get dental chart record error:', error);

    return res.status(500).json({
      success: false,
      message: process.env.NODE_ENV === 'production' ? 'Failed to retrieve tooth photo comparison.' : error.sqlMessage || error.message || 'Failed to retrieve tooth photo comparison.',
    });
  }
};

const updateDentalChart = async (req, res) => {
  try {
    const { chartId } = req.params;
    const { notes } = req.body;

    if (!isValidId(chartId)) {
      removeUploadedFiles(req.files);
      return res.status(400).json({ success: false, message: 'A valid photo comparison ID is required.' });
    }

    const [existingRows] = await pool.execute(
      `SELECT * FROM dental_chart_tbl WHERE chart_id = ? LIMIT 1`,
      [chartId]
    );

    if (existingRows.length === 0) {
      removeUploadedFiles(req.files);
      return res.status(404).json({ success: false, message: 'Tooth photo comparison not found.' });
    }

    const existing = existingRows[0];

    if (!existing.treatment_plan_id) {
      removeUploadedFiles(req.files);
      return res.status(400).json({
        success: false,
        message: 'This older photo comparison is not linked to a treatment plan. Create a new comparison from a completed treatment plan.',
      });
    }

    const plan = await getCompletedTreatmentPlan({
      treatmentPlanId: Number(existing.treatment_plan_id),
      appointmentId: Number(existing.appointment_id),
      patientId: Number(existing.patient_id),
      dentistId: Number(existing.dentist_id),
    });

    if (!plan) {
      removeUploadedFiles(req.files);
      return res.status(400).json({
        success: false,
        message: 'The linked treatment plan must still be completed to edit this photo comparison.',
      });
    }

    const beforeImage = req.files?.beforeImage?.[0];
    const afterImage = req.files?.afterImage?.[0];

    const newBeforeImage = beforeImage ? `/uploads/dental-chart/${beforeImage.filename}` : existing.before_image;

    const newAfterImage = afterImage ? `/uploads/dental-chart/${afterImage.filename}` : existing.after_image;

    const toothScope = await getTreatmentToothScope(plan);

    await pool.execute(
      `UPDATE dental_chart_tbl SET tooth_scope = ?, tooth_numbers = ?, procedure_treatment = ?, before_image = ?, after_image = ?, notes = ? WHERE chart_id = ?`,
      [
        toothScope.tooth_scope,
        toothScope.tooth_numbers ? JSON.stringify(toothScope.tooth_numbers) : null,
        String(plan.planned_treatment).trim(),
        newBeforeImage,
        newAfterImage,
        notes !== undefined ? (notes?.trim() || null) : existing.notes,
        chartId,
      ]
    );

    if (beforeImage) deleteStoredImage(existing.before_image);
    if (afterImage) deleteStoredImage(existing.after_image);

    const [updatedRows] = await pool.execute(
      `SELECT
         dc.*,
         tp.tooth_number AS treatment_plan_tooth_number,
         tp.planned_treatment,
         tp.status AS treatment_plan_status,
         u.name AS dentist_name
       FROM dental_chart_tbl dc
       LEFT JOIN treatment_plans tp ON tp.id = dc.treatment_plan_id
       LEFT JOIN users u ON u.id = dc.dentist_id
       WHERE dc.chart_id = ?`,
      [chartId]
    );

    return res.status(200).json({
      success: true,
      message: 'Tooth photo comparison updated successfully.',
      data: { ...updatedRows[0], tooth_numbers: parseToothNumbers(updatedRows[0].tooth_numbers) },
    });
  } catch (error) {
    removeUploadedFiles(req.files);
    console.error('Update dental chart error:', error);
    console.error('Database error code:', error.code);
    console.error('Database error message:', error.sqlMessage || error.message);

    return res.status(500).json({
      success: false,
      message: process.env.NODE_ENV === 'production' ? 'Failed to update tooth photo comparison.' : error.sqlMessage || error.message || 'Failed to update tooth photo comparison.',
      errorCode: process.env.NODE_ENV === 'production' ? null : error.code || null,
    });
  }
};

const deleteDentalChart = async (req, res) => {
  try {
    const { chartId } = req.params;

    if (!isValidId(chartId)) {
      return res.status(400).json({
        success: false,
        message: 'A valid photo comparison ID is required.',
      });
    }

    const [rows] = await pool.execute(
      `SELECT before_image, after_image FROM dental_chart_tbl WHERE chart_id = ? LIMIT 1`,
      [chartId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Tooth photo comparison not found.' });
    }

    await pool.execute('DELETE FROM dental_chart_tbl WHERE chart_id = ?', [chartId]);

    deleteStoredImage(rows[0].before_image);
    deleteStoredImage(rows[0].after_image);

    return res.status(200).json({
      success: true,
      message: 'Tooth photo comparison deleted successfully.',
    });
  } catch (error) {
    console.error('Delete dental chart error:', error);

    return res.status(500).json({
      success: false,
      message: process.env.NODE_ENV === 'production' ? 'Failed to delete tooth photo comparison.' : error.sqlMessage || error.message || 'Failed to delete tooth photo comparison.',
    });
  }
};

module.exports = { createDentalChart, getPatientDentalChart, getDentalChartById, updateDentalChart, deleteDentalChart };