ALTER TABLE treatment_courses
  MODIFY COLUMN payment_frequency ENUM('daily','weekly','biweekly','monthly') NULL;
