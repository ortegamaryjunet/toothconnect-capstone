import { useNavigate, useParams } from 'react-router-dom';
import { useEffect, useMemo, useRef, useState } from 'react';

import { useAuth } from '../auth/AuthContext';
import { getPatientProfile } from '../api/patients';
import { listAppointments } from '../api/appointments';
import { getTreatmentPlansByPatient } from '../api/treatmentPlans';
import api from '../api/axios';
import createDentistViewProfileStyles from '../styles/DentistViewProfile';
import {
  formatAllergies,
  formatDentalHistory,
  formatMedicalConditions,
  formatMedications,
} from '../utils/patientIntakeDisplay';
import TreatmentPlan from './DentistTreatmentPlan';
import TreatmentCourseManager from './TreatmentCourseManager';

const rowsPerPage = 10;

export default function DentistViewProfile() {
  const { patientId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();

  const [screenWidth, setScreenWidth] = useState(
    typeof window !== 'undefined' ? window.innerWidth : 1200
  );

  const [activeSection, setActiveSection] = useState('profile');
  const [patientProfile, setPatientProfile] = useState(null);
  const [loadingPatient, setLoadingPatient] = useState(true);
  const [patientError, setPatientError] = useState('');
  const [appointments, setAppointments] = useState([]);
  const [selectedAppointmentId, setSelectedAppointmentId] = useState('');
  const [appointmentsLoading, setAppointmentsLoading] = useState(false);
  const [showBackModal, setShowBackModal] = useState(false);

  const [historyCurrentPage, setHistoryCurrentPage] = useState(1);
  const [historySearch, setHistorySearch] = useState('');
  const [historyDentistFilter, setHistoryDentistFilter] = useState('All');
  const [historyProcedureFilter, setHistoryProcedureFilter] = useState('All');
  const [historyStartDate, setHistoryStartDate] = useState('');
  const [historyEndDate, setHistoryEndDate] = useState('');
  const [beforeToothImage, setBeforeToothImage] = useState(null);
  const [afterToothImage, setAfterToothImage] = useState(null);
  const [comparisonPosition, setComparisonPosition] = useState(50);
  const [dentalPhotoRecords, setDentalPhotoRecords] = useState([]);
  const [photoToothNumber, setPhotoToothNumber] = useState('');
  const [photoProcedure, setPhotoProcedure] = useState('');
  const [photoNotes, setPhotoNotes] = useState('');
  const [completedPhotoPlans, setCompletedPhotoPlans] = useState([]);
  const [selectedPhotoPlanId, setSelectedPhotoPlanId] = useState('');
  const [beforePhotoFile, setBeforePhotoFile] = useState(null);
  const [afterPhotoFile, setAfterPhotoFile] = useState(null);
  const [photoComparisons, setPhotoComparisons] = useState([]);
  const [photoLoading, setPhotoLoading] = useState(false);
  const [photoSaving, setPhotoSaving] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const [photoSuccess, setPhotoSuccess] = useState('');
  const beforePhotoInputRef = useRef(null);
  const afterPhotoInputRef = useRef(null);
  const [consentRecords, setConsentRecords] = useState([]);
  const [showConsentForm, setShowConsentForm] = useState(false);
  const [feedbackModal, setFeedbackModal] = useState(null);
  const [consentForm, setConsentForm] = useState({ procedure: '', consentDate: '', status: 'Pending', notes: '' });

  const isMobile = screenWidth <= 850;
  const isSmallScreen = screenWidth <= 1200;

  const styles = createDentistViewProfileStyles({
    isMobile,
    isSmallScreen,
    isAdminView: user?.role === 'admin',
  });

  const backPath = user?.role === 'admin' ? '/adminPatients' : '/dentistRecords';
  const patient = mapPatientProfile(patientProfile, patientId);

  const [treatmentHistory, setTreatmentHistory] = useState([]);
  const [historyPreviewAttachment, setHistoryPreviewAttachment] = useState(null);
  const [historyAttachmentModal, setHistoryAttachmentModal] = useState(null);
  const [historyCloseConfirmOpen, setHistoryCloseConfirmOpen] = useState(false);
  const [historyRescheduleModal, setHistoryRescheduleModal] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');

  const dentistFilterOptions = useMemo(() => {
    const names = treatmentHistory.map((item) => item.dentist).filter(Boolean);
    return [...new Set(names)];
  }, [treatmentHistory]);

  const procedureOptions = useMemo(() => {
    const procs = treatmentHistory.map((item) => item.procedure).filter(Boolean);
    return [...new Set(procs)];
  }, [treatmentHistory]);

  useEffect(() => {
    if (!patientId) return;

    let cancelled = false;

    async function loadPatientAppointments() {
      setAppointmentsLoading(true);
      try {
        const result = await listAppointments({ patient_id: patientId });
        const rows = Array.isArray(result) ? result : Array.isArray(result?.data) ? result.data : Array.isArray(result?.appointments) ? result.appointments : [];
        if (!cancelled) {
          const patientAppointments = rows.filter((item) => {
            const status = String(item.status || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
            return String(item.patient_id) === String(patientId) && status !== 'no_show' && status !== 'noshow';
          });
          setAppointments(patientAppointments);
          setSelectedAppointmentId((current) => {
            if (current && patientAppointments.some((item) => String(item.id ?? item.appointment_id) === String(current))) return current;
            const activeAppointment = patientAppointments.find((item) => !['completed', 'cancelled'].includes(String(item.status || '').toLowerCase()));
            const selected = activeAppointment || patientAppointments[0];
            return selected ? String(selected.id ?? selected.appointment_id) : '';
          });
        }
      } catch (error) {
        console.error('Load patient appointments error:', error);
        if (!cancelled) setAppointments([]);
      } finally {
        if (!cancelled) setAppointmentsLoading(false);
      }
    }

    loadPatientAppointments();
    return () => { cancelled = true; };
  }, [patientId]);

  useEffect(() => {
    if (!patientId) return;

    async function loadPatientProfile() {
      setLoadingPatient(true);
      setPatientError('');

      try {
        const profile = await getPatientProfile(patientId);
        setPatientProfile(profile);
      } catch (err) {
        setPatientError(
          err.response?.data?.message || 'Failed to load patient profile.'
        );
      } finally {
        setLoadingPatient(false);
      }
    }

    async function loadTreatmentHistory() {
      setHistoryLoading(true);
      setHistoryError('');

      try {
        const [appointments, plans] = await Promise.all([
          listAppointments({
            patient_id: patientId,
            status: 'completed',
          }),
          getTreatmentPlansByPatient(patientId),
        ]);
        setTreatmentHistory(normalizeHistory(appointments, plans));
      } catch (err) {
        setHistoryError(
          err.response?.data?.message || 'Failed to load treatment history.'
        );
      } finally {
        setHistoryLoading(false);
      }
    }

    loadPatientProfile();
    loadTreatmentHistory();
  }, [patientId]);


  useEffect(() => {
    let cancelled = false;

    async function loadPhotoComparisonData() {
      if (!patientId) return;
      setPhotoLoading(true);
      setPhotoError('');

      try {
        const [plansResponse, comparisonsResponse] = await Promise.all([
          getTreatmentPlansByPatient(patientId),
          api.get(`/dental-chart/patient/${patientId}`),
        ]);

        const plans = Array.isArray(plansResponse)
          ? plansResponse
          : Array.isArray(plansResponse?.data)
            ? plansResponse.data
            : Array.isArray(plansResponse?.data?.data)
              ? plansResponse.data.data
              : Array.isArray(plansResponse?.plans)
                ? plansResponse.plans
                : [];
        const records = Array.isArray(comparisonsResponse?.data?.data)
          ? comparisonsResponse.data.data
          : Array.isArray(comparisonsResponse?.data)
            ? comparisonsResponse.data
            : [];

        if (!cancelled) {
          const completedPlans = plans.filter((plan) =>
            String(plan.status || '').toLowerCase() === 'completed' &&
            (!selectedAppointmentId || String(plan.appointment_id) === String(selectedAppointmentId))
          );
          setCompletedPhotoPlans(completedPlans);
          setPhotoComparisons(records.filter((record) =>
            !selectedAppointmentId || String(record.appointment_id) === String(selectedAppointmentId)
          ));
          setSelectedPhotoPlanId((current) =>
            current && completedPlans.some((plan) => String(plan.id) === String(current))
              ? current
              : ''
          );
        }
      } catch (error) {
        console.error('Load tooth photo comparisons error:', error);
        if (!cancelled) {
          setCompletedPhotoPlans([]);
          setPhotoComparisons([]);
          setPhotoError(error.response?.data?.message || 'Unable to load tooth photo comparisons.');
        }
      } finally {
        if (!cancelled) setPhotoLoading(false);
      }
    }

    loadPhotoComparisonData();
    return () => { cancelled = true; };
  }, [patientId, selectedAppointmentId]);

  useEffect(() => {
    setBeforePhotoFile(null);
    setAfterPhotoFile(null);
    setPhotoNotes('');
    setPhotoError('');
    setPhotoSuccess('');
    if (beforePhotoInputRef.current) beforePhotoInputRef.current.value = '';
    if (afterPhotoInputRef.current) afterPhotoInputRef.current.value = '';
  }, [selectedPhotoPlanId, selectedAppointmentId]);

  useEffect(() => {
    function handleResize() {
      setScreenWidth(window.innerWidth);
    }

    handleResize();
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  useEffect(() => {
    const originalBodyMargin = document.body.style.margin;
    const originalBodyOverflow = document.body.style.overflow;
    const originalHtmlOverflow = document.documentElement.style.overflow;

    document.body.style.margin = '0';
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';

    return () => {
      document.body.style.margin = originalBodyMargin;
      document.body.style.overflow = originalBodyOverflow;
      document.documentElement.style.overflow = originalHtmlOverflow;
    };
  }, []);








  const filteredTreatmentHistory = useMemo(() => {
    const search = historySearch.toLowerCase().trim();

    return treatmentHistory.filter((item) => {
      const searchMatch =
        String(item.date || '').toLowerCase().includes(search) ||
        String(item.tooth || '').toLowerCase().includes(search) ||
        String(item.procedure || '').toLowerCase().includes(search) ||
        String(item.dentist || '').toLowerCase().includes(search) ||
        String(item.note || '').toLowerCase().includes(search) ||
        String(item.status || '').toLowerCase().includes(search);

      const dentistMatch =
        historyDentistFilter === 'All' || item.dentist === historyDentistFilter;

      const procedureMatch =
        historyProcedureFilter === 'All' ||
        item.procedure === historyProcedureFilter;
      const itemDate = String(item.date || '').slice(0, 10);
      const startDateMatch = !historyStartDate || itemDate >= historyStartDate;
      const endDateMatch = !historyEndDate || itemDate <= historyEndDate;

      return searchMatch && dentistMatch && procedureMatch && startDateMatch && endDateMatch;
    });
  }, [
    treatmentHistory,
    historySearch,
    historyDentistFilter,
    historyProcedureFilter,
    historyStartDate,
    historyEndDate,
  ]);

  const historyTotalPages = Math.ceil(
    filteredTreatmentHistory.length / rowsPerPage
  );

  const paginatedTreatmentHistory = useMemo(() => {
    const start = (historyCurrentPage - 1) * rowsPerPage;
    return filteredTreatmentHistory.slice(start, start + rowsPerPage);
  }, [filteredTreatmentHistory, historyCurrentPage]);

  useEffect(() => {
    setHistoryCurrentPage(1);
  }, [historySearch, historyDentistFilter, historyProcedureFilter, historyStartDate, historyEndDate]);

  const selectedPhotoPlan = completedPhotoPlans.find(
    (plan) => String(plan.id) === String(selectedPhotoPlanId)
  );

  function getPhotoImageUrl(path) {
    if (!path) return '';
    if (/^https?:\/\//i.test(path)) return path;
    const baseUrl = String(api.defaults.baseURL || '').replace(/\/api\/?$/, '');
    return `${baseUrl}${String(path).startsWith('/') ? path : `/${path}`}`;
  }

  async function handleSavePhotoComparison() {
    setPhotoError('');
    setPhotoSuccess('');

    if (!selectedAppointmentId || !selectedPhotoPlan) {
      setPhotoError('Please select a completed treatment plan.');
      return;
    }
    if (!beforePhotoFile || !afterPhotoFile) {
      setPhotoError('Please upload both the before and after photos.');
      return;
    }
    if (!String(beforePhotoFile.type || '').startsWith('image/') || !String(afterPhotoFile.type || '').startsWith('image/')) {
      setPhotoError('Please select image files only.');
      return;
    }

    const selectedAppointment = appointments.find(
      (appointment) => String(appointment.id ?? appointment.appointment_id) === String(selectedAppointmentId)
    );
    const dentistId = selectedPhotoPlan.dentist_id ?? selectedAppointment?.dentist_id ?? user?.id ?? user?.user_id;
    if (!dentistId) {
      setPhotoError('Unable to identify the dentist for this treatment plan.');
      return;
    }

    const formData = new FormData();
    formData.append('appointment_id', String(selectedAppointmentId));
    formData.append('treatment_plan_id', String(selectedPhotoPlan.id));
    formData.append('patient_id', String(patientId));
    formData.append('dentist_id', String(dentistId));
    formData.append('beforeImage', beforePhotoFile);
    formData.append('afterImage', afterPhotoFile);
    formData.append('notes', photoNotes);

    setPhotoSaving(true);
    try {
      const response = await api.post('/dental-chart', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      const savedRecord = response.data?.data;
      if (savedRecord) {
        setPhotoComparisons((current) => [savedRecord, ...current]);
      }
      setBeforePhotoFile(null);
      setAfterPhotoFile(null);
      setPhotoNotes('');
      if (beforePhotoInputRef.current) beforePhotoInputRef.current.value = '';
      if (afterPhotoInputRef.current) afterPhotoInputRef.current.value = '';
      setPhotoSuccess('Tooth photo comparison saved successfully.');
    } catch (error) {
      setPhotoError(error.response?.data?.message || 'Failed to save tooth photo comparison.');
    } finally {
      setPhotoSaving(false);
    }
  }

  async function handleDeletePhotoComparison(chartId) {
    if (!window.confirm('Are you sure you want to delete this tooth photo comparison?')) return;
    setPhotoError('');
    try {
      await api.delete(`/dental-chart/${chartId}`);
      setPhotoComparisons((current) => current.filter((record) => String(record.chart_id) !== String(chartId)));
      setPhotoSuccess('Tooth photo comparison deleted successfully.');
    } catch (error) {
      setPhotoError(error.response?.data?.message || 'Failed to delete tooth photo comparison.');
    }
  }

  function getStatusStyle(status) {
    const key = String(status || 'Pending').toLowerCase();

    if (key === 'completed') {
      return { ...styles.statusBadge, ...styles.statusCompleted };
    }

    if (key === 'ongoing') {
      return { ...styles.statusBadge, ...styles.statusOngoing };
    }

    if (key === 'cancelled') {
      return { ...styles.statusBadge, ...styles.statusCancelled };
    }

    return { ...styles.statusBadge, ...styles.statusPending };
  }

  function prevHistoryPage() {
    if (historyCurrentPage > 1) {
      setHistoryCurrentPage((prev) => prev - 1);
    }
  }

  function nextHistoryPage() {
    if (historyCurrentPage < historyTotalPages) {
      setHistoryCurrentPage((prev) => prev + 1);
    }
  }

  function openBackModal() {
    setShowBackModal(true);
  }

  function closeBackModal() {
    setShowBackModal(false);
  }

  function confirmBack() {
    navigate(backPath);
  }

  function requestCloseHistoryAttachments() {
    setHistoryCloseConfirmOpen(true);
  }

  function closeHistoryAttachments() {
    setHistoryAttachmentModal(null);
    setHistoryCloseConfirmOpen(false);
  }

  function handleBackModalOverlayClick(event) {
    if (event.target === event.currentTarget) {
      closeBackModal();
    }
  }

  return (
    <div style={styles.page}>
      <header style={styles.topHeader}>
        <button type="button" style={styles.backLink} onClick={openBackModal}>Back</button>

        <h2 style={styles.headerTitle}>Patient Information Record</h2>
      </header>

      <aside style={styles.sidebar}>
        <button type="button" onClick={() => setActiveSection('profile')} style={{ ...styles.menuItem, ...(activeSection === 'profile' ? styles.menuItemActive : {}) }}>
          <i className="fi fi-rr-id-badge" style={styles.menuItemIcon}></i><span style={styles.menuItemText}>Patient Details</span>
        </button>
        <button type="button" onClick={() => setActiveSection('plan')} style={{ ...styles.menuItem, ...(activeSection === 'plan' ? styles.menuItemActive : {}) }}>
          <i className="fi fi-rr-tooth" style={styles.menuItemIcon}></i><span style={styles.menuItemText}>Treatment Plan</span>
        </button>
        <button type="button" onClick={() => setActiveSection('history')} style={{ ...styles.menuItem, ...(activeSection === 'history' ? styles.menuItemActive : {}) }}>
          <i className="fi fi-rr-time-past" style={styles.menuItemIcon}></i><span style={styles.menuItemText}>Treatment History</span>
        </button>
      </aside>

      <main style={styles.mainContainer}>
        {patientError && (
          <div style={styles.errorBox}>
            {patientError}
          </div>
        )}

        {loadingPatient && (
          <div style={styles.loadingBox}>Loading patient information...</div>
        )}

        {activeSection === 'profile' && (
          <section>
            <SectionBanner
              styles={styles}
              title="Patient Details"
              text="Review the patient’s basic profile, contact information, and medical background."
            />

            <div style={styles.patientCard}>
              <div style={styles.patientAvatar}>
                <i className="fi fi-rr-user"></i>
              </div>

              <div>
                <h2 style={styles.patientName}>{patient.name}</h2>
                <p style={styles.patientNumber}>
                  Patient No: {patient.patientNo}
                </p>
              </div>
            </div>

            <InfoCard title="Personal Information" styles={styles}>
              <div style={styles.infoGrid}>
                <InfoBox styles={styles} label="Nickname" value={patient.nickname} />
                <InfoBox styles={styles} label="Gender" value={patient.gender} />
                <InfoBox styles={styles} label="Suffix" value={patient.suffix} />
                <InfoBox styles={styles} label="Nationality" value={patient.nationality} />
                <InfoBox styles={styles} label="Religion" value={patient.religion} />
                <InfoBox styles={styles} label="Occupation" value={patient.occupation} />
                <InfoBox styles={styles} label="Age" value={patient.age} />
                <InfoBox styles={styles} label="Email" value={patient.email} />
                <InfoBox styles={styles} label="Contact Number" value={patient.contactNumber} />
                <InfoBox styles={styles} label="Dental Insurance" value={patient.dentalInsurance} />
                <InfoBox styles={styles} label="Effective Date" value={patient.effectiveDate} />
                <InfoBox styles={styles} label="Office Number" value={patient.officeNumber} />
                <InfoBox styles={styles} label="Home Address" value={patient.homeAddress} full />
                <InfoBox styles={styles} label="Fax Number" value={patient.faxNumber} />
              </div>
            </InfoCard>

            <InfoCard title="Medical Assessment" styles={styles}>
              <h4 style={styles.subHeading}>Dental History</h4>

              <div style={styles.infoGrid}>
                <InfoBox styles={styles} label="Previous Dentist" value={patient.previousDentist} />
                <InfoBox styles={styles} label="Last Dental Visit" value={patient.lastDentalVisit} />
                <InfoBox styles={styles} label="Dental History" value={patient.dentalHistory} full />
              </div>

              <h4 style={styles.subHeading}>Medical History</h4>

              <div style={styles.infoGrid}>
                <InfoBox styles={styles} label="Physician Name" value={patient.physicianName} />
                <InfoBox styles={styles} label="Specialty" value={patient.specialty} />
                <InfoBox styles={styles} label="Clinic Address" value={patient.clinicAddress} />
                <InfoBox styles={styles} label="Clinic Contact Number" value={patient.clinicContactNumber} />
              </div>
            </InfoCard>

            <InfoCard title="Health Conditions" styles={styles}>
              {patient.healthConditions.length === 0 ? (
                <div style={styles.emptyBox}>No health conditions recorded.</div>
              ) : (
                <div style={styles.conditionList}>
                  {patient.healthConditions.map((condition) => (
                    <div key={condition} style={styles.conditionChip}>
                      <i className="fi fi-rr-check"></i>
                      {condition}
                    </div>
                  ))}
                </div>
              )}
            </InfoCard>
          </section>
        )}

        {activeSection === 'history' && (
          <section>
            <SectionBanner
              styles={styles}
              title="Treatment History"
              text="Review completed appointments and notes added by the dentist."
            />

            {historyLoading && (
              <div style={styles.loadingBox}>Loading treatment history...</div>
            )}

            {historyError && (
              <div style={styles.errorBox}>{historyError}</div>
            )}

            <div style={{ ...styles.filterCard, display: 'grid', gridTemplateColumns: 'minmax(220px, 1.5fr) repeat(4, minmax(130px, 1fr))', alignItems: 'end', gap: 10, overflowX: 'auto' }}>
              <div style={styles.searchBox}>
                <i className="fi fi-rr-search" style={styles.searchIcon}></i>

                <input
                  type="text"
                  placeholder="Search treatment history"
                  value={historySearch}
                  onChange={(event) => setHistorySearch(event.target.value)}
                  style={styles.searchInput}
                />
              </div>

              <select
                value={historyDentistFilter}
                onChange={(event) => setHistoryDentistFilter(event.target.value)}
                style={styles.filterSelect}
              >
                <option value="All">All Dentist</option>
                {dentistFilterOptions.map((dentist) => (
                  <option key={dentist} value={dentist}>
                    {dentist}
                  </option>
                ))}
              </select>

              <select
                value={historyProcedureFilter}
                onChange={(event) =>
                  setHistoryProcedureFilter(event.target.value)
                }
                style={styles.filterSelect}
              >
                <option value="All">All Procedure</option>
                {procedureOptions.map((procedure) => (
                  <option key={procedure} value={procedure}>
                    {procedure}
                  </option>
                ))}
              </select>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, color: '#3b1525', fontSize: 12, fontWeight: 600 }}>From
                <input type="date" value={historyStartDate} max={historyEndDate || undefined} onChange={(event) => setHistoryStartDate(event.target.value)} style={styles.filterSelect} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, color: '#3b1525', fontSize: 12, fontWeight: 600 }}>To
                <input type="date" value={historyEndDate} min={historyStartDate || undefined} onChange={(event) => setHistoryEndDate(event.target.value)} style={styles.filterSelect} />
              </label>
            </div>

            <TreatmentHistoryTable
              styles={styles}
              rows={paginatedTreatmentHistory}
              emptyText="No treatment history found."
              pageInfo={filteredTreatmentHistory.length === 0 ? 'Page 0 of 0' : `Page ${historyCurrentPage} of ${historyTotalPages}`}
              onPrev={prevHistoryPage}
              onNext={nextHistoryPage}
              prevDisabled={filteredTreatmentHistory.length === 0 || historyCurrentPage === 1}
              nextDisabled={filteredTreatmentHistory.length === 0 || historyCurrentPage >= historyTotalPages}
              getStatusStyle={getStatusStyle}
              onOpenAttachments={setHistoryAttachmentModal}
              onOpenReschedules={setHistoryRescheduleModal}
            />
          </section>
        )}


        {activeSection === 'plan' && (
          <section>
            <SectionBanner styles={styles} title="Treatment Plan" text="Review the procedures recommended for the patient and their treatment progress." />

            <div style={{ ...styles.infoCard, marginBottom: 18, padding: 18, background: '#ffffff', border: '1px solid #e8edf2', borderRadius: 12 }}>
              <label style={{ ...formLabelStyle, display: 'block' }}>
                Selected Appointment
                <select
                  value={selectedAppointmentId}
                  onChange={(event) => setSelectedAppointmentId(event.target.value)}
                  disabled={appointmentsLoading || appointments.length === 0}
                  style={{ ...formInputStyle, marginTop: 8 }}
                >
                  <option value="">{appointmentsLoading ? 'Loading appointments...' : 'Select an appointment'}</option>
                  {appointments.map((appointment) => {
                    const id = appointment.id ?? appointment.appointment_id;
                    const date = appointment.start_time || appointment.appointment_date || appointment.date;
                    const labelDate = date ? new Date(date).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' }) : `Appointment #${id}`;
                    return <option key={id} value={String(id)}>{`${labelDate} • ${appointment.service_name || appointment.treatment || 'Appointment'} • ${appointment.status || 'Scheduled'}`}</option>;
                  })}
                </select>
              </label>
              {!appointmentsLoading && appointments.length === 0 && <p style={{ ...styles.infoLabel, marginTop: 8 }}>No appointments are available for this patient.</p>}
            </div>
            <TreatmentPlan patientId={patientId} appointmentId={selectedAppointmentId} isMobile={isMobile} photoComparisons={photoComparisons} onDeletePhotoComparison={handleDeletePhotoComparison} />
            <div id="tooth-photo-comparison" style={{ ...styles.infoCard, marginTop: 20, padding: isMobile ? 14 : 22, background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: 14, boxShadow: '0 2px 8px rgba(15, 23, 42, 0.04)' }}>
              <h3 style={{ ...styles.infoCardTitle, marginBottom: 6 }}>Tooth Photo Comparison</h3>
              <p style={{ ...styles.infoLabel, marginTop: 0, marginBottom: 16 }}>Upload before-and-after photos for a completed treatment plan. Tooth number and procedure are taken from the selected plan.</p>

              {photoError && <div style={{ ...styles.errorBox, marginBottom: 12 }}>{photoError}</div>}
              {photoSuccess && <div style={{ padding: '10px 12px', marginBottom: 12, borderRadius: 8, background: '#ecfdf3', color: '#166534', fontSize: 13 }}>{photoSuccess}</div>}

              <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'minmax(240px, 1.2fr) minmax(150px, 0.8fr) minmax(220px, 1.2fr)', gap: 12, marginBottom: 14, alignItems: 'end' }}>
                <label style={{ ...formLabelStyle, display: 'block' }}>
                  Completed Treatment Plan
                  <select value={selectedPhotoPlanId} onChange={(event) => setSelectedPhotoPlanId(event.target.value)} disabled={photoLoading || completedPhotoPlans.length === 0} style={{ ...formInputStyle, marginTop: 8 }}>
                    <option value="">{photoLoading ? 'Loading completed plans...' : 'Select completed treatment plan'}</option>
                    {completedPhotoPlans.map((plan) => <option key={plan.id} value={String(plan.id)}>{`Tooth #${plan.tooth_number} • ${plan.planned_treatment}`}</option>)}
                  </select>
                </label>
                <div>
                  <span style={{ ...formLabelStyle, display: 'block', marginBottom: 8 }}>Tooth Number</span>
                  <div style={{ ...formInputStyle, background: '#f8fafc', color: '#334155' }}>{selectedPhotoPlan ? (String(selectedPhotoPlan.planned_treatment || '').toLowerCase().includes('braces') ? 'All Teeth' : `#${selectedPhotoPlan.tooth_number}`) : 'Select a completed plan'}</div>
                </div>
                <div>
                  <span style={{ ...formLabelStyle, display: 'block', marginBottom: 8 }}>Procedure</span>
                  <div style={{ ...formInputStyle, background: '#f8fafc', color: '#334155' }}>{selectedPhotoPlan?.planned_treatment || 'Select a completed plan'}</div>
                </div>
              </div>

              {completedPhotoPlans.length === 0 && !photoLoading && <p style={{ ...styles.infoLabel, margin: '0 0 14px' }}>Tooth Photo Comparison is available only when this appointment has a completed treatment plan.</p>}

              <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
                <div style={{ border: '1px solid #e2e8f0', borderRadius: 12, padding: 14, background: '#fbfdff' }}>
                  <strong style={{ display: 'block', marginBottom: 10, color: '#334155' }}>Before Photo</strong>
                  {beforePhotoFile && <img src={URL.createObjectURL(beforePhotoFile)} alt="Before treatment preview" style={{ width: '100%', height: 170, objectFit: 'contain', borderRadius: 8, marginBottom: 10, background: '#fff' }} />}
                  <input ref={beforePhotoInputRef} type="file" accept="image/*" disabled={!selectedPhotoPlan || photoSaving} onChange={(event) => setBeforePhotoFile(event.target.files?.[0] || null)} style={{ display: 'none' }} />
                  <button type="button" onClick={() => beforePhotoInputRef.current?.click()} disabled={!selectedPhotoPlan || photoSaving} style={{ ...styles.viewBtn, width: '100%', justifyContent: 'center', opacity: selectedPhotoPlan ? 1 : 0.5 }}>Upload Before Photo</button>
                  {beforePhotoFile && <p style={{ ...styles.infoLabel, marginBottom: 0 }}>{beforePhotoFile.name}</p>}
                </div>
                <div style={{ border: '1px solid #e2e8f0', borderRadius: 12, padding: 14, background: '#fbfdff' }}>
                  <strong style={{ display: 'block', marginBottom: 10, color: '#334155' }}>After Photo</strong>
                  {afterPhotoFile && <img src={URL.createObjectURL(afterPhotoFile)} alt="After treatment preview" style={{ width: '100%', height: 170, objectFit: 'contain', borderRadius: 8, marginBottom: 10, background: '#fff' }} />}
                  <input ref={afterPhotoInputRef} type="file" accept="image/*" disabled={!selectedPhotoPlan || photoSaving} onChange={(event) => setAfterPhotoFile(event.target.files?.[0] || null)} style={{ display: 'none' }} />
                  <button type="button" onClick={() => afterPhotoInputRef.current?.click()} disabled={!selectedPhotoPlan || photoSaving} style={{ ...styles.viewBtn, width: '100%', justifyContent: 'center', opacity: selectedPhotoPlan ? 1 : 0.5 }}>Upload After Photo</button>
                  {afterPhotoFile && <p style={{ ...styles.infoLabel, marginBottom: 0 }}>{afterPhotoFile.name}</p>}
                </div>
              </div>

              <label style={{ ...formLabelStyle, display: 'block', marginTop: 14 }}>
                Notes (Optional)
                <textarea value={photoNotes} onChange={(event) => setPhotoNotes(event.target.value)} disabled={!selectedPhotoPlan || photoSaving} rows={3} placeholder="Add notes about this comparison" style={{ ...formInputStyle, marginTop: 8, resize: 'vertical' }} />
              </label>
              <button type="button" onClick={handleSavePhotoComparison} disabled={!selectedPhotoPlan || !beforePhotoFile || !afterPhotoFile || photoSaving} style={{ ...styles.bracesBtn, marginTop: 14, opacity: !selectedPhotoPlan || !beforePhotoFile || !afterPhotoFile || photoSaving ? 0.55 : 1 }}>
                {photoSaving ? 'Saving...' : 'Save Comparison'}
              </button>

            </div>
            <TreatmentCourseManager patientId={patientId} />
          </section>
        )}
      </main>

      {showBackModal && (
        <div style={styles.modal} onClick={handleBackModalOverlayClick}>
          <div style={styles.backModalContent}>
            <div style={styles.backModalIcon}>
              <i className="fi fi-rr-exclamation" style={styles.modalIconText}></i>
            </div>

            <h2 style={styles.backModalTitle}>Leave Patient Record</h2>
            <p style={styles.backModalText}>
              {user?.role === 'admin' ? 'Are you sure you want to go back?' : 'Are you sure you want to go back? Any unsaved changes will be lost.'}
            </p>

            <div style={styles.backModalActions}>
              <button
                type="button"
                style={{ ...styles.backModalButton, ...styles.backCancelBtn }}
                onClick={closeBackModal}
              >
                No
              </button>

              <button
                type="button"
                style={{ ...styles.backModalButton, ...styles.backConfirmBtn }}
                onClick={confirmBack}
              >
                Yes
              </button>
            </div>
          </div>
        </div>
      )}

      {feedbackModal && (
        <div style={feedbackOverlayStyle} onClick={() => setFeedbackModal(null)}>
          <div style={feedbackModalStyle} onClick={(event) => event.stopPropagation()}>
            <div style={{ ...feedbackIconStyle, background: feedbackModal.type === "success" ? "#e8f7ee" : feedbackModal.type === "warning" ? "#fff5df" : "#fdecec", color: feedbackModal.type === "success" ? "#21834a" : feedbackModal.type === "warning" ? "#a66a00" : "#c0392b" }}>
              <i className={feedbackModal.type === "success" ? "fi fi-rr-check" : "fi fi-rr-exclamation"}></i>
            </div>

            <h3 style={feedbackTitleStyle}>{feedbackModal.title}</h3>
            <p style={feedbackMessageStyle}>{feedbackModal.message}</p>
            <button type="button" style={feedbackButtonStyle} onClick={() => setFeedbackModal(null)}>Okay</button>
          </div>
        </div>
      )}

      {historyAttachmentModal && (
        <HistoryAttachmentModal styles={styles} row={historyAttachmentModal} onRequestClose={requestCloseHistoryAttachments} onPreviewAttachment={setHistoryPreviewAttachment} />
      )}

      {historyCloseConfirmOpen && (
        <div style={{ ...styles.modal, zIndex: 10001 }} onClick={() => setHistoryCloseConfirmOpen(false)}>
          <div style={styles.confirmModal} onClick={(event) => event.stopPropagation()}>
            <div style={styles.confirmIcon}>
              <i className="fi fi-rr-exclamation" style={styles.confirmIconText}></i>
            </div>

            <h3 style={styles.confirmTitle}>Close Attachments</h3>
            <p style={styles.confirmText}>Close attachments for {historyAttachmentModal?.tooth || 'this treatment'}?</p>
            
            <div style={styles.confirmActions}>
              <button type="button" style={{ ...styles.confirmButton, ...styles.confirmCancelBtn }} onClick={() => setHistoryCloseConfirmOpen(false)}>No</button>
              <button type="button" style={{ ...styles.confirmButton, ...styles.confirmDeleteBtn }} onClick={closeHistoryAttachments}>Yes</button>
            </div>
          </div>
        </div>
      )}

      {historyRescheduleModal && (
        <RescheduleHistoryModal styles={styles} row={historyRescheduleModal} onClose={() => setHistoryRescheduleModal(null)} />
      )}

      {historyPreviewAttachment && (
        <div style={styles.attachmentLightboxOverlay} onClick={() => setHistoryPreviewAttachment(null)}>
          <div style={styles.attachmentLightboxContent} onClick={(event) => event.stopPropagation()}>
            <button type="button" style={styles.attachmentCloseBtn} onClick={() => setHistoryPreviewAttachment(null)}>x</button>
            <h3 style={styles.attachmentPreviewTitle}>{historyPreviewAttachment.file_name}</h3>
            
            {isImageAttachment(historyPreviewAttachment) ? (
              <img src={attachmentUrl(historyPreviewAttachment.file_url)} alt={historyPreviewAttachment.file_name} style={styles.attachmentPreviewImage} />
            ) : (
              <iframe src={attachmentUrl(historyPreviewAttachment.file_url)} title={historyPreviewAttachment.file_name} style={styles.attachmentPreviewFrame} />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const formLabelStyle = { display: 'flex', flexDirection: 'column', gap: 6, color: '#7a641c', fontSize: 13, fontWeight: 600 };
const formInputStyle = { width: '100%', boxSizing: 'border-box', padding: '10px 12px', border: '1px solid #dce2e8', borderRadius: 10, background: '#fff', color: '#253044', font: 'inherit' };
const formGridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12, marginTop: 12 };
const primaryActionStyle = { margin: '12px 0', padding: '10px 16px', border: 0, borderRadius: 9, background: 'linear-gradient(135deg, #d6b43c, #a9820b)', color: '#fff', fontWeight: 700, cursor: 'pointer', boxShadow: '0 4px 10px rgba(184, 134, 11, 0.18)' };
const secondaryActionStyle = { margin: '12px 0', padding: '10px 16px', border: '1px solid #dce2e8', borderRadius: 9, background: '#fff', color: '#475467', fontWeight: 600, cursor: 'pointer' };
const clinicalFiltersStyle = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 16, padding: 16, margin: '18px 0', background: '#fff', border: '1px solid #edf0f3', borderRadius: 16, boxShadow: '0 2px 8px rgba(30, 41, 59, 0.03)' };
const clinicalSearchWrapStyle = { position: 'relative', flex: '1 1 280px', maxWidth: 320, minWidth: 0 };
const clinicalSearchIconStyle = { position: 'absolute', left: 14, top: '50%', transform: 'translateY(-50%)', color: '#a9820b', fontSize: 14, pointerEvents: 'none' };
const clinicalSearchInputStyle = { ...formInputStyle, width: '100%', height: 40, paddingLeft: 38, borderRadius: 12, background: '#f9fafb', boxSizing: 'border-box' };
const clinicalFilterControlsStyle = { display: 'flex', alignItems: 'flex-end', gap: 10, flexWrap: 'wrap' };
const clinicalFilterLabelStyle = { ...formLabelStyle, gap: 5, minWidth: 125, fontSize: 12 };
const clinicalFilterInputStyle = { ...formInputStyle, height: 40, borderRadius: 12, fontWeight: 400, minWidth: 0 };
const clinicalTableWrapStyle = { width: '100%', minWidth: 0, overflow: 'hidden', border: '1px solid #e2e7ec', borderRadius: 13, background: '#fff', boxShadow: '0 2px 8px rgba(30, 41, 59, 0.025)' };
const clinicalTableStyle = { width: '100%', minWidth: 700, borderCollapse: 'collapse', color: '#253044', fontSize: 12, tableLayout: 'auto' };
const clinicalThStyle = { padding: '13px 14px', background: '#f7f9fb', color: '#526174', textAlign: 'left', whiteSpace: 'nowrap', fontSize: 12, fontWeight: 600, borderBottom: '1px solid #e2e7ec' };
const clinicalTdStyle = { padding: '15px 14px', borderBottom: '1px solid #edf0f2', verticalAlign: 'middle', lineHeight: 1.5, overflowWrap: 'anywhere', color: '#253044', fontSize: 12 };
const deleteButtonStyle = { padding: '8px 14px', marginLeft: 6, border: '1px solid #f2c4c4', borderRadius: 9, background: '#fff5f5', color: '#b42318', fontSize: 12, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' };
const editButtonStyle = { padding: '8px 16px', border: '1px solid #ead98d', borderRadius: 9, background: '#fff9df', color: '#8a6a08', fontSize: 12, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' };


const recordCardStyle = { marginTop: 14, padding: 18, border: '1px solid #e5e7eb', borderRadius: 12, background: '#ffffff', boxShadow: '0 2px 8px rgba(15, 23, 42, 0.05)' };
const recordCardHeaderStyle = { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', paddingBottom: 12, borderBottom: '1px solid #f0f1f3' };
const recordCardTitleStyle = { color: '#252525', fontSize: 15, fontWeight: 700 };
const recordCardDateStyle = { color: '#777777', fontSize: 12 };
const recordCardDetailsStyle = { margin: '12px 0 0', paddingLeft: 20, color: '#555555', fontSize: 13, lineHeight: 1.8 };
const feedbackOverlayStyle = { position: 'fixed', inset: 0, zIndex: 11000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, background: 'rgba(20, 20, 25, 0.48)' };
const feedbackModalStyle = { width: '100%', maxWidth: 420, padding: 26, borderRadius: 16, background: '#ffffff', boxShadow: '0 18px 50px rgba(0, 0, 0, 0.2)', textAlign: 'center' };
const feedbackIconStyle = { width: 52, height: 52, margin: '0 auto 14px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22 };
const feedbackTitleStyle = { margin: '0 0 8px', color: '#252525', fontSize: 19, fontWeight: 700 };
const feedbackMessageStyle = { margin: '0 0 22px', color: '#666666', fontSize: 14, lineHeight: 1.6 };
const feedbackButtonStyle = { minWidth: 110, padding: '10px 22px', border: 0, borderRadius: 8, background: 'linear-gradient(135deg, #d6b43c, #a9820b)', color: '#ffffff', fontWeight: 700, cursor: 'pointer' };

function formatDateTime(value) {
  if (!value) return 'N/A';
  return new Date(value).toLocaleString();
}

function PhotoComparison({ before, after }) {
  const [position, setPosition] = useState(50);
  return <>
    <div style={{ position: 'relative', width: '100%', maxWidth: 850, margin: '0 auto', aspectRatio: '16 / 9', overflow: 'hidden', borderRadius: 12, background: '#f5f0df' }}>
      <img src={before.url} alt="Before treatment" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain' }} />
      <div style={{ position: 'absolute', inset: 0, clipPath: `inset(0 0 0 ${position}%)` }}><img src={after.url} alt="After treatment" style={{ width: '100%', height: '100%', objectFit: 'contain' }} /></div>
      <div style={{ position: 'absolute', top: 0, bottom: 0, left: `${position}%`, width: 2, background: '#fff', transform: 'translateX(-1px)', pointerEvents: 'none' }} />
      <span style={{ position: 'absolute', top: 10, left: 10, padding: '5px 9px', borderRadius: 6, background: 'rgba(255,255,255,.9)', color: '#3b1525', fontSize: 12, fontWeight: 700 }}>Before</span>
      <span style={{ position: 'absolute', top: 10, right: 10, padding: '5px 9px', borderRadius: 6, background: 'rgba(255,255,255,.9)', color: '#3b1525', fontSize: 12, fontWeight: 700 }}>After</span>
    </div>
    <input aria-label="Tooth photo comparison slider" type="range" min="0" max="100" value={position} onChange={(event) => setPosition(Number(event.target.value))} style={{ width: '100%', maxWidth: 850, display: 'block', margin: '16px auto', accentColor: '#b8860b' }} />
    <div style={{ display: 'flex', justifyContent: 'space-between', color: '#916777', fontSize: 12 }}><span>Before: {before.name}</span><span>After: {after.name}</span></div>
  </>;
}

function ClinicalRecordsTable({ columns, rows, onEdit, onDelete, emptyText, currentPage, totalPages, onPageChange, totalRows }) {
  const startRow = totalRows === 0 ? 0 : (currentPage - 1) * rowsPerPage + 1;
  const endRow = Math.min(currentPage * rowsPerPage, totalRows);
  const getColumnKey = (column) => {
    if (column === 'Date' || column === 'Follow-up Date') return 'date';
    return column.toLowerCase().replace(/\s+/g, '');
  };
  const pageButtonStyle = (disabled, isNext = false) => ({
    padding: '9px 18px',
    minWidth: 85,
    border: isNext && !disabled ? '1px solid #b58b12' : '1px solid #dce2e8',
    borderRadius: 9,
    background: disabled ? '#f8fafc' : isNext ? 'linear-gradient(135deg, #d6b43c, #a9820b)' : '#fff',
    color: disabled ? '#a0aaba' : isNext ? '#fff' : '#344054',
    fontSize: 12,
    fontWeight: 600,
    cursor: disabled ? 'not-allowed' : 'pointer',
    boxShadow: isNext && !disabled ? '0 3px 8px rgba(184, 134, 11, 0.16)' : 'none'
  });

  return (
    <div style={clinicalTableWrapStyle}>
      <div style={{ overflowX: 'auto', width: '100%' }}>
        <table style={clinicalTableStyle}>
          <thead>
            <tr>
              {columns.map((column) => <th key={column} style={clinicalThStyle}>{column}</th>)}
              <th style={clinicalThStyle}>Action</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length + 1} style={{ ...clinicalTdStyle, padding: '38px 15px', textAlign: 'center', color: '#8994a4' }}>{emptyText}</td>
              </tr>
            ) : rows.map((row, index) => (
              <tr key={row.id ?? index}>
                {columns.map((column) => {
                  const cellValue = row[getColumnKey(column)] ?? 'N/A';
                  return (
                    <td key={column} style={clinicalTdStyle}>
                      {column.toLowerCase() === 'status' ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', padding: '5px 11px', border: '1px solid #efdf9b', borderRadius: 20, background: '#fff9df', color: '#9a780e', fontSize: 11, fontWeight: 600, whiteSpace: 'nowrap' }}>
                          {cellValue}
                        </span>
                      ) : cellValue}
                    </td>
                  );
                })}
                <td style={{ ...clinicalTdStyle, whiteSpace: 'nowrap' }}>
                  <button type="button" onClick={() => onEdit(row)} style={editButtonStyle}>Edit</button>
                  {onDelete && <button type="button" onClick={() => onDelete(row)} style={deleteButtonStyle}>Delete</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 22, flexWrap: 'wrap', padding: '16px 20px', borderTop: '1px solid #edf0f2', background: '#fff' }}>
        <button type="button" disabled={currentPage <= 1} onClick={() => onPageChange((page) => Math.max(1, page - 1))} style={pageButtonStyle(currentPage <= 1)}>Previous</button>
        <span style={{ color: '#344054', fontSize: 12, fontWeight: 600 }}>Page {totalRows === 0 ? 0 : currentPage} of {Math.max(1, totalPages)}</span>
        <button type="button" disabled={totalRows === 0 || currentPage >= totalPages} onClick={() => onPageChange((page) => Math.min(totalPages, page + 1))} style={pageButtonStyle(totalRows === 0 || currentPage >= totalPages, true)}>Next</button>
      </div>
    </div>
  );
}

function RecordCard({ title, date, details }) {
  return (
    <article style={recordCardStyle}>
      <div style={recordCardHeaderStyle}>
        <strong style={recordCardTitleStyle}>{title || 'Record'}</strong>
        <span style={recordCardDateStyle}>{formatDateTime(date)}</span>
      </div>
      <ul style={recordCardDetailsStyle}>
        {details.map((detail, index) => <li key={index}>{detail}</li>)}
      </ul>
    </article>
  );
}

function SectionBanner({ styles, title, text }) {
  return (
    <div style={styles.sectionBanner}>
      <h2 style={styles.sectionBannerTitle}>{title}</h2>
      <p style={styles.sectionBannerText}>{text}</p>
    </div>
  );
}

function InfoCard({ styles, title, children }) {
  return (
    <div style={styles.infoCard}>
      <h3 style={styles.infoCardTitle}>{title}</h3>
      {children}
    </div>
  );
}

function InfoBox({ styles, label, value, full = false }) {
  return (
    <div style={{ ...styles.infoBox, ...(full ? styles.infoBoxFull : {}) }}>
      <span style={styles.infoLabel}>{label}</span>
      <strong style={styles.infoValue}>{value || 'N/A'}</strong>
    </div>
  );
}

function formatDateOnly(value) {
  if (!value) return 'N/A';

  const text = String(value);

  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return text;
  }

  const date = new Date(text);

  if (Number.isNaN(date.getTime())) {
    return 'N/A';
  }

  return date.toISOString().slice(0, 10);
}

function mapPatientProfile(profile, patientId) {
  const fullName = profile?.full_name || 'Patient Name';

  const healthConditions = [
    ...formatMedicalConditions(profile?.medical_conditions),
    profile?.allergies ? `Allergies: ${formatAllergies(profile.allergies)}` : '',
    profile?.medications ? `Medications: ${formatMedications(profile.medications)}` : '',
  ].filter(Boolean);

  return {
    id: patientId || 'N/A',
    name: fullName,
    patientNo: patientId || 'N/A',
    nickname: profile?.nickname || 'N/A',
    gender: profile?.sex || 'N/A',
    age: profile?.age || 'N/A',
    suffix: profile?.suffix || 'N/A',
    nationality: profile?.nationality || 'N/A',
    religion: profile?.religion || 'N/A',
    occupation: profile?.occupation || 'N/A',
    email: profile?.email || 'N/A',
    contactNumber: profile?.contact_number || 'N/A',
    dentalInsurance: profile?.dental_insurance || 'N/A',
    effectiveDate: formatDateOnly(profile?.effective_date),
    officeNumber: profile?.office_number || 'N/A',
    homeAddress: profile?.address || 'N/A',
    faxNumber: profile?.fax_number || 'N/A',
    previousDentist: profile?.previous_dentist || 'N/A',
    lastDentalVisit: formatDateOnly(profile?.last_visit),
    physicianName: profile?.physician_name || 'N/A',
    specialty: profile?.physician_specialty || 'N/A',
    clinicAddress: profile?.physician_office_address || 'N/A',
    clinicContactNumber: profile?.physician_office_number || 'N/A',
    lastVisit: formatDateOnly(profile?.last_visit),
    dentalHistory: formatDentalHistory(profile?.dental_history) || 'N/A',
    healthConditions,
  };
}

function normalizeHistory(items, plans = []) {
  if (!Array.isArray(items)) return [];

  const rows = items
    .filter((item) => String(item.status || '').toLowerCase() === 'completed')
    .map((item) => {
    const d = item.start_time ? new Date(item.start_time) : null;
    const dateStr = d && !Number.isNaN(d.getTime())
      ? d.toISOString().slice(0, 10)
      : 'N/A';

    const appointmentKey = Number(item.appointment_id ?? item.id);
    const matchingPlans = plans.filter((plan) => Number(plan.appointment_id) === appointmentKey);

    const attachments = matchingPlans.flatMap((plan) => plan.attachments || []);
    const noteMeta = parseRescheduleNote(item.dentist_note || '');

    return {
      id: item.id,
      historyKey: getCompletedVisitKey(item, dateStr),
      date: dateStr,
      tooth: matchingPlans.map((plan) => `#${plan.tooth_number}`).join(', ') || 'N/A',
      procedure: item.service_name || 'N/A',
      dentist: item.dentist_name || 'N/A',
      note: noteMeta.note,
      rescheduleCount: noteMeta.count,
      rescheduleDetails: noteMeta.details,
      status: 'Completed',
      attachments,
    };
  });

  return collapseCompletedHistoryRows(rows);
}

function TreatmentHistoryTable({ styles, rows, emptyText, pageInfo, onPrev, onNext, prevDisabled, nextDisabled, getStatusStyle, onOpenAttachments, onOpenReschedules }) {
  return (
    <div style={{ ...styles.tableCard, borderRadius: '14px', overflow: 'hidden', background: '#ffffff' }}>
      <div style={{ ...styles.tableWrapper, overflowX: 'auto' }}>
        <table style={{ ...styles.dataTable, width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              {['Date', 'Tooth No/s', 'Procedure', 'Dentist Name', 'Note', 'Status', 'Attachment'].map((heading) => (
                <th key={heading} style={{ ...styles.tableHead, padding: '15px 14px', background: '#f8fafc', color: '#64748b', borderBottom: '1px solid #e9edf2', fontSize: '12px', fontWeight: 700, whiteSpace: 'nowrap' }}>
                  {heading}
                </th>
              ))}
            </tr>
          </thead>

          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan="7" style={{ ...styles.emptyRow, padding: '42px 20px', color: '#64748b', textAlign: 'center' }}>
                  {emptyText}
                </td>
              </tr>
            ) : (
              rows.map((item) => (
                <tr key={item.id} style={{ ...styles.tableRow, borderBottom: '1px solid #edf0f2' }}>
                  <td style={{ ...styles.tableCell, padding: '15px 14px', whiteSpace: 'nowrap' }}>{item.date || 'N/A'}</td>
                  <td style={{ ...styles.tableCell, padding: '15px 14px' }}>{item.tooth || 'N/A'}</td>
                  <td style={{ ...styles.tableCell, padding: '15px 14px' }}>{item.procedure || 'N/A'}</td>
                  <td style={{ ...styles.tableCell, padding: '15px 14px' }}>{item.dentist || 'N/A'}</td>
                  <td style={{ ...styles.tableCell, padding: '15px 14px', minWidth: '160px' }}>
                    <TreatmentHistoryNote styles={styles} item={item} onOpenReschedules={onOpenReschedules} />
                  </td>
                  <td style={{ ...styles.tableCell, padding: '15px 14px', whiteSpace: 'nowrap' }}>
                    <span style={getStatusStyle(item.status)}>{item.status || 'Pending'}</span>
                  </td>
                  <td style={{ ...styles.tableCell, padding: '15px 14px', textAlign: 'center' }}>
                    <HistoryAttachmentButton styles={styles} item={item} onOpenAttachments={onOpenAttachments} />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div style={{ ...styles.pagination, padding: '16px 20px', borderTop: '1px solid #edf0f2', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '14px' }}>
        <button type="button" onClick={onPrev} disabled={prevDisabled} style={{ ...styles.pageBtn, ...styles.prevPageBtn, padding: '8px 16px', borderRadius: '8px', border: '1px solid #f0c5d3', background: prevDisabled ? '#f5f2eb' : '#f8f1df', color: prevDisabled ? '#b8ad98' : '#80662f', cursor: prevDisabled ? 'not-allowed' : 'pointer', opacity: prevDisabled ? 0.65 : 1 }}>
          Previous
        </button>

        <span style={{ ...styles.pageInfo, color: '#806f50', fontSize: '12px', fontWeight: 600 }}>{pageInfo}</span>

        <button type="button" onClick={onNext} disabled={nextDisabled} style={{ ...styles.pageBtn, ...styles.nextPageBtn, padding: '8px 16px', borderRadius: '8px', border: '1px solid #f0c5d3', background: nextDisabled ? '#f5f2eb' : '#f8f1df', color: nextDisabled ? '#b8ad98' : '#80662f', cursor: nextDisabled ? 'not-allowed' : 'pointer', opacity: nextDisabled ? 0.65 : 1 }}>
          Next
        </button>
      </div>
    </div>
  );
}

function TreatmentHistoryNote({ styles, item, onOpenReschedules }) {
  const hasNote = Boolean(String(item.note || '').trim());
  const hasReschedules = Number(item.rescheduleCount || 0) > 0;

  if (!hasNote && !hasReschedules) {
    return <span>No note added.</span>;
  }

  return (
    <div style={styles.historyNoteWrap}>
      {hasNote && <span>{item.note}</span>}
      {hasReschedules && (
        <button
          type="button"
          style={styles.rescheduleTag}
          onClick={() => onOpenReschedules(item)}
          title="View reschedule history"
        >
          Rescheduled {item.rescheduleCount}x - click to view
        </button>
      )}
    </div>
  );
}

function RescheduleHistoryModal({ styles, row, onClose }) {
  return (
    <div style={styles.attachmentLightboxOverlay} onClick={onClose}>
      <div style={styles.rescheduleModal} onClick={(event) => event.stopPropagation()}>
        <button type="button" style={styles.attachmentCloseBtn} onClick={onClose}>
          x
        </button>
        <h3 style={styles.attachmentPreviewTitle}>Reschedule History</h3>
        <p style={styles.historyAttachmentMeta}>
          {row.tooth || 'N/A'} - {row.procedure || 'N/A'} - {row.date || 'N/A'}
        </p>
        <pre style={styles.rescheduleDetails}>
          {row.rescheduleDetails || 'No reschedule details recorded.'}
        </pre>
      </div>
    </div>
  );
}

function HistoryAttachmentButton({ styles, item, onOpenAttachments }) {
  const count = item.attachments?.length || 0;

  return (
    <button type="button" style={styles.historyAttachmentBtn} onClick={() => onOpenAttachments(item)}>
      Attachments
      <span style={styles.historyAttachmentCount}>{count}</span>
    </button>
  );
}

function HistoryAttachmentModal({ styles, row, onRequestClose, onPreviewAttachment }) {
  const attachments = row.attachments || [];

  return (
    <div style={styles.attachmentLightboxOverlay} onClick={onRequestClose}>
      <div style={{ ...styles.historyAttachmentModal, background: '#ffffff', border: '1px solid #f0c5d3', borderRadius: '16px', overflow: 'hidden', boxShadow: '0 16px 45px rgba(0, 0, 0, 0.16)' }} onClick={(event) => event.stopPropagation()}>
        <div style={{ ...styles.historyAttachmentHeader, padding: '22px 24px', borderBottom: '1px solid #edf0f2', background: 'linear-gradient(135deg, #fffdf7, #ffffff)' }}>
          <div>
            <h3 style={{ ...styles.attachmentPreviewTitle, margin: 0, fontSize: '19px', fontWeight: 700 }}>Treatment Attachments</h3>
            <p style={{ ...styles.historyAttachmentMeta, margin: '8px 0 0', fontSize: '13px', color: '#8a7b5e' }}>
              {row.tooth || 'N/A'} <span style={{ color: '#d5bd83' }}>•</span> {row.procedure || 'N/A'} <span style={{ color: '#d5bd83' }}>•</span> {row.status || 'Pending'}
            </p>
            <span style={{ display: 'inline-block', marginTop: '12px', padding: '5px 11px', borderRadius: '20px', background: '#fff0f4', color: '#800f3f', fontSize: '11px', fontWeight: 600 }}>
              {attachments.length} {attachments.length === 1 ? 'Attachment' : 'Attachments'}
            </span>
          </div>
          <button type="button" style={{ ...styles.attachmentCloseBtn, width: '34px', height: '34px', borderRadius: '50%', background: '#fff0f4', color: '#80662f', border: '1px solid #f0c5d3', fontSize: '20px', cursor: 'pointer' }} onClick={onRequestClose}>
            ×
          </button>
        </div>

        {attachments.length === 0 ? (
          <div style={{ padding: '48px 24px', textAlign: 'center', color: '#998c72' }}>
            <i className="fi fi-rr-folder-open" style={{ display: 'block', fontSize: '34px', marginBottom: '12px', color: '#c5ad75' }}></i>
            <strong style={{ display: 'block', fontSize: '14px', color: '#6f624b' }}>No attachments yet</strong>
            <span style={{ display: 'block', marginTop: '6px', fontSize: '12px' }}>Uploaded treatment files will appear here.</span>
          </div>
        ) : (
          <div style={{ ...styles.historyAttachmentList, padding: '18px 24px', display: 'flex', flexDirection: 'column', gap: '12px', maxHeight: '420px', overflowY: 'auto' }}>
            {attachments.map((attachment) => (
              <div key={attachment.id} style={{ ...styles.historyAttachmentItem, display: 'flex', alignItems: 'center', gap: '14px', padding: '12px', border: '1px solid #eee6d5', borderRadius: '12px', background: '#fffefa', transition: 'background 0.2s ease' }}>
                <div style={{ ...styles.historyAttachmentThumb, width: '58px', height: '58px', flexShrink: 0, borderRadius: '9px', overflow: 'hidden', background: '#fff0f4', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {isImageAttachment(attachment) ? (
                    <img src={attachmentUrl(attachment.file_url)} alt="" style={{ ...styles.attachmentThumbImg, width: '100%', height: '100%', objectFit: 'cover' }} />
                  ) : (
                    <i className="fi fi-rr-document" style={{ ...styles.attachmentFileIcon, color: '#800f3f', fontSize: '23px' }}></i>
                  )}
                </div>

                <div style={{ ...styles.historyAttachmentInfo, flex: 1, minWidth: 0 }}>
                  <strong style={{ ...styles.historyAttachmentName, display: 'block', fontSize: '13px', color: '#493b25', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {attachment.file_name || 'Attachment'}
                  </strong>
                  <span style={{ ...styles.historyAttachmentSubtext, display: 'block', marginTop: '6px', fontSize: '11px', color: '#9a8d76' }}>
                    {formatUploadDate(attachment.uploaded_at)} · {formatFileSize(attachment.file_size)}
                  </span>
                </div>

                <button type="button" style={{ ...styles.historyIconActionBtn, width: '36px', height: '36px', flexShrink: 0, borderRadius: '9px', border: '1px solid #f0c5d3', background: '#fff0f4', color: '#800f3f', cursor: 'pointer' }} title="View attachment" onClick={() => onPreviewAttachment(attachment)}>
                  <i className="fi fi-rr-eye"></i>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function formatUploadDate(value) {
  if (!value) return 'Unknown date';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function getCompletedVisitKey(item, fallbackDate) {
  const start = item.start_time ? new Date(item.start_time) : null;
  const startKey = start && !Number.isNaN(start.getTime())
    ? start.toISOString()
    : fallbackDate;
  return [
    startKey,
    item.service_id || item.service_name || '',
    item.dentist_id || item.dentist_name || '',
  ].join('|');
}

function collapseCompletedHistoryRows(rows) {
  const grouped = new Map();

  rows.forEach((row) => {
    const existing = grouped.get(row.historyKey);
    if (!existing) {
      grouped.set(row.historyKey, row);
      return;
    }

    grouped.set(row.historyKey, {
      ...existing,
      note: existing.note || row.note,
      rescheduleCount: Math.max(existing.rescheduleCount || 0, row.rescheduleCount || 0),
      rescheduleDetails: mergeUniqueLines(existing.rescheduleDetails, row.rescheduleDetails),
      attachments: mergeUniqueAttachments(existing.attachments, row.attachments),
    });
  });

  return Array.from(grouped.values());
}

function parseRescheduleNote(note) {
  const lines = String(note || '').split(/\r?\n/);
  const rescheduleLines = lines.filter((line) =>
    /^\s*(Original|Rescheduled|Reason)\s*:/i.test(line)
  );
  const cleanLines = lines.filter((line) =>
    !/^\s*(Original|Rescheduled|Reason)\s*:/i.test(line)
  );
  const count = rescheduleLines.filter((line) =>
    /^\s*Rescheduled\s*:/i.test(line)
  ).length;

  return {
    note: cleanLines.join('\n').trim(),
    count,
    details: rescheduleLines.join('\n').trim(),
  };
}

function mergeUniqueLines(...values) {
  return [...new Set(values.flatMap((value) =>
    String(value || '').split(/\r?\n/).filter(Boolean)
  ))].join('\n');
}

function mergeUniqueAttachments(first = [], second = []) {
  const seen = new Set();
  return [...first, ...second].filter((attachment) => {
    const key = attachment.id || attachment.file_url || attachment.file_name;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function formatFileSize(value) {
  const size = Number(value || 0);
  if (!size) return 'Unknown size';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function attachmentUrl(fileUrl) {
  if (!fileUrl) return '';
  if (/^https?:\/\//i.test(fileUrl)) return fileUrl;

  const baseUrl = String(api.defaults.baseURL || '').replace(/\/api\/?$/, '');
  return `${baseUrl}${fileUrl}`;
}

function isImageAttachment(attachment) {
  return String(attachment.mime_type || '').startsWith('image/');
}