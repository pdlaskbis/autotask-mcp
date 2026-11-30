// Regression test, 2026-11-29: the picklist cache never expired. A sub-issue
// reactivated in Autotask (504 GDAP) read inactive all day through
// autotask_get_field_info, and issue types turned off kept reading active,
// until the container restarted. Entries now expire, and failed or empty loads
// are never cached.

import { PicklistCache, resolvePicklistTtl, DEFAULT_PICKLIST_TTL_MS, FieldInfo } from '../src/services/picklist.cache';
import { Logger } from '../src/utils/logger';

const logger = new Logger('error');

const fieldsWith = (active: boolean): FieldInfo[] => [{
  name: 'subIssueType', dataType: 'integer', isRequired: false, isReadOnly: false,
  isQueryable: true, isReference: false, isPickList: true,
  picklistValues: [{ value: '504', label: 'GDAP', isActive: active, parentValue: '24' }],
}];

describe('PicklistCache expiry', () => {
  test('serves from cache inside the TTL, reloads after it', async () => {
    let clock = 0;
    let active = false;
    const load = jest.fn(async () => fieldsWith(active));
    const cache = new PicklistCache(logger, load, 1000, () => clock);

    expect((await cache.getFields('Tickets'))[0].picklistValues![0].isActive).toBe(false);
    active = true;                     // changed in Autotask
    clock = 999;
    expect((await cache.getFields('Tickets'))[0].picklistValues![0].isActive).toBe(false);
    expect(load).toHaveBeenCalledTimes(1);

    clock = 1000;                      // TTL reached: goes live again
    expect((await cache.getFields('Tickets'))[0].picklistValues![0].isActive).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
  });

  test('a failed (empty) load is not cached', async () => {
    let fail = true;
    const load = jest.fn(async () => (fail ? [] : fieldsWith(true)));
    const cache = new PicklistCache(logger, load, 60_000, () => 0);

    expect(await cache.getFields('Tickets')).toEqual([]);
    fail = false;
    expect((await cache.getFields('Tickets')).length).toBe(1);
    expect(load).toHaveBeenCalledTimes(2);
  });

  test('TTL 0 means every call goes live', async () => {
    const load = jest.fn(async () => fieldsWith(true));
    const cache = new PicklistCache(logger, load, 0, () => 0);
    await cache.getFields('Tickets');
    await cache.getFields('Tickets');
    expect(load).toHaveBeenCalledTimes(2);
  });

  test('resolvePicklistTtl reads PICKLIST_CACHE_TTL_MS safely', () => {
    expect(resolvePicklistTtl(undefined)).toBe(DEFAULT_PICKLIST_TTL_MS);
    expect(resolvePicklistTtl('')).toBe(DEFAULT_PICKLIST_TTL_MS);
    expect(resolvePicklistTtl('abc')).toBe(DEFAULT_PICKLIST_TTL_MS);
    expect(resolvePicklistTtl('-5')).toBe(DEFAULT_PICKLIST_TTL_MS);
    expect(resolvePicklistTtl('0')).toBe(0);
    expect(resolvePicklistTtl('300000')).toBe(300000);
  });
});
