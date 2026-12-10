// Slack notice for a failed GitHub Actions job (12-10, owner go). Runs as the
// last step of a job with `if: failure() || cancelled()`. No npm packages are
// needed (built-in fetch only), so it still works when `npm install` failed.
//
// Usage: node slack-notify.mjs run-failed
// Env: SLACK_WEBHOOK_URL (secret), JOB_STATUS (${{ job.status }}),
//      SLUG (optional, matrix channel), GH_TOKEN (to read the failed step's
//      name; needs `actions: read`), plus GitHub's own GITHUB_* variables.
import { postSlack, runFailedText, channelName } from './lib/slack.mjs';

const mode = process.argv[2];
if (mode !== 'run-failed') {
  console.error('usage: node slack-notify.mjs run-failed');
  process.exit(2);
}

const env = process.env;

// The step that failed in THIS job: the jobs API lists every job of the run;
// ours is the one still in progress (matrix channels run one at a time).
async function failedStep() {
  if (!env.GH_TOKEN || !env.GITHUB_REPOSITORY || !env.GITHUB_RUN_ID) return null;
  try {
    const url = `${env.GITHUB_API_URL || 'https://api.github.com'}/repos/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT || 1}/jobs?per_page=100`;
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    const jobs = (await res.json()).jobs || [];
    const mine = jobs.filter((j) => j.status === 'in_progress');
    for (const j of mine.length ? mine : jobs) {
      const step = (j.steps || []).find((s) => s.conclusion === 'failure');
      if (step) return step.name;
    }
  } catch { }
  return null;
}

const slug = (env.SLUG || '').trim() || null;
const step = await failedStep();
const text = runFailedText({
  workflow: env.GITHUB_WORKFLOW || 'A workflow',
  name: slug ? channelName(slug) : null,
  step,
  status: env.JOB_STATUS || 'failure',
});
await postSlack(text, { slug });
// never fail the job a second time over a notice
