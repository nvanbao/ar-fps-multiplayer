# AR FPS Multiplayer (PWA)

Ứng dụng Web Game **AR FPS Multiplayer** (Mobile-first PWA) sử dụng camera sau điện thoại và nhận diện người theo thời gian thực bằng **TensorFlow.js (COCO-SSD - `class: person`)** ngay trên trình duyệt — không cần thẻ QR gắn trên người chơi.

## 1. Kiến trúc hệ thống

```text
ar-fps-multiplayer/
├── index.html                    # Giao diện 5 màn hình: Entry, Lobby, Game HUD, Modals
├── vite.config.js                # Cấu hình Vite (hỗ trợ LAN testing)
├── package.json
├── public/
│   ├── manifest.json             # PWA manifest (fullscreen + landscape)
│   └── sw.js                     # Service Worker cache-first cơ bản
└── src/
    ├── config/
    │   └── firebaseConfig.js     # Cấu hình Firebase Realtime Database
    ├── modules/
    │   ├── audioManager.js       # Web Audio API tổng hợp âm thanh súng/hit/headshot/reload/heal
    │   ├── roomManager.js        # Dual-backend: Firebase RTDB + Local/Demo fallback (BroadcastChannel)
    │   ├── cameraAI.js           # Camera sau + TensorFlow.js COCO-SSD + ánh xạ bbox cover
    │   └── combatHud.js          # Combat logic, đạn, reload, AIM zoom, heal skill, VFX
    ├── styles/
    │   └── main.css              # Mobile-first landscape CSS, chống zoom chạm nhanh
    └── main.js                   # Điều phối Entry -> Lobby (QR) -> Countdown -> Match -> Scoreboard
```

### Luồng hoạt động chính
1. **Zero-friction Entry:** Nhập Nickname (lưu `localStorage`), chọn chế độ (`FFA` hoặc đội `Red`/`Blue`/`Green`), bấm **Tạo phòng** hoặc **Vào phòng**.
2. **Lobby & Invite siêu tốc:**
   - Mã phòng **4 chữ số** ngẫu nhiên (`1000–9999`).
   - **QR Code tự động** (`qrcode` canvas) dẫn tới `https://domain/?room=XXXX`.
   - Nút **Copy Link mời**.
   - Host chỉnh nhanh: số người tối đa (`2–10`), thời gian trận (`1–10 phút`), máu tối đa (`100–1000 HP`).
3. **Reconnect tự động:** `playerId` lưu theo mã phòng trong `sessionStorage` (`ar_fps_player_<roomCode>`), mở lại link sẽ khôi phục máu/điểm/mạng hiện tại.
4. **AR Hit Detection (Client-side):**
   - Camera sau `facingMode: "environment"`, ánh xạ chính xác bounding box cho khung hình `object-fit: cover`.
   - Bắn trúng **20% trên cùng** của bounding box `person` → **Headshot (60–80 DMG CRIT!)**.
   - Bắn trúng **80% còn lại** → **Body shot (25–35 DMG)**.
5. **Realtime Sync:**
   - Khi đã cấu hình `firebaseConfig.js`, dữ liệu phòng, người chơi, máu, điểm và sự kiện bắn trúng đồng bộ qua **Firebase Realtime Database**.
   - Khi chưa cấu hình Firebase, ứng dụng tự chuyển sang **Demo Mode** (`localStorage` + `BroadcastChannel`) để thử nghiệm ngay trên nhiều tab trình duyệt.

---

## 2. Cài đặt & chạy thử local

```bash
npm install
npm run dev
```

Mặc định Vite chạy với `host: true`, hiển thị cả URL `localhost` và địa chỉ LAN để mở nhanh trên cùng mạng Wi-Fi.

### Build bản production

```bash
npm run build
npm run preview
```

---

## 3. Cấu hình Firebase Realtime Database

1. Tạo dự án tại [Firebase Console](https://console.firebase.google.com/).
2. Bật **Build → Realtime Database** (chọn region gần nhất, ví dụ `asia-southeast1`).
3. Vào **Project Settings → Your apps → Web**, copy `firebaseConfig` và dán vào [src/config/firebaseConfig.js](src/config/firebaseConfig.js).
4. Cấu hình **Database Rules** (mẫu để test nhanh, hãy siết chặt quyền khi triển khai production):

```json
{
  "rules": {
    "rooms": {
      "$roomCode": {
        ".read": true,
        ".write": true,
        "events": {
          ".indexOn": ["createdAt"]
        }
      }
    }
  }
}
```

---

## 4. Thử nghiệm trên điện thoại (BẮT BUỘC HTTPS)

Trình duyệt di động **chặn quyền Camera (`getUserMedia`)** trên HTTP thường (trừ `localhost`). Để mở camera sau trên điện thoại, hãy dùng một trong các cách sau:

- **Cloudflare Tunnel (nhanh, miễn phí):**
  ```bash
  npx cloudflared tunnel --url http://localhost:5173
  ```
- **ngrok:**
  ```bash
  ngrok http 5173
  ```
- **Deploy trực tiếp:** Đẩy thư mục dự án lên **Vercel** hoặc **Netlify** (tự động cấp HTTPS).

> Mẹo: Khi mở trên iOS Safari / Android Chrome, chọn **Add to Home Screen** để chạy toàn màn hình ngang như ứng dụng native.

---

## 5. Push lên Git & Deploy lên Vercel (HTTPS miễn phí)

### Push lên GitHub
1. Tạo một repository mới trên GitHub (ví dụ: `ar-fps-multiplayer`).
2. Chạy lệnh trong thư mục `D:\ar-fps-multiplayer`:
   ```bash
   git remote add origin https://github.com/<username>/<repo>.git
   git push -u origin main
   ```

### Deploy bằng Vercel
1. Vào [vercel.com](https://vercel.com) → **Add New → Project** → chọn repo GitHub vừa push.
2. Vercel tự nhận diện `vercel.json` (`vite`, `npm run build`, output `dist`).
3. *(Tùy chọn cho Multiplayer thật)* Vào **Settings → Environment Variables** và thêm các biến từ `.env.example`:
   - `VITE_FIREBASE_API_KEY`
   - `VITE_FIREBASE_AUTH_DOMAIN`
   - `VITE_FIREBASE_DATABASE_URL`
   - `VITE_FIREBASE_PROJECT_ID`
   - `VITE_FIREBASE_STORAGE_BUCKET`
   - `VITE_FIREBASE_MESSAGING_SENDER_ID`
   - `VITE_FIREBASE_APP_ID`
4. Bấm **Deploy** — bạn sẽ có link `https://*.vercel.app` dùng ngay camera sau trên điện thoại!
