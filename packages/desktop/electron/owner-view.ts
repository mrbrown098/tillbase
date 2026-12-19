import { OwnerViewGateway, type Db } from "@tillbase/core";

/**
 * The owner phone view lives in this same process and uses this same database; there is no separate service.
 * `OwnerViewServer` (owner-view-server.ts) is the HTTP transport: it listens only while the owner has switched
 * the view on in settings, and hands each JSON request to this gateway with the caller's address as `clientKey`.
 * Another transport can use the gateway the same way:
 *
 *   const gateway = createOwnerViewGateway(db);
 *   transport.onRequest((json, from) => gateway.handle(json, from));
 */
export function createOwnerViewGateway(db: Db, now: () => number = Date.now): OwnerViewGateway {
  return new OwnerViewGateway(db, now);
}
