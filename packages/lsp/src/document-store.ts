import {
  fileUriForResolvedPath,
  languageIdForExtension,
  relativePathFromWorkspace,
} from "./paths.js";

export interface OpenDocumentRecord {
  uri: string;
  relativePath: string;
  languageId: string;
  version: number;
  text: string;
}

export class LspDocumentStore {
  private readonly documents = new Map<string, OpenDocumentRecord>();
  /** Monotonic per-URI version counter preserved across close/evict until connection reset. */
  private readonly lastVersionByUri = new Map<string, number>();

  get size(): number {
    return this.documents.size;
  }

  get(uri: string): OpenDocumentRecord | undefined {
    return this.documents.get(uri);
  }

  has(uri: string): boolean {
    return this.documents.has(uri);
  }

  touch(uri: string): void {
    const existing = this.documents.get(uri);
    if (!existing) {
      return;
    }
    this.documents.delete(uri);
    this.documents.set(uri, existing);
  }

  open(input: { workspaceRoot: string; resolvedPath: string; text: string }): OpenDocumentRecord {
    const uri = fileUriForResolvedPath(input.resolvedPath);
    const existing = this.documents.get(uri);
    const relativePath = relativePathFromWorkspace(input.workspaceRoot, input.resolvedPath);
    const languageId = languageIdForExtension(relativePath);
    const nextVersion = Math.max(existing?.version ?? 0, this.lastVersionByUri.get(uri) ?? 0) + 1;
    const record: OpenDocumentRecord = {
      uri,
      relativePath,
      languageId,
      version: nextVersion,
      text: input.text,
    };
    this.lastVersionByUri.set(uri, nextVersion);
    this.documents.delete(uri);
    this.documents.set(uri, record);
    return record;
  }

  replaceText(uri: string, text: string): OpenDocumentRecord | undefined {
    const existing = this.documents.get(uri);
    if (!existing) {
      return undefined;
    }
    const nextVersion = Math.max(existing.version, this.lastVersionByUri.get(uri) ?? 0) + 1;
    const updated: OpenDocumentRecord = {
      ...existing,
      version: nextVersion,
      text,
    };
    this.lastVersionByUri.set(uri, nextVersion);
    this.documents.delete(uri);
    this.documents.set(uri, updated);
    return updated;
  }

  evictLeastRecentlyUsed(maxOpenDocuments: number): string[] {
    const limit = Math.max(1, maxOpenDocuments);
    const evicted: string[] = [];
    while (this.documents.size > limit) {
      const oldestUri = this.documents.keys().next().value;
      if (oldestUri === undefined) {
        break;
      }
      this.documents.delete(oldestUri);
      evicted.push(oldestUri);
    }
    return evicted;
  }

  close(uri: string): void {
    this.documents.delete(uri);
  }

  clear(): void {
    this.documents.clear();
    this.lastVersionByUri.clear();
  }
}
