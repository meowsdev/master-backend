import { SiteMetaService } from './site-meta.service';

function build(saved: Record<string, unknown> | null = null) {
  const prisma = {
    setting: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          saved ? { value: saved, updatedAt: new Date('2026-12-19') } : null,
        ),
      upsert: jest.fn(
        ({
          create,
          update,
        }: {
          create?: { value: unknown };
          update: { value: unknown };
        }) =>
          Promise.resolve({
            value: (update ?? create).value,
            updatedAt: new Date('2026-12-19'),
          }),
      ),
    },
  };
  return { prisma, service: new SiteMetaService(prisma as never) };
}

describe('SiteMetaService', () => {
  it('reads back as empty until an admin saves one', async () => {
    const { service } = build();
    await expect(service.get()).resolves.toEqual({
      shareTitle: null,
      shareDescription: null,
      shareImageUrl: null,
      faviconUrl: null,
      updatedAt: null,
    });
  });

  it('keeps a field the admin did not send', async () => {
    const { prisma, service } = build({
      shareTitle: 'Old',
      faviconUrl: 'https://x/i.png',
    });
    await service.update({ shareDescription: 'New line' }, 'admin');
    const written = (
      prisma.setting.upsert.mock.calls[0] as [
        { update: { value: Record<string, unknown> } },
      ]
    )[0].update.value;
    expect(written).toEqual({
      shareTitle: 'Old',
      faviconUrl: 'https://x/i.png',
      shareDescription: 'New line',
    });
  });

  it('an empty string clears a field back to the built-in one', async () => {
    const { prisma, service } = build({ shareTitle: 'Old' });
    await service.update({ shareTitle: '   ' }, 'admin');
    const written = (
      prisma.setting.upsert.mock.calls[0] as [
        { update: { value: Record<string, unknown> } },
      ]
    )[0].update.value;
    expect(written.shareTitle).toBeNull();
  });
});
