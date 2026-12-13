import { useNavigate, useParams } from 'react-router-dom';
import { useEffect, useMemo, useState } from 'react';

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
  const [prescriptionRecords, setPrescriptionRecords] = useState([]);
  const [consentRecords, setConsentRecords] = useState([]);
  const [followUpRecords, setFollowUpRecords] = useState([]);
  const [showPrescriptionForm, setShowPrescriptionForm] = useState(false);
  const [showConsentForm, setShowConsentForm] = useState(false);
  const [showFollowUpForm, setShowFollowUpForm] = useState(false);
  const [feedbackModal, setFeedbackModal] = useState(null);
  const [prescriptionForm, setPrescriptionForm] = useState({ medicine: '', dosage: '', frequency: '', duration: '', instructions: '' });
  const [consentForm, setConsentForm] = useState({ procedure: '', consentDate: '', status: 'Pending', notes: '' });
  const [followUpForm, setFollowUpForm] = useState({ date: '', reason: '', notes: '', status: 'Scheduled' });
  const [editingPrescriptionId, setEditingPrescriptionId] = useState(null);
  const [editingFollowUpId, setEditingFollowUpId] = useState(null);
  const [prescriptionSearch, setPrescriptionSearch] = useState('');
  const [prescriptionStartDate, setPrescriptionStartDate] = useState('');
  const [prescriptionEndDate, setPrescriptionEndDate] = useState('');
  const [followUpSearch, setFollowUpSearch] = useState('');
  const [followUpStartDate, setFollowUpStartDate] = useState('');
  const [followUpEndDate, setFollowUpEndDate] = useState('');
  const [prescriptionCurrentPage, setPrescriptionCurrentPage] = useState(1);
  const [followUpCurrentPage, setFollowUpCurrentPage] = useState(1);
  const [prescriptionSortOrder, setPrescriptionSortOrder] = useState('recent');
  const [followUpSortOrder, setFollowUpSortOrder] = useState('recent');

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
    if (!patientId) return;

    const loadClinicalRecords = async () => {
      try {
        const [prescriptionsResponse, followUpsResponse] = await Promise.all([
          api.get(`/prescriptions/patient/${patientId}`),
          api.get(`/follow-ups/patient/${patientId}`),
        ]);

        setPrescriptionRecords((prescriptionsResponse.data?.data || []).map((item) => ({
          ...item,
          id: item.prescription_id,
          medicine: item.medicine_name,
          createdAt: item.prescribed_at,
        })));

        setFollowUpRecords((followUpsResponse.data?.data || []).map((item) => ({
          ...item,
          id: item.follow_up_id,
          date: item.follow_up_date,
          createdAt: item.created_at,
        })));
      } catch (error) {
        console.error('Load clinical records error:', error);
        setFeedbackModal({
          title: 'Unable to Load Records',
          message: error.response?.data?.message || 'Unable to load prescriptions and follow-up records.',
          type: 'error',
        });
      }
    };

    loadClinicalRecords();
  }, [patientId]);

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

  const handleSaveFollowUp = async () => {
    const { date, reason, notes } = followUpForm;

    if (!date || !reason.trim()) {
      setFeedbackModal({ title: 'Incomplete Information', message: 'Please complete all required follow-up fields.', type: 'warning' });
      return;
    }

    try {
      const payload = {
        patient_id: patientId,
        dentist_id: user?.id,
        follow_up_date: date,
        reason: reason.trim(),
        notes: notes.trim() || null,
      };

      const response = editingFollowUpId
        ? await api.put(`/follow-ups/${editingFollowUpId}`, { ...payload, status: followUpForm.status })
        : await api.post('/follow-ups', payload);

      const saved = response.data?.data || { ...payload, follow_up_id: editingFollowUpId, status: followUpForm.status || 'Scheduled' };
      const normalized = { ...saved, id: saved.follow_up_id || editingFollowUpId, date: saved.follow_up_date || date };

      setFollowUpRecords((records) => editingFollowUpId
        ? records.map((record) => record.id === editingFollowUpId ? { ...record, ...normalized } : record)
        : [normalized, ...records]);

      setFollowUpForm({ date: '', reason: '', notes: '', status: 'Scheduled' });
      setEditingFollowUpId(null);
      setShowFollowUpForm(false);
      setFeedbackModal({ title: editingFollowUpId ? 'Follow-up Updated' : 'Follow-up Saved', message: response.data?.message || 'The follow-up record was saved successfully.', type: 'success' });
    } catch (error) {
      console.error('Save follow-up error:', error);
      setFeedbackModal({ title: 'Unable to Save Follow-up', message: error.response?.data?.message || 'Something went wrong while saving the follow-up.', type: 'error' });
    }
  };

  const handleSavePrescription = async () => {
    const { medicine, dosage, frequency, duration, instructions } = prescriptionForm;

    if (!medicine.trim() || !dosage.trim() || !frequency.trim() || !duration.trim()) {
      setFeedbackModal({ title: 'Incomplete Information', message: 'Please complete all required prescription fields.', type: 'warning' });
      return;
    }

    try {
      const payload = {
        patient_id: patientId,
        dentist_id: user?.id,
        medicine_name: medicine.trim(),
        dosage: dosage.trim(),
        frequency: frequency.trim(),
        duration: duration.trim(),
        instructions: instructions.trim() || null,
      };

      const response = editingPrescriptionId
        ? await api.put(`/prescriptions/${editingPrescriptionId}`, payload)
        : await api.post('/prescriptions', payload);

      const saved = response.data?.data || { ...payload, prescription_id: editingPrescriptionId };
      const normalized = { ...saved, id: saved.prescription_id || editingPrescriptionId, medicine: saved.medicine_name || medicine };

      setPrescriptionRecords((records) => editingPrescriptionId
        ? records.map((record) => record.id === editingPrescriptionId ? { ...record, ...normalized } : record)
        : [normalized, ...records]);

      setPrescriptionForm({ medicine: '', dosage: '', frequency: '', duration: '', instructions: '' });
      setEditingPrescriptionId(null);
      setShowPrescriptionForm(false);
      setFeedbackModal({ title: editingPrescriptionId ? 'Prescription Updated' : 'Prescription Saved', message: response.data?.message || 'The prescription was saved successfully.', type: 'success' });
    } catch (error) {
      console.error('Save prescription error:', error);
      setFeedbackModal({ title: 'Unable to Save Prescription', message: error.response?.data?.message || 'Something went wrong while saving the prescription.', type: 'error' });
    }
  };

  const startEditPrescription = (record) => {
    setEditingPrescriptionId(record.id);
    setPrescriptionForm({
      medicine: record.medicine_name || record.medicine || '',
      dosage: record.dosage || '',
      frequency: record.frequency || '',
      duration: record.duration || '',
      instructions: record.instructions || '',
    });
    setShowPrescriptionForm(true);
  };

  const startEditFollowUp = (record) => {
    setEditingFollowUpId(record.id);
    setFollowUpForm({
      date: String(record.follow_up_date || record.date || '').slice(0, 10),
      reason: record.reason || '',
      notes: record.notes || '',
      status: record.status || 'Scheduled',
    });
    setShowFollowUpForm(true);
  };

  const filteredPrescriptionRecords = useMemo(() => {
    const search = prescriptionSearch.trim().toLowerCase();
    return prescriptionRecords.filter((record) => {
      const searchable = [record.medicine_name, record.medicine, record.dosage, record.frequency, record.duration, record.instructions].join(' ').toLowerCase();
      const date = String(record.prescribed_at || record.createdAt || '').slice(0, 10);
      return searchable.includes(search) && (!prescriptionStartDate || date >= prescriptionStartDate) && (!prescriptionEndDate || date <= prescriptionEndDate);
    });
  }, [prescriptionRecords, prescriptionSearch, prescriptionStartDate, prescriptionEndDate]);

  const sortedFilteredPrescriptionRecords = useMemo(() => {
    return [...filteredPrescriptionRecords].sort((a, b) => {
      const dateA = new Date(a.prescribed_at || a.createdAt || 0).getTime();
      const dateB = new Date(b.prescribed_at || b.createdAt || 0).getTime();
      return prescriptionSortOrder === 'recent' ? dateB - dateA : dateA - dateB;
    });
  }, [filteredPrescriptionRecords, prescriptionSortOrder]);

  const prescriptionTotalPages = Math.ceil(sortedFilteredPrescriptionRecords.length / rowsPerPage);
  const paginatedPrescriptionRecords = useMemo(() => {
    const start = (prescriptionCurrentPage - 1) * rowsPerPage;
    return sortedFilteredPrescriptionRecords.slice(start, start + rowsPerPage);
  }, [sortedFilteredPrescriptionRecords, prescriptionCurrentPage]);

  const filteredFollowUpRecords = useMemo(() => {
    const search = followUpSearch.trim().toLowerCase();
    return followUpRecords.filter((record) => {
      const searchable = [record.reason, record.notes, record.status].join(' ').toLowerCase();
      const date = String(record.follow_up_date || record.date || '').slice(0, 10);
      return searchable.includes(search) && (!followUpStartDate || date >= followUpStartDate) && (!followUpEndDate || date <= followUpEndDate);
    });
  }, [followUpRecords, followUpSearch, followUpStartDate, followUpEndDate]);

  const sortedFilteredFollowUpRecords = useMemo(() => {
    return [...filteredFollowUpRecords].sort((a, b) => {
      const dateA = new Date(a.follow_up_date || a.date || 0).getTime();
      const dateB = new Date(b.follow_up_date || b.date || 0).getTime();
      return followUpSortOrder === 'recent' ? dateB - dateA : dateA - dateB;
    });
  }, [filteredFollowUpRecords, followUpSortOrder]);

  const followUpTotalPages = Math.ceil(sortedFilteredFollowUpRecords.length / rowsPerPage);
  const paginatedFollowUpRecords = useMemo(() => {
    const start = (followUpCurrentPage - 1) * rowsPerPage;
    return sortedFilteredFollowUpRecords.slice(start, start + rowsPerPage);
  }, [sortedFilteredFollowUpRecords, followUpCurrentPage]);

  useEffect(() => {
    setPrescriptionCurrentPage(1);
  }, [prescriptionSearch, prescriptionStartDate, prescriptionEndDate, prescriptionSortOrder]);

  useEffect(() => {
    setFollowUpCurrentPage(1);
  }, [followUpSearch, followUpStartDate, followUpEndDate, followUpSortOrder]);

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
        <button type="button" onClick={() => setActiveSection('dentalChart')} style={{ ...styles.menuItem, ...(activeSection === 'dentalChart' ? styles.menuItemActive : {}) }}>
          <i className="fi fi-rr-tooth" style={styles.menuItemIcon}></i><span style={styles.menuItemText}>Dental Chart</span>
        </button>
        <button type="button" onClick={() => setActiveSection('followups')} style={{ ...styles.menuItem, ...(activeSection === 'followups' ? styles.menuItemActive : {}) }}>
          <i className="fi fi-rr-calendar-check" style={styles.menuItemIcon}></i><span style={styles.menuItemText}>Follow-up Records</span>
        </button>
        <button type="button" onClick={() => setActiveSection('prescriptions')} style={{ ...styles.menuItem, ...(activeSection === 'prescriptions' ? styles.menuItemActive : {}) }}>
          <i className="fi fi-rr-prescription" style={styles.menuItemIcon}></i><span style={styles.menuItemText}>Prescriptions</span>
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

        {activeSection === 'dentalChart' && (
          <section>
            <SectionBanner styles={styles} title="Dental Chart" text="Upload and save tooth photos from each treatment visit. Compare the before and after images and review previous uploads." />

            <div style={{ ...styles.infoCard, marginBottom: 20, padding: 22, borderRadius: 14, border: '1px solid #f0c5d3', boxShadow: '0 2px 10px rgba(59, 21, 37, 0.04)' }}>
              <h3 style={{ ...styles.infoCardTitle, marginBottom: 6 }}>Add Tooth Photo Comparison</h3>
              <p style={{ ...styles.infoLabel, marginBottom: 20 }}>Choose the before and after photos, then add the treatment details and notes.</p>

              <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(2, minmax(0, 1fr))', gap: 16 }}>
                {[{ label: 'Before Treatment', value: beforeToothImage, setter: setBeforeToothImage }, { label: 'After Treatment', value: afterToothImage, setter: setAfterToothImage }].map((item) => (
                  <label key={item.label} style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 16, border: '1px dashed #e5b8c8', borderRadius: 12, background: '#fffafb', color: '#3b1525', fontWeight: 600, fontSize: 13 }}>
                    <span>{item.label}</span>
                    <input type="file" accept="image/*" onChange={(event) => { const file = event.target.files?.[0]; if (file) item.setter({ url: URL.createObjectURL(file), name: file.name, file }); }} style={{ width: '100%', maxWidth: '100%' }} />
                    {item.value && <span style={{ color: '#916777', fontSize: 12, overflowWrap: 'anywhere' }}>Selected: {item.value.name}</span>}
                  </label>
                ))}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(2, minmax(0, 1fr))', gap: 14, marginTop: 18 }}>
                <label style={formLabelStyle}>Tooth Number<input value={photoToothNumber} onChange={(event) => setPhotoToothNumber(event.target.value)} placeholder="e.g. 16" style={formInputStyle} /></label>
                <label style={formLabelStyle}>Procedure / Treatment<input value={photoProcedure} onChange={(event) => setPhotoProcedure(event.target.value)} placeholder="e.g. Dental filling" style={formInputStyle} /></label>
              </div>

              <label style={{ ...formLabelStyle, display: 'block', marginTop: 16 }}>Notes<textarea value={photoNotes} onChange={(event) => setPhotoNotes(event.target.value)} placeholder="Add observations, tooth condition, or treatment details..." rows={3} style={{ ...formInputStyle, resize: 'vertical' }} /></label>

              <button type="button" disabled={!beforeToothImage || !afterToothImage} onClick={() => { setDentalPhotoRecords((records) => [{ id: Date.now(), before: beforeToothImage, after: afterToothImage, uploadedAt: new Date().toISOString(), toothNumber: photoToothNumber, procedure: photoProcedure, notes: photoNotes }, ...records]); setBeforeToothImage(null); setAfterToothImage(null); setPhotoToothNumber(''); setPhotoProcedure(''); setPhotoNotes(''); setComparisonPosition(50); }} style={{ ...primaryActionStyle, marginTop: 18, opacity: !beforeToothImage || !afterToothImage ? 0.5 : 1, cursor: !beforeToothImage || !afterToothImage ? 'not-allowed' : 'pointer' }}>Save Photo Comparison</button>
            </div>

            {dentalPhotoRecords.map((record) => (
              <div key={record.id} style={{ ...styles.infoCard, marginBottom: 16, padding: 20, minWidth: 0, borderRadius: 14, border: '1px solid #f0c5d3', boxShadow: '0 2px 10px rgba(59, 21, 37, 0.04)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
                  <h3 style={{ ...styles.infoCardTitle, margin: 0 }}>Tooth {record.toothNumber || 'Not specified'} {record.procedure ? `• ${record.procedure}` : ''}</h3>
                  <span style={{ ...styles.infoLabel, fontSize: 12 }}>Uploaded: {formatDateTime(record.uploadedAt)}</span>
                </div>
                <PhotoComparison before={record.before} after={record.after} />
                {record.notes && <p style={{ ...styles.infoLabel, marginTop: 14, whiteSpace: 'pre-wrap', lineHeight: 1.6 }}><strong>Notes:</strong> {record.notes}</p>}
              </div>
            ))}

            {dentalPhotoRecords.length === 0 && <div style={{ ...styles.emptyBox, padding: 30, borderRadius: 12, textAlign: 'center' }}>No saved tooth photo comparisons yet. Upload both photos and select Save Photo Comparison.</div>}
          </section>
        )}

        {activeSection === 'prescriptions' && (
          <section>
            <SectionBanner styles={styles} title="Prescriptions" text="Add, review, and update medicines prescribed by the dentist for this patient." />

            <button type="button" onClick={() => { setEditingPrescriptionId(null); setPrescriptionForm({ medicine: '', dosage: '', frequency: '', duration: '', instructions: '' }); setShowPrescriptionForm((value) => !value); }} style={primaryActionStyle}>+ Add Prescription</button>

            {showPrescriptionForm && (
              <div style={{ ...styles.infoCard, marginTop: 16, marginBottom: 20, padding: 22, borderRadius: 14, border: '1px solid #edf0f3', boxShadow: '0 2px 10px rgba(30, 41, 59, 0.03)' }}>
                <h3 style={{ ...styles.infoCardTitle, marginBottom: 18 }}>{editingPrescriptionId ? 'Edit Prescription' : 'New Prescription'}</h3>
                <div style={formGridStyle}>
                  <label style={formLabelStyle}>Medicine Name<input value={prescriptionForm.medicine} onChange={(e) => setPrescriptionForm({ ...prescriptionForm, medicine: e.target.value })} placeholder="Enter medicine name" style={formInputStyle} /></label>
                  <label style={formLabelStyle}>Dosage<input value={prescriptionForm.dosage} onChange={(e) => setPrescriptionForm({ ...prescriptionForm, dosage: e.target.value })} placeholder="e.g. 500 mg" style={formInputStyle} /></label>
                  <label style={formLabelStyle}>Frequency<input value={prescriptionForm.frequency} onChange={(e) => setPrescriptionForm({ ...prescriptionForm, frequency: e.target.value })} placeholder="e.g. 3 times daily" style={formInputStyle} /></label>
                  <label style={formLabelStyle}>Duration<input value={prescriptionForm.duration} onChange={(e) => setPrescriptionForm({ ...prescriptionForm, duration: e.target.value })} placeholder="e.g. 5 days" style={formInputStyle} /></label>
                </div>
                <label style={{ ...formLabelStyle, display: 'block', marginTop: 16 }}>Instructions<textarea value={prescriptionForm.instructions} onChange={(e) => setPrescriptionForm({ ...prescriptionForm, instructions: e.target.value })} placeholder="Optional instructions for the patient" rows={3} style={{ ...formInputStyle, resize: 'vertical' }} /></label>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 18 }}>
                  <button type="button" onClick={handleSavePrescription} style={primaryActionStyle}>{editingPrescriptionId ? 'Update Prescription' : 'Save Prescription'}</button>
                  <button type="button" onClick={() => { setShowPrescriptionForm(false); setEditingPrescriptionId(null); }} style={secondaryActionStyle}>Cancel</button>
                </div>
              </div>
            )}

            <div style={clinicalFiltersStyle}>
              <div style={clinicalSearchWrapStyle}>
                <i className="fi fi-rr-search" style={clinicalSearchIconStyle}></i>
                <input type="search" placeholder="Search prescriptions..." value={prescriptionSearch} onChange={(e) => setPrescriptionSearch(e.target.value)} style={clinicalSearchInputStyle} />
              </div>
              <div style={clinicalFilterControlsStyle}>
                <label style={clinicalFilterLabelStyle}>From<input type="date" value={prescriptionStartDate} max={prescriptionEndDate || undefined} onChange={(e) => setPrescriptionStartDate(e.target.value)} style={clinicalFilterInputStyle} /></label>
                <label style={clinicalFilterLabelStyle}>To<input type="date" value={prescriptionEndDate} min={prescriptionStartDate || undefined} onChange={(e) => setPrescriptionEndDate(e.target.value)} style={clinicalFilterInputStyle} /></label>
                <label style={clinicalFilterLabelStyle}>Sort By<select value={prescriptionSortOrder} onChange={(e) => setPrescriptionSortOrder(e.target.value)} style={clinicalFilterInputStyle}><option value="recent">Most Recent</option><option value="oldest">Oldest First</option></select></label>
              </div>
            </div>

            <ClinicalRecordsTable
              columns={['Date', 'Medicine', 'Dosage', 'Frequency', 'Duration', 'Instructions']}
              rows={paginatedPrescriptionRecords.map((record) => ({
                id: record.prescription_id || record.id,
                date: formatDateOnly(record.prescribed_at || record.createdAt),
                medicine: record.medicine_name || record.medicine || 'N/A',
                dosage: record.dosage || 'N/A',
                frequency: record.frequency || 'N/A',
                duration: record.duration || 'N/A',
                instructions: record.instructions || 'N/A'
              }))}
              onEdit={(row) => startEditPrescription(prescriptionRecords.find((record) => (record.prescription_id || record.id) === row.id))}
              emptyText="No prescriptions found."
              currentPage={prescriptionCurrentPage}
              totalPages={prescriptionTotalPages}
              onPageChange={setPrescriptionCurrentPage}
              totalRows={filteredPrescriptionRecords.length}
            />
          </section>
        )}

        {activeSection === 'followups' && (
          <section>
            <SectionBanner styles={styles} title="Follow-up Records" text="Record recommended visits and update the patient's follow-up status." />

            <button type="button" onClick={() => { setEditingFollowUpId(null); setFollowUpForm({ date: '', reason: '', notes: '', status: 'Scheduled' }); setShowFollowUpForm((value) => !value); }} style={primaryActionStyle}>+ Add Follow-up</button>

            {showFollowUpForm && (
              <div style={{ ...styles.infoCard, marginTop: 16, marginBottom: 20, padding: 22, borderRadius: 14, border: '1px solid #f0c5d3', boxShadow: '0 2px 10px rgba(59, 21, 37, 0.04)' }}>
                <h3 style={{ ...styles.infoCardTitle, marginBottom: 18 }}>{editingFollowUpId ? 'Edit Follow-up Record' : 'New Follow-up Record'}</h3>
                <div style={formGridStyle}>
                  <label style={formLabelStyle}>Follow-up Date<input type="date" value={followUpForm.date} onChange={(e) => setFollowUpForm({ ...followUpForm, date: e.target.value })} style={formInputStyle} /></label>
                  <label style={formLabelStyle}>Reason<input value={followUpForm.reason} onChange={(e) => setFollowUpForm({ ...followUpForm, reason: e.target.value })} placeholder="e.g. Post-treatment checkup" style={formInputStyle} /></label>
                  {editingFollowUpId && <label style={formLabelStyle}>Status<select value={followUpForm.status} onChange={(e) => setFollowUpForm({ ...followUpForm, status: e.target.value })} style={formInputStyle}><option value="Scheduled">Scheduled</option><option value="Completed">Completed</option><option value="Missed">Missed</option><option value="Rescheduled">Rescheduled</option></select></label>}
                </div>
                <label style={{ ...formLabelStyle, display: 'block', marginTop: 16 }}>Notes<textarea value={followUpForm.notes} onChange={(e) => setFollowUpForm({ ...followUpForm, notes: e.target.value })} placeholder="Add follow-up notes (optional)" rows={3} style={{ ...formInputStyle, resize: 'vertical' }} /></label>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 18 }}>
                  <button type="button" onClick={handleSaveFollowUp} style={primaryActionStyle}>{editingFollowUpId ? 'Update Follow-up' : 'Save Follow-up'}</button>
                  <button type="button" onClick={() => { setShowFollowUpForm(false); setEditingFollowUpId(null); }} style={secondaryActionStyle}>Cancel</button>
                </div>
              </div>
            )}

            <div style={clinicalFiltersStyle}>
              <div style={clinicalSearchWrapStyle}>
                <i className="fi fi-rr-search" style={clinicalSearchIconStyle}></i>
                <input type="search" placeholder="Search follow-ups..." value={followUpSearch} onChange={(e) => setFollowUpSearch(e.target.value)} style={clinicalSearchInputStyle} />
              </div>
              <div style={clinicalFilterControlsStyle}>
                <label style={clinicalFilterLabelStyle}>From<input type="date" value={followUpStartDate} max={followUpEndDate || undefined} onChange={(e) => setFollowUpStartDate(e.target.value)} style={clinicalFilterInputStyle} /></label>
                <label style={clinicalFilterLabelStyle}>To<input type="date" value={followUpEndDate} min={followUpStartDate || undefined} onChange={(e) => setFollowUpEndDate(e.target.value)} style={clinicalFilterInputStyle} /></label>
                <label style={clinicalFilterLabelStyle}>Sort By<select value={followUpSortOrder} onChange={(e) => setFollowUpSortOrder(e.target.value)} style={clinicalFilterInputStyle}><option value="recent">Most Recent</option><option value="oldest">Oldest First</option></select></label>
              </div>
            </div>

            <ClinicalRecordsTable columns={['Follow-up Date', 'Reason', 'Status', 'Notes']} rows={paginatedFollowUpRecords.map((record) => ({ id: record.follow_up_id || record.id, date: formatDateOnly(record.follow_up_date || record.date), reason: record.reason, status: record.status || 'Scheduled', notes: record.notes || 'N/A' }))} onEdit={(row) => startEditFollowUp(followUpRecords.find((record) => (record.follow_up_id || record.id) === row.id))} emptyText="No follow-up records found." currentPage={followUpCurrentPage} totalPages={followUpTotalPages} onPageChange={setFollowUpCurrentPage} totalRows={filteredFollowUpRecords.length} />
          </section>
        )}

        {activeSection === 'plan' && (
          <section>
            <SectionBanner styles={styles} title="Treatment Plan" text="Review the procedures recommended for the patient and their treatment progress." />

            <TreatmentPlan patientId={patientId} isMobile={isMobile} />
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

function ClinicalRecordsTable({ columns, rows, onEdit, emptyText, currentPage, totalPages, onPageChange, totalRows }) {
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

    const serviceName = String(item.service_name || '').toLowerCase().trim();
    let matchingPlans = plans.filter((plan) => {
      const plannedTreatment = String(plan.planned_treatment || '').toLowerCase().trim();
      if (!plannedTreatment || !serviceName) return false;
      return (
        plannedTreatment === serviceName ||
        plannedTreatment.includes(serviceName) ||
        serviceName.includes(plannedTreatment)
      );
    });

    if (matchingPlans.length === 0 && plans.length === 1) {
      matchingPlans = plans;
    }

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