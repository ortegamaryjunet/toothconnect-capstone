const express = require('express');
const multer = require('multer');
const { v2: cloudinary } = require('cloudinary');
const pool = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');

const router = express.Router();
const CLINIC_LOGO_KEY = 'clinic_logo_path';
let settingsTableReady = false;
let webLoginTermsTableReady = false;

const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
    if (allowedTypes.includes(String(file.mimetype || '').toLowerCase())) return cb(null, true);
    return cb(new Error('Only PNG, JPG, WEBP, HEIC, and HEIF image files are allowed.'));
  },
});

// Keep the audit-log format consistent with the other backend routes.
async function logSystemSettingsAction(req, {
  action,
  description,
  importantDetails = 'N/A',
  extraDetails = {},
  status = 'success',
}) {
  try {
    const userId = req.user?.user_id || req.user?.id;

    if (!userId) {
      console.error('[system-settings-audit] Missing authenticated user ID. Audit record was skipped.');
      return;
    }

    const deviceBrowser = String(req.headers['user-agent'] || '').slice(0, 120);
    const branchId = req.user?.branch_id || req.user?.home_branch_id || null;

    await pool.query(
      `INSERT INTO audit_logs
        (user_id, action, device_browser, log_status, branch_id, details)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        userId,
        String(action || 'system_settings_updated').slice(0, 100),
        deviceBrowser || null,
        status,
        branchId,
        JSON.stringify({
          description,
          importantDetails,
          ...extraDetails,
        }),
      ]
    );
  } catch (error) {
    // Audit logging must not undo a successful settings operation.
    console.error('[system-settings-audit]', error);
  }
}

async function ensureSystemSettingsTable() {
  if (settingsTableReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS clinic_system_settings (
      setting_key VARCHAR(100) PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `);
  settingsTableReady = true;
}

async function ensureWebLoginTermsTable() {
  if (webLoginTermsTableReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS web_login_terms_and_conditions (
      id TINYINT UNSIGNED PRIMARY KEY,
      content MEDIUMTEXT NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      CONSTRAINT chk_web_login_terms_singleton CHECK (id = 1)
    )
  `);
  await pool.query(
    `INSERT IGNORE INTO web_login_terms_and_conditions (id, content)
     SELECT 1, content FROM termsandcondition WHERE id = 1`
  );
  webLoginTermsTableReady = true;
}

function configureCloudinary() {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiKey || !apiSecret) return false;
  cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret });
  return true;
}

async function uploadClinicLogo(file) {
  if (!configureCloudinary()) throw new Error('Cloudinary is not configured.');
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: 'toothconnect/system', public_id: 'clinic-logo', overwrite: true, invalidate: true, resource_type: 'image' },
      (error, result) => error ? reject(error) : resolve(result.secure_url)
    );
    stream.end(file.buffer);
  });
}

router.get('/clinic-logo', async (req, res) => {
  try {
    await ensureSystemSettingsTable();
    const [rows] = await pool.query(
      'SELECT setting_value FROM clinic_system_settings WHERE setting_key = ? LIMIT 1',
      [CLINIC_LOGO_KEY]
    );
    const path = rows[0]?.setting_value || '';
    return res.json({ path, cleared: rows.length > 0 && !path });
  } catch (error) {
    console.error('Fetch clinic logo error:', error);
    return res.status(500).json({ message: 'Failed to load clinic logo.' });
  }
});

router.get('/web-login-terms-and-conditions', async (req, res) => {
  try {
    await ensureWebLoginTermsTable();
    const [rows] = await pool.query(
      'SELECT content FROM web_login_terms_and_conditions WHERE id = 1 LIMIT 1'
    );
    return res.json({ content: rows[0]?.content || '' });
  } catch (error) {
    console.error('Fetch web login terms error:', error);
    return res.status(500).json({ message: 'Failed to load web login Terms and Conditions.' });
  }
});

router.put('/web-login-terms-and-conditions', authenticate, requireRole('admin'), async (req, res) => {
  const content = String(req.body?.content ?? '').trim();
  if (!content) return res.status(400).json({ message: 'Policy content cannot be empty.' });
  if (content.length < 10) return res.status(400).json({ message: 'Policy content must be at least 10 characters.' });
  if (!/[a-zA-Z]/.test(content) && /[^0-9\s]/.test(content)) {
    return res.status(400).json({ message: 'Special characters are not allowed.' });
  }
  if (/^[0-9\s]+$/.test(content)) {
    return res.status(400).json({ message: 'Please enter valid policy content.' });
  }

  try {
    await ensureWebLoginTermsTable();
    await pool.query(
      `INSERT INTO web_login_terms_and_conditions (id, content) VALUES (1, ?)
       ON DUPLICATE KEY UPDATE content = VALUES(content)`,
      [content]
    );

    await logSystemSettingsAction(req, {
      action: 'web_login_terms_updated',
      description: 'Updated staff login Terms and Conditions',
      importantDetails: 'Staff login Terms and Conditions updated',
      extraDetails: {
        setting: 'web_login_terms_and_conditions',
        content_length: content.length,
      },
    });

    return res.json({ content });
  } catch (error) {
    console.error('Save web login terms error:', error);
    await logSystemSettingsAction(req, {
      action: 'web_login_terms_update_failed',
      description: 'Failed to update staff login Terms and Conditions',
      importantDetails: 'Staff login Terms and Conditions update failed',
      status: 'failed',
      extraDetails: { setting: 'web_login_terms_and_conditions' },
    });
    return res.status(500).json({ message: 'Failed to save staff Terms and Conditions.' });
  }
});

router.delete('/web-login-terms-and-conditions', authenticate, requireRole('admin'), async (req, res) => {
  try {
    await ensureWebLoginTermsTable();
    await pool.query('UPDATE web_login_terms_and_conditions SET content = ? WHERE id = 1', ['']);

    await logSystemSettingsAction(req, {
      action: 'web_login_terms_removed',
      description: 'Removed staff login Terms and Conditions',
      importantDetails: 'Staff login Terms and Conditions cleared',
      extraDetails: { setting: 'web_login_terms_and_conditions' },
    });

    return res.json({ content: '' });
  } catch (error) {
    console.error('Remove web login terms error:', error);
    await logSystemSettingsAction(req, {
      action: 'web_login_terms_remove_failed',
      description: 'Failed to remove staff login Terms and Conditions',
      importantDetails: 'Staff login Terms and Conditions removal failed',
      status: 'failed',
      extraDetails: { setting: 'web_login_terms_and_conditions' },
    });
    return res.status(500).json({ message: 'Failed to remove staff Terms and Conditions.' });
  }
});

router.post('/clinic-logo/upload', authenticate, requireRole('admin'), logoUpload.single('logo'), async (req, res) => {
  if (!req.file) return res.status(400).json({ message: 'No clinic logo uploaded.' });

  try {
    const path = await uploadClinicLogo(req.file);

    await logSystemSettingsAction(req, {
      action: 'clinic_logo_uploaded',
      description: 'Uploaded a new clinic logo',
      importantDetails: 'Clinic logo uploaded to Cloudinary',
      extraDetails: {
        setting: CLINIC_LOGO_KEY,
        file_name: String(req.file.originalname || '').slice(0, 255),
        file_size: req.file.size,
        logo_url: path,
      },
    });

    return res.json({ path, url: path });
  } catch (error) {
    console.error('Upload clinic logo error:', error);
    await logSystemSettingsAction(req, {
      action: 'clinic_logo_upload_failed',
      description: 'Failed to upload a new clinic logo',
      importantDetails: 'Clinic logo upload failed',
      status: 'failed',
      extraDetails: {
        setting: CLINIC_LOGO_KEY,
        file_name: String(req.file.originalname || '').slice(0, 255),
      },
    });
    return res.status(500).json({ message: error.message || 'Failed to upload clinic logo.' });
  }
});

router.put('/clinic-logo', authenticate, requireRole('admin'), async (req, res) => {
  const path = String(req.body?.path || '').trim();
  if (path && !/^https:\/\//i.test(path)) return res.status(400).json({ message: 'A valid uploaded logo URL is required.' });

  try {
    await ensureSystemSettingsTable();
    await pool.query(
      `INSERT INTO clinic_system_settings (setting_key, setting_value) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
      [CLINIC_LOGO_KEY, path]
    );

    await logSystemSettingsAction(req, {
      action: path ? 'clinic_logo_saved' : 'clinic_logo_removed',
      description: path ? 'Saved the clinic logo setting' : 'Removed the clinic logo',
      importantDetails: path ? 'Clinic logo setting updated' : 'Clinic logo setting cleared',
      extraDetails: {
        setting: CLINIC_LOGO_KEY,
        logo_url: path || null,
      },
    });

    return res.json({ path, cleared: !path });
  } catch (error) {
    console.error('Save clinic logo error:', error);
    await logSystemSettingsAction(req, {
      action: 'clinic_logo_save_failed',
      description: 'Failed to save the clinic logo setting',
      importantDetails: 'Clinic logo setting update failed',
      status: 'failed',
      extraDetails: { setting: CLINIC_LOGO_KEY },
    });
    return res.status(500).json({ message: 'Failed to save clinic logo.' });
  }
});

module.exports = router;