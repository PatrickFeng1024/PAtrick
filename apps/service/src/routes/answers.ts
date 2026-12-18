import type { Context, Hono } from 'hono';
import type { SqliteDatabase } from '@patrick/storage';
import type { AnswerCommand, AnswerGate, Principal as AnswerPrincipal } from '../../../../packages/domain/src/answer-gate.js';
import { assertDomainPermission, snapshot, type Principal } from '../auth.js';
import { ApiError } from '../errors.js';
import { fingerprintCommand, storeCommandReceipt } from './command-receipts.js';
import { assertPayloadHash, assertWriteOrigin, commandAccepted, handle, readCommand, requirePermission, routeId } from './http.js';

type Ready = () => { db: SqliteDatabase; now: () => Date; gate: (domain: string) => AnswerGate };

export function mountAnswerRoutes(app: Hono, ready: Ready): void {
  app.get('/api/v1/questions/:id', (c) => handle(c, () => readQuestion(c, ready)));
  app.post('/api/v1/questions/:id/answers', (c) => handle(c, () => postAnswer(c, ready)));
  app.get('/api/v1/answers/:receiptId', (c) => handle(c, () => readReceipt(c, ready)));
}

async function readQuestion(c: Context, ready: Ready): Promise<Response> {
  const principal = await requirePermission(c.req.raw, 'questions.read');
  const questionId = routeId(c.req.param('id'));
  const { db, now } = ready();
  const row = db.prepare(`SELECT question_id, question_version, work_id, generation, proposal_revision, options_hash,
    hub_card_id, status, successor_question_id, data_domain, account_id, options_json, custom_allowed
    FROM question_bindings WHERE question_id = ? AND account_id = ? ORDER BY question_version DESC LIMIT 1`).get(
    questionId,
    principal.account_id,
  ) as {
    question_id: string;
    question_version: number;
    data_domain: string;
    account_id: string;
    options_json: string;
    custom_allowed: 0 | 1;
  } | undefined;
  if (!row || !principal.domains.includes(row.data_domain)) throw new ApiError(403, 'FORBIDDEN', { reason: 'scope' });
  assertDomainPermission(db, principal, row.data_domain, 'questions.read');
  const { options_json, custom_allowed, ...binding } = row;
  const options = (JSON.parse(options_json) as {
    option_id: string;
    index: number;
    label: string;
    next_action?: string | null;
    difference?: string | null;
    missing?: string[];
  }[]).map(({ option_id, index, label, next_action, difference, missing }) => ({
    option_id,
    index,
    label,
    next_action: next_action ?? null,
    difference: difference ?? null,
    missing: missing ?? [],
  }));
  const context = db.prepare(`SELECT title, summary, recommendation, recommended_option_id, basis_summary, source_locator
    FROM question_context WHERE question_id = ? AND question_version = ?`).get(
    row.question_id,
    row.question_version,
  ) as {
    title: string | null;
    summary: string | null;
    recommendation: string | null;
    recommended_option_id: string | null;
    basis_summary: string | null;
    source_locator: string | null;
  } | undefined;
  const contextFields = context
    ? {
      ...(context.title !== null ? { title: context.title } : {}),
      ...(context.summary !== null ? { summary: context.summary } : {}),
      ...(context.recommendation !== null ? { recommendation: context.recommendation } : {}),
      ...(context.recommended_option_id ? { recommended_option_id: context.recommended_option_id } : {}),
      ...(context.basis_summary !== null ? { basis_summary: context.basis_summary } : {}),
      ...(context.source_locator !== null ? { source_locator: context.source_locator } : {}),
    }
    : {};
  return c.json(snapshot(
    { ...principal, domains: [row.data_domain] },
    { ...binding, options, custom_allowed: !!custom_allowed, ...contextFields },
    now(),
    db,
  ));
}

