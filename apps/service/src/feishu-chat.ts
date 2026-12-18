import { createHash } from 'node:crypto';
import { recoveryWriteAllowed, withImmediateTransaction, type SqliteDatabase } from '@patrick/storage';
import { createConsultationApi } from '../../../packages/domain/src/consultations.js';
import type { NotificationPort } from '../../../packages/domain/src/notifications.js';
import { notificationObservations } from './notification-source.js';

export function createFeishuChat(db: SqliteDatabase, accountId: string, domain: string, now: () => Date,
  credentialUsable: (reference: string) => boolean, configured = () => true) {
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
      const principal = {
        account_id: accountId, caller_id: 'feishu', domains: [domain], auth_epoch: channel.authEpoch,
        operations: ['consultations.write'],
      };
      const receipt = consultations.mutations.createConsultation(principal,
        { text: input.text, client_request_id: `feishu_${key}`, data_domain: domain, parent_work_id: null });
      const inserted = db.prepare(`INSERT INTO feishu_chat_replies (request_id, binding_hash, auth_epoch, state, updated_at)
        VALUES (?, ?, ?, 'waiting', ?) ON CONFLICT(request_id) DO NOTHING`)
        .run(receipt.request_id, channel.binding, channel.authEpoch, now().toISOString());
      if (inserted.changes && !configured() && consultations.mutations.cancelConsultation(principal, receipt.request_id, 0)) {
        db.prepare("UPDATE feishu_chat_replies SET evidence='unconfigured' WHERE request_id=?").run(receipt.request_id);
      }
      return receipt.request_id;
    });
  }

  async function dispatch(transport: NotificationPort, signal: AbortSignal) {
    if (signal.aborted || !recoveryWriteAllowed(db, domain)) return;
    const reply = db.prepare(`SELECT r.request_id, r.binding_hash, r.auth_epoch, r.evidence, c.status, c.final_result,
        EXISTS(SELECT 1 FROM spend_logs s WHERE s.consultation_id=c.request_id AND s.status='quota_exceeded') AS quota
      FROM feishu_chat_replies r JOIN consultations c USING(request_id)
      WHERE r.state='waiting' AND c.caller_id='feishu' AND c.account_id=? AND c.data_domain=?
        AND (c.status IN ('answered','failed','cancelled') OR (c.status='pending' AND
          (c.deadline_at<=? OR EXISTS(SELECT 1 FROM execution_grants g JOIN budget_reservations b USING(grant_id)
            WHERE g.request_id=c.request_id AND g.result_version=c.result_version AND b.status='uncertain'))))
      ORDER BY r.updated_at, r.request_id LIMIT 1`)
      .get(accountId, domain, now().toISOString()) as {
        request_id: string; binding_hash: string; auth_epoch: number; status: string; final_result: string | null; quota: number; evidence: string | null;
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
      : reply.evidence === 'unconfigured' ? '已收到消息。请先在 PAtrick 的「设置 → 执行」配置可用模型，再重新提问。'
      : reply.status === 'cancelled' ? '这次咨询已取消。'
      : reply.quota ? '当前模型的可用额度不足。请补充额度或在 PAtrick 的「设置 → 执行」切换模型，再重新提问。'
      : reply.status === 'pending' ? '已收到你的消息，但未能确认模型的执行结果。为避免重复计费，未自动重试。请在「设置 → 执行」检查模型连接和额度。'
      : '这次未能生成回答，请在工作台检查模型连接。';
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
