const express = require('express');
const pool = require('../config/db');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

router.use(authenticate);

// GET ALL NOTIFICATIONS
router.get('/', async (req, res) => {
  const userId = req.user.user_id;
  const requestedLimit = parseInt(req.query.limit, 10) || 50;
  const limit = Math.min(Math.max(requestedLimit, 1), 100);

  try {
    const [rows] = await pool.query(
      `SELECT id, type, title, body, related_type, related_id, is_read, read_at, created_at
       FROM notifications
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT ?`,
      [userId, limit]
    );

    const [unreadResult] = await pool.query(
      `SELECT COUNT(*) AS unread
       FROM notifications
       WHERE user_id = ? AND is_read = FALSE`,
      [userId]
    );

    res.json({
      notifications: rows,
      unread_count: Number(unreadResult[0].unread || 0),
    });

  } catch (err) {
    console.error('[notifications] Fetch error:', err);
    res.status(500).json({ message: 'Failed to retrieve notifications.' });
  }
});

// GET UNREAD NOTIFICATION COUNT
router.get('/unread-count', async (req, res) => {
  const userId = req.user.user_id;

  try {
    const [rows] = await pool.query(
      `SELECT COUNT(*) AS unread
       FROM notifications
       WHERE user_id = ? AND is_read = FALSE`,
      [userId]
    );

    res.json({
      unread_count: Number(rows[0].unread || 0),
    });

  } catch (err) {
    console.error('[notifications] Unread count error:', err);
    res.status(500).json({ message: 'Failed to retrieve unread count.' });
  }
});

// MARK ALL NOTIFICATIONS AS READ
router.patch('/read-all', async (req, res) => {
  const userId = req.user.user_id;

  try {
    const [result] = await pool.query(
      `UPDATE notifications
       SET is_read = TRUE, read_at = NOW()
       WHERE user_id = ? AND is_read = FALSE`,
      [userId]
    );

    res.json({
      message: 'All notifications marked as read.',
      marked_read: result.affectedRows,
    });

  } catch (err) {
    console.error('[notifications] Mark all as read error:', err);
    res.status(500).json({ message: 'Failed to mark notifications as read.' });
  }
});

// MARK NOTIFICATION AS READ
router.patch('/:id/read', async (req, res) => {
  const userId = req.user.user_id;
  const id = Number(req.params.id);

  if (!Number.isSafeInteger(id) || id <= 0) {
    return res.status(400).json({ message: 'Invalid notification ID.' });
  }

  try {
    const [result] = await pool.query(
      `UPDATE notifications
       SET is_read = TRUE, read_at = NOW()
       WHERE id = ? AND user_id = ?`,
      [id, userId]
    );

    if (result.affectedRows === 0) {
      const [rows] = await pool.query(
        `SELECT id
         FROM notifications
         WHERE id = ? AND user_id = ?
         LIMIT 1`,
        [id, userId]
      );

      if (rows.length === 0) {
        return res.status(404).json({ message: 'Notification not found.' });
      }
    }

    res.json({ message: 'Notification marked as read.' });

  } catch (err) {
    console.error('[notifications] Mark as read error:', err);
    res.status(500).json({ message: 'Failed to mark notification as read.' });
  }
});

// MARK NOTIFICATION AS UNREAD
router.patch('/:id/unread', async (req, res) => {
  const userId = req.user.user_id;
  const id = Number(req.params.id);

  if (!Number.isSafeInteger(id) || id <= 0) {
    return res.status(400).json({ message: 'Invalid notification ID.' });
  }

  try {
    const [result] = await pool.query(
      `UPDATE notifications
       SET is_read = FALSE, read_at = NULL
       WHERE id = ? AND user_id = ?`,
      [id, userId]
    );

    if (result.affectedRows === 0) {
      const [rows] = await pool.query(
        `SELECT id
         FROM notifications
         WHERE id = ? AND user_id = ?
         LIMIT 1`,
        [id, userId]
      );

      if (rows.length === 0) {
        return res.status(404).json({ message: 'Notification not found.' });
      }
    }

    res.json({ message: 'Notification marked as unread.' });

  } catch (err) {
    console.error('[notifications] Mark as unread error:', err);
    res.status(500).json({ message: 'Failed to mark notification as unread.' });
  }
});

// TEST LOW STOCK NOTIFICATION
router.post('/test-low-stock', async (req, res) => {
  const userId = req.user.user_id;

  try {
    const [result] = await pool.query(
      `INSERT INTO notifications
       (user_id, type, title, body, related_type, is_read, created_at)
       VALUES (?, 'low_stock', 'Low Stock Alert',
       'Low Stock: Item has reached the critical level. Immediate restocking is advised.',
       'inventory', FALSE, NOW())`,
      [userId]
    );

    res.status(201).json({
      message: 'Low stock notification created.',
      notification_id: result.insertId,
    });

  } catch (err) {
    console.error('[notifications] Test low stock error:', err);
    res.status(500).json({ message: 'Failed to create low stock notification.' });
  }
});

module.exports = router;