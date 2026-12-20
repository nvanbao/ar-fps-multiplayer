/**
 * Firebase Realtime Database Configuration
 * Ưu tiên đọc từ biến môi trường (Vercel / .env.local): VITE_FIREBASE_*
 * Nếu không có hoặc giữ nguyên placeholder, ứng dụng tự động chạy ở chế độ Local/Demo
 * (đồng bộ giữa các tab bằng BroadcastChannel + localStorage).
 */
export const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'YOUR_FIREBASE_API_KEY',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'YOUR_PROJECT_ID.firebaseapp.com',
  databaseURL:
    import.meta.env.VITE_FIREBASE_DATABASE_URL ||
    'https://YOUR_PROJECT_ID-default-rtdb.firebaseio.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'YOUR_PROJECT_ID',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'YOUR_PROJECT_ID.appspot.com',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || 'YOUR_SENDER_ID',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || 'YOUR_APP_ID'
};

export function isFirebaseConfigured() {
  const { apiKey, databaseURL, projectId } = firebaseConfig;
  if (!apiKey || !databaseURL || !projectId) return false;
  return (
    !apiKey.startsWith('YOUR_') &&
    !databaseURL.includes('YOUR_PROJECT_ID') &&
    !projectId.startsWith('YOUR_')
  );
}
