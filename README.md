# Wheel of Games

Multiplayer spin-the-wheel game built with React + Vite + TypeScript + Tailwind, deployable fully on Vercel.

## Local frontend dev

```bash
pnpm install
pnpm dev
```

## Build

```bash
pnpm build
```

## Vercel deployment (frontend + API)

This repo uses Vercel serverless functions in `api/` and stores room state in Vercel KV.

### 1. Create and connect Vercel KV

In Vercel project settings, create a KV database and connect it to this project.

### 2. Set environment variables

Vercel KV integration should provide these vars:

- `KV_REST_API_URL`
- `KV_REST_API_TOKEN`

Optional frontend variable:

- `VITE_API_URL`

Leave `VITE_API_URL` empty when frontend and API are on the same Vercel project.

### 3. Deploy to Vercel

Push this repo and deploy normally. The app will call:

- `POST /api/join`
- `GET /api/state`
- `POST /api/spin`
- `POST /api/leave`

## Multiplayer behavior

- One browser = one player identity.
- Players join the same room code to play together.
- Turn order and spin results sync through shared room state in KV.
