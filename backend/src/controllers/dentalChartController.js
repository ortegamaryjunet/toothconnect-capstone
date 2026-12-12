const pool = require("../config/db");
const fs = require("fs");
const path = require("path");

const deleteImage = (imagePath) => {
    if (!imagePath) return;

    const filePath = path.join(__dirname, "..", imagePath.replace(/^\/+/, ""));

    if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
    }
};

const parseToothNumbers = (value) => {
    if (Array.isArray(value)) return value;

    if (typeof value === "string") {
        try {
            return JSON.parse(value);
        } catch {
            return null;
        }
    }

    return null;
};

const validateDentalChart = (toothScope, toothNumbers, procedure) => {
    if (!["All", "Selected"].includes(toothScope)) {
        return "Please select All Teeth or Specific Teeth.";
    }

    if (!procedure || !String(procedure).trim()) {
        return "Procedure/Treatment is required.";
    }

    if (toothScope === "Selected") {
        if (!Array.isArray(toothNumbers) || toothNumbers.length === 0) {
            return "Please select at least one tooth.";
        }

        const validTeeth = toothNumbers.every(
            (tooth) => Number.isInteger(Number(tooth)) && Number(tooth) >= 1 && Number(tooth) <= 32
        );

        if (!validTeeth) {
            return "Please select valid tooth numbers from 1 to 32.";
        }
    }

    return null;
};

