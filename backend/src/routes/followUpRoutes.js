const express = require("express");
const router = express.Router();
const { createFollowUp, getPatientFollowUps, updateFollowUp, updateFollowUpStatus } = require("../controllers/followUpController");

router.post("/", createFollowUp);
router.get("/patient/:patientId", getPatientFollowUps);
router.put("/:followUpId", updateFollowUp);
router.patch("/:followUpId/status", updateFollowUpStatus);

module.exports = router;