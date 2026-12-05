import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  onAuthStateChanged,
  onIdTokenChanged,
  signInAnonymously,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { isOwnerEmail } from '../config/owner';

export const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'AIzaSyA-9kSJv2fYLm8ILujU0V4d8HuYN5qCmcg',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'zarko-studio.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'zarko-studio',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'zarko-studio.firebasestorage.app',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '924677206680',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:924677206680:web:67c31c187c4bce658a96ed',
};

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

export const db = getFirestore(app);
export const auth = getAuth(app);

let authInitPromise: Promise<User | null> | null = null;
let cachedIdToken: string | null = null;

if (typeof window !== 'undefined') {
  onIdTokenChanged(auth, (user) => {
    if (!user) {
      cachedIdToken = null;
      return;
    }
    user
      .getIdToken()
      .then((token) => {
        cachedIdToken = token;
      })
      .catch(() => {
        cachedIdToken = null;
      });
  });
}

export function getCachedIdToken(): string | null {
  return cachedIdToken;
}

export async function ensureSignedIn(): Promise<User | null> {
  if (auth.currentUser) {
    if (!cachedIdToken) {
      auth.currentUser
        .getIdToken()
        .then((token) => {
          cachedIdToken = token;
        })
        .catch(() => {});
    }
    return auth.currentUser;
  }
  if (!authInitPromise) {
    authInitPromise = new Promise<User | null>((resolve) => {
      const unsubscribe = onAuthStateChanged(auth, async (user) => {
        unsubscribe();
        if (user) {
          user
            .getIdToken()
            .then((token) => {
              cachedIdToken = token;
            })
            .catch(() => {});
          resolve(user);
          return;
        }
        try {
          const cred = await signInAnonymously(auth);
          cred.user
            .getIdToken()
            .then((token) => {
              cachedIdToken = token;
            })
            .catch(() => {});
          resolve(cred.user);
        } catch (err) {
          console.error('[Zarko Studio Auth Error] Anonymous sign-in failed:', err);
          authInitPromise = null;
          resolve(null);
        }
      });
    });
  }
  return authInitPromise;
}

export async function loginOwnerWithEmail(email: string, password: string): Promise<User> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !password) {
    throw new Error('Enter both email and password.');
  }
  if (!isOwnerEmail(cleanEmail)) {
    throw new Error('This email is not authorized for the owner dashboard.');
  }

  try {
    const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
    if (!isOwnerEmail(cred.user.email)) {
      await signOut(auth);
      throw new Error('This account is not authorized for the owner dashboard.');
    }
    authInitPromise = null;
    try {
      cachedIdToken = await cred.user.getIdToken();
    } catch {
      cachedIdToken = null;
    }
    return cred.user;
  } catch (err) {
    if (err instanceof Error && err.message.includes('not authorized')) {
      throw err;
    }
    if (err && typeof err === 'object' && 'code' in err) {
      const code = String((err as { code?: unknown }).code || '');
      if (
        code === 'auth/invalid-credential' ||
        code === 'auth/wrong-password' ||
        code === 'auth/user-not-found' ||
        code === 'auth/invalid-email'
      ) {
        throw new Error('Invalid email or password.');
      }
      if (code === 'auth/too-many-requests') {
        throw new Error('Too many login attempts. Please wait a moment and try again.');
      }
      if (code === 'auth/network-request-failed') {
        throw new Error('Network error. Check your internet connection and try again.');
      }
      if (code === 'auth/operation-not-allowed') {
        throw new Error('Email/Password sign-in is not enabled in Firebase Authentication.');
      }
    }
    throw new Error('Unable to sign in. Please check your credentials.');
  }
}

export async function logoutOwner(): Promise<void> {
  authInitPromise = null;
  cachedIdToken = null;
  await signOut(auth);
}

export function formatFirebaseError(err: unknown, fallbackMessage: string): string {
  console.error('[Zarko Studio Firebase Error]', err);
  if (err && typeof err === 'object' && 'code' in err) {
    const code = String((err as { code?: unknown }).code || '');
    if (code === 'permission-denied') {
      return 'Firestore permission denied. Please check your Firestore security rules.';
    }
    if (code === 'unavailable') {
      return 'Unable to reach Firestore right now. Check your internet connection and try again.';
    }
    if (code === 'not-found') {
      return 'Room not found.';
    }
    if (code === 'failed-precondition') {
      return 'Firestore database is not ready yet. Please verify Firestore is enabled in your Firebase project.';
    }
  }
  if (err instanceof Error && err.message) {
    return `${fallbackMessage} (${err.message})`;
  }
  return fallbackMessage;
}
