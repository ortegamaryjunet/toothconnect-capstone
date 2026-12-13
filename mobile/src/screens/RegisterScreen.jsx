import { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  KeyboardAvoidingView,
  ScrollView,
  Image,
  Alert,
  StyleSheet,
  Modal,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../auth/AuthContext';
import api from '../api/axios';
import { formatErrorText } from '../utils/errors';
import styles from '../styles/RegisterScreen';

const RESEND_WAIT_SECONDS = 60;
const MAX_RESEND_ATTEMPTS = 3;
const MAX_OTP_VERIFICATION_ATTEMPTS = 3;
const PASSWORD_MIN_LENGTH = 8;
const OTP_LOCK_REDIRECT_SECONDS = 5;
const NATIONALITY_OPTIONS = [
  'Filipino', 'American', 'Australian', 'British', 'Canadian', 'Chinese', 'French',
  'German', 'Indian', 'Indonesian', 'Italian', 'Japanese', 'Korean', 'Malaysian',
  'Singaporean', 'Spanish', 'Thai', 'Vietnamese', 'Other',
];
const RELIGION_OPTIONS = [
  'Catholic', 'Christian', 'Islam', 'Iglesia ni Cristo', 'Buddhism', 'Hinduism', 'Other',
];
const OCCUPATION_OPTIONS = [
  'Student', 'Employed', 'Self-employed', 'Unemployed', 'Homemaker', 'Retired', 'Other',
];
const CIVIL_STATUS_OPTIONS = ['Single', 'Married', 'Widowed', 'Divorced', 'Separated'];

function isValidIsoDate(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function calculateAge(value) {
  if (!isValidIsoDate(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const today = new Date();
  let age = today.getFullYear() - year;
  if (today.getMonth() + 1 < month || (today.getMonth() + 1 === month && today.getDate() < day)) age -= 1;
  return age >= 0 && age <= 130 ? age : null;
}

function formatBirthdayInput(value) {
  const digits = String(value || '').replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 4) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
}

function formatContactInput(value) {
  const raw = String(value || '');
  const hasLeadingPlus = raw.trimStart().startsWith('+');
  const digits = raw.replace(/\D/g, '').slice(0, 15);
  return `${hasLeadingPlus ? '+' : ''}${digits}`;
}

export default function RegisterScreen({ navigation }) {
  const { registerStart, registerVerify } = useAuth();
  const requestInFlightRef = useRef(false);
  const formScrollRef = useRef(null);
  const fieldInputRefs = useRef({});
  const fieldLayoutY = useRef({});
  const registerCardY = useRef(0);

  const [step, setStep] = useState('form');
  const [email, setEmail] = useState('');
  const [firstName, setFirstName] = useState('');
  const [middleName, setMiddleName] = useState('');
  const [lastName, setLastName] = useState('');
  const [intake, setIntake] = useState({
    nickname: '', suffix: '', gender: '', civil_status: '', birthday: '', age: '', contact_number: '',
    nationality: '', religion: '', occupation: '', dental_insurance: '',
    effective_date: '', home_address: '', office_number: '', is_minor: false,
    no_medical_history: false,
    no_allergies: false, allergy_other_selected: false, health_condition_other_selected: false,
    guardian_name: '', guardian_occupation: '', referral: '', consultation_reason: '',
    dental_history_none: false, previous_dentist: '', last_dental_visit: '',
    physician_name: '', physician_specialty: '', physician_office_address: '',
    physician_office_number: '', medical_history: {}, allergies: [], allergy_other: '',
    medications: { taking: null, details: '' }, health_conditions: [],
    health_condition_other: '', womens_health: { pregnant: null, nursing: null, birth_control: null },
  });
  const name = [firstName, middleName, lastName].filter(Boolean).join(' ').trim();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [code, setCode] = useState('');
  const [branchId, setBranchId] = useState(null);
  const [branches, setBranches] = useState([]);
  const [branchesLoading, setBranchesLoading] = useState(true);
  const [branchesError, setBranchesError] = useState('');
  const [error, setError] = useState('');
  const [touchedFields, setTouchedFields] = useState({});
  const [hasSubmittedForm, setHasSubmittedForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [selectionModal, setSelectionModal] = useState(null);

  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [resendTimer, setResendTimer] = useState(RESEND_WAIT_SECONDS);
  const [canResend, setCanResend] = useState(false);
  const [remainingResendAttempts, setRemainingResendAttempts] = useState(MAX_RESEND_ATTEMPTS);
  const [remainingOtpVerificationAttempts, setRemainingOtpVerificationAttempts] = useState(
    MAX_OTP_VERIFICATION_ATTEMPTS
  );
  const [otpCodeExhausted, setOtpCodeExhausted] = useState(false);
  const [otpRedirectSeconds, setOtpRedirectSeconds] = useState(null);
  const [otpLockoutSeconds, setOtpLockoutSeconds] = useState(0);
  const [otpLockoutMessage, setOtpLockoutMessage] = useState('');
  const [hasActiveOtpFlow, setHasActiveOtpFlow] = useState(false);
  const resendLimitReached = remainingResendAttempts === 0;

  const [agreedToTerms, setAgreedToTerms] = useState(false);
  const [termsVisible, setTermsVisible] = useState(false);
  const [privacyVisible, setPrivacyVisible] = useState(false);
  const [termsContent, setTermsContent] = useState('');
  const [privacyContent, setPrivacyContent] = useState('');
  const [legalLoading, setLegalLoading] = useState(false);
  const [legalError, setLegalError] = useState('');
  const legalModalVisible = termsVisible || privacyVisible;
  const legalModalTitle = termsVisible ? 'Terms and Conditions' : 'Privacy Policy';
  const legalModalText = termsVisible ? termsContent : privacyContent;

  useEffect(() => {
    loadBranches();
  }, []);

  useEffect(() => {
    if (!legalModalVisible) return undefined;

    let active = true;
    setLegalLoading(true);
    setLegalError('');
    api.get('/website/legal-documents')
      .then(({ data }) => {
        if (!active) return;
        setTermsContent(String(data.termsAndCondition || ''));
        setPrivacyContent(String(data.privacyPolicy || ''));
      })
      .catch(() => {
        if (active) setLegalError('Legal information could not be loaded. Please try again later.');
      })
      .finally(() => {
        if (active) setLegalLoading(false);
      });

    return () => {
      active = false;
    };
  }, [legalModalVisible]);

  useEffect(() => {
    let interval;

    if (step === 'otp' && !resendLimitReached && resendTimer > 0) {
      interval = setInterval(() => {
        setResendTimer(prev => prev - 1);
      }, 1000);
    }

    if (step === 'otp' && !resendLimitReached && resendTimer === 0) {
      setCanResend(true);
    }

    return () => {
      if (interval) clearInterval(interval);
    };
  }, [step, resendTimer, resendLimitReached]);

  useEffect(() => {
    if (otpRedirectSeconds === null) {
      return undefined;
    }

    if (otpRedirectSeconds <= 0) {
      navigation.replace('Login', {
        prefilledEmail: email.trim().toLowerCase(),
        registerOtpLocked: true,
        registerCooldownSeconds: otpLockoutSeconds,
        registerCooldownUntil: Date.now() + Number(otpLockoutSeconds || 5 * 60) * 1000,
        registerCooldownMessage: otpLockoutMessage,
      });
      return undefined;
    }

    const timer = setTimeout(() => {
      setOtpRedirectSeconds(current => Math.max(0, Number(current || 0) - 1));
    }, 1000);

    return () => clearTimeout(timer);
  }, [email, navigation, otpLockoutMessage, otpLockoutSeconds, otpRedirectSeconds]);

  async function loadBranches() {
    setBranchesLoading(true);
    setBranchesError('');

    try {
      const res = await api.get('/auth/branches');
      const nextBranches = res.data.branches || [];
      setBranches(nextBranches);
      setBranchId(currentId => currentId || nextBranches[0]?.id || null);
    } catch (err) {
      setBranches([]);
      setBranchId(null);
      setBranchesError('Branches could not load. Check that the backend is running.');
    } finally {
      setBranchesLoading(false);
    }
  }

  function isValidFullName(value) {
    const cleanName = value.trim().replace(/\s+/g, ' ');
    const words = cleanName.split(' ');

    if (cleanName.length < 3) {
      return false;
    }

    if (words.length < 2) {
      return false;
    }

    return words[0].length >= 2 && words[words.length - 1].length >= 2;
  }

  function isValidEmail(value) {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(value.trim());
  }

  function getPasswordError(value) {
    if (value.length < PASSWORD_MIN_LENGTH) {
      return 'Password must be at least 8 characters.';
    }

    if (!/^[A-Za-z\d]+$/.test(value)) {
      return 'Password must not contain spaces or special characters.';
    }

    if (!/[A-Za-z]/.test(value) || !/\d/.test(value)) {
      return 'Password must contain at least one letter and one number.';
    }

    return '';
  }

  function shouldShowFieldError(fieldName) {
    return Boolean(touchedFields[fieldName] || hasSubmittedForm);
  }

  function touchField(fieldName) {
    setTouchedFields(current => ({ ...current, [fieldName]: true }));
  }

  function setIntakeValue(field, value) {
    setIntake(current => ({ ...current, [field]: value }));
    setError('');
  }

  function isMinorRegistration() {
    return intake.is_minor || (intake.age !== '' && Number(intake.age) < 18);
  }

  function renderField(label, field, options = {}) {
    const showError = Boolean(options.error && (hasSubmittedForm || touchedFields[options.validationKey]));
    return (
      <View
        style={styles.profileField}
        key={field}
        onLayout={options.focusKey ? event => { fieldLayoutY.current[options.focusKey] = event.nativeEvent.layout.y; } : undefined}
      >
        <Text style={styles.profileLabel}>{label}</Text>
        <TextInput
          ref={options.focusKey ? ref => { fieldInputRefs.current[options.focusKey] = ref; } : undefined}
          value={String(intake[field] ?? '')}
          onChangeText={value => {
            if (field === 'birthday') value = formatBirthdayInput(value);
            if (field === 'contact_number') value = formatContactInput(value);
            setIntakeValue(field, value);
            if (field === 'birthday') {
              const age = calculateAge(value);
              setIntake(current => ({ ...current, age: age == null ? '' : String(age) }));
            }
          }}
          editable={field !== 'age'}
          placeholder={options.placeholder || ''}
          placeholderTextColor="#8a8a8a"
          style={[styles.input, options.multiline && styles.profileMultiline, options.error && styles.inputError]}
          keyboardType={options.keyboardType || 'default'}
          autoCapitalize={options.autoCapitalize || 'sentences'}
          multiline={Boolean(options.multiline)}
          textAlignVertical={options.multiline ? 'top' : 'center'}
          maxLength={options.maxLength || (field === 'birthday' ? 10 : field === 'contact_number' ? 16 : 200)}
          onBlur={options.validationKey ? () => touchField(options.validationKey) : undefined}
        />
        {showError ? <Text style={styles.fieldErrorText}>{options.error}</Text> : null}
      </View>
    );
  }

  function renderSelectField(label, field, options = {}) {
    const showError = Boolean(options.error && shouldShowFieldError(field));
    return (
      <View
        style={styles.profileField}
        key={field}
        onLayout={options.focusKey ? event => { fieldLayoutY.current[options.focusKey] = event.nativeEvent.layout.y; } : undefined}
      >
        <Text style={styles.profileLabel}>{label}{options.required ? ' *' : ''}</Text>
        <TouchableOpacity
          style={[styles.selectInput, showError && styles.inputError]}
          onPress={() => {
            touchField(field);
            setSelectionModal(field);
          }}
          accessibilityRole="button"
          accessibilityLabel={`${label}: ${intake[field] || 'Select an option'}`}
        >
          <Text style={[styles.selectInputText, !intake[field] && styles.selectPlaceholder]}>
            {intake[field] || 'Select an option'}
          </Text>
          <Text style={styles.selectChevron}>⌄</Text>
        </TouchableOpacity>
        {showError ? <Text style={styles.fieldErrorText}>{options.error}</Text> : null}
      </View>
    );
  }

  function renderChoice(label, value, onSelect, choices, fieldError = '', focusKey = '') {
    return (
      <View
        style={styles.profileField}
        key={label}
        onLayout={focusKey ? event => { fieldLayoutY.current[focusKey] = event.nativeEvent.layout.y; } : undefined}
      >
        <Text style={styles.profileLabel}>{label}</Text>
        <View style={styles.choiceRow}>
          {choices.map(option => (
            <TouchableOpacity
              key={option}
              onPress={() => onSelect(option)}
              style={[styles.choiceButton, value === option && styles.choiceButtonActive]}
              accessibilityRole="radio"
              accessibilityState={{ selected: value === option }}
            >
              <Text style={[styles.choiceText, value === option && styles.choiceTextActive]}>{option}</Text>
            </TouchableOpacity>
          ))}
        </View>
        {fieldError ? <Text style={styles.fieldErrorText}>{fieldError}</Text> : null}
      </View>
    );
  }

  function renderYesNoQuestion(label, value, onSelect) {
    return (
      <View style={styles.questionRow} key={label}>
        <Text style={styles.questionText}>{label}</Text>
        <View style={styles.choiceRow}>
          {['Yes', 'No'].map(option => (
            <TouchableOpacity
              key={option}
              onPress={() => onSelect(option === 'Yes')}
              style={[styles.smallChoice, value === (option === 'Yes') && styles.choiceButtonActive]}
              accessibilityRole="radio"
              accessibilityState={{ selected: value === (option === 'Yes') }}
            >
              <Text style={[styles.choiceText, value === (option === 'Yes') && styles.choiceTextActive]}>{option}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
    );
  }

  function renderCheckOption(label, checked, onPress, key = label) {
    return (
      <TouchableOpacity
        key={key}
        style={[styles.checkOption, checked && styles.checkOptionActive]}
        onPress={onPress}
        accessibilityRole="checkbox"
        accessibilityState={{ checked }}
      >
        <View style={[styles.checkIndicator, checked && styles.checkIndicatorActive]}>
          {checked ? <Text style={styles.checkIndicatorMark}>✓</Text> : null}
        </View>
        <Text style={[styles.checkOptionText, checked && styles.checkOptionTextActive]}>{label}</Text>
      </TouchableOpacity>
    );
  }

  function handleInvalidOtpAttempt(attemptsRemaining) {
    const safeAttemptsRemaining = Math.max(0, Number(attemptsRemaining || 0));
    setRemainingOtpVerificationAttempts(safeAttemptsRemaining);

    if (safeAttemptsRemaining > 0) {
      setError(`Invalid code. You have ${safeAttemptsRemaining} OTP verification attempts remaining.`);
      return;
    }

    setCode('');
    setOtpCodeExhausted(true);
    setError('OTP verification failed. Please request a new code.');
  }

  function startOtpLockoutRedirect(responseData, message) {
    setOtpLockoutSeconds(Number(responseData.retry_after_seconds || 5 * 60));
    setOtpLockoutMessage(
      responseData.login_message ||
      'Too many failed attempts. Please wait 5 minutes before creating an account.'
    );
    setOtpRedirectSeconds(OTP_LOCK_REDIRECT_SECONDS);
    setError(formatErrorText(`${message} (${OTP_LOCK_REDIRECT_SECONDS})`));
  }

  function getFormFieldErrors() {
    const nextErrors = {};

    const validPersonName = value => /^[A-Za-z][A-Za-z' .-]*$/.test(value.trim());
    if (!firstName.trim()) nextErrors.firstName = 'First name is required.';
    else if (!validPersonName(firstName)) nextErrors.firstName = 'Use letters, spaces, apostrophes, or hyphens only.';
    if (!lastName.trim()) nextErrors.lastName = 'Last name is required.';
    else if (!validPersonName(lastName)) nextErrors.lastName = 'Use letters, spaces, apostrophes, or hyphens only.';
    if (nextErrors.firstName || nextErrors.lastName) {
      nextErrors.name = nextErrors.firstName || nextErrors.lastName;
    } else if (!isValidFullName(name)) {
      nextErrors.name = 'Please enter a valid first and last name.';
    } else if (name.length > 100) {
      nextErrors.name = 'Your full name must be 100 characters or fewer.';
    }

    if (!email.trim()) {
      nextErrors.email = 'Email address is required.';
    } else if (!isValidEmail(email)) {
      nextErrors.email = 'Please enter a valid email address.';
    } else if (email.trim().length > 150) {
      nextErrors.email = 'Email must be 150 characters or fewer.';
    }

    if (!branchId) {
      nextErrors.branch = 'Please pick your preferred branch.';
    }

    const phoneDigits = intake.contact_number.replace(/\D/g, '');
    if (!phoneDigits || phoneDigits.length < 7 || phoneDigits.length > 15 || !/^[+0-9()\s-]+$/.test(intake.contact_number)) {
      nextErrors.contact_number = 'Enter a valid contact number (7 to 15 digits).';
    }

    if (!['Male', 'Female'].includes(intake.gender)) {
      nextErrors.gender = 'Please select your gender.';
    }
    if (!CIVIL_STATUS_OPTIONS.includes(intake.civil_status)) {
      nextErrors.civil_status = 'Please select your civil status.';
    }

    if (!isValidIsoDate(intake.birthday)) {
      nextErrors.birthday = 'Enter your birthday as YYYY-MM-DD.';
    } else if (new Date(`${intake.birthday}T00:00:00`) > new Date()) {
      nextErrors.birthday = 'Birthday cannot be in the future.';
    }

    if (intake.effective_date && !isValidIsoDate(intake.effective_date)) {
      nextErrors.effective_date = 'Enter the effective date as YYYY-MM-DD.';
    }

    if (!intake.home_address.trim()) {
      nextErrors.home_address = 'Home address is required.';
    }

    if (!intake.age || !/^\d+$/.test(intake.age) || Number(intake.age) > 130) {
      nextErrors.age = 'Enter a valid age between 0 and 130.';
    }

    if (!password) {
      nextErrors.password = 'Password is required.';
    } else {
      const passwordError = getPasswordError(password);
      if (passwordError) {
        nextErrors.password = passwordError;
      }
    }

    if (!confirmPassword) {
      nextErrors.confirmPassword = 'Please confirm your password.';
    } else {
      const confirmPasswordError = getPasswordError(confirmPassword);
      if (confirmPasswordError) {
        nextErrors.confirmPassword = confirmPasswordError;
      } else if (password !== confirmPassword) {
        nextErrors.confirmPassword = 'Passwords do not match.';
      }
    }

    return nextErrors;
  }

  function buildPatientIntake() {
    const intakePayload = { ...intake };
    delete intakePayload.no_medical_history;
    return {
      full_name: name,
      first_name: firstName.trim(),
      middle_name: middleName.trim(),
      last_name: lastName.trim(),
      email: email.trim().toLowerCase(),
      ...intakePayload,
      is_minor: Boolean(isMinorRegistration()),
      age: intake.age.trim(),
      medical_history: intake.no_medical_history
        ? { no_medical_history: true }
        : intake.medical_history,
      allergies: {
        selected: intake.allergies,
        other: intake.allergy_other_selected ? intake.allergy_other : '',
      },
      medications: {
        taking: intake.no_medical_history ? null : intake.medical_history.taking_medication,
        details: intake.no_medical_history ? '' : intake.medication_details || '',
      },
      health_conditions: [
        ...intake.health_conditions,
        ...(intake.health_condition_other_selected && intake.health_condition_other.trim()
          ? [`Other: ${intake.health_condition_other.trim()}`]
          : []),
      ],
      womens_health: intake.no_medical_history
        ? { pregnant: null, nursing: null, birth_control: null }
        : intake.womens_health,
    };
  }

  function focusRegistrationField(field) {
    const targetY = registerCardY.current + (fieldLayoutY.current[field] || 0);
    formScrollRef.current?.scrollTo({ y: Math.max(0, targetY - 24), animated: true });
    setTimeout(() => fieldInputRefs.current[field]?.focus?.(), 300);
  }

  function getFirstInvalidField(fieldErrors) {
    if (fieldErrors.firstName) return 'firstName';
    if (fieldErrors.lastName || fieldErrors.name) return 'lastName';
    if (fieldErrors.email) return 'email';
    if (fieldErrors.contact_number) return 'contact_number';
    if (fieldErrors.gender) return 'gender';
    if (fieldErrors.civil_status) return 'civil_status';
    if (fieldErrors.birthday || fieldErrors.age) return 'birthday';
    if (fieldErrors.effective_date) return 'effective_date';
    if (fieldErrors.home_address) return 'home_address';
    if (fieldErrors.branch) return 'branch';
    if (fieldErrors.password) return 'password';
    if (fieldErrors.confirmPassword) return 'confirmPassword';
    return null;
  }

  function redirectAfterOtpLimit() {
    Alert.alert(
      'OTP verification unsuccessful',
      'Please wait for a few minutes and try again.',
      [
        {
          text: 'OK',
          onPress: () =>
            navigation.replace('Login', {
              prefilledEmail: email.trim().toLowerCase(),
              otpFailed: true,
            }),
        },
      ]
    );
  }

  function handleBackToForm() {
    setStep('form');
    setError('');
    setCode('');
    setOtpRedirectSeconds(null);
    setOtpLockoutSeconds(0);
    setOtpLockoutMessage('');
  }

  function handleBackToLogin() {
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.replace('Login');
    }
  }

  async function handleStart() {
    if (requestInFlightRef.current) {
      return;
    }

    setError('');
    setHasSubmittedForm(true);

    if (!agreedToTerms) {
      setError('Please read and agree to the Terms and Conditions and Privacy Policy.');
      return;
    }

    const fieldErrors = getFormFieldErrors();
    const firstInvalidField = getFirstInvalidField(fieldErrors);
    if (firstInvalidField) {
      focusRegistrationField(firstInvalidField);
      return;
    }

    if (!agreedToTerms) {
      setError('Please agree to the Terms and Conditions and Privacy Policy.');
      return;
    }

    setSubmitting(true);
    requestInFlightRef.current = true;

    try {
      const result = await registerStart(
        email.trim().toLowerCase(),
        name.trim(),
        password,
        branchId,
        hasActiveOtpFlow,
        buildPatientIntake(),
        intake.contact_number.trim(),
      );

      setStep('otp');
      setCode('');
      setHasActiveOtpFlow(true);
      setRemainingOtpVerificationAttempts(MAX_OTP_VERIFICATION_ATTEMPTS);
      setOtpCodeExhausted(false);
      setOtpRedirectSeconds(null);
      setOtpLockoutSeconds(0);
      setOtpLockoutMessage('');
      setHasSubmittedForm(false);
      setRemainingResendAttempts(
        Number(result?.resend_attempts_remaining ?? MAX_RESEND_ATTEMPTS)
      );
      setResendTimer(RESEND_WAIT_SECONDS);
      setCanResend(false);
    } catch (err) {
      setError(formatErrorText(err.response?.data?.message || 'Registration failed.'));
    } finally {
      requestInFlightRef.current = false;
      setSubmitting(false);
    }
  }

  async function handleResendOtp() {
    if (requestInFlightRef.current) {
      return;
    }

    setError('');

    if (!canResend || submitting || resendLimitReached) {
      return;
    }

    if (remainingResendAttempts <= 0) {
      redirectAfterOtpLimit();
      return;
    }

    setSubmitting(true);
    requestInFlightRef.current = true;

    try {
      const result = await registerStart(
        email.trim().toLowerCase(), name.trim(), password, branchId, true,
        buildPatientIntake(), intake.contact_number.trim()
      );
      const nextRemainingAttempts = Math.max(
        0,
        Number(result?.resend_attempts_remaining ?? remainingResendAttempts - 1)
      );

      setRemainingResendAttempts(nextRemainingAttempts);
      setCode('');
      setRemainingOtpVerificationAttempts(MAX_OTP_VERIFICATION_ATTEMPTS);
      setOtpCodeExhausted(false);
      setResendTimer(nextRemainingAttempts === 0 ? 0 : RESEND_WAIT_SECONDS);
      setCanResend(false);
    } catch (err) {
      if (typeof err.response?.data?.resend_attempts_remaining === 'number') {
        setRemainingResendAttempts(err.response.data.resend_attempts_remaining);
      }

      setError(formatErrorText(err.response?.data?.message || 'Failed to resend OTP.'));
    } finally {
      requestInFlightRef.current = false;
      setSubmitting(false);
    }
  }

  async function handleVerify() {
    if (requestInFlightRef.current) {
      return;
    }

    setError('');

    if (otpCodeExhausted) {
      setError('OTP verification failed. Please request a new code.');
      return;
    }

    if (!code.trim()) {
      setError('Please enter the OTP code.');
      return;
    }

    if (code.trim().length !== 6) {
      setError('OTP code must be 6 digits.');
      return;
    }

    setSubmitting(true);
    requestInFlightRef.current = true;

    try {
      const result = await registerVerify(email.trim().toLowerCase(), code);
      navigation.replace('Login', { prefilledEmail: result.email });
    } catch (err) {
      const responseData = err.response?.data || {};
      const message = responseData.message || 'Verification failed.';

      if ((responseData.locked || err.response?.status === 429) && resendLimitReached) {
        const locallyRemainingAttempts = Math.max(0, remainingOtpVerificationAttempts - 1);

        if (locallyRemainingAttempts > 0) {
          handleInvalidOtpAttempt(locallyRemainingAttempts);
          return;
        }

        startOtpLockoutRedirect(responseData, message);
        return;
      }

      if (typeof responseData.attempts_remaining === 'number') {
        const attemptsRemaining = resendLimitReached
          ? Math.max(responseData.attempts_remaining, remainingOtpVerificationAttempts - 1)
          : responseData.attempts_remaining;
        handleInvalidOtpAttempt(attemptsRemaining);
        return;
      }

      if (responseData.code_exhausted || responseData.locked || err.response?.status === 429) {
        handleInvalidOtpAttempt(remainingOtpVerificationAttempts - 1);
        return;
      }

      if (message === 'Invalid code') {
        handleInvalidOtpAttempt(remainingOtpVerificationAttempts - 1);
        return;
      }

      setError(formatErrorText(message));
    } finally {
      requestInFlightRef.current = false;
      setSubmitting(false);
    }
  }

  const fieldErrors = step === 'form' ? getFormFieldErrors() : {};
  const formError = error;
  const nameHasError = Boolean(
    fieldErrors.name && (shouldShowFieldError('firstName') || shouldShowFieldError('lastName'))
  );
  const firstNameError = shouldShowFieldError('firstName') ? fieldErrors.firstName : '';
  const lastNameError = shouldShowFieldError('lastName') ? fieldErrors.lastName : '';
  const emailFieldError = shouldShowFieldError('email') ? fieldErrors.email : '';
  const contactNumberError = shouldShowFieldError('contact_number') ? fieldErrors.contact_number : '';
  const genderError = hasSubmittedForm ? fieldErrors.gender : '';
  const civilStatusError = fieldErrors.civil_status || '';
  const birthdayError = shouldShowFieldError('birthday') ? fieldErrors.birthday || fieldErrors.age : '';
  const effectiveDateError = shouldShowFieldError('effective_date') ? fieldErrors.effective_date : '';
  const homeAddressError = shouldShowFieldError('home_address') ? fieldErrors.home_address : '';
  const branchError = hasSubmittedForm ? fieldErrors.branch : '';
  const passwordFieldError = shouldShowFieldError('password') ? fieldErrors.password : '';
  const confirmPasswordFieldError = shouldShowFieldError('confirmPassword') ? fieldErrors.confirmPassword : '';
  const emailHasError = Boolean(fieldErrors.email && shouldShowFieldError('email'));
  const branchHasError = Boolean(fieldErrors.branch && hasSubmittedForm);
  const passwordHasError = Boolean(fieldErrors.password && shouldShowFieldError('password'));
  const confirmPasswordHasError = Boolean(
    fieldErrors.confirmPassword && shouldShowFieldError('confirmPassword')
  );

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView
        style={styles.keyboardWrapper}
        behavior="padding"
        keyboardVerticalOffset={0}
      >
        <ScrollView
          ref={formScrollRef}
          style={styles.scrollView}
          contentContainerStyle={styles.inner}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          <View style={styles.logoSection}>
            <Image
              source={require('../../assets/images/clinic-logo.png')}
              style={styles.logo}
              resizeMode="contain"
            />

            <Text style={styles.appTitle}>ToothConnect</Text>
            <Text style={styles.appSubtitle}>Your dental care, connected.</Text>
            <View style={styles.titleLine} />
          </View>

          <View
            style={styles.registerCard}
            onLayout={event => { registerCardY.current = event.nativeEvent.layout.y; }}
          >
            <TouchableOpacity
              onPress={step === 'otp' ? handleBackToForm : handleBackToLogin}
              style={styles.backButton}
              disabled={submitting}
              accessibilityRole="button"
              accessibilityLabel={step === 'otp' ? 'Back to registration form' : 'Back to sign in'}
            >
              <Text style={styles.backButtonText}>‹</Text>
            </TouchableOpacity>

            <Text style={styles.title}>
              {step === 'form' ? 'PATIENT INFORMATION RECORD' : 'ENTER THE CODE'}
            </Text>

            <Text style={styles.subtitle}>
              {step === 'form'
                ? 'Complete your details to create an account.'
                : 'A 6-digit code was sent to your email address.'}
            </Text>

            {step === 'otp' ? <View style={styles.formDivider} /> : null}

            {step === 'form' ? (
              <>
                <Text style={styles.sectionHeading}>Section 1 - Personal Information</Text>
                <View style={styles.profileField} onLayout={event => { fieldLayoutY.current.firstName = event.nativeEvent.layout.y; }}>
                  <Text style={styles.profileLabel}>First Name *</Text>
                  <TextInput ref={ref => { fieldInputRefs.current.firstName = ref; }} style={[styles.input, (firstNameError || (nameHasError && !fieldErrors.firstName)) && styles.inputError]} value={firstName} onChangeText={setFirstName} onBlur={() => touchField('firstName')} autoCapitalize="words" maxLength={50} />
                  {firstNameError ? <Text style={styles.fieldErrorText}>{firstNameError}</Text> : null}
                </View>
                <View style={styles.profileField}>
                  <Text style={styles.profileLabel}>Middle Name</Text>
                  <TextInput style={styles.input} value={middleName} onChangeText={setMiddleName} autoCapitalize="words" maxLength={50} />
                </View>
                <View style={styles.profileField} onLayout={event => { fieldLayoutY.current.lastName = event.nativeEvent.layout.y; }}>
                  <Text style={styles.profileLabel}>Last Name *</Text>
                  <TextInput ref={ref => { fieldInputRefs.current.lastName = ref; }} style={[styles.input, (lastNameError || (nameHasError && !fieldErrors.lastName)) && styles.inputError]} value={lastName} onChangeText={setLastName} onBlur={() => touchField('lastName')} autoCapitalize="words" maxLength={50} />
                  {lastNameError ? <Text style={styles.fieldErrorText}>{lastNameError}</Text> : null}
                </View>
                {renderField('Nickname', 'nickname')}
                {renderChoice('Gender *', intake.gender, value => setIntakeValue('gender', value), ['Female', 'Male'], genderError, 'gender')}
                {renderSelectField('Civil Status', 'civil_status', { required: true, error: civilStatusError, focusKey: 'civil_status' })}
                {renderField('Suffix', 'suffix', { placeholder: 'Jr., Sr., III' })}
                {renderField('Birthday * (YYYY-MM-DD)', 'birthday', { placeholder: 'YYYY-MM-DD', error: birthdayError, validationKey: 'birthday', focusKey: 'birthday' })}
                {renderField('Age (calculated)', 'age', { placeholder: 'Calculated from birthday' })}
                {renderField('Contact Number *', 'contact_number', { keyboardType: 'phone-pad', placeholder: '+63', error: contactNumberError, validationKey: 'contact_number', focusKey: 'contact_number' })}
                {renderSelectField('Nationality', 'nationality')}
                {renderSelectField('Religion', 'religion')}
                {renderSelectField('Occupation', 'occupation')}
                {renderField('Dental Insurance', 'dental_insurance')}
                {renderField('Effective Date (YYYY-MM-DD)', 'effective_date', { placeholder: 'YYYY-MM-DD', error: effectiveDateError, validationKey: 'effective_date', focusKey: 'effective_date' })}
                {renderField('Home Address *', 'home_address', { multiline: true, error: homeAddressError, validationKey: 'home_address', focusKey: 'home_address' })}
                {renderField('Office Number', 'office_number', { keyboardType: 'phone-pad' })}
                {renderCheckOption(
                  'Minor',
                  isMinorRegistration(),
                  () => setIntakeValue('is_minor', !intake.is_minor)
                )}
                {isMinorRegistration() ? (
                  <View style={styles.nestedSection}>
                    {renderField("Parent/Guardian's Name (optional)", 'guardian_name')}
                    {renderField("Parent/Guardian's Occupation (optional)", 'guardian_occupation')}
                  </View>
                ) : null}
                {renderField('Referral', 'referral')}
                {renderField('Reason for Consultation', 'consultation_reason', { multiline: true })}

                <Text style={styles.sectionHeading}>Account Details</Text>
                <View
                  style={styles.profileField}
                  onLayout={event => { fieldLayoutY.current.email = event.nativeEvent.layout.y; }}
                >
                  <Text style={[styles.label, emailHasError && styles.labelError]}>Account Email *</Text>
                  <TextInput
                    ref={ref => { fieldInputRefs.current.email = ref; }}
                    style={[styles.input, emailHasError && styles.inputError]}
                    value={email}
                    onChangeText={value => {
                      setEmail(value);
                      setHasActiveOtpFlow(false);
                      setRemainingResendAttempts(MAX_RESEND_ATTEMPTS);
                      setRemainingOtpVerificationAttempts(MAX_OTP_VERIFICATION_ATTEMPTS);
                      setOtpCodeExhausted(false);
                      setError('');
                    }}
                    onBlur={() => touchField('email')}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoComplete="email"
                    maxLength={150}
                    placeholder="e.g. mary@gmail.com"
                    placeholderTextColor="#b8b8b8"
                  />
                  {emailFieldError ? <Text style={styles.fieldErrorText}>{emailFieldError}</Text> : null}
                </View>

                <Text style={[styles.label, branchHasError && styles.labelError]}>
                  Home Branch{branchHasError ? ' *' : ''}
                </Text>
                <View style={styles.branchPicker} onLayout={event => { fieldLayoutY.current.branch = event.nativeEvent.layout.y; }}>
                  {branchesLoading ? (
                    <Text style={styles.branchStatusText}>Loading branches...</Text>
                  ) : branchesError ? (
                    <Text style={styles.branchStatusText}>{branchesError}</Text>
                  ) : branches.length === 0 ? (
                    <Text style={styles.branchStatusText}>No branches available.</Text>
                  ) : branches.map(b => {
                    const isActive = branchId === b.id;

                    return (
                      <TouchableOpacity
                        key={b.id}
                        onPress={() => {
                          setBranchId(b.id);
                          setError('');
                        }}
                        style={[
                          styles.branchChip,
                          isActive && styles.branchChipActive,
                        ]}
                      >
                        <Text
                          style={[
                            styles.branchChipText,
                            isActive && styles.branchChipTextActive,
                          ]}
                        >
                          {b.name}
                        </Text>
                        {b.address ? (
                          <Text
                            style={[
                              styles.branchChipAddress,
                              isActive && styles.branchChipAddressActive,
                            ]}
                          >
                            {b.address}
                          </Text>
                        ) : null}
                      </TouchableOpacity>
                    );
                  })}
                </View>
                {branchError ? <Text style={styles.fieldErrorText}>{branchError}</Text> : null}

                <Text style={styles.sectionHeading}>Section 2 - Medical Assessment</Text>
                <Text style={styles.subsectionHeading}>Dental History</Text>
                {renderCheckOption(
                  'None',
                  intake.dental_history_none,
                  () => setIntakeValue('dental_history_none', !intake.dental_history_none)
                )}
                {!intake.dental_history_none ? <>
                  {renderField('Previous Dentist', 'previous_dentist')}
                  {renderField('Last Dental Visit', 'last_dental_visit', { placeholder: 'YYYY-MM-DD or approximate date' })}
                </> : null}
                <Text style={styles.subsectionHeading}>Medical History</Text>
                {renderCheckOption(
                  'No known medical history',
                  intake.no_medical_history,
                  () => setIntake(current => ({
                    ...current,
                    no_medical_history: !current.no_medical_history,
                    physician_name: '',
                    physician_specialty: '',
                    physician_office_address: '',
                    physician_office_number: '',
                    medical_history: {},
                    illness_details: '',
                    hospitalization_details: '',
                    medication_details: '',
                    tobacco_details: '',
                    womens_health: { pregnant: null, nursing: null, birth_control: null },
                  }))
                )}
                {!intake.no_medical_history ? <>
                {renderField('Name of Physician', 'physician_name')}
                {renderField('Specialty', 'physician_specialty')}
                {renderField('Physician Office Address', 'physician_office_address', { multiline: true })}
                {renderField('Physician Office Number', 'physician_office_number', { keyboardType: 'phone-pad' })}
                {renderYesNoQuestion('Are you in good health?', intake.medical_history.good_health,
                  value => setIntake(current => ({ ...current, medical_history: { ...current.medical_history, good_health: value } })))}
                {renderYesNoQuestion('Are you under medical treatment now?', intake.medical_history.under_treatment,
                  value => setIntake(current => ({ ...current, medical_history: { ...current.medical_history, under_treatment: value } })))}
                {renderYesNoQuestion('Have you had a serious illness or operation?', intake.medical_history.serious_illness,
                  value => setIntake(current => ({ ...current, medical_history: { ...current.medical_history, serious_illness: value } })))}
                {intake.medical_history.serious_illness ? renderField('If so, what illness or operation?', 'illness_details', { multiline: true }) : null}
                {renderYesNoQuestion('Have you ever been hospitalized?', intake.medical_history.hospitalized,
                  value => setIntake(current => ({ ...current, medical_history: { ...current.medical_history, hospitalized: value } })))}
                {intake.medical_history.hospitalized ? renderField('If so, when and why?', 'hospitalization_details', { multiline: true }) : null}
                {renderYesNoQuestion('Are you taking any prescription/non-prescription medication?', intake.medical_history.taking_medication,
                  value => setIntake(current => ({ ...current, medical_history: { ...current.medical_history, taking_medication: value } })))}
                {intake.medical_history.taking_medication ? renderField('Please list medications', 'medication_details', { multiline: true }) : null}
                {renderYesNoQuestion('Do you use tobacco products?', intake.medical_history.tobacco,
                  value => setIntake(current => ({ ...current, medical_history: { ...current.medical_history, tobacco: value } })))}
                {intake.medical_history.tobacco ? renderField('Please specify tobacco use', 'tobacco_details', { multiline: true }) : null}
                {renderYesNoQuestion('Do you use alcohol, cocaine, or other dangerous drugs?', intake.medical_history.substances,
                  value => setIntake(current => ({ ...current, medical_history: { ...current.medical_history, substances: value } })))}
                </> : null}
                <Text style={styles.subsectionHeading}>Allergies</Text>
                {['Local Anesthetic', 'Penicillin', 'Antibiotics', 'Sulfa drugs', 'Latex'].map(item => {
                  const checked = intake.allergies.includes(item);
                  return renderCheckOption(item, checked, () => setIntake(current => ({
                      ...current,
                      no_allergies: false,
                      allergies: checked ? current.allergies.filter(value => value !== item) : [...current.allergies, item],
                    })), `allergy-${item}`);
                })}
                {renderCheckOption(
                  'No known allergies',
                  intake.no_allergies,
                  () => setIntake(current => ({
                    ...current,
                    no_allergies: !current.no_allergies,
                    allergies: current.no_allergies ? current.allergies : [],
                    allergy_other_selected: current.no_allergies ? current.allergy_other_selected : false,
                    allergy_other: current.no_allergies ? current.allergy_other : '',
                  })),
                  'no-known-allergies'
                )}
                {renderCheckOption(
                  'Other allergy',
                  intake.allergy_other_selected,
                  () => setIntake(current => ({
                    ...current,
                    no_allergies: false,
                    allergy_other_selected: !current.allergy_other_selected,
                  })),
                  'allergy-other'
                )}
                {intake.allergy_other_selected ? renderField('Other allergies', 'allergy_other', { multiline: true }) : null}
                {!intake.no_medical_history && intake.gender === 'Female' ? <>
                  <Text style={styles.subsectionHeading}>For Women Only</Text>
                  {[
                    ['pregnant', 'Pregnant?'], ['nursing', 'Nursing?'], ['birth_control', 'Taking birth control pills?'],
                  ].map(([key, label]) => renderYesNoQuestion(
                    label,
                    intake.womens_health[key],
                    value => setIntake(current => ({ ...current, womens_health: { ...current.womens_health, [key]: value } }))
                  ))}
                </> : null}

                <Text style={styles.sectionHeading}>Section 3 - Health Condition</Text>
                {[
                  'High Blood Pressure', 'Low Blood Pressure', 'Epilepsy/Convulsions', 'AIDS/HIV', 'STD',
                  'Stomach Troubles/Ulcers', 'Fainting/Seizures', 'Rapid Weight Loss', 'Radiation Therapy',
                  'Joint Replacement/Implant', 'Heart Surgery', 'Heart Attack', 'Thyroid Problem',
                  'Heart Disease', 'Heart Murmur', 'Hepatitis/Liver Disease', 'Rheumatic Fever',
                  'Hay Fever/Allergies', 'Respiratory Problems', 'Hepatitis/Jaundice', 'Tuberculosis',
                  'Kidney Disease', 'Diabetes', 'Chest Pain', 'Stroke', 'Anemia', 'Angina', 'Asthma',
                  'Emphysema', 'Blood Diseases', 'Head Injuries', 'Arthritis/Rheumatism',
                ].map(item => {
                  const checked = intake.health_conditions.includes(item);
                  return renderCheckOption(item, checked, () => setIntake(current => ({
                      ...current,
                      health_conditions: checked ? current.health_conditions.filter(value => value !== item) : [...current.health_conditions, item],
                    })), `condition-${item}`);
                })}
                {renderCheckOption(
                  'Other health condition',
                  intake.health_condition_other_selected,
                  () => setIntakeValue('health_condition_other_selected', !intake.health_condition_other_selected),
                  'condition-other'
                )}
                {intake.health_condition_other_selected ? renderField('Other health condition', 'health_condition_other', { multiline: true }) : null}

                <Text style={[styles.label, passwordHasError && styles.labelError]}>
                  Password{passwordHasError ? ' *' : ''}
                </Text>
                <View
                  style={[styles.passwordWrapper, passwordHasError && styles.inputError]}
                  onLayout={event => { fieldLayoutY.current.password = event.nativeEvent.layout.y; }}
                >
                  <TextInput
                    ref={ref => { fieldInputRefs.current.password = ref; }}
                    style={styles.passwordInput}
                    value={password}
                    onChangeText={value => {
                      setPassword(value);
                      setError('');
                    }}
                    onBlur={() => touchField('password')}
                    secureTextEntry={!showPassword}
                    autoComplete="new-password"
                    placeholder="Letters and numbers only"
                    placeholderTextColor="#b8b8b8"
                  />

                  <TouchableOpacity
                    onPress={() => setShowPassword(!showPassword)}
                    style={styles.eyeButton}
                  >
                    <Text style={styles.eyeText}>
                      {showPassword ? 'Hide' : 'Show'}
                    </Text>
                  </TouchableOpacity>
                </View>
                {passwordFieldError ? <Text style={styles.fieldErrorText}>{passwordFieldError}</Text> : null}

                <Text style={[styles.label, confirmPasswordHasError && styles.labelError]}>
                  Confirm Password{confirmPasswordHasError ? ' *' : ''}
                </Text>
                <View
                  style={[
                    styles.passwordWrapper,
                    confirmPasswordHasError && styles.inputError,
                  ]}
                  onLayout={event => { fieldLayoutY.current.confirmPassword = event.nativeEvent.layout.y; }}
                >
                  <TextInput
                    ref={ref => { fieldInputRefs.current.confirmPassword = ref; }}
                    style={styles.passwordInput}
                    value={confirmPassword}
                    onChangeText={value => {
                      setConfirmPassword(value);
                      setError('');
                    }}
                    onBlur={() => touchField('confirmPassword')}
                    secureTextEntry={!showConfirmPassword}
                    autoComplete="new-password"
                    placeholder="Re-enter password"
                    placeholderTextColor="#b8b8b8"
                  />

                  <TouchableOpacity
                    onPress={() => setShowConfirmPassword(!showConfirmPassword)}
                    style={styles.eyeButton}
                  >
                    <Text style={styles.eyeText}>
                      {showConfirmPassword ? 'Hide' : 'Show'}
                    </Text>
                  </TouchableOpacity>
                </View>
                {confirmPasswordFieldError ? <Text style={styles.fieldErrorText}>{confirmPasswordFieldError}</Text> : null}

                {formError ? <Text style={styles.error}>{formError}</Text> : null}

                <View style={styles.termsContainer}>
                  <TouchableOpacity
                    style={[
                      styles.checkbox,
                      agreedToTerms && styles.checkboxChecked,
                    ]}
                    onPress={() => {
                      setAgreedToTerms(prev => !prev);
                      setError('');
                    }}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: agreedToTerms }}
                  >
                    {agreedToTerms && (
                      <Text style={styles.checkmark}>✓</Text>
                    )}
                  </TouchableOpacity>

                  <Text style={styles.termsText}>
                    I agree to the{' '}
                    <Text
                      style={styles.termsLink}
                      onPress={() => setTermsVisible(true)}
                    >
                      Terms and Conditions
                    </Text>
                    {' '}and{' '}
                    <Text
                      style={styles.termsLink}
                      onPress={() => setPrivacyVisible(true)}
                    >
                      Privacy Policy
                    </Text>
                  </Text>
                </View>

                <TouchableOpacity
                  style={[styles.button, submitting && styles.buttonDisabled]}
                  onPress={handleStart}
                  disabled={submitting}
                >
                  <Text style={styles.buttonText}>
                    {submitting ? 'SENDING OTP...' : 'SEND OTP'}
                  </Text>
                </TouchableOpacity>

                <View style={styles.divider} />

                <TouchableOpacity
                  onPress={() => navigation.navigate('Login')}
                  style={styles.link}
                  disabled={submitting}
                >
                  <Text style={styles.linkText}>
                    Already have an account?{' '}
                    <Text style={styles.linkHighlight}>Sign In</Text>
                  </Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                <TextInput
                  style={styles.otpInput}
                  value={code}
                  onChangeText={setCode}
                  keyboardType="number-pad"
                  maxLength={6}
                  textAlign="center"
                  placeholderTextColor="#b8b8b8"
                />

                <View style={styles.resendRow}>
                  <Text style={styles.resendQuestion}>Didn’t receive a code?</Text>

                  <TouchableOpacity
                    onPress={handleResendOtp}
                    disabled={!canResend || submitting || resendLimitReached}
                  >
                    <Text
                      style={[
                        styles.resendText,
                        (!canResend || resendLimitReached) && { opacity: 0.5 },
                      ]}
                    >
                      {resendLimitReached
                        ? 'Resend Limit Reached'
                        : canResend
                          ? `Resend Code (${remainingResendAttempts})`
                          : `Resend in ${resendTimer}s (${remainingResendAttempts})`}
                    </Text>
                  </TouchableOpacity>
                </View>

                {error ? (
                  <Text style={styles.error}>
                    {otpRedirectSeconds !== null
                      ? `Too many incorrect attempts. You will be redirected to the login page in ${otpRedirectSeconds} seconds.`
                      : error}
                  </Text>
                ) : null}

                <TouchableOpacity
                  style={[
                    styles.button,
                    (submitting || otpCodeExhausted || otpRedirectSeconds !== null) &&
                    styles.buttonDisabled,
                  ]}
                  onPress={handleVerify}
                  disabled={submitting || otpCodeExhausted || otpRedirectSeconds !== null}
                >
                  <Text style={styles.buttonText}>
                    {submitting ? 'VERIFYING...' : 'VERIFY OTP'}
                  </Text>
                </TouchableOpacity>
              </>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
      <Modal
        visible={Boolean(selectionModal)}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectionModal(null)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.selectModalContent}>
            <Text style={styles.modalTitle}>
              Select {{ nationality: 'Nationality', religion: 'Religion', occupation: 'Occupation', civil_status: 'Civil Status' }[selectionModal]}
            </Text>
            <ScrollView style={styles.modalScroll} showsVerticalScrollIndicator>
              {({
                nationality: NATIONALITY_OPTIONS,
                religion: RELIGION_OPTIONS,
                occupation: OCCUPATION_OPTIONS,
                civil_status: CIVIL_STATUS_OPTIONS,
              }[selectionModal] || []).map(option => (
                <TouchableOpacity
                  key={option}
                  style={[
                    styles.selectOption,
                    intake[selectionModal] === option && styles.selectOptionSelected,
                  ]}
                  onPress={() => {
                    setIntakeValue(selectionModal, option);
                    setSelectionModal(null);
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: intake[selectionModal] === option }}
                >
                  <Text style={[
                    styles.selectOptionText,
                    intake[selectionModal] === option && styles.selectOptionTextSelected,
                  ]}>{option}</Text>
                  {intake[selectionModal] === option ? <Text style={styles.selectOptionCheck}>✓</Text> : null}
                </TouchableOpacity>
              ))}
            </ScrollView>
            <TouchableOpacity style={styles.modalButton} onPress={() => setSelectionModal(null)}>
              <Text style={styles.modalButtonText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
      <Modal
        visible={legalModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          setTermsVisible(false);
          setPrivacyVisible(false);
        }}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>{legalModalTitle}</Text>
            <ScrollView
              style={styles.modalScroll}
              showsVerticalScrollIndicator
              contentContainerStyle={styles.modalScrollContent}
            >
              {legalLoading ? (
                <Text style={styles.modalText}>Loading...</Text>
              ) : legalError ? (
                <Text style={styles.modalText}>{legalError}</Text>
              ) : (
                <Text style={styles.modalText}>{legalModalText}</Text>
              )}
            </ScrollView>
            <TouchableOpacity
              style={styles.modalButton}
              onPress={() => {
                setTermsVisible(false);
                setPrivacyVisible(false);
              }}
              accessibilityRole="button"
            >
              <Text style={styles.modalButtonText}>Continue</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}
