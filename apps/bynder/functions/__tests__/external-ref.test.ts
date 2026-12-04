import { jest } from '@jest/globals';

const mockFetch = jest.fn() as jest.MockedFunction<typeof fetch>;
global.fetch = mockFetch;

import { handler } from '../external-ref';

const bynderURL = 'https://test-domain.bynder.com';
const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response;

// Route Bynder calls by URL: OAuth token, media API, public-links.
const mockBynder = (asset: Record<string, unknown>, publicLinks: Response) =>
  mockFetch.mockImplementation(async (url) => {
    const u = String(url);
    if (u.includes('/oauth2/token')) return json({ access_token: 'token', expires_in: 3600 });
    if (u.includes('/api/v4/media/')) return json(asset);
    if (u.includes('/public-links')) return publicLinks;
    throw new Error(`Unexpected fetch ${u}`);
  });

const query = (originalAsset: Record<string, unknown>) =>
  (handler as any)(
    {
      type: 'graphql.query',
      query: `query ($a: JSON!) { asset(originalAsset: $a) { id streamingLinks { hls dash embedCode } selectedFile { url width height fileSize } } }`,
      variables: { a: originalAsset },
    },
    // Unique clientId per call so the in-memory token cache never leaks between tests.
    { appInstallationParameters: { bynderURL, clientId: `id-${Math.random()}`, clientSecret: 'secret' } }
  );

describe('external-ref GraphQL', () => {
  beforeEach(() => mockFetch.mockReset());

  test('returns the stored selectedFile and live streamingLinks for a video', async () => {
    mockBynder(
      { id: '0C390AC8-B6AC-4FE3-91C96B462AA06409', name: 'v', type: 'video', dateCreated: '2026-01-01T00:00:00Z', dateModified: '2026-01-01T00:00:00Z' },
      json({ hls: 'https://x/play-hls2.m3u8', dash: 'https://x/play-dash.mpd', embed_code: '<div></div>' })
    );

    const res = await query({ id: '0C390AC8-B6AC-4FE3-91C96B462AA06409', selectedFile: { url: 'https://x/play-hls2.m3u8' } });

    expect(res.errors).toBeUndefined();
    expect(res.data.asset).toEqual({
      id: '0C390AC8-B6AC-4FE3-91C96B462AA06409',
      streamingLinks: { hls: 'https://x/play-hls2.m3u8', dash: 'https://x/play-dash.mpd', embedCode: '<div></div>' },
      selectedFile: { url: 'https://x/play-hls2.m3u8', width: null, height: null, fileSize: null },
    });
  });

  test('video: uses stored streamingLinks without calling public-links', async () => {
    const stored = { hls: 'https://x/stored.m3u8', dash: 'https://x/stored.mpd', embedCode: '<div></div>' };
    mockBynder(
      { id: '0C390AC8-B6AC-4FE3-91C96B462AA06409', name: 'v', type: 'video', dateCreated: '2026-01-01T00:00:00Z', dateModified: '2026-01-01T00:00:00Z' },
      json({}, 500)
    );

    const res = await query({ id: '0C390AC8-B6AC-4FE3-91C96B462AA06409', streamingLinks: stored, selectedFile: { url: stored.dash, fileSize: 3221225472 } });

    expect(res.errors).toBeUndefined();
    expect(res.data.asset.streamingLinks).toEqual(stored);
    expect(res.data.asset.selectedFile.fileSize).toBe(3221225472); // > 32-bit Int
    expect(mockFetch.mock.calls.some(([u]) => String(u).includes('/public-links'))).toBe(false);
  });

  test('video: null streamingLinks when Bynder returns 200 with no links', async () => {
    mockBynder(
      { id: '0C390AC8-B6AC-4FE3-91C96B462AA06409', name: 'v', type: 'video', dateCreated: '2026-01-01T00:00:00Z', dateModified: '2026-01-01T00:00:00Z' },
      json({})
    );

    const res = await query({ id: '0C390AC8-B6AC-4FE3-91C96B462AA06409', streamingLinks: {} });

    expect(res.errors).toBeUndefined();
    expect(res.data.asset.streamingLinks).toBeNull();
  });

  test('image: no public-links call, null streamingLinks, selectedFile null when not stored', async () => {
    mockBynder(
      { id: '2E458B96-031A-4379-AD69768881852AF0', name: 'i', type: 'image', dateCreated: '2026-01-01T00:00:00Z', dateModified: '2026-01-01T00:00:00Z' },
      json({}, 500)
    );

    const res = await query({ id: '2E458B96-031A-4379-AD69768881852AF0' });

    expect(res.errors).toBeUndefined();
    expect(res.data.asset.streamingLinks).toBeNull();
    expect(res.data.asset.selectedFile).toBeNull();
    expect(mockFetch.mock.calls.some(([u]) => String(u).includes('/public-links'))).toBe(false);
  });
});
