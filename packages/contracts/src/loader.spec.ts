import { expect, it } from 'vitest';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { GRPC_LOADER_OPTIONS, protoFile } from './loader.js';

it('loads both services with the shared loader options', () => {
  const pkg = grpc.loadPackageDefinition(
    protoLoader.loadSync([protoFile('identity'), protoFile('catalog')], GRPC_LOADER_OPTIONS),
  ) as any;
  expect(pkg.ticketing.identity.v1.IdentityService.service.Login).toBeDefined();
  expect(pkg.ticketing.catalog.v1.CatalogService.service.GetEventLayout).toBeDefined();
});

it('loads the inventory proto', () => {
  const pkg = grpc.loadPackageDefinition(
    protoLoader.loadSync([protoFile('inventory')], GRPC_LOADER_OPTIONS),
  ) as any;
  expect(pkg.ticketing.inventory.v1.InventoryService.service.HoldSeats).toBeDefined();
});
