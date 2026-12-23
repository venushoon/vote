// src/firebase.ts
import { initializeApp } from "firebase/app";
import { connectDatabaseEmulator, getDatabase } from "firebase/database";
import {
  connectAuthEmulator, getAuth, GoogleAuthProvider, onAuthStateChanged,
  signInAnonymously, signInWithPopup, signOut, type User,
} from "firebase/auth";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FB_API_KEY,
  authDomain: import.meta.env.VITE_FB_AUTH_DOMAIN,
  databaseURL: import.meta.env.VITE_FB_DATABASE_URL,
  projectId: import.meta.env.VITE_FB_PROJECT_ID,
  appId: import.meta.env.VITE_FB_APP_ID,
};

const app = initializeApp(firebaseConfig);
export const db = getDatabase(app);
const auth = getAuth(app);

// 로컬 시험용 (npm run dev 에서 VITE_USE_EMULATOR=1 일 때만)
if (import.meta.env.VITE_USE_EMULATOR === "1") {
  connectDatabaseEmulator(db, "127.0.0.1", 9000);
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
}

export const watchUser = (cb: (user: User | null) => void) => onAuthStateChanged(auth, cb);

export const isTeacher = (user: User | null): boolean =>
  !!user && user.providerData.some((p) => p.providerId === "google.com");

export async function signInTeacher(): Promise<void> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  await signInWithPopup(auth, provider);
}

export const signInStudent = () => signInAnonymously(auth);
export const signOutTeacher = () => signOut(auth);
