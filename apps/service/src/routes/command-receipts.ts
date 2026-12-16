import { randomUUID } from 'node:crypto';
import { commandFingerprint, recordCommand, withImmediateTransaction, type SqliteDatabase } from '@patrick/storage';
import { assertDomainPermission, type Principal } from '../auth.js';
import { ApiError } from '../errors.js';
import { assertBusinessWrite } from '../recovery-runtime.js';
import type { CommandEnvelope } from './http.js';

export function fingerprintCommand(
  operation: string, resourceId: string, dataDomain: string, body: CommandEnvelope<unknown>,
): string {
  return commandFingerprint({
    operation, resource_id: resourceId, data_domain: dataDomain,
    expected_revision: body.expected_revision, payload_hash: body.payload_hash,
  });
}

export function existingCommandId(
  db: SqliteDatabase, principal: Principal, clientRequestId: string, expectedFingerprint: string,
): string | undefined {
  const row = db.prepare(`SELECT command_id, command_fingerprint FROM command_inbox
    WHERE account_id = ? AND caller_id = ? AND client_request_id = ?`)
    .get(principal.account_id, principal.caller_id, clientRequestId) as {
    command_id: string;
    command_fingerprint: string;
  } | undefined;
  if (!row) return undefined;
  if (row.command_fingerprint !== expectedFingerprint) throw new ApiError(409, 'CONFLICT', { reason: 'idempotency' });
  return row.command_id;
}

export function commandResourceId(db: SqliteDatabase, commandId: string): string {
  const row = db.prepare('SELECT resource_id FROM command_records WHERE command_id = ?')
    .get(commandId) as { resource_id: string } | undefined;
  if (!row) throw new ApiError(409, 'CONFLICT', { reason: 'command' });
  return row.resource_id;
}

export function storeCommandReceipt(db: SqliteDatabase, principal: Principal, input: {
  operation: string;
  resolveDomain: () => string;
  resourceId: string;
  dataDomain: string;
  clientRequestId: string;
  permission: string;
  fingerprint: string;
}): string {
  const commandId = randomUUID();
  return withImmediateTransaction(db, () => {
    const receipt = recordCommand(db, {
      account_id: principal.account_id,
      caller_id: principal.caller_id,
      client_request_id: input.clientRequestId,
      command_fingerprint: input.fingerprint,
      command_id: commandId,
    });
    if (receipt.created) {
      const domain = input.resolveDomain();
      assertDomainPermission(db, principal, domain, input.permission);
      assertBusinessWrite(db, domain);
      if (domain !== input.dataDomain) throw new ApiError(409, 'CONFLICT', { reason: 'scope' });
      db.prepare(`INSERT INTO command_records (
        command_id, account_id, caller_id, operation, resource_id, data_domain, permission, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
        receipt.command_id,
        principal.account_id,
        principal.caller_id,
        input.operation,
        input.resourceId,
        input.dataDomain,
        input.permission,
        new Date().toISOString(),
      );
    }
    return receipt.command_id;
  });
}
