import { StyleSheet, Platform } from "react-native";

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#ffffff",
  },

  keyboardWrapper: {
    flex: 1,
  },

  scrollView: {
    flex: 1,
  },

  inner: {
    flexGrow: 1,
    justifyContent: "center",
    paddingHorizontal: 16,
    paddingTop: 24,
    paddingBottom: 140,
  },

  logoSection: {
    alignItems: "center",
    marginBottom: 18,
  },

  logo: {
    width: 125,
    height: 125,
    marginBottom: 4,
  },

  appTitle: {
    fontSize: 34,
    fontWeight: "900",
    color: "#b47a00",
    textAlign: "center",
    fontFamily: Platform.OS === "ios" ? "Georgia" : "serif",
  },

  appSubtitle: {
    fontSize: 13,
    color: "#1f1f1f",
    textAlign: "center",
    marginTop: 4,
    marginBottom: 14,
  },

  titleLine: {
    width: 195,
    height: 2,
    backgroundColor: "#c88a11",
    borderRadius: 10,
  },

  registerCard: {
    backgroundColor: "#e4cf88",
    borderTopLeftRadius: 30,
    borderTopRightRadius: 30,
    borderBottomLeftRadius: 20,
    borderBottomRightRadius: 20,
    paddingHorizontal: 18,
    paddingTop: 22,
    paddingBottom: 34,
    minHeight: 420,
    position: "relative",
  },

  backButton: {
    position: "absolute",
    top: 16,
    left: 16,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#c98904",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 10,
  },

  backButtonText: {
    color: "#ffffff",
    fontSize: 32,
    fontWeight: "900",
    lineHeight: 36,
    textAlign: "center",
  },

  title: {
    fontSize: 28,
    fontWeight: "900",
    color: "#c78300",
    textAlign: "center",
    marginTop: 4,
    marginBottom: 8,
    fontFamily: Platform.OS === "ios" ? "Georgia" : "serif",
  },

  subtitle: {
    fontSize: 12,
    color: "#1f1f1f",
    textAlign: "center",
    fontWeight: "700",
    marginBottom: 18,
  },

  formDivider: {
    height: 1.2,
    backgroundColor: "#b98212",
    marginBottom: 20,
    width: "100%",
  },

  label: {
    fontSize: 19,
    color: "#ffffff",
    fontWeight: "900",
    marginBottom: 6,
    marginTop: 10,
    fontFamily: Platform.OS === "ios" ? "Georgia" : "serif",
  },

  sectionHeading: {
    marginTop: 22,
    marginBottom: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: '#f4f7fb',
    borderWidth: 1,
    borderColor: '#d7e0ec',
    color: '#21344d',
    fontSize: 16,
    fontWeight: '800',
  },

  subsectionHeading: {
    color: '#916100',
    fontSize: 14,
    fontWeight: '800',
    marginTop: 16,
    marginBottom: 4,
  },

  profileField: {
    marginBottom: 3,
  },

  profileLabel: {
    color: '#29384b',
    fontSize: 13,
    fontWeight: '700',
    marginTop: 8,
    marginBottom: 5,
  },

  fieldErrorText: {
    color: '#a92727',
    fontSize: 12,
    fontWeight: '700',
    marginTop: 4,
    marginBottom: 3,
  },

  profileMultiline: {
    minHeight: 76,
    paddingTop: 10,
  },

  nestedSection: {
    padding: 12,
    marginTop: 6,
    borderWidth: 1,
    borderColor: '#d7e0ec',
    borderRadius: 8,
    backgroundColor: '#f8fafc',
  },

  checkOption: {
    minHeight: 46,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 7,
    borderWidth: 1,
    borderColor: '#d8dfeb',
    borderRadius: 9,
    backgroundColor: '#ffffff',
  },

  checkOptionActive: {
    borderColor: '#bf8500',
    backgroundColor: '#fff6df',
  },

  checkIndicator: {
    width: 23,
    height: 23,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 11,
    borderWidth: 1.5,
    borderColor: '#a97912',
    borderRadius: 6,
    backgroundColor: '#ffffff',
  },

  checkIndicatorActive: {
    borderColor: '#bd8000',
    backgroundColor: '#bd8000',
  },

  checkIndicatorMark: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '900',
    lineHeight: 18,
  },

  checkOptionText: {
    color: '#26374d',
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
  },

  checkOptionTextActive: {
    color: '#855b00',
    fontWeight: '700',
  },

  choiceRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 4,
  },

  choiceButton: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: '#c8d2df',
    borderRadius: 8,
    backgroundColor: '#ffffff',
  },

  smallChoice: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: '#c8d2df',
    borderRadius: 8,
    backgroundColor: '#ffffff',
  },

  choiceButtonActive: {
    borderColor: '#c98904',
    backgroundColor: '#fff3d6',
  },

  choiceText: {
    color: '#29384b',
    fontSize: 13,
    fontWeight: '700',
  },

  choiceTextActive: {
    color: '#835800',
  },

  questionRow: {
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#e7ebf0',
  },

  questionText: {
    color: '#29384b',
    fontSize: 14,
    lineHeight: 19,
    fontWeight: '600',
  },

  labelError: {
    color: "#9b2c2c",
  },

  input: {
    backgroundColor: "#ffffff",
    borderWidth: 1.5,
    borderColor: "transparent",
    borderRadius: 4,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    color: "#2f2f2f",
    marginBottom: 4,
    minHeight: 46,
  },

  selectInput: {
    minHeight: 46,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: '#d8c58a',
    backgroundColor: '#ffffff',
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  selectInputText: {
    color: '#2f2f2f',
    fontSize: 15,
  },
  selectPlaceholder: {
    color: '#8a8a8a',
  },
  selectChevron: {
    color: '#9b6b00',
    fontSize: 19,
    fontWeight: '800',
    marginLeft: 12,
  },

  inputError: {
    borderWidth: 1.5,
    borderColor: "#c62828",
  },

  passwordWrapper: {
    backgroundColor: "#ffffff",
    borderWidth: 1.5,
    borderColor: "transparent",
    borderRadius: 4,
    minHeight: 46,
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 4,
  },

  passwordInput: {
    flex: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    color: "#2f2f2f",
    minHeight: 46,
  },

  eyeButton: {
    paddingHorizontal: 12,
    height: 46,
    alignItems: "center",
    justifyContent: "center",
  },

  eyeText: {
    color: "#b77c00",
    fontSize: 12,
    fontWeight: "900",
  },

  branchPicker: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 2,
    marginBottom: 4,
  },

  branchChip: {
    backgroundColor: "#ffffff",
    borderWidth: 1.5,
    borderColor: "#c98904",
    paddingVertical: 9,
    paddingHorizontal: 14,
    borderRadius: 12,
    marginRight: 6,
    marginBottom: 8,
  },

  branchChipActive: {
    backgroundColor: "#c98904",
    borderColor: "#c98904",
  },

  branchChipText: {
    fontSize: 13,
    color: "#b77c00",
    fontWeight: "800",
  },

  branchChipTextActive: {
    color: "#ffffff",
    fontWeight: "900",
  },

  branchChipAddress: {
    fontSize: 11,
    color: "#b77c00",
    fontWeight: "500",
    marginTop: 2,
    opacity: 0.8,
  },

  branchChipAddressActive: {
    color: "#ffffff",
    opacity: 0.9,
  },

  branchStatusText: {
    backgroundColor: "#ffffff",
    borderRadius: 6,
    color: "#8a650e",
    fontSize: 13,
    fontWeight: "800",
    lineHeight: 18,
    paddingHorizontal: 12,
    paddingVertical: 10,
    width: "100%",
  },

  error: {
    backgroundColor: "#fff0f0",
    color: "#9b2c2c",
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 6,
    fontSize: 13,
    marginTop: 12,
    marginBottom: 12,
    textAlign: "center",
  },

  button: {
    backgroundColor: "#c98904",
    paddingVertical: 13,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
    width: "86%",
    marginTop: 20,
  },

  buttonDisabled: {
    opacity: 0.7,
  },

  buttonText: {
    color: "#ffffff",
    fontSize: 24,
    fontWeight: "900",
    fontFamily: Platform.OS === "ios" ? "Georgia" : "serif",
  },

  divider: {
    height: 1.2,
    backgroundColor: "#b98212",
    marginTop: 28,
    marginBottom: 14,
    width: "100%",
  },

  link: {
    alignItems: "center",
    paddingVertical: 2,
  },

  linkText: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "700",
    textAlign: "center",
  },

  linkHighlight: {
    color: "#b77c00",
    fontWeight: "900",
  },

  otpInput: {
    backgroundColor: "#ffffff",
    borderRadius: 4,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 24,
    color: "#2f2f2f",
    fontWeight: "900",
    letterSpacing: 14,
    minHeight: 54,
    marginHorizontal: 4,
    marginTop: 2,
  },

  resendRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 10,
    marginBottom: 22,
  },

  resendQuestion: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "800",
  },

  resendText: {
    color: "#b77c00",
    fontSize: 14,
    fontWeight: "900",
  },
  termsContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 16,
    marginBottom: 4,
    paddingHorizontal: 4,
  },

  checkbox: {
    width: 22,
    height: 22,
    borderWidth: 2,
    borderColor: '#b77c00',
    borderRadius: 4,
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },

  checkboxChecked: {
    backgroundColor: '#c98904',
    borderColor: '#c98904',
  },

  checkmark: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '900',
    lineHeight: 18,
  },

  termsText: {
    flex: 1,
    fontSize: 12,
    color: '#2f2f2f',
    lineHeight: 18,
  },

  termsLink: {
    color: '#9b6500',
    fontWeight: 'bold',
  },

  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalContent: {
    width: '100%',
    height: '72%',
    maxHeight: '80%',
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 20,
  },
  selectModalContent: {
    width: '100%',
    height: '72%',
    maxHeight: '80%',
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 20,
  },
  selectOption: {
    minHeight: 46,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#efe6cf',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  selectOptionSelected: {
    backgroundColor: '#fff7df',
  },
  selectOptionText: {
    color: '#2f2f2f',
    fontSize: 15,
    fontWeight: '600',
  },
  selectOptionTextSelected: {
    color: '#9b6b00',
    fontWeight: '800',
  },
  selectOptionCheck: {
    color: '#b77c00',
    fontSize: 18,
    fontWeight: '900',
  },
  modalTitle: {
    fontSize: 20,
    fontWeight: 'bold',
    color: '#2f2f2f',
    marginBottom: 16,
  },
  modalScroll: {
    flex: 1,
    minHeight: 0,
    marginBottom: 16,
  },
  modalScrollContent: {
    paddingBottom: 4,
  },
  modalText: {
    fontSize: 14,
    color: '#444444',
    lineHeight: 22,
  },
  modalButton: {
    backgroundColor: '#c98904',
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
  },
  modalButtonText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: 'bold',
  },

});

export default styles;
