import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResultsTable } from '../components/ResultsTable';
import { MatchField } from '../types';
import { useFindReplace } from './useFindReplace';

const { sdk } = vi.hoisted(() => ({
  sdk: {
    ids: { space: 'space-id', environment: 'environment-id', environmentAlias: undefined as string | undefined },
    hostnames: { webapp: 'app.contentful.com' },
    locales: { names: { 'en-US': 'English' } },
    cma: { contentType: { getMany: vi.fn().mockResolvedValue({ items: [], total: 0 }) } },
  },
}));

vi.mock('@contentful/react-apps-toolkit', () => ({ useSDK: () => sdk }));

const field: MatchField = {
  id: 'title',
  fullId: 'entry-id:title',
  name: 'Title',
  entryTitle: 'Entry title',
  entryContentTypeId: 'article',
  entryContentTypeName: 'Article',
  entryId: 'entry-id',
  original: 'before',
  updated: 'after',
  diffLines: [],
  updateSuccess: false,
  publishSuccess: false,
};

afterEach(cleanup);

describe('result entry links', () => {
  it.each([
    ['alias-id', 'alias-id'],
    [undefined, 'environment-id'],
  ])('uses the active alias %s or the environment', async (alias, expectedEnvironment) => {
    sdk.ids.environmentAlias = alias;
    const { result } = renderHook(() => useFindReplace());
    await waitFor(() => expect(result.current.state.environment).toBe(expectedEnvironment));

    act(() => result.current.resetState());

    render(
      <ResultsTable
        fields={[field]}
        selectedEntries={{}}
        allSelected={false}
        spaceId={result.current.state.spaceId}
        selectedCount={0}
        processedCount={0}
        environment={result.current.state.environment}
        webappHostname={result.current.webappHostname}
        onEntrySelectionChange={vi.fn()}
        onSelectAllChange={vi.fn()}
      />,
    );

    expect(screen.getByRole('link', { name: 'Entry title' }).getAttribute('href')).toBe(
      `https://app.contentful.com/spaces/space-id/environments/${expectedEnvironment}/entries/entry-id`,
    );
  });
});
