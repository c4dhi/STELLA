import { jest } from '@jest/globals';
import { SurveyImagesService } from './survey-images.service.js';

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
]);

function make(fetchImpl?: jest.Mock) {
  const prisma: any = {
    surveyImage: {
      create: jest.fn(async ({ data }: any) => ({
        id: 'img-1',
        ...data,
      })),
    },
  };
  const storage: any = { upload: jest.fn(async () => '/data/survey-image.png') };
  return {
    service: new SurveyImagesService(prisma, storage, fetchImpl as any),
    prisma,
    storage,
  };
}

function fakeResponse(opts: {
  ok?: boolean;
  status?: number;
  chunks?: Buffer[];
}) {
  const chunks = opts.chunks ?? [PNG_BYTES];
  let i = 0;
  return {
    ok: opts.ok ?? true,
    status: opts.status ?? 200,
    body: {
      getReader: () => ({
        read: async () => {
          if (i < chunks.length) return { done: false, value: chunks[i++] };
          return { done: true, value: undefined };
        },
        cancel: async () => {},
      }),
    },
  };
}

describe('SurveyImagesService.uploadFromUrl', () => {
  it('refuses a URL that plainly names a private host, without fetching', async () => {
    const fetchImpl = jest.fn();
    const { service } = make(fetchImpl);
    await expect(
      service.uploadFromUrl('user-1', 'http://localhost/x.png'),
    ).rejects.toThrow(/private address/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses a non-http(s) URL', async () => {
    const { service } = make(jest.fn());
    await expect(
      service.uploadFromUrl('user-1', 'ftp://example.com/x.png'),
    ).rejects.toThrow(/https?:\/\//);
  });

  it('refuses an unparseable URL', async () => {
    const { service } = make(jest.fn());
    await expect(service.uploadFromUrl('user-1', 'not a url')).rejects.toThrow(
      /valid URL/,
    );
  });

  it('refuses a non-ok response', async () => {
    const fetchImpl = jest.fn(async () => fakeResponse({ ok: false, status: 404 }));
    const { service } = make(fetchImpl);
    await expect(
      service.uploadFromUrl('user-1', 'https://example.com/x.png'),
    ).rejects.toThrow(/404/);
  });

  it('refuses a body over the size limit, even spread across several chunks', async () => {
    const big = Buffer.alloc(3 * 1024 * 1024);
    const fetchImpl = jest.fn(async () =>
      fakeResponse({ chunks: [big, big, big] }),
    );
    const { service } = make(fetchImpl);
    await expect(
      service.uploadFromUrl('user-1', 'https://example.com/x.png'),
    ).rejects.toThrow(/5 MB/);
  });

  it('refuses bytes that are not a recognized image type', async () => {
    const fetchImpl = jest.fn(async () =>
      fakeResponse({ chunks: [Buffer.from('not an image')] }),
    );
    const { service } = make(fetchImpl);
    await expect(
      service.uploadFromUrl('user-1', 'https://example.com/x.png'),
    ).rejects.toThrow(/PNG, JPEG, GIF or WebP/);
  });

  it('stores the fetched bytes the same way as a direct upload', async () => {
    const fetchImpl = jest.fn(async () => fakeResponse({}));
    const { service, prisma, storage } = make(fetchImpl);
    const result = await service.uploadFromUrl(
      'user-1',
      'https://example.com/x.png',
    );
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://example.com/x.png',
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(storage.upload).toHaveBeenCalledWith(
      'survey-image.png',
      expect.any(Buffer),
    );
    expect(prisma.surveyImage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ownerId: 'user-1', mimeType: 'image/png' }),
      }),
    );
    expect(result).toEqual({
      id: 'img-1',
      mimeType: 'image/png',
      sizeBytes: PNG_BYTES.length,
      path: '/survey-images/img-1',
    });
  });
});
