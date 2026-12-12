const express = require("express");
const router = express.Router();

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

router.post("/", uploadFields, createDentalChart);
router.get("/patient/:patientId", getPatientDentalChart);
router.get("/:chartId", getDentalChartById);
router.put("/:chartId", uploadFields, updateDentalChart);
router.delete("/:chartId", deleteDentalChart);

module.exports = router;