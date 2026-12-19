export type AssetBlobClient = {
  get: (url: string, config?: Record<string, unknown>) => Promise<unknown>;
};

export type AssetAuthModule = {
  API_BASE_URL: string;
  tokenStore: {
    getAccess: () => string | null;
    clear: () => void;
  };
  refreshSession: () => Promise<string | null>;
};

export type AssetBlobDependencies = {
  loadAuth: () => Promise<AssetAuthModule>;
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  redirectToLogin: () => void;
};

export const assetBlobDependencies: AssetBlobDependencies = {
  loadAuth: async () => {
    const apiModule = await import('./api');
    return {
      API_BASE_URL: apiModule.API_BASE_URL,
      tokenStore: apiModule.tokenStore,
      refreshSession: apiModule.refreshSession,
    };
  },
  fetch: (input, init) => globalThis.fetch(input, init),
  redirectToLogin: () => {
    if (typeof window !== 'undefined') {
      window.location.href = '/auth/login';
    }
  },
};

function debugAssetBlob(event: string, details: Record<string, unknown>) {
  if (process.env.NODE_ENV === 'production') return;
  console.debug('[asset-blob]', event, details);
}

function isBlob(value: unknown): value is Blob {
  return typeof Blob !== 'undefined' && value instanceof Blob;
}

export function normalizeAuthenticatedAssetBlob(value: unknown): Blob | null {
  if (isBlob(value)) {
    return value;
  }

  if (value && typeof value === 'object') {
    const maybeResponse = value as { data?: unknown };
    if (isBlob(maybeResponse.data)) {
      return maybeResponse.data;
    }
  }

  return null;
}

export function resolveAuthenticatedAssetUrl(url: string, apiBaseUrl: string): string {
  try {
    return new URL(url).toString();
  } catch {
    const normalizedBaseUrl = `${apiBaseUrl.replace(/\/+$/, '')}/`;
    const normalizedAssetPath = url.replace(/^\/+/, '');
    return new URL(normalizedAssetPath, normalizedBaseUrl).toString();
  }
}

export async function fetchAuthenticatedAssetBlob(
  url: string,
  client?: AssetBlobClient,
  config?: Record<string, unknown>,
  dependencies: AssetBlobDependencies = assetBlobDependencies,
): Promise<Blob> {
  if (client) {
    const response = await client.get(url, { responseType: 'blob', ...config });
    const blob = normalizeAuthenticatedAssetBlob(response);

    if (!blob || blob.size === 0) {
      debugAssetBlob('rejected', {
        url,
        source: isBlob(response) ? 'blob' : 'axios-response',
        size: blob?.size ?? 0,
        type: blob?.type ?? 'unknown',
      });
      throw new Error('Authenticated asset response was empty or invalid.');
    }

    debugAssetBlob('resolved', {
      url,
      source: isBlob(response) ? 'blob' : 'axios-response',
      size: blob.size,
      type: blob.type,
    });
    return blob;
  }

  const auth = await dependencies.loadAuth();
  const absoluteUrl = resolveAuthenticatedAssetUrl(url, auth.API_BASE_URL);

  const fetchWithToken = (token: string) =>
    dependencies.fetch(absoluteUrl, {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

  const accessToken = auth.tokenStore.getAccess();
  if (!accessToken) {
    auth.tokenStore.clear();
    dependencies.redirectToLogin();
    throw new Error('Missing access token');
  }

  let response = await fetchWithToken(accessToken);

  if (response.status === 401) {
    const refreshedToken = await auth.refreshSession();
    if (!refreshedToken) {
      auth.tokenStore.clear();
      dependencies.redirectToLogin();
      throw new Error('Authentication refresh failed');
    }

    response = await fetchWithToken(refreshedToken);
  }

  if (!response.ok) {
    throw new Error(`Asset request failed with status ${response.status}`);
  }

  const blob = await response.blob();
  if (!isBlob(blob) || blob.size === 0) {
    debugAssetBlob('rejected', {
      url,
      source: 'fetch',
      size: blob?.size ?? 0,
      type: blob?.type ?? 'unknown',
    });
    throw new Error('Authenticated asset response was empty or invalid.');
  }

  debugAssetBlob('resolved', {
    url,
    source: 'fetch',
    size: blob.size,
    type: blob.type,
  });
  return blob;
}

export function createAssetObjectUrl(blob: Blob, label: string): string {
  const url = URL.createObjectURL(blob);
  debugAssetBlob('object-url-created', { label, size: blob.size, type: blob.type, url });
  return url;
}

export function revokeAssetObjectUrl(url: string | null, label: string) {
  if (!url) return;
  URL.revokeObjectURL(url);
  debugAssetBlob('object-url-revoked', { label, url });
}

export function replaceAssetObjectUrl(previousUrl: string | null, nextUrl: string, label: string): string {
  if (previousUrl && previousUrl !== nextUrl) {
    revokeAssetObjectUrl(previousUrl, label);
  }
  return nextUrl;
}

export function scheduleRevokeAssetObjectUrl(url: string, label: string, delayMs = 0) {
  globalThis.setTimeout(() => {
    revokeAssetObjectUrl(url, label);
  }, delayMs);
}
