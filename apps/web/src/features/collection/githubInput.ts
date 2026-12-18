import { validGithubBranch, validGithubRepo } from '@patrick/contracts/resources';
import type { MessageKey } from '../../i18n/locale.js';

const receiptErrors = new Map<string, MessageKey>([
  ['GITHUB_CREDENTIAL_UNAVAILABLE', 'github.expired'], ['GITHUB_API_STATUS_401', 'github.token'],
  ['GITHUB_API_STATUS_403', 'github.access'], ['GITHUB_API_STATUS_404', 'github.notFound'],
  ['GITHUB_API_STATUS_429', 'github.limit'], ['GITHUB_TREE_TRUNCATED', 'github.size'],
  ['GITHUB_TREE_TOO_LARGE', 'github.size'], ['GITHUB_BLOB_MISMATCH', 'github.incomplete'],
  ['GITHUB_BLOB_TOO_LARGE', 'github.fileSize'],
]);

export function githubReceiptError(reason: string): MessageKey {
  return receiptErrors.get(reason) ?? 'github.collection';
}

export function githubInput(input: { repo: string; branch: string; path: string }) {
  const address = input.repo.trim();
  const repo = /^(?:https:\/\/github\.com\/|git@github\.com:)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/iu.exec(address)?.[1] ?? '';
  const branch = input.branch.trim();
  const raw = input.path.trim();
  const parts = raw.split('/');
  const path = raw === '.' ? '.' : parts.filter((part) => part && part !== '.').join('/');
  const validPath = path && !raw.startsWith('/') && !parts.includes('..') && !raw.includes('://')
    && !/^(?:[A-Za-z]:\/)|[\\\p{Cc}]/u.test(raw);
  const issues: Partial<Record<keyof typeof input, MessageKey>> = {};
  if (!validGithubRepo(repo)) issues.repo = 'github.repoHint';
  if (!validGithubBranch(branch)) issues.branch = 'github.branchHint';
  if (!validPath) issues.path = raw.startsWith('/') ? 'github.leadingSlash' : 'github.pathHint';
  for (const key of ['repo', 'branch', 'path'] as const) {
    if (/(?:^|\/)(?:gh[pousr]_|github_pat_)/u.test(input[key].trim())) issues[key] = 'github.credentialInTarget';
  }
  return { repo, branch, path, issues, ready: Object.keys(issues).length === 0 };
}

export const githubFailures = new Map<string, [string, MessageKey]>([
  ['github_expired', ['token', 'github.expired']], ['github_token', ['token', 'github.token']],
  ['github_revalidate', ['', 'github.revalidate']],
  ['source_credential', ['token', 'github.expired']], ['github_collection', ['', 'github.collection']],
  ['github_access', ['token', 'github.access']], ['github_not_found', ['repo', 'github.notFound']],
  ['github_empty', ['branch', 'github.empty']], ['github_ref', ['branch', 'github.branchHint']],
  ['github_path', ['path', 'github.missing']], ['github_size', ['', 'github.size']],
  ['github_target', ['repo', 'github.target']], ['github_limit', ['', 'github.limit']],
  ['github_unavailable', ['', 'github.unavailable']], ['credential', ['token', 'github.tokenHint']],
  ['credential_provider_not_configured', ['token', 'github.provider']],
  ['source_exists', ['', 'collection.duplicate']], ['source_target', ['', 'github.target']],
]);
