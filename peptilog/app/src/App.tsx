import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Calculator,
  CalendarDays,
  CloudOff,
  Lock,
  Moon,
  RefreshCw,
  Settings,
  Snowflake,
  Sparkles,
  Sun,
  Undo2,
  UserCheck,
  X,
} from 'lucide-react';
import type {
  AppState,
  CalculatorPrefill,
  DoseAdjustment,
  DoseLog,
  InjectionZoneId,
  InventoryItem,
  InventoryItemStatus,
  Protocol,
  SyringeSize,
  UserProfile,
  VialEndReason,
  VialRecord,
} from './types';
import { calculateReconstitution, formatNumber, toMg } from './utils/calculations';
import {
  computeProtocolChanges,
  createProtocolEvent,
  findVialForDose,
} from './utils/reconstitution';
import { doseAdjustmentId, formatScheduleLabel, toLocalDateKey } from './utils/schedule';
import { applyFormEdits, applyProtocolEdits } from './utils/formEdits';
import { removeSampleData } from './utils/sampleData';
import { mergeUsersThreeWay, withoutLostWrites } from './utils/syncMerge';
import {
  decideRemoteReconcile,
  isRestoringServerRecovery,
  type RemoteReconcileAction,
  type RemoteSnapshot,
} from './utils/syncReconcile';
import {
  checkAddonHealth,
  fetchRemoteUsers,
  loadAppState,
  loadSyncBase,
  parseUsersJson,
  saveAppState,
  saveSyncBase,
  type RemoteStateMeta,
  saveRemoteUsers,
  type ImportedData,
  type StorageMode,
} from './utils/storage';
import type { BatchLogEntry } from './components/BatchLogSheet';
import { BodyMap } from './components/BodyMap';
import { CalculatorView } from './components/CalculatorView';
import { DashboardView } from './components/DashboardView';
import { HistoryView, type HistorySubTab } from './components/HistoryView';
import { InventoryModal } from './components/InventoryModal';
import { InventoryView } from './components/InventoryView';
import { LogDoseModal } from './components/LogDoseModal';
import { ProtocolModal } from './components/ProtocolModal';
import {
  ReconstituteVialModal,
  type ReconstituteModalContext,
  type ReconstituteVialPayload,
} from './components/ReconstituteVialModal';
import { SettingsModal } from './components/SettingsModal';
import { SkipDoseModal, type SkipDoseTarget } from './components/SkipDoseModal';
import { UserSwitcher } from './components/UserSwitcher';

const MAX_CONFLICT_RETRIES = 3;
/** Delays between retries of a failed sync; the last one repeats. */
const SYNC_RETRY_DELAYS_MS = [2000, 5000, 15000, 30000, 60000];

/** Records which scheduled day a deferred dose fulfils when it is logged on a different day. */
function scheduledDateKeyField(
  scheduledDateKey: string | undefined,
  timestamp: string
): { scheduledDateKey?: string } {
  if (!scheduledDateKey) return {};
  return scheduledDateKey === toLocalDateKey(new Date(timestamp)) ? {} : { scheduledDateKey };
}

type TabId = 'dashboard' | 'calculator' | 'sites' | 'inventory' | 'history';

const NAV_ITEMS: Array<{ id: TabId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'dashboard', label: 'Protocols', icon: Activity },
  { id: 'calculator', label: 'Calculator', icon: Calculator },
  { id: 'sites', label: 'Body Map', icon: UserCheck },
  { id: 'inventory', label: 'Storage', icon: Snowflake },
  { id: 'history', label: 'History', icon: CalendarDays },
];

