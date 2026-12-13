import { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { getAppointmentMeta } from '../api/appointments';
import {
  createTreatmentCourse,
  getTreatmentCourses,
  updateTreatmentCourse,
  updateTreatmentCourseInstallment,
} from '../api/treatmentCourses';

const GOLD = '#A87300';
const BORDER = '#E6E8EC';
const PAYMENT_METHODS = ['cash', 'ewallet', 'bank_transfer', 'card'];

const inputStyle = {
  width: '100%',
  minHeight: 40,
  padding: '8px 10px',
  border: `1px solid ${BORDER}`,
  borderRadius: 6,
  background: '#fff',
  color: '#20242a',
  font: 'inherit',
  boxSizing: 'border-box',
};

function dateLabel(value) {
  if (!value) return 'Not set';
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime()) ? 'Not set' : date.toLocaleDateString();
}

function pesos(value) {
  const amount = Number(value);
  return Number.isFinite(amount)
    ? `PHP ${amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : 'PHP 0.00';
}

function isValidDate(value, optional = false) {
  if (optional && !value) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validateCourseForm(form, includePayments) {
  if (!form.treatment_name.trim()) return 'Enter a treatment name.';
  if (form.treatment_name.trim().length > 150) return 'Treatment name must be 150 characters or fewer.';

  const intervalCount = Number(form.followup_interval_count);
  if (!Number.isInteger(intervalCount) || intervalCount < 1 || intervalCount > 365) {
    return 'Checkup interval must be a whole number from 1 to 365.';
  }
  if (!['day', 'week', 'month'].includes(form.followup_interval_unit)) {
    return 'Choose a valid checkup interval unit.';
  }
  if (!isValidDate(form.next_checkup_due, true)) return 'Enter a valid next checkup date.';
  if (!includePayments) return '';

  const maxAmount = 99999999.99;
  const totalProvided = form.total_amount !== '';
  const total = totalProvided ? Number(form.total_amount) : null;
  const downPayment = Number(form.down_payment || 0);
  const installment = Number(form.installment_amount);
  const count = Number(form.installment_count);

  if (totalProvided && (!Number.isFinite(total) || total < 0 || total > maxAmount)) {
    return 'Enter a valid treatment total.';
  }
  if (!Number.isFinite(downPayment) || downPayment < 0 || downPayment > maxAmount) {
    return 'Down payment must be between PHP 0 and PHP 99,999,999.99.';
  }
  if (!Number.isFinite(installment) || installment <= 0 || installment > maxAmount) {
    return 'Installment amount must be greater than PHP 0 and no more than PHP 99,999,999.99.';
  }
  if (!Number.isInteger(count) || count < 1 || count > 60) {
    return 'Number of installments must be a whole number from 1 to 60.';
  }
  if (!['daily', 'weekly', 'biweekly', 'monthly'].includes(form.payment_frequency)) {
    return 'Choose a valid payment frequency.';
  }
  if (!isValidDate(form.first_payment_due)) return 'Choose a valid first payment due date.';
  if (totalProvided && total <= downPayment) return 'Treatment total must be greater than the down payment.';

  if (totalProvided) {
    const remainingCents = Math.round((total - downPayment) * 100);
    const scheduledBeforeFinal = Math.round(installment * 100) * (count - 1);
    if (scheduledBeforeFinal >= remainingCents) {
      return 'Installment amount and count exceed the remaining treatment balance.';
    }
  }

  return '';
}

export default function TreatmentCourseManager({ patientId }) {
  const { user } = useAuth();
  const [courses, setCourses] = useState([]);
  const [services, setServices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [servicesLoading, setServicesLoading] = useState(true);
  const [servicesError, setServicesError] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [includePayments, setIncludePayments] = useState(false);
  const [paymentMethods, setPaymentMethods] = useState({});
  const [form, setForm] = useState({
    treatment_name: '',
    followup_interval_count: '1',
    followup_interval_unit: 'month',
    next_checkup_due: '',
    total_amount: '',
    down_payment: '0',
    installment_amount: '',
    payment_frequency: 'monthly',
    installment_count: '12',
    first_payment_due: '',
    notes: '',
  });
  const canManage = ['admin', 'dentist', 'receptionist'].includes(user?.role);

  async function load() {
    if (!patientId) return;
    setCourses(await getTreatmentCourses(patientId));
  }

  useEffect(() => {
    let active = true;
    getTreatmentCourses(patientId)
      .then((data) => { if (active) setCourses(data); })
      .catch((err) => {
        if (active) setError(err.response?.data?.message || 'Could not load treatment courses.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [patientId]);

  useEffect(() => {
    let active = true;
    getAppointmentMeta()
      .then((meta) => {
        if (active) setServices(Array.isArray(meta.services) ? meta.services : []);
      })
      .catch((err) => {
        if (active) {
          setServicesError(err.response?.data?.message || 'Could not load procedures.');
        }
      })
      .finally(() => { if (active) setServicesLoading(false); });
    return () => { active = false; };
  }, []);

  function setValue(key, value) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function handleCreate(event) {
    event.preventDefault();
    setError('');
    setMessage('');
    const validationMessage = validateCourseForm(form, includePayments);
    if (validationMessage) {
      setError(validationMessage);
      return;
    }
    setSaving(true);
    try {
      const payload = {
        patient_id: patientId,
        treatment_name: form.treatment_name.trim(),
        followup_interval_count: Number(form.followup_interval_count),
        followup_interval_unit: form.followup_interval_unit,
        next_checkup_due: form.next_checkup_due || null,
        notes: form.notes.trim(),
      };
      if (includePayments) {
        Object.assign(payload, {
          total_amount: form.total_amount || null,
          down_payment: form.down_payment || 0,
          installment_amount: form.installment_amount,
          payment_frequency: form.payment_frequency,
          installment_count: Number(form.installment_count),
          first_payment_due: form.first_payment_due,
        });
      }
      await createTreatmentCourse(payload);
      setForm((current) => ({ ...current, treatment_name: '', notes: '' }));
      setMessage('Treatment course created.');
      await load();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not create treatment course.');
    } finally {
      setSaving(false);
    }
  }

  async function saveCourse(course, patch) {
    setError('');
    try {
      await updateTreatmentCourse(course.id, patch);
      setMessage('Treatment course updated.');
      await load();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not update treatment course.');
    }
  }

  async function setInstallmentStatus(course, installment, status) {
    const paymentMethod = paymentMethods[installment.id] || 'cash';
    setError('');
    try {
      await updateTreatmentCourseInstallment(course.id, installment.id, {
        status,
        ...(status === 'paid' ? { payment_method: paymentMethod } : {}),
      });
      setMessage(status === 'paid' ? 'Installment marked paid.' : 'Installment updated.');
      await load();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not update installment.');
    }
  }

  const sectionStyle = { background: '#fff', border: `1px solid ${BORDER}`, borderRadius: 8, padding: 18, marginTop: 16 };
  const labelStyle = { display: 'grid', gap: 5, color: '#374151', fontSize: 13, fontWeight: 650 };
  const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 };
  const buttonStyle = { border: 0, borderRadius: 6, padding: '9px 14px', color: '#fff', background: GOLD, fontWeight: 700, cursor: 'pointer' };

  return (
    <section style={{ marginBottom: 22 }}>
      <header style={{ ...sectionStyle, marginTop: 0, marginBottom: 12 }}>
        <h3 style={{ margin: 0, color: '#20242a', fontSize: 18 }}>Ongoing Treatment</h3>
        <p style={{ margin: '5px 0 0', color: '#68707d', fontSize: 13 }}>
          Track ongoing care, checkup targets, and installments. Checkup targets do not book appointments.
        </p>
      </header>

      {error ? <p role="alert" style={{ color: '#a21d2b' }}>{error}</p> : null}
      {message ? <p role="status" style={{ color: '#167144' }}>{message}</p> : null}

      {canManage ? (
        <form onSubmit={handleCreate} style={sectionStyle}>
          <h4 style={{ margin: '0 0 14px', color: '#20242a' }}>Add treatment course</h4>
          <div style={gridStyle}>
            <label style={labelStyle}>Treatment
              <select required style={inputStyle} value={form.treatment_name} onChange={(e) => setValue('treatment_name', e.target.value)} disabled={servicesLoading || services.length === 0}>
                <option value="" disabled>
                  {servicesLoading ? 'Loading procedures...' : services.length ? 'Select a procedure' : 'No procedures available'}
                </option>
                {services.map((service) => (
                  <option key={service.id} value={service.name}>{service.name}</option>
                ))}
              </select>
              {servicesError ? <span role="alert" style={{ color: '#a21d2b', fontWeight: 500 }}>{servicesError}</span> : null}
            </label>
            <label style={labelStyle}>Checkup every
              <div style={{ display: 'flex', gap: 8 }}>
                <input required type="number" min="1" max="365" style={{ ...inputStyle, width: 82 }} value={form.followup_interval_count} onChange={(e) => setValue('followup_interval_count', e.target.value)} />
                <select style={inputStyle} value={form.followup_interval_unit} onChange={(e) => setValue('followup_interval_unit', e.target.value)}>
                  <option value="day">days</option><option value="week">weeks</option><option value="month">months</option>
                </select>
              </div>
            </label>
            <label style={labelStyle}>Next checkup target
              <input type="date" style={inputStyle} value={form.next_checkup_due} onChange={(e) => setValue('next_checkup_due', e.target.value)} />
            </label>
            <label style={labelStyle}>Notes
              <input style={inputStyle} maxLength={4000} value={form.notes} onChange={(e) => setValue('notes', e.target.value)} placeholder="Optional" />
            </label>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '16px 0', color: '#374151', fontSize: 13 }}>
            <input type="checkbox" checked={includePayments} onChange={(e) => setIncludePayments(e.target.checked)} />
            Add an installment schedule
          </label>
          {includePayments ? (
            <div style={gridStyle}>
              <label style={labelStyle}>Treatment total (PHP, optional)
                <input type="number" min="0" step="0.01" style={inputStyle} value={form.total_amount} onChange={(e) => setValue('total_amount', e.target.value)} />
              </label>
              <label style={labelStyle}>Down payment (PHP)
                <input type="number" min="0" step="0.01" style={inputStyle} value={form.down_payment} onChange={(e) => setValue('down_payment', e.target.value)} />
              </label>
              <label style={labelStyle}>Installment amount (PHP)
                <input required type="number" min="0.01" step="0.01" style={inputStyle} value={form.installment_amount} onChange={(e) => setValue('installment_amount', e.target.value)} />
              </label>
              <label style={labelStyle}>Frequency
                <select style={inputStyle} value={form.payment_frequency} onChange={(e) => setValue('payment_frequency', e.target.value)}>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option><option value="biweekly">Every two weeks</option><option value="monthly">Monthly</option>
                </select>
              </label>
              <label style={labelStyle}>Number of installments
                <input required type="number" min="1" max="60" style={inputStyle} value={form.installment_count} onChange={(e) => setValue('installment_count', e.target.value)} />
              </label>
              <label style={labelStyle}>First due date
                <input required type="date" style={inputStyle} value={form.first_payment_due} onChange={(e) => setValue('first_payment_due', e.target.value)} />
              </label>
            </div>
          ) : null}
          <button type="submit" disabled={saving} style={{ ...buttonStyle, marginTop: 16, opacity: saving ? 0.65 : 1 }}>
            {saving ? 'Saving...' : 'Create course'}
          </button>
        </form>
      ) : null}

      {loading ? <p style={{ color: '#68707d' }}>Loading courses...</p> : null}
      {!loading && courses.length === 0 ? <p style={{ ...sectionStyle, color: '#68707d' }}>No ongoing treatment courses recorded.</p> : null}

      {courses.map((course) => (
        <article key={course.id} style={{ ...sectionStyle, borderLeft: `4px solid ${course.status === 'active' ? '#21845a' : '#c69a28'}` }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <div>
              <h4 style={{ margin: 0, color: '#20242a', fontSize: 16 }}>{course.treatment_name}</h4>
              <p style={{ margin: '5px 0', color: '#68707d', fontSize: 13 }}>
                Checkup every {course.followup_interval_count} {course.followup_interval_unit}{course.followup_interval_count === 1 ? '' : 's'} · Next target: {dateLabel(course.next_checkup_due)}
              </p>
              {course.dentist_name ? <p style={{ margin: 0, color: '#68707d', fontSize: 13 }}>Dentist: {course.dentist_name}</p> : null}
              {course.total_amount != null ? <p style={{ margin: '4px 0 0', color: '#68707d', fontSize: 13 }}>Agreed total: {pesos(course.total_amount)} · Down payment: {pesos(course.down_payment)}</p> : null}
            </div>
            {canManage ? (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input aria-label="Next checkup target" title="Next checkup target" type="date" style={{ ...inputStyle, width: 155 }} value={course.next_checkup_due ? String(course.next_checkup_due).slice(0, 10) : ''} onChange={(e) => saveCourse(course, { next_checkup_due: e.target.value || null })} />
                <select aria-label="Course status" style={{ ...inputStyle, width: 130 }} value={course.status} onChange={(e) => saveCourse(course, { status: e.target.value })}>
                  <option value="active">Active</option><option value="paused">Paused</option><option value="completed">Completed</option>
                </select>
              </div>
            ) : <span style={{ color: GOLD, fontWeight: 700, textTransform: 'capitalize' }}>{course.status}</span>}
          </div>
          {course.notes ? <p style={{ margin: '12px 0 0', color: '#374151', fontSize: 13 }}>{course.notes}</p> : null}
          {course.installments?.length ? (
            <div style={{ marginTop: 15, borderTop: `1px solid ${BORDER}`, paddingTop: 12 }}>
              <h5 style={{ margin: '0 0 8px', color: '#374151' }}>Installment schedule</h5>
              <div style={{ display: 'grid', gap: 8 }}>
                {course.installments.map((installment) => (
                  <div key={installment.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', padding: '9px 0', borderBottom: `1px solid ${BORDER}` }}>
                    <span style={{ color: '#374151', fontSize: 13 }}>
                      #{installment.installment_number} · {dateLabel(installment.due_date)} · {pesos(installment.amount)} · <strong style={{ textTransform: 'capitalize' }}>{installment.status}</strong>
                    </span>
                    {canManage && installment.status !== 'paid' ? (
                      <span style={{ display: 'flex', gap: 7 }}>
                        <select aria-label={`Payment method for installment ${installment.installment_number}`} style={{ ...inputStyle, width: 135 }} value={paymentMethods[installment.id] || 'cash'} onChange={(e) => setPaymentMethods((prev) => ({ ...prev, [installment.id]: e.target.value }))}>
                          {PAYMENT_METHODS.map((method) => <option key={method} value={method}>{method.replace('_', ' ')}</option>)}
                        </select>
                        <button type="button" style={buttonStyle} onClick={() => setInstallmentStatus(course, installment, 'paid')}>Mark paid</button>
                      </span>
                    ) : null}
                    {canManage && installment.status === 'paid' ? (
                      <button type="button" style={{ ...buttonStyle, background: '#68707d' }} onClick={() => setInstallmentStatus(course, installment, 'pending')}>Undo payment status</button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : <p style={{ margin: '12px 0 0', color: '#68707d', fontSize: 13 }}>No installment schedule.</p>}
        </article>
      ))}
    </section>
  );
}
