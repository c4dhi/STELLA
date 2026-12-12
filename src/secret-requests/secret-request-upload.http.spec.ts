import { jest } from '@jest/globals';
import { Body, Controller, INestApplication, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { AllExceptionsFilter } from '../common/filters/http-exception.filter.js';
import { bodyParsers } from '../common/body-parsers.js';
import { SecretRequestUploadController } from './secret-request-upload.controller.js';
import { SecretRequestsService } from './secret-requests.service.js';
import { parseDotenv } from './dotenv.util.js';

/**
 * Over HTTP, with the body parsers main.ts runs (#1078): a .env file sent the
 * way curl --data-binary sends it must reach the service byte for byte.
 */
@Controller('echo')
class EchoController {
  @Post()
  echo(@Body() body: unknown) {
    return { body };
  }
}

const PEM = '-----BEGIN PRIVATE KEY-----\nMIIEv+QIB/ADA%2BNBg==\n-----END PRIVATE KEY-----';
const ENV_FILE = [
  'OPENAI_API_KEY=sk-a+b/c==',
  'ENCODED=a%2Bb%20c',
  'QUERYISH=x=1&y=2',
  `PRIVATE_KEY="${PEM}"`,
  '',
].join('\n');

describe('secret request upload over HTTP (#1078)', () => {
  let app: INestApplication;
  let url: string;
  const fill = jest.fn(async (_token: string, input: { envFile?: string }) => ({
    keysSet: Object.keys(parseDotenv(input.envFile ?? '').values),
    ignored: [],
    extra: [],
    missing: [],
    problems: [],
  }));

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [SecretRequestUploadController, EchoController],
      providers: [
        { provide: SecretRequestsService, useValue: { fill } },
        Reflector,
        // No login: the upload route must be reachable without one.
        { provide: APP_GUARD, useValue: { canActivate: () => true } },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false, bodyParser: false });
    for (const parser of bodyParsers()) app.use(parser);
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0);
    url = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
  });

  const upload = (body: string, contentType: string, query = '') =>
    fetch(`${url}/secret-requests/upload/tok-1${query}`, {
      method: 'POST',
      headers: { 'Content-Type': contentType },
      body,
    });

  it.each([
    // curl --data-binary without -H sends this, and urlencoded would mangle it.
    'application/x-www-form-urlencoded',
    'text/plain',
    'application/octet-stream',
  ])('passes the file through untouched as %s', async (contentType) => {
    fill.mockClear();
    const res = await upload(ENV_FILE, contentType);
    expect(res.status).toBe(200);
    const [token, input, origin] = fill.mock.calls[0] as any[];
    expect(token).toBe('tok-1');
    expect(input.envFile).toBe(ENV_FILE);
    expect(origin.via).toBe('upload');
    expect(parseDotenv(input.envFile).values).toEqual({
      OPENAI_API_KEY: 'sk-a+b/c==',
      ENCODED: 'a%2Bb%20c',
      QUERYISH: 'x=1&y=2',
      PRIVATE_KEY: PEM,
    });
    // Key names back, never a value.
    const body = await res.text();
    expect(JSON.parse(body).keysSet).toEqual(['OPENAI_API_KEY', 'ENCODED', 'QUERYISH', 'PRIVATE_KEY']);
    expect(body).not.toContain('sk-a');
  });

  it('passes the key that holds a connector token', async () => {
    fill.mockClear();
    await upload('A=1\nTOKEN=t\n', 'text/plain', '?key=TOKEN');
    expect((fill.mock.calls[0] as any[])[1].key).toBe('TOKEN');
    expect((await upload('A=1', 'text/plain', '?key=bad%20name')).status).toBe(400);
  });

  it('refuses an empty body and a file over 64 KiB', async () => {
    expect((await upload('', 'text/plain')).status).toBe(400);
    const big = await upload(`A=${'x'.repeat(70 * 1024)}`, 'text/plain');
    expect(big.status).toBe(413);
    expect((await big.json()).message).toContain('64 KB');
  });

  it('leaves every other route on JSON', async () => {
    const res = await fetch(`${url}/echo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ a: 'b+c' }),
    });
    expect(await res.json()).toEqual({ body: { a: 'b+c' } });
  });
});
