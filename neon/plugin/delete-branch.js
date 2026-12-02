#!/usr/bin/env node
// Deletes this sandbox's Neon branch through the Neon API v2. A branch that is
// already gone counts as deleted, so this step can always finish.
const API = 'https://console.neon.tech/api/v2';
const PROJECT = process.env.NEON_PROJECT_ID;
const BRANCH_ID = process.env.BRANCH_ID;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Calls the Neon API, retrying on 423 (another operation holds the project),
// 429 (rate limit), server errors and network errors. Deleting is idempotent.
async function neon(method, path) {
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await fetch(API + path, {
        method,
        headers: { Authorization: `Bearer ${process.env.NEON_API_KEY}`, Accept: 'application/json' },
      });
    } catch (err) {
      if (attempt === 8) throw err;
      await sleep(Math.min(500 * 2 ** attempt, 15000));
      continue;
    }
    if (res.ok) return res.json();
    const retry = res.status === 423 || res.status === 429 || res.status >= 500;
    if (!retry || attempt === 8) {
      const err = new Error(`${method} ${path}: HTTP ${res.status}: ${await res.text()}`);
      err.status = res.status;
      throw err;
    }
    await sleep(Math.min(500 * 2 ** attempt, 15000));
  }
}

async function main() {
  if (!BRANCH_ID) {
    console.log('No branch was created for this sandbox; nothing to delete');
    return;
  }
  try {
    const { branch } = await neon('GET', `/projects/${PROJECT}/branches/${BRANCH_ID}`);
    // Deleting a branch fails if other branches were created from it: delete
    // those first.
    await neon('DELETE', `/projects/${PROJECT}/branches/${BRANCH_ID}`);
    console.log(`Deleted branch ${branch.name} (${BRANCH_ID})`);
  } catch (err) {
    if (err.status !== 404) throw err;
    console.log(`Branch ${BRANCH_ID} no longer exists; nothing to delete`);
  }
}

main().then(() => {
  // How long this step took, in the same format as the neonctl implementation.
  const s = process.uptime().toFixed(1);
  console.log(`neon-branch timing: implementation=neon-api step=deletebranch total=${s}s install=0.0s neon=${s}s`);
}).catch((err) => {
  console.error(err.message);
  process.exit(1);
});
