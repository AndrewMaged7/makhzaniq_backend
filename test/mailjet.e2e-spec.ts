import { parseSender, sendWithMailjet } from '../src/integrations/mail.service';

const keys = { apiKey: 'k', secretKey: 's' };
const mail = { to: 'a@example.com', subject: 'Code', text: '123456' };
const realFetch = global.fetch;

afterEach(() => {
  global.fetch = realFetch;
});

describe('Mailjet delivery', () => {
  it('reads the sender name and address', () => {
    expect(parseSender('makhzaniq <a@b.com>')).toEqual({ Email: 'a@b.com', Name: 'makhzaniq' });
    expect(parseSender('a@b.com')).toEqual({ Email: 'a@b.com' });
  });

  it('posts the message with basic auth', async () => {
    const calls: any[] = [];
    global.fetch = (async (url: any, init: any) => {
      calls.push([url, init]);
      return new Response(JSON.stringify({ Messages: [{ Status: 'success' }] }));
    }) as typeof fetch;
    await sendWithMailjet(keys, 'x <a@b.com>', mail);
    expect(calls[0][0]).toBe('https://api.mailjet.com/v3.1/send');
    expect(calls[0][1].headers.Authorization).toBe(`Basic ${Buffer.from('k:s').toString('base64')}`);
    expect(JSON.parse(calls[0][1].body).Messages[0]).toMatchObject({ To: [{ Email: mail.to }], TextPart: mail.text });
  });

  it('fails without leaking the message, so the job retries', async () => {
    global.fetch = (async () => new Response(JSON.stringify({ Messages: [{ Status: 'error', detail: mail.text }] }), { status: 400 })) as typeof fetch;
    await expect(sendWithMailjet(keys, 'a@b.com', mail)).rejects.toThrow(/^Mailjet 400$/);
  });
});
