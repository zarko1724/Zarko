# Zarko Studio (ज़ारको स्टूडियो)

A serverless, real-time watch-together web app powered by **Firebase Firestore** and **WebRTC**, designed for static hosting on **Netlify**.

## Folder Structure

```
.
├── public/
│   └── _redirects                 # Netlify SPA fallback (/* /index.html 200)
├── shared/
│   └── types.ts                   # Shared TypeScript interfaces for rooms, participants & signaling
├── src/
│   ├── App.tsx                    # Client-side routing (/ and /room/:roomId) + room verification
│   ├── main.tsx                   # React entry point
│   ├── index.css                  # Tailwind CSS + matte silver-grey & glossy charcoal styling
│   ├── hooks/
│   │   └── useWatchParty.ts       # Firestore onSnapshot room/chat/WebRTC signaling & media hook
│   ├── lib/
│   │   ├── firebase.ts            # Modular Firebase v9+ initialization (Firestore only)
│   │   ├── roomService.ts         # Firestore room creation & existence validation
│   │   ├── videoSource.ts         # YouTube, MP4/WebM, HLS (.m3u8) & embed URL parser
│   │   └── webrtcConfig.ts        # ICE_SERVERS (Google STUN + TURN slot) & quality presets
│   └── components/
│       ├── HomePage.tsx           # Landing screen with Create Room & Join Room
│       ├── JoinGate.tsx           # Quick display-name entry when opening an invite link
│       ├── RoomPage.tsx           # Screening room layout + persistent remote voice audio sink
│       ├── VideoStage.tsx         # Synced YouTube, HTML5/HLS, local file WebRTC stream & screen share
│       ├── FloatingCameras.tsx    # Draggable, minimizable, hideable participant camera tiles
│       ├── ControlBar.tsx         # Bottom control bar (Mic, Cam, Link, File, Share, Quality, Chat, Leave)
│       ├── ChatPanel.tsx          # Responsive side panel (desktop) / bottom sheet (mobile)
│       └── ParticipantsPanel.tsx  # Participant list, Copy Invite Link & host playback toggle
├── .env.example                   # Optional VITE_FIREBASE_* env variable template
└── package.json
```

## Run Locally

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Deploy to Netlify

- **Build command:** `npm run build`
- **Publish directory:** `dist`
- **Redirects:** `public/_redirects` (`/* /index.html 200`) is automatically copied into `dist/_redirects` so opening `/room/{roomId}` links directly works.
- **Environment variables (optional):** Set `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, and `VITE_FIREBASE_APP_ID` in Netlify Site Settings (fallback values for `zarko-studio` are already included in `src/lib/firebase.ts`).
- **TURN server (optional):** To support WebRTC across strict symmetric NATs/firewalls, add your TURN server credentials to `ICE_SERVERS` in `src/lib/webrtcConfig.ts`.
