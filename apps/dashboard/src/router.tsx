import { useQuery } from '@tanstack/react-query';
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  redirect,
  useNavigate,
} from '@tanstack/react-router';
import { authClient } from '@/auth-client.ts';
import { LanguageSwitch } from '@/components/language-switch.tsx';
import { Button } from '@/components/ui/button.tsx';
import { useI18n } from '@/i18n.tsx';
import { ForgotPasswordPage, ResetPasswordPage, SignInPage, SignUpPage } from '@/pages/auth.tsx';
import { ConversationPage, ConversationsPage } from '@/pages/conversations.tsx';
import { CreateShopPage } from '@/pages/create-shop.tsx';
import { OnboardingPage } from '@/pages/onboarding.tsx';
import { OverviewPage } from '@/pages/overview.tsx';
import { ClosedShopPage, ShopSettingsPage } from '@/pages/shop-settings.tsx';
import { SitePage } from '@/pages/site.tsx';
import { InvitationPage, TeamPage } from '@/pages/team.tsx';
import { UsagePage } from '@/pages/usage.tsx';
import { meQuery, queryClient, sitesQuery } from '@/queries.ts';

const me = () => queryClient.ensureQueryData(meQuery);

function Shell() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { data } = useQuery(meQuery);
  const org = data?.organization;
  const link = 'text-sm hover:underline [&.active]:font-semibold';
  return (
    <div className="min-h-screen">
      <header className="flex flex-wrap items-center gap-4 border-b px-6 py-3">
        <Link to="/" className="font-semibold">
          {t.appName}
        </Link>
        {org && (
          <nav className="flex flex-wrap gap-4" aria-label={t.appName}>
            <Link to="/" className={link} activeOptions={{ exact: true }}>
              {t.nav.overview}
            </Link>
            <Link to="/conversations" className={link}>
              {t.nav.conversations}
            </Link>
            <Link to="/usage" className={link}>
              {t.nav.usage}
            </Link>
            <Link to="/team" className={link}>
              {t.nav.team}
            </Link>
            <Link to="/settings" className={link}>
              {t.nav.settings}
            </Link>
          </nav>
        )}
        <div className="ml-auto flex items-center gap-3">
          {org && <span className="text-muted-foreground text-sm">{org.name}</span>}
          <LanguageSwitch
            onChange={(locale) => {
              // Our e-mails follow the dashboard's language.
              void authClient.updateUser({ ...({ locale } as object) });
            }}
          />
          <Button
            variant="ghost"
            size="sm"
            onClick={async () => {
              await authClient.signOut();
              queryClient.clear();
              await navigate({ to: '/sign-in' });
            }}
          >
            {t.nav.signOut}
          </Button>
        </div>
      </header>
      <Outlet />
    </div>
  );
}

const root = createRootRoute({ component: Outlet });

const publicPage = (path: string, component: () => React.JSX.Element) =>
  createRoute({ getParentRoute: () => root, path, component });

const shell = createRoute({
  getParentRoute: () => root,
  id: 'shell',
  component: Shell,
  beforeLoad: async ({ location }) => {
    if (!(await me())) throw redirect({ to: '/sign-in', search: { next: location.href } });
  },
});

/** Pages that need a shop (an organisation). */
const shop = createRoute({
  getParentRoute: () => shell,
  id: 'shop',
  component: Outlet,
  beforeLoad: async () => {
    const organization = (await me())?.organization;
    if (!organization) throw redirect({ to: '/create-shop' });
    // A deleted shop in its grace period, or one the operator closed (ADR 0014).
    if (organization.tenant.status === 'closed') throw redirect({ to: '/closed' });
  },
});

const page = (path: string, component: () => React.JSX.Element) =>
  createRoute({ getParentRoute: () => shop, path, component });

const routeTree = root.addChildren([
  publicPage('/sign-in', SignInPage),
  publicPage('/sign-up', SignUpPage),
  publicPage('/forgot-password', ForgotPasswordPage),
  publicPage('/reset-password', ResetPasswordPage),
  publicPage('/invitation/$id', InvitationPage),
  shell.addChildren([
    createRoute({
      getParentRoute: () => shell,
      path: '/create-shop',
      component: CreateShopPage,
      beforeLoad: async () => {
        if ((await me())?.organization) throw redirect({ to: '/' });
      },
    }),
    createRoute({
      getParentRoute: () => shell,
      path: '/closed',
      component: ClosedShopPage,
      beforeLoad: async () => {
        if ((await me())?.organization?.tenant.status !== 'closed') throw redirect({ to: '/' });
      },
    }),
    shop.addChildren([
      createRoute({
        getParentRoute: () => shop,
        path: '/',
        component: OverviewPage,
        // A shop without a website goes straight to the setup.
        beforeLoad: async () => {
          const { sites } = await queryClient.ensureQueryData(sitesQuery);
          if (sites.length === 0) throw redirect({ to: '/onboarding' });
        },
      }),
      page('/onboarding', OnboardingPage),
      page('/sites/$siteId', SitePage),
      page('/conversations', ConversationsPage),
      page('/conversations/$id', ConversationPage),
      page('/usage', UsagePage),
      page('/team', TeamPage),
      page('/settings', ShopSettingsPage),
    ]),
  ]),
]);

export const router = createRouter({ routeTree, defaultPreload: 'intent' });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
