import {
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  User,
  signOut
} from 'firebase/auth';
import { auth } from '../firebase.ts';

export { auth };

export const CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.settings.readonly'
];

export const GMAIL_SCOPES = [
  'https://mail.google.com/',
  'https://www.googleapis.com/auth/gmail.addons.current.action.compose',
  'https://www.googleapis.com/auth/gmail.addons.current.message.action',
  'https://www.googleapis.com/auth/gmail.addons.current.message.metadata',
  'https://www.googleapis.com/auth/gmail.addons.current.message.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.insert',
  'https://www.googleapis.com/auth/gmail.labels',
  'https://www.googleapis.com/auth/gmail.metadata',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.settings.basic',
  'https://www.googleapis.com/auth/gmail.settings.sharing'
];

export const provider = new GoogleAuthProvider();
CALENDAR_SCOPES.forEach((scope) => {
  provider.addScope(scope);
});
provider.setCustomParameters({
  prompt: 'select_account',
  access_type: 'online'
});

// Combined Admin Google provider requesting Calendar + Gmail scopes without forcing consent every time
export const adminGoogleProvider = new GoogleAuthProvider();
[...CALENDAR_SCOPES, ...GMAIL_SCOPES].forEach((scope) => {
  adminGoogleProvider.addScope(scope);
});
adminGoogleProvider.setCustomParameters({
  prompt: 'select_account',
  access_type: 'online'
});

// Separate provider carrying full Calendar + Gmail scopes for Admin Gmail operations
export const gmailProvider = new GoogleAuthProvider();
[...CALENDAR_SCOPES, ...GMAIL_SCOPES].forEach((scope) => {
  gmailProvider.addScope(scope);
});
gmailProvider.setCustomParameters({
  prompt: 'select_account',
  access_type: 'online'
});

export const gmailConsentProvider = new GoogleAuthProvider();
[...CALENDAR_SCOPES, ...GMAIL_SCOPES].forEach((scope) => {
  gmailConsentProvider.addScope(scope);
});
gmailConsentProvider.setCustomParameters({
  prompt: 'consent',
  access_type: 'online'
});

// In-memory access token storage (NEVER in localStorage/sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;
let cachedGmailAccessToken: string | null = null;
let cachedGmailAccountEmail: string | null = null;

export const setInMemoryGoogleTokens = (params: {
  accessToken?: string | null;
  gmailAccessToken?: string | null;
  email?: string | null;
}) => {
  if (params.accessToken !== undefined) {
    cachedAccessToken = params.accessToken || null;
  }
  if (params.gmailAccessToken !== undefined) {
    cachedGmailAccessToken = params.gmailAccessToken || null;
  }
  if (params.email !== undefined) {
    cachedGmailAccountEmail = params.email ? params.email.trim().toLowerCase() : null;
  }
};

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) => {
  return onAuthStateChanged(auth, async (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        if (onAuthSuccess) onAuthSuccess(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        if (onAuthFailure) onAuthFailure();
      }
    } else {
      cachedAccessToken = null;
      cachedGmailAccessToken = null;
      cachedGmailAccountEmail = null;
      if (onAuthFailure) onAuthFailure();
    }
  });
};

export const googleSignIn = async (): Promise<{ user: User; accessToken: string } | null> => {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken || !result?.user) {
      throw new Error('Failed to obtain Google Calendar access token from Google Sign-In');
    }

    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (error: any) {
    if (
      error?.code === 'auth/popup-closed-by-user' ||
      error?.code === 'auth/cancelled-popup-request' ||
      error?.message?.includes('popup-closed-by-user')
    ) {
      return null;
    }
    console.warn('Google Sign-In notice:', error?.message || error);
    throw error;
  } finally {
    isSigningIn = false;
  }
};

export const gmailSignIn = async (
  forceConsent = false
): Promise<{ user: User; accessToken: string; email: string } | null> => {
  try {
    isSigningIn = true;
    const chosenProvider = forceConsent ? gmailConsentProvider : gmailProvider;
    const result = await signInWithPopup(auth, chosenProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken || !result?.user) {
      throw new Error('Failed to obtain Gmail OAuth access token from Google Sign-In');
    }

    cachedGmailAccessToken = credential.accessToken;
    cachedAccessToken = credential.accessToken;
    cachedGmailAccountEmail = (result.user.email || '').trim().toLowerCase();
    return {
      user: result.user,
      accessToken: cachedGmailAccessToken,
      email: cachedGmailAccountEmail
    };
  } catch (error: any) {
    if (
      error?.code === 'auth/popup-closed-by-user' ||
      error?.code === 'auth/cancelled-popup-request' ||
      error?.message?.includes('popup-closed-by-user')
    ) {
      return null;
    }
    console.warn('Gmail Sign-In notice:', error?.message || error);
    throw error;
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = async (): Promise<string | null> => {
  return cachedAccessToken;
};

export const getGmailAccessToken = (): string | null => {
  return cachedGmailAccessToken;
};

export const getGmailAccountEmail = (): string | null => {
  return cachedGmailAccountEmail;
};

export const logout = async () => {
  await signOut(auth);
  cachedAccessToken = null;
  cachedGmailAccessToken = null;
  cachedGmailAccountEmail = null;
};
