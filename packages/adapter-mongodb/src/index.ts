import type { SignedManifest } from '@skybundle/core';
import type {
  MetadataAdapter,
  TelemetryEvent,
  UpdateStats,
} from '@skybundle/server-core';

export interface MongoQueryChain<T> {
  sort(spec: Record<string, 1 | -1>): MongoQueryChain<T>;
  limit(n: number): MongoQueryChain<T>;
  lean?(): Promise<T[]>;
  toArray?(): Promise<T[]>;
}

export interface MongoCollectionLike<T = Record<string, unknown>> {
  find(filter: Record<string, unknown>): MongoQueryChain<T>;
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: { upsert?: boolean },
  ): Promise<unknown>;
  insertOne?(doc: T): Promise<unknown>;
  create?(doc: T): Promise<unknown>;
  countDocuments(filter: Record<string, unknown>): Promise<number>;
}

export interface MongoMetadataOptions {
  /** Mongoose Model or MongoDB Collection for manifests */
  manifests: MongoCollectionLike<SignedManifest & Record<string, unknown>>;
  /** Mongoose Model or MongoDB Collection for telemetry events */
  telemetry: MongoCollectionLike<TelemetryEvent & Record<string, unknown>>;
}

async function execFind<T>(chain: MongoQueryChain<T>): Promise<T[]> {
  if (typeof chain.lean === 'function') {
    return await chain.lean();
  }
  if (typeof chain.toArray === 'function') {
    return await chain.toArray();
  }
  return [];
}

/**
 * Creates a MetadataAdapter backed by MongoDB or Mongoose collections.
 */
export function createMongoMetadataAdapter(
  options: MongoMetadataOptions,
): MetadataAdapter {
  return {
    async listManifests(query) {
      const chain = options.manifests
        .find({
          'target.platform': query.platform,
          channel: query.channel,
          'target.nativeFingerprint': query.nativeFingerprint,
        })
        .sort({ createdAt: -1 })
        .limit(20);
      const docs = await execFind(chain);
      return docs.map((doc) => {
        const { _id, __v, ...manifest } = doc as SignedManifest & {
          _id?: unknown;
          __v?: unknown;
        };
        return manifest as SignedManifest;
      });
    },

    async saveManifest(manifest) {
      await options.manifests.updateOne(
        { updateId: manifest.updateId },
        { $set: manifest },
        { upsert: true },
      );
    },

    async haltRollout(updateId) {
      await options.manifests.updateOne(
        { updateId },
        { $set: { 'rollout.percentage': 0 } },
      );
    },

    async recordTelemetry(event: TelemetryEvent): Promise<UpdateStats> {
      if (typeof options.telemetry.insertOne === 'function') {
        await options.telemetry.insertOne({ ...event });
      } else if (typeof options.telemetry.create === 'function') {
        await options.telemetry.create({ ...event });
      }

      const [totalApplied, rolledBack] = await Promise.all([
        options.telemetry.countDocuments({
          updateId: event.updateId,
          event: 'applied',
        }),
        options.telemetry.countDocuments({
          updateId: event.updateId,
          event: 'rolled_back',
        }),
      ]);

      return { totalApplied, rolledBack };
    },
  };
}
