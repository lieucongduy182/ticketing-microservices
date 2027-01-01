import { join } from 'node:path';

export const PROTO_ROOT = join(import.meta.dirname, '..', 'proto');

export type ProtoContext = 'identity' | 'catalog' | 'inventory';

export const protoFile = (ctx: ProtoContext): string =>
  join(PROTO_ROOT, 'ticketing', ctx, 'v1', `${ctx}.proto`);

export const GRPC_LOADER_OPTIONS = {
  keepCase: false,
  longs: String,
  enums: String,
  defaults: true,
  arrays: true,
  oneofs: true,
  includeDirs: [PROTO_ROOT],
};
