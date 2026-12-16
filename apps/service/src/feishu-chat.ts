import { createHash } from 'node:crypto';
import { recoveryWriteAllowed, withImmediateTransaction, type SqliteDatabase } from '@patrick/storage';
import { createConsultationApi } from '../../../packages/domain/src/consultations.js';
import type { NotificationPort } from '../../../packages/domain/src/notifications.js';
import { notificationObservations } from './notification-source.js';

export function createFeishuChat(db: SqliteDatabase, accountId: string, domain: string, now: () => Date,
  credentialUsable: (reference: string) => boolean) {
  const { recipient } = notificationObservations(db, { credentialUsable, now, timezone: 'UTC' });
  const consultations = createConsultationApi(db, { now });
  const permitted = db.prepare(`SELECT 1 FROM caller_scopes WHERE account_id=? AND data_domain=?
    AND caller_id='feishu' AND permission='consultations.write' AND revoked_at IS NULL`);
  function current() {
    if (!recoveryWriteAllowed(db, domain) || !permitted.get(accountId, domain)) return null;
    const owner = recipient(accountId, domain);
    return owner?.destination && { ...owner.destination, authEpoch: owner.authEpoch };
  }

  function receive(input: { connectionId: string; messageId: string; text: string }) {
    return withImmediateTransaction(db, () => {
      const channel = current();
      if (!channel || channel.target !== input.connectionId) return;
      const key = createHash('sha256').update(JSON.stringify([input.connectionId, input.messageId])).digest('hex');
      const receipt = consultations.mutations.createConsultation({
        account_id: accountId, caller_id: 'feishu', domains: [domain], auth_epoch: channel.authEpoch,
        operations: ['consultations.write'],
      }, { text: input.text, client_request_id: `feishu_${key}`, data_domain: domain, parent_work_id: null });
      db.prepare(`INSERT INTO feishu_chat_replies (request_id, binding_hash, auth_epoch, state, updated_at)
        VALUES (?, ?, ?, 'waiting', ?) ON CONFLICT(request_id) DO NOTHING`)
        .run(receipt.request_id, channel.binding, channel.authEpoch, now().toISOString());
      return receipt.request_id;
    });
  }

  async function dispatch(transport: NotificationPort, signal: AbortSignal) {
    if (signal.aborted || !recoveryWriteAllowed(db, domain)) return;
    const reply = db.prepare(`SELECT r.request_id, r.binding_hash, r.auth_epoch, c.status, c.final_result
      FROM feishu_chat_replies r JOIN consultations c USING(request_id)
      WHERE r.state='waiting' AND c.caller_id='feishu' AND c.account_id=? AND c.data_domain=?
        AND c.status IN ('answered','failed','cancelled') ORDER BY r.updated_at, r.request_id LIMIT 1`)
      .get(accountId, domain) as {
        request_id: string; binding_hash: string; auth_epoch: number; status: string; final_result: string | null;
      } | undefined;
    if (!reply) return;
    const verified = () => {
      const channel = current();
      return channel && channel.binding === reply.binding_hash && channel.authEpoch === reply.auth_epoch ? channel : null;
    };
    const channel = verified();
    const stamp = () => now().toISOString();
    const claim = db.prepare(`UPDATE feishu_chat_replies SET state=?, updated_at=? WHERE request_id=? AND state='waiting'`)
      .run(channel ? 'unknown' : 'stale', stamp(), reply.request_id);
    if (!channel || !claim.changes) return;
    const answer = reply.status === 'answered' && reply.final_result ? JSON.parse(reply.final_result).text : null;
    const text = typeof answer === 'string' && answer.trim() ? answer
      : reply.status === 'cancelled' ? '这次咨询已取消。' : '这次未能生成回答，请在工作台检查模型连接。';
    const characters = Array.from(text);
    const replyText = characters.length > 3000 ? `${characters.slice(0, 3000).join('')}\n…（回复已截短）` : text;
    const deliveryKey = `chat:${reply.request_id}`;
    const result = await transport.send({
      accountId, domain, deliveryKey, channel: 'feishu', kind: 'progress', replyText,
      binding: channel.binding, destination: channel.target,
    }, () => {
      signal.throwIfAborted();
      if (!verified()) throw new Error('FEISHU_BINDING_CHANGED');
    }, signal);
    if (result.outcome === 'unknown' || result.deliveryKey !== deliveryKey || !recoveryWriteAllowed(db, domain)) return;
    db.prepare(`UPDATE feishu_chat_replies SET state=?, evidence=?, updated_at=? WHERE request_id=? AND state='unknown'`)
      .run(result.outcome === 'delivered' ? 'sent' : 'rejected', result.evidence, stamp(), reply.request_id);
  }
  return { receive, dispatch };
}
