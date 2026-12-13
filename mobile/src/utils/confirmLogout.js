import { Alert, Platform } from 'react-native';

export default function confirmLogout(onConfirm) {
  const title = 'Logout?';
  const message = 'Are you sure you want to logout?';
  const runLogout = () => {
    Promise.resolve().then(onConfirm).catch((error) => {
      console.error('Logout failed:', error);
    });
  };

  if (Platform.OS === 'web') {
    if (typeof globalThis.confirm === 'function' && globalThis.confirm(title + '\n\n' + message)) {
      runLogout();
    }
    return;
  }

  Alert.alert(title, message, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Logout', style: 'destructive', onPress: runLogout },
  ]);
}
