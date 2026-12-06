import type { RunResult } from '../types.js';
import { prBody, prTitle } from './write.js';
import { commentOnIssue, findOpenPr, openPullRequest, updatePullRequest, dispatchWorkflow } from './github.js';

/**
 * I-6: a run that is not green never looks green. It opens as a draft, titled
 * "[needs a person]", with what failed first. A taken-over bot PR cannot be made a
 * draft through the REST API, so its title is changed instead and the failures lead
 * the comment.
 */
export async function publish(
  slug: { owner: string; repo: string },
  r: RunResult,
  takeover?: { number: number; title: string; html_url: string },
  ciWorkflow?: string,
): Promise<{ url: string; number: number }> {
  if (r.draft !== !r.green) throw new Error('A run that is not green must be a draft.');
  const title = prTitle(r);
  const body = prBody(r);
  let out: { url: string; number: number };
  if (takeover) {
    await commentOnIssue(slug.owner, slug.repo, takeover.number, `**${r.green ? 'landbump finished this upgrade.' : 'landbump could not finish this upgrade — it needs a person.'}**\n\n${body}`);
    if (!r.green && !takeover.title.startsWith('[needs a person]')) {
      await updatePullRequest(slug.owner, slug.repo, takeover.number, { title: `[needs a person] ${takeover.title}` }).catch(() => undefined);
    }
    out = { url: takeover.html_url, number: takeover.number };
  } else {
    const existing = (await findOpenPr(slug.owner, slug.repo, r.branch).catch(() => []))[0];
    const pr = existing
      ? await updatePullRequest(slug.owner, slug.repo, existing.number, { title, body })
      : await openPullRequest(slug.owner, slug.repo, { title, head: r.branch, base: r.base, body, draft: r.draft });
    out = { url: pr.html_url, number: pr.number };
  }
  // Pushes made with a workflow's GITHUB_TOKEN start no workflows; dispatching one does.
  if (ciWorkflow) await dispatchWorkflow(slug.owner, slug.repo, ciWorkflow, r.branch).catch(() => undefined);
  return out;
}
