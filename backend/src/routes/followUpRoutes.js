const express = require("express");
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const { clinicalRecordAccess } = require('../middleware/clinicalRecordAccess');
const { createFollowUp, getPatientFollowUps, updateFollowUp, updateFollowUpStatus } = require("../controllers/followUpController");

router.use(authenticate);
router.post("/", clinicalRecordAccess('followUp', { write: true }), createFollowUp);
router.get("/patient/:patientId", clinicalRecordAccess('followUp'), getPatientFollowUps);
router.put("/:followUpId", clinicalRecordAccess('followUp', { record: true, write: true }), updateFollowUp);
router.patch("/:followUpId/status", clinicalRecordAccess('followUp', { record: true, write: true }), updateFollowUpStatus);

module.exports = router;
