CREATE TABLE IF NOT EXISTS dental_chart_tbl (
  chart_id INT AUTO_INCREMENT PRIMARY KEY,
  patient_id INT NOT NULL,
  dentist_id INT NOT NULL,
  tooth_scope ENUM('All','Selected') NOT NULL DEFAULT 'Selected',
  tooth_numbers JSON DEFAULT NULL,
  procedure_treatment VARCHAR(255) NOT NULL,
  before_image VARCHAR(500) NOT NULL,
  after_image VARCHAR(500) NOT NULL,
  notes TEXT DEFAULT NULL,
  uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_dental_chart_patient (patient_id),
  INDEX idx_dental_chart_dentist (dentist_id)
);

CREATE TABLE IF NOT EXISTS prescriptions_tbl (
  prescription_id INT AUTO_INCREMENT PRIMARY KEY,
  patient_id INT NOT NULL,
  dentist_id INT NOT NULL,
  medicine_name VARCHAR(255) NOT NULL,
  dosage VARCHAR(100) NOT NULL,
  frequency VARCHAR(150) NOT NULL,
  duration VARCHAR(100) NOT NULL,
  instructions TEXT NULL,
  prescribed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_prescription_patient (patient_id),
  INDEX idx_prescription_dentist (dentist_id),
  INDEX idx_prescription_date (prescribed_at),
  CONSTRAINT fk_prescription_patient FOREIGN KEY (patient_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_prescription_dentist FOREIGN KEY (dentist_id) REFERENCES users(id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS follow_up_tbl (
  follow_up_id INT AUTO_INCREMENT PRIMARY KEY,
  patient_id INT NOT NULL,
  dentist_id INT NOT NULL,
  follow_up_date DATE NOT NULL,
  reason VARCHAR(255) NOT NULL,
  notes TEXT NULL,
  status ENUM('Scheduled','Completed','Missed','Rescheduled') NOT NULL DEFAULT 'Scheduled',
  reminder_sent_at DATETIME NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_followup_patient (patient_id),
  INDEX idx_followup_dentist (dentist_id),
  INDEX idx_followup_date_status (follow_up_date, status),
  INDEX idx_followup_reminder (reminder_sent_at),
  CONSTRAINT fk_followup_patient FOREIGN KEY (patient_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_followup_dentist FOREIGN KEY (dentist_id) REFERENCES users(id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS patient_notifications_tbl (
  notification_id INT AUTO_INCREMENT PRIMARY KEY,
  patient_id INT NOT NULL,
  title VARCHAR(255) NOT NULL,
  message TEXT NOT NULL,
  notification_type ENUM('prescription','follow_up','reminder') NOT NULL,
  related_id INT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  email_status ENUM('pending','sent','failed') NOT NULL DEFAULT 'pending',
  push_status ENUM('pending','sent','failed') NOT NULL DEFAULT 'pending',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_notification_patient (patient_id),
  INDEX idx_notification_unread (patient_id, is_read),
  INDEX idx_notification_created (created_at),
  CONSTRAINT fk_patient_notification FOREIGN KEY (patient_id) REFERENCES users(id) ON DELETE CASCADE
);
