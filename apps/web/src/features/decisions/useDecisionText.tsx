import { useEffect, useMemo, useState } from 'react';
import type { Question } from '../work/contracts.js';
import { decisionText } from './decisionText.js';

type Languages = { sourceLanguage: 'en'; targetLanguage: 'zh' };
type LocalTranslator = { translate: (text: string) => Promise<string>; destroy: () => void };
type TranslationApi = {
  availability: (options: Languages) => Promise<string>;
  create: (options: Languages) => Promise<LocalTranslator>;
};

export function useDecisionText(card: Question, zh: boolean) {
  const fields = JSON.stringify(zh ? [card.title, card.summary, card.recommendation, card.basis_summary,
    ...card.options.flatMap(entry => [entry.label, entry.difference, ...entry.missing])] : []);
  const original = useMemo(() => [...new Set((JSON.parse(fields) as (string | null)[])
    .filter((text): text is string => !!text && !decisionText(text, true, '')))], [fields]);
  const [local, setLocal] = useState<Map<string, string>>();
  useEffect(() => {
    const api = (globalThis as typeof globalThis & { Translator?: TranslationApi }).Translator;
    if (!api || !original.length) return;
    const options = { sourceLanguage: 'en', targetLanguage: 'zh' } as const;
    let closed = false;
    let translator: LocalTranslator | undefined;
    async function translate() {
      if ((await api!.availability(options)) !== 'available' || closed) return;
      translator = await api!.create(options);
      if (closed) { translator.destroy(); return; }
      const values = new Map<string, string>();
      for (const text of original.slice(0, 16)) {
        if (closed) break;
        if (!/[a-z]{2}/iu.test(text) || text.length > 4096) continue;
        const value = await translator.translate(text);
        if (/\p{Script=Han}/u.test(value)) values.set(text, value);
      }
      if (!closed) setLocal(values);
    }
    void translate().catch(() => undefined);
    return () => { closed = true; translator?.destroy(); };
  }, [original]);
  return { original, translated: (value: string, fallback: string) => decisionText(value, zh, local?.get(value) ?? fallback) };
}
