const pool = require('../config/db');
const { sendFollowUpEmail } = require('../services/email');
const { sendFollowUpNotification } = require('../services/pushNotificationService');

const createFollowUp = async (req, res) => {
  try {
    const {
      patient_id,
      dentist_id,
      follow_up_date,
      reason,
      notes,
    } = req.body;

    const requiredFields = {
      patient_id,
      dentist_id,
      follow_up_date,
      reason,
    };

    const missingFields = Object.entries(requiredFields)
      .filter(([key, value]) => !String(value ?? '').trim())
      .map(([key]) => key);

    if (missingFields.length > 0) {
      return res.status(400).json({
        success: false,
        message: 'Please complete all required follow-up fields.',
        missingFields,
      });
    }

    const validDate = /^\d{4}-\d{2}-\d{2}$/.test(follow_up_date)
      && !Number.isNaN(Date.parse(follow_up_date));

    if (!validDate) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid follow-up date.',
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
      `INSERT INTO follow_up_tbl
        (patient_id, dentist_id, follow_up_date, reason, notes, status)
       VALUES (?, ?, ?, ?, ?, 'Scheduled')`,
      [
        patient_id,
        dentist_id,
        follow_up_date,
        reason.trim(),
        notes?.trim() || null,
      ]
    );

    const [savedRows] = await pool.execute(
      'SELECT * FROM follow_up_tbl WHERE follow_up_id = ?',
      [result.insertId]
    );

    const followUp = savedRows[0];

    let emailSent = false;
    let emailError = null;
    let emailMocked = false;

    if (patient.email) {
      try {
        const emailResult = await sendFollowUpEmail({
          to: patient.email,
          patientName: patient.name,
          dentistName,
          followUpDate: follow_up_date,
          reason: reason.trim(),
          notes: notes?.trim() || null,
        });

        emailMocked = emailResult?.mocked === true;
        emailSent = !emailMocked;

        console.log('Follow-up email result:', emailResult);
      } catch (error) {
        emailError = error.message;
        console.error('Follow-up email error:', error);
      }
    } else {
      emailError = 'Patient email address was not found.';
    }

    let pushSent = false;

    try {
      const pushResult = await sendFollowUpNotification({
        patientId: patient_id,
        title: 'New Follow-up Schedule',
        body: `Your follow-up is scheduled for ${follow_up_date}.`,
        data: {
          follow_up_id: result.insertId,
        },
      });

      pushSent = Boolean(pushResult?.sent);
      console.log('Follow-up push result:', pushResult);
    } catch (error) {
      console.error('Follow-up push notification error:', error);
    }

    return res.status(201).json({
      success: true,
      message: 'Follow-up created successfully.',
      emailSent,
      emailMocked,
      emailError,
      pushSent,
      data: followUp,
    });
  } catch (error) {
    console.error('Create follow-up error:', error);
    console.error('Database error code:', error.code);
    console.error('Database error message:', error.sqlMessage || error.message);

    return res.status(500).json({
      success: false,
      message: process.env.NODE_ENV === 'production'
        ? 'Failed to create follow-up.'
        : error.sqlMessage || error.message || 'Failed to create follow-up.',
      errorCode: process.env.NODE_ENV === 'production'
        ? null
        : error.code || null,
    });
  }
};

const getPatientFollowUps = async (req, res) => {
  try {
    const { patientId } = req.params;

    if (!patientId) {
      return res.status(400).json({
        success: false,
        message: 'Patient ID is required.',
      });
    }

    const [rows] = await pool.execute(
      `SELECT f.*, u.name AS dentist_name
       FROM follow_up_tbl f
       LEFT JOIN users u ON u.id = f.dentist_id
       WHERE f.patient_id = ?
       ORDER BY f.follow_up_date DESC`,
      [patientId]
    );

    return res.status(200).json({
      success: true,
      data: rows,
    });
  } catch (error) {
    console.error('Get follow-ups error:', error);
    console.error('Database error code:', error.code);
    console.error('Database error message:', error.sqlMessage || error.message);

    return res.status(500).json({
      success: false,
      message: process.env.NODE_ENV === 'production'
        ? 'Failed to retrieve follow-ups.'
        : error.sqlMessage || error.message || 'Failed to retrieve follow-ups.',
      errorCode: process.env.NODE_ENV === 'production'
        ? null
        : error.code || null,
    });
  }
};


