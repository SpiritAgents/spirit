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
    const record: OpenDocumentRecord = {
      uri,
      relativePath,
      languageId,
      version: (existing?.version ?? 0) + 1,
      text: input.text,
    };
    this.documents.delete(uri);
    this.documents.set(uri, record);
    return record;
  }

  replaceText(uri: string, text: string): OpenDocumentRecord | undefined {
    const existing = this.documents.get(uri);
    if (!existing) {
      return undefined;
    }
    const updated: OpenDocumentRecord = {
      ...existing,
      version: existing.version + 1,
      text,
    };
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
  }
}
