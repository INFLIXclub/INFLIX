# INFLIX AI production configuration

INFLIX AI uses the existing Groq integration for text and vision, Redis for production conversation sessions, and a dedicated **private** Vercel Blob store for AI images.

## Required environment variables

- `GROQ_API_KEY` — Groq API key used for text and image understanding.
- `AI_BLOB_READ_WRITE_TOKEN` — read/write token for a Vercel Blob store configured with **Private** access. Create a separate private store and set its environment-variable prefix to `AI_BLOB` in Vercel's Advanced Options, so it does not overwrite the existing public media store's `BLOB_READ_WRITE_TOKEN`.
- `REDIS_URL` or `KV_URL` — production Redis connection used by rooms and AI sessions.

## Optional environment variables

- `GROQ_MODEL` — overrides the default `qwen/qwen3.8-27b` model. Groq currently labels this model Preview, so benchmark it against real INFLIX images before declaring the AI production-ready.
- `TAVILY_API_KEY` — enables external reference lookup for confidently recognized non-person subjects in image analysis.
- `BLOB_READ_WRITE_TOKEN` — existing public media store token. It remains separate from the private AI image store and is used only to clean up legacy public AI images created by older code.
- `CRON_SECRET` — required to authenticate the scheduled cleanup endpoint. Configure it before enabling the Vercel cron job.

## Storage and privacy behavior

- Private AI images use `ai/private/{roomCode}/{participantId}/{attachmentId}`.
- Room AI images use `ai/shared/{roomCode}/{attachmentId}`.
- Both namespaces are stored in the private AI Blob store. The API checks room membership, participant ownership, and the participant's shared-history boundary before serving an image.
- Private conversations remain associated with their owner even if that participant temporarily leaves. Rejoining with the same room identity restores access while the room still exists.
- A newly joined participant receives a shared-AI visibility cursor. They can see messages and images created after joining, not earlier shared history. Reconnecting preserves the original cursor.
- Explicit room closure removes all AI sessions and their image attachments. Redis room expiration is covered by the scheduled `/api/cleanup-ai` sweep.
- AI conversation history is retained in storage for the room lifetime. Redis stores session metadata separately from an append-only message list, so each new turn does not rewrite the complete transcript. The model receives a bounded context window (up to 100 recent messages / 80,000 characters) and up to three recent images per request; older messages and images remain stored and visible in the transcript. Room-end cleanup is serialized against active shared AI turns.

## Image input limits

- Accepted formats: JPEG, PNG, WebP.
- Maximum upload size: 8 MB per image.
- The current Groq vision model accepts up to three images in a single request. Earlier images remain stored; up to the three most recent are supplied as visual context for follow-up questions.
- The model can describe visible details but must not identify a real person from their face or infer sensitive personal traits.
