import type { Question } from '../work/contracts.js';

const translations: Record<string, string> = {
  judge: '重新研判', publish_pr: '发起合并请求', collect_evidence: '补充证据', defer: '暂缓决定',
  proceed: '继续推进', approve: '同意', reject: '拒绝', pause: '暂停', stop: '停止',
  'no action': '无需处理', 'do nothing': '暂不处理', 'request clarification': '要求补充说明',
  'collect evidence': '补充证据', 'needs review': '需要复核', 'no changes required': '无需改动',
  'request more information': '要求补充信息', 'proceed with the proposed plan': '按建议的计划继续',
  'create a pull request': '发起合并请求', 'open a pull request': '发起合并请求',
  'defer decision': '暂缓决定', 'defer for now': '暂缓决定', 'skip this task': '跳过此任务',
  'needs clarification': '需要澄清', 'review required': '需要复核', 'insufficient evidence': '证据不足',
};

export function decisionText(value: string, zh: boolean, fallback: string) {
  if (!zh) return value;
  const key = value.trim().toLowerCase();
  if (Object.hasOwn(translations, key)) return translations[key]!;
  if (key.startsWith('collect:')) return '补充指定资料';
  if (key.startsWith('material:')) return '指定的证明材料';
  const text = value.replace(/\bPros:\s*/giu, '优点：').replace(/\bCons:\s*/giu, '不足：')
    .replace(/\bRisk:\s*/giu, '风险：').replace(/\bpublish_pr\b/gu, '发起合并请求')
    .replace(/\bjudge\b/gu, '重新研判').replace(/\bcollect:[\w.-]+/gu, '补充指定资料');
  return /\p{Script=Han}/u.test(text) && !/[a-z]{3,}\s+[a-z]{3,}/iu.test(text) ? text : fallback;
}

export function optionLabel(option: Question['options'][number], zh: boolean) {
  const action = decisionText(option.next_action ?? '', zh, '需核对原文');
  return decisionText(option.label, zh, `方案${option.index + 1} · ${action}`);
}

export const reassess = '请结合来源和判断依据重新评估，给出两个可比较的决定和明确建议，暂不交付。';
export const clarify = '请先指出缺少的资料和风险，提出一个需要我澄清的问题，暂不交付。';
