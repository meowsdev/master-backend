import { isVoiceMessageUrl } from './voice-message';

describe('isVoiceMessageUrl', () => {
  const id = '6e7f4f75-d1dc-49eb-90ad-854d8fe363d0';

  it('takes our own voice upload, with or without its length', () => {
    expect(isVoiceMessageUrl(`/uploads/voice-messages/${id}.webm`)).toBe(true);
    expect(isVoiceMessageUrl(`/uploads/voice-messages/${id}.mp4?d=12`)).toBe(
      true,
    );
  });

  it('refuses anything else', () => {
    expect(isVoiceMessageUrl(null)).toBe(false);
    expect(
      isVoiceMessageUrl(
        `https://evil.example/uploads/voice-messages/${id}.webm`,
      ),
    ).toBe(false);
    expect(isVoiceMessageUrl(`/uploads/order-images/${id}.png`)).toBe(false);
    expect(isVoiceMessageUrl(`/uploads/voice-messages/../${id}.webm`)).toBe(
      false,
    );
    expect(
      isVoiceMessageUrl(`/uploads/voice-messages/${id}.webm?d=12&x=1`),
    ).toBe(false);
  });
});
