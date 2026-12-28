'use client';
import { STATE_CODES } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type InputHTMLAttributes, type ReactNode, useId, useState } from 'react';
import type messages from '../messages/en.json';

/** A field we have a label and a hint for, in messages/*.json. */
export type FieldName = keyof (typeof messages)['fields'];

interface Checker {
  safeParse: (value: unknown) => {
    success: boolean;
    error?: { issues: { path: PropertyKey[] }[] } | undefined;
  };
}

/** Values of a form, checked with the same rules as the API. */
export function useForm<T extends object>(initial: T) {
  const [values, setValues] = useState(initial);
  const [wrong, setWrong] = useState<ReadonlySet<string>>(new Set());
  return {
    values,
    set: (change: Partial<T>) => {
      setValues((current) => ({ ...current, ...change }));
      // A mark goes away as soon as the person edits that field.
      setWrong((current) => new Set([...current].filter((path) => !((path.split('.')[0] ?? '') in change))));
    },
    /** For answers that arrive later: works on the values of that moment. */
    change: (part: (values: T) => Partial<T>) => setValues((current) => ({ ...current, ...part(current) })),
    /** Paths such as `addresses.0.pincode`. */
    wrong,
    /** Returns true when the values may be sent. */
    check: (schema: Checker, input: unknown): boolean => {
      const result = schema.safeParse(input);
      setWrong(new Set(result.error?.issues.map((issue) => issue.path.map(String).join('.'))));
      return result.success;
    },
  };
}

export function Field(props: {
  name: FieldName;
  wrong?: boolean;
  /** What to say when wrong, in place of the field's usual hint. */
  problem?: string;
  note?: ReactNode;
  span?: boolean;
  children: (control: {
    id: string;
    'aria-invalid': boolean; 'aria-describedby': string | undefined }) => ReactNode;
}) {
  const t = useTranslations();
  const id = useId();
  const extra = props.wrong ? (props.problem ?? t(`hints.${props.name}`)) : props.note;
  return (
    <div className={props.span ? 'field span' : 'field'}>
      <label htmlFor={`${id}-input`}>{t(`fields.${props.name}`)}</label>
      {props.children({
        id: `${id}-input`,
        'aria-invalid': props.wrong ?? false,
        'aria-describedby': extra ? id : undefined,
      })}
      {extra ? (
        <p id={id} className={props.wrong ? 'hint-error' : 'small muted'}>
          {extra}
        </p>
      ) : null}
    </div>
  );
}

export function TextField(
  props: {
    name: FieldName;
    value: string | null;
    onText: (value: string) => void;
    wrong?: boolean;
    note?: ReactNode;
    span?: boolean;
  } & Omit<InputHTMLAttributes<HTMLInputElement>, 'name' | 'value' | 'onChange'>,
) {
  const { name, value, onText, wrong, note, span, ...rest } = props;
  return (
    <Field name={name} note={note} {...(wrong ? { wrong } : {})} {...(span ? { span } : {})}>
      {(control) => (
        <input
          autoComplete="off"
          {...rest}
          {...control}
          value={value ?? ''}
          onChange={(event) => onText(event.target.value)}
        />
      )}
    </Field>
  );
}

export function SelectField<V extends string>(props: {
  name: FieldName;
  value: V | null;
  options: readonly { value: V; label: string }[];
  onPick: (value: V) => void;
  /** Label of the empty choice. Without it, something must be chosen. */
  empty?: string;
  onEmpty?: () => void;
  wrong?: boolean;
  problem?: string;
  note?: ReactNode;
}) {
  return (
    <Field name={props.name} note={props.note} {...(props.wrong ? { wrong: true } : {})} {...(props.problem ? { problem: props.problem } : {})}>
      {(control) => (
        <select
          {...control}
          value={props.value ?? ''}
          onChange={(event) => {
            const picked = props.options.find((option) => option.value === event.target.value);
            if (picked) props.onPick(picked.value);
            else props.onEmpty?.();
          }}
        >
          {props.empty !== undefined || props.value === null ? <option value="">{props.empty ?? ''}</option> : null}
          {props.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

export function StateField(props: {
  value: (typeof STATE_CODES)[number] | null;
  onPick: (value: (typeof STATE_CODES)[number] | null) => void;
  wrong?: boolean;
  problem?: string;
}) {
  const t = useTranslations();
  return (
    <SelectField
      name="stateCode"
      value={props.value}
      {...(props.wrong ? { wrong: true } : {})}
      {...(props.problem ? { problem: props.problem } : {})}
      options={STATE_CODES.map((code) => ({ value: code, label: t(`states.${code}`) })).toSorted((a, b) =>
        a.label.localeCompare(b.label),
      )}
      empty={t('masters.choose')}
      onEmpty={() => props.onPick(null)}
      onPick={props.onPick}
    />
  );
}

export function CheckField(props: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onCheck: (checked: boolean) => void;
}) {
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={props.checked}
        disabled={props.disabled}
        onChange={(event) => props.onCheck(event.target.checked)}
      />
      {props.label}
    </label>
  );
}
