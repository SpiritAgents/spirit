export type OAuthAuthorizationState =
  | { phase: "loading" }
  | { phase: "waiting"; authorizationUrl: string }
  | { phase: "connected"; accountLabel?: string }
  | { phase: "error"; message: string; canDisconnect?: boolean };

export interface OAuthAuthorizationViewModel {
  phase: OAuthAuthorizationState["phase"];
  authorizationUrl?: string;
  accountLabel?: string;
  errorMessage?: string;
  canDisconnect: boolean;
}

export function deriveOAuthAuthorizationViewModel(
  state: OAuthAuthorizationState,
  externalError?: string,
): OAuthAuthorizationViewModel {
  const errorMessage = state.phase === "error" ? state.message : externalError;
  const canDisconnect =
    state.phase === "connected" || (state.phase === "error" && state.canDisconnect === true);
  return {
    phase: state.phase,
    ...(state.phase === "waiting" ? { authorizationUrl: state.authorizationUrl } : {}),
    ...(state.phase === "connected" && state.accountLabel
      ? { accountLabel: state.accountLabel }
      : {}),
    ...(errorMessage ? { errorMessage } : {}),
    canDisconnect,
  };
}
