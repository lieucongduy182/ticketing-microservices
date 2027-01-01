const AUTH_CHANGED = 'auth-changed';

export const notifyAuthChanged = () => window.dispatchEvent(new Event(AUTH_CHANGED));

export const onAuthChanged = (listener: () => void) => {
  window.addEventListener(AUTH_CHANGED, listener);
  return () => window.removeEventListener(AUTH_CHANGED, listener);
};