const updateFollowUp = async (req, res) => {
  try {
    const { followUpId } = req.params;
    const { follow_up_date, reason, notes, status } = req.body;

    const allowedStatuses = [
      'Scheduled',
      'Completed',
      'Missed',
      'Rescheduled',
    ];

    if (!followUpId || !Number.isInteger(Number(followUpId))) {
      return res.status(400).json({
        success: false,
        message: 'A valid follow-up ID is required.',
      });
    }

    const requiredFields = {
      follow_up_date,
      reason,
      status,
    };

    const missingFields = Object.entries(requiredFields)
      .filter(([key, value]) => !String(value ?? '').trim())
      .map(([key]) => key);

    if (missingFields.length > 0) {
      return res.status(400).json({
        success: false,
        message: 'Please complete all required follow-up fields.',
        missingFields,
      });
    }

    const validDate = /^\d{4}-\d{2}-\d{2}$/.test(follow_up_date)
      && !Number.isNaN(Date.parse(follow_up_date));

    if (!validDate) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid follow-up date.',
      });
    }

    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid follow-up status.',
        allowedStatuses,
      });
    }

    const [existingRows] = await pool.execute(
      'SELECT follow_up_id FROM follow_up_tbl WHERE follow_up_id = ?',
      [followUpId]
    );

    if (existingRows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Follow-up record not found.',
      });
    }

    await pool.execute(
      `UPDATE follow_up_tbl
       SET follow_up_date = ?,
           reason = ?,
           notes = ?,
           status = ?,
           updated_at = NOW()
       WHERE follow_up_id = ?`,
      [
        follow_up_date,
        reason.trim(),
        notes?.trim() || null,
        status,
        followUpId,
      ]
    );

    const [updatedRows] = await pool.execute(
      `SELECT f.*, u.name AS dentist_name
       FROM follow_up_tbl f
       LEFT JOIN users u ON u.id = f.dentist_id
       WHERE f.follow_up_id = ?`,
      [followUpId]
    );

    return res.status(200).json({
      success: true,
      message: 'Follow-up updated successfully.',
      data: updatedRows[0],
    });
  } catch (error) {
    console.error('Update follow-up error:', error);
    console.error('Database error code:', error.code);
    console.error('Database error message:', error.sqlMessage || error.message);

    return res.status(500).json({
      success: false,
      message: process.env.NODE_ENV === 'production' ? 'Failed to update follow-up.' : error.sqlMessage || error.message || 'Failed to update follow-up.',
      errorCode: process.env.NODE_ENV === 'production' ? null : error.code || null,
    });
  }
};

const updateFollowUpStatus = async (req, res) => {
  try {
    const { followUpId } = req.params;
    const { status } = req.body;

    const allowedStatuses = [
      'Scheduled',
      'Completed',
      'Missed',
      'Rescheduled',
    ];

    if (!status || !allowedStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid follow-up status.',
        allowedStatuses,
      });
    }

    const [result] = await pool.execute(
      'UPDATE follow_up_tbl SET status = ?, updated_at = NOW() WHERE follow_up_id = ?',
      [status, followUpId]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: 'Follow-up record not found.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Follow-up status updated successfully.',
    });
  } catch (error) {
    console.error('Update follow-up status error:', error);
    console.error('Database error code:', error.code);
    console.error('Database error message:', error.sqlMessage || error.message);

    return res.status(500).json({
      success: false,
      message: process.env.NODE_ENV === 'production'
        ? 'Failed to update follow-up status.'
        : error.sqlMessage || error.message || 'Failed to update follow-up status.',
      errorCode: process.env.NODE_ENV === 'production'
        ? null
        : error.code || null,
    });
  }
};

module.exports = {
    createFollowUp,
    getPatientFollowUps,
    updateFollowUp,
    updateFollowUpStatus,
};