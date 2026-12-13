import api from './axios';

export async function getTreatmentCourses(patientId) {
  const res = await api.get(`/treatment-courses/by-patient/${patientId}`);
  return res.data.courses || [];
}

export async function createTreatmentCourse(payload) {
  const res = await api.post('/treatment-courses', payload);
  return res.data.course;
}

export async function updateTreatmentCourse(courseId, payload) {
  const res = await api.patch(`/treatment-courses/${courseId}`, payload);
  return res.data.course;
}

export async function updateTreatmentCourseInstallment(courseId, installmentId, payload) {
  const res = await api.patch(
    `/treatment-courses/${courseId}/installments/${installmentId}`,
    payload
  );
  return res.data.courses || [];
}
