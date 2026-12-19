import { pageArgs, PageQueryDto } from './pagination';

describe('pageArgs', () => {
  afterEach(() => delete process.env.ORDER_LIST_MAX);

  /*
   * The promise this change rests on: a client that sends nothing must get exactly the query it got
   * before, so the live web app is unaffected until it opts in.
   */
  it('adds nothing at all when the caller sends nothing', () => {
    expect(pageArgs(undefined)).toEqual({});
    expect(pageArgs({})).toEqual({});
    expect(pageArgs(undefined, 'ORDER_LIST_MAX')).toEqual({});
  });

  it('takes the limit the caller asked for', () => {
    expect(pageArgs({ limit: 50 })).toEqual({ take: 50 });
  });

  it('reads the next page from the cursor', () => {
    const cursor = new Date('2026-12-01T10:00:00.000Z');
    expect(pageArgs({ limit: 50, cursor })).toEqual({
      take: 50,
      where: { createdAt: { lt: cursor } },
    });
  });

  it('pages without a limit when only a cursor is given', () => {
    const cursor = new Date('2026-12-01T10:00:00.000Z');
    expect(pageArgs({ cursor })).toEqual({
      where: { createdAt: { lt: cursor } },
    });
  });

  describe('the ORDER_LIST_MAX safety net', () => {
    it('caps a client that sent no limit', () => {
      process.env.ORDER_LIST_MAX = '200';
      expect(pageArgs({}, 'ORDER_LIST_MAX')).toEqual({ take: 200 });
    });

    it('lets an explicit smaller limit win', () => {
      process.env.ORDER_LIST_MAX = '200';
      expect(pageArgs({ limit: 20 }, 'ORDER_LIST_MAX')).toEqual({ take: 20 });
    });

    it('ignores a nonsense value instead of capping at 0', () => {
      for (const value of ['0', '-5', 'abc', '', '1.5']) {
        process.env.ORDER_LIST_MAX = value;
        expect(pageArgs({}, 'ORDER_LIST_MAX')).toEqual({});
      }
    });

    it('does nothing unless the caller names the variable', () => {
      process.env.ORDER_LIST_MAX = '200';
      expect(pageArgs({})).toEqual({});
    });
  });

  it('is a plain DTO, so ValidationPipe can reject a bad limit', () => {
    const dto = new PageQueryDto();
    expect(dto.limit).toBeUndefined();
    expect(dto.cursor).toBeUndefined();
  });
});