export function App() {
  const [state, setState] = useState<AppState>(() => loadAppState());
  const [activeTab, setActiveTab] = useState<TabId>('dashboard');
  const [storageMode, setStorageMode] = useState<StorageMode>('local');

  const usersRef = useRef<UserProfile[]>(state.users);
  const remoteEnabledRef = useRef(false);
  const healthCheckedRef = useRef(false);
  const activeHydrateRef = useRef<{ cancelled: boolean } | null>(null);
  const remoteRevisionRef = useRef(0);
  const remoteMetaRef = useRef<RemoteStateMeta>({});
  const lastSyncedUsersJsonRef = useRef('');
  const syncInFlightRef = useRef(false);
  const syncPendingRef = useRef(false);
  const clearRecoveryOnSaveRef = useRef(false);

  useEffect(() => {
    usersRef.current = state.users;
  }, [state.users]);

  // Modals
  const [protocolModalOpen, setProtocolModalOpen] = useState(false);
  const [editingProtocol, setEditingProtocol] = useState<Protocol | null>(null);
  const [calculatorPrefill, setCalculatorPrefill] = useState<CalculatorPrefill | null>(null);

  const [inventoryModalOpen, setInventoryModalOpen] = useState(false);
  const [editingInventoryItem, setEditingInventoryItem] = useState<InventoryItem | null>(null);

  const [reconstituteContext, setReconstituteContext] = useState<ReconstituteModalContext | null>(
    null
  );
  const [historyNavRequest, setHistoryNavRequest] = useState<{
    tab: HistorySubTab;
    protocolId?: string;
    nonce: number;
  } | null>(null);
  const [undoDeleteToast, setUndoDeleteToast] = useState<{
    protocolId: string;
    protocolName: string;
    previousActive: boolean;
  } | null>(null);

  const [logModalTarget, setLogModalTarget] = useState<{
    protocol: Protocol;
    slotIndex?: number;
    slotLabel?: string;
    scheduledDateKey?: string;
  } | null>(null);
  const [skipTarget, setSkipTarget] = useState<SkipDoseTarget | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);

  const activeUser: UserProfile =
    state.users.find((u) => u.id === state.activeUserId) ?? state.users[0];

  // Dialogs that edit one profile's data close when the active profile changes (switching,
  // adding, deleting or importing profiles, or a sync from another device), so a dose can
  // never be logged into a different profile than the one it was opened for.
  const [dialogsProfileId, setDialogsProfileId] = useState(activeUser.id);
  if (dialogsProfileId !== activeUser.id) {
    setDialogsProfileId(activeUser.id);
    setLogModalTarget(null);
    setSkipTarget(null);
    setProtocolModalOpen(false);
    setEditingProtocol(null);
    setCalculatorPrefill(null);
    setInventoryModalOpen(false);
    setEditingInventoryItem(null);
    setReconstituteContext(null);
    setUndoDeleteToast(null);
  }

  useEffect(() => {
    if (!undoDeleteToast) return;
    const timer = window.setTimeout(() => setUndoDeleteToast(null), 8000);
    return () => window.clearTimeout(timer);
  }, [undoDeleteToast]);

  // Sync with the Home Assistant add-on. syncFailures counts consecutive failed attempts;
  // while it is above zero the app retries with backoff and shows a "not synced" banner.
  const [syncFailures, setSyncFailures] = useState(0);

  /** Records that this device and the server agree on these users at this revision. */
  const markSynced = React.useCallback(
    (revision: number, usersJson: string, meta: RemoteStateMeta = {}) => {
      remoteRevisionRef.current = revision;
      lastSyncedUsersJsonRef.current = usersJson;
      // Remember which data store this was, so a different add-on install is never mistaken
      // for this one restored to an older copy
      const storeId = meta.storeId ?? remoteMetaRef.current.storeId ?? loadSyncBase()?.storeId;
      remoteMetaRef.current = { ...meta, storeId };
      saveSyncBase({
        revision,
        usersJson,
        ...(storeId ? { storeId } : {}),
        ...(meta.updatedAt ? { serverUpdatedAt: meta.updatedAt } : {}),
      });
    },
    []
  );

  const applyRemoteUsers = React.useCallback(
    (remoteUsers: UserProfile[], revision: number, meta: RemoteStateMeta = {}) => {
      clearRecoveryOnSaveRef.current = false;
      markSynced(revision, JSON.stringify(remoteUsers), meta);
      setState((prev) => ({
        ...prev,
        users: remoteUsers,
        activeUserId: remoteUsers.some((u) => u.id === prev.activeUserId)
          ? prev.activeUserId
          : remoteUsers[0].id,
      }));
    },
    [markSynced]
  );

  /**
   * Re-applies this device's changes since `base` on top of a newer server copy (a three-way
   * merge) instead of discarding them. The merged result is saved by the next flush.
   */
  const mergeOntoRemote = React.useCallback(
    (
      base: UserProfile[],
      remoteUsers: UserProfile[],
      revision: number,
      meta: RemoteStateMeta = {}
    ) => {
      const localNow = usersRef.current;
      const merged = mergeUsersThreeWay(base, localNow, remoteUsers);
      markSynced(revision, JSON.stringify(remoteUsers), meta);
      usersRef.current = merged;
      setState((prev) => {
        const users =
          prev.users === localNow ? merged : mergeUsersThreeWay(base, prev.users, remoteUsers);
        return {
          ...prev,
          users,
          activeUserId: users.some((u) => u.id === prev.activeUserId)
            ? prev.activeUserId
            : users[0].id,
        };
      });
    },
    [markSynced]
  );

  /** Builds this device's next save on a newer server copy, as decideRemoteReconcile advised. */
  const rebaseOntoRemote = React.useCallback(
    (
      action: Exclude<RemoteReconcileAction, 'adopt'>,
      baseUsersJson: string,
      { users, revision, meta }: RemoteSnapshot
    ) => {
      if (action === 'push') {
        // This device's copy replaces the server's
        markSynced(revision, JSON.stringify(users), meta);
        return;
      }
      const base = parseUsersJson(baseUsersJson);
      mergeOntoRemote(
        action === 'recover' ? withoutLostWrites(base, users) : base,
        users,
        revision,
        meta
      );
    },
    [markSynced, mergeOntoRemote]
  );

  const flushRemoteSave = React.useCallback(async () => {
    if (!remoteEnabledRef.current) return;
    if (syncInFlightRef.current) {
      syncPendingRef.current = true;
      return;
    }

    syncInFlightRef.current = true;
    let conflictRetries = 0;
    try {
      while (remoteEnabledRef.current) {
        const snapshotUsers = usersRef.current;
        const snapshotJson = JSON.stringify(snapshotUsers);
        if (snapshotJson === lastSyncedUsersJsonRef.current && !clearRecoveryOnSaveRef.current) {
          syncPendingRef.current = false;
          setSyncFailures(0);
          break;
        }

        syncPendingRef.current = false;
        const result = await saveRemoteUsers(
          snapshotUsers,
          remoteRevisionRef.current,
          remoteMetaRef.current.updatedAt,
          { clearRecovery: clearRecoveryOnSaveRef.current }
        );

        if (result.status === 'ok') {
          clearRecoveryOnSaveRef.current = false;
          markSynced(result.revision, snapshotJson, result.meta);
          setSyncFailures(0);
          if (!syncPendingRef.current && JSON.stringify(usersRef.current) === snapshotJson) {
            break;
          }
        } else if (result.status === 'conflict') {
          // Another device saved first (or the server went back to an older copy): re-apply this
          // device's changes on top of the server's copy instead of discarding them, then save.
          conflictRetries += 1;
          const usersJson = lastSyncedUsersJsonRef.current;
          const conflictBase = usersJson
            ? {
                revision: remoteRevisionRef.current,
                usersJson,
                storeId: remoteMetaRef.current.storeId,
                serverUpdatedAt: remoteMetaRef.current.updatedAt,
              }
            : null;
          const action = conflictBase
            ? decideRemoteReconcile({
                base: conflictBase,
                localUsers: usersRef.current,
                remote: result,
              })
            : 'merge';
          if (isRestoringServerRecovery(conflictBase, result)) {
            clearRecoveryOnSaveRef.current = true;
          }
          // There are unsent changes here by definition, so never just take the server's copy
          rebaseOntoRemote(action === 'adopt' ? 'merge' : action, usersJson, result);
          if (conflictRetries >= MAX_CONFLICT_RETRIES) {
            setSyncFailures((n) => n + 1);
            break;
          }
        } else {
          // Network error or server error: keep the changes locally and retry with backoff
          setSyncFailures((n) => n + 1);
          break;
        }
      }
    } finally {
      syncInFlightRef.current = false;
    }
  }, [markSynced, rebaseOntoRemote]);

  /** Applies decideRemoteReconcile's verdict on a server copy (see syncReconcile.ts). */
  const reconcileWithRemote = React.useCallback(
    (remote: RemoteSnapshot) => {
      const base = loadSyncBase();
      const action = decideRemoteReconcile({ base, localUsers: usersRef.current, remote });
      if (action === 'adopt') {
        applyRemoteUsers(remote.users, remote.revision, remote.meta);
        setSyncFailures(0);
      } else {
        if (isRestoringServerRecovery(base, remote)) {
          clearRecoveryOnSaveRef.current = true;
        }
        rebaseOntoRemote(action, base?.usersJson ?? '', remote);
        void flushRemoteSave();
      }
    },
    [applyRemoteUsers, flushRemoteSave, rebaseOntoRemote]
  );

  /** Checks add-on availability, loads the server copy, and reconciles it with this device's state. */
  const hydrateFromRemote = React.useCallback(
    async (run: { cancelled: boolean } = { cancelled: false }) => {
      if (activeHydrateRef.current && !activeHydrateRef.current.cancelled) return;
      activeHydrateRef.current = run;
      try {
        if (!healthCheckedRef.current) {
          const health = await checkAddonHealth();
          if (run.cancelled) return;
          if (!health.available) {
            if (loadSyncBase() !== null) {
              // This browser previously synced with Home Assistant: keep retrying until reachable
              setStorageMode('ha-server');
              setSyncFailures((n) => n + 1);
            } else {
              setStorageMode('local');
            }
            return;
          }
          healthCheckedRef.current = true;
          if (!health.persistOnServer) {
            setStorageMode('ha-local');
            setSyncFailures(0);
            return;
          }
          setStorageMode('ha-server');
        }

        const remote = await fetchRemoteUsers();
        if (run.cancelled) return;
        if (remote.status === 'unavailable') {
          setSyncFailures((n) => n + 1);
          return;
        }
        remoteEnabledRef.current = true;
        if (remote.status === 'empty') {
          remoteRevisionRef.current = 0;
          void flushRemoteSave();
          return;
        }

        reconcileWithRemote(remote);
      } finally {
        if (activeHydrateRef.current === run) {
          activeHydrateRef.current = null;
        }
      }
    },
    [flushRemoteSave, reconcileWithRemote]
  );

  const retrySyncNow = React.useCallback(() => {
    void (remoteEnabledRef.current ? flushRemoteSave() : hydrateFromRemote());
  }, [flushRemoteSave, hydrateFromRemote]);

  // Detect Home Assistant add-on backend and hydrate/seed persistent /data storage
  useEffect(() => {
    const run = { cancelled: false };
    void (async () => {
      await hydrateFromRemote(run);
    })();
    return () => {
      run.cancelled = true;
    };
  }, [hydrateFromRemote]);

  // Retry failed syncs with backoff until one succeeds
  useEffect(() => {
    if (storageMode !== 'ha-server' || syncFailures === 0) return;
    const delay = SYNC_RETRY_DELAYS_MS[Math.min(syncFailures, SYNC_RETRY_DELAYS_MS.length) - 1];
    const timer = window.setTimeout(retrySyncNow, delay);
    return () => window.clearTimeout(timer);
  }, [storageMode, syncFailures, retrySyncNow]);

  // When returning to this tab/device (or coming back online): push changes that haven't
  // reached the server yet, otherwise pull newer changes so stale tabs don't clobber new doses
  useEffect(() => {
    if (storageMode !== 'ha-server') return;
    const refreshFromRemote = async () => {
      if (!remoteEnabledRef.current) {
        void hydrateFromRemote();
        return;
      }
      if (syncInFlightRef.current) return;
      if (JSON.stringify(usersRef.current) !== lastSyncedUsersJsonRef.current) {
        void flushRemoteSave();
        return;
      }
      const remote = await fetchRemoteUsers();
      if (syncInFlightRef.current) return;
      if (JSON.stringify(usersRef.current) !== lastSyncedUsersJsonRef.current) {
        void flushRemoteSave();
        return;
      }
      if (remote.status === 'ok') {
        // The revision alone isn't enough: after a backup is restored, the same number can come
        // round again for different data
        const seen = remoteMetaRef.current;
        const same = (a?: string, b?: string) => !a || !b || a === b;
        if (
          remote.revision === remoteRevisionRef.current &&
          same(seen.storeId, remote.meta.storeId) &&
          same(seen.updatedAt, remote.meta.updatedAt)
        ) {
          return;
        }
        reconcileWithRemote(remote);
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refreshFromRemote();
      }
    };
    window.addEventListener('focus', refreshFromRemote);
    window.addEventListener('online', refreshFromRemote);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('focus', refreshFromRemote);
      window.removeEventListener('online', refreshFromRemote);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [storageMode, flushRemoteSave, hydrateFromRemote, reconcileWithRemote]);

  // Persist full state (including per-device theme & activeUserId) to localStorage and sync dark class
  useEffect(() => {
    saveAppState(state);
    const root = document.documentElement;
    if (state.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [state]);

  // Debounce and serialize user-profile persistence to Home Assistant /data
  useEffect(() => {
    if (!remoteEnabledRef.current) return;
    if (JSON.stringify(state.users) === lastSyncedUsersJsonRef.current) return;
    const timer = window.setTimeout(() => {
      void flushRemoteSave();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [state.users, flushRemoteSave]);

  const updateActiveUser = (updater: (user: UserProfile) => UserProfile) => {
    setState((prev) => ({
      ...prev,
      users: prev.users.map((u) =>
        u.id === prev.activeUserId ? updater(u) : u
      ),
    }));
  };

  const toggleTheme = () => {
    setState((prev) => ({
      ...prev,
      theme: prev.theme === 'dark' ? 'light' : 'dark',
    }));
  };

  // User profile actions
  const handleSelectUser = (userId: string) => {
    setState((prev) => ({ ...prev, activeUserId: userId }));
  };

  const handleAddUser = (name: string, avatarColor: string) => {
    const newUser: UserProfile = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      avatarColor,
      protocols: [],
      logs: [],
      disabledSites: [],
      inventory: [],
      doseAdjustments: [],
      vialHistory: [],
      protocolHistory: [],
      isSampleData: false,
    };
    setState((prev) => ({
      ...prev,
      users: [...prev.users, newUser],
      activeUserId: newUser.id,
    }));
  };

  const handleRenameUser = (userId: string, name: string, avatarColor: string) => {
    setState((prev) => ({
      ...prev,
      users: prev.users.map((u) =>
        u.id === userId ? { ...u, name, avatarColor } : u
      ),
    }));
  };

  const handleDeleteUser = (userId: string) => {
    setState((prev) => {
      if (prev.users.length <= 1) return prev;
      const remaining = prev.users.filter((u) => u.id !== userId);
      const nextActiveId =
        prev.activeUserId === userId ? remaining[0].id : prev.activeUserId;
      return {
        ...prev,
        users: remaining,
        activeUserId: nextActiveId,
      };
    });
  };

  // Shared guard: match doses to the active vial by vialId when both exist, else by date.
  const belongsToCurrentVial = (
    logVialId: string | undefined,
    logDateKey: string,
    p: Protocol
  ): boolean => {
    if (logVialId && p.activeVialId) return logVialId === p.activeVialId;
    return logDateKey >= p.reconstitutedDate;
  };

  // Protocol & Log actions (scoped to activeUser)
  const handleSaveProtocol = (input: Omit<Protocol, 'id'> & { id?: string }) => {
    const nowIso = new Date().toISOString();
    updateActiveUser((u) => {
      if (input.id) {
        const existing = u.protocols.find((p) => p.id === input.id);
        if (!existing) return u;
        // Only what was changed in the form is saved, so a dose or edit that synced from another
        // device while it was open isn't undone
        const opened = editingProtocol?.id === input.id ? editingProtocol : existing;
        const updatedProtocol: Protocol = {
          ...applyProtocolEdits(opened, input, existing),
          updatedAt: nowIso,
        };
        const changes = computeProtocolChanges(existing, updatedProtocol);
        const event =
          changes.length > 0
            ? createProtocolEvent({
                protocol: updatedProtocol,
                type: 'updated',
                summary: `Updated ${changes.map((c) => c.label.toLowerCase()).join(', ')}`,
                changes,
                timestamp: nowIso,
              })
            : null;
        // Keep the active vial's record and linked fridge item in step with corrections made in the protocol form
        const nameChanged = existing.name !== updatedProtocol.name;
        const vialChanged =
          existing.vialQuantityMg !== updatedProtocol.vialQuantityMg ||
          existing.bacWaterMl !== updatedProtocol.bacWaterMl ||
          existing.reconstitutedDate !== updatedProtocol.reconstitutedDate;
        const vialHistory =
          (vialChanged || nameChanged) && updatedProtocol.activeVialId
            ? u.vialHistory.map((v) =>
                v.id === updatedProtocol.activeVialId && !v.endedAt
                  ? {
                      ...v,
                      protocolName: updatedProtocol.name,
                      ...(vialChanged
                        ? {
                            vialQuantityMg: updatedProtocol.vialQuantityMg,
                            bacWaterMl: updatedProtocol.bacWaterMl,
                            concentrationMgPerMl:
                              updatedProtocol.vialQuantityMg / updatedProtocol.bacWaterMl,
                            reconstitutedDate: updatedProtocol.reconstitutedDate,
                          }
                        : {}),
                    }
                  : v
              )
            : u.vialHistory;
        const inventory =
          (vialChanged || nameChanged) && updatedProtocol.activeInventoryItemId
            ? u.inventory.map((it) =>
                it.id === updatedProtocol.activeInventoryItemId &&
                (!it.status || it.status === 'active')
                  ? {
                      ...it,
                      name: updatedProtocol.name,
                      ...(vialChanged
                        ? {
                            strengthAmount: updatedProtocol.vialQuantityMg,
                            strengthUnit: 'mg' as const,
                            bacWaterMl: updatedProtocol.bacWaterMl,
                            reconstitutedDate: updatedProtocol.reconstitutedDate,
                          }
                        : {}),
                      updatedAt: nowIso,
                    }
                  : it
              )
            : u.inventory;
        return {
          ...u,
          protocols: u.protocols.map((p) => (p.id === input.id ? updatedProtocol : p)),
          inventory,
          vialHistory,
          protocolHistory: event ? [event, ...u.protocolHistory] : u.protocolHistory,
        };
      }

      const vialId = `vial-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const newProtocol: Protocol = {
        ...input,
        id: `proto-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        activeVialId: vialId,
        reconstitutedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const initialVial: VialRecord = {
        id: vialId,
        protocolId: newProtocol.id,
        protocolName: newProtocol.name,
        vialQuantityMg: newProtocol.vialQuantityMg,
        bacWaterMl: newProtocol.bacWaterMl,
        concentrationMgPerMl: newProtocol.vialQuantityMg / newProtocol.bacWaterMl,
        reconstitutedDate: newProtocol.reconstitutedDate,
        reconstitutedAt: nowIso,
      };
      const createdEvent = createProtocolEvent({
        protocol: newProtocol,
        type: 'created',
        summary: `Created protocol · ${formatNumber(newProtocol.doseAmount, 4)} ${newProtocol.doseUnit} (${formatScheduleLabel(newProtocol)} · ${newProtocol.route})`,
        timestamp: nowIso,
      });
      return {
        ...u,
        protocols: [newProtocol, ...u.protocols],
        vialHistory: [initialVial, ...u.vialHistory],
        protocolHistory: [createdEvent, ...u.protocolHistory],
      };
    });
    setActiveTab('dashboard');
  };

  const handleDeleteProtocol = (id: string) => {
    const nowIso = new Date().toISOString();
    const target = activeUser.protocols.find((p) => p.id === id && !p.deletedAt);
    if (!target) return;

    updateActiveUser((u) => {
      const current = u.protocols.find((p) => p.id === id && !p.deletedAt);
      if (!current) return u;
      const deletedProtocol: Protocol = {
        ...current,
        active: false,
        deletedAt: nowIso,
        updatedAt: nowIso,
      };
      const deletedEvent = createProtocolEvent({
        protocol: deletedProtocol,
        type: 'deleted',
        summary: `Deleted protocol · ${formatNumber(current.doseAmount, 4)} ${current.doseUnit} (${formatScheduleLabel(current)})`,
        snapshot: current,
        timestamp: nowIso,
      });
      return {
        ...u,
        protocols: u.protocols.map((p) => (p.id === id ? deletedProtocol : p)),
        protocolHistory: [deletedEvent, ...u.protocolHistory],
      };
    });

    setUndoDeleteToast({
      protocolId: target.id,
      protocolName: target.name,
      previousActive: target.active,
    });
  };

  const handleRestoreProtocol = (id: string, restoreActive = false) => {
    const nowIso = new Date().toISOString();
    updateActiveUser((u) => {
      const current = u.protocols.find((p) => p.id === id && Boolean(p.deletedAt));
      if (!current) return u;
      const restored: Protocol = {
        ...current,
        active: restoreActive,
        deletedAt: undefined,
        updatedAt: nowIso,
      };
      const event = createProtocolEvent({
        protocol: restored,
        type: 'restored',
        summary: `Restored protocol (${restoreActive ? 'active' : 'paused'})`,
        timestamp: nowIso,
      });
      return {
        ...u,
        protocols: u.protocols.map((p) => (p.id === id ? restored : p)),
        protocolHistory: [event, ...u.protocolHistory],
      };
    });
    setUndoDeleteToast((prev) => (prev?.protocolId === id ? null : prev));
  };

  const handlePermanentlyDeleteProtocol = (id: string) => {
    updateActiveUser((u) => ({
      ...u,
      protocols: u.protocols.filter((p) => p.id !== id),
      doseAdjustments: u.doseAdjustments.filter((a) => a.protocolId !== id),
    }));
  };

  const handleToggleProtocolActive = (id: string) => {
    const nowIso = new Date().toISOString();
    updateActiveUser((u) => {
      const current = u.protocols.find((p) => p.id === id && !p.deletedAt);
      if (!current) return u;
      const nextActive = !current.active;
      const updated: Protocol = { ...current, active: nextActive, updatedAt: nowIso };
      const event = createProtocolEvent({
        protocol: updated,
        type: nextActive ? 'resumed' : 'paused',
        summary: nextActive ? 'Resumed protocol' : 'Paused protocol',
        timestamp: nowIso,
      });
      return {
        ...u,
        protocols: u.protocols.map((p) => (p.id === id ? updated : p)),
        protocolHistory: [event, ...u.protocolHistory],
      };
    });
  };

  const handleConfirmReconstitution = (payload: ReconstituteVialPayload) => {
    const nowIso = new Date().toISOString();
    const newVialId = `vial-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const newFridgeId = `inv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    updateActiveUser((u) => {
      const proto = payload.protocolId
        ? u.protocols.find((p) => p.id === payload.protocolId && !p.deletedAt)
        : undefined;
      const source = payload.sourceInventoryItemId
        ? u.inventory.find((it) => it.id === payload.sourceInventoryItemId)
        : undefined;

      // Guard against stale quantity (e.g., double tap or concurrent sync removing last vial)
      if (payload.sourceInventoryItemId && (!source || source.quantity <= 0)) {
        return u;
      }
      if (!proto && !source) return u;

      const diluent = payload.diluentInventoryItemId
        ? u.inventory.find((it) => it.id === payload.diluentInventoryItemId)
        : undefined;

      let nextInventory = u.inventory;
      let createdFridgeId: string | undefined;

      if (source) {
        nextInventory = nextInventory.map((it) =>
          it.id === source.id ? { ...it, quantity: it.quantity - 1, updatedAt: nowIso } : it
        );
        createdFridgeId = newFridgeId;
        const fridgeItem: InventoryItem = {
          id: newFridgeId,
          name: proto ? proto.name : source.name,
          form: 'reconstituted',
          location: 'fridge',
          quantity: 1,
          strengthAmount: payload.vialQuantityMg,
          strengthUnit: 'mg',
          batchNumber: source.batchNumber,
          vendor: source.vendor,
          expirationDate: source.expirationDate,
          reconstitutedDate: payload.reconstitutedDate,
          bacWaterMl: payload.bacWaterMl,
          sourceItemId: source.id,
          protocolId: proto?.id,
          status: 'active',
          notes:
            payload.notes ||
            `Pulled from ${source.location} on ${payload.reconstitutedDate} (${payload.bacWaterMl} mL BAC)`,
          updatedAt: nowIso,
        };
        nextInventory = [fridgeItem, ...nextInventory];
      }

      let nextVialHistory = u.vialHistory;
      let nextProtocols = u.protocols;
      let nextProtocolHistory = u.protocolHistory;
      let nextLogs = u.logs;

      const newVialRecord: VialRecord = {
        id: newVialId,
        protocolId: proto?.id,
        protocolName: proto?.name ?? source?.name ?? 'Unlinked Vial',
        sourceInventoryItemId: source?.id,
        fridgeInventoryItemId: createdFridgeId,
        diluentInventoryItemId: diluent?.id,
        diluentName: diluent?.name,
        vialQuantityMg: payload.vialQuantityMg,
        bacWaterMl: payload.bacWaterMl,
        concentrationMgPerMl: payload.vialQuantityMg / payload.bacWaterMl,
        batchNumber: source?.batchNumber,
        vendor: source?.vendor,
        expirationDate: source?.expirationDate,
        reconstitutedDate: payload.reconstitutedDate,
        reconstitutedAt: nowIso,
        notes: payload.notes,
      };

      if (proto) {
        const todayKey = toLocalDateKey(new Date());
        if (payload.previousVialAction === 'finish') {
          const oldFridgeId = proto.activeInventoryItemId;
          const nextOldStatus: InventoryItemStatus =
            payload.previousVialEndReason === 'expired'
              ? 'expired'
              : payload.previousVialEndReason === 'discarded'
                ? 'discarded'
                : 'finished';

          if (oldFridgeId) {
            nextInventory = nextInventory.map((it) =>
              it.id === oldFridgeId ? { ...it, status: nextOldStatus, updatedAt: nowIso } : it
            );
          }

          nextVialHistory = nextVialHistory.map((v) => {
            const isActiveForProto = proto.activeVialId
              ? v.id === proto.activeVialId
              : v.protocolId === proto.id && !v.endedAt;
            if (!isActiveForProto || v.endedAt) return v;
            // When recording a replacement mixed on an earlier day, end the previous vial on that
            // day so Vial History doesn't over-count its age past when it was replaced.
            let endedAt = nowIso;
            if (payload.reconstitutedDate < todayKey) {
              const endDateKey =
                payload.reconstitutedDate < v.reconstitutedDate
                  ? v.reconstitutedDate
                  : payload.reconstitutedDate;
              const endDate = new Date(`${endDateKey}T12:00:00`);
              if (!Number.isNaN(endDate.getTime())) {
                endedAt = endDate.toISOString();
              }
            }
            return {
              ...v,
              endedAt,
              endReason: payload.previousVialEndReason,
            };
          });
        }

        const syringeSize = payload.syringeSize ?? proto.syringeSize;
        const calc = calculateReconstitution({
          vialQuantity: payload.vialQuantityMg,
          vialUnit: 'mg',
          bacWaterMl: payload.bacWaterMl,
          desiredDose: proto.doseAmount,
          doseUnit: proto.doseUnit,
          syringeSize,
        });

        // Recorded as mixed on an earlier day: doses logged on the days after it came from
        // this new vial, not the one they were stamped with. Doses on the mixing day itself
        // stay with the old vial, since they may have been drawn before mixing.
        let movedMg = 0;
        if (payload.reconstitutedDate < todayKey) {
          nextLogs = u.logs.map((l) => {
            if (l.protocolId !== proto.id) return l;
            const doseDate = new Date(l.timestamp);
            if (Number.isNaN(doseDate.getTime())) return l;
            if (toLocalDateKey(doseDate) <= payload.reconstitutedDate) return l;
            if (l.vialId && l.vialId !== proto.activeVialId) return l;
            movedMg += toMg(l.doseAmount, l.doseUnit);
            const { batchNumber: _oldBatch, ...rest } = l;
            void _oldBatch;
            return {
              ...rest,
              vialId: newVialId,
              ...(source?.batchNumber ? { batchNumber: source.batchNumber } : {}),
            };
          });
        }

        const updatedProto: Protocol = {
          ...proto,
          vialQuantityMg: payload.vialQuantityMg,
          remainingMg: Math.max(0, Number((payload.vialQuantityMg - movedMg).toFixed(6))),
          bacWaterMl: payload.bacWaterMl,
          syringeSize,
          syringeUnits: calc.valid ? Number(calc.syringeUnits.toFixed(2)) : proto.syringeUnits,
          volumeMl: calc.valid ? Number(calc.volumeToDrawMl.toFixed(4)) : proto.volumeMl,
          reconstitutedDate: payload.reconstitutedDate,
          reconstitutedAt: nowIso,
          vialResetAt: nowIso,
          activeVialId: newVialId,
          activeInventoryItemId: createdFridgeId,
          activeBatchNumber: source?.batchNumber,
          updatedAt: nowIso,
        };

        nextProtocols = nextProtocols.map((p) => (p.id === proto.id ? updatedProto : p));

        const lotText = source?.batchNumber ? ` · Lot ${source.batchNumber}` : '';
        const sourceText = source ? ' (pulled from Storage)' : '';
        const drawText =
          calc.valid && Math.abs(calc.syringeUnits - proto.syringeUnits) > 0.05
            ? ` · Draw ${formatNumber(proto.syringeUnits, 1)} → ${formatNumber(calc.syringeUnits, 1)} IU`
            : '';

        const reconEvent = createProtocolEvent({
          protocol: updatedProto,
          type: 'vial_reconstituted',
          summary: `Reconstituted ${formatNumber(payload.vialQuantityMg, 3)} mg with ${formatNumber(payload.bacWaterMl, 2)} mL BAC${lotText}${sourceText}${drawText}`,
          timestamp: nowIso,
        });
        nextProtocolHistory = [reconEvent, ...nextProtocolHistory];
      }

      nextVialHistory = [newVialRecord, ...nextVialHistory];

      return {
        ...u,
        inventory: nextInventory,
        logs: nextLogs,
        protocols: nextProtocols,
        vialHistory: nextVialHistory,
        protocolHistory: nextProtocolHistory,
      };
    });
  };

  const handleEndVial = (vialId: string, endReason: VialEndReason) => {
    const nowIso = new Date().toISOString();
    const nextItemStatus: InventoryItemStatus =
      endReason === 'expired'
        ? 'expired'
        : endReason === 'discarded'
          ? 'discarded'
          : 'finished';

    updateActiveUser((u) => {
      const target = u.vialHistory.find((v) => v.id === vialId);
      if (!target || target.endedAt) return u;

      return {
        ...u,
        vialHistory: u.vialHistory.map((v) =>
          v.id === vialId ? { ...v, endedAt: nowIso, endReason } : v
        ),
        inventory: target.fridgeInventoryItemId
          ? u.inventory.map((it) =>
              it.id === target.fridgeInventoryItemId
                ? { ...it, status: nextItemStatus, updatedAt: nowIso }
                : it
            )
          : u.inventory,
        protocols:
          target.protocolId
            ? u.protocols.map((p) =>
                p.id === target.protocolId && p.activeVialId === vialId
                  ? { ...p, remainingMg: 0, updatedAt: nowIso }
                  : p
              )
            : u.protocols,
      };
    });
  };

  const handleEndFridgeInventoryItem = (item: InventoryItem, endReason: VialEndReason) => {
    const nowIso = new Date().toISOString();
    const nextItemStatus: InventoryItemStatus =
      endReason === 'expired'
        ? 'expired'
        : endReason === 'discarded'
          ? 'discarded'
          : 'finished';

    updateActiveUser((u) => ({
      ...u,
      inventory: u.inventory.map((it) =>
        it.id === item.id ? { ...it, status: nextItemStatus, updatedAt: nowIso } : it
      ),
      vialHistory: u.vialHistory.map((v) =>
        v.fridgeInventoryItemId === item.id && !v.endedAt
          ? { ...v, endedAt: nowIso, endReason }
          : v
      ),
      protocols: u.protocols.map((p) =>
        p.activeInventoryItemId === item.id ? { ...p, remainingMg: 0, updatedAt: nowIso } : p
      ),
    }));
  };

  const handleConfirmLogDose = (payload: {
    protocol: Protocol;
    doseAmount: number;
    doseUnit: Protocol['doseUnit'];
    syringeUnits: number;
    volumeMl: number;
    siteId: InjectionZoneId;
    timestamp: string;
    slotIndex?: number;
    scheduledDateKey?: string;
    notes?: string;
  }) => {
    const {
      protocol,
      doseAmount,
      doseUnit,
      syringeUnits,
      volumeMl,
      siteId,
      timestamp,
      slotIndex,
      scheduledDateKey,
      notes,
    } = payload;
    const doseMg = toMg(doseAmount, doseUnit);

    const logId = `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const logDateKey = toLocalDateKey(new Date(timestamp));

    updateActiveUser((u) => {
      // Ignore a dose for a protocol that isn't in this profile (opened for another profile)
      const current = u.protocols.find((p) => p.id === protocol.id);
      if (!current) return u;
      // Stamp the vial the dose was drawn from on its date (an earlier vial for a backfilled dose)
      const vial = findVialForDose(current, u.vialHistory, logDateKey);
      const newLog: DoseLog = {
        id: logId,
        protocolId: protocol.id,
        protocolName: protocol.name,
        doseAmount,
        doseUnit,
        syringeUnits,
        volumeMl,
        route: protocol.route,
        siteId,
        timestamp,
        slotIndex,
        ...scheduledDateKeyField(scheduledDateKey, timestamp),
        ...(vial ? { vialId: vial.vialId } : {}),
        ...(vial?.batchNumber ? { batchNumber: vial.batchNumber } : {}),
        notes,
      };
      return {
        ...u,
        logs: [newLog, ...u.logs],
        protocols: u.protocols.map((p) => {
          if (p.id !== protocol.id) return p;
          // Only deduct from the current vial if the logged dose belongs to it
          if (!belongsToCurrentVial(newLog.vialId, logDateKey, p)) return p;
          return {
            ...p,
            remainingMg: Math.max(0, Number((p.remainingMg - doseMg).toFixed(6))),
          };
        }),
      };
    });
  };

  const handleConfirmBatchLog = (entries: BatchLogEntry[]) => {
    if (entries.length === 0) return;

    const nowMs = Date.now();
    const logIds = entries.map(
      (_, idx) => `log-${nowMs}-${idx}-${Math.random().toString(36).slice(2, 6)}`
    );

    updateActiveUser((u) => {
      // Only doses for protocols in this profile (the batch was opened for this profile)
      const protocolById = new Map(u.protocols.map((p) => [p.id, p]));
      const deductions = new Map<string, number>();
      const profileLogs: DoseLog[] = [];

      entries.forEach((entry, idx) => {
        const current = protocolById.get(entry.protocol.id);
        if (!current) return;
        const logDateKey = toLocalDateKey(new Date(entry.timestamp));
        // Stamp the vial the dose was drawn from on its date (an earlier vial for a backfilled dose)
        const vial = findVialForDose(current, u.vialHistory, logDateKey);
        profileLogs.push({
          id: logIds[idx],
          protocolId: entry.protocol.id,
          protocolName: entry.protocol.name,
          doseAmount: entry.doseAmount,
          doseUnit: entry.doseUnit,
          syringeUnits: entry.syringeUnits,
          volumeMl: entry.volumeMl,
          route: entry.protocol.route,
          siteId: entry.siteId,
          timestamp: entry.timestamp,
          slotIndex: entry.slotIndex,
          ...scheduledDateKeyField(entry.scheduledDateKey, entry.timestamp),
          ...(entry.unscheduled ? { unscheduled: true } : {}),
          ...(vial ? { vialId: vial.vialId } : {}),
          ...(vial?.batchNumber ? { batchNumber: vial.batchNumber } : {}),
          notes: entry.notes,
        });
        // Deduct only doses that belong to the protocol's current vial
        if (!belongsToCurrentVial(vial?.vialId, logDateKey, current)) return;
        const doseMg = toMg(entry.doseAmount, entry.doseUnit);
        deductions.set(current.id, (deductions.get(current.id) ?? 0) + doseMg);
      });
      if (profileLogs.length === 0) return u;

      return {
        ...u,
        logs: [...profileLogs, ...u.logs],
        protocols: u.protocols.map((p) => {
          const deduct = deductions.get(p.id);
          if (!deduct) return p;
          return {
            ...p,
            remainingMg: Math.max(0, Number((p.remainingMg - deduct).toFixed(6))),
          };
        }),
      };
    });
  };

  const handleDeleteLog = (logId: string) => {
    updateActiveUser((u) => {
      const target = u.logs.find((l) => l.id === logId);
      if (!target) return u;

      const doseMg = toMg(target.doseAmount, target.doseUnit);
      const logDateKey = toLocalDateKey(new Date(target.timestamp));

      return {
        ...u,
        logs: u.logs.filter((l) => l.id !== logId),
        protocols: u.protocols.map((p) => {
          if (p.id !== target.protocolId) return p;
          // Only restore to the current vial if the deleted dose belonged to it
          if (!belongsToCurrentVial(target.vialId, logDateKey, p)) return p;
          return {
            ...p,
            remainingMg: Math.min(
              p.vialQuantityMg,
              Number((p.remainingMg + doseMg).toFixed(6))
            ),
          };
        }),
      };
    });
  };

  // Skip / defer scheduled doses
  const upsertDoseAdjustment = (
    target: SkipDoseTarget,
    build: (existing: DoseAdjustment | undefined) => Omit<
      DoseAdjustment,
      'id' | 'protocolId' | 'dateKey' | 'slotIndex' | 'createdAt'
    >
  ) => {
    const id = doseAdjustmentId(target.protocol.id, target.scheduledDateKey, target.slotIndex);
    updateActiveUser((u) => {
      if (!u.protocols.some((p) => p.id === target.protocol.id)) return u;
      const existing = u.doseAdjustments.find((a) => a.id === id);
      const next: DoseAdjustment = {
        id,
        protocolId: target.protocol.id,
        dateKey: target.scheduledDateKey,
        slotIndex: target.slotIndex,
        createdAt: new Date().toISOString(),
        ...build(existing),
      };
      return {
        ...u,
        doseAdjustments: existing
          ? u.doseAdjustments.map((a) => (a.id === id ? next : a))
          : [...u.doseAdjustments, next],
      };
    });
  };

  const handleDeferDose = (target: SkipDoseTarget, deferredUntil: string) => {
    upsertDoseAdjustment(target, () => ({ kind: 'deferred', deferredUntil }));
  };

  const handleSkipDose = (target: SkipDoseTarget, reason?: string) => {
    const todayKey = toLocalDateKey(new Date());
    upsertDoseAdjustment(target, (existing) => {
      // Skipping a dose on the day it was deferred to keeps that date, so it stays listed
      // (as skipped) on that day's checklist and Undo can restore the deferral.
      const keepDeferredUntil =
        existing?.kind === 'deferred' &&
        existing.deferredUntil &&
        toLocalDateKey(new Date(existing.deferredUntil)) <= todayKey
          ? existing.deferredUntil
          : undefined;
      return {
        kind: 'skipped',
        ...(keepDeferredUntil ? { deferredUntil: keepDeferredUntil } : {}),
        ...(reason ? { reason } : {}),
      };
    });
  };

  const handleUndoDoseAdjustment = (adjustmentId: string) => {
    updateActiveUser((u) => ({
      ...u,
      doseAdjustments: u.doseAdjustments.flatMap((a): DoseAdjustment[] => {
        if (a.id !== adjustmentId) return [a];
        // Undoing a skip of a deferred dose restores the deferral
        if (a.kind === 'skipped' && a.deferredUntil) {
          return [{ ...a, kind: 'deferred', reason: undefined }];
        }
        return [];
      }),
    }));
  };

  const handleToggleDisableSite = (siteId: InjectionZoneId) => {
    updateActiveUser((u) => {
      const exists = u.disabledSites.includes(siteId);
      return {
        ...u,
        disabledSites: exists
          ? u.disabledSites.filter((s) => s !== siteId)
          : [...u.disabledSites, siteId],
      };
    });
  };

  // Cold Storage Inventory actions
  const handleSaveInventoryItem = (
    input: Omit<InventoryItem, 'id' | 'updatedAt'> & { id?: string }
  ) => {
    const nowIso = new Date().toISOString();
    updateActiveUser((u) => {
      if (input.id) {
        return {
          ...u,
          inventory: u.inventory.map((it) =>
            it.id === input.id
              ? {
                  ...applyFormEdits<InventoryItem>(
                    editingInventoryItem?.id === input.id ? editingInventoryItem : it,
                    input,
                    it
                  ),
                  updatedAt: nowIso,
                }
              : it
          ),
        };
      }
      const newItem: InventoryItem = {
        ...input,
        id: `inv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        updatedAt: nowIso,
      };
      return {
        ...u,
        inventory: [newItem, ...u.inventory],
      };
    });
  };

  const handleDeleteInventoryItem = (id: string) => {
    updateActiveUser((u) => ({
      ...u,
      inventory: u.inventory.filter((it) => it.id !== id),
    }));
  };

  const handleAdjustInventoryQuantity = (id: string, delta: number) => {
    const nowIso = new Date().toISOString();
    updateActiveUser((u) => ({
      ...u,
      inventory: u.inventory.map((it) =>
        it.id === id
          ? { ...it, quantity: Math.max(0, it.quantity + delta), updatedAt: nowIso }
          : it
      ),
    }));
  };

  const handleClearSampleData = () => {
    updateActiveUser(removeSampleData);
  };

  const handleClearActiveUserData = () => {
    updateActiveUser((u) => ({
      ...u,
      protocols: [],
      logs: [],
      disabledSites: [],
      inventory: [],
      doseAdjustments: [],
      vialHistory: [],
      protocolHistory: [],
      isSampleData: false,
    }));
  };

  const handleImportData = (data: ImportedData) => {
    if (data.kind === 'multi') {
      setState((prev) => ({
        ...prev,
        users: data.users,
        activeUserId: data.activeUserId,
      }));
    } else {
      updateActiveUser((u) => ({
        ...u,
        protocols: data.protocols,
        logs: data.logs,
        disabledSites: data.disabledSites,
        // Legacy single-user backups carry no skip/defer or history data and replace all protocols
        doseAdjustments: [],
        vialHistory: [],
        protocolHistory: [],
        isSampleData: false,
      }));
    }
  };

  const handleSaveFromCalculator = (prefill: CalculatorPrefill) => {
    setEditingProtocol(null);
    setCalculatorPrefill(prefill);
    setProtocolModalOpen(true);
  };

  const handleApplyCalculatorToProtocol = (values: {
    vialQuantityMg: number;
    bacWaterMl: number;
    syringeSize: SyringeSize;
  }) => {
    setReconstituteContext({ initialValues: values });
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-[#0b1120] text-slate-900 dark:text-slate-100">
      {/* Top Clinical Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          {/* Brand */}
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-teal-600 flex items-center justify-center text-white font-mono font-bold text-sm shadow-xs">
              PL
            </div>
            <div>
              <div className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 leading-none">
                PepiLog
              </div>
              <div className="hidden sm:flex items-center gap-1 text-[10px] font-medium text-slate-400 mt-0.5">
                <Lock className="w-2.5 h-2.5 text-teal-600 dark:text-teal-400" />
                <span>{storageMode === 'ha-server' ? 'HA Local Sync' : 'Local-Only Privacy'}</span>
              </div>
            </div>
          </div>

          {/* Desktop Navigation Tabs */}
          <nav className="hidden md:flex items-center gap-1 bg-slate-100 dark:bg-slate-800/80 p-1 rounded-xl">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  id={`nav-${item.id}`}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-300 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Right Utility Controls */}
          <div className="flex items-center gap-2">
            <UserSwitcher
              users={state.users}
              activeUser={activeUser}
              onSelectUser={handleSelectUser}
              onAddUser={handleAddUser}
              onRenameUser={handleRenameUser}
              onDeleteUser={handleDeleteUser}
            />
            <button
              id="btn-theme-toggle"
              type="button"
              onClick={toggleTheme}
              title={state.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              {state.theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              id="btn-open-settings"
              type="button"
              onClick={() => setSettingsOpen(true)}
              title="Backup, Export & Data Settings"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <Settings className="w-4 h-4" />
              <span className="hidden sm:inline">Data</span>
            </button>
          </div>
        </div>
      </header>

      {/* Sample Data Banner */}
      {activeUser.isSampleData && (
        <div className="bg-teal-50 dark:bg-teal-950/50 border-b border-teal-200/80 dark:border-teal-800/60">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-teal-900 dark:text-teal-200">
              <Sparkles className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
              <span>
                <strong>Sample Data Loaded:</strong> Viewing 2 demo protocols, cold storage vials, and 10 days of sample logs for {activeUser.name}. Clearing keeps anything you&apos;ve added.
              </span>
            </div>
            <button
              id="btn-clear-sample-data"
              type="button"
              onClick={handleClearSampleData}
              className="px-3 py-1 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold transition-colors self-start sm:self-auto shrink-0 cursor-pointer"
            >
              Clear Sample Data
            </button>
          </div>
        </div>
      )}

      {storageMode === 'ha-server' && syncFailures > 0 && (
        <div
          role="status"
          className="bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200/80 dark:border-amber-800/60"
        >
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200">
              <CloudOff className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>
                <strong>Not synced to Home Assistant.</strong> Your changes are saved on this device
                and will sync automatically when Home Assistant is reachable.
              </span>
            </div>
            <button
              id="btn-retry-sync"
              type="button"
              onClick={retrySyncNow}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold transition-colors self-start sm:self-auto shrink-0 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Retry now
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 pb-24 md:pb-10">
        {activeTab === 'dashboard' && (
          <DashboardView
            key={activeUser.id}
            protocols={activeUser.protocols}
            logs={activeUser.logs}
            inventory={activeUser.inventory}
            vialHistory={activeUser.vialHistory}
            disabledSites={activeUser.disabledSites}
            onOpenNewProtocol={() => {
              setEditingProtocol(null);
              setCalculatorPrefill(null);
              setProtocolModalOpen(true);
            }}
            onEditProtocol={(p) => {
              setEditingProtocol(p);
              setCalculatorPrefill(null);
              setProtocolModalOpen(true);
            }}
            onDeleteProtocol={handleDeleteProtocol}
            onToggleProtocolActive={handleToggleProtocolActive}
            onOpenReconstitute={(protocolId) =>
              setReconstituteContext({ initialProtocolId: protocolId })
            }
            onOpenVialHistory={(protocolId) => {
              setHistoryNavRequest({ tab: 'vials', protocolId, nonce: Date.now() });
              setActiveTab('history');
            }}
            doseAdjustments={activeUser.doseAdjustments}
            onOpenLogModal={(protocol, slotIndex, slotLabel, scheduledDateKey) =>
              setLogModalTarget({ protocol, slotIndex, slotLabel, scheduledDateKey })
            }
            onOpenSkipDialog={setSkipTarget}
            onUndoDoseAdjustment={handleUndoDoseAdjustment}
            onConfirmBatch={handleConfirmBatchLog}
            onNavigateToSites={() => setActiveTab('sites')}
          />
        )}

        {activeTab === 'calculator' && (
          <CalculatorView
            hasProtocols={activeUser.protocols.some((p) => !p.deletedAt)}
            onSaveToProtocol={handleSaveFromCalculator}
            onApplyToProtocol={handleApplyCalculatorToProtocol}
          />
        )}

        {activeTab === 'sites' && (
          <BodyMap
            logs={activeUser.logs}
            disabledSites={activeUser.disabledSites}
            onToggleDisableSite={handleToggleDisableSite}
          />
        )}

        {activeTab === 'inventory' && (
          <InventoryView
            items={activeUser.inventory}
            protocols={activeUser.protocols}
            onAddItem={() => {
              setEditingInventoryItem(null);
              setInventoryModalOpen(true);
            }}
            onEditItem={(item) => {
              setEditingInventoryItem(item);
              setInventoryModalOpen(true);
            }}
            onDeleteItem={handleDeleteInventoryItem}
            onAdjustQuantity={handleAdjustInventoryQuantity}
            onOpenReconstitute={(item) =>
              setReconstituteContext({ initialInventoryItemId: item.id })
            }
            onEndFridgeItem={handleEndFridgeInventoryItem}
          />
        )}

        {activeTab === 'history' && (
          <HistoryView
            protocols={activeUser.protocols}
            logs={activeUser.logs}
            doseAdjustments={activeUser.doseAdjustments}
            vialHistory={activeUser.vialHistory}
            protocolHistory={activeUser.protocolHistory}
            userName={activeUser.name}
            navRequest={historyNavRequest}
            onDeleteLog={handleDeleteLog}
            onEndVial={handleEndVial}
            onRestoreProtocol={handleRestoreProtocol}
            onPermanentlyDeleteProtocol={handlePermanentlyDeleteProtocol}
          />
        )}
      </main>

      {/* Undo Delete Protocol Toast */}
      {undoDeleteToast && (
        <div className="fixed inset-x-0 bottom-20 md:bottom-6 z-40 px-4 pointer-events-none">
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-auto mx-auto max-w-md flex items-center justify-between gap-3 rounded-2xl bg-slate-900 dark:bg-slate-800 border border-slate-700 text-white shadow-xl px-4 py-3 text-sm"
          >
            <span className="truncate">
              Deleted <strong>{undoDeleteToast.protocolName}</strong>
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                id="btn-undo-delete-protocol"
                type="button"
                onClick={() =>
                  handleRestoreProtocol(
                    undoDeleteToast.protocolId,
                    undoDeleteToast.previousActive
                  )
                }
                className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-teal-500 hover:bg-teal-400 text-slate-950 text-xs font-semibold cursor-pointer"
              >
                <Undo2 className="w-3.5 h-3.5" /> Undo
              </button>
              <button
                type="button"
                onClick={() => setUndoDeleteToast(null)}
                aria-label="Dismiss"
                className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Subtle Clinical Disclaimer Footer */}
      <footer className="border-t border-slate-200/80 dark:border-slate-800/80 bg-white/60 dark:bg-slate-900/40 pb-20 md:pb-5">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-2 text-[11px] text-slate-400 dark:text-slate-500">
          <p>
            PepiLog is for personal record-keeping and educational calculation purposes only and does not constitute medical advice, diagnosis, or treatment. Always consult a qualified healthcare professional.
          </p>
          <span className="shrink-0 font-mono">
            {storageMode === 'ha-server'
              ? syncFailures > 0
                ? 'Not synced to Home Assistant yet: retrying'
                : 'Synced to Home Assistant (/data)'
              : 'Stored locally in browser'}
          </span>
        </div>
      </footer>

      {/* Mobile Bottom Navigation Bar */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md">
        <div className="grid grid-cols-5 h-16">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex flex-col items-center justify-center gap-1 text-[10px] font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'text-teal-600 dark:text-teal-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Modals */}
      <ProtocolModal
        isOpen={protocolModalOpen}
        onClose={() => {
          setProtocolModalOpen(false);
          setEditingProtocol(null);
          setCalculatorPrefill(null);
        }}
        onSave={handleSaveProtocol}
        editingProtocol={editingProtocol}
        prefill={calculatorPrefill}
      />

      <InventoryModal
        isOpen={inventoryModalOpen}
        onClose={() => {
          setInventoryModalOpen(false);
          setEditingInventoryItem(null);
        }}
        editingItem={editingInventoryItem}
        onSave={handleSaveInventoryItem}
      />

      <ReconstituteVialModal
        isOpen={Boolean(reconstituteContext)}
        onClose={() => setReconstituteContext(null)}
        protocols={activeUser.protocols}
        inventory={activeUser.inventory}
        context={reconstituteContext}
        onConfirm={handleConfirmReconstitution}
      />

      <LogDoseModal
        isOpen={Boolean(logModalTarget)}
        onClose={() => setLogModalTarget(null)}
        protocol={logModalTarget?.protocol ?? null}
        slotIndex={logModalTarget?.slotIndex}
        slotLabel={logModalTarget?.slotLabel}
        scheduledDateKey={logModalTarget?.scheduledDateKey}
        logs={activeUser.logs}
        disabledSites={activeUser.disabledSites}
        onConfirm={handleConfirmLogDose}
      />

      <SkipDoseModal
        target={skipTarget}
        onClose={() => setSkipTarget(null)}
        onDefer={handleDeferDose}
        onSkip={handleSkipDose}
      />

      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        state={state}
        activeUser={activeUser}
        storageMode={storageMode}
        onImportData={handleImportData}
        onClearActiveUserData={handleClearActiveUserData}
      />
    </div>
  );
}

export default App;
