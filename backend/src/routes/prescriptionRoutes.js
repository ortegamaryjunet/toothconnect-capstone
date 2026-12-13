const express = require("express");
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const { clinicalRecordAccess } = require('../middleware/clinicalRecordAccess');
const { createPrescription, getPatientPrescriptions, updatePrescription } = require("../controllers/prescriptionController");

router.use(authenticate);
router.post("/", clinicalRecordAccess('prescription', { write: true }), createPrescription);
router.get("/patient/:patientId", clinicalRecordAccess('prescription'), getPatientPrescriptions);
router.put("/:prescriptionId", clinicalRecordAccess('prescription', { record: true, write: true }), updatePrescription);

module.exports = router;
