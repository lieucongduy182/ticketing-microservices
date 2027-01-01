import { type DynamicModule, Module, type Provider } from '@nestjs/common';
import { ClientsModule, Transport, type ClientGrpc } from '@nestjs/microservices';
import { GRPC_LOADER_OPTIONS } from '@ticketing/contracts';

export interface GrpcClientConfig {
  name: string;
  protoPackage: string;
  protoFile: string;
  url: string;
}

@Module({})
export class GrpcClientsModule {
  static register(clients: GrpcClientConfig[]): DynamicModule {
    const registered = ClientsModule.register(
      clients.map((c) => ({
        name: c.name,
        transport: Transport.GRPC as const,
        options: { package: c.protoPackage, protoPath: c.protoFile, url: c.url, loader: GRPC_LOADER_OPTIONS },
      })),
    );
    return { module: GrpcClientsModule, imports: [registered], exports: [registered] };
  }
}

/** Resolves to the typed ts-proto `…ServiceClient`, so consumers inject it directly. */
export function grpcServiceProvider<T extends object>(token: string | symbol, clientName: string, serviceName: string): Provider {
  return {
    provide: token,
    inject: [clientName],
    useFactory: (client: ClientGrpc): T => client.getService<T>(serviceName),
  };
}
