// Local run without wrangler (wrangler dev cannot forward requests under Bun): bun scripts/dev.js
import { handle } from '../src/index.js';
const port = Number(process.env.PORT || 8798);
const env = { PUBLIC_ORIGIN: `http://localhost:${port}`, MAPS_ORIGIN: process.env.MAPS_ORIGIN || 'http://localhost:8797', CHAT_ORIGIN: 'https://chat.flisk.si' };
Bun.serve({ port, fetch: (req) => handle(req, env, { cache: null }) });
console.log(`search on http://localhost:${port}`);
