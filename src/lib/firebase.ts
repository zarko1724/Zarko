import { getApp, getApps, initializeApp } from 'firebase/app';
import { getFirestore } from 'firebase/firestore';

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