const createDentalChart = async (req, res) => {
    try {
        const {
            patient_id,
            dentist_id,
            tooth_scope,
            tooth_numbers,
            procedure_treatment,
            notes
        } = req.body;

        const parsedTeeth = parseToothNumbers(tooth_numbers);
        const selectedScope = tooth_scope || "Selected";

        const validationError = validateDentalChart(
            selectedScope,
            parsedTeeth,
            procedure_treatment
        );

        if (!patient_id || !dentist_id) {
            return res.status(400).json({
                success: false,
                message: "Patient and dentist are required."
            });
        }

        if (validationError) {
            return res.status(400).json({
                success: false,
                message: validationError
            });
        }

        const beforeImage = req.files?.beforeImage?.[0];
        const afterImage = req.files?.afterImage?.[0];

        if (!beforeImage || !afterImage) {
            return res.status(400).json({
                success: false,
                message: "Before and after treatment photos are required."
            });
        }

        const [result] = await pool.execute(
            `INSERT INTO dental_chart_tbl (
                patient_id,
                dentist_id,
                tooth_scope,
                tooth_numbers,
                procedure_treatment,
                before_image,
                after_image,
                notes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                patient_id,
                dentist_id,
                selectedScope,
                selectedScope === "All" ? null : JSON.stringify(parsedTeeth),
                procedure_treatment.trim(),
                `/uploads/dental-chart/${beforeImage.filename}`,
                `/uploads/dental-chart/${afterImage.filename}`,
                notes?.trim() || null
            ]
        );

        return res.status(201).json({
            success: true,
            message: "Dental chart record created successfully.",
            data: {
                chart_id: result.insertId,
                patient_id,
                dentist_id,
                tooth_scope: selectedScope,
                tooth_numbers: selectedScope === "All" ? null : parsedTeeth,
                procedure_treatment: procedure_treatment.trim(),
                before_image: `/uploads/dental-chart/${beforeImage.filename}`,
                after_image: `/uploads/dental-chart/${afterImage.filename}`,
                notes: notes?.trim() || null
            }
        });
    } catch (error) {
        console.error("Create dental chart error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to create dental chart record."
        });
    }
};

const getPatientDentalChart = async (req, res) => {
    try {
        const { patientId } = req.params;

        const [rows] = await pool.execute(
            `SELECT
                dc.*,
                u.name AS dentist_name
             FROM dental_chart_tbl dc
             LEFT JOIN users u ON u.id = dc.dentist_id
             WHERE dc.patient_id = ?
             ORDER BY dc.uploaded_at DESC`,
            [patientId]
        );

        const records = rows.map((record) => ({
            ...record,
            tooth_numbers: parseToothNumbers(record.tooth_numbers)
        }));

        return res.status(200).json({
            success: true,
            data: records
        });
    } catch (error) {
        console.error("Get dental chart error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to retrieve dental chart records."
        });
    }
};

const getDentalChartById = async (req, res) => {
    try {
        const { chartId } = req.params;

        const [rows] = await pool.execute(
            `SELECT
                dc.*,
                u.name AS dentist_name
             FROM dental_chart_tbl dc
             LEFT JOIN users u ON u.id = dc.dentist_id
             WHERE dc.chart_id = ?`,
            [chartId]
        );

        if (rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Dental chart record not found."
            });
        }

        const record = {
            ...rows[0],
            tooth_numbers: parseToothNumbers(rows[0].tooth_numbers)
        };

        return res.status(200).json({
            success: true,
            data: record
        });
    } catch (error) {
        console.error("Get dental chart record error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to retrieve dental chart record."
        });
    }
};

const updateDentalChart = async (req, res) => {
    try {
        const { chartId } = req.params;
        const {
            tooth_scope,
            tooth_numbers,
            procedure_treatment,
            notes
        } = req.body;

        const [existingRows] = await pool.execute(
            "SELECT * FROM dental_chart_tbl WHERE chart_id = ?",
            [chartId]
        );

        if (existingRows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Dental chart record not found."
            });
        }

        const existing = existingRows[0];
        const selectedScope = tooth_scope || existing.tooth_scope;
        const parsedTeeth = tooth_numbers !== undefined
            ? parseToothNumbers(tooth_numbers)
            : parseToothNumbers(existing.tooth_numbers);

        const procedure = procedure_treatment !== undefined
            ? procedure_treatment
            : existing.procedure_treatment;

        const validationError = validateDentalChart(
            selectedScope,
            parsedTeeth,
            procedure
        );

        if (validationError) {
            return res.status(400).json({
                success: false,
                message: validationError
            });
        }

        const beforeImage = req.files?.beforeImage?.[0];
        const afterImage = req.files?.afterImage?.[0];

        const newBeforeImage = beforeImage
            ? `/uploads/dental-chart/${beforeImage.filename}`
            : existing.before_image;

        const newAfterImage = afterImage
            ? `/uploads/dental-chart/${afterImage.filename}`
            : existing.after_image;

        await pool.execute(
            `UPDATE dental_chart_tbl
             SET tooth_scope = ?,
                 tooth_numbers = ?,
                 procedure_treatment = ?,
                 before_image = ?,
                 after_image = ?,
                 notes = ?
             WHERE chart_id = ?`,
            [
                selectedScope,
                selectedScope === "All" ? null : JSON.stringify(parsedTeeth),
                String(procedure).trim(),
                newBeforeImage,
                newAfterImage,
                notes !== undefined ? (notes.trim() || null) : existing.notes,
                chartId
            ]
        );

        if (beforeImage) deleteImage(existing.before_image);
        if (afterImage) deleteImage(existing.after_image);

        return res.status(200).json({
            success: true,
            message: "Dental chart record updated successfully."
        });
    } catch (error) {
        console.error("Update dental chart error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to update dental chart record."
        });
    }
};

const deleteDentalChart = async (req, res) => {
    try {
        const { chartId } = req.params;

        const [rows] = await pool.execute(
            "SELECT before_image, after_image FROM dental_chart_tbl WHERE chart_id = ?",
            [chartId]
        );

        if (rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Dental chart record not found."
            });
        }

        await pool.execute(
            "DELETE FROM dental_chart_tbl WHERE chart_id = ?",
            [chartId]
        );

        deleteImage(rows[0].before_image);
        deleteImage(rows[0].after_image);

        return res.status(200).json({
            success: true,
            message: "Dental chart record deleted successfully."
        });
    } catch (error) {
        console.error("Delete dental chart error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to delete dental chart record."
        });
    }
};

module.exports = {
    createDentalChart,
    getPatientDentalChart,
    getDentalChartById,
    updateDentalChart,
    deleteDentalChart
};