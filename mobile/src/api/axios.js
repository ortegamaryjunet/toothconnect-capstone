import axios from 'axios';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import logger from '../utils/logger';

const API_BASE_URL = (process.env.EXPO_PUBLIC_API_URL || '').replace(/[\\/]+$/, '');

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'X-App-OS': Platform.OS === 'ios' ? 'iOS' : 'Android',
  },
});

let accessToken = null;
let refreshPromise = null;
let onAuthChange = () => {};

export function setAccessToken(token) {
  accessToken = token;
}

export function getAccessToken() {
  return accessToken;
}

export function setOnAuthChange(callback) {
  onAuthChange = typeof callback === 'function' ? callback : () => {};
}

export async function saveRefreshToken(token) {
  if (Platform.OS === 'web') {
    globalThis.localStorage.setItem('refresh_token', token);
    return;
  }
  await SecureStore.setItemAsync('refresh_token', token);
}

export async function getRefreshToken() {
  if (Platform.OS === 'web') {
    return globalThis.localStorage.getItem('refresh_token');
  }
  return SecureStore.getItemAsync('refresh_token');
}

export async function clearRefreshToken() {
  if (Platform.OS === 'web') {
    globalThis.localStorage.removeItem('refresh_token');
    return;
  }
  await SecureStore.deleteItemAsync('refresh_token');
}

function isAuthEndpoint(url = '') {
  return (
    url.includes('/auth/login') ||
    url.includes('/auth/refresh') ||
    url.includes('/auth/register')
  );
}

async function clearLocalSession() {
  setAccessToken(null);

  try {
    await clearRefreshToken();
  } catch (err) {
    logger.error(
      'axios',
      'Failed to clear refresh token',
      err?.message
    );
  } finally {
    onAuthChange(null);
  }
}

// Attach the access token to authenticated requests.
api.interceptors.request.use(
  (config) => {
    config.headers = config.headers || {};

    if (accessToken) {
      config.headers.Authorization = `Bearer ${accessToken}`;
    }

    return config;
  },
  (error) => Promise.reject(error)
);

// Refresh expired access tokens and retry the original request.
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;

    if (
      error.response?.status !== 401 ||
      !originalRequest ||
      originalRequest._retry ||
      isAuthEndpoint(originalRequest.url)
    ) {
      return Promise.reject(error);
    }

    originalRequest._retry = true;

    try {
      if (!refreshPromise) {
        refreshPromise = (async () => {
          const refreshToken = await getRefreshToken();

          if (!refreshToken) {
            throw new Error('No refresh token available');
          }

          const res = await api.post('/auth/refresh', {
            platform: 'mobile',
            refreshToken,
          });

          const newAccessToken = res.data.accessToken;

          if (!newAccessToken) {
            throw new Error('No access token returned from refresh');
          }

          setAccessToken(newAccessToken);

          if (res.data.refreshToken) {
            await saveRefreshToken(res.data.refreshToken);
          }

          return newAccessToken;
        })().finally(() => {
          refreshPromise = null;
        });
      }

      const newToken = await refreshPromise;

      originalRequest.headers = originalRequest.headers || {};
      originalRequest.headers.Authorization = `Bearer ${newToken}`;

      return api(originalRequest);
    } catch (refreshError) {
      logger.error(
        'axios',
        'Token refresh failed, logging out',
        refreshError?.message
      );

      await clearLocalSession();

      return Promise.reject(refreshError);
    }
  }
);

export default api;