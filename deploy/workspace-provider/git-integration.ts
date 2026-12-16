import { draftBindingPattern, gitRevisionPattern } from './draft-workspace.js';

type GitCommand = (args: string[], input?: string) => Promise<string>;
export type GitOperation = { id: string; expected: string; candidate: string };
type GitLookup = { status: 'confirmed'; receipt: GitOperation } | { status: 'absent' | 'conflict' | 'uncertain' };

const accepted = 'refs/heads/accepted';
function receiptRefs(id: string) {
  return [`refs/openbot/receipts/${id}`, `refs/openbot/expected/${id}`] as const;
}
function validate(operation: GitOperation) {
  if (!draftBindingPattern.test(operation.id) || !gitRevisionPattern.test(operation.expected) ||
      !gitRevisionPattern.test(operation.candidate) || operation.expected.length !== operation.candidate.length) {
    throw new Error('Invalid Git integration binding.');
  }
}

/** Runs against the provider-owned store. The accepted and receipt refs are not tool-writable. */
export class GitIntegration {
  constructor(private readonly git: GitCommand) {}

  async current() {
    const commit = (await this.git(['rev-parse','--verify',accepted])).trim();
    if (!gitRevisionPattern.test(commit)) throw new Error('The accepted Git state is unavailable.');
    return commit;
  }

  async includes(previous: string, candidate: string) {
    if (![previous,candidate].every(value => gitRevisionPattern.test(value))) return false;
    try {
      await this.git(['merge-base','--is-ancestor',previous,candidate]);
      return true;
    } catch { return false; }
  }

  async preserves(base: string, previous: string, candidate: string) {
    if (!gitRevisionPattern.test(base) || !await this.includes(previous,candidate)) return false;
    try {
      const paths = (await this.git(['diff','--name-only','-z',base,previous,'--'])).split('\0').filter(Boolean);
      if (paths.length > 1000) return false;
      if (paths.length) await this.git(['--literal-pathspecs','diff','--quiet',previous,candidate,'--',...paths]);
      return true;
    } catch { return false; }
  }

  async lookup(operation: GitOperation): Promise<GitLookup> {
    validate(operation);
    const [receipt, base] = receiptRefs(operation.id);
    try {
      const rows = (await this.git(['for-each-ref','--format=%(refname) %(objectname)',receipt,base])).trim();
      if (!rows) return { status:'absent' };
      const refs = new Map(rows.split('\n').map(line => {
        const [ref,commit] = line.split(' ');
        return [ref,commit];
      }));
      if (refs.size !== 2 || !refs.has(receipt) || !refs.has(base)) return { status:'uncertain' };
      if (refs.get(receipt) !== operation.candidate || refs.get(base) !== operation.expected) return { status:'conflict' };
      return { status:'confirmed',receipt:operation };
    } catch { return { status:'uncertain' }; }
  }

  async apply(operation: GitOperation): Promise<GitLookup | { status: 'stale' }> {
    validate(operation);
    const previous = await this.lookup(operation);
    if (previous.status !== 'absent') return previous;
    const [receipt, base] = receiptRefs(operation.id);
    try {
      if (await this.current() !== operation.expected) {
        const observed = await this.lookup(operation);
        return observed.status === 'absent' ? { status:'stale' } : observed;
      }
      await this.git(['merge-base','--is-ancestor',operation.expected,operation.candidate]);
      await this.git(['update-ref','--stdin'], [
        'start', `update ${accepted} ${operation.candidate} ${operation.expected}`,
        `create ${receipt} ${operation.candidate}`, `create ${base} ${operation.expected}`,
        'prepare','commit','',
      ].join('\n'));
    } catch {
      const result = await this.lookup(operation);
      if (result.status !== 'absent') return result;
      try { if (await this.current() !== operation.expected) return { status:'stale' }; }
      catch { /* A failed read cannot prove the operation's outcome. */ }
      return { status:'uncertain' };
    }
    return this.lookup(operation);
  }
}
