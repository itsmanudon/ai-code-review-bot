import { Injectable } from '@nestjs/common';
import { GithubAuthService } from './github-auth.service';

export interface FileContentRequest {
  installationId: number;
  owner: string;
  repo: string;
  path: string;
  /** Commit SHA or branch ref. Defaults to the repo's default branch when omitted. */
  ref?: string;
}

@Injectable()
export class GithubContentService {
  constructor(private readonly auth: GithubAuthService) {}

  /**
   * Fetches a single file's text content at the given ref. Returns null when
   * the path doesn't exist, points at a directory, or is a binary/symlink.
   * Errors other than 404 propagate — callers decide whether to swallow them.
   */
  async getFileContent(req: FileContentRequest): Promise<string | null> {
    const octokit = this.auth.forInstallation(req.installationId);
    try {
      const { data } = await octokit.repos.getContent({
        owner: req.owner,
        repo: req.repo,
        path: req.path,
        ref: req.ref,
      });
      if (Array.isArray(data)) return null; // directory
      if (data.type !== 'file' || typeof data.content !== 'string') return null;
      return Buffer.from(data.content, data.encoding as BufferEncoding).toString('utf8');
    } catch (err) {
      if (this.isNotFound(err)) return null;
      throw err;
    }
  }

  private isNotFound(err: unknown): boolean {
    return (
      typeof err === 'object' &&
      err !== null &&
      'status' in err &&
      (err as { status: number }).status === 404
    );
  }
}
