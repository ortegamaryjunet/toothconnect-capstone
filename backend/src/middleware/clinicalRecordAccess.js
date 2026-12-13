const pool = require('../config/db');

const RECORDS = {
  chart: { table: 'dental_chart_tbl', id: 'chart_id', param: 'chartId' },
  prescription: { table: 'prescriptions_tbl', id: 'prescription_id', param: 'prescriptionId' },
  followUp: { table: 'follow_up_tbl', id: 'follow_up_id', param: 'followUpId' },
};

function clinicalRecordAccess(kind, { record = false, write = false } = {}) {
  const resource = RECORDS[kind];
  if (!resource) throw new Error('Unknown clinical record resource');
  return async (req, res, next) => {
    try {
      const user = req.user;
      if (!user) return res.status(401).json({ message: 'Authentication required.' });
      if (write && !['admin', 'dentist'].includes(user.role)) {
        return res.status(403).json({ message: 'Only a dentist or administrator can change clinical records.' });
      }
      let patientId;
      let dentistId;
      if (record) {
        const recordId = Number(req.params[resource.param]);
        if (!Number.isInteger(recordId) || recordId < 1) return res.status(400).json({ message: 'A valid record ID is required.' });
        const [rows] = await pool.query(
          `SELECT patient_id, dentist_id FROM ${resource.table} WHERE ${resource.id} = ?`,
          [recordId]
        );
        if (!rows.length) return res.status(404).json({ message: 'Clinical record not found.' });
        patientId = Number(rows[0].patient_id);
        dentistId = Number(rows[0].dentist_id);
      } else {
        patientId = Number(write ? req.body.patient_id : req.params.patientId);
        dentistId = Number(req.body?.dentist_id);
      }
      if (!Number.isInteger(patientId) || patientId < 1) return res.status(400).json({ message: 'A valid patient ID is required.' });
      if (user.role === 'admin') return next();
      if (user.role === 'patient') {
        return patientId === Number(user.user_id)
          ? next()
          : res.status(403).json({ message: 'You can only view your own clinical records.' });
      }
      if (user.role === 'dentist') {
        if (write && dentistId !== Number(user.user_id)) {
          return res.status(403).json({ message: 'You can only change your own clinical records.' });
        }
        const [appointments] = await pool.query(
          'SELECT 1 FROM appointments WHERE patient_id = ? AND dentist_id = ? LIMIT 1',
          [patientId, user.user_id]
        );
        if (appointments.length) return next();
      } else if (user.role === 'receptionist') {
        const branches = (Array.isArray(user.branches) ? user.branches : []).map(Number).filter(Number.isInteger);
        if (branches.length) {
          const [appointments] = await pool.query(
            `SELECT 1 FROM appointments WHERE patient_id = ? AND branch_id IN (${branches.map(() => '?').join(',')}) LIMIT 1`,
            [patientId, ...branches]
          );
          if (appointments.length) return next();
        }
      }
      return res.status(403).json({ message: 'You do not have access to this patient.' });
    } catch (err) {
      console.error('[clinical-records] Access check failed:', err.message);
      return res.status(500).json({ message: 'Unable to verify clinical record access.' });
    }
  };
}

module.exports = { clinicalRecordAccess };
