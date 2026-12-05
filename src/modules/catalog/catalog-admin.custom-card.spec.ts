import { CatalogAdminService } from './catalog-admin.service';

describe('CatalogAdminService Custom card wording', () => {
  function build() {
    const prisma = {
      serviceCategory: {
        findFirst: jest.fn().mockResolvedValue({ id: 'main-1' }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    return { prisma, service: new CatalogAdminService(prisma as never) };
  }

  it('saves the two lines trimmed, and blank clears them back to the standard wording', async () => {
    const { prisma, service } = build();
    await service.updateMainService('main-1', {
      customCardTitle: '  লিস্টে নেই?  ',
      customCardSubtitle: '',
    });
    expect(prisma.serviceCategory.update).toHaveBeenCalledWith({
      where: { id: 'main-1' },
      data: { customCardTitle: 'লিস্টে নেই?', customCardSubtitle: null },
    });
  });

  it('saves the background colour in capitals, and blank goes back to white', async () => {
    const { prisma, service } = build();
    await service.updateMainService('main-1', { customCardColor: '#fffbe7' });
    expect(prisma.serviceCategory.update).toHaveBeenLastCalledWith({
      where: { id: 'main-1' },
      data: { customCardColor: '#FFFBE7' },
    });
    await service.updateMainService('main-1', { customCardColor: '' });
    expect(prisma.serviceCategory.update).toHaveBeenLastCalledWith({
      where: { id: 'main-1' },
      data: { customCardColor: null },
    });
  });

  it('leaves the lines alone when a save does not mention them', async () => {
    const { prisma, service } = build();
    await service.updateMainService('main-1', { isActive: false });
    expect(prisma.serviceCategory.update).toHaveBeenCalledWith({
      where: { id: 'main-1' },
      data: {
        isActive: false,
        customCardTitle: undefined,
        customCardSubtitle: undefined,
      },
    });
  });
});
