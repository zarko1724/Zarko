# Zarko Studio (ज़ारको स्टूडियो)

A private, real-time watch-party web app for synchronized movie nights, built-in voice and video calls, live screen sharing, direct local file streaming, and room chat.

## Folder Structure

```
.
├── server.ts                      # Express + Socket.IO signaling/sync server + Vite/dist serving
├── server/
│   └── roomManager.ts             # Authoritative room state, playback sync, permissions & chat
├── shared/
│   └── types.ts                   # Shared TypeScript interfaces for rooms, media & Socket.IO events
├── src/
│   ├── App.tsx                    # Client-side routing (/ and /room/:roomId)
│   ├── main.tsx                   # React entry point
│   ├── index.css                  # Tailwind CSS + minimal dark-grey palette & typography
│   ├── hooks/
│   │   └── useWatchParty.ts       # Socket.IO sync, Perfect Negotiation WebRTC mesh & adaptive bitrate
│   ├── lib/
│   │   ├── videoSource.ts         # YouTube, MP4/WebM, HLS (.m3u8), embed URL parser & validator
│   │   └── webrtcConfig.ts        # STUN/TURN config & quality presets (Auto, 720p, 1080p, 2K, 4K)
│   └── components/
│       ├── HomePage.tsx           # Landing screen with Create Room & Join Room
│       ├── JoinGate.tsx           # Quick display-name entry when opening a shared invite link
│       ├── RoomPage.tsx           # Main screening room layout + persistent voice audio sink
│       ├── VideoStage.tsx         # Synced YouTube, HTML5/HLS, local file WebRTC stream & screen share
│       ├── FloatingCameras.tsx    # Draggable, minimizable, hideable participant camera tiles
│       ├── ControlBar.tsx         # Bottom bar (Mic, Cam, Share, File, Link, Quality, Chat, Leave)
│       ├── ChatPanel.tsx          # Responsive side panel (desktop) / bottom sheet (mobile)
│       └── ParticipantsPanel.tsx  # Participant list, copy invite link & host playback toggle
├── .env.example                   # Environment variable template (including TURN config)
└── package.json
```

## Run Locally

1. Install dependencies:
   ```bash
   npm install
   ```
2. Start the development server (Express + Socket.IO + Vite on port 3000):
   ```bash
   npm run dev
   ```
3. Open `http://localhost:3000` in your browser. Share the room link (`/room/xxxxxx`) with your partner or guests.

## Deploy & TURN Server Configuration

WebRTC connections between two different networks (for example mobile cellular + home Wi-Fi) require a **TURN relay server** in addition to the built-in Google STUN servers.

1. Set environment variables on your host (Cloud Run, Render, Railway, Fly.io, or VPS):
   ```env
   NODE_ENV=production
   PORT=3000
   TURN_SERVER_URL=turn:your-turn-domain.com:3478
   TURN_USERNAME=your-turn-username
   TURN_CREDENTIAL=your-turn-password
   ```
2. Build the frontend bundle and start the server:
   ```bash
   npm run build
   npm start
   ```
3. Ensure your deployment runs over **HTTPS** so browsers allow microphone, camera, and `getDisplayMedia` screen sharing.
