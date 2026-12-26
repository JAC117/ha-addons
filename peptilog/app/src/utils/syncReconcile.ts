import type { UserProfile } from '../types';
import { sameData } from './equality';
import { isUntouchedSample } from './sampleData';
import { normalizeUsers, parseUsersJson, type RemoteStateMeta, type SyncBase } from './storage';

/**
 * What to do with the add-on's copy of the data when this device loads it, or when a save is
 * refused because the server's copy changed:
 * - `adopt`: take the server copy as it is.
 * - `merge`: keep the server copy, re-applying this device's changes since `base` on top
 *   (three-way merge), then save.
 * - `recover`: like `merge`, but the server lost writes this device still has, so what is
 *   missing there is put back rather than treated as deleted (see withoutLostWrites).
 * - `push`: replace the server copy with this device's data.
 */
export type RemoteReconcileAction = 'adopt' | 'merge' | 'recover' | 'push';

export interface RemoteSnapshot {
  users: UserProfile[];
  revision: number;
  meta: RemoteStateMeta;
}

/**
 * Decides how this device reconciles with the server copy:
 *
 * 1. Real data on this device is never replaced by a server copy that holds only sample data
 *    (a freshly installed add-on, e.g. after moving it to another repository, that another
 *    device opened first).
 * 2. A different data store (another add-on install, or wiped data) is taken as it is.
 * 3. When the server restored its own backup file after damage and this device had already seen
 *    a later revision, this device still has the lost writes: it pushes its copy, or puts the
 *    lost writes back if other devices have saved since.
 * 4. Any other lower revision is a restored Home Assistant backup, which is what the user
 *    chose: it is kept, re-applying only this device's unsent changes.
 * 5. Unsent changes on this device are merged onto the server copy, or pushed when the server
 *    hasn't changed since this device last synced.
 */
/** Whether this device had already seen writes lost in the server's latest .bak recovery. */
export function isRestoringServerRecovery(
  base: SyncBase | null,
  remote: RemoteSnapshot
): boolean {
  if (!base) return false;
  if (base.storeId && remote.meta.storeId && base.storeId !== remote.meta.storeId) {
    return false;
  }
  const { recoveredAt, recoveredRevision } = remote.meta;
  if (!recoveredAt) return false;
  if (base.serverUpdatedAt && recoveredAt <= base.serverUpdatedAt) return false;
  // Recoveries made by 2.5.1 and 2.5.2 didn't note the revision they went back to
  const wentBackTo = recoveredRevision ?? remote.revision;
  return base.revision > wentBackTo;
}

export function decideRemoteReconcile(params: {
  base: SyncBase | null;
  localUsers: UserProfile[];
  remote: RemoteSnapshot;
}): RemoteReconcileAction {
  const { base, localUsers, remote } = params;

  if (remote.users.every(isUntouchedSample) && localUsers.some((u) => !isUntouchedSample(u))) {
    return 'push';
  }
  if (!base) return 'adopt';

  const differentStore = Boolean(
    base.storeId && remote.meta.storeId && base.storeId !== remote.meta.storeId
  );
  if (differentStore) return 'adopt';

  if (isRestoringServerRecovery(base, remote)) {
    const wentBackTo = remote.meta.recoveredRevision ?? remote.revision;
    return remote.revision > wentBackTo ? 'recover' : 'push';
  }

  // Compared field by field: the same data can be stored with its keys in another order
  const baseUsers = parseUsersJson(base.usersJson);
  const hasUnsentLocal = !sameData(normalizeUsers(localUsers), baseUsers);
  if (!hasUnsentLocal) return 'adopt';
  const serverUnchanged =
    remote.revision === base.revision && sameData(remote.users, baseUsers);
  return serverUnchanged ? 'push' : 'merge';
}
