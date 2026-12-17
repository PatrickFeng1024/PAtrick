import type { Json } from '@patrick/contracts/envelope';
import { ClientError, isRecentAuthError, type ApiClient, type WriteResponse } from '../../api/client.js';
import { sameScope } from '../../api/events.js';
import { asClientError, useService } from '../../api/query.js';
import { safeEnvelope } from './envelope.js';

export type Proof = WriteResponse<'validateSettings'>['data'];
export type Proposal = WriteResponse<'prepareSettingsControl'>['data'] & { challengeId: string };
type NewConnection = {
  operation: 'set_feishu_connection' | 'enable_github_source' | 'enable_http_source' | 'enable_work_directory';
  target: string;
  input: Json;
};

export async function prepareChange(api: ApiClient, draft: Json, proof: Proof, signal: AbortSignal): Promise<Proposal> {
  const auth = await api.write('createAuthChallenge', {}, { rp_id: window.location.hostname }, { signal }) as { challenge_id: string };
  const payload = await safeEnvelope({ draft, validation_id: proof.validation_id, challenge_id: auth.challenge_id }, proof.base_revision);
  const prepared = await api.write('prepareSettingsControl', {}, payload, { signal });
  signal.throwIfAborted();
  return { ...prepared.data, challengeId: auth.challenge_id };
}

export async function applyChange(api: ApiClient, draft: Json, proof: Proof, proposal: Proposal,
  ids: { confirm: string; apply: string }, signal: AbortSignal, recoveryChangeId?: string) {
  const accepted = await api.command('confirmControlProposal', { id: proposal.proposal_id }, {
    client_request_id: ids.confirm, expected_revision: proposal.base_revision,
    payload: { proposal_hash: proposal.proposal_hash, challenge_id: proposal.challengeId },
  }, { signal });
  const confirmation = await api.read('getCommand', { id: accepted.command_id }, { signal });
  const receiptId = confirmation.data && typeof confirmation.data === 'object' && 'control_receipt_id' in confirmation.data
    ? confirmation.data.control_receipt_id : undefined;
  if (typeof receiptId !== 'string') throw new ClientError('INVALID_RESPONSE');
  const payload = { draft, validation_id: proof.validation_id, control_receipt_id: receiptId };
  if (recoveryChangeId) {
    const recovered = await api.write('recoverSettingsChange', { id: recoveryChangeId },
      await safeEnvelope(payload, proposal.object_revision, ids.apply), { signal });
    return recovered.data.receipt.change_id;
  }
  const change = await api.command('applySettingsChanges', {}, {
    client_request_id: ids.apply, expected_revision: proposal.object_revision, payload,
  }, { signal });
  return change.command_id;
}

export function useConnectSettings() {
  const { api, scope, callerId, localConfirmAvailable } = useService();
  return async (connection: NewConnection, signal: AbortSignal) => {
    if (!scope || !callerId) throw new ClientError('FORBIDDEN');
    const draft = { ...connection, domain: scope.data_domain };
    const validation = await api.write('validateSettings', {}, await safeEnvelope(draft, 0), { signal });
    const proof = validation.data;
    if (!sameScope(validation.scope, scope) || proof.base_revision !== 0) throw new ClientError('VALIDATION_STALE');
    if (!proof.valid || proof.reason) throw new ClientError('UNPROCESSABLE', 422, false, undefined, undefined,
      proof.reason ?? (connection.operation === 'enable_github_source' ? 'github_revalidate' : undefined));
    let proposal: Proposal;
    try {
      proposal = await prepareChange(api, draft, proof, signal);
    } catch (error) {
      if (!isRecentAuthError(asClientError(error))) throw error;
      if (localConfirmAvailable) await api.confirmLocalSession({ signal });
      else await api.reauthenticateWithPasskey(callerId, { signal });
      proposal = await prepareChange(api, draft, proof, signal);
    }
    if (proposal.object_revision !== 0) throw new ClientError('VALIDATION_STALE');
    const changeId = await applyChange(api, draft, proof, proposal,
      { confirm: crypto.randomUUID(), apply: crypto.randomUUID() }, signal);
    const result = await api.read('getSettingsChange', { id: changeId }, { signal });
    signal.throwIfAborted();
    const receipt = result.data;
    if (!sameScope(result.scope, scope) || receipt.change_id !== changeId || receipt.validation_id !== proof.validation_id
      || receipt.operation !== draft.operation || receipt.target_id !== draft.target) throw new ClientError('INVALID_RESPONSE');
    if (receipt.phase !== 'observed' || !receipt.verified) {
      throw new ClientError('CONFLICT', 409, false, undefined, undefined, receipt.issues[0]);
    }
  };
}
