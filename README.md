# INFLIX

**Watch together. Stay connected.**

INFLIX is a private, real-time watch party platform where friends can watch videos, listen to music, chat, and connect through voice and video calls — without creating accounts.

## Features

- Create or join private rooms using invitation links or room codes.
- Synchronized video and audio playback.
- Support for direct media URLs, HLS streams, and embedded platforms.
- Peer-to-peer media streaming without uploading files.
- Shared queues, real-time chat, and emoji reactions.
- Voice and video calls with WebRTC.
- Host controls, participant permissions, and room management.
- Responsive desktop and mobile interface.
- Automatic reconnection and session recovery.

## Tech Stack

- **Frontend:** React, TypeScript, Vite, Tailwind CSS
- **Backend:** Node.js, Express, Socket.IO
- **Real-time communication:** WebRTC
- **Deployment:** Vercel, Redis, Vercel Blob
- **Testing:** Vitest, Playwright

## Getting Started

**Requirements:** Node.js 22.9+ and npm.

```bash
git clone <repository-url>
cd INFLIX
npm install
npm run dev
```

Open `http://localhost:5173` to get started.

## Production

Build and start the application:

```bash
npm run build
npm start
```

For deployment, configure the required environment variables using `.env.example`. Vercel deployments require a Redis connection for shared room state.

## Testing

Run the complete verification suite:

```bash
npm run check
```

This includes TypeScript checks, production builds, unit tests, and browser tests.

## Project Structure

```text
INFLIX/
├── frontend/       # React application and static assets
├── backend/src/    # Node.js server and room logic
├── api/            # Vercel serverless functions
├── tests/          # Unit and browser tests
├── package.json
└── vite.config.ts
```

---

**INFLIX — Your space. Your people. Your watch party.**
