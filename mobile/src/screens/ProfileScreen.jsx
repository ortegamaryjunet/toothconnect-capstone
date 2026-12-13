import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  RefreshControl,
  Modal,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Alert,
  Animated,
  Dimensions,
  Pressable,
  PanResponder,
  Image,
  Keyboard,
  ActivityIndicator,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useAuth } from "../auth/AuthContext";
import confirmLogoutPrompt from "../utils/confirmLogout";
import { getMyPatientProfile, saveMyPatientProfile } from "../api/patients";
import { getUnreadCount } from "../api/notifications";
import { formatErrorText } from "../utils/errors";
import styles from "../styles/ProfileScreen";

const NATIONALITIES = [
  "Filipino",
  "American",
  "Australian",
  "British",
  "Canadian",
  "Chinese",
  "French",
  "German",
  "Indian",
  "Indonesian",
  "Italian",
  "Japanese",
  "Korean",
  "Malaysian",
  "Singaporean",
  "Spanish",
  "Thai",
  "Vietnamese",
  "Other",
];

const CIVIL_STATUSES = [
  "Single",
  "Married",
  "Widowed",
  "Divorced",
  "Separated",
];

const RELIGIONS = [
  "Catholic",
  "Christian",
  "Islam",
  "Iglesia ni Cristo",
  "Buddhism",
  "Hinduism",
  "Other",
];

const OCCUPATIONS = [
  "Student",
  "Employed",
  "Self-employed",
  "Unemployed",
  "Homemaker",
  "Retired",
  "Other",
];

const ALLERGY_OPTIONS = [
  "Local Anesthetic",
  "Penicillin",
  "Antibiotics",
  "Sulfa drugs",
  "Latex",
];

const HEALTH_CONDITIONS = [
  "High Blood Pressure", "Low Blood Pressure", "Epilepsy/Convulsions", "AIDS/HIV", "STD",
  "Stomach Troubles/Ulcers", "Fainting/Seizures", "Rapid Weight Loss", "Radiation Therapy",
  "Joint Replacement/Implant", "Heart Surgery", "Heart Attack", "Thyroid Problem",
  "Heart Disease", "Heart Murmur", "Hepatitis/Liver Disease", "Rheumatic Fever",
  "Hay Fever/Allergies", "Respiratory Problems", "Hepatitis/Jaundice", "Tuberculosis",
  "Kidney Disease", "Diabetes", "Chest Pain", "Stroke", "Anemia", "Angina", "Asthma",
  "Emphysema", "Blood Diseases", "Head Injuries", "Arthritis/Rheumatism",
];

const PHONE_COUNTRIES = [
  { country: "PH", callingCode: "63", min: 10, max: 10, placeholder: "9123456789" },
  { country: "US", callingCode: "1", min: 10, max: 10, placeholder: "2015550123" },
  { country: "CA", callingCode: "1", min: 10, max: 10, placeholder: "4165550123" },
  { country: "GB", callingCode: "44", min: 10, max: 10, placeholder: "7123456789" },
  { country: "AU", callingCode: "61", min: 9, max: 9, placeholder: "412345678" },
  { country: "SG", callingCode: "65", min: 8, max: 8, placeholder: "81234567" },
  { country: "MY", callingCode: "60", min: 9, max: 10, placeholder: "123456789" },
  { country: "JP", callingCode: "81", min: 10, max: 10, placeholder: "9012345678" },
  { country: "KR", callingCode: "82", min: 9, max: 10, placeholder: "1012345678" },
];

const REQUIRED_PROFILE_FIELDS = [
  "birthday",
  "nationality",
  "homeAddress",
  "occupation",
  "sex",
  "contact",
  "email",
  "civilStatus",
];

const REQUIRED_FIELD_MESSAGE = "This field is required.";
const REQUIRED_PROFILE_MESSAGES = {
  birthday: "Birthday is required.",
  nationality: "Please select your nationality.",
  homeAddress: "Home address is required.",
  occupation: "Please select your occupation.",
  sex: "Please select your gender.",
  contact: "Contact number is required.",
  email: "Email address is required.",
  civilStatus: "Please select your civil status.",
};
const NO_NUMBERS_MESSAGE = "Numbers are not allowed.";
const NO_NUMBER_PROFILE_FIELDS = [
  "occupation",
  "emergencyContactName",
];

function getPhoneCountry(country) {
  return (
    PHONE_COUNTRIES.find((item) => item.country === country) ||
    PHONE_COUNTRIES[0]
  );
}

function parsePhoneForForm(value) {
  const raw = String(value || "").trim();
  const digits = raw.replace(/\D/g, "");

  if (!digits) {
    return { country: "PH", number: "" };
  }

  if (raw.startsWith("+")) {
    const matched = PHONE_COUNTRIES
      .filter((item) => digits.startsWith(item.callingCode))
      .sort((a, b) => b.callingCode.length - a.callingCode.length)[0];

    if (matched) {
      return {
        country: matched.country,
        number: digits.slice(matched.callingCode.length),
      };
    }
  }

  if (digits.startsWith("0")) {
    return {
      country: "PH",
      number: digits.slice(1),
    };
  }

  return {
    country: "PH",
    number: digits,
  };
}

function formatPhoneForApi(value, country) {
  const digits = String(value || "").replace(/\D/g, "");

  if (!digits) return "";

  const selected = getPhoneCountry(country);

  const nationalNumber =
    selected.country === "PH" && digits.startsWith("0")
      ? digits.slice(1)
      : digits;

  return `+${selected.callingCode}${nationalNumber}`;
}

function validatePhoneValue(value, country, required = true) {
  const digits = String(value || "").replace(/\D/g, "");

  if (!digits) {
    return required ? REQUIRED_FIELD_MESSAGE : "";
  }

  const selected = getPhoneCountry(country);

  if (
    digits.length < selected.min ||
    digits.length > selected.max
  ) {
    return "Contact Number does not match the selected country code";
  }

  return "";
}

function stripNumbers(value) {
  return String(value || "").replace(/[0-9]/g, "");
}

function formatDisplayDate(value) {
  if (!value) return "";

  const raw = String(value).slice(0, 10);
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);

  if (!match) return "";

  return `${match[2]}/${match[3]}/${match[1]}`;
}

function toApiDate(value) {
  const match = String(value || "").match(
    /^(\d{2})\/(\d{2})\/(\d{4})$/
  );

  if (!match) return null;

  return `${match[3]}-${match[1]}-${match[2]}`;
}

