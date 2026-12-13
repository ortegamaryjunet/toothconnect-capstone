import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import api, {
  setAccessToken,
  setOnAuthChange,
  saveRefreshToken,
  getRefreshToken,
  clearRefreshToken,
} from '../api/axios';
import {
  registerForPushNotificationsAsync,
  clearPushToken,
} from '../services/push';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const logoutPromiseRef = useRef(null);

  useEffect(() => {
    let isMounted = true;

    setOnAuthChange(setUser);

    async function initializeAuth() {
      await bootstrap();
    }

    initializeAuth();

    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    if (loading || !user) return undefined;

    let cancelled = false;

    async function registerPush(reason) {
      try {
        const result = await registerForPushNotificationsAsync();

        if (!cancelled) {
          console.log(`[push] Registration ${reason}:`, result);
        }
      } catch (err) {
        if (!cancelled) {
          console.log(`[push] Registration failed ${reason}:`, err.message);
        }
      }
    }

    const timer = setTimeout(() => registerPush('after user session ready'), 500);

    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        registerPush('after app became active');
      }
    });

    return () => {
      cancelled = true;
      clearTimeout(timer);
      subscription.remove();
    };
  }, [loading, user?.id]);

  async function bootstrap() {
    try {
      const refreshToken = await getRefreshToken();

      if (!refreshToken) {
        setLoading(false);
        return;
      }

      const refreshRes = await api.post('/auth/refresh', {
        platform: 'mobile',
        refreshToken,
      });

      setAccessToken(refreshRes.data.accessToken);

      if (refreshRes.data.refreshToken) {
        await saveRefreshToken(refreshRes.data.refreshToken);
      }

      const meRes = await api.get('/auth/me');

      setUser({
        id: meRes.data.id,
        role: meRes.data.role,
        name: meRes.data.name,
        email: meRes.data.email,
        home_branch_id: meRes.data.home_branch_id ?? null,
        home_branch_city: meRes.data.home_branch_city ?? null,
        branches: meRes.data.branches,
        created_at: meRes.data.created_at ?? null,
      });
    } catch (err) {
      console.log('[auth] Session restoration failed:', err.message);

      setAccessToken(null);
      await clearRefreshToken();
      setUser(null);
    } finally {
      setLoading(false);
    }
  }

  const login = useCallback(async (email, password) => {
    const res = await api.post('/auth/login', {
      email,
      password,
      platform: 'mobile',
    });

    setAccessToken(res.data.accessToken);
    await saveRefreshToken(res.data.refreshToken);
    setUser(res.data.user);

    registerForPushNotificationsAsync().catch((err) => {
      console.log('[push] Registration failed during login:', err.message);
    });

    return res.data.user;
  }, []);

  const registerStart = useCallback(async (email, name, password, branch_id, is_resend = false, patient_intake = null, phone = '') => {
    const res = await api.post('/auth/register/start', {
      email,
      name,
      password,
      branch_id,
      platform: 'mobile',
      is_resend,
      patient_intake,
      phone,
    });

    return res.data;
  }, []);

  const registerVerify = useCallback(async (email, code) => {
    const res = await api.post('/auth/register/verify', {
      email,
      code,
      platform: 'mobile',
    });

    return res.data;
  }, []);

  const updateUser = useCallback((nextUserFields) => {
    setUser((currentUser) =>
      currentUser ? { ...currentUser, ...nextUserFields } : currentUser
    );
  }, []);

  const logout = useCallback(async () => {
    if (logoutPromiseRef.current) {
      return logoutPromiseRef.current;
    }

    const logoutTask = (async () => {
      try {
        const refreshToken = await getRefreshToken();

        await api.post('/auth/logout', {
          platform: 'mobile',
          ...(refreshToken ? { refreshToken } : {}),
        });

        console.log('[auth] Logout request completed.');
      } catch (err) {
        console.log(
          '[auth] Server logout failed:',
          err.response?.data?.message || err.message
        );
      } finally {
        try {
          await clearPushToken();
        } catch (err) {
          console.log('[push] Failed to clear push token:', err.message);
        }

        setAccessToken(null);

        try {
          await clearRefreshToken();
        } catch (err) {
          console.log('[auth] Failed to clear refresh token:', err.message);
        }

        setUser(null);
      }
    })();

    logoutPromiseRef.current = logoutTask;

    try {
      await logoutTask;
    } finally {
      logoutPromiseRef.current = null;
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        login,
        registerStart,
        registerVerify,
        updateUser,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
