const pool = require('../config/db');
const { sendPrescriptionEmail } = require('../services/email');
const { sendPrescriptionNotification } = require('../services/pushNotificationService');

const createPrescription = async (req, res) => {
  try {
    const {
      patient_id,
      dentist_id,
      medicine_name,
      dosage,
      frequency,
      duration,
      instructions,
    } = req.body;

    const requiredFields = {
      patient_id,
      dentist_id,
      medicine_name,
      dosage,
      frequency,
      duration,
    };

    const missingFields = Object.entries(requiredFields)
      .filter(([key, value]) => !String(value ?? '').trim())
      .map(([key]) => key);

    if (missingFields.length > 0) {
      return res.status(400).json({
        success: false,
        message: 'Please complete all required prescription fields.',
        missingFields,
      });
    }

    const [patients] = await pool.execute(
      "SELECT id, name, email FROM users WHERE id = ? AND role = 'patient'",
      [patient_id]
    );

    if (patients.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Patient not found.',
      });
    }

    const [dentists] = await pool.execute(
      "SELECT id, name FROM users WHERE id = ? AND role = 'dentist'",
      [dentist_id]
    );

    if (dentists.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Dentist not found.',
      });
    }

    const patient = patients[0];
    const dentistName = dentists[0].name;

    const [result] = await pool.execute(
      `INSERT INTO prescriptions_tbl
        (patient_id, dentist_id, medicine_name, dosage, frequency, duration, instructions, prescribed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        patient_id,
        dentist_id,
        medicine_name.trim(),
        dosage.trim(),
        frequency.trim(),
        duration.trim(),
        instructions?.trim() || null,
      ]
    );

    const [savedRows] = await pool.execute(
      'SELECT * FROM prescriptions_tbl WHERE prescription_id = ?',
      [result.insertId]
    );

    const prescription = savedRows[0];

    let emailSent = false;
    let emailError = null;
    let emailMocked = false;

    if (patient.email) {
      try {
        const emailResult = await sendPrescriptionEmail({
          to: patient.email,
          patientName: patient.name,
          dentistName,
          medicine: prescription.medicine_name,
          dosage: prescription.dosage,
          frequency: prescription.frequency,
          duration: prescription.duration,
          instructions: prescription.instructions,
          prescribedAt: prescription.prescribed_at,
        });

        emailMocked = emailResult?.mocked === true;
        emailSent = !emailMocked;

        console.log('Prescription email result:', emailResult);
      } catch (error) {
        emailError = error.message;
        console.error('Prescription email error:', error);
      }
    } else {
      emailError = 'Patient email address was not found.';
    }

    let pushSent = false;

    try {
      const pushResult = await sendPrescriptionNotification({
        patientId: patient_id,
        title: 'New Prescription',
        body: `A new prescription for ${medicine_name} is available.`,
        data: {
          prescription_id: result.insertId,
        },
      });

      pushSent = Boolean(pushResult?.sent);
      console.log('Prescription push result:', pushResult);
    } catch (error) {
      console.error('Prescription push notification error:', error);
    }

    return res.status(201).json({
      success: true,
      message: 'Prescription created successfully.',
      emailSent,
      emailMocked,
      emailError,
      pushSent,
      data: prescription,
    });
  } catch (error) {
    console.error('Create prescription error:', error);
    console.error('Database error code:', error.code);
    console.error('Database error message:', error.sqlMessage || error.message);

    return res.status(500).json({
      success: false,
      message: process.env.NODE_ENV === 'production'
        ? 'Failed to create prescription.'
        : error.sqlMessage || error.message || 'Failed to create prescription.',
      errorCode: process.env.NODE_ENV === 'production'
        ? null
        : error.code || null,
    });
  }
};

const getPatientPrescriptions = async (req, res) => {
  try {
    const { patientId } = req.params;

    if (!patientId) {
      return res.status(400).json({
        success: false,
        message: 'Patient ID is required.',
      });
    }

    const [rows] = await pool.execute(
      `SELECT p.*, u.name AS dentist_name
       FROM prescriptions_tbl p
       LEFT JOIN users u ON u.id = p.dentist_id
       WHERE p.patient_id = ?
       ORDER BY p.prescribed_at DESC`,
      [patientId]
    );

    return res.status(200).json({
      success: true,
      data: rows,
    });
  } catch (error) {
    console.error('Get prescriptions error:', error);
    console.error('Database error code:', error.code);
    console.error('Database error message:', error.sqlMessage || error.message);

    return res.status(500).json({
      success: false,
      message: process.env.NODE_ENV === 'production'
        ? 'Failed to retrieve prescriptions.'
        : error.sqlMessage || error.message || 'Failed to retrieve prescriptions.',
      errorCode: process.env.NODE_ENV === 'production'
        ? null
        : error.code || null,
    });
  }
};

const updatePrescription = async (req, res) => {
  try {
    const { prescriptionId } = req.params;
    const {
      medicine_name,
      dosage,
      frequency,
      duration,
      instructions,
    } = req.body;

    if (!prescriptionId || !Number.isInteger(Number(prescriptionId))) {
      return res.status(400).json({
        success: false,
        message: 'A valid prescription ID is required.',
      });
    }

    const requiredFields = {
      medicine_name,
      dosage,
      frequency,
      duration,
    };

    const missingFields = Object.entries(requiredFields)
      .filter(([key, value]) => !String(value ?? '').trim())
      .map(([key]) => key);

    if (missingFields.length > 0) {
      return res.status(400).json({
        success: false,
        message: 'Please complete all required prescription fields.',
        missingFields,
      });
    }

    const [existingRows] = await pool.execute(
      'SELECT prescription_id FROM prescriptions_tbl WHERE prescription_id = ?',
      [prescriptionId]
    );

    if (existingRows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Prescription not found.',
      });
    }

    await pool.execute(
      `UPDATE prescriptions_tbl
       SET medicine_name = ?,
           dosage = ?,
           frequency = ?,
           duration = ?,
           instructions = ?
       WHERE prescription_id = ?`,
      [
        medicine_name.trim(),
        dosage.trim(),
        frequency.trim(),
        duration.trim(),
        instructions?.trim() || null,
        prescriptionId,
      ]
    );

    const [updatedRows] = await pool.execute(
      `SELECT p.*, u.name AS dentist_name
       FROM prescriptions_tbl p
       LEFT JOIN users u ON u.id = p.dentist_id
       WHERE p.prescription_id = ?`,
      [prescriptionId]
    );

    return res.status(200).json({
      success: true,
      message: 'Prescription updated successfully.',
      data: updatedRows[0],
    });
  } catch (error) {
    console.error('Update prescription error:', error);
    console.error('Database error code:', error.code);
    console.error('Database error message:', error.sqlMessage || error.message);

    return res.status(500).json({
      success: false,
      message: process.env.NODE_ENV === 'production'
        ? 'Failed to update prescription.'
        : error.sqlMessage || error.message || 'Failed to update prescription.',
      errorCode: process.env.NODE_ENV === 'production'
        ? null
        : error.code || null,
    });
  }
};

module.exports = { createPrescription, getPatientPrescriptions, updatePrescription, };