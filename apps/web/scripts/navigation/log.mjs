import { createInterface } from 'node:readline';

// The application logger includes full URLs. Retain only counts of start events
// for loopback browser routes. WebSocket upgrades are a separate series.
for await (const line of createInterface({ input: process.stdin })) {
  const hit = line.match(
    /Request starting HTTP\/\S+ ([A-Z]+) http:\/\/127\.0\.0\.1:2518\d(\/(?:auth|api|collab)\/[a-zA-Z0-9_/-]+)(?:[?\s]|$)/,
  );
  if (hit) console.log(hit[1], hit[2].replace(/[a-f0-9-]{32,}/gi, '{id}'));
}