async function postAnswer(c: Context, ready: Ready): Promise<Response> {
  assertWriteOrigin(c.req.raw);
  const principal = await requirePermission(c.req.raw, 'questions.answer');
  const parsed = await readCommand(c.req.raw, 'submitAnswer');
  if (!parsed.success) throw new ApiError(422, 'UNPROCESSABLE', { reason: 'schema' });
  const body = parsed.data;
  if (body.expected_revision === null) throw new ApiError(422, 'UNPROCESSABLE', { reason: 'expected_revision' });
  assertPayloadHash(body.payload, body.payload_hash);
  const questionId = routeId(c.req.param('id'));
  if (questionId !== body.payload.question_id) throw new ApiError(422, 'UNPROCESSABLE', { reason: 'question' });
  const { db, gate } = ready();
  const scope = db.prepare(`SELECT data_domain, account_id FROM question_bindings
    WHERE question_id = ? AND question_version = ?`).get(questionId, body.payload.question_version) as {
    data_domain: string;
    account_id: string;
  } | undefined;
  if (!scope || scope.account_id !== principal.account_id || !principal.domains.includes(scope.data_domain)) {
    throw new ApiError(403, 'FORBIDDEN', { reason: 'scope' });
  }
  assertDomainPermission(db, principal, scope.data_domain, 'questions.answer');
  const fingerprint = fingerprintCommand('submitAnswer', questionId, scope.data_domain, body);
  const command: AnswerCommand = {
    client_request_id: body.client_request_id,
    expected_revision: body.expected_revision,
    payload_hash: body.payload_hash,
    entry: 'web',
    payload: body.payload,
  };
  let receipt;
  try {
    receipt = await gate(scope.data_domain).submitAnswer(asAnswerPrincipal(principal), command);
  } catch (error) {
    if (error instanceof Error && error.message === 'RECEIPT_LOST') throw new ApiError(503, 'UNAVAILABLE', { reason: 'receipt' }, true);
    if (error instanceof Error && error.message === 'CHANNEL_DENIED') throw new ApiError(403, 'FORBIDDEN', { reason: 'channel' });
    throw error;
  }
  const questionVersion = body.payload.question_version;
  const commandId = storeCommandReceipt(db, principal, {
    operation: 'submitAnswer',
    resolveDomain: () => {
      const question = db.prepare('SELECT data_domain FROM question_bindings WHERE question_id=? AND question_version=?')
        .get(questionId, questionVersion) as { data_domain: string } | undefined;
      if (!question) throw new ApiError(403, 'FORBIDDEN', { reason: 'scope' });
      return question.data_domain;
    },
    resourceId: receipt.receipt_id,
    dataDomain: scope.data_domain,
    clientRequestId: body.client_request_id,
    permission: 'questions.answer',
    fingerprint,
  });
  return c.json(commandAccepted(commandId, `/api/v1/answers/${receipt.receipt_id}`), 202);
}

async function readReceipt(c: Context, ready: Ready): Promise<Response> {
  const principal = await requirePermission(c.req.raw, 'questions.read');
  const receiptId = routeId(c.req.param('receiptId'));
  const { db, now } = ready();
  const row = db.prepare(`SELECT receipt_id, intent_id, question_id, validity, disposition, reason_code, hub_answer_event_id,
    successor_question_id, difference, missing_json, data_domain, account_id
    FROM answer_receipts WHERE receipt_id = ?`).get(receiptId) as { data_domain: string; account_id: string } | undefined;
  if (!row || row.account_id !== principal.account_id || !principal.domains.includes(row.data_domain)) {
    throw new ApiError(403, 'FORBIDDEN', { reason: 'scope' });
  }
  assertDomainPermission(db, principal, row.data_domain, 'questions.read');
  return c.json(snapshot({ ...principal, domains: [row.data_domain] }, row, now(), db));
}

function asAnswerPrincipal(principal: Principal): AnswerPrincipal {
  return {
    account_id: principal.account_id,
    caller_id: principal.caller_id,
    auth_epoch: principal.auth_epoch,
    domains: principal.domains,
    operations: principal.operations,
  };
}
