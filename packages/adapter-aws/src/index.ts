import {
  createSkyBundleHandler,
  type MetadataAdapter,
  type StorageAdapter,
} from '@skybundle/server-core';

export interface S3ClientLike {
  putObject(params: {
    Bucket: string;
    Key: string;
    Body: Uint8Array;
    ContentType?: string;
  }): Promise<unknown>;
  getObject(params: {
    Bucket: string;
    Key: string;
  }): Promise<{ Body?: { transformToByteArray(): Promise<Uint8Array> } }>;
}

export interface AwsS3StorageOptions {
  client: S3ClientLike;
  bucket: string;
  prefix?: string;
  /** Optional CDN or S3 public base URL (e.g. https://cdn.yourapp.com) */
  publicBaseUrl?: string;
  /** Optional presigned URL resolver so mobile clients download directly from S3/CDN */
  getDownloadUrl?: (key: string) => Promise<string> | string;
}

export interface AwsStorageAdapter extends StorageAdapter {
  resolveDownloadUrl?: (key: string) => Promise<string | null>;
}

export function createS3StorageAdapter(options: AwsS3StorageOptions): AwsStorageAdapter {
  const prefix = options.prefix ? `${options.prefix.replace(/\/$/, '')}/` : '';

  return {
    async putObject(key, data) {
      const fullKey = `${prefix}${key}`;
      await options.client.putObject({
        Bucket: options.bucket,
        Key: fullKey,
        Body: data,
        ContentType: 'application/octet-stream',
      });
      return fullKey;
    },
    async getObject(key) {
      const fullKey = `${prefix}${key}`;
      try {
        const res = await options.client.getObject({
          Bucket: options.bucket,
          Key: fullKey,
        });
        if (!res.Body) return null;
        return await res.Body.transformToByteArray();
      } catch {
        return null;
      }
    },
    async resolveDownloadUrl(key) {
      const fullKey = `${prefix}${key}`;
      if (options.getDownloadUrl) {
        return await options.getDownloadUrl(fullKey);
      }
      if (options.publicBaseUrl) {
        return `${options.publicBaseUrl.replace(/\/$/, '')}/${fullKey}`;
      }
      return null;
    },
  };
}

export interface CreateAwsHandlerOptions {
  storage: AwsStorageAdapter;
  metadata: MetadataAdapter;
  adminToken: string;
  publicKeyPem?: string;
}

export function createAwsHandler(options: CreateAwsHandlerOptions) {
  const coreHandler = createSkyBundleHandler({
    metadata: options.metadata,
    adminToken: options.adminToken,
    publicKeyPem: options.publicKeyPem,
  });

  return async function handleRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/bundles/')) {
      const key = url.pathname.replace(/^\/bundles\//, '');
      if (request.method === 'PUT') {
        if (request.headers.get('authorization') !== `Bearer ${options.adminToken}`) {
          return new Response('Unauthorized', { status: 401 });
        }
        const buf = new Uint8Array(await request.arrayBuffer());
        await options.storage.putObject(key, buf);
        const directUrl = options.storage.resolveDownloadUrl
          ? await options.storage.resolveDownloadUrl(key)
          : null;
        return new Response(JSON.stringify({ ok: true, key, url: directUrl }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (request.method === 'GET') {
        const directUrl = options.storage.resolveDownloadUrl
          ? await options.storage.resolveDownloadUrl(key)
          : null;
        if (directUrl) {
          return Response.redirect(directUrl, 302);
        }
        const data = await options.storage.getObject(key);
        if (!data) return new Response('Not found', { status: 404 });
        return new Response(Buffer.from(data), {
          status: 200,
          headers: {
            'content-type': 'application/octet-stream',
            'cache-control': 'public, max-age=31536000, immutable',
          },
        });
      }
    }

    return coreHandler(request);
  };
}
