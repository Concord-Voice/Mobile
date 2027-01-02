/**
 * Tracks the active session scope ({ api, identity, preferencesKeyHandle, accountId })
 * for account/security settings forms and bumps a generation key whenever any
 * scope field changes so local password/MFA state resets cleanly.
 */
import { useState } from 'react';
import { useSession } from '../state/session';

export interface AccountSettingsScope {
  readonly api: ReturnType<typeof useSession.getState>['api'];
  readonly identity: ReturnType<typeof useSession.getState>['identity'];
  readonly preferencesKeyHandle: ReturnType<
    typeof useSession.getState
  >['preferencesKeyHandle'];
  readonly accountId: string | null;
  readonly generation: number;
}

export function useAccountSettingsScope(): AccountSettingsScope | null {
  const api = useSession(s => s.api);
  const identity = useSession(s => s.identity);
  const preferencesKeyHandle = useSession(s => s.preferencesKeyHandle);
  const accountId = useSession(s =>
    s.stage.kind === 'signed_in' ? s.stage.userId : null,
  );
  const [scope, setScope] = useState<AccountSettingsScope>({
    api,
    identity,
    preferencesKeyHandle,
    accountId,
    generation: 0,
  });

  if (
    scope.api !== api ||
    scope.identity !== identity ||
    scope.preferencesKeyHandle !== preferencesKeyHandle ||
    scope.accountId !== accountId
  ) {
    setScope({
      api,
      identity,
      preferencesKeyHandle,
      accountId,
      generation: scope.generation + 1,
    });
    return null;
  }

  return scope;
}
