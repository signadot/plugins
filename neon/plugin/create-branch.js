#!/usr/bin/env node
// Creates this sandbox's Neon branch through the Neon API v2, waits until its
// compute is ready, and writes its connection details to /outputs.
const fs = require('fs');

const API = 'https://console.neon.tech/api/v2';
const PROJECT = process.env.NEON_PROJECT_ID;
const PARENT = process.env.PARENT_BRANCH || '';
const DATABASE = process.env.DATABASE_NAME || 'neondb';
// SIGNADOT_* are set by the Signadot Operator. The routing key is unique to
// this sandbox, so no other sandbox can produce the same branch name.
const NAME = ['signadot', process.env.SIGNADOT_SANDBOX_NAME,
  `${process.env.SIGNADOT_RESOURCE_NAME}-${process.env.SIGNADOT_SANDBOX_ROUTING_KEY}`].join('/');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Prints how long this step took, in the same format as the neonctl
// implementation, to compare the two with `signadot logs`. This one installs
// nothing, so all of its time is spent on Neon.
function timing() {
  const s = process.uptime().toFixed(1);
  console.log(`neon-branch timing: implementation=neon-api step=createbranch total=${s}s install=0.0s neon=${s}s`);
}

// Calls the Neon API. Retries while another operation holds the project (423),
// on rate limits (429) and when Neon is unavailable (503), with exponential
// backoff. Other server errors and network errors are retried for reads only,
// so a create is never sent twice.
async function neon(method, path, body) {
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await fetch(API + path, {
        method,
        headers: {
          Authorization: `Bearer ${process.env.NEON_API_KEY}`,
          Accept: 'application/json',
          ...(body && { 'Content-Type': 'application/json' }),
        },
        body: body && JSON.stringify(body),
      });
    } catch (err) {
      if (method !== 'GET' || attempt === 8) throw err;
      await sleep(Math.min(500 * 2 ** attempt, 15000));
      continue;
    }
    if (res.ok) return res.json();
    const retry = [423, 429, 503].includes(res.status) || (method === 'GET' && res.status >= 500);
    if (!retry || attempt === 8) {
      const err = new Error(`${method} ${path}: HTTP ${res.status}: ${await res.text()}`);
      err.status = res.status;
      throw err;
    }
    await sleep(Math.min(500 * 2 ** attempt, 15000));
  }
}

// Finds a branch by exact name or ID.
async function findBranch(ref) {
  const q = new URLSearchParams({ search: ref, limit: '100' });
  for (;;) {
    const { branches, pagination } = await neon('GET', `/projects/${PROJECT}/branches?${q}`);
    const hit = branches.find((b) => b.name === ref || b.id === ref);
    if (hit || !pagination?.next || branches.length === 0) return hit;
    q.set('cursor', pagination.next);
  }
}

// Waits for the operations a create or delete call started, such as starting
// the branch's compute, so that the branch is usable when this step ends.
// Polls all of them at once, and only the ones that are still running.
async function waitFor(operations) {
  const deadline = Date.now() + 5 * 60 * 1000;
  let pending = operations || [];
  for (;;) {
    for (const op of pending) {
      if (['failed', 'cancelled', 'cancelling'].includes(op.status)) {
        throw new Error(`Neon operation ${op.action} (${op.id}) ${op.status}`);
      }
    }
    pending = pending.filter((op) => op.status !== 'finished' && op.status !== 'skipped');
    if (pending.length === 0) return;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for Neon operations on ${NAME}`);
    await sleep(500);
    pending = (await Promise.all(pending.map((op) =>
      neon('GET', `/projects/${PROJECT}/operations/${op.id}`)))).map((r) => r.operation);
  }
}

async function deleteBranch(id) {
  try {
    await waitFor((await neon('DELETE', `/projects/${PROJECT}/branches/${id}`)).operations);
  } catch (err) {
    if (err.status !== 404) throw err;
  }
}

async function main() {
  if (!PROJECT) throw new Error("Missing sandbox param 'project-id'");
  if (!process.env.NEON_API_KEY) throw new Error('NEON_API_KEY is not set: check the runner Secret');

  // 1. A branch with this name can only be left over from this same sandbox,
  //    for example from a delete step that failed. Replace it, so the sandbox
  //    always starts from the parent's current data. Resolve the parent at the
  //    same time. Without one, Neon branches from the default branch.
  const [stale, parent] = await Promise.all([
    findBranch(NAME),
    PARENT && (PARENT.startsWith('br-') ? { id: PARENT } : findBranch(PARENT)),
  ]);
  if (PARENT && !parent) throw new Error(`Parent branch '${PARENT}' not found in project ${PROJECT}`);
  if (stale) {
    console.log(`Replacing leftover branch ${NAME} (${stale.id})`);
    await deleteBranch(stale.id);
  }

  // 2. Create the branch with a read-write compute. Neon branches are
  //    copy-on-write, so this takes seconds whatever the database's size.
  const created = await neon('POST', `/projects/${PROJECT}/branches`, {
    branch: { name: NAME, ...(parent && { parent_id: parent.id }) },
    endpoints: [{ type: 'read_write' }],
  });
  const branch = created.branch;
  console.log(`Created branch ${branch.name} (${branch.id}) from ${PARENT || 'the default branch'}`);

  try {
    // 3. Connection strings for the database, as the given role or, by
    //    default, the role that owns the database. Roles and their passwords
    //    are copied from the parent, so only the host differs from the parent.
    //    They are looked up while Neon starts the branch's compute.
    const connection = async () => {
      let role = process.env.ROLE_NAME;
      if (!role) {
        try {
          role = (await neon('GET', `/projects/${PROJECT}/branches/${branch.id}/databases/${
            encodeURIComponent(DATABASE)}`)).database.owner_name;
        } catch (err) {
          if (err.status === 404) throw new Error(`Database '${DATABASE}' not found on the parent branch`);
          throw err;
        }
      }
      const uri = async (pooled) => (await neon('GET', `/projects/${PROJECT}/connection_uri?${
        new URLSearchParams({ branch_id: branch.id, database_name: DATABASE, role_name: role, pooled })}`)).uri;
      const [direct, pooled] = await Promise.all([uri(false), uri(true)]);
      return { role, direct, pooled };
    };
    const [, { role, direct, pooled }] = await Promise.all([waitFor(created.operations), connection()]);

    fs.mkdirSync('/outputs', { recursive: true });
    const out = {
      'branch-id': branch.id,
      'branch-name': branch.name,
      host: new URL(direct).hostname,
      'connection-string': direct,
      'pooled-connection-string': pooled,
    };
    for (const [k, v] of Object.entries(out)) fs.writeFileSync(`/outputs/${k}`, v);
    console.log(`Branch ready: database ${DATABASE}, role ${role}, host ${out.host}`);
    timing();
  } catch (err) {
    // Never leave a branch behind for a sandbox whose resource failed.
    console.error(`Deleting branch ${branch.id} after error`);
    await deleteBranch(branch.id).catch((e) => console.error(e.message));
    throw err;
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
