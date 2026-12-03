/** Minimal Chrome DevTools Protocol client for one page target. */
export interface CdpClient {
  send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  onEvent(listener: (method: string, params: unknown) => void): () => void;
}

export interface CdpAXValue {
  type?: string;
  value?: unknown;
}

export interface CdpAXProperty {
  name: string;
  value: CdpAXValue;
}

export interface CdpAXNode {
  nodeId: string;
  ignored: boolean;
  role?: CdpAXValue;
  name?: CdpAXValue;
  description?: CdpAXValue;
  value?: CdpAXValue;
  properties?: CdpAXProperty[];
  parentId?: string;
  childIds?: string[];
  backendDOMNodeId?: number;
  frameId?: string;
}

export interface CdpFrame {
  id: string;
  parentId?: string;
  name?: string;
  url: string;
  urlFragment?: string;
  securityOrigin?: string;
}

export interface CdpFrameTree {
  frame: CdpFrame;
  childFrames?: CdpFrameTree[];
}

export interface CdpRemoteObject {
  type: string;
  subtype?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  objectId?: string;
}

export interface CdpExceptionDetails {
  text: string;
  lineNumber?: number;
  columnNumber?: number;
  exception?: CdpRemoteObject;
}

export interface CdpEvaluateResult {
  result: CdpRemoteObject;
  exceptionDetails?: CdpExceptionDetails;
}

/** Message of a page exception, preferring the thrown value's description. */
export function describeCdpException(details: CdpExceptionDetails): string {
  const description = details.exception?.description?.trim();
  if (description) {
    return description.split("\n")[0] ?? description;
  }
  return details.text;
}
