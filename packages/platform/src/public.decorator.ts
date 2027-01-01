import { SetMetadata } from '@nestjs/common';

/** Marks a route as reachable without authentication; a service's auth guard reads this metadata. */
export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);
