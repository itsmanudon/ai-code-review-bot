export type ChangedFileStatus =
  | 'added'
  | 'removed'
  | 'modified'
  | 'renamed'
  | 'copied'
  | 'changed'
  | 'unchanged';

export interface ChangedFile {
  path: string;
  previousPath?: string;
  status: ChangedFileStatus;
  additions: number;
  deletions: number;
  /** unified diff for this file; undefined for binary / very large files */
  patch?: string;
}

export interface PullRequestMetadata {
  title: string;
  body: string;
  author: string;
  draft: boolean;
  baseSha: string;
  headSha: string;
  baseRef: string;
  headRef: string;
}

export interface PullRequestContext {
  owner: string;
  repo: string;
  prNumber: number;
  metadata: PullRequestMetadata;
  files: ChangedFile[];
  /** total changed files reported by GitHub; may exceed files.length if truncated */
  totalFiles: number;
  /** true if GitHub reported more files than the API can return (>3000) */
  truncated: boolean;
}
