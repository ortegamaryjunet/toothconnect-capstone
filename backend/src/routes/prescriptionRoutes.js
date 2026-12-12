const express = require("express");
const router = express.Router();
const { createPrescription, getPatientPrescriptions, updatePrescription } = require("../controllers/prescriptionController");

router.post("/", createPrescription);
router.get("/patient/:patientId", getPatientPrescriptions);
router.put("/:prescriptionId", updatePrescription);

module.exports = router;