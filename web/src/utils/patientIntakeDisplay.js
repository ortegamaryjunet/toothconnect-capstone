function parseRecord(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return null;

  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function splitText(value) {
  if (Array.isArray(value)) return value.map((item) => String(item || '').trim()).filter(Boolean);
  return String(value || '').split(/\n|,/).map((item) => item.trim()).filter(Boolean);
}

export function formatMedicalConditions(value) {
  const record = parseRecord(value);
  if (!record) return splitText(value);

  const conditions = splitText(record.healthConditions);
  if (conditions.length) return conditions;
  if (record.medicalHistory?.no_medical_history) return ['No medical history reported.'];
  return [];
}

export function formatAllergies(value) {
  const record = parseRecord(value);
  if (!record) return splitText(value).join(', ');

  const entries = [...splitText(record.selected), ...splitText(record.other)];
  return entries.join(', ') || 'No allergies recorded.';
}

export function formatMedications(value) {
  const record = parseRecord(value);
  if (!record) return splitText(value).join(', ');

  const details = String(record.details || '').trim();
  if (record.taking === false) return 'Not taking medication.';
  if (record.taking === true) return details ? `Taking medication: ${details}` : 'Taking medication; details not provided.';
  return details || 'Medication details not provided.';
}

export function formatDentalHistory(value) {
  const record = parseRecord(value);
  if (!record) return String(value || '').trim();
  if (record.none) return 'No dental history reported.';

  const details = [
    record.previousDentist ? `Previous dentist: ${String(record.previousDentist).trim()}` : '',
    record.lastDentalVisit ? `Last dental visit: ${String(record.lastDentalVisit).trim()}` : '',
  ].filter(Boolean);
  return details.join('\n') || 'No dental history details provided.';
}
