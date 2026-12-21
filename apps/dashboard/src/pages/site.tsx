import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { Page } from '@/components/form.tsx';
import { KeysPanel } from '@/components/keys.tsx';
import { AddSourceForm, InstallBox, SettingsForm, SourceList } from '@/components/site-parts.tsx';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs.tsx';
import { useI18n } from '@/i18n.tsx';
import { meQuery, siteQuery } from '@/queries.ts';

export function SitePage() {
  const { t } = useI18n();
  const { siteId } = useParams({ strict: false }) as { siteId: string };
  const { data: site } = useQuery(siteQuery(siteId));
  const { data: me } = useQuery(meQuery);
  const canEdit = me?.organization?.role !== 'member';
  if (!site) return <Page title={t.site.title}>{t.loading}</Page>;
  const host = site.allowedOrigins[0]?.replace(/^https?:\/\//, '') ?? site.siteKey;
  return (
    <Page title={host}>
      <p className="text-muted-foreground text-sm">
        {t.site.siteKey}: <code>{site.siteKey}</code>
      </p>
      <Tabs defaultValue="install">
        <TabsList>
          <TabsTrigger value="install">{t.site.tabs.install}</TabsTrigger>
          <TabsTrigger value="settings">{t.site.tabs.settings}</TabsTrigger>
          <TabsTrigger value="sources">{t.site.tabs.sources}</TabsTrigger>
          <TabsTrigger value="keys">{t.site.tabs.keys}</TabsTrigger>
        </TabsList>
        <TabsContent value="install" className="pt-4">
          <InstallBox siteId={site.id} />
        </TabsContent>
        <TabsContent value="settings" className="pt-4">
          <SettingsForm site={site} canEdit={canEdit} />
        </TabsContent>
        <TabsContent value="sources" className="grid gap-4 pt-4">
          <SourceList siteId={site.id} canEdit={canEdit} />
          <AddSourceForm
            siteId={site.id}
            defaultUrl={site.settings.shopUrl ?? ''}
            canEdit={canEdit}
          />
        </TabsContent>
        <TabsContent value="keys" className="pt-4">
          <KeysPanel site={site} canEdit={canEdit} />
        </TabsContent>
      </Tabs>
    </Page>
  );
}
