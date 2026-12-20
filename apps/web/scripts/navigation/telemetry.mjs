import fs from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const { Client } = createRequire(new URL('../../../collab/package.json', import.meta.url))('pg');

// The synthetic lab has its own cluster. Read only connection and statement counters.
// We never reset counters or read statement text, application rows or credentials.
export async function diagnostics(database) {
  const pg = new Client({
    host: '127.0.0.1',
    port: 25436,
    database,
    user: 'postgres',
    password: 'nix-dev-superuser',
  });
  await pg.connect();
  return {
    async sample(target) {
      const {
        rows: [stats],
      } = await pg.query(
        "SELECT coalesce(sum(calls),0)::float8 AS calls,coalesce(sum(rows),0)::float8 AS rows,coalesce(sum(total_exec_time),0) AS sql FROM pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname=$1) AND userid IN ('nix_app'::regrole,'nix_collab'::regrole)",
        [target.db],
      );
      const lines = execFileSync(
        'ps',
        ['-o', 'pid=,rss=,time=', '-p', [target.api, target.collab].join(',')],
        { encoding: 'utf8' },
      )
        .trim()
        .split('\n');
      const usage = {};
      for (const line of lines) {
        const [pid, rss, time] = line.trim().split(/\s+/);
        const key = Number(pid) === target.api ? 'api' : 'collab';
        usage[key + 'RssMiB'] = Math.round(Number(rss) / 102.4) / 10;
        usage[key + 'CpuMs'] = Math.round(
          1000 * time.split(':').reduce((n, v) => n * 60 + Number(v), 0),
        );
      }
      return { ...stats, ...usage };
    },
    async pool(target) {
      const {
        rows: [r],
      } = await pg.query(
        "SELECT count(*)::int AS connected, count(*) filter(where state <> 'idle')::int AS occupied, count(*) filter(where state='idle in transaction')::int AS waiting FROM pg_stat_activity WHERE application_name=$1",
        ['nav-' + target.key],
      );
      return r;
    },
    close: () => pg.end(),
  };
}
export function difference(first, last) {
  return Object.fromEntries(
    Object.entries(last).map(([k, v]) => [
      k,
      k.endsWith('MiB') ? v : Math.round((v - first[k]) * 10) / 10,
    ]),
  );
}

export function poolSamples(target, start, end) {
  const path = target.key + '/pool.csv';
  if (!fs.existsSync(path)) return null;
  const lines = fs
    .readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((line) => line.split(',').map(Number))
    .filter((row) => row.length === 6 && row[0] >= start && row[0] <= end);
  if (lines.length < 2) return null;
  const peak = (index) => lines.reduce((top, row) => Math.max(top, row[index]), 0);
  return {
    samples: lines.length,
    pendingAvailable: peak(1) === 1,
    pendingPeak: peak(2),
    usedPeak: peak(3),
    timeouts: lines.at(-1)[4] - lines[0][4],
    waits: lines[0][5] === -1 ? null : lines.at(-1)[5] - lines[0][5],
  };
}
