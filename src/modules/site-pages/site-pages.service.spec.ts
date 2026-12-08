import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SitePagesService } from './site-pages.service';

function build() {
  const prisma = {
    sitePage: {
      findMany: jest.fn().mockResolvedValue([
        {
          key: 'ABOUT',
          title: 'About Us',
          updatedAt: new Date('2026-12-07'),
        },
      ]),
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn(({ create }: { create: Record<string, unknown> }) =>
        Promise.resolve({
          ...create,
          contact: create.contact === Prisma.DbNull ? null : create.contact,
          updatedAt: new Date(),
        }),
      ),
    },
  };
  return { service: new SitePagesService(prisma as never), prisma };
}

describe('SitePagesService', () => {
  it('lists the pages in Settings order, saved or not', async () => {
    const { service } = build();
    const pages = await service.list();
    expect(pages.map((page) => page.key)).toEqual([
      'ABOUT',
      'CONTACT',
      'TERMS',
      'PRIVACY',
      'REFUND',
      'DELIVERY',
      'DELETE_ACCOUNT',
    ]);
    expect(pages[0].title).toBe('About Us');
    expect(pages[1].updatedAt).toBeNull();
  });

  it('gives null for a page never written, and refuses unknown pages', async () => {
    const { service } = build();
    await expect(service.get('privacy')).resolves.toBeNull();
    await expect(service.get('SECRET')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('saves trimmed text, drops empty sections, keeps contact details only on Contact Us', async () => {
    const { service, prisma } = build();
    const contact = {
      address: ' Dhaka ',
      phone: '01700000000',
      email: 'a@b.c',
      hours: '10-8',
    };
    const about = await service.save(
      'ABOUT',
      {
        title: ' About Us ',
        intro: ' Hi ',
        sections: [
          { heading: 'A', body: 'x' },
          { heading: ' ', body: '' },
        ],
        contact,
      },
      'admin',
    );
    expect(about).toMatchObject({
      key: 'ABOUT',
      title: 'About Us',
      intro: 'Hi',
      sections: [{ heading: 'A', body: 'x' }],
      contact: null,
    });
    const saved = await service.save(
      'CONTACT',
      { title: 'Contact Us', intro: '', sections: [], contact },
      'admin',
    );
    expect(saved.contact).toEqual({
      address: 'Dhaka',
      phone: '01700000000',
      email: 'a@b.c',
      hours: '10-8',
    });
    expect(prisma.sitePage.upsert).toHaveBeenCalledTimes(2);
  });
});
