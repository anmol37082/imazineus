# DropNest

Fresh Next.js starter for the DropNest storage dashboard.

## Setup
1. Install Node.js 20+.
2. Copy `.env.example` to `.env.local`.
3. Fill in all four environment variables.
4. Run `npm install`, then `npm run dev`.

## Environment
- `MONGODB_URI`: MongoDB connection string.
- `ENCRYPTION_KEY`: 32-byte key encoded as 64 hex characters. Generate with `openssl rand -hex 32`.
- `ADMIN_PIN`: owner PIN placeholder for management protection (wire into protected management actions before production).
- `NEXT_PUBLIC_APP_URL`: public site URL.

## Current scope
- Responsive dashboard with a Windows-style disk overview.
- Unlimited disks; each connected disk receives a fixed 10 GB app quota. No demo or dummy disks are preloaded. The dashboard shows an empty-state Add New Disk prompt until the first disk is connected.
- Add Disk form asks only for Disk Name, Bucket Name, S3 Endpoint, Key ID, and Application Key.
- Application keys are encrypted with AES-256-GCM before being stored in MongoDB.
- Disk list API does not return stored credentials.

## Important implementation status
This is the fresh project foundation, not a production-complete public file-sharing service yet. File upload/download, multipart presigning, share links, delete tokens, expiry cleanup, B2 version deletion, quota reservation transactions, and admin PIN verification still need implementation and testing before public launch. Do not expose the B2 credentials or make buckets public.
