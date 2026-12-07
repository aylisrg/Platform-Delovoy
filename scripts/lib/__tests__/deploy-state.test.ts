import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = resolve(__dirname, '../../deploy-state.sh');
const first = 'a'.repeat(40);
const next = 'b'.repeat(40);
const live = 'c'.repeat(40);
let dir: string;

// Emulate only the deployment endpoints and read-only legacy tag lookup used by the CLI.
const gh = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const path = args.find(arg => arg.startsWith('repos/o/r/'));
const file = process.env.FAKE_DIR + '/history';
const history = JSON.parse(fs.readFileSync(file, 'utf8'));
const reply = value => process.stdout.write(JSON.stringify(value));
const write = () => fs.writeFileSync(file, JSON.stringify(history));
const method = args.includes('-X') ? args[args.indexOf('-X') + 1] : 'GET';
if (method === 'GET' && path.endsWith('deployments?environment=production&task=record-production-release&per_page=1')) {
  if (process.env.FAIL === 'list') process.exit(1);
  reply(history.slice(-1));
} else if (method === 'POST' && path.endsWith('/deployments')) {
  if (process.env.FAIL === 'create') process.exit(1);
  const body = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (body.task !== 'record-production-release' || body.environment !== 'production' || body.auto_merge !== false
      || body.required_contexts.length !== 0 || !/^[a-f0-9]{40}$/.test(body.ref)) process.exit(1);
  const record = {id: history.length+1, sha: body.ref, payload: body.payload, states: []};
  history.push(record); write(); reply(record);
} else if (path.includes('/statuses')) {
  const record = history.find(r => path.includes('/' + r.id + '/statuses'));
  if (!record || process.env.FAIL === 'status') process.exit(1);
  if (method === 'GET') {
    reply([record.states.map(state => ({state}))]);
  } else if (method === 'POST' && args.includes('state=success') && args.includes('auto_inactive=false')) {
    record.states.unshift('success'); write(); reply({state:'success'});
  } else process.exit(1);
} else if (method === 'GET' && path.includes('git/ref/tags/deployed/')) {
  process.stdout.write((path.endsWith('/current') ? process.env.OLD_CURRENT : process.env.OLD_PREVIOUS) || '');
} else process.exit(1);
`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'deploy-state-'));
  writeFileSync(join(dir, 'history'), '[]');
  writeFileSync(join(dir, 'gh'), gh);
  chmodSync(join(dir, 'gh'), 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(args: string[], env: Record<string, string> = {}) {
  return spawnSync('bash', [script, ...args], { encoding: 'utf8', env: {
    PATH: `${dir}:${process.env.PATH}`, FAKE_DIR: dir, GITHUB_REPOSITORY: 'o/r', ...env,
  } });
}
function pair() { return JSON.parse(run(['get', 'pair']).stdout); }
function history() { return JSON.parse(readFileSync(join(dir, 'history'), 'utf8')); }

describe('production deployment receipts', () => {
  it('uses the active container at migration, including when the old tags are stale', () => {
    expect(run(['get', 'current']).stdout).toBe('');
    expect(run(['record', next, live], { OLD_CURRENT: first }).status).toBe(0);
    expect(pair()).toEqual({ current: next, previous: live });
    expect(run(['get', 'previous']).stdout.trim()).toBe(live);
  });

  it('preserves the rollback target on redeploy and records a deliberate rollback', () => {
    expect(run(['record', first, live]).status).toBe(0);
    expect(run(['record', first, first]).status).toBe(0);
    expect(history()).toHaveLength(1);
    expect(run(['record', live, first]).status).toBe(0);
    expect(pair()).toEqual({ current: live, previous: first });
  });

  it('can finish an interrupted receipt without a duplicate or loss of the rollback target', () => {
    expect(run(['record', next, live], { FAIL: 'status' }).status).not.toBe(0);
    expect(run(['get', 'current']).stdout).toBe('');
    expect(run(['record', next, next]).status).toBe(0);
    expect(history()).toHaveLength(1);
    expect(pair()).toEqual({ current: next, previous: live });
  });

  it('keeps a successful receipt after GitHub marks it inactive', () => {
    expect(run(['record', next, live]).status).toBe(0);
    const entries = history();
    entries[0].states.unshift('inactive');
    writeFileSync(join(dir, 'history'), JSON.stringify(entries));
    expect(pair()).toEqual({ current: next, previous: live });
  });

  it('uses legacy tags for an initial rerun and previous receipts if provenance is missing', () => {
    expect(run(['record', first, first], { OLD_CURRENT: first, OLD_PREVIOUS: live }).status).toBe(0);
    expect(pair()).toEqual({ current: first, previous: live });
    expect(run(['record', next]).status).toBe(0);
    expect(pair()).toEqual({ current: next, previous: first });
  });

  it('supports a first deployment and never persists a bogus SHA', () => {
    expect(run(['record', next], { OLD_CURRENT: 'bad' }).status).toBe(0);
    expect(pair()).toEqual({ current: next, previous: '' });
    expect(run(['record', 'bad']).status).toBe(2);
    expect(run(['record', first, 'bad']).status).toBe(2);
    expect(run(['get', 'bad']).status).toBe(2);
  });

  it.each(['list', 'create'])('surfaces a %s failure without recording a deployment', failure => {
    expect(run(['record', first], { FAIL: failure }).status).not.toBe(0);
    expect(history()).toHaveLength(0);
  });
});

it('records from the workflow revision on rollback and gives both readers access', () => {
  const workflows = resolve(__dirname, '../../../.github/workflows');
  const deploy = readFileSync(join(workflows, 'deploy.yml'), 'utf8');
  const watch = readFileSync(join(workflows, 'deploy-error-budget.yml'), 'utf8');
  expect(deploy).toContain('deployments: write');
  expect(deploy).not.toContain('contents: write');
  expect(deploy).toContain('deployments: read');
  expect(deploy).toContain('bash .deployment-recorder/scripts/deploy-state.sh record "$RESOLVED_SHA" "$previous"');
  expect(watch).toContain('deployments: read');
  expect(watch).toContain('scripts/deploy-state.sh get pair');
});
