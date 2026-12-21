import type { MerchantLocale } from '@eshop-chat/contracts';
import { createContext, type ReactNode, useContext, useMemo, useState } from 'react';
import { TEXTS, type Texts } from './texts.ts';

const STORAGE_KEY = 'eshop-chat.locale';

interface I18n {
  locale: MerchantLocale;
  t: Texts;
  setLocale(locale: MerchantLocale): void;
}

const Context = createContext<I18n | null>(null);

/** Czech unless the browser prefers another language and nobody chose; the choice is remembered. */
function initialLocale(): MerchantLocale {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === 'cs' || saved === 'en') return saved;
  return /^(cs|sk)\b/i.test(navigator.language) || !navigator.language ? 'cs' : 'en';
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<MerchantLocale>(initialLocale);
  const value = useMemo<I18n>(
    () => ({
      locale,
      t: TEXTS[locale],
      setLocale(next) {
        localStorage.setItem(STORAGE_KEY, next);
        document.documentElement.lang = next;
        setLocaleState(next);
      },
    }),
    [locale],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useI18n(): I18n {
  const value = useContext(Context);
  if (!value) throw new Error('useI18n outside I18nProvider');
  return value;
}

export const formatUsd = (value: number, locale: MerchantLocale) =>
  new Intl.NumberFormat(locale === 'cs' ? 'cs-CZ' : 'en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: value < 1 ? 4 : 2,
  }).format(value);

export const formatDate = (iso: string, locale: MerchantLocale, withTime = true) =>
  new Intl.DateTimeFormat(locale === 'cs' ? 'cs-CZ' : 'en-GB', {
    dateStyle: 'medium',
    ...(withTime ? { timeStyle: 'short' } : {}),
  }).format(new Date(iso));