function isValidIsoDate(value) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function parseIntakeRecord(value) {
  if (!value) return {};
  if (typeof value === "object" && !Array.isArray(value)) return value;

  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

function intakeFromProfile(profile = {}) {
  const saved = parseIntakeRecord(profile.intake_data);
  const medicalStored = parseStructuredValue(profile.medical_conditions) || {};
  const allergyStored = parseStructuredValue(profile.allergies) || {};
  const medicationStored = parseStructuredValue(profile.medications) || {};
  const dentalStored = parseStructuredValue(profile.dental_history) || {};
  const oldName = String(profile.full_name || profile.name || saved.full_name || "").trim();
  const nameParts = oldName.split(/\s+/).filter(Boolean);
  const savedAllergies = saved.allergies ?? allergyStored;
  const allergyValues = Array.isArray(savedAllergies)
    ? savedAllergies
    : Array.isArray(savedAllergies?.selected)
      ? savedAllergies.selected
      : [];
  const medicalHistory = saved.medical_history || medicalStored.medicalHistory || {};
  const medication = saved.medications || medicationStored || {};
  const dental = saved.dental_history || dentalStored || {};
  const rawConditions = Array.isArray(saved.health_conditions)
    ? saved.health_conditions
    : Array.isArray(medicalStored.healthConditions)
      ? medicalStored.healthConditions
      : [];
  const otherCondition = rawConditions.find((item) => String(item).startsWith("Other: "));

  return {
    ...saved,
    first_name: saved.first_name || nameParts[0] || "",
    middle_name: saved.middle_name || (nameParts.length > 2 ? nameParts.slice(1, -1).join(" ") : ""),
    last_name: saved.last_name || (nameParts.length > 1 ? nameParts[nameParts.length - 1] : ""),
    nickname: saved.nickname || "",
    suffix: saved.suffix || "",
    religion: saved.religion || "",
    dental_insurance: saved.dental_insurance || "",
    effective_date: saved.effective_date || "",
    office_number: saved.office_number || "",
    is_minor: Boolean(saved.is_minor),
    guardian_name: saved.guardian_name || "",
    guardian_occupation: saved.guardian_occupation || "",
    referral: saved.referral || "",
    consultation_reason: saved.consultation_reason || "",
    no_medical_history: Boolean(saved.no_medical_history || medicalHistory.no_medical_history),
    medical_history: medicalHistory,
    illness_details: saved.illness_details || "",
    hospitalization_details: saved.hospitalization_details || "",
    medication_details: saved.medication_details || medication.details || "",
    tobacco_details: saved.tobacco_details || "",
    physician_name: saved.physician_name || "",
    physician_specialty: saved.physician_specialty || "",
    physician_office_address: saved.physician_office_address || "",
    physician_office_number: saved.physician_office_number || "",
    no_allergies: Boolean(saved.no_allergies),
    allergies: allergyValues,
    allergy_other_selected: Boolean(saved.allergy_other_selected || savedAllergies?.other),
    allergy_other: saved.allergy_other || savedAllergies?.other || "",
    medications: medication,
    health_conditions: rawConditions.filter((item) => !String(item).startsWith("Other: ")),
    health_condition_other_selected: Boolean(saved.health_condition_other_selected || otherCondition),
    health_condition_other: saved.health_condition_other || String(otherCondition || "").replace(/^Other:\s*/, ""),
    dental_history_none: Boolean(saved.dental_history_none || dental.none),
    previous_dentist: saved.previous_dentist || dental.previousDentist || "",
    last_dental_visit: saved.last_dental_visit || dental.lastDentalVisit || "",
    womens_health: saved.womens_health || medicalStored["women'sHealth"] || {
      pregnant: null,
      nursing: null,
      birth_control: null,
    },
  };
}

function parseStructuredValue(value) {
  if (value && typeof value === "object") return value;
  if (typeof value !== "string" || !value.trim()) return null;

  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function readableStoredValue(value, fallback) {
  const structured = parseStructuredValue(value);
  if (structured) return fallback;
  return String(value || "").trim() || fallback;
}

function formatMedicalHistory(intake, stored = {}) {
  const medical = intake.medical_history || stored.medicalHistory || {};
  if (intake.no_medical_history || medical.no_medical_history) {
    return "No medical history reported.";
  }

  const labels = [
    ["good_health", "Good health"],
    ["under_treatment", "Under medical treatment"],
    ["serious_illness", "Serious illness or operation"],
    ["hospitalized", "Previously hospitalized"],
    ["taking_medication", "Taking medication"],
    ["tobacco", "Uses tobacco"],
    ["substances", "Uses alcohol or other substances"],
  ];
  const lines = labels
    .filter(([key]) => medical[key] === true || medical[key] === false)
    .map(([key, label]) => `${label}: ${medical[key] ? "Yes" : "No"}`);

  const details = [
    ["Illness or operation", intake.illness_details],
    ["Hospitalization", intake.hospitalization_details],
    ["Medication details", intake.medication_details || intake.medications?.details],
    ["Tobacco use", intake.tobacco_details],
    ["Physician", intake.physician_name],
    ["Physician specialty", intake.physician_specialty],
    ["Physician office", intake.physician_office_address],
    ["Physician office number", intake.physician_office_number],
  ];
  details.forEach(([label, value]) => {
    if (String(value || "").trim()) lines.push(`${label}: ${String(value).trim()}`);
  });

  const conditions = intake.health_conditions || stored.healthConditions || [];
  if (Array.isArray(conditions) && conditions.length) {
    lines.push(`Health conditions: ${conditions.join(", ")}`);
  }

  const womensHealth = intake.womens_health || stored["women'sHealth"] || {};
  if (intake.gender === "Female") {
    [
      ["pregnant", "Pregnant"],
      ["nursing", "Nursing"],
      ["birth_control", "Taking birth control"],
    ].forEach(([key, label]) => {
      if (womensHealth[key] === true || womensHealth[key] === false) {
        lines.push(`${label}: ${womensHealth[key] ? "Yes" : "No"}`);
      }
    });
  }

  return lines.join("\n");
}

function formatAllergies(intake, stored) {
  const allergyData = intake.allergies ?? stored;
  const selected = Array.isArray(allergyData)
    ? allergyData
    : Array.isArray(allergyData?.selected)
      ? allergyData.selected
      : [];
  const other = Array.isArray(allergyData) ? intake.allergy_other : allergyData?.other;

  if (intake.no_allergies) return "No known allergies.";
  const values = [...selected, ...(String(other || "").trim() ? [String(other).trim()] : [])];
  return values.length ? values.join(", ") : "";
}

function formatMedications(intake, stored) {
  const medication = intake.medications || stored || {};
  const taking = medication.taking ?? intake.medical_history?.taking_medication;
  const details = String(medication.details || intake.medication_details || "").trim();

  if (taking === false) return "Not taking medication.";
  if (taking === true) return details ? `Taking medication: ${details}` : "Taking medication.";
  return "";
}

function formatDentalHistory(intake, stored) {
  const dental = stored || {};
  if (intake.dental_history_none || dental.none) return "No dental history reported.";

  const lines = [];
  const previousDentist = intake.previous_dentist || dental.previousDentist;
  const lastVisit = intake.last_dental_visit || dental.lastDentalVisit;
  if (previousDentist) lines.push(`Previous dentist: ${previousDentist}`);
  if (lastVisit) lines.push(`Last dental visit: ${lastVisit}`);
  return lines.join("\n");
}

export default function ProfileScreen({ navigation }) {
  const { user, updateUser, logout } = useAuth();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [isEditing, setIsEditing] = useState(false);
  const [nationalityModalVisible, setNationalityModalVisible] =
    useState(false);
  const [civilStatusModalVisible, setCivilStatusModalVisible] =
    useState(false);
  const [registrationSelection, setRegistrationSelection] = useState(null);
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState(null);

  const screenWidth = Dimensions.get("window").width;
  const sidebarWidth = screenWidth * 0.9;

  const sidebarTranslateX = useRef(
    new Animated.Value(-sidebarWidth)
  ).current;

  const [form, setForm] = useState({
    fullName: "",
    birthday: "",
    age: "",
    nationality: "",
    homeAddress: "",
    occupation: "",
    sex: "",
    contact: "",
    contactCountry: "PH",
    email: "",
    civilStatus: "",
    emergencyContactName: "",
    emergencyContactNumber: "",
    emergencyContactCountry: "PH",
    medicalConditions: "",
    allergies: "",
    medications: "",
    dentalHistory: "",
  });

  const [registrationIntake, setRegistrationIntake] = useState(() => intakeFromProfile());

  const originalFormRef = useRef(null);
  const originalIntakeRef = useRef(null);

  const [errors, setErrors] = useState({});
  const [touched, setTouched] = useState({});

  const [phoneCountryModal, setPhoneCountryModal] = useState({
    visible: false,
    field: "",
  });

  const profileToForm = (profile = {}) => {
    const intake = intakeFromProfile(profile);
    const medicalConditions = formatMedicalHistory(
      intake,
      parseStructuredValue(profile.medical_conditions) || {}
    );
    const allergies = formatAllergies(
      intake,
      parseStructuredValue(profile.allergies)
    );
    const medications = formatMedications(
      intake,
      parseStructuredValue(profile.medications)
    );
    const dentalHistory = formatDentalHistory(
      intake,
      parseStructuredValue(profile.dental_history)
    );
    const registeredName = [intake.first_name, intake.middle_name, intake.last_name]
      .filter(Boolean)
      .join(" ");
    const birthday = formatDisplayDate(profile.birthday || intake.birthday);
    const contactPhone = parsePhoneForForm(
      profile.contact_number || intake.contact_number
    );
    const emergencyPhone = parsePhoneForForm(
      profile.emergency_contact_number
    );

    return {
      fullName: profile.full_name || registeredName || intake.full_name || user?.name || "",
      birthday,
      age: profile.age
        ? String(profile.age)
        : String(intake.age || calculateAge(birthday)),
      nationality: profile.nationality || intake.nationality || "",
      homeAddress: profile.address || intake.home_address || "",
      occupation: profile.occupation || intake.occupation || "",
      sex: profile.sex || intake.gender || "",
      contact: contactPhone.number,
      contactCountry: contactPhone.country,
      email: profile.email || intake.email || user?.email || "",
      civilStatus: profile.civil_status || intake.civil_status || "",
      emergencyContactName:
        profile.emergency_contact_name || "",
      emergencyContactNumber: emergencyPhone.number,
      emergencyContactCountry: emergencyPhone.country,
      medicalConditions: readableStoredValue(profile.medical_conditions, medicalConditions),
      allergies: readableStoredValue(profile.allergies, allergies),
      medications: readableStoredValue(profile.medications, medications),
      dentalHistory: readableStoredValue(profile.dental_history, dentalHistory),
    };
  };

  const buildRegistrationIntake = () => {
    const firstName = registrationIntake.first_name.trim();
    const middleName = registrationIntake.middle_name.trim();
    const lastName = registrationIntake.last_name.trim();
    const noMedicalHistory = registrationIntake.no_medical_history;
    const selectedConditions = registrationIntake.health_conditions || [];

    return {
      ...registrationIntake,
      full_name: form.fullName.trim(),
      first_name: firstName,
      middle_name: middleName,
      last_name: lastName,
      email: form.email.trim().toLowerCase(),
      birthday: toApiDate(form.birthday) || "",
      age: form.age,
      contact_number: formatPhoneForApi(form.contact, form.contactCountry),
      nationality: form.nationality.trim(),
      occupation: form.occupation.trim(),
      gender: form.sex.trim(),
      civil_status: form.civilStatus.trim(),
      home_address: form.homeAddress.trim(),
      is_minor: Number(form.age) < 18 || Boolean(registrationIntake.is_minor),
      medical_history: noMedicalHistory
        ? { no_medical_history: true }
        : registrationIntake.medical_history,
      allergies: {
        selected: registrationIntake.no_allergies ? [] : registrationIntake.allergies,
        other: !registrationIntake.no_allergies && registrationIntake.allergy_other_selected
          ? registrationIntake.allergy_other.trim()
          : "",
      },
      medications: {
        taking: noMedicalHistory ? null : registrationIntake.medical_history.taking_medication,
        details: noMedicalHistory ? "" : registrationIntake.medication_details.trim(),
      },
      health_conditions: [
        ...selectedConditions,
        ...(registrationIntake.health_condition_other_selected && registrationIntake.health_condition_other.trim()
          ? [`Other: ${registrationIntake.health_condition_other.trim()}`]
          : []),
      ],
      womens_health: noMedicalHistory
        ? { pregnant: null, nursing: null, birth_control: null }
        : registrationIntake.womens_health,
    };
  };

  const formToProfile = (intakeData) => ({
    full_name: form.fullName.trim(),
    birthday: toApiDate(form.birthday),
    age: form.age ? Number(form.age) : null,
    nationality: form.nationality.trim() || null,
    address: form.homeAddress.trim(),
    occupation: form.occupation.trim() || null,
    sex: form.sex.trim() || null,
    contact_number: formatPhoneForApi(form.contact, form.contactCountry),
    email: form.email.trim().toLowerCase(),
    civil_status: form.civilStatus.trim() || null,
    emergency_contact_name: form.emergencyContactName.trim() || null,
    emergency_contact_number: form.emergencyContactNumber.trim()
      ? formatPhoneForApi(form.emergencyContactNumber, form.emergencyContactCountry)
      : null,
    medical_conditions: JSON.stringify({
      medicalHistory: intakeData.medical_history || {},
      healthConditions: intakeData.health_conditions || [],
      "women'sHealth": intakeData.womens_health || {},
    }),
    allergies: JSON.stringify(intakeData.allergies || { selected: [], other: "" }),
    medications: JSON.stringify(intakeData.medications || { taking: null, details: "" }),
    dental_history: JSON.stringify({
      none: Boolean(intakeData.dental_history_none),
      previousDentist: intakeData.previous_dentist || "",
      lastDentalVisit: intakeData.last_dental_visit || "",
    }),
    intake_data: intakeData,
  });

  async function handleRefresh() {
    setRefreshing(true);
    try {
      const profile = await getMyPatientProfile();
      const nextForm = profileToForm(profile);
      setForm(nextForm);
      originalFormRef.current = nextForm;
      const count = await getUnreadCount();
      setUnreadCount(count);
    } catch {
      // Keep the current profile visible if refresh fails.
    } finally {
      setRefreshing(false);
    }
  }

  const normalizeFormForComparison = (value = {}) => ({
    fullName: String(value.fullName || "").trim(),
    birthday: String(value.birthday || "").trim(),
    age: String(value.age || "").trim(),
    nationality: String(value.nationality || "").trim(),
    homeAddress: String(value.homeAddress || "").trim(),
    occupation: String(value.occupation || "").trim(),
    sex: String(value.sex || "").trim(),
    contact: String(value.contact || "").replace(/\D/g, ""),
    contactCountry: String(value.contactCountry || "").trim(),
    email: String(value.email || "").trim().toLowerCase(),
    civilStatus: String(value.civilStatus || "").trim(),
    emergencyContactName: String(value.emergencyContactName || "").trim(),
    emergencyContactNumber: String(value.emergencyContactNumber || "").replace(/\D/g, ""),
    emergencyContactCountry: String(value.emergencyContactCountry || "").trim(),
    medicalConditions: String(value.medicalConditions || "").trim(),
    allergies: String(value.allergies || "").trim(),
    medications: String(value.medications || "").trim(),
    dentalHistory: String(value.dentalHistory || "").trim(),
  });

  const hasProfileChanges = () => {
    if (!originalFormRef.current || !originalIntakeRef.current) {
      return true;
    }

    return JSON.stringify(normalizeFormForComparison(form)) !==
      JSON.stringify(normalizeFormForComparison(originalFormRef.current)) ||
      JSON.stringify(registrationIntake) !== JSON.stringify(originalIntakeRef.current);
  };

  useEffect(() => {
    if (isEditing && saveFeedback && hasProfileChanges()) {
      setSaveFeedback(null);
    }
  }, [form, registrationIntake, isEditing, saveFeedback]);

  function openSidebar() {
    Keyboard.dismiss();
    setSidebarOpen(true);
    sidebarTranslateX.setValue(-sidebarWidth);

    Animated.timing(sidebarTranslateX, {
      toValue: 0,
      duration: 230,
      useNativeDriver: true,
    }).start();

    getUnreadCount()
      .then(setUnreadCount)
      .catch(() => {});
  }

  function closeSidebar() {
    Animated.timing(sidebarTranslateX, {
      toValue: -sidebarWidth,
      duration: 230,
      useNativeDriver: true,
    }).start(() => {
      setSidebarOpen(false);
    });
  }

  function confirmLogout() {
    confirmLogoutPrompt(async () => {
      closeSidebar();
      await logout();
    });
  }

  const sidebarPanResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, gestureState) => {
        return (
          gestureState.dx < -10 &&
          Math.abs(gestureState.dx) >
            Math.abs(gestureState.dy)
        );
      },

      onPanResponderMove: (_, gestureState) => {
        if (gestureState.dx < 0) {
          sidebarTranslateX.setValue(
            Math.max(-sidebarWidth, gestureState.dx)
          );
        }
      },

      onPanResponderRelease: (_, gestureState) => {
        if (gestureState.dx < -80) {
          closeSidebar();
        } else {
          Animated.timing(sidebarTranslateX, {
            toValue: 0,
            duration: 180,
            useNativeDriver: true,
          }).start();
        }
      },
    })
  ).current;

  const initials = useMemo(() => {
    const parts = form.fullName
      .trim()
      .split(/\s+/);

    if (parts.length >= 2) {
      return `${parts[0][0]}${
        parts[parts.length - 1][0]
      }`.toUpperCase();
    }

    if (form.fullName.trim().length > 0) {
      return form.fullName
        .trim()[0]
        .toUpperCase();
    }

    return "U";
  }, [form.fullName]);

  const displayName =
    form.fullName?.trim() || "Patient Name";

  const patientSince = useMemo(() => {
    if (!user?.created_at) return "";

    const d = new Date(user.created_at);

    return (
      "Patient since " +
      d.toLocaleDateString("en-US", {
        month: "short",
        year: "numeric",
      })
    );
  }, [user?.created_at]);

  function validateProfileField(field, value, formValues = form) {
    const textValue = String(value || "").trim();

    if (REQUIRED_PROFILE_FIELDS.includes(field) && !textValue) {
      return REQUIRED_PROFILE_MESSAGES[field] || REQUIRED_FIELD_MESSAGE;
    }

    if ((field === "firstName" || field === "lastName") && !textValue) {
      return `${field === "firstName" ? "First" : "Last"} name is required.`;
    }

    if (NO_NUMBER_PROFILE_FIELDS.includes(field) && /\d/.test(String(value || ""))) {
      return NO_NUMBERS_MESSAGE;
    }

    if ((field === "firstName" || field === "lastName") && /\d/.test(textValue)) {
      return NO_NUMBERS_MESSAGE;
    }

    if (
      (field === "firstName" || field === "lastName") &&
      textValue &&
      !/^[A-Za-z][A-Za-z' .-]*$/.test(textValue)
    ) {
      return "Use letters, spaces, apostrophes, or hyphens only.";
    }

    if ((field === "firstName" || field === "lastName") && textValue.length > 50) {
      return "Name must be 50 characters or fewer.";
    }

    if (field === "fullName") {
      const nameParts = textValue
        .split(/\s+/)
        .filter(Boolean);

      if (
        textValue.length === 1 ||
        nameParts.length < 2
      ) {
        return "Please enter both first and last name";
      }
      if (textValue.length > 100) {
        return "Your full name must be 100 characters or fewer.";
      }
    }

    if (field === "birthday" && !calculateAge(textValue)) {
      return "Please use a valid birthday format: MM/DD/YYYY.";
    }

    if (field === "contact") {
      return validatePhoneValue(
        value,
        formValues.contactCountry,
        true
      );
    }

    if (field === "email") {
      const emailRegex =
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

      if (!emailRegex.test(textValue)) {
        return "Please enter a valid email address.";
      }
      if (textValue.length > 150) {
        return "Email must be 150 characters or fewer.";
      }
    }

    if (field === "effective_date" && textValue && !isValidIsoDate(textValue)) {
      return "Enter the effective date as YYYY-MM-DD.";
    }

    return "";
  }

  const updateField = (field, value) => {
    setForm((prev) => ({
      ...prev,
      [field]: value,
    }));

    setErrors((prev) => ({
      ...prev,
      [field]: touched[field]
        ? validateProfileField(field, value, {
            ...form,
            [field]: value,
          })
        : "",
    }));
  };

  const updateNoNumberField = (field, value) => {
    updateField(field, stripNumbers(value));
  };

  const updateRegistrationField = (field, value) => {
    const next = { ...registrationIntake, [field]: value };
    setRegistrationIntake(next);

    if (["first_name", "middle_name", "last_name"].includes(field)) {
      const fullName = [next.first_name, next.middle_name, next.last_name]
        .map((part) => String(part || "").trim())
        .filter(Boolean)
        .join(" ");
      setForm((current) => ({ ...current, fullName }));
    }

    const validationField = field === "first_name" ? "firstName" : field === "last_name" ? "lastName" : field;
    setErrors((previous) => ({
      ...previous,
      [validationField]: touched[validationField]
        ? validateProfileField(validationField, value)
        : "",
    }));
  };

  const markRegistrationFieldTouched = (field) => {
    const validationField = field === "first_name" ? "firstName" : field === "last_name" ? "lastName" : field;
    setTouched((previous) => ({ ...previous, [validationField]: true }));
    setErrors((previous) => ({
      ...previous,
      [validationField]: validateProfileField(validationField, registrationIntake[field]),
    }));
  };

  const updateMedicalAnswer = (field, value) => {
    setRegistrationIntake((previous) => ({
      ...previous,
      medical_history: { ...previous.medical_history, [field]: value },
    }));
  };

  const toggleAllergy = (item) => {
    setRegistrationIntake((previous) => {
      const selected = previous.allergies.includes(item);
      return {
        ...previous,
        no_allergies: false,
        allergies: selected
          ? previous.allergies.filter((value) => value !== item)
          : [...previous.allergies, item],
      };
    });
  };

  const toggleHealthCondition = (item) => {
    setRegistrationIntake((previous) => {
      const selected = previous.health_conditions.includes(item);
      return {
        ...previous,
        health_conditions: selected
          ? previous.health_conditions.filter((value) => value !== item)
          : [...previous.health_conditions, item],
      };
    });
  };

  const selectRegistrationOption = (field, value) => {
    if (field === "occupation") {
      updateField("occupation", value);
    } else if (field === "nationality") {
      updateField("nationality", value);
    } else if (field === "civil_status") {
      updateField("civilStatus", value);
    } else if (field === "gender") {
      updateField("sex", value);
    } else {
      updateRegistrationField(field, value);
    }
    setRegistrationSelection(null);
  };

  const updateNumberValidatedField = (field, value) => {
    setTouched((prev) => ({
      ...prev,
      [field]: true,
    }));

    setForm((prev) => ({
      ...prev,
      [field]: value,
    }));

    setErrors((prev) => ({
      ...prev,
      [field]: validateProfileField(field, value, {
        ...form,
        [field]: value,
      }),
    }));
  };

  const markFieldTouched = (field) => {
    setTouched((prev) => ({
      ...prev,
      [field]: true,
    }));

    setErrors((prev) => ({
      ...prev,
      [field]: validateProfileField(field, form[field]),
    }));
  };

  const updatePhoneField = (field, value) => {
    const digits = String(value || "").replace(
      /\D/g,
      ""
    );

    const countryField =
      field === "emergencyContactNumber"
        ? "emergencyContactCountry"
        : "contactCountry";

    const required = field === "contact";
    const country = form[countryField] || "PH";

    const error = validatePhoneValue(
      digits,
      country,
      required
    );

    setForm((prev) => ({
      ...prev,
      [field]: digits,
    }));

    setErrors((prev) => ({
      ...prev,
      [field]: field === "contact" && touched[field] ? error : "",
    }));
  };

  const updatePhoneCountry = (field, country) => {
    const phoneField =
      field === "emergencyContactCountry"
        ? "emergencyContactNumber"
        : "contact";

    const required = phoneField === "contact";

    setForm((prev) => ({
      ...prev,
      [field]: country,
    }));

    setErrors((prev) => ({
      ...prev,
      [phoneField]: phoneField === "contact" && touched[phoneField]
        ? validatePhoneValue(
            form[phoneField],
            country,
            required
          )
        : "",
    }));
  };

  const calculateAge = (birthdayValue) => {
    const cleaned = birthdayValue.trim();

    const dateRegex =
      /^(0[1-9]|1[0-2])\/(0[1-9]|[12][0-9]|3[01])\/\d{4}$/;

    if (!dateRegex.test(cleaned)) {
      return "";
    }

    const [month, day, year] = cleaned
      .split("/")
      .map(Number);

    const birthDate = new Date(
      year,
      month - 1,
      day
    );

    const isInvalidDate =
      birthDate.getFullYear() !== year ||
      birthDate.getMonth() !== month - 1 ||
      birthDate.getDate() !== day;

    if (isInvalidDate) {
      return "";
    }

    const today = new Date();

    if (birthDate > today) {
      return "";
    }

    let age =
      today.getFullYear() -
      birthDate.getFullYear();

    const hasNotHadBirthdayThisYear =
      today.getMonth() <
        birthDate.getMonth() ||
      (today.getMonth() ===
        birthDate.getMonth() &&
        today.getDate() <
          birthDate.getDate());

    if (hasNotHadBirthdayThisYear) {
      age -= 1;
    }

    return String(age);
  };

  const formatBirthdayInput = (value) => {
    const numbersOnly = value.replace(
      /\D/g,
      ""
    );

    const limited = numbersOnly.slice(0, 8);

    if (limited.length <= 2) {
      return limited;
    }

    if (limited.length <= 4) {
      return `${limited.slice(
        0,
        2
      )}/${limited.slice(2)}`;
    }

    return `${limited.slice(
      0,
      2
    )}/${limited.slice(
      2,
      4
    )}/${limited.slice(4)}`;
  };

  const handleBirthdayChange = (value) => {
    const formattedBirthday =
      formatBirthdayInput(value);

    const calculatedAge =
      calculateAge(formattedBirthday);

    setForm((prev) => ({
      ...prev,
      birthday: formattedBirthday,
      age: calculatedAge,
    }));

    setErrors((prev) => ({
      ...prev,
      birthday: touched.birthday
        ? validateProfileField("birthday", formattedBirthday, {
            ...form,
            birthday: formattedBirthday,
            age: calculatedAge,
          })
        : "",
    }));
  };

  useEffect(() => {
    let mounted = true;

    async function loadProfile() {
      setLoadingProfile(true);

      try {
        const profile =
          await getMyPatientProfile();

        if (!mounted) return;

        const nextForm =
          profileToForm(profile);
        const nextIntake = intakeFromProfile(profile);

        setForm(nextForm);
        setRegistrationIntake(nextIntake);
        originalFormRef.current =
          nextForm;
        originalIntakeRef.current = nextIntake;
      } catch (err) {
        if (!mounted) return;

        const fallback =
          profileToForm({});
        const fallbackIntake = intakeFromProfile({});

        setForm(fallback);
        setRegistrationIntake(fallbackIntake);
        originalFormRef.current =
          fallback;
        originalIntakeRef.current = fallbackIntake;

        Alert.alert(
          "Profile",
          formatErrorText(err.response?.data?.message || "Unable to load your profile right now.")
        );
      } finally {
        if (mounted) {
          setLoadingProfile(false);
        }
      }
    }

    loadProfile();

    return () => {
      mounted = false;
    };
  }, []);

  const validateForm = () => {
    const newErrors = {};

    const firstNameError = validateProfileField("firstName", registrationIntake.first_name);
    const lastNameError = validateProfileField("lastName", registrationIntake.last_name);
    if (firstNameError) newErrors.firstName = firstNameError;
    if (lastNameError) newErrors.lastName = lastNameError;

    const fullNameError = validateProfileField("fullName", form.fullName);
    if (fullNameError) newErrors.fullName = fullNameError;

    REQUIRED_PROFILE_FIELDS.forEach((field) => {
      const fieldError = validateProfileField(field, form[field]);
      if (fieldError) newErrors[field] = fieldError;
    });

    const effectiveDateError = validateProfileField("effective_date", registrationIntake.effective_date);
    if (effectiveDateError) newErrors.effective_date = effectiveDateError;

    NO_NUMBER_PROFILE_FIELDS.forEach((field) => {
      const fieldError = validateProfileField(field, form[field]);

      if (fieldError && !newErrors[field]) {
        newErrors[field] = fieldError;
      }
    });

    setErrors(newErrors);
    setTouched((prev) => ({
      ...prev,
      ...REQUIRED_PROFILE_FIELDS.reduce((next, field) => ({
        ...next,
        [field]: true,
      }), {}),
      firstName: true,
      lastName: true,
      fullName: true,
    }));

    return (
      Object.keys(newErrors).length === 0
    );
  };

  const handleEditProfile = () => {
    if (isEditing) {
      if (originalFormRef.current) {
        setForm(originalFormRef.current);
      }
      if (originalIntakeRef.current) {
        setRegistrationIntake(originalIntakeRef.current);
      }

      setErrors({});
      setTouched({});
      setNationalityModalVisible(false);
      setCivilStatusModalVisible(false);
      setRegistrationSelection(null);
      setSaveFeedback(null);
      setIsEditing(false);
      Keyboard.dismiss();

      return;
    }

    originalFormRef.current = {
      ...form,
    };
    originalIntakeRef.current = { ...registrationIntake };

    setErrors({});
    setTouched({});
    setSaveFeedback(null);
    setIsEditing(true);
  };

  const handleSaveProfile = async () => {
    if (!hasProfileChanges()) {
      setErrors({});
      setTouched({});
      setIsEditing(false);
      setSaveFeedback({
        type: "info",
        message: "No changes detected. Your profile has not been updated.",
      });
      Keyboard.dismiss();
      return;
    }

    setSaveFeedback(null);
    const isValid = validateForm();
    if (!isValid) return;

    setSavingProfile(true);

    try {
      const intakeData = buildRegistrationIntake();
      const savedProfile =
        await saveMyPatientProfile(
          formToProfile(intakeData)
        );

      const nextForm =
        profileToForm(savedProfile);
      const nextIntake = intakeFromProfile(savedProfile);

      setForm(nextForm);
      setRegistrationIntake(nextIntake);
      updateUser?.({
        name: savedProfile.full_name || nextForm.fullName,
        email: savedProfile.email || nextForm.email,
        phone: savedProfile.contact_number || savedProfile.phone || user?.phone || null,
      });
      setErrors({});
      setTouched({});
      originalFormRef.current =
        nextForm;
      originalIntakeRef.current = nextIntake;

      setIsEditing(false);
      setSaveFeedback({
        type: "success",
        message: "Profile updated successfully.",
      });
      Keyboard.dismiss();
    } catch (err) {
      if (err.response?.data?.errors) {
        const apiErrors =
          err.response.data.errors;

        setErrors((prev) => ({
          ...prev,
          fullName:
            apiErrors.full_name ||
            prev.fullName,
          email:
            apiErrors.email ||
            prev.email,
          contact:
            apiErrors.contact_number ||
            prev.contact,
          homeAddress:
            apiErrors.address ||
            prev.homeAddress,
          age:
            apiErrors.age ||
            prev.age,
          civilStatus:
            apiErrors.civil_status ||
            prev.civilStatus,
        }));
      }

      Alert.alert(
        "Unable to Save",
        formatErrorText(err.response?.data?.message || "Please check your information and try again.")
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const renderError = (field) => {
    if (!errors[field]) {
      return null;
    }

    return <Text style={styles.errorText}>{formatErrorText(errors[field])}</Text>;
  };

  const renderLabel = (label, required = false) => (
    <Text style={styles.label}>
      {label}
      {required ? (
        <Text style={styles.requiredAsterisk}> *</Text>
      ) : null}
    </Text>
  );

  const renderPhoneField = ({
    label,
    field,
    countryField,
    placeholderLabel = "Optional",
    required = false,
  }) => {
    const selectedCountry =
      getPhoneCountry(
        form[countryField]
      );

    const hasError =
      Boolean(errors[field]);

    return (
      <View style={styles.inputGroup}>
        {renderLabel(label, required)}

        <View style={styles.phoneRow}>
          <TouchableOpacity
            style={[
              styles.phoneCountryButton,
              !isEditing &&
                styles.disabledInput,
              hasError &&
                styles.inputError,
            ]}
            activeOpacity={0.8}
            disabled={!isEditing}
            onPress={() =>
              setPhoneCountryModal({
                visible: true,
                field: countryField,
              })
            }
          >
            <Text
              style={styles.phoneCountryText}
            >
              {selectedCountry.country} +
              {selectedCountry.callingCode}
            </Text>

            <Text
              style={
                styles.phoneCountryChevron
              }
            >
              v
            </Text>
          </TouchableOpacity>

          <TextInput
            style={[
              styles.input,
              styles.phoneNumberInput,
              !isEditing &&
                styles.disabledInput,
              hasError &&
                styles.inputError,
            ]}
            value={form[field]}
            onChangeText={(value) =>
              updatePhoneField(
                field,
                value
              )
            }
            placeholder={
              required
                ? selectedCountry.placeholder
                : placeholderLabel
            }
            placeholderTextColor="#A8A8A8"
            editable={isEditing}
            keyboardType="phone-pad"
            maxLength={selectedCountry.max}
            onBlur={() => markFieldTouched(field)}
          />
        </View>

        {renderError(field)}
      </View>
    );
  };

  const renderRegistrationText = (label, field, options = {}) => {
    const errorField = field === "first_name" ? "firstName" : field === "last_name" ? "lastName" : field;

    return (
      <View style={styles.inputGroup} key={field}>
        {renderLabel(label, Boolean(options.required))}
        <TextInput
          style={[
            styles.input,
            options.multiline && styles.addressInput,
            !isEditing && styles.disabledInput,
            errors[errorField] && styles.inputError,
          ]}
          value={String(registrationIntake[field] ?? "")}
          onChangeText={(value) => updateRegistrationField(field, value)}
          placeholder={options.placeholder || (options.required ? "Required" : "Optional")}
          placeholderTextColor="#A8A8A8"
          editable={isEditing}
          multiline={Boolean(options.multiline)}
          textAlignVertical={options.multiline ? "top" : "center"}
          keyboardType={options.keyboardType || "default"}
          autoCapitalize={options.autoCapitalize || "sentences"}
          maxLength={options.maxLength || 200}
          onBlur={options.validate ? () => markRegistrationFieldTouched(field) : undefined}
        />
        {renderError(errorField)}
      </View>
    );
  };

  const renderProfileCheck = (label, checked, onPress, key = label) => (
    <TouchableOpacity
      key={key}
      activeOpacity={0.8}
      disabled={!isEditing}
      onPress={onPress}
      style={[styles.profileCheckOption, checked && styles.profileCheckOptionActive, !isEditing && styles.disabledInput]}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
    >
      <View style={[styles.profileCheckBox, checked && styles.profileCheckBoxActive]}>
        {checked ? <Text style={styles.profileCheckMark}>✓</Text> : null}
      </View>
      <Text style={[styles.profileCheckText, checked && styles.profileCheckTextActive]}>{label}</Text>
    </TouchableOpacity>
  );

  const renderYesNoQuestion = (label, field) => (
    <View style={styles.profileQuestionRow} key={field}>
      <Text style={styles.profileQuestionText}>{label}</Text>
      <View style={styles.sexChoiceRow}>
        {[true, false].map((value) => {
          const selected = registrationIntake.medical_history[field] === value;
          return (
            <TouchableOpacity
              key={String(value)}
              activeOpacity={0.8}
              disabled={!isEditing}
              style={[styles.profileAnswerButton, selected && styles.sexButtonActive, !isEditing && styles.disabledChoice]}
              onPress={() => updateMedicalAnswer(field, value)}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
            >
              <Text style={[styles.sexButtonText, selected && styles.sexButtonTextActive]}>
                {value ? "Yes" : "No"}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );

  return (
    <SafeAreaView
      style={styles.safeArea}
      edges={[
        "top",
        "left",
        "right",
      ]}
    >
      <KeyboardAvoidingView
        style={styles.keyboardView}
        behavior="padding"
        keyboardVerticalOffset={
          Platform.OS === "ios" ? 0 : 20
        }
      >
        <View style={styles.mainWrapper}>
          <ScrollView
            style={styles.container}
            contentContainerStyle={
              styles.scrollContent
            }
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            nestedScrollEnabled
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor="#c98b00" colors={["#c98b00"]} />}
          >
            <View style={styles.headerCard}>
              <View style={styles.topRow}>
                <TouchableOpacity
                  activeOpacity={0.7}
                  onPress={openSidebar}
                  hitSlop={{
                    top: 12,
                    bottom: 12,
                    left: 12,
                    right: 12,
                  }}
                >
                  <Text
                    style={styles.menuIcon}
                  >
                    ☰
                  </Text>
                </TouchableOpacity>

                <Text
                  style={styles.headerTitle}
                >
                  Profile
                </Text>

                <TouchableOpacity
                  style={[
                    styles.editButton,
                    (loadingProfile ||
                      savingProfile) &&
                      styles.buttonDisabled,
                  ]}
                  activeOpacity={0.8}
                  onPress={
                    handleEditProfile
                  }
                  disabled={
                    loadingProfile ||
                    savingProfile
                  }
                  hitSlop={{
                    top: 10,
                    bottom: 10,
                    left: 10,
                    right: 10,
                  }}
                >
                  <Text
                    style={
                      styles.editButtonText
                    }
                  >
                    {isEditing
                      ? "Cancel"
                      : "Edit Profile"}
                  </Text>
                </TouchableOpacity>
              </View>

              <View style={styles.avatarBox}>
                <Text
                  style={styles.avatarText}
                >
                  {initials}
                </Text>
              </View>

              <Text
                style={styles.nameText}
              >
                {displayName}
              </Text>

              {patientSince ? (
                <Text
                  style={
                    styles.patientSince
                  }
                >
                  {patientSince}
                </Text>
              ) : null}
            </View>

            <View style={styles.formCard}>
              <Text
                style={styles.sectionTitle}
              >
                Patient Profile
              </Text>

              <View style={styles.titleLine} />

              {loadingProfile ? (
                <View
                  style={
                    styles.loadingProfile
                  }
                >
                  <ActivityIndicator color="#B77A00" />

                  <Text
                    style={
                      styles.loadingProfileText
                    }
                  >
                    Loading profile...
                  </Text>
                </View>
              ) : null}

              <Text style={styles.profileSectionHeading}>Section 1 - Personal Information</Text>
              {renderRegistrationText("First Name *", "first_name", { required: true, validate: true, autoCapitalize: "words", maxLength: 50 })}
              {renderRegistrationText("Middle Name", "middle_name", { autoCapitalize: "words", maxLength: 50 })}
              {renderRegistrationText("Last Name *", "last_name", { required: true, validate: true, autoCapitalize: "words", maxLength: 50 })}
              {renderError("fullName")}
              {renderRegistrationText("Nickname", "nickname", { autoCapitalize: "words", maxLength: 50 })}
              {renderRegistrationText("Suffix", "suffix", { placeholder: "Jr., Sr., III" })}

              <View style={styles.row}>
                <View
                  style={
                    styles.halfInputGroup
                  }
                >
                  {renderLabel("Birthday", true)}

                  <TextInput
                    style={[
                      styles.input,
                      !isEditing &&
                        styles.disabledInput,
                      errors.birthday &&
                        styles.inputError,
                    ]}
                    value={form.birthday}
                    onChangeText={
                      handleBirthdayChange
                    }
                    placeholder="MM/DD/YYYY"
                    placeholderTextColor="#A8A8A8"
                    editable={isEditing}
                    keyboardType="number-pad"
                    maxLength={10}
                    onBlur={() =>
                      markFieldTouched("birthday")
                    }
                  />

                  {renderError(
                    "birthday"
                  )}
                </View>

                <View
                  style={
                    styles.halfInputGroup
                  }
                >
                  <Text
                    style={styles.label}
                  >
                    Age
                  </Text>

                  <TextInput
                    style={[
                      styles.input,
                      styles.disabledInput,
                    ]}
                    value={form.age}
                    placeholder="Auto"
                    placeholderTextColor="#A8A8A8"
                    editable={false}
                  />
                </View>
              </View>

              <View style={styles.inputGroup}>
                {renderLabel("Nationality", true)}

                <TouchableOpacity
                  activeOpacity={0.8}
                  disabled={!isEditing}
                  style={[
                    styles.input,
                    styles.dropdownInput,
                    !isEditing &&
                      styles.disabledInput,
                    errors.nationality &&
                      styles.inputError,
                  ]}
                  onPress={() => {
                    markFieldTouched("nationality");
                    setNationalityModalVisible(
                      true
                    );
                  }}
                >
                  <Text
                    style={[
                      styles.dropdownText,
                      !form.nationality &&
                        styles.placeholderText,
                    ]}
                  >
                    {form.nationality ||
                      "Select nationality"}
                  </Text>

                  <Text
                    style={
                      styles.dropdownArrow
                    }
                  >
                    ⌄
                  </Text>
                </TouchableOpacity>

                {renderError(
                  "nationality"
                )}
              </View>

              <View style={styles.inputGroup}>
                {renderLabel("Religion")}
                <TouchableOpacity
                  activeOpacity={0.8}
                  disabled={!isEditing}
                  style={[styles.input, styles.dropdownInput, !isEditing && styles.disabledInput]}
                  onPress={() => setRegistrationSelection("religion")}
                >
                  <Text style={[styles.dropdownText, !registrationIntake.religion && styles.placeholderText]}>
                    {registrationIntake.religion || "Select religion"}
                  </Text>
                  <Text style={styles.dropdownArrow}>v</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.inputGroup}>
                {renderLabel("Home Address", true)}

                <TextInput
                  style={[
                    styles.input,
                    styles.addressInput,
                    !isEditing &&
                      styles.disabledInput,
                    errors.homeAddress &&
                      styles.inputError,
                  ]}
                  value={form.homeAddress}
                  onChangeText={(value) =>
                    updateField(
                      "homeAddress",
                      value
                    )
                  }
                  placeholder="Enter complete home address"
                  placeholderTextColor="#A8A8A8"
                  editable={isEditing}
                  multiline
                  textAlignVertical="top"
                  onBlur={() =>
                    markFieldTouched("homeAddress")
                  }
                />

                {renderError(
                  "homeAddress"
                )}
              </View>

              <View style={styles.row}>
                <View
                  style={
                    styles.halfInputGroup
                  }
                >
                  {renderLabel("Occupation", true)}
                  <TouchableOpacity
                    activeOpacity={0.8}
                    disabled={!isEditing}
                    style={[styles.input, styles.dropdownInput, !isEditing && styles.disabledInput, errors.occupation && styles.inputError]}
                    onPress={() => {
                      markFieldTouched("occupation");
                      setRegistrationSelection("occupation");
                    }}
                  >
                    <Text style={[styles.dropdownText, !form.occupation && styles.placeholderText]}>
                      {form.occupation || "Select occupation"}
                    </Text>
                    <Text style={styles.dropdownArrow}>v</Text>
                  </TouchableOpacity>

                  {renderError(
                    "occupation"
                  )}
                </View>

                <View
                  style={
                    styles.halfInputGroup
                  }
                >
                  {renderLabel("Gender", true)}

                  <View
                    style={
                      styles.sexChoiceRow
                    }
                  >
                    <TouchableOpacity
                      activeOpacity={0.8}
                      disabled={!isEditing}
                      style={[
                        styles.sexButton,
                        form.sex ===
                          "Male" &&
                          styles.sexButtonActive,
                        !isEditing &&
                          form.sex !==
                            "Male" &&
                          styles.disabledChoice,
                        errors.sex &&
                          styles.inputError,
                      ]}
                      onPress={() => {
                        markFieldTouched("sex");
                        updateField(
                          "sex",
                          "Male"
                        );
                      }}
                    >
                      <Text
                        style={[
                          styles.sexButtonText,
                          form.sex ===
                            "Male" &&
                            styles.sexButtonTextActive,
                        ]}
                      >
                        Male
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      activeOpacity={0.8}
                      disabled={!isEditing}
                      style={[
                        styles.sexButton,
                        form.sex ===
                          "Female" &&
                          styles.sexButtonActive,
                        !isEditing &&
                          form.sex !==
                            "Female" &&
                          styles.disabledChoice,
                        errors.sex &&
                          styles.inputError,
                      ]}
                      onPress={() => {
                        markFieldTouched("sex");
                        updateField(
                          "sex",
                          "Female"
                        );
                      }}
                    >
                      <Text
                        style={[
                          styles.sexButtonText,
                          form.sex ===
                            "Female" &&
                            styles.sexButtonTextActive,
                        ]}
                      >
                        Female
                      </Text>
                    </TouchableOpacity>
                  </View>

                  {renderError("sex")}
                </View>
              </View>

              {renderPhoneField({
                label: "Contact",
                field: "contact",
                countryField:
                  "contactCountry",
                required: true,
              })}

              <Text style={styles.profileSectionHeading}>Account Details</Text>
              <View style={styles.inputGroup}>
                {renderLabel("Email", true)}

                <TextInput
                  style={[
                    styles.input,
                    !isEditing &&
                      styles.disabledInput,
                    errors.email &&
                      styles.inputError,
                  ]}
                  value={form.email}
                  onChangeText={(value) =>
                    updateField(
                      "email",
                      value
                    )
                  }
                  placeholder="Enter email address"
                  placeholderTextColor="#A8A8A8"
                  editable={isEditing}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  maxLength={150}
                  onBlur={() =>
                    markFieldTouched("email")
                  }
                />

                {renderError("email")}
              </View>

              <View style={styles.inputGroup}>
                {renderLabel("Home Branch")}
                <TextInput
                  style={[styles.input, styles.disabledInput]}
                  value={user?.home_branch_city || "Not set"}
                  editable={false}
                />
              </View>

              <View style={styles.inputGroup}>
                {renderLabel("Civil Status", true)}

                <TouchableOpacity
                  activeOpacity={0.8}
                  disabled={!isEditing}
                  style={[
                    styles.input,
                    styles.dropdownInput,
                    !isEditing &&
                      styles.disabledInput,
                    errors.civilStatus &&
                      styles.inputError,
                  ]}
                  onPress={() => {
                    markFieldTouched("civilStatus");
                    setCivilStatusModalVisible(
                      true
                    );
                  }}
                >
                  <Text
                    style={[
                      styles.dropdownText,
                      !form.civilStatus &&
                        styles.placeholderText,
                    ]}
                  >
                    {form.civilStatus ||
                      "Select civil status"}
                  </Text>

                  <Text
                    style={
                      styles.dropdownArrow
                    }
                  >
                    ⌄
                  </Text>
                </TouchableOpacity>

                {renderError(
                  "civilStatus"
                )}
              </View>

              {renderRegistrationText("Dental Insurance", "dental_insurance")}
              {renderRegistrationText("Effective Date (YYYY-MM-DD)", "effective_date", { placeholder: "Optional", validate: true })}
              {renderError("effective_date")}
              {renderRegistrationText("Office Number", "office_number", { keyboardType: "phone-pad" })}
              {renderProfileCheck(
                "Minor",
                Number(form.age) < 18 || registrationIntake.is_minor,
                () => updateRegistrationField("is_minor", !registrationIntake.is_minor),
                "minor-registration"
              )}
              {(Number(form.age) < 18 || registrationIntake.is_minor) ? (
                <View style={styles.profileNestedSection}>
                  {renderRegistrationText("Parent/Guardian's Name (optional)", "guardian_name")}
                  {renderRegistrationText("Parent/Guardian's Occupation (optional)", "guardian_occupation")}
                </View>
              ) : null}
              {renderRegistrationText("Referral", "referral")}
              {renderRegistrationText("Reason for Consultation", "consultation_reason", { multiline: true })}

              <View style={styles.inputGroup}>
                <Text style={styles.label}>
                  Emergency Contact Name
                </Text>

                <TextInput
                  style={[
                    styles.input,
                    !isEditing &&
                      styles.disabledInput,
                    errors.emergencyContactName &&
                      styles.inputError,
                  ]}
                  value={
                    form.emergencyContactName
                  }
                  onChangeText={(value) =>
                    updateNumberValidatedField(
                      "emergencyContactName",
                      value
                    )
                  }
                  placeholder="Optional"
                  placeholderTextColor="#A8A8A8"
                  editable={isEditing}
                  onBlur={() =>
                    markFieldTouched("emergencyContactName")
                  }
                />
                {renderError(
                  "emergencyContactName"
                )}
              </View>

              {renderPhoneField({
                label:
                  "Emergency Contact Number",
                field:
                  "emergencyContactNumber",
                countryField:
                  "emergencyContactCountry",
              })}

              <Text style={styles.profileSectionHeading}>Section 2 - Medical Assessment</Text>
              <Text style={styles.profileSubsectionHeading}>Dental History</Text>
              {renderProfileCheck(
                "None",
                registrationIntake.dental_history_none,
                () => setRegistrationIntake((previous) => ({
                  ...previous,
                  dental_history_none: !previous.dental_history_none,
                  previous_dentist: previous.dental_history_none ? previous.previous_dentist : "",
                  last_dental_visit: previous.dental_history_none ? previous.last_dental_visit : "",
                })),
                "dental-history-none"
              )}
              {!registrationIntake.dental_history_none ? (
                <>
                  {renderRegistrationText("Previous Dentist", "previous_dentist")}
                  {renderRegistrationText("Last Dental Visit", "last_dental_visit", { placeholder: "YYYY-MM-DD or approximate date" })}
                </>
              ) : null}

              <Text style={styles.profileSubsectionHeading}>Medical History</Text>
              {renderProfileCheck(
                "No known medical history",
                registrationIntake.no_medical_history,
                () => setRegistrationIntake((previous) => ({
                  ...previous,
                  no_medical_history: !previous.no_medical_history,
                  physician_name: "",
                  physician_specialty: "",
                  physician_office_address: "",
                  physician_office_number: "",
                  medical_history: {},
                  illness_details: "",
                  hospitalization_details: "",
                  medication_details: "",
                  tobacco_details: "",
                  womens_health: { pregnant: null, nursing: null, birth_control: null },
                })),
                "no-medical-history"
              )}
              {!registrationIntake.no_medical_history ? (
                <>
                  {renderRegistrationText("Name of Physician", "physician_name")}
                  {renderRegistrationText("Specialty", "physician_specialty")}
                  {renderRegistrationText("Physician Office Address", "physician_office_address", { multiline: true })}
                  {renderRegistrationText("Physician Office Number", "physician_office_number", { keyboardType: "phone-pad" })}
                  {renderYesNoQuestion("Are you in good health?", "good_health")}
                  {renderYesNoQuestion("Are you under medical treatment now?", "under_treatment")}
                  {renderYesNoQuestion("Have you had a serious illness or operation?", "serious_illness")}
                  {registrationIntake.medical_history.serious_illness
                    ? renderRegistrationText("If so, what illness or operation?", "illness_details", { multiline: true })
                    : null}
                  {renderYesNoQuestion("Have you ever been hospitalized?", "hospitalized")}
                  {registrationIntake.medical_history.hospitalized
                    ? renderRegistrationText("If so, when and why?", "hospitalization_details", { multiline: true })
                    : null}
                  {renderYesNoQuestion("Are you taking any prescription/non-prescription medication?", "taking_medication")}
                  {registrationIntake.medical_history.taking_medication
                    ? renderRegistrationText("Please list medications", "medication_details", { multiline: true })
                    : null}
                  {renderYesNoQuestion("Do you use tobacco products?", "tobacco")}
                  {registrationIntake.medical_history.tobacco
                    ? renderRegistrationText("Please specify tobacco use", "tobacco_details", { multiline: true })
                    : null}
                  {renderYesNoQuestion("Do you use alcohol, cocaine, or other dangerous drugs?", "substances")}
                  {form.sex === "Female" ? (
                    <>
                      <Text style={styles.profileSubsectionHeading}>For Women Only</Text>
                      {[["pregnant", "Pregnant?"], ["nursing", "Nursing?"], ["birth_control", "Taking birth control pills?"]].map(([field, label]) => (
                        <View style={styles.profileQuestionRow} key={field}>
                          <Text style={styles.profileQuestionText}>{label}</Text>
                          <View style={styles.sexChoiceRow}>
                            {[true, false].map((value) => {
                              const selected = registrationIntake.womens_health[field] === value;
                              return (
                                <TouchableOpacity
                                  key={String(value)}
                                  activeOpacity={0.8}
                                  disabled={!isEditing}
                                  style={[styles.profileAnswerButton, selected && styles.sexButtonActive]}
                                  onPress={() => setRegistrationIntake((previous) => ({
                                    ...previous,
                                    womens_health: { ...previous.womens_health, [field]: value },
                                  }))}
                                >
                                  <Text style={[styles.sexButtonText, selected && styles.sexButtonTextActive]}>{value ? "Yes" : "No"}</Text>
                                </TouchableOpacity>
                              );
                            })}
                          </View>
                        </View>
                      ))}
                    </>
                  ) : null}
                </>
              ) : null}

              <Text style={styles.profileSubsectionHeading}>Allergies</Text>
              {ALLERGY_OPTIONS.map((item) => renderProfileCheck(
                item,
                registrationIntake.allergies.includes(item),
                () => toggleAllergy(item),
                `allergy-${item}`
              ))}
              {renderProfileCheck(
                "No known allergies",
                registrationIntake.no_allergies,
                () => setRegistrationIntake((previous) => ({
                  ...previous,
                  no_allergies: !previous.no_allergies,
                  allergies: previous.no_allergies ? previous.allergies : [],
                  allergy_other_selected: previous.no_allergies ? previous.allergy_other_selected : false,
                  allergy_other: previous.no_allergies ? previous.allergy_other : "",
                })),
                "no-known-allergies"
              )}
              {renderProfileCheck(
                "Other allergy",
                registrationIntake.allergy_other_selected,
                () => setRegistrationIntake((previous) => ({
                  ...previous,
                  no_allergies: false,
                  allergy_other_selected: !previous.allergy_other_selected,
                })),
                "allergy-other"
              )}
              {registrationIntake.allergy_other_selected
                ? renderRegistrationText("Other allergies", "allergy_other", { multiline: true })
                : null}

              <Text style={styles.profileSectionHeading}>Section 3 - Health Condition</Text>
              {HEALTH_CONDITIONS.map((item) => renderProfileCheck(
                item,
                registrationIntake.health_conditions.includes(item),
                () => toggleHealthCondition(item),
                `condition-${item}`
              ))}
              {renderProfileCheck(
                "Other health condition",
                registrationIntake.health_condition_other_selected,
                () => updateRegistrationField(
                  "health_condition_other_selected",
                  !registrationIntake.health_condition_other_selected
                ),
                "condition-other"
              )}
              {registrationIntake.health_condition_other_selected
                ? renderRegistrationText("Other health condition", "health_condition_other", { multiline: true })
                : null}

              {isEditing ? (
                <TouchableOpacity
                  style={[
                    styles.saveButton,
                    savingProfile &&
                      styles.buttonDisabled,
                  ]}
                  activeOpacity={0.85}
                  onPress={
                    handleSaveProfile
                  }
                  disabled={savingProfile}
                >
                  <Text
                    style={
                      styles.saveButtonText
                    }
                  >
                    {savingProfile
                      ? "Saving..."
                      : "Save Profile"}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </ScrollView>

          {sidebarOpen ? (
            <View
              style={[
                styles.sidebarOverlay,
                {
                  pointerEvents:
                    "box-none",
                },
              ]}
            >
              <Pressable
                style={styles.darkBackdrop}
                onPress={closeSidebar}
              />

              <Animated.View
                style={[
                  styles.sidebar,
                  {
                    width: sidebarWidth,
                    transform: [
                      {
                        translateX:
                          sidebarTranslateX,
                      },
                    ],
                  },
                ]}
                {...sidebarPanResponder.panHandlers}
              >
                <View
                  style={
                    styles.profileSection
                  }
                >
                  <View
                    style={
                      styles.sidebarAvatarBox
                    }
                  >
                    <Text
                      style={
                        styles.sidebarAvatarText
                      }
                    >
                      {initials}
                    </Text>
                  </View>

                  <View
                    style={
                      styles.profileTextArea
                    }
                  >
                    <Text
                      style={
                        styles.profileName
                      }
                    >
                      {displayName}
                    </Text>

                    <Text
                      style={
                        styles.profileBranch
                      }
                    >
                      {user?.home_branch_city ??
                        "Dental Clinic"}
                    </Text>
                  </View>
                </View>

                <View
                  style={
                    styles.sidebarLine
                  }
                />

                <View
                  style={styles.menuList}
                >
                  <TouchableOpacity
                    style={styles.menuItem}
                    onPress={() => {
                      closeSidebar();

                      setTimeout(() => {
                        navigation.navigate(
                          "Home"
                        );
                      }, 240);
                    }}
                  >
                    <Image
                      source={require("../../assets/images/home.png")}
                      style={
                        styles.sidebarIcon
                      }
                      resizeMode="contain"
                    />

                    <Text
                      style={styles.menuText}
                    >
                      Home
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[
                      styles.menuItem,
                      styles.activeMenuItem,
                    ]}
                    onPress={
                      closeSidebar
                    }
                  >
                    <Image
                      source={require("../../assets/images/profile.png")}
                      style={
                        styles.sidebarIcon
                      }
                      resizeMode="contain"
                    />

                    <Text
                      style={[
                        styles.menuText,
                        styles.activeMenuText,
                      ]}
                    >
                      Profile
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.menuItem}
                    onPress={() => {
                      closeSidebar();

                      setTimeout(() => {
                        navigation.navigate(
                          "MessagesList"
                        );
                      }, 240);
                    }}
                  >
                    <Image
                      source={require("../../assets/images/message.png")}
                      style={
                        styles.sidebarIcon
                      }
                      resizeMode="contain"
                    />

                    <Text
                      style={styles.menuText}
                    >
                      Message
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.menuItem}
                    onPress={() => {
                      closeSidebar();

                      setTimeout(() => {
                        navigation.navigate(
                          "Appointments"
                        );
                      }, 240);
                    }}
                  >
                    <Image
                      source={require("../../assets/images/appointment.png")}
                      style={
                        styles.sidebarIcon
                      }
                      resizeMode="contain"
                    />

                    <Text
                      style={styles.menuText}
                    >
                      Appointments
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.menuItem}
                    onPress={() => {
                      closeSidebar();

                      setTimeout(() => {
                        navigation.navigate(
                          "Records"
                        );
                      }, 240);
                    }}
                  >
                    <Image
                      source={require("../../assets/images/records.png")}
                      style={
                        styles.sidebarIcon
                      }
                      resizeMode="contain"
                    />

                    <Text
                      style={styles.menuText}
                    >
                      History
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.menuItem}
                    onPress={() => {
                      closeSidebar();

                      setTimeout(() => {
                        navigation.navigate(
                          "DentalTreatmentPlan"
                        );
                      }, 240);
                    }}
                  >
                    <Image
                      source={require("../../assets/images/records.png")}
                      style={
                        styles.sidebarIcon
                      }
                      resizeMode="contain"
                    />

                    <Text
                      style={styles.menuText}
                    >
                      Treatment Plan
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.menuItem}
                    onPress={() => {
                      closeSidebar();

                      setTimeout(() => {
                        navigation.navigate(
                          "Notifications"
                        );
                      }, 240);
                    }}
                  >
                    <View
                      style={{
                        position:
                          "relative",
                        marginRight: 16,
                      }}
                    >
                      <Image
                        source={require("../../assets/images/notification-bell.png")}
                        style={[
                          styles.sidebarIcon,
                          {
                            marginRight: 0,
                          },
                        ]}
                        resizeMode="contain"
                      />

                      {unreadCount > 0 && (
                        <View
                          style={{
                            position:
                              "absolute",
                            top: -4,
                            right: -4,
                            backgroundColor:
                              "#e53e3e",
                            borderRadius: 999,
                            paddingHorizontal: 4,
                            paddingVertical: 1,
                            minWidth: 16,
                            alignItems:
                              "center",
                          }}
                        >
                          <Text
                            style={{
                              color:
                                "#fff",
                              fontSize: 9,
                              fontWeight:
                                "700",
                            }}
                          >
                            {unreadCount >
                            9
                              ? "9+"
                              : unreadCount}
                          </Text>
                        </View>
                      )}
                    </View>

                    <Text
                      style={styles.menuText}
                    >
                      Notifications
                    </Text>
                  </TouchableOpacity>
                </View>

                <View
                  style={
                    styles.signOutSection
                  }
                >
                  <View
                    style={
                      styles.sidebarLine
                    }
                  />

                  <TouchableOpacity
                    style={
                      styles.signOutButton
                    }
                    onPress={
                      confirmLogout
                    }
                  >
                    <Image
                      source={require("../../assets/images/logout.png")}
                      style={
                        styles.sidebarIcon
                      }
                      resizeMode="contain"
                    />

                    <Text
                      style={
                        styles.signOutText
                      }
                    >
                      Sign Out
                    </Text>
                  </TouchableOpacity>
                </View>
              </Animated.View>
            </View>
          ) : null}
        </View>

        <Modal
          visible={
            nationalityModalVisible
          }
          transparent
          animationType="fade"
          onRequestClose={() =>
            setNationalityModalVisible(
              false
            )
          }
        >
          <View
            style={styles.modalOverlay}
          >
            <View
              style={styles.modalCard}
            >
              <Text
                style={styles.modalTitle}
              >
                Select Nationality
              </Text>

              <FlatList
                data={NATIONALITIES}
                keyExtractor={(item) =>
                  item
                }
                showsVerticalScrollIndicator={
                  false
                }
                renderItem={({
                  item,
                }) => (
                  <TouchableOpacity
                    style={
                      styles.nationalityOption
                    }
                    activeOpacity={0.7}
                    onPress={() => {
                      updateField(
                        "nationality",
                        item
                      );

                      setNationalityModalVisible(
                        false
                      );
                    }}
                  >
                    <Text
                      style={
                        styles.nationalityOptionText
                      }
                    >
                      {item}
                    </Text>
                  </TouchableOpacity>
                )}
              />

              <TouchableOpacity
                style={
                  styles.modalCloseButton
                }
                activeOpacity={0.8}
                onPress={() =>
                  setNationalityModalVisible(
                    false
                  )
                }
              >
                <Text
                  style={
                    styles.modalCloseButtonText
                  }
                >
                  Cancel
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>

        <Modal
          visible={
            civilStatusModalVisible
          }
          transparent
          animationType="fade"
          onRequestClose={() =>
            setCivilStatusModalVisible(
              false
            )
          }
        >
          <View
            style={styles.modalOverlay}
          >
            <View
              style={styles.modalCard}
            >
              <Text
                style={styles.modalTitle}
              >
                Select Civil Status
              </Text>

              <FlatList
                data={CIVIL_STATUSES}
                keyExtractor={(item) =>
                  item
                }
                showsVerticalScrollIndicator={
                  false
                }
                renderItem={({
                  item,
                }) => (
                  <TouchableOpacity
                    style={
                      styles.nationalityOption
                    }
                    activeOpacity={0.7}
                    onPress={() => {
                      updateField(
                        "civilStatus",
                        item
                      );

                      setCivilStatusModalVisible(
                        false
                      );
                    }}
                  >
                    <Text
                      style={
                        styles.nationalityOptionText
                      }
                    >
                      {item}
                    </Text>
                  </TouchableOpacity>
                )}
              />

              <TouchableOpacity
                style={
                  styles.modalCloseButton
                }
                activeOpacity={0.8}
                onPress={() =>
                  setCivilStatusModalVisible(
                    false
                  )
                }
              >
                <Text
                  style={
                    styles.modalCloseButtonText
                  }
                >
                  Cancel
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>

        <Modal
          visible={Boolean(registrationSelection)}
          transparent
          animationType="fade"
          onRequestClose={() => setRegistrationSelection(null)}
        >
          <View style={styles.modalOverlay}>
            <View style={styles.modalCard}>
              <Text style={styles.modalTitle}>
                Select {{ religion: "Religion", occupation: "Occupation" }[registrationSelection] || "Option"}
              </Text>
              <FlatList
                data={{ religion: RELIGIONS, occupation: OCCUPATIONS }[registrationSelection] || []}
                keyExtractor={(item) => item}
                showsVerticalScrollIndicator={false}
                renderItem={({ item }) => (
                  <TouchableOpacity
                    style={styles.nationalityOption}
                    activeOpacity={0.7}
                    onPress={() => selectRegistrationOption(registrationSelection, item)}
                  >
                    <Text style={styles.nationalityOptionText}>{item}</Text>
                  </TouchableOpacity>
                )}
              />
              <TouchableOpacity
                style={styles.modalCloseButton}
                activeOpacity={0.8}
                onPress={() => setRegistrationSelection(null)}
              >
                <Text style={styles.modalCloseButtonText}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>

        <Modal
          visible={
            phoneCountryModal.visible
          }
          transparent
          animationType="fade"
          onRequestClose={() =>
            setPhoneCountryModal({
              visible: false,
              field: "",
            })
          }
        >
          <View
            style={styles.modalOverlay}
          >
            <View
              style={styles.modalCard}
            >
              <Text
                style={styles.modalTitle}
              >
                Select Country Code
              </Text>

              <FlatList
                data={PHONE_COUNTRIES}
                keyExtractor={(item) =>
                  item.country
                }
                showsVerticalScrollIndicator={
                  false
                }
                renderItem={({
                  item,
                }) => (
                  <TouchableOpacity
                    style={
                      styles.nationalityOption
                    }
                    activeOpacity={0.7}
                    onPress={() => {
                      if (
                        phoneCountryModal.field
                      ) {
                        updatePhoneCountry(
                          phoneCountryModal.field,
                          item.country
                        );
                      }

                      setPhoneCountryModal({
                        visible: false,
                        field: "",
                      });
                    }}
                  >
                    <Text
                      style={
                        styles.nationalityOptionText
                      }
                    >
                      {item.country} +
                      {item.callingCode}
                    </Text>
                  </TouchableOpacity>
                )}
              />

              <TouchableOpacity
                style={
                  styles.modalCloseButton
                }
                activeOpacity={0.8}
                onPress={() =>
                  setPhoneCountryModal({
                    visible: false,
                    field: "",
                  })
                }
              >
                <Text
                  style={
                    styles.modalCloseButtonText
                  }
                >
                  Cancel
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>

        <Modal
          visible={Boolean(saveFeedback)}
          transparent
          animationType="fade"
          onRequestClose={() => setSaveFeedback(null)}
        >
          {saveFeedback ? (
            <View style={styles.profileSaveModalOverlay}>
              <View
                accessibilityRole="alert"
                style={[
                  styles.profileSaveFeedback,
                  saveFeedback.type === "success"
                    ? styles.profileSaveFeedbackSuccess
                    : styles.profileSaveFeedbackInfo,
                ]}
              >
                <Text
                  style={[
                    styles.profileSaveFeedbackText,
                    saveFeedback.type === "success"
                      ? styles.profileSaveFeedbackSuccessText
                      : styles.profileSaveFeedbackInfoText,
                  ]}
                >
                  {saveFeedback.message}
                </Text>
                <TouchableOpacity
                  style={styles.profileSaveModalButton}
                  activeOpacity={0.85}
                  onPress={() => setSaveFeedback(null)}
                >
                  <Text style={styles.profileSaveModalButtonText}>OK</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : null}
        </Modal>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
