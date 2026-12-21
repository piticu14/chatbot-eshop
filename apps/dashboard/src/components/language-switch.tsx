import { MERCHANT_LOCALES, type MerchantLocale } from '@eshop-chat/contracts';
import { useI18n } from '@/i18n.tsx';

/** Changes the dashboard's language at once; signed-in merchants also get e-mails in it. */
export function LanguageSwitch({ onChange }: { onChange?: (locale: MerchantLocale) => void }) {
  const { locale, setLocale, t } = useI18n();
  return (
    <label className="flex items-center gap-1 text-sm">
      <span className="sr-only">{t.language}</span>
      <select
        aria-label={t.language}
        className="rounded-md border bg-background px-2 py-1"
        value={locale}
        onChange={(e) => {
          const next = e.target.value as MerchantLocale;
          setLocale(next);
          onChange?.(next);
        }}
      >
        {MERCHANT_LOCALES.map((l) => (
          <option key={l} value={l}>
            {l === 'cs' ? 'Čeština' : 'English'}
          </option>
        ))}
      </select>
    </label>
  );
}
