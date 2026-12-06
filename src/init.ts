import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_FILE, DEFAULT_BUDGET, detectChecks, detectPackageManager } from './config.js';

export const WORKFLOW = `name: landbump
on:
  schedule:
    - cron: '0 6 * * 1'        # Mondays: open the next upgrade worth doing
  pull_request_target:
    types: [opened, reopened]  # finish Dependabot / Renovate major bumps
  workflow_dispatch:
    inputs:
      package:
        description: 'Package to upgrade, e.g. react@19'
        required: false

permissions:
  contents: write
  pull-requests: write

jobs:
  landbump:
    if: github.event_name != 'pull_request_target' || contains(fromJSON('["dependabot[bot]","renovate[bot]"]'), github.event.pull_request.user.login)
    runs-on: ubuntu-latest
    timeout-minutes: 40
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          persist-credentials: false   # landbump passes the token to its one push itself
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - uses: ktaleb/landbump@v1
        with:
          anthropic-api-key: \${{ secrets.ANTHROPIC_API_KEY }}
          # A token that can start CI on the PR it opens (GITHUB_TOKEN pushes do not trigger workflows).
          github-token: \${{ secrets.LANDBUMP_TOKEN || github.token }}
          mode: \${{ github.event_name == 'pull_request_target' && 'takeover' || (inputs.package && 'upgrade' || 'next') }}
          package: \${{ inputs.package }}
          pr-url: \${{ github.event.pull_request.html_url }}
          max-cost-usd: 5
`;

export function init(root: string): string[] {
  const written: string[] = [];
  const configPath = join(root, CONFIG_FILE);
  if (!existsSync(configPath)) {
    const pm = detectPackageManager(root);
    writeFileSync(configPath, JSON.stringify({ checks: detectChecks(root, pm), budget: DEFAULT_BUDGET }, null, 2) + '\n');
    written.push(CONFIG_FILE);
  }
  const wf = join(root, '.github', 'workflows', 'landbump.yml');
  if (!existsSync(wf)) {
    mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
    writeFileSync(wf, WORKFLOW);
    written.push('.github/workflows/landbump.yml');
  }
  return written;
}
