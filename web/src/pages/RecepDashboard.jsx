import { Link } from 'react-router-dom';
import { useEffect, useMemo, useRef, useState } from 'react';

import { listAppointments } from '../api/appointments';
import { listEquipment, listMedicines, listSupplies } from '../api/inventory';
import { fetchRecepDashboard } from '../api/recepDashboard';
import LazyChart from '../components/LazyChart';
import MessageUnreadBadge from '../components/MessageUnreadBadge';
import NotificationUnreadBadge from '../components/NotificationUnreadBadge';
import StaffHeaderAvatar from '../components/StaffHeaderAvatar';
import { useAuth } from '../auth/AuthContext';
import createRecepDashboardStyles from '../styles/RecepDashboard';
import { CalendarDays } from 'lucide-react';

import clinicLogo from '../assets/clinicLogo/clinic-logo.png';

export default function RecepDashboard() {
  const { user } = useAuth();

  const [showLogoutModal, setShowLogoutModal] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const profileMenuRef = useRef(null);

  const [todayAppointments, setTodayAppointments] = useState([]);
  const [allAppointments, setAllAppointments] = useState([]);
  const [appointmentLoading, setAppointmentLoading] = useState(true);
  const [appointmentError, setAppointmentError] = useState('');

  const [stockSummary, setStockSummary] = useState({
    totalProduct: 0,
    inStock: 0,
    lowStock: 0,
    outStock: 0,
  });

  const [stockItems, setStockItems] = useState([]);

  const today = new Date();
  const firstDashboardYear = 2026;
  const currentYear = today.getFullYear();

  const [visitMonth, setVisitMonth] = useState(today.getMonth());
  const [visitYear, setVisitYear] = useState(currentYear);

  const [screenWidth, setScreenWidth] = useState(
    typeof window !== 'undefined' ? window.innerWidth : 1200
  );

  const isMobile = screenWidth <= 850;
  const isVerySmall = screenWidth <= 560;
  const isSmallScreen = screenWidth <= 1200;
  const isStackedHero = screenWidth <= 1000;

  const styles = createRecepDashboardStyles({
    isMobile,
    isVerySmall,
    isSmallScreen,
    isStackedHero,
  });

  const [dashboardStats, setDashboardStats] = useState({
    totalPatients: 0,
    totalAppointments: 0,
    rescheduledAppointments: 0,
    pendingAppointments: 0,
    activeDentists: 0,
    cancelledAppointments: 0,
  });

  const [patientVisits, setPatientVisits] = useState({
    newPatients: [],
    returningPatients: [],
  });

  const scopedBranchId = Number(user?.home_branch_id || user?.branches?.[0] || 0) || undefined;

  const totalStock = stockSummary.inStock + stockSummary.lowStock + stockSummary.outStock;

  const inStockPercent = totalStock > 0 ? (stockSummary.inStock / totalStock) * 100 : 0;

  const lowStockPercent =  totalStock > 0 ? (stockSummary.lowStock / totalStock) * 100 : 0;

  const outStockPercent = totalStock > 0 ? (stockSummary.outStock / totalStock) * 100 : 0;

  const receptionistName = user?.name || user?.email || 'Receptionist';

  const dashboardYears = useMemo(() => {const lastYear = Math.max(firstDashboardYear, currentYear + 4);

    return Array.from(
      { length: lastYear - firstDashboardYear + 1 },
      (_, index) => firstDashboardYear + index
    );
  }, [currentYear]);

  function getWeekLabels(month, year) {
    const totalDays = new Date(year, month + 1, 0).getDate();
    const labels = [];

    let week = 1;
    let start = 1;

    while (start <= totalDays) {
      const end = Math.min(start + 6, totalDays);
      labels.push(`Week ${week} (${start}-${end})`);
      start += 7;
      week += 1;
    }

    return labels;
  }

  const visitLabels = useMemo(() => {
    return getWeekLabels(Number(visitMonth), Number(visitYear));
  }, [visitMonth, visitYear]);

  const visitChartData = useMemo(() => {
    return {
      labels: visitLabels,
      datasets: [
        {
          label: 'New Patients',
          data: visitLabels.map((_, index) =>
            Number(patientVisits.newPatients?.[index] || 0)
          ),
          backgroundColor: '#2563eb',
          borderRadius: 6,
        },
        {
          label: 'Returning Patients',
          data: visitLabels.map((_, index) =>
            Number(patientVisits.returningPatients?.[index] || 0)
          ),
          backgroundColor: '#93c5fd',
          borderRadius: 6,
        },
      ],
    };
  }, [patientVisits, visitLabels]);

  useEffect(() => {
    let cancelled = false;

    async function loadTodayAppointments() {
      setAppointmentLoading(true);
      setAppointmentError('');

      try {
        const appointments = await listAppointments();
        const now = new Date();

        const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

        const appointmentRows = Array.isArray(appointments) ? appointments : [];
        const filteredAppointments = appointmentRows
          .filter((appointment) => {
            const appointmentDate = new Date(appointment.start_time);
            const appointmentKey = `${appointmentDate.getFullYear()}-${String(appointmentDate.getMonth() + 1).padStart(2, '0')}-${String(appointmentDate.getDate()).padStart(2, '0')}`;

            return appointmentKey === todayKey && appointment.status === 'scheduled';
          })
          .sort((a, b) => new Date(a.start_time) - new Date(b.start_time));

        if (!cancelled) {
          setAllAppointments(appointmentRows);
          setTodayAppointments(filteredAppointments);
        }
      } catch (error) {
        console.error('Failed to load today appointments:', error);

        if (!cancelled) {
          setAppointmentError('Unable to load today appointments.');
        }
      } finally {
        if (!cancelled) {
          setAppointmentLoading(false);
        }
      }
    }

    loadTodayAppointments();

    const refreshInterval = setInterval(loadTodayAppointments, 60000);

    return () => {
      cancelled = true;
      clearInterval(refreshInterval);
    };
  }, []);

  const nowTimestamp = Date.now();
  const upcomingAppointments = todayAppointments
    .filter((appointment) => new Date(appointment.start_time).getTime() >= nowTimestamp)
    .slice(0, 5);

  const lateAppointmentsCount = todayAppointments.filter((appointment) => {
    const elapsedMinutes = Math.floor((nowTimestamp - new Date(appointment.start_time).getTime()) / 60000);
    return elapsedMinutes >= 10;
  }).length;

  const dueAppointmentsCount = todayAppointments.filter((appointment) => {
    const elapsedMinutes = Math.floor((nowTimestamp - new Date(appointment.start_time).getTime()) / 60000);
    return elapsedMinutes >= 0 && elapsedMinutes < 10;
  }).length;

  const upcomingAppointmentsCount = todayAppointments.filter(
    (appointment) => new Date(appointment.start_time).getTime() > nowTimestamp
  ).length;

  const recentAppointments = [...allAppointments]
    .filter((appointment) => appointment.start_time || appointment.created_at)
    .sort((a, b) => new Date(b.created_at || b.start_time) - new Date(a.created_at || a.start_time))
    .slice(0, 5);

  const visitChartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: {
        position: 'top',
      },
    },
    scales: {
      y: {
        beginAtZero: true,
        ticks: {
          precision: 0,
        },
      },
    },
  };

  // Update screen size.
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

  // Preserve the original page overflow settings.
  useEffect(() => {
    const originalBodyMargin = document.body.style.margin;
    const originalBodyOverflowX = document.body.style.overflowX;
    const originalHtmlOverflowX = document.documentElement.style.overflowX;

    document.body.style.margin = '0';
    document.body.style.overflowX = 'hidden';
    document.documentElement.style.overflowX = 'hidden';

    return () => {
      document.body.style.margin = originalBodyMargin;
      document.body.style.overflowX = originalBodyOverflowX;
      document.documentElement.style.overflowX = originalHtmlOverflowX;
    };
  }, []);

  // Handle logout modal scrolling.
  useEffect(() => {
    document.body.style.overflow = showLogoutModal ? 'hidden' : '';

    return () => {
      document.body.style.overflow = '';
    };
  }, [showLogoutModal]);

  // Load inventory summary and inventory items.
  useEffect(() => {
    let cancelled = false;

    async function loadStockSummary() {
      try {
        const [medicines, equipment, supplies] = await Promise.all([
          listMedicines(scopedBranchId),
          listEquipment(scopedBranchId),
          listSupplies(scopedBranchId),
        ]);

        const inventoryRows = [
          ...(Array.isArray(medicines) ? medicines : []),
          ...(Array.isArray(equipment) ? equipment : []),
          ...(Array.isArray(supplies) ? supplies : []),
        ];

        if (!cancelled) {
          setStockSummary(summarizeStockAvailability(inventoryRows));
          setStockItems(getStockAvailabilityItems(inventoryRows));
        }
      } catch (error) {
        console.error('Failed to load inventory summary:', error);

        if (!cancelled) {
          setStockSummary({
            totalProduct: 0,
            inStock: 0,
            lowStock: 0,
            outStock: 0,
          });
          setStockItems([]);
        }
      }
    }

    loadStockSummary();

    return () => {
      cancelled = true;
    };
  }, [scopedBranchId]);

  // Load receptionist dashboard statistics and patient visits.
  useEffect(() => {
    let cancelled = false;

    async function loadDashboardData() {
      try {
        const response = await fetchRecepDashboard({
          visitMonth: Number(visitMonth) + 1,
          visitYear: Number(visitYear),
        });

        if (cancelled) return;

        console.log('Receptionist Dashboard API Response:', response);

        const stats = response?.stats || {};
        const visits = response?.patientVisits || {};

        setDashboardStats({
          totalPatients: Number(stats.totalPatients || 0),
          totalAppointments: Number(stats.totalAppointments || 0),
          rescheduledAppointments: Number(
            stats.rescheduledAppointments || 0
          ),
          pendingAppointments: Number(stats.pendingAppointments || 0),
          activeDentists: Number(stats.activeDentists || 0),
          cancelledAppointments: Number(stats.cancelledAppointments || 0),
        });

        setPatientVisits({
          newPatients: Array.isArray(visits.newPatients)
            ? visits.newPatients
            : [],
          returningPatients: Array.isArray(visits.returningPatients)
            ? visits.returningPatients
            : [],
        });
      } catch (error) {
        console.error('Failed to load receptionist dashboard:', error);
      }
    }

    loadDashboardData();

    return () => {
      cancelled = true;
    };
  }, [visitMonth, visitYear]);

  // Close menus when Escape is pressed.
  useEffect(() => {
    function handleEscape(event) {
      if (event.key === 'Escape') {
        closeLogoutModal();
        closeProfileMenu();
      }
    }

    document.addEventListener('keydown', handleEscape);

    return () => {
      document.removeEventListener('keydown', handleEscape);
    };
  }, []);

  // Close profile menu when clicking outside.
  useEffect(() => {
    function handleClickOutside(event) {
      if (
        profileMenuRef.current &&
        !profileMenuRef.current.contains(event.target)
      ) {
        closeProfileMenu();
      }
    }

    document.addEventListener('mousedown', handleClickOutside);

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  function openLogoutModal() {
    setShowLogoutModal(true);
    setShowProfileMenu(false);
  }

  function closeLogoutModal() {
    setShowLogoutModal(false);
  }

  function toggleProfileMenu() {
    setShowProfileMenu((prev) => !prev);
  }

  function closeProfileMenu() {
    setShowProfileMenu(false);
  }

  function handleLogout() {
    window.location.href = '/login';
  }

  function handleModalOverlayClick(event) {
    if (event.target === event.currentTarget) {
      closeLogoutModal();
    }
  }

  return (
    <div style={styles.page}>
      <aside style={styles.sidebar}>
        <div style={styles.logo}>
          <img src={localStorage.getItem('clinic_logo_path') || clinicLogo} alt="Clinic Logo" style={styles.logoImg} />
        </div>

        <nav style={styles.menu}>
          <Link to="/receptionist" style={{ ...styles.menuItem, ...styles.menuItemActive }}>
            <i className="fi fi-rr-chart-histogram" style={styles.menuItemIcon}></i>
            <span style={styles.menuItemText}>Dashboard</span>
          </Link>
          <Link to="/receptionistAppointments" style={styles.menuItem}>
            <i className="fi fi-rr-calendar-clock" style={styles.menuItemIcon}></i>
            <span style={styles.menuItemText}>Appointment</span>
          </Link>
          <Link to="/receptionistRecords" style={styles.menuItem}>
            <i className="fi fi-rr-clipboard-user" style={styles.menuItemIcon}></i>
            <span style={styles.menuItemText}>Patient Records</span>
          </Link>
          <Link to="/receptionistReceipts" style={styles.menuItem}>
            <i className="fi fi-rr-file-invoice-dollar" style={styles.menuItemIcon}></i>
            <span style={styles.menuItemText}>Receipt Verification</span>
          </Link>
          <Link to="/receptionistPatientAcc" style={styles.menuItem}>
            <i className="fi fi-rr-id-badge" style={styles.menuItemIcon}></i>
            <span style={styles.menuItemText}>Patient Account</span>
          </Link>
          <Link to="/receptionistInventory" style={styles.menuItem}>
            <i className="fi fi-rr-boxes" style={styles.menuItemIcon}></i>
            <span style={styles.menuItemText}>Inventory</span>
          </Link>
          <Link to="/receptionistMessage" style={styles.menuItem}>
            <i className="fi fi-rr-comment-alt" style={styles.menuItemIcon}></i>
            <span style={styles.menuItemText}>Messages</span>
            <MessageUnreadBadge />
          </Link>
          <Link to="/receptionistInquiries" style={styles.menuItem}>
            <i className="fi fi-rr-inbox-in" style={styles.menuItemIcon}></i>
            <span style={styles.menuItemText}>Online Inquiries</span>
          </Link>
          <Link to="/receptionistNotif" style={styles.menuItem}>
            <i className="fi fi-rr-bell" style={styles.menuItemIcon}></i>
            <span style={styles.menuItemText}>Notification</span>
            <NotificationUnreadBadge />
          </Link>
        </nav>

        <div style={styles.logoutSection}>
          <button type="button" style={{ ...styles.menuItem, ...styles.logoutItem, width: '100%' }} onClick={openLogoutModal}>
            <i className="fi fi-rr-sign-out-alt" style={styles.menuItemIcon}></i>
            <span style={styles.menuItemText}>Logout</span>
          </button>
        </div>
      </aside>

      <div style={styles.mainContainer}>
        <header style={styles.topHeader}>
          <div style={styles.headerActions}>
            <div style={styles.profileDropdownWrapper} ref={profileMenuRef}>
              <button type="button" style={styles.receptProfile} onClick={toggleProfileMenu}>
                <StaffHeaderAvatar styles={styles} />
                <div style={styles.receptInfo}>
                  <div style={styles.receptName}>{receptionistName}</div>
                  <div style={styles.receptPosition}>Receptionist</div>
                </div>
              </button>
              {showProfileMenu && (
                <div style={styles.profileDropdown}>
                  <Link to="/receptionistProfile" style={styles.viewProfileButton} onClick={closeProfileMenu}>View Profile</Link>
                </div>
              )}
            </div>
          </div>
        </header>

        <main style={styles.mainContent}>
          <section style={styles.dashboardHero}>
            <div>
              <span style={styles.heroBadge}>Dashboard</span>

              <h2 style={styles.heroTitle}>
                Monitor appointments, patients, dentists, and clinic operations.
              </h2>

              <p style={styles.heroText}>
                View daily clinic activity, patient records, appointment status,
                and inventory.
              </p>
            </div>

            {!isMobile && (
              <div style={styles.heroIcon}>
                <i
                  className="fi fi-rr-chart-histogram"
                  style={styles.heroIconText}
                ></i>
              </div>
            )}
          </section>

          <section style={styles.summaryGrid}>
            <SummaryCard styles={styles} icon="fi fi-rr-users" colorStyle={styles.summaryIconBlue} label="Total Patients" value={dashboardStats.totalPatients} />
            <SummaryCard styles={styles} icon="fi fi-rr-calendar-check" colorStyle={styles.summaryIconGreen} label="Total Appointments" value={dashboardStats.totalAppointments} />
            <SummaryCard styles={styles} icon="fi fi-rr-calendar-lines-pen" colorStyle={styles.summaryIconPurple} label="Rescheduled Appointments" value={dashboardStats.rescheduledAppointments} />
            <SummaryCard styles={styles} icon="fi fi-rr-time-quarter-past" colorStyle={styles.summaryIconOrange} label="Pending Appointments" value={dashboardStats.pendingAppointments} />
            <SummaryCard styles={styles} icon="fi fi-rr-doctor" colorStyle={styles.summaryIconBlue} label="Active Dentists" value={dashboardStats.activeDentists} />
            <SummaryCard styles={styles} icon="fi fi-rr-calendar-xmark" colorStyle={styles.summaryIconOrange} label="Cancelled Appointments" value={dashboardStats.cancelledAppointments} />
          </section>

          <section style={{ ...styles.dashboardCard, padding: 20, marginBottom: 24 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 20 }}>
              <div>
                <h3 style={{ ...styles.cardTitle, marginBottom: 5 }}>Appointment Alerts</h3>
                <p style={styles.cardSubtitle}>Monitor today's appointments and patient arrivals.</p>
              </div>
              <Link to="/receptionistAppointments" style={{ ...styles.viewAllLink, whiteSpace: 'nowrap' }}>View All</Link>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: screenWidth <= 650 ? '1fr' : 'repeat(3, minmax(0, 1fr))', gap: 12, marginBottom: 18 }}>
              <div style={{ padding: 14, borderRadius: 12, background: '#fff5f5', border: '1px solid #fee2e2' }}>
                <p style={{ margin: 0, fontSize: 13, color: '#991b1b', fontWeight: 700 }}>Not Yet Arrived</p>
                <h3 style={{ margin: '6px 0 0', fontSize: 24, color: '#b91c1c' }}>{lateAppointmentsCount}</h3>
              </div>
              <div style={{ padding: 14, borderRadius: 12, background: '#fffbeb', border: '1px solid #fde68a' }}>
                <p style={{ margin: 0, fontSize: 13, color: '#92400e', fontWeight: 700 }}>Arrived</p>
                <h3 style={{ margin: '6px 0 0', fontSize: 24, color: '#b45309' }}>{dueAppointmentsCount}</h3>
              </div>
              <div style={{ padding: 14, borderRadius: 12, background: '#ecfdf5', border: '1px solid #a7f3d0' }}>
                <p style={{ margin: 0, fontSize: 13, color: '#065f46', fontWeight: 700 }}>Upcoming Today</p>
                <h3 style={{ margin: '6px 0 0', fontSize: 24, color: '#047857' }}>{upcomingAppointmentsCount}</h3>
              </div>
            </div>

            {appointmentLoading ? (
              <div style={{ textAlign: 'center', padding: 30, color: '#94a3b8', fontSize: 13 }}>Loading appointments...</div>
            ) : appointmentError ? (
              <p style={{ color: '#dc2626', fontSize: 13, padding: 12 }}>{appointmentError}</p>
            ) : todayAppointments.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {todayAppointments.map((appointment) => {
                  const appointmentTime = new Date(appointment.start_time);
                  const minutesLate = Math.floor((Date.now() - appointmentTime.getTime()) / 60000);
                  const isNotArrived = minutesLate >= 10;
                  const isDue = minutesLate >= 0 && minutesLate < 10;

                  const statusStyle = isNotArrived
                    ? { color: '#b91c1c', background: '#fee2e2', label: 'Not Arrived' }
                    : isDue
                      ? { color: '#b45309', background: '#fef3c7', label: 'Arriving Soon' }
                      : { color: '#047857', background: '#d1fae5', label: 'Upcoming' };

                  return (
                    <div key={appointment.id} style={{ display: 'flex', alignItems: 'center', gap: 14, padding: 14, border: `1px solid ${isNotArrived ? '#fecaca' : '#edf0f4'}`, borderRadius: 12, background: isNotArrived ? '#fffafa' : '#ffffff' }}>
                      <div style={{ minWidth: 66, textAlign: 'center', padding: '10px 6px', borderRadius: 10, background: '#f8f1f4' }}>
                        <p style={{ margin: 0, fontSize: 15, fontWeight: 700, color: '#800f3f' }}>{appointmentTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>
                        <p style={{ margin: '3px 0 0', fontSize: 10, color: '#916777' }}>Appointment</p>
                      </div>

                      <div style={{ flex: 1, minWidth: 0 }}>
                        <p style={{ margin: '0 0 5px', fontSize: 13, fontWeight: 700, color: '#263445' }}>{appointment.patient_name || 'Unknown Patient'}</p>
                        <p style={{ margin: '0 0 4px', fontSize: 12, color: '#64748b' }}>{appointment.service_name || 'Appointment'}</p>
                        <p style={{ margin: 0, fontSize: 11, color: '#94a3b8' }}>Dr. {appointment.dentist_name || 'Unassigned'}</p>
                      </div>

                      <span style={{ flexShrink: 0, padding: '6px 9px', borderRadius: 20, fontSize: 10, fontWeight: 700, color: statusStyle.color, background: statusStyle.background, textAlign: 'center' }}>{statusStyle.label}</span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div style={{ textAlign: 'center', padding: '35px 15px', border: '1px dashed #e2e8f0', borderRadius: 12, background: '#fafafa' }}>
                <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 8, color: '#D4AF37' }}>
                  <CalendarDays size={28} strokeWidth={1.8} />
                </div>
                
                <p style={{ margin: '0 0 5px', fontSize: 13, fontWeight: 600, color: '#475569' }}>No appointments scheduled</p>
                <p style={{ margin: 0, fontSize: 12, color: '#94a3b8' }}>There are no scheduled appointments for today.</p>
              </div>
            )}
          </section>

          <section style={styles.dashboardGrid}>
            <div style={{ ...styles.dashboardCard, ...styles.tallCard }}>
              <div style={styles.cardHeader}>
                <div>
                  <h3 style={styles.cardTitle}>Patient Visit</h3>
                  <p style={styles.cardSubtitle}>Weekly patient visits by selected month and year.</p>
                </div>
                <div style={styles.dateFilter}>
                  <select id="recep-patient-visit-month" name="recepPatientVisitMonth" value={visitMonth} onChange={(event) => setVisitMonth(Number(event.target.value))} style={styles.select}>
                    <option value="0">January</option>
                    <option value="1">February</option>
                    <option value="2">March</option>
                    <option value="3">April</option>
                    <option value="4">May</option>
                    <option value="5">June</option>
                    <option value="6">July</option>
                    <option value="7">August</option>
                    <option value="8">September</option>
                    <option value="9">October</option>
                    <option value="10">November</option>
                    <option value="11">December</option>
                  </select>
                  <select id="recep-patient-visit-year" name="recepPatientVisitYear" value={visitYear} onChange={(event) => setVisitYear(Number(event.target.value))} style={styles.select}>
                    {dashboardYears.map((year) => (
                      <option key={year} value={year}>{year}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div style={styles.largeChart}>
                <LazyChart data={visitChartData} options={visitChartOptions} />
              </div>
            </div>

            <div style={{ ...styles.dashboardCard, ...styles.stockCard }}>
              <div style={styles.cardHeader}>
                <div>
                  <h3 style={styles.cardTitle}>Stock Availability</h3>
                  <p style={styles.cardSubtitle}>Inventory stock summary.</p>
                </div>
                <Link to="/receptionistInventory" style={styles.viewAllLink}>View All</Link>
              </div>

              <div style={styles.stockNumbers}>
                <div style={styles.stockNumberBox}>
                  <p style={styles.stockNumberLabel}>Total Product</p>
                  <h4 style={styles.stockNumberValue}>
                    {stockSummary.totalProduct}
                  </h4>
                </div>

                <div style={styles.stockNumberBox}>
                  <p style={styles.stockNumberLabel}>In Stock</p>
                  <h4 style={{ ...styles.stockNumberValue, color: '#16a34a' }}>{stockSummary.inStock}</h4>
                </div>

                <div style={styles.stockNumberBox}>
                  <p style={styles.stockNumberLabel}>Low Stock</p>
                  <h4 style={{ ...styles.stockNumberValue, color: '#d97706' }}>{stockSummary.lowStock}</h4>
                </div>

                <div style={styles.stockNumberBox}>
                  <p style={styles.stockNumberLabel}>Out of Stock</p>
                  <h4 style={{ ...styles.stockNumberValue, color: '#dc2626' }}>{stockSummary.outStock}</h4>
                </div>
              </div>

              <div style={styles.stockBar}>
                <div style={{ ...styles.inStock, width: `${inStockPercent}%` }}></div>
                <div style={{ ...styles.lowStock, width: `${lowStockPercent}%` }}></div>
                <div style={{ ...styles.outStock, width: `${outStockPercent}%` }}></div>
              </div>

              <div style={styles.stockLabels}>
                <span>In Stock</span>
                <span>Low Stock</span>
                <span>Out of Stock</span>
              </div>

                <div style={{ marginTop: '24px', borderTop: '1px solid #edf0f4', paddingTop: '16px' }}>
                  <h4 style={{ fontSize: '14px', fontWeight: 700, color: '#1e293b', margin: '0 0 14px' }}>Inventory Items</h4>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  {stockItems.length > 0 ? (
                    stockItems.map((item, index) => {
                      const statusColors = {
                        'In Stock': { color: '#15803d', background: '#dcfce7' },
                        'Low Stock': { color: '#b45309', background: '#fef3c7' },
                        'Out of Stock': { color: '#dc2626', background: '#fee2e2' },
                      };

                      const statusStyle = statusColors[item.stockStatus] || statusColors['In Stock'];
                      const itemName = item.name || item.item_name || item.medicine_name || item.equipment_name || item.supply_name || 'Unnamed Item';
                      const unit = item.unit || item.unit_of_measure || 'pcs';

                      return (
                        <div key={item._id || item.id || item.item_id || index} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <p style={{ fontSize: '12px', fontWeight: 600, color: '#334155', margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{itemName}</p>

                            <span style={{ fontSize: '11px', color: '#94a3b8' }}>{item.quantity} {unit}</span>
                          </div>

                          <span style={{ background: statusStyle.background, color: statusStyle.color, fontSize: '10px', fontWeight: 600, padding: '5px 8px', borderRadius: '20px', whiteSpace: 'nowrap' }}>
                            {item.stockStatus}
                          </span>
                        </div>
                      );
                    })
                  ) : (
                    <p style={{ fontSize: '12px', color: '#94a3b8', textAlign: 'center', padding: '12px 0' }}>No inventory items available.</p>
                  )}
                </div>
              </div>
            </div>
          </section>
        </main>
      </div>

      {showLogoutModal && (
        <div style={styles.modal} onClick={handleModalOverlayClick}>
          <div style={styles.modalContent}>
            <div style={styles.modalIcon}>
              <i className="fi fi-rr-sign-out-alt" style={styles.modalIconText}></i>
            </div>

            <h2 style={styles.modalTitle}>Confirm Logout</h2>

            <p style={styles.modalText}>
              Are you sure you want to log out?
            </p>

            <div style={styles.modalActions}>
              <button type="button" style={{ ...styles.modalButton, ...styles.cancelBtn }} onClick={closeLogoutModal}>Cancel</button>
              <button type="button" style={{ ...styles.modalButton, ...styles.logoutBtn }} onClick={handleLogout}>Logout</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SummaryCard({ styles, icon, colorStyle, label, value }) {
  return (
    <div style={styles.summaryCard}>
      <div style={{ ...styles.summaryIcon, ...colorStyle }}>
        <i className={icon} style={styles.summaryIconText}></i>
      </div>

      <div>
        <p style={styles.summaryLabel}>{label}</p>
        <h2 style={styles.summaryValue}>{value}</h2>
      </div>
    </div>
  );
}

function getStockStatus(row) {
  const quantity = Number(row.quantity || 0);
  const threshold = Number(
    row.low_stock_threshold || row.threshold || 0
  );

  if (quantity <= 0) {
    return 'Out of Stock';
  }

  if (threshold > 0 && quantity <= threshold) {
    return 'Low Stock';
  }

  return 'In Stock';
}

function summarizeStockAvailability(rows) {
  return (Array.isArray(rows) ? rows : []).reduce(
    (summary, row) => {
      const status = getStockStatus(row);

      summary.totalProduct += 1;

      if (status === 'Out of Stock') {
        summary.outStock += 1;
      } else if (status === 'Low Stock') {
        summary.lowStock += 1;
      } else {
        summary.inStock += 1;
      }

      return summary;
    },
    {
      totalProduct: 0,
      inStock: 0,
      lowStock: 0,
      outStock: 0,
    }
  );
}

function getStockAvailabilityItems(rows) {
  const priority = {
    'Out of Stock': 0,
    'Low Stock': 1,
    'In Stock': 2,
  };

  return (Array.isArray(rows) ? rows : [])
    .map((item) => ({
      ...item,
      stockStatus: getStockStatus(item),
    }))
    .sort(
      (a, b) => priority[a.stockStatus] - priority[b.stockStatus]
    )
    .slice(0, 3);
}