ALTER TABLE patient_profile ADD COLUMN intake_data JSON NULL;

ALTER TABLE pending_registrations ADD COLUMN patient_intake JSON NULL;
