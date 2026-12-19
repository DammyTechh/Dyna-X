import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createAssetObjectUrl,
  fetchAuthenticatedAssetBlob,
  replaceAssetObjectUrl,
  revokeAssetObjectUrl,
  scheduleRevokeAssetObjectUrl,
  type AssetBlobDependencies,
} from '../src/lib/assetBlobs.ts';

const createdUrls = new Map<string, Blob>();
const revokedUrls = new Set<string>();

Object.defineProperty(globalThis.URL, 'createObjectURL', {
  configurable: true,
  value: ((blob: Blob) => {
    const url = `blob:mock/${Math.random().toString(16).slice(2)}`;
    createdUrls.set(url, blob);
    return url;
  }) as typeof URL.createObjectURL,
});

Object.defineProperty(globalThis.URL, 'revokeObjectURL', {
  configurable: true,
  value: ((url: string) => {
    revokedUrls.add(url);
  }) as typeof URL.revokeObjectURL,
});

function createDependencies(options?: {
  accessToken?: string | null;
  refreshedToken?: string | null;
  fetch?: AssetBlobDependencies['fetch'];
  onClear?: () => void;
  onRedirect?: () => void;
  onRefresh?: () => void;
}): AssetBlobDependencies {
  const {
    accessToken = 'test-token',
    refreshedToken = 'new-token',
    fetch = async () => new Response(null, { status: 500 }),
    onClear = () => {},
    onRedirect = () => {},
    onRefresh = () => {},
  } = options ?? {};

  return {
    loadAuth: async () => ({
      API_BASE_URL: 'http://localhost:8080/api/v1',
      tokenStore: {
        getAccess: () => accessToken,
        clear: onClear,
      },
      refreshSession: async () => {
        onRefresh();
        return refreshedToken;
      },
    }),
    fetch,
    redirectToLogin: onRedirect,
  };
}

test('accepts a direct Blob response from the authenticated asset client', async () => {
  const blob = new Blob(['glb-data'], { type: 'model/gltf-binary' });
  const result = await fetchAuthenticatedAssetBlob('/assets/test.glb', {
    get: async () => blob,
  });

  assert.equal(result instanceof Blob, true);
  assert.equal(result.type, 'model/gltf-binary');
  assert.equal(result.size, 8);
});

test('accepts an AxiosResponse-like payload that contains a Blob in data', async () => {
  const blob = new Blob(['axios-data'], { type: 'model/gltf-binary' });
  const result = await fetchAuthenticatedAssetBlob('/assets/test.glb', {
    get: async () => ({ data: blob }),
  });

  assert.equal(result instanceof Blob, true);
  assert.equal(result.type, 'model/gltf-binary');
});

test('uses native fetch for a large authenticated GLB and preserves the API base path', async () => {
  const payload = new Uint8Array(10 * 1024 * 1024);
  const responseBlob = new Blob([payload], { type: 'model/gltf-binary' });
  let fetchedUrl = '';
  let fetchedAuthorization = '';
  const debugOutput: string[] = [];
  const originalDebug = console.debug;

  console.debug = (...args: unknown[]) => {
    debugOutput.push(args.map(String).join(' '));
  };

  try {
    const dependencies = createDependencies({
      fetch: async (input, init) => {
        fetchedUrl = String(input);
        fetchedAuthorization = (init?.headers as Record<string, string>)?.Authorization ?? '';
        return new Response(responseBlob, {
          status: 200,
          headers: { 'Content-Type': 'model/gltf-binary' },
        });
      },
    });

    const result = await fetchAuthenticatedAssetBlob(
      '/fabrication/assets/test/download',
      undefined,
      undefined,
      dependencies,
    );

    assert.equal(result.size, 10 * 1024 * 1024);
    assert.equal(result.type, 'model/gltf-binary');
    assert.equal(
      fetchedUrl,
      'http://localhost:8080/api/v1/fabrication/assets/test/download',
    );
    assert.equal(fetchedAuthorization, 'Bearer test-token');
    assert.doesNotMatch(debugOutput.join('\n'), /test-token/);
  } finally {
    console.debug = originalDebug;
  }
});

test('retries exactly once on 401 with the refreshed access token', async () => {
  const responseBlob = new Blob(['refreshed'], { type: 'model/gltf-binary' });
  const authorizationHeaders: string[] = [];
  let refreshCount = 0;

  const dependencies = createDependencies({
    onRefresh: () => {
      refreshCount += 1;
    },
    fetch: async (_input, init) => {
      authorizationHeaders.push(
        (init?.headers as Record<string, string>)?.Authorization ?? '',
      );

      if (authorizationHeaders.length === 1) {
        return new Response(null, { status: 401 });
      }

      return new Response(responseBlob, {
        status: 200,
        headers: { 'Content-Type': 'model/gltf-binary' },
      });
    },
  });

  const result = await fetchAuthenticatedAssetBlob(
    '/fabrication/assets/retry/download',
    undefined,
    undefined,
    dependencies,
  );

  assert.equal(refreshCount, 1);
  assert.deepEqual(authorizationHeaders, ['Bearer test-token', 'Bearer new-token']);
  assert.equal(result.size, responseBlob.size);
});

