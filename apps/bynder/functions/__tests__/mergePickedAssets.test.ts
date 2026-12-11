import { mergePickedAssets } from '../../utils/mergePickedAssets';

const ids = (assets: { id: string }[]) => assets.map((a) => a.id);

describe('mergePickedAssets', () => {
  it('keeps the stored order and appends new picks', () => {
    const current = [{ id: 'C' }, { id: 'A' }, { id: 'B' }];
    const result = [{ id: 'A' }, { id: 'B' }, { id: 'D' }, { id: 'C' }];
    expect(ids(mergePickedAssets(current, result))).toEqual(['C', 'A', 'B', 'D']);
  });

  it('drops assets unticked in the picker', () => {
    expect(ids(mergePickedAssets([{ id: 'A' }, { id: 'B' }, { id: 'C' }], [{ id: 'C' }, { id: 'A' }]))).toEqual(['A', 'C']);
  });

  it('uses the picker copy of kept assets and matches ids case-insensitively', () => {
    const merged = mergePickedAssets([{ id: 'abc', v: 1 }], [{ id: 'ABC', v: 2 }]);
    expect(merged).toEqual([{ id: 'ABC', v: 2 }]);
  });

  it('handles an empty field', () => {
    expect(ids(mergePickedAssets(undefined, [{ id: 'B' }, { id: 'A' }]))).toEqual(['B', 'A']);
  });
});

describe('mergePickedAssets id formats and duplicates', () => {
  const uuid = '2E458B96-031A-4379-AD69768881852AF0';
  const b64 = Buffer.from(`Asset_id ${uuid}`).toString('base64');

  it('matches a legacy base64 Compact View id to the picker databaseId', () => {
    const merged = mergePickedAssets([{ id: 'B' }, { id: b64 }], [{ id: uuid }, { id: 'B' }]);
    expect(ids(merged)).toEqual(['B', uuid]);
  });

  it('matches ids with different dash layouts', () => {
    const merged = mergePickedAssets([{ id: '2e458b96-031a-4379-ad69-768881852af0' }, { id: 'B' }], [{ id: 'B' }, { id: uuid }]);
    expect(ids(merged)).toEqual([uuid, 'B']);
  });

  it('drops duplicate stored copies the picker only returns once', () => {
    expect(ids(mergePickedAssets([{ id: 'A' }, { id: 'B' }, { id: 'A' }], [{ id: 'B' }, { id: 'A' }]))).toEqual(['A', 'B']);
  });

  it('keeps every picked entry, including repeated or missing ids', () => {
    const merged = mergePickedAssets([{ id: 'A' }], [{ id: 'A', f: 1 }, { id: 'A', f: 2 }, { id: '' }, { id: '' }] as any[]);
    expect(merged).toEqual([{ id: 'A', f: 1 }, { id: 'A', f: 2 }, { id: '' }, { id: '' }]);
  });
});
