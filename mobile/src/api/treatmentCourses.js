import api from './axios';

export async function getMyTreatmentCourses(patientId) {
  const res = await api.get(`/treatment-courses/by-patient/${patientId}`);
  return res.data.courses || [];
}
