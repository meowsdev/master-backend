import { chatImageExtension, isChatImageUrl } from './chat-image';

describe('chat images', () => {
  const id = '6e7f4f75-d1dc-49eb-90ad-854d8fe363d0';

  it('takes only our own chat photo uploads', () => {
    expect(isChatImageUrl(`/uploads/chat-images/${id}.webp`)).toBe(true);
    expect(isChatImageUrl(`/uploads/chat-images/${id}.jpg`)).toBe(true);
    expect(isChatImageUrl(null)).toBe(false);
    expect(
      isChatImageUrl(`https://evil.example/uploads/chat-images/${id}.jpg`),
    ).toBe(false);
    expect(isChatImageUrl(`/uploads/chat-images/${id}.svg`)).toBe(false);
    expect(isChatImageUrl(`/uploads/order-images/${id}.jpg`)).toBe(false);
    expect(isChatImageUrl(`/uploads/chat-images/../${id}.jpg`)).toBe(false);
  });

  it('knows a photo by its bytes, not its name', () => {
    expect(
      chatImageExtension(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])),
    ).toBe('.jpg');
    expect(
      chatImageExtension(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]),
      ),
    ).toBe('.png');
    expect(
      chatImageExtension(
        Buffer.concat([
          Buffer.from('RIFF'),
          Buffer.from([1, 2, 3, 4]),
          Buffer.from('WEBPVP8 '),
        ]),
      ),
    ).toBe('.webp');
    expect(
      chatImageExtension(Buffer.from('<svg onload="alert(1)">')),
    ).toBeNull();
    expect(chatImageExtension(Buffer.from('GIF89a'))).toBeNull();
  });
});
