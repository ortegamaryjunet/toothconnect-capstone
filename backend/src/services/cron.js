const cron = require('node-cron');
const pool = require('../config/db');
const { sendPushToUser } = require('./push');
const { sendFollowUpReminderEmail } = require('./email');
const { createTreatmentNotification, sendTreatmentPush } = require('./treatmentCourseNotifications');

const CLINIC_TIMEZONE = 'Asia/Manila';

async function createNotification(userId, type, title, body, relatedType, relatedId) {
  const [result] = await pool.query(
    `INSERT INTO notifications (user_id, type, title, body, related_type, related_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [userId, type, title, body, relatedType || null, relatedId || null]
  );

  return result.insertId;
}

function formatClinicTime(value) {
  return new Date(value).toLocaleTimeString('en-PH', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: CLINIC_TIMEZONE,
  });
}

function formatDentistName(name) {
  const cleanName = String(name || 'your dentist').trim();
  return cleanName.toLowerCase().startsWith('dr.') ? cleanName : `Dr. ${cleanName}`;
}

function getClinicTomorrowDate() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: CLINIC_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const tomorrow = new Date(`${values.year}-${values.month}-${values.day}T00:00:00.000Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  return tomorrow.toISOString().slice(0, 10);
}

function formatClinicDate(value) {
  const date = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
  return new Date(`${date}T00:00:00.000Z`).toLocaleDateString('en-PH', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

async function sendTreatmentReminders() {
  const tomorrow = getClinicTomorrowDate();
  let checkupRemindersSent = 0;
  let installmentRemindersSent = 0;

  try {
    const [courses] = await pool.query(
      `SELECT id, patient_id, treatment_name
       FROM treatment_courses
       WHERE status = 'active'
         AND next_checkup_due = ?
         AND (checkup_reminder_sent_for IS NULL OR checkup_reminder_sent_for <> next_checkup_due)`,
      [tomorrow]
    );

    for (const course of courses) {
      const conn = await pool.getConnection();
      let notification;
      try {
        await conn.beginTransaction();
        const [claim] = await conn.query(
          `UPDATE treatment_courses
           SET checkup_reminder_sent_for = ?
           WHERE id = ? AND status = 'active' AND next_checkup_due = ?
             AND (checkup_reminder_sent_for IS NULL OR checkup_reminder_sent_for <> next_checkup_due)`,
          [tomorrow, course.id, tomorrow]
        );
        if (claim.affectedRows === 0) {
          await conn.rollback();
          continue;
        }

        const body = `Your ${course.treatment_name} checkup target is tomorrow, ${formatClinicDate(tomorrow)}. Please arrange or confirm your clinic visit; this target does not book an appointment.`;
        const notificationId = await createTreatmentNotification(conn, {
          userId: course.patient_id,
          type: 'treatment_checkup_reminder',
          title: 'Treatment checkup reminder',
          body,
          relatedId: course.id,
        });
        notification = {
          userId: course.patient_id,
          title: 'Treatment checkup reminder',
          body,
          data: {
            type: 'treatment_checkup_reminder',
            course_id: course.id,
            notification_id: notificationId,
          },
        };
        await conn.commit();
      } catch (err) {
        await conn.rollback().catch(() => {});
        console.error('[cron] Treatment checkup reminder failed:', err.message);
      } finally {
        conn.release();
      }
      if (notification) {
        await sendTreatmentPush(notification.userId, notification);
        checkupRemindersSent += 1;
      }
    }

    const [installments] = await pool.query(
      `SELECT i.id, i.course_id, i.installment_number, i.due_date, i.amount,
              c.patient_id, c.treatment_name
       FROM treatment_course_installments i
       JOIN treatment_courses c ON c.id = i.course_id
       WHERE c.status = 'active' AND i.status = 'pending' AND i.due_date = ?
         AND (i.reminder_sent_for_due_date IS NULL OR i.reminder_sent_for_due_date <> i.due_date)`,
      [tomorrow]
    );

    for (const installment of installments) {
      const conn = await pool.getConnection();
      let notification;
      try {
        await conn.beginTransaction();
        const [claim] = await conn.query(
          `UPDATE treatment_course_installments
           SET reminder_sent_for_due_date = ?
           WHERE id = ? AND status = 'pending' AND due_date = ?
             AND (reminder_sent_for_due_date IS NULL OR reminder_sent_for_due_date <> due_date)`,
          [tomorrow, installment.id, tomorrow]
        );
        if (claim.affectedRows === 0) {
          await conn.rollback();
          continue;
        }

        const amount = Number(installment.amount).toFixed(2);
        const body = `Your PHP ${amount} installment for ${installment.treatment_name} (#${installment.installment_number}) is due tomorrow, ${formatClinicDate(tomorrow)}.`;
        const notificationId = await createTreatmentNotification(conn, {
          userId: installment.patient_id,
          type: 'treatment_installment_reminder',
          title: 'Treatment installment due tomorrow',
          body,
          relatedId: installment.course_id,
        });
        notification = {
          userId: installment.patient_id,
          title: 'Treatment installment due tomorrow',
          body,
          data: {
            type: 'treatment_installment_reminder',
            course_id: installment.course_id,
            installment_id: installment.id,
            notification_id: notificationId,
          },
        };
        await conn.commit();
      } catch (err) {
        await conn.rollback().catch(() => {});
        console.error('[cron] Treatment installment reminder failed:', err.message);
      } finally {
        conn.release();
      }
      if (notification) {
        await sendTreatmentPush(notification.userId, notification);
        installmentRemindersSent += 1;
      }
    }

    if (checkupRemindersSent || installmentRemindersSent) {
      console.log(`[cron] Sent ${checkupRemindersSent} treatment checkup and ${installmentRemindersSent} installment reminders`);
    }
    return { checkup_reminders_sent: checkupRemindersSent, installment_reminders_sent: installmentRemindersSent };
  } catch (err) {
    console.error('[cron] Treatment reminder job failed:', err.message);
    return { error: err.message };
  }
}

// NOTIFY RECEPTIONIST ABOUT NO-SHOW PATIENTS AFTER 1 DAY
async function notifyReceptionistNoShowAppointments() {
  try {
    const [appointments] = await pool.query(
      `SELECT
         a.id AS appointment_id,
         a.patient_id,
         a.start_time,
         u.name AS patient_name
       FROM appointments a
       INNER JOIN users u ON u.id = a.patient_id
       WHERE a.status = 'no_show'
         AND a.start_time <= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY)
         AND NOT EXISTS (
           SELECT 1
           FROM notifications n
           WHERE n.related_type = 'appointment'
             AND n.related_id = a.id
             AND n.type = 'no_show_followup'
         )`
    );

    if (appointments.length === 0) return { sent: 0 };

    const [receptionists] = await pool.query(
      `SELECT id
       FROM users
       WHERE role = 'receptionist'`
    );

    if (receptionists.length === 0) {
      console.warn('[cron] No receptionist accounts found.');
      return { sent: 0 };
    }

    let sent = 0;

    for (const appointment of appointments) {
      const conn = await pool.getConnection();

      try {
        await conn.beginTransaction();

        // Prevent duplicate notifications.
        const [existing] = await conn.query(
          `SELECT id
           FROM notifications
           WHERE related_type = 'appointment'
             AND related_id = ?
             AND type = 'no_show_followup'
           LIMIT 1
           FOR UPDATE`,
          [appointment.appointment_id]
        );

        if (existing.length > 0) {
          await conn.rollback();
          continue;
        }

        const appointmentDate = new Date(appointment.start_time)
          .toLocaleDateString('en-PH', {
            month: 'long',
            day: 'numeric',
            year: 'numeric',
            timeZone: CLINIC_TIMEZONE,
          });

        const body = `${appointment.patient_name} missed their scheduled appointment on ${appointmentDate}. Please contact the patient for follow-up.`;

        for (const receptionist of receptionists) {
          await conn.query(`INSERT INTO notifications (user_id, type, title, body, related_type, related_id) VALUES (?, ?, ?, ?, ?, ?)`, [receptionist.id, 'no_show_followup', 'No-Show Patient Follow-up', body, 'appointment', appointment.appointment_id]);
        }

        await conn.commit();
        sent++;

      } catch (err) {
        await conn.rollback();
        console.error('[cron] No-show notification failed:', err.message);
      } finally {
        conn.release();
      }
    }

    if (sent > 0) {
      console.log(`[cron] Created no-show follow-up notifications for ${sent} appointments`);
    }

    return { sent };

  } catch (err) {
    console.error('[cron] No-show notification error:', err);
    return { error: err.message };
  }
}

// AUTOMATIC NO SHOW CHECKER
// Marks unattended appointments as No Show starting the day after their appointment date.
async function markMissedAppointments() {
  try {
    const [result] = await pool.query(
      `UPDATE appointments
       SET status = 'no_show'
       WHERE status IN ('scheduled', 'rescheduled')
         AND DATE(CONVERT_TZ(start_time, '+00:00', '+08:00'))
             < DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+08:00'))`
    );

    if (result.affectedRows > 0) {
      console.log(`[cron] Automatically marked ${result.affectedRows} appointments as No Show`);
    }

    return { marked_as_no_show: result.affectedRows };
  } catch (err) {
    console.error('[cron] No Show checking error:', err);
    return { error: err.message };
  }
}

// APPOINTMENT REMINDERS
async function sendAppointmentReminders() {
  try {
    const [appts24] = await pool.query(
      `SELECT a.id, a.patient_id, a.start_time, a.dentist_id,
              s.name AS service_name, d.name AS dentist_name, b.name AS branch_name
       FROM appointments a
       JOIN services s ON s.id = a.service_id
       JOIN users d ON d.id = a.dentist_id
       JOIN branches b ON b.id = a.branch_id
       WHERE a.status = 'scheduled'
         AND a.reminder_sent_24h = FALSE
         AND a.start_time > DATE_ADD(UTC_TIMESTAMP(), INTERVAL 23 HOUR)
         AND a.start_time < DATE_ADD(UTC_TIMESTAMP(), INTERVAL 25 HOUR)`
    );

    for (const a of appts24) {
      const localTime = formatClinicTime(a.start_time);
      const dentistName = formatDentistName(a.dentist_name);
      const body24 = `Your ${a.service_name} appointment is tomorrow at ${localTime} with ${dentistName} at ${a.branch_name}.`;

      const notificationId = await createNotification(a.patient_id, 'appointment_reminder', 'Appointment Reminder', body24, 'appointment', a.id);

      sendPushToUser(a.patient_id, {
        title: 'Appointment Reminder',
        body: body24,
        data: { type: 'appointment_reminder', appointment_id: a.id, notification_id: notificationId },
      }).catch(() => {});

      await pool.query(
        'UPDATE appointments SET reminder_sent_24h = TRUE WHERE id = ?',
        [a.id]
      );
    }

    if (appts24.length > 0) {
      console.log(`[cron] Sent ${appts24.length} 24-hour reminders`);
    }

    const [appts2] = await pool.query(
      `SELECT a.id, a.patient_id, a.start_time, a.dentist_id,
              s.name AS service_name, d.name AS dentist_name, b.name AS branch_name
       FROM appointments a
       JOIN services s ON s.id = a.service_id
       JOIN users d ON d.id = a.dentist_id
       JOIN branches b ON b.id = a.branch_id
       WHERE a.status = 'scheduled'
         AND a.reminder_sent_2h = FALSE
         AND a.start_time > DATE_ADD(UTC_TIMESTAMP(), INTERVAL 110 MINUTE)
         AND a.start_time < DATE_ADD(UTC_TIMESTAMP(), INTERVAL 130 MINUTE)`
    );

    for (const a of appts2) {
      const localTime = formatClinicTime(a.start_time);
      const dentistName = formatDentistName(a.dentist_name);
      const body2h = `Your ${a.service_name} appointment is at ${localTime} with ${dentistName} at ${a.branch_name}. Please prepare and arrive on time.`;

      const notificationId = await createNotification(a.patient_id, 'appointment_reminder', 'Appointment Reminder', body2h, 'appointment', a.id);

      sendPushToUser(a.patient_id, {
        title: 'Appointment Reminder',
        body: body2h,
        data: { type: 'appointment_reminder_2h', appointment_id: a.id, notification_id: notificationId },
      }).catch(() => {});

      await pool.query('UPDATE appointments SET reminder_sent_2h = TRUE WHERE id = ?', [a.id]);
    }

    if (appts2.length > 0) {
      console.log(`[cron] Sent ${appts2.length} 2-hour reminders`);
    }

    const [appts1] = await pool.query(
      `SELECT a.id, a.patient_id, a.start_time, a.dentist_id,
              s.name AS service_name, d.name AS dentist_name, b.name AS branch_name
       FROM appointments a
       JOIN services s ON s.id = a.service_id
       JOIN users d ON d.id = a.dentist_id
       JOIN branches b ON b.id = a.branch_id
       WHERE a.status = 'scheduled'
         AND a.reminder_sent_1h = FALSE
         AND a.start_time > DATE_ADD(UTC_TIMESTAMP(), INTERVAL 50 MINUTE)
         AND a.start_time < DATE_ADD(UTC_TIMESTAMP(), INTERVAL 70 MINUTE)`
    );

    for (const a of appts1) {
      const localTime = formatClinicTime(a.start_time);
      const dentistName = formatDentistName(a.dentist_name);
      const body1h = `Your ${a.service_name} appointment is at ${localTime} with ${dentistName} at ${a.branch_name}. This is your final reminder. Please arrive on time.`;

      const notificationId = await createNotification(a.patient_id, 'appointment_reminder', 'Appointment Reminder', body1h, 'appointment', a.id);

      sendPushToUser(a.patient_id, {
        title: 'Appointment Reminder',
        body: body1h,
        data: { type: 'appointment_reminder_1h', appointment_id: a.id, notification_id: notificationId },
      }).catch(() => {});

      await pool.query('UPDATE appointments SET reminder_sent_1h = TRUE WHERE id = ?', [a.id]);
    }

    if (appts1.length > 0) {
      console.log(`[cron] Sent ${appts1.length} 1-hour reminders`);
    }

    return {
      sent_24h: appts24.length,
      sent_2h: appts2.length,
      sent_1h: appts1.length,
    };
  } catch (err) {
    console.error('[cron] Appointment reminder error:', err);
    return { error: err.message };
  }
}

// PATIENT RECALL REMINDERS
async function sendRecallReminders() {
  try {
    const [patients] = await pool.query(
      `SELECT id, name, recall_reminder_sent_at
       FROM users
       WHERE role = 'patient'`
    );

    let sent = 0;

    for (const p of patients) {
      const [lastApptRows] = await pool.query(
        `SELECT start_time
         FROM appointments
         WHERE patient_id = ? AND status = 'completed'
         ORDER BY start_time DESC
         LIMIT 1`,
        [p.id]
      );

      if (lastApptRows.length === 0) continue;

      const lastVisitDate = new Date(lastApptRows[0].start_time);

      const monthsSinceLastVisit = (Date.now() - lastVisitDate.getTime()) / (1000 * 60 * 60 * 24 * 30);

      const recallMonths = 6;

      if (monthsSinceLastVisit < recallMonths) continue;

      if (p.recall_reminder_sent_at) {
        const daysSinceLastSent = (Date.now() - new Date(p.recall_reminder_sent_at).getTime()) / (1000 * 60 * 60 * 24);

        if (daysSinceLastSent < 30) continue;
      }

      const recallBody = `Your last visit was ${Math.floor(monthsSinceLastVisit)} months ago. We recommend visits every ${recallMonths} months. Book an appointment when ready.`;

      const notificationId = await createNotification(p.id, 'recall', 'Time for a check-up', recallBody, null, null);

      sendPushToUser(p.id, {
        title: 'Time for a check-up',
        body: recallBody,
        data: { type: 'recall', notification_id: notificationId },
      }).catch(() => {});

      await pool.query('UPDATE users SET recall_reminder_sent_at = NOW() WHERE id = ?', [p.id]);

      sent++;
    }

    if (sent > 0) {
      console.log(`[cron] Sent ${sent} recall reminders`);
    }

    return { sent };
  } catch (err) {
    console.error('[cron] Recall reminder error:', err);
    return { error: err.message };
  }
}

// FOLLOW-UP REMINDERS
// Sends in-app, mobile push, and email reminders one day before the follow-up.
async function sendFollowUpReminders() {
  try {
    const [followUps] = await pool.query(
      `SELECT f.follow_up_id, f.patient_id, f.follow_up_date,
              f.reason, f.notes, u.name AS patient_name, u.email
       FROM follow_up_tbl f
       INNER JOIN users u ON u.id = f.patient_id
       WHERE f.status = 'Scheduled'
         AND f.reminder_sent_at IS NULL
         AND DATE(f.follow_up_date) = DATE_ADD(
           DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+08:00')),
           INTERVAL 1 DAY
         )`
    );

    let sent = 0;

    for (const followUp of followUps) {
      const dateValue = followUp.follow_up_date;
      const followUpDate = dateValue instanceof Date
        ? dateValue.toLocaleDateString('en-PH', {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
            timeZone: CLINIC_TIMEZONE,
          })
        : new Date(`${String(dateValue).slice(0, 10)}T00:00:00+08:00`).toLocaleDateString('en-PH', {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
            timeZone: CLINIC_TIMEZONE,
          });

      const body = `Reminder: Your dental follow-up is scheduled for ${followUpDate}. Reason: ${followUp.reason}.`;

      const notificationId = await createNotification(followUp.patient_id, 'follow_up_reminder', 'Dental Follow-up Reminder', body, 'follow_up', followUp.follow_up_id);

      // Send mobile push notification.
      try {
        await sendPushToUser(followUp.patient_id, {
          title: 'Dental Follow-up Reminder',
          body,
          data: { type: 'follow_up_reminder', follow_up_id: followUp.follow_up_id, notification_id: notificationId },
        });
      } catch (pushError) {
        console.error(
          `[cron] Follow-up push notification failed for record ${followUp.follow_up_id}:`,
          pushError.message
        );
      }

      // Send email if the patient has an email address.
      if (followUp.email) {
        try {
          await sendFollowUpReminderEmail({
            to: followUp.email,
            patientName: followUp.patient_name || 'Patient',
            followUpDate,
            reason: followUp.reason,
          });
        } catch (emailError) {
          console.error(
            `[cron] Follow-up email failed for record ${followUp.follow_up_id}:`,
            emailError.message
          );
        }
      } else {
        console.warn(
          `[cron] No email address found for patient ${followUp.patient_id}`
        );
      }

      // Prevent duplicate reminders.
      await pool.query(`UPDATE follow_up_tbl SET reminder_sent_at = NOW() WHERE follow_up_id = ?`, [followUp.follow_up_id]);

      sent++;
    }

    if (sent > 0) {
      console.log(`[cron] Processed ${sent} follow-up reminders`);
    }

    return { sent };
  } catch (err) {
    console.error('[cron] Follow-up reminder error:', err);
    return { error: err.message };
  }
}

// EXPIRE ANNOUNCEMENTS
async function expireAnnouncements() {
  try {
    const [result] = await pool.query(`UPDATE website_announcements SET status = 'expired' WHERE end_date < NOW() AND status = 'active'`);

    if (result.affectedRows > 0) {
      console.log(
        `[cron] Expired ${result.affectedRows} announcements`
      );
    }

    return {
      expired: result.affectedRows,
    };
  } catch (err) {
    console.error('[cron] Announcement expiration error:', err);

    return {
      error: err.message,
    };
  }
}

// START CRON JOBS
function startCronJobs() {
  // Appointment reminders every 5 minutes.
  cron.schedule('*/5 * * * *', async () => {
    console.log('[cron] Running appointment reminder job...');
    await sendAppointmentReminders();
  });

  cron.schedule('*/5 * * * *', async () => {
    await sendTreatmentReminders();
  }, {
    timezone: CLINIC_TIMEZONE,
  });

  // Automatically mark appointments from previous clinic dates as No Show.
  cron.schedule('* * * * *', async () => {
    await markMissedAppointments();
  });

  // Daily patient recall reminders at 8:00 AM.
  cron.schedule('0 8 * * *', async () => {
    console.log('[cron] Running daily recall reminder job...');
    await sendRecallReminders();
  }, {
    timezone: CLINIC_TIMEZONE,
  });

  // Daily follow-up reminders at 8:00 AM.
  cron.schedule('0 8 * * *', async () => {
    console.log('[cron] Running follow-up reminder job...');
    await sendFollowUpReminders();
  }, {
    timezone: CLINIC_TIMEZONE,
  });

  // Check expired announcements every minute.
  cron.schedule('* * * * *', async () => {
    console.log('[cron] Checking expired announcements...');
    await expireAnnouncements();
  }, {
    timezone: CLINIC_TIMEZONE,
  });

  // Notify receptionists about No-Show appointments after 1 day.
  cron.schedule('*/5 * * * *', async () => {
    await notifyReceptionistNoShowAppointments();
  }, {
    timezone: CLINIC_TIMEZONE,
  });

  cron.schedule('*/5 * * * *', async () => {
    try {
      await pool.query(
        'UPDATE pending_registrations SET patient_intake = NULL WHERE expires_at <= NOW() AND patient_intake IS NOT NULL'
      );
    } catch (err) {
      console.error('[cron] Expired patient registration cleanup failed:', err.message);
    }
  });


  console.log('[cron] Scheduled jobs started');
}

module.exports = {
  startCronJobs,
  sendAppointmentReminders,
  sendTreatmentReminders,
  sendRecallReminders,
  sendFollowUpReminders,
  expireAnnouncements,
  markMissedAppointments,
  notifyReceptionistNoShowAppointments,
};