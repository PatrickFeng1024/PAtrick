import { useId, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { useLocale } from '../../i18n/LocaleProvider.js';

export function absolutePath(value: string) {
  return /^(?:\/|[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/iu.test(value.trim()) && !/\p{Cc}/u.test(value);
}

export function validToken(value: string) {
  return /^[!-~]+$/u.test(value.trim());
}

type FieldProps = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  hint?: string;
  issue?: string;
  success?: string;
  action?: ReactNode;
  extra?: ReactNode;
  remote?: string;
};

export function SettingField({ label, hint, issue, success, action, extra, remote, ...input }: FieldProps) {
  const { t } = useLocale();
  const id = useId();
  const [touched, touch] = useState(false);
  const [filled, setFilled] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const hasText = typeof input.value === 'string' ? !!input.value : filled;
  const error = remote ?? (hasText ? issue ?? (mismatch ? t('field.secret') : undefined) : touched && input.required ? t('field.required') : undefined);
  const positive = !error && (success || (hasText && t('field.valid')));
  return <div className="setting-field" data-state={error ? 'invalid' : positive ? 'valid' : undefined}>
    <label htmlFor={id}>{label}</label>
    <div className="setting-input">
      <input autoComplete="off" spellCheck={false} {...input} id={id} aria-invalid={!!error} aria-describedby={`${id}-help`}
        onChange={(event) => {
          setFilled(!!event.target.value);
          setMismatch(event.target.validity.patternMismatch);
          touch(true);
          input.onChange?.(event);
        }}
        onBlur={(event) => { touch(true); input.onBlur?.(event); }} />
      {action}
    </div>
    <div className="setting-help">
      <small id={`${id}-help`} role={remote ? 'alert' : 'status'}>{error || positive || hint}</small>
      {extra}
    </div>
  </div>;
}
