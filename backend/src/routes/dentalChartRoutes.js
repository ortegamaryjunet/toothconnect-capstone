const express = require("express");
const router = express.Router();
const { authenticate, requireRole } = require('../middleware/auth');
const { clinicalRecordAccess } = require('../middleware/clinicalRecordAccess');

const upload = require("../middleware/dentalChartUpload");

const {
    createDentalChart,
    getPatientDentalChart,
    getDentalChartById,
    updateDentalChart,
    deleteDentalChart
} = require("../controllers/dentalChartController");

const uploadFields = upload.fields([
    { name: "beforeImage", maxCount: 1 },
    { name: "afterImage", maxCount: 1 }
]);

router.use(authenticate);
router.post("/", requireRole('dentist', 'admin'), uploadFields, clinicalRecordAccess('chart', { write: true }), createDentalChart);
router.get("/patient/:patientId", clinicalRecordAccess('chart'), getPatientDentalChart);
router.get("/:chartId", clinicalRecordAccess('chart', { record: true }), getDentalChartById);
router.put("/:chartId", clinicalRecordAccess('chart', { record: true, write: true }), uploadFields, updateDentalChart);
router.delete("/:chartId", clinicalRecordAccess('chart', { record: true, write: true }), deleteDentalChart);

module.exports = router;
