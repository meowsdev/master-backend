import { FastSmsGateway, parseSendReply } from './fastsms.gateway';

const account = {
  name: 'A' as const,
  apiKey: 'key-a',
  senderId: '8809600000000',
};
const BASE = 'https://gateway.test';

const reply = (body: string, status = 200) =>
  ({
    ok: status < 400,
    status,
    text: () => Promise.resolve(body),
  }) as unknown as Response;

describe('parseSendReply', () => {
  it('reads the documented per-number reply', () => {
    expect(
      parseSendReply(
        '{"response":[{"status":0,"id":296334,"msisdn":"8801712345678"}]}',
        ['8801712345678'],
      ),
    ).toEqual([{ msisdn: '8801712345678', status: 0, messageId: '296334' }]);
  });

  it('reads the array the live gateway really sends, with no "response" around it', () => {
    // What /smsapiv4 answered in production on 2026-12-19; status 0 is Success.
    expect(
      parseSendReply('[{"status":0,"id":5465680,"msisdn":"8801844909225"}]', [
        '8801844909225',
      ]),
    ).toEqual([{ msisdn: '8801844909225', status: 0, messageId: '5465680' }]);
  });

  it('reads a bare array for several numbers at once', () => {
    expect(
      parseSendReply(
        '[{"status":0,"id":1,"msisdn":"8801712345678"},{"status":110,"id":2,"msisdn":"8801812345678"}]',
        ['8801712345678', '8801812345678'],
      ),
    ).toEqual([
      { msisdn: '8801712345678', status: 0, messageId: '1' },
      { msisdn: '8801812345678', status: 110, messageId: '2' },
    ]);
  });

  it('applies a bare code to every number', () => {
    expect(
      parseSendReply('{"response":1000}', ['8801712345678', '8801812345678']),
    ).toEqual([
      { msisdn: '8801712345678', status: 1000, messageId: null },
      { msisdn: '8801812345678', status: 1000, messageId: null },
    ]);
    expect(parseSendReply('106', ['8801712345678'])?.[0].status).toBe(106);
  });

  it('gives up on anything else', () => {
    expect(parseSendReply('<html>oops</html>', ['8801712345678'])).toBeNull();
    expect(
      parseSendReply('{"response":"hello"}', ['8801712345678']),
    ).toBeNull();
  });
});

describe('FastSmsGateway', () => {
  const gateway = new FastSmsGateway();
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch');
  });
  afterEach(() => fetchMock.mockRestore());

  it('sends a one-part English SMS as JSON to smsapiv4', async () => {
    fetchMock.mockResolvedValue(
      reply('{"response":[{"status":0,"id":1,"msisdn":"8801712345678"}]}'),
    );
    const outcome = await gateway.send(BASE, 1000, {
      account,
      numbers: ['8801712345678', '8801812345678'],
      text: 'Hi',
      isUnicode: false,
      segments: 1,
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${BASE}/smsapiv4`);
    expect(JSON.parse(init.body as string)).toEqual({
      api_key: 'key-a',
      senderid: '8809600000000',
      type: 'text',
      scheduledDateTime: '',
      msg: 'Hi',
      contacts: '8801712345678+8801812345678',
    });
    expect(outcome.kind).toBe('REPLIED');
  });

  it('sends Bangla / long SMS to smsapiv3 with smsformat=8 and type=long', async () => {
    fetchMock.mockResolvedValue(
      reply('{"response":[{"status":0,"id":2,"msisdn":"8801712345678"}]}'),
    );
    await gateway.send(BASE, 1000, {
      account,
      numbers: ['8801712345678'],
      text: 'আপনার কোড',
      isUnicode: true,
      segments: 2,
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${BASE}/smsapiv3`);
    const params = new URLSearchParams(init.body as string);
    expect(Object.fromEntries(params)).toEqual({
      apikey: 'key-a',
      sender: '8809600000000',
      msisdn: '8801712345678',
      smstext: 'আপনার কোড',
      type: 'long',
      smsformat: '8',
    });
  });

  it('calls a timeout UNKNOWN (maybe sent) and a refused connection NOT_SENT', async () => {
    fetchMock.mockRejectedValueOnce(
      Object.assign(new Error('timed out'), { name: 'TimeoutError' }),
    );
    expect(
      await gateway.send(BASE, 1, {
        account,
        numbers: ['8801712345678'],
        text: 'x',
        isUnicode: false,
        segments: 1,
      }),
    ).toEqual({ kind: 'UNKNOWN', reason: 'TIMEOUT' });

    fetchMock.mockRejectedValueOnce(
      Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'ECONNREFUSED' },
      }),
    );
    expect(
      await gateway.send(BASE, 1, {
        account,
        numbers: ['8801712345678'],
        text: 'x',
        isUnicode: false,
        segments: 1,
      }),
    ).toEqual({ kind: 'NOT_SENT', reason: 'NETWORK ECONNREFUSED' });

    fetchMock.mockRejectedValueOnce(
      Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'ECONNRESET' },
      }),
    );
    expect(
      (
        await gateway.send(BASE, 1, {
          account,
          numbers: ['8801712345678'],
          text: 'x',
          isUnicode: false,
          segments: 1,
        })
      ).kind,
    ).toBe('UNKNOWN');
  });

  it('calls an HTTP error without a status NOT_SENT, and an unreadable 200 UNKNOWN', async () => {
    fetchMock.mockResolvedValueOnce(reply('Bad Gateway', 502));
    expect(
      await gateway.send(BASE, 1, {
        account,
        numbers: ['8801712345678'],
        text: 'x',
        isUnicode: false,
        segments: 1,
      }),
    ).toEqual({ kind: 'NOT_SENT', reason: 'HTTP 502' });
    fetchMock.mockResolvedValueOnce(reply('ok?'));
    expect(
      (
        await gateway.send(BASE, 1, {
          account,
          numbers: ['8801712345678'],
          text: 'x',
          isUnicode: false,
          segments: 1,
        })
      ).kind,
    ).toBe('UNKNOWN');
  });

  it('reads the balance, and an error code as an error', async () => {
    fetchMock.mockResolvedValueOnce(reply('{"response":"10.0"}'));
    expect(await gateway.balance(BASE, 1000, account)).toEqual({ balance: 10 });
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      `${BASE}/getbalancev3?apikey=key-a`,
    );

    fetchMock.mockResolvedValueOnce(reply('{"response":"106"}'));
    expect(await gateway.balance(BASE, 1000, account)).toEqual({
      balance: null,
      error: '106 Incorrect API Key',
    });
  });
});
