import { OwnerViewGateway, type Db } from "@tillbase/core";

/**
 * The owner phone view lives in this same process and uses this same database; there is no separate server.
 * Nothing listens anywhere yet: a transport (decided by the owner) creates the gateway once at start-up and
 * passes it one JSON request at a time with the caller's address or id as `clientKey`:
 *
 *   const gateway = createOwnerViewGateway(db);
 *   transport.onRequest((json, from) => gateway.handle(json, from));
 *
 * The feature is off until an owner switches it on in the app (`setOwnerView`).
 */
export function createOwnerViewGateway(db: Db, now: () => number = Date.now): OwnerViewGateway {
  return new OwnerViewGateway(db, now);
}
