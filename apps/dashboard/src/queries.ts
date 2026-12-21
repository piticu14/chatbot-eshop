import {
  ConversationDetailSchema,
  ConversationListResponseSchema,
  DataSourceListResponseSchema,
  EmbedResponseSchema,
  MeResponseSchema,
  SiteDetailSchema,
  SiteListResponseSchema,
  UsageResponseSchema,
} from '@eshop-chat/contracts';
import { QueryClient, queryOptions } from '@tanstack/react-query';
import { ApiError, api } from './api.ts';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
    },
  },
});

/** The signed-in merchant, or null when nobody is signed in. */
export const meQuery = queryOptions({
  queryKey: ['me'],
  queryFn: () =>
    api('/me', MeResponseSchema).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    }),
});

export const sitesQuery = queryOptions({
  queryKey: ['sites'],
  queryFn: () => api('/sites', SiteListResponseSchema),
});

export const siteQuery = (siteId: string) =>
  queryOptions({
    queryKey: ['sites', siteId],
    queryFn: () => api(`/sites/${encodeURIComponent(siteId)}`, SiteDetailSchema),
  });

export const embedQuery = (siteId: string) =>
  queryOptions({
    queryKey: ['sites', siteId, 'embed'],
    queryFn: () => api(`/sites/${encodeURIComponent(siteId)}/embed`, EmbedResponseSchema),
  });

export const sourcesQuery = (siteId: string) =>
  queryOptions({
    queryKey: ['sites', siteId, 'sources'],
    queryFn: () =>
      api(`/sites/${encodeURIComponent(siteId)}/sources`, DataSourceListResponseSchema),
    // Shows sync progress without a reload.
    refetchInterval: 15_000,
  });

export const conversationsQuery = (filter: {
  siteId?: string | undefined;
  feedback?: string | undefined;
  before?: string | undefined;
}) =>
  queryOptions({
    queryKey: ['conversations', filter],
    queryFn: () => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(filter)) if (value) params.set(key, value);
      return api(`/conversations?${params}`, ConversationListResponseSchema);
    },
  });

export const conversationQuery = (id: string) =>
  queryOptions({
    queryKey: ['conversation', id],
    queryFn: () => api(`/conversations/${encodeURIComponent(id)}`, ConversationDetailSchema),
  });

export const usageQuery = queryOptions({
  queryKey: ['usage'],
  queryFn: () => api('/usage', UsageResponseSchema),
});
