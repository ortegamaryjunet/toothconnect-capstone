ALTER TABLE treatment_courses
  ADD COLUMN checkup_reminder_sent_for DATE NULL AFTER next_checkup_due,
  ADD INDEX idx_treatment_courses_checkup_reminder (status, next_checkup_due, checkup_reminder_sent_for);

ALTER TABLE treatment_course_installments
  ADD COLUMN reminder_sent_for_due_date DATE NULL AFTER due_date;
