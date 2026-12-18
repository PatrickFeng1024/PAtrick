import { PAGE_MAX } from '@patrick/contracts/envelope';
import type { ApiClient } from '../../api/client.js';
import type { CommandIntent } from '../../api/command-journal.js';
import { answerPayload } from '../decisions/DecisionCard.js';
import { optionLabel, reassess } from '../decisions/decisionText.js';
import { parseAnswerReceipt, parseQuestion, parseWork, parseWorkList, receiptResource, type WorkItem } from './contracts.js';
import type { useCommands } from './CommandSession.js';
import { matchReceipt } from './WorkControls.js';

export type BatchAction = 'pause' | 'stop' | 'delegate';
export type Outcome = 'done' | 'pending' | 'skipped' | { stopping: string };
export type Plan = { item: WorkItem; action: BatchAction; key: string; description?: string; intent: CommandIntent };
export const itemKey = (item: WorkItem) => JSON.stringify([item.work_id, item.generation, item.revision, item.question_id]);
export const selectable = (item: WorkItem) => item.state !== 'delivered' && !item.stopped && !item.stopping;

export async function allMatching(api: ApiClient, state: string, active: () => boolean) {
  const items = new Map<string, WorkItem>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    if (!active() || (cursor && cursors.has(cursor))) throw new Error('SELECTION_CHANGED');
    if (cursor) cursors.add(cursor);
    const page = await api.read('listWork', { state, cursor, limit: PAGE_MAX });
    if (page.freshness !== 'fresh') throw new Error('SELECTION_STALE');
    const list = parseWorkList(page.data);
    for (const item of list.items) if (selectable(item)) items.set(item.work_id, item);
    cursor = list.next_cursor ?? undefined;
  } while (cursor);
  return items;
}

export async function inGroups<T, R>(items: T[], run: (item: T) => Promise<R>, active: () => boolean, progress: (count: number) => void) {
  const results: R[] = [];
  let next = 0;
  let finished = 0;
  let lastUpdate = 0;
  async function worker() {
    while (next < items.length && active()) {
      const index = next++;
      results[index] = await run(items[index]!);
      finished++;
      if (finished === items.length || Date.now() - lastUpdate > 100) {
        progress(finished);
        lastUpdate = Date.now();
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
  return results;
}

export async function prepare(api: ApiClient, item: WorkItem, action: BatchAction, zh: boolean): Promise<Plan | null> {
  const id = item.work_id;
  const generation = item.generation;
  try {
    const work = await api.read('getWork', { id });
    if (work.freshness !== 'fresh' || itemKey(parseWork(work.data)) !== itemKey(item) || !selectable(item)) return null;
    if (action !== 'delegate') {
      const { data, freshness } = await api.read('getWorkControl', { id });
      if (freshness !== 'fresh' || data.work_id !== id || data.generation !== generation || !data.actions.includes(action)) return null;
      return { item, action, key: `work-controls:${id}:${generation}`, intent: {
        operation: 'controlWork', parameters: { id }, command: {
          expected_revision: data.control_revision, payload: { generation, type: action },
        },
      } };
    }
    if (!item.question_id || item.state !== 'awaiting_answer') return null;
    const question = await api.read('getQuestion', { id: item.question_id });
    const card = parseQuestion(question.data);
    if (question.freshness !== 'fresh' || card.question_id !== item.question_id || card.work_id !== id ||
        card.generation !== generation || card.status !== 'open' || (card.expires_at && !(Date.parse(card.expires_at) > Date.now()))) return null;
    const option = card.options.find(candidate => candidate.option_id === card.recommended_option_id);
    if (!option && !card.custom_allowed) return null;
    const binding = JSON.stringify([generation, card.question_version, card.proposal_revision, card.options_hash]);
    return { item, action, key: JSON.stringify(['decision', id, card.question_id, binding]),
      description: option ? optionLabel(option, zh) : zh ? '无明确推荐，请求重新研判' : 'No recommendation, request a reassessment',
      intent: { operation: 'submitAnswer', parameters: { id: card.question_id }, command: {
        expected_revision: card.proposal_revision, payload: answerPayload(card, option ? { kind: 'option', option_id: option.option_id }
          : { kind: 'custom', raw_text: zh ? reassess : 'Reassess the evidence, suggest two options and wait for approval before delivery.' }),
      } } };
  } catch { return null; }
}

async function controlResult(api: ApiClient, { item, action }: Plan, receiptId: string): Promise<Outcome> {
  const { data, freshness } = await api.read('getWorkControlReceipt', { id: item.work_id, receiptId });
  if (freshness !== 'fresh' || data.receipt_id !== receiptId || data.work_id !== item.work_id || data.generation !== item.generation ||
      data.type !== action) return 'pending';
  if (action === 'stop' && data.state === 'processing') return { stopping: receiptId };
  return data.state === (action === 'pause' ? 'paused' : 'stopped') ? 'done' : 'skipped';
}

export async function recheckStops(api: ApiClient, plans: Plan[], outcomes: Outcome[], active: () => boolean) {
  const waiting = outcomes.flatMap((outcome, index) =>
    typeof outcome === 'object' ? [{ index, receiptId: outcome.stopping }] : []);
  if (!waiting.length || !active()) return;
  await new Promise(resolve => setTimeout(resolve, 1200));
  await inGroups(waiting, async ({ index, receiptId }) => {
    try { outcomes[index] = await controlResult(api, plans[index]!, receiptId); }
    catch { outcomes[index] = 'pending'; }
  }, active, () => {});
}

export async function submitPlan(api: ApiClient, commands: ReturnType<typeof useCommands>, plan: Plan): Promise<Outcome> {
  const { item, action, key, intent } = plan;
  const attempt = await commands.start(key, { ...intent, batch: true });
  if (!attempt || attempt.phase === 'declined') return 'skipped';
  if (attempt.phase !== 'received') return 'pending';
  try {
    if (action === 'delegate') {
      const receiptId = receiptResource(attempt.receiptUrl, '/api/v1/answers/');
      if (!receiptId) return 'pending';
      const response = await api.read('getAnswerReceipt', { receiptId });
      const result = parseAnswerReceipt(response.data);
      if (response.freshness !== 'fresh' || result.receipt_id !== receiptId || result.question_id !== item.question_id ||
          result.validity === 'uncertain') return 'pending';
      commands.clear(key);
      return ['verified', 'deferred', 'clarification_required'].includes(result.validity) ? 'done' : 'skipped';
    }
    const id = item.work_id;
    const receiptId = matchReceipt(attempt.receiptUrl, id);
    if (!receiptId) return 'pending';
    const result = await controlResult(api, plan, receiptId);
    if (result !== 'pending') commands.clear(key);
    return result;
  } catch { return 'pending'; }
}
