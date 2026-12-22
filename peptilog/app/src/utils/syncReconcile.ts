import type { UserProfile } from '../types';
import type { RemoteStateMeta, SyncBase } from './storage';

/**
 * What to do with the add-on's copy of the data when this device loads it:
 * - `adopt`: take the server copy as it is.
 * - `merge`: keep the server copy, re-applying this device's changes since `base` on top
 *   (three-way merge), then save.
 * - `push`: replace the server copy with this device's data.
 */
export type RemoteReconcileAction = 'adopt' | 'merge' | 'push';

export interface RemoteSnapshot {
  users: UserProfile[];
  revision: number;
  meta: RemoteStateMeta;
}

const isSampleOnly = (users: UserProfile[]) =>
  users.length > 0 && users.every((u) => u.isSampleData);

/**
 * Decides how this device reconciles with the server copy:
 *
 * 1. Real data on this device is never replaced by a server copy that holds only sample data
 *    (a freshly installed add-on, e.g. after moving it to another repository, that another
 *    device opened first).
 * 2. A different data store (another add-on install, or wiped data) is taken as it is.
 * 3. A lower revision in the same store means the server went back to an older copy. When the
 *    server itself restored its backup after damage, after this device last synced, writes
 *    were lost and this device pushes its newer copy. Otherwise (a Home Assistant backup
 *    restore) the older copy is what the user chose: it is kept, re-applying only this
 *    device's unsent changes.
 * 4. Unsent changes on this device are merged onto the server copy, or pushed when the server
 *    hasn't changed since this device last synced.
 */
export function decideRemoteReconcile(params: {
  base: SyncBase | null;
  localUsers: UserProfile[];
  remote: RemoteSnapshot;
}): RemoteReconcileAction {
  const { base, localUsers, remote } = params;

  if (isSampleOnly(remote.users) && localUsers.some((u) => !u.isSampleData)) return 'push';
  if (!base) return 'adopt';

  const differentStore = Boolean(
    base.storeId && remote.meta.storeId && base.storeId !== remote.meta.storeId
  );
  if (differentStore) return 'adopt';

  const hasUnsentLocal = JSON.stringify(localUsers) !== base.usersJson;

  if (remote.revision < base.revision) {
    const recoveredAfterLastSync = Boolean(
      remote.meta.recoveredAt &&
        (!base.serverUpdatedAt || remote.meta.recoveredAt > base.serverUpdatedAt)
    );
    if (recoveredAfterLastSync) return 'push';
    return hasUnsentLocal ? 'merge' : 'adopt';
  }

  if (hasUnsentLocal) {
    const serverUnchanged =
      remote.revision === base.revision && JSON.stringify(remote.users) === base.usersJson;
    return serverUnchanged ? 'push' : 'merge';
  }
  return 'adopt';
}