test('clears the session and redirects when refresh fails', async () => {
  let clearCount = 0;
  let redirectCount = 0;
  let refreshCount = 0;

  const dependencies = createDependencies({
    refreshedToken: null,
    onClear: () => {
      clearCount += 1;
    },
    onRedirect: () => {
      redirectCount += 1;
    },
    onRefresh: () => {
      refreshCount += 1;
    },
    fetch: async () => new Response(null, { status: 401 }),
  });

  await assert.rejects(
    () =>
      fetchAuthenticatedAssetBlob(
        '/fabrication/assets/expired/download',
        undefined,
        undefined,
        dependencies,
      ),
    /Authentication refresh failed/,
  );

  assert.equal(refreshCount, 1);
  assert.equal(clearCount, 1);
  assert.equal(redirectCount, 1);
});

test('rejects unsuccessful native fetch responses', async () => {
  const dependencies = createDependencies({
    fetch: async () => new Response(null, { status: 500 }),
  });

  await assert.rejects(
    () =>
      fetchAuthenticatedAssetBlob(
        '/fabrication/assets/error/download',
        undefined,
        undefined,
        dependencies,
      ),
    /status 500/,
  );
});

test('rejects empty blobs from native fetch responses', async () => {
  const dependencies = createDependencies({
    fetch: async () =>
      new Response(new Blob([], { type: 'model/gltf-binary' }), {
        status: 200,
        headers: { 'Content-Type': 'model/gltf-binary' },
      }),
  });

  await assert.rejects(
    () =>
      fetchAuthenticatedAssetBlob(
        '/fabrication/assets/empty/download',
        undefined,
        undefined,
        dependencies,
      ),
    /empty or invalid/,
  );
});

test('downloads STL through the native authenticated asset path', async () => {
  const responseBlob = new Blob(['stl-data'], { type: 'model/stl' });
  const dependencies = createDependencies({
    fetch: async () =>
      new Response(responseBlob, {
        status: 200,
        headers: { 'Content-Type': 'model/stl' },
      }),
  });

  const result = await fetchAuthenticatedAssetBlob(
    '/fabrication/assets/cast/download',
    undefined,
    undefined,
    dependencies,
  );

  assert.equal(result.type, 'model/stl');
  assert.equal(result.size, 8);
});

test('keeps preview object URLs alive until cleanup and revokes the old URL when replaced', () => {
  const firstBlob = new Blob(['preview-a'], { type: 'model/gltf-binary' });
  const secondBlob = new Blob(['preview-b'], { type: 'model/gltf-binary' });
  const firstUrl = createAssetObjectUrl(firstBlob, 'preview');
  const secondUrl = createAssetObjectUrl(secondBlob, 'preview');
  const replacedUrl = replaceAssetObjectUrl(firstUrl, secondUrl, 'preview');

  assert.equal(replacedUrl, secondUrl);
  assert.equal(revokedUrls.has(firstUrl), true);
  assert.equal(revokedUrls.has(secondUrl), false);

  revokeAssetObjectUrl(secondUrl, 'preview');
  assert.equal(revokedUrls.has(secondUrl), true);
});

test('revokes manual download URLs after the click cycle begins', async () => {
  const blob = new Blob(['manual-download'], { type: 'model/gltf-binary' });
  const url = createAssetObjectUrl(blob, 'manual');
  scheduleRevokeAssetObjectUrl(url, 'manual', 0);

  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(revokedUrls.has(url), true);
});

test('preview failure does not block a later manual download request', async () => {
  await assert.rejects(() =>
    fetchAuthenticatedAssetBlob('/assets/preview-failure.glb', {
      get: async () => {
        throw new Error('preview failed');
      },
    }),
  );

  const blob = new Blob(['manual-download'], { type: 'model/gltf-binary' });
  const result = await fetchAuthenticatedAssetBlob('/assets/manual.glb', {
    get: async () => ({ data: blob }),
  });

  assert.equal(result.size, 15);
  assert.equal(result.type, 'model/gltf-binary');
});

test('rejects empty and non-Blob injected client payloads', async () => {
  await assert.rejects(() =>
    fetchAuthenticatedAssetBlob('/assets/empty.glb', {
      get: async () => ({ data: new Blob([], { type: 'model/gltf-binary' }) }),
    }),
  );

  await assert.rejects(() =>
    fetchAuthenticatedAssetBlob('/assets/not-a-blob.glb', {
      get: async () => ({ data: 'nope' }),
    }),
  );
});
