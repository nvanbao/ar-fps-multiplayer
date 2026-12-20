# AR Strike — AR FPS Multiplayer (Production PWA)

Ứng dụng Web Game **AR FPS Multiplayer** (Mobile-first PWA) sử dụng camera sau điện thoại, nhận diện người (`COCO-SSD`) + **màu áo HSV**, và đồng bộ thời gian thực qua **Firebase Realtime Database** (`runTransaction`, `serverTimestamp`, `onDisconnect`, Host Migration).

## 1. Kiến trúc module

```text
D:\ar-fps-multiplayer/
├── database.rules.json           # Firebase RTDB Security Rules chuẩn production
├── vercel.json                   # Cấu hình deploy Vercel + SPA rewrites
├── vite.config.js                # Code-splitting TF.js / COCO-SSD / Firebase
├── .env.example                  # Mẫu biến môi trường Vite
├── public/
│   ├── manifest.json             # PWA fullscreen landscape
│   └── sw.js                     # Network-first HTML, Cache-first assets, bypass Firebase
└── src/
    ├── config/firebaseConfig.js  # Đọc VITE_FIREBASE_* hoặc fallback Demo Mode
    ├── modules/
    │   ├── roomManager.js        # Transactions, serverTimeOffset, Host Migration, HSV target matching
    │   ├── cameraAI.js           # Lazy COCO-SSD, cover bbox + zoom, 16x16 HSV shirt match, Mock Camera
    │   ├── combatHud.js          # FireRate lock, Spawn Protection 3s, atomic heal, safe-area HUD
    │   └── audioManager.js       # Web Audio API + iOS Safari silent-buffer unlock
    ├── styles/main.css           # Mobile-first landscape, anti-zoom, safe-area insets
    └── main.js                   # Entry, Lobby (QR + màu áo), WakeLock, visibility pause, auto-reconnect
```

## 2. Cấu hình môi trường (`.env.local`)

1. Copy `.env.example` thành `.env.local`.
2. Tạo project tại [Firebase Console](https://console.firebase.google.com/), bật **Realtime Database** (region `asia-southeast1`).
3. Dán thông tin Web App vào `.env.local`:
   ```env
   VITE_FIREBASE_API_KEY=...
   VITE_FIREBASE_AUTH_DOMAIN=...
   VITE_FIREBASE_DATABASE_URL=https://<project>-default-rtdb.asia-southeast1.firebasedatabase.app
   VITE_FIREBASE_PROJECT_ID=...
   VITE_FIREBASE_STORAGE_BUCKET=...
   VITE_FIREBASE_MESSAGING_SENDER_ID=...
   VITE_FIREBASE_APP_ID=...
   ```
   *(Nếu chưa điền `.env.local`, app tự chạy **Demo Mode** bằng `localStorage` + `BroadcastChannel`.)*

## 3. Deploy `database.rules.json` lên Firebase

```bash
npm install -g firebase-tools
firebase login
firebase init database   # chọn project của bạn và giữ file database.rules.json
firebase deploy --only database
```

Hoặc mở **Firebase Console → Realtime Database → Rules**, dán nội dung từ [database.rules.json](database.rules.json) rồi bấm **Publish**.

## 4. Chạy local & test HTTPS trên điện thoại cùng Wi-Fi

```bash
npm install
npm run dev
```

Trình duyệt di động yêu cầu **HTTPS** để mở camera sau (`getUserMedia`):
- **Cloudflare Tunnel (khuyên dùng):**
  ```bash
  npx cloudflared tunnel --url http://localhost:5173
  ```
- **ngrok:**
  ```bash
  ngrok http 5173
  ```
- Trên PC không có camera, game tự động chuyển sang **Practice Mode (Mock Camera)** với 2 mục tiêu di chuyển (áo đỏ & áo xanh) để test hitbox, headshot và màu áo HSV.

## 5. Push lên GitHub & Deploy lên Vercel

```bash
git add .
git commit -m "Upgrade AR Strike to production"
git push origin main
```

Trên [vercel.com](https://vercel.com):
1. Import repository GitHub (`vercel.json` tự cấu hình Vite & output `dist`).
2. Vào **Settings → Environment Variables**, thêm toàn bộ biến `VITE_FIREBASE_*` từ `.env.example`.
3. Bấm **Deploy** — dùng ngay URL `https://*.vercel.app` trên iOS Safari & Android Chrome.
