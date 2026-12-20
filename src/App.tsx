import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BottomNav } from './components/BottomNav';
import { LoginScreen } from './components/LoginScreen';
import { PersistentAlertOverlay } from './components/PersistentAlertOverlay';
import { RecurringView } from './components/RecurringView';
import { ScheduleView } from './components/ScheduleView';
import { SettingsView } from './components/SettingsView';
import { TabManagerModal } from './components/TabManagerModal';
import { TaskEditorSheet } from './components/TaskEditorSheet';
import { TasksView } from './components/TasksView';
import { TrashModal } from './components/TrashModal';
import {
  createStarterRecurring,
  createStarterTasks,
  DEFAULT_REMINDER_PREFERENCES,
  DEFAULT_TABS,
  DEFAULT_THEME_SETTINGS,
} from './data/defaults';
import { useLocalStorage } from './hooks/useLocalStorage';
import { useReminderEngine } from './hooks/useReminderEngine';
import { useTheme } from './hooks/useTheme';
import { auth, googleAuthProvider } from './lib/firebase';
import {
  NavSection,
  RecurringRule,
  ReminderPreferences,
  Task,
  TaskTab,
  ThemeMode,
  ThemeSettings,
} from './types/todo';
import { getTodayKey } from './utils/dateUtils';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const MIGRATION_OWNER_KEY = 'repeatly_migration_owner_v1';
const MIN_TASK_ORDER = -100000;
const MAX_TASK_ORDER = 100000;

function clampTaskOrder(order: number): number {
  if (!Number.isFinite(order)) return 0;
  return Math.max(MIN_TASK_ORDER, Math.min(MAX_TASK_ORDER, Math.trunc(order)));
}

function createClientId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

interface WorkspaceData {
  user?: {
    themeSettings?: ThemeSettings | null;
    reminderPrefs?: ReminderPreferences | null;
  };
  tabs: TaskTab[];
  tasks: Task[];
  trashTasks: Task[];
  recurringRules: RecurringRule[];
}

class ApiRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

class ApiAuthenticationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiAuthenticationError';
  }
}

function filterNotExpiredTrash(items: Task[]): Task[] {
  const cutoff = Date.now() - THIRTY_DAYS_MS;
  return items.filter((item) => {
    if (!item.deletedAt) return true;
    return new Date(item.deletedAt).getTime() >= cutoff;
  });
}

export default function App() {
  const [tasks, setTasks] = useLocalStorage<Task[]>(
    'repeatly_tasks_v1',
    createStarterTasks,
    { persist: false }
  );
  const [trashTasks, setTrashTasks] = useLocalStorage<Task[]>(
    'repeatly_trash_v1',
    [],
    { persist: false }
  );
  const [recurringRules, setRecurringRules] = useLocalStorage<RecurringRule[]>(
    'repeatly_recurring_v1',
    createStarterRecurring,
    { persist: false }
  );
  const [tabs, setTabs] = useLocalStorage<TaskTab[]>(
    'repeatly_tabs_v1',
    DEFAULT_TABS,
    { persist: false }
  );
  const [themeSettings, setThemeSettings] = useLocalStorage<ThemeSettings>(
    'lumendo_theme_v1',
    DEFAULT_THEME_SETTINGS
  );
  const [reminderPrefs, setReminderPrefs] = useLocalStorage<ReminderPreferences>(
    'repeatly_reminders_v1',
    DEFAULT_REMINDER_PREFERENCES
  );

  // Firebase Auth Continuous Login State
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [unpersistedTaskIds, setUnpersistedTaskIds] = useState<Set<string>>(() => new Set());

  const [activeSection, setActiveSection] = useState<NavSection>('tasks');
  const [selectedTabId, setSelectedTabId] = useState<string>('all');
  const [selectedScheduleDate, setSelectedScheduleDate] = useState<string>(getTodayKey);

  // Modals / Sheets
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [editorPreset, setEditorPreset] = useState<Partial<Task> | undefined>(undefined);
  const [isTabManagerOpen, setIsTabManagerOpen] = useState(false);
  const [isTrashOpen, setIsTrashOpen] = useState(false);

  const { resolvedTheme, systemPrefersDark } = useTheme(themeSettings);

  // Keep latest local state accessible during initial cloud bootstrap
  const localSnapshotRef = useRef({ tabs, tasks, recurringRules, themeSettings, reminderPrefs });
  localSnapshotRef.current = { tabs, tasks, recurringRules, themeSettings, reminderPrefs };
  const pendingLocalSnapshotRef = useRef<typeof localSnapshotRef.current | null>(null);
  const signingOutRef = useRef(false);
  const authUserRef = useRef<User | null>(authUser);
  authUserRef.current = authUser;
  const authSessionGenerationRef = useRef(0);
  const tasksRef = useRef(tasks);
  const trashTasksRef = useRef(trashTasks);
  const recurringRulesRef = useRef(recurringRules);
  const tabsRef = useRef(tabs);
  const themeSettingsRef = useRef(themeSettings);
  const reminderPrefsRef = useRef(reminderPrefs);
  tasksRef.current = tasks;
  trashTasksRef.current = trashTasks;
  recurringRulesRef.current = recurringRules;
  tabsRef.current = tabs;
  themeSettingsRef.current = themeSettings;
  reminderPrefsRef.current = reminderPrefs;
  const bootstrapPromiseRef = useRef<{
    uid: string;
    promise: Promise<WorkspaceData | null>;
  } | null>(null);
  const pendingMutationsRef = useRef<Map<string, Promise<unknown>>>(new Map());
  const activeMutationCountRef = useRef(0);
  const mutationIdleResolversRef = useRef<Array<() => void>>([]);
  const workspaceRecoveryRef = useRef<{
    generation: number;
    promise: Promise<void>;
  } | null>(null);

  const clearPrivateState = useCallback(() => {
    tasksRef.current = [];
    trashTasksRef.current = [];
    recurringRulesRef.current = [];
    tabsRef.current = DEFAULT_TABS;
    themeSettingsRef.current = DEFAULT_THEME_SETTINGS;
    reminderPrefsRef.current = DEFAULT_REMINDER_PREFERENCES;
    setTasks([]);
    setTrashTasks([]);
    setRecurringRules([]);
    setTabs(DEFAULT_TABS);
    setThemeSettings(DEFAULT_THEME_SETTINGS);
    setReminderPrefs(DEFAULT_REMINDER_PREFERENCES);
    setUnpersistedTaskIds(new Set());
    setIsEditorOpen(false);
    setIsTabManagerOpen(false);
    setIsTrashOpen(false);
    window.localStorage.removeItem('repeatly_tasks_v1');
    window.localStorage.removeItem('repeatly_trash_v1');
    window.localStorage.removeItem('repeatly_recurring_v1');
    window.localStorage.removeItem('repeatly_tabs_v1');
    window.localStorage.removeItem('repeatly_reminders_v1');
    window.localStorage.removeItem(MIGRATION_OWNER_KEY);
  }, [setReminderPrefs, setRecurringRules, setTabs, setTasks, setThemeSettings, setTrashTasks]);

  const apiFetch = useCallback(
    async <T = unknown>(
      url: string,
      options: RequestInit = {},
      explicitUser?: User | null
    ): Promise<T | null> => {
      const targetUser = explicitUser ?? authUserRef.current;
      if (!targetUser) return null;
      const requestSessionGeneration = authSessionGenerationRef.current;
      const isActiveSession = () =>
        authSessionGenerationRef.current === requestSessionGeneration &&
        auth.currentUser?.uid === targetUser.uid;
      const request = async (forceRefresh: boolean) => {
        let token: string;
        try {
          token = await targetUser.getIdToken(forceRefresh);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unable to authenticate the request.';
          throw new ApiAuthenticationError(message);
        }
        const res = await fetch(url, {
          ...options,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            ...(options.headers || {}),
          },
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new ApiRequestError(
            errBody.error || `Request failed (${res.status})`,
            res.status
          );
        }
        return (await res.json()) as T;
      };

      try {
        return await request(false);
      } catch (error) {
        const shouldRefreshToken =
          error instanceof ApiAuthenticationError ||
          (error instanceof ApiRequestError && error.status === 401);
        if (!shouldRefreshToken) {
          throw error;
        }

        try {
          return await request(true);
        } catch (retryError) {
          if (
            (retryError instanceof ApiRequestError && retryError.status === 401) ||
            retryError instanceof ApiAuthenticationError
          ) {
            if (isActiveSession()) {
              setAuthError('Your session expired. Please sign in again.');
              if (!signingOutRef.current) {
                signingOutRef.current = true;
                pendingLocalSnapshotRef.current = null;
                void signOut(auth).catch((signOutError) => {
                  console.error('Failed to sign out expired session:', signOutError);
                });
              }
            }
          }
          throw retryError;
        }
      }
    },
    []
  );

  const applyWorkspaceData = useCallback(
    (data: WorkspaceData) => {
      if (Array.isArray(data.tabs) && data.tabs.length > 0) {
        tabsRef.current = data.tabs;
        setTabs(data.tabs);
      }
      tasksRef.current = data.tasks ?? [];
      trashTasksRef.current = data.trashTasks ?? [];
      recurringRulesRef.current = data.recurringRules ?? [];
      setTasks(tasksRef.current);
      setTrashTasks(trashTasksRef.current);
      setRecurringRules(recurringRulesRef.current);
      setUnpersistedTaskIds(new Set());
      if (data.user?.themeSettings) {
        themeSettingsRef.current = data.user.themeSettings;
        setThemeSettings(data.user.themeSettings);
      }
      if (data.user?.reminderPrefs) {
        reminderPrefsRef.current = data.user.reminderPrefs;
        setReminderPrefs(data.user.reminderPrefs);
      }
    },
    [setRecurringRules, setReminderPrefs, setTabs, setTasks, setThemeSettings, setTrashTasks]
  );

  const fetchWorkspace = useCallback(
    (user: User) => {
      const existing = bootstrapPromiseRef.current;
      if (existing?.uid === user.uid) return existing.promise;

      const promise = apiFetch<WorkspaceData>('/api/bootstrap', { method: 'GET' }, user).finally(
        () => {
          if (bootstrapPromiseRef.current?.promise === promise) {
            bootstrapPromiseRef.current = null;
          }
        }
      );
      bootstrapPromiseRef.current = { uid: user.uid, promise };
      return promise;
    },
    [apiFetch]
  );

  const refreshWorkspace = useCallback(
    async (
      user: User | null = authUserRef.current,
      expectedGeneration: number = authSessionGenerationRef.current
    ) => {
      if (
        !user ||
        authSessionGenerationRef.current !== expectedGeneration ||
        auth.currentUser?.uid !== user.uid
      ) {
        return;
      }
      const data = await fetchWorkspace(user);
      if (
        !data ||
        authSessionGenerationRef.current !== expectedGeneration ||
        auth.currentUser?.uid !== user.uid
      ) {
        return;
      }
      applyWorkspaceData(data);
      setWorkspaceError(null);
    },
    [applyWorkspaceData, fetchWorkspace]
  );

  const waitForMutationIdle = useCallback(() => {
    if (activeMutationCountRef.current === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      mutationIdleResolversRef.current.push(resolve);
    });
  }, []);

  const recoverWorkspace = useCallback(
    async (
      expectedGeneration: number = authSessionGenerationRef.current,
      expectedUid: string | undefined = authUserRef.current?.uid
    ) => {
      if (
        authSessionGenerationRef.current !== expectedGeneration ||
        !expectedUid ||
        auth.currentUser?.uid !== expectedUid
      ) {
        return;
      }
      if (workspaceRecoveryRef.current?.generation === expectedGeneration) {
        await workspaceRecoveryRef.current.promise;
        return;
      }

      let recoveryEntry: { generation: number; promise: Promise<void> } | null = null;
      const promise = (async () => {
        await waitForMutationIdle();
        if (
          authSessionGenerationRef.current !== expectedGeneration ||
          auth.currentUser?.uid !== expectedUid
        ) {
          return;
        }
        await refreshWorkspace(authUserRef.current, expectedGeneration);
      })();
      recoveryEntry = { generation: expectedGeneration, promise };
      workspaceRecoveryRef.current = recoveryEntry;
      try {
        await promise;
      } finally {
        if (workspaceRecoveryRef.current === recoveryEntry) {
          workspaceRecoveryRef.current = null;
        }
      }
    },
    [refreshWorkspace, waitForMutationIdle]
  );

  const handleMutationFailure = useCallback(
    async (
      error: unknown,
      message: string,
      expectedGeneration: number,
      expectedUid: string
    ) => {
      if (error instanceof ApiRequestError && error.status === 401) return;
      if (
        authSessionGenerationRef.current !== expectedGeneration ||
        auth.currentUser?.uid !== expectedUid
      ) {
        return;
      }
      setOperationError(message);
      try {
        await recoverWorkspace(expectedGeneration, expectedUid);
      } catch (refreshError) {
        if (
          authSessionGenerationRef.current === expectedGeneration &&
          auth.currentUser?.uid === expectedUid
        ) {
          console.error('Failed to refresh workspace after mutation failure:', refreshError);
          const baseMessage = message.replace(' Your workspace was refreshed.', '');
          setOperationError(
            `${baseMessage} Your workspace could not be refreshed—check your connection and try again.`
          );
        }
      }
    },
    [recoverWorkspace]
  );

  const runMutation = useCallback(
    (
      key: string,
      operation: () => Promise<unknown>,
      message: string
    ) => {
      const mutationUid = authUserRef.current?.uid;
      const mutationGeneration = authSessionGenerationRef.current;
      const isCurrentSession = () =>
        Boolean(mutationUid) &&
        authSessionGenerationRef.current === mutationGeneration &&
        auth.currentUser?.uid === mutationUid;
      const previous = pendingMutationsRef.current.get(key) ?? Promise.resolve();
      const next = previous
        .catch(() => undefined)
        .then(() => {
          const recovery =
            workspaceRecoveryRef.current?.generation === mutationGeneration
              ? workspaceRecoveryRef.current.promise
              : null;
          if (recovery) {
            return recovery.then(() => {
              if (!isCurrentSession()) return;
              activeMutationCountRef.current += 1;
              return operation().finally(() => {
                if (authSessionGenerationRef.current === mutationGeneration) {
                  activeMutationCountRef.current = Math.max(0, activeMutationCountRef.current - 1);
                  if (activeMutationCountRef.current === 0) {
                    const resolvers = mutationIdleResolversRef.current.splice(0);
                    resolvers.forEach((resolve) => resolve());
                  }
                }
              });
            });
          }
          if (!isCurrentSession()) return;
          activeMutationCountRef.current += 1;
          return operation().finally(() => {
            if (authSessionGenerationRef.current === mutationGeneration) {
              activeMutationCountRef.current = Math.max(0, activeMutationCountRef.current - 1);
              if (activeMutationCountRef.current === 0) {
                const resolvers = mutationIdleResolversRef.current.splice(0);
                resolvers.forEach((resolve) => resolve());
              }
            }
          });
        })
        .catch(async (error) => {
          if (!isCurrentSession() || !mutationUid) return;
          await handleMutationFailure(error, message, mutationGeneration, mutationUid);
        })
        .finally(() => {
          if (pendingMutationsRef.current.get(key) === next) {
            pendingMutationsRef.current.delete(key);
          }
        });
      pendingMutationsRef.current.set(key, next);
      return next;
    },
    [handleMutationFailure]
  );

  // Purge expired (>30 days) local trash items on startup
  useEffect(() => {
    setTrashTasks((prev) => filterNotExpiredTrash(prev));
  }, [setTrashTasks]);

  // Listen to Firebase Auth continuous login state
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      authSessionGenerationRef.current += 1;
      const sessionGeneration = authSessionGenerationRef.current;
      pendingMutationsRef.current.clear();
      workspaceRecoveryRef.current = null;
      activeMutationCountRef.current = 0;
      const idleResolvers = mutationIdleResolversRef.current.splice(0);
      idleResolvers.forEach((resolve) => resolve());
      setAuthUser(user);
      setAuthLoading(true);
      if (!user) {
        setWorkspaceError(null);
        setOperationError(null);
        const hasStoredPrivateState = [
          'repeatly_tasks_v1',
          'repeatly_trash_v1',
          'repeatly_recurring_v1',
          'repeatly_tabs_v1',
          'lumendo_theme_v1',
          'repeatly_reminders_v1',
        ].some((key) => localStorage.getItem(key) !== null);
        if (!signingOutRef.current && hasStoredPrivateState) {
          pendingLocalSnapshotRef.current = localSnapshotRef.current;
        }
        signingOutRef.current = false;
        clearPrivateState();
        setAuthLoading(false);
        return;
      }
      const requestUser = user;
      try {
        setWorkspaceError(null);
        setOperationError(null);
        const storedMigrationOwner = window.localStorage.getItem(MIGRATION_OWNER_KEY);
        const localSnapshot =
          pendingLocalSnapshotRef.current ??
          (storedMigrationOwner === null || storedMigrationOwner === requestUser.uid
            ? localSnapshotRef.current
            : null);
        pendingLocalSnapshotRef.current = null;
        clearPrivateState();
        const data = await fetchWorkspace(user);
        if (!data) return;
        if (
          requestUser.uid !== auth.currentUser?.uid ||
          authSessionGenerationRef.current !== sessionGeneration
        ) {
          return;
        }
        window.localStorage.setItem(MIGRATION_OWNER_KEY, requestUser.uid);

        // If cloud workspace has zero tasks and zero recurring rules, migrate local items once
        const snap = localSnapshot;
        if (
          snap &&
          data.tasks.length === 0 &&
          data.trashTasks.length === 0 &&
          data.recurringRules.length === 0 &&
          (snap.tasks.length > 0 || snap.recurringRules.length > 0)
        ) {
          if (requestUser.uid !== auth.currentUser?.uid) return;
          const imported = await apiFetch<WorkspaceData>(
            '/api/import-local',
            {
              method: 'POST',
              body: JSON.stringify({
                tabs: snap.tabs,
                tasks: snap.tasks,
                recurringRules: snap.recurringRules,
                themeSettings: snap.themeSettings,
                reminderPrefs: snap.reminderPrefs,
              }),
            },
            user
          );
          if (imported) {
            if (
              requestUser.uid !== auth.currentUser?.uid ||
              authSessionGenerationRef.current !== sessionGeneration
            ) {
              return;
            }
            applyWorkspaceData(imported);
            return;
          }
        }

        if (
          requestUser.uid !== auth.currentUser?.uid ||
          authSessionGenerationRef.current !== sessionGeneration
        ) {
          return;
        }
        applyWorkspaceData(data);
      } catch (err) {
        console.error('Cloud bootstrap error:', err);
        if (requestUser.uid === auth.currentUser?.uid) {
          setWorkspaceError(
            'Your workspace could not be loaded. Check your connection and try again.'
          );
        }
      } finally {
        if (requestUser.uid === auth.currentUser?.uid) setAuthLoading(false);
      }
    });
    return () => unsub();
  }, [
    apiFetch,
    applyWorkspaceData,
    clearPrivateState,
    fetchWorkspace,
  ]);

  const handleSignIn = useCallback(async () => {
    setAuthError(null);
    setAuthLoading(true);
    try {
      await signInWithPopup(auth, googleAuthProvider);
    } catch (err) {
      setAuthError((err as Error).message || 'Sign in failed');
    } finally {
      setAuthLoading(false);
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    setAuthError(null);
    setAuthLoading(true);
    signingOutRef.current = true;
    try {
      await signOut(auth);
      pendingLocalSnapshotRef.current = null;
      clearPrivateState();
    } catch (err) {
      signingOutRef.current = false;
      setAuthError((err as Error).message || 'Sign out failed');
    } finally {
      setAuthLoading(false);
    }
  }, [clearPrivateState]);

  const retryWorkspaceLoad = useCallback(async () => {
    if (!authUser) return;
    setWorkspaceError(null);
    setAuthLoading(true);
    try {
      await refreshWorkspace(authUser);
    } catch (error) {
      console.error('Workspace retry failed:', error);
      setWorkspaceError(
        'Your workspace could not be loaded. Check your connection and try again.'
      );
    } finally {
      if (auth.currentUser?.uid === authUser.uid) setAuthLoading(false);
    }
  }, [authUser, refreshWorkspace]);

  // Task Handlers (optimistic local + PostgreSQL sync)
  const syncTask = useCallback(
    (task: Task, isNewTask = false) => {
      if (!authUser) return;
      const syncGeneration = authSessionGenerationRef.current;
      const syncUid = authUser.uid;
      return runMutation(
        `task:${task.id}`,
        async () => {
          try {
            const persisted = await apiFetch<Task>('/api/tasks', {
              method: 'POST',
              body: JSON.stringify(task),
            });
            if (
              persisted &&
              authSessionGenerationRef.current === syncGeneration &&
              auth.currentUser?.uid === syncUid
            ) {
              setUnpersistedTaskIds((prev) => {
                if (!prev.has(task.id)) return prev;
                const next = new Set(prev);
                next.delete(task.id);
                return next;
              });
              const nextTasks = tasksRef.current.map((t) =>
                t.id === persisted.id ? { ...t, createdAt: persisted.createdAt } : t
              );
              tasksRef.current = nextTasks;
              setTasks(nextTasks);
            }
            return persisted;
          } catch (error) {
            if (
              isNewTask &&
              authSessionGenerationRef.current === syncGeneration &&
              auth.currentUser?.uid === syncUid
            ) {
              const filtered = tasksRef.current.filter((t) => t.id !== task.id);
              tasksRef.current = filtered;
              setTasks(filtered);
              setUnpersistedTaskIds((prev) => {
                if (!prev.has(task.id)) return prev;
                const next = new Set(prev);
                next.delete(task.id);
                return next;
              });
            }
            throw error;
          }
        },
        'Task changes could not be saved. Your workspace was refreshed.'
      );
    },
    [apiFetch, authUser, runMutation, setTasks]
  );

  const handleSaveTask = useCallback(
    (saved: Task) => {
      const exists = tasksRef.current.some((t) => t.id === saved.id);
      const validTabId = tabsRef.current.some((t) => t.id === saved.tabId)
        ? saved.tabId
        : (tabsRef.current[0]?.id ?? saved.tabId);
      const normalizedOrder = exists
        ? clampTaskOrder(saved.order)
        : clampTaskOrder(tasksRef.current.reduce((min, t) => Math.min(min, t.order), 0) - 1);
      const normalized: Task = {
        ...saved,
        tabId: validTabId,
        order: normalizedOrder,
      };
      const nextTasks = exists
        ? tasksRef.current.map((t) => (t.id === normalized.id ? normalized : t))
        : [normalized, ...tasksRef.current];
      tasksRef.current = nextTasks;
      setTasks(nextTasks);
      if (!exists && authUser) {
        setUnpersistedTaskIds((prev) => {
          const next = new Set(prev);
          next.add(normalized.id);
          return next;
        });
      }
      syncTask(normalized, !exists);
    },
    [authUser, setTasks, syncTask]
  );

  const handleQuickAddTask = useCallback(
    (title: string, tabId: string, date: string) => {
      const nextOrder = clampTaskOrder(
        tasksRef.current.reduce((min, t) => Math.min(min, t.order), 0) - 1
      );
      const newTask: Task = {
        id: createClientId('task'),
        title,
        date,
        tabId,
        completed: false,
        order: nextOrder,
        reminderEnabled: false,
        createdAt: new Date().toISOString(),
      };
      const nextTasks = [newTask, ...tasksRef.current];
      tasksRef.current = nextTasks;
      setTasks(nextTasks);
      if (authUser) {
        setUnpersistedTaskIds((prev) => {
          const next = new Set(prev);
          next.add(newTask.id);
          return next;
        });
      }
      syncTask(newTask, true);
    },
    [authUser, setTasks, syncTask]
  );

  const handleToggleTaskComplete = useCallback(
    (taskId: string) => {
      const target = tasksRef.current.find((t) => t.id === taskId);
      if (!target) return;
      const updated: Task = {
        ...target,
        completed: !target.completed,
        completedAt: !target.completed ? new Date().toISOString() : undefined,
      };
      const nextTasks = tasksRef.current.map((t) => (t.id === taskId ? updated : t));
      tasksRef.current = nextTasks;
      setTasks(nextTasks);
      syncTask(updated);
    },
    [setTasks, syncTask]
  );

  const handleCompleteTaskStrict = useCallback(
    (taskId: string) => {
      const target = tasksRef.current.find((t) => t.id === taskId);
      if (!target) return;
      const completedAt = new Date().toISOString();
      const updated: Task = {
        ...target,
        completed: true,
        completedAt,
        reminderDismissedAt: completedAt,
      };
      const nextTasks = tasksRef.current.map((t) => (t.id === taskId ? updated : t));
      tasksRef.current = nextTasks;
      setTasks(nextTasks);
      syncTask(updated);
    },
    [setTasks, syncTask]
  );

  // Soft-delete moves task into 30-day Trash retention
  const handleDeleteTask = useCallback(
    (taskId: string) => {
      const deletedAt = new Date().toISOString();
      const target = tasksRef.current.find((t) => t.id === taskId);
      if (target) {
        const nextTrash = [{ ...target, deletedAt }, ...trashTasksRef.current];
        trashTasksRef.current = nextTrash;
        setTrashTasks(nextTrash);
      }
      const nextTasks = tasksRef.current.filter((t) => t.id !== taskId);
      tasksRef.current = nextTasks;
      setTasks(nextTasks);
      if (authUser) {
        return runMutation(
          `task:${taskId}`,
          () => apiFetch(`/api/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' }),
          'The task could not be moved to trash. Your workspace was refreshed.'
        );
      }
      return undefined;
    },
    [apiFetch, authUser, runMutation, setTasks, setTrashTasks]
  );

  const handleRestoreTask = useCallback(
    (taskId: string) => {
      const target = trashTasksRef.current.find((t) => t.id === taskId);
      if (target) {
        const restored: Task = { ...target, deletedAt: undefined };
        const nextTasks = [restored, ...tasksRef.current];
        tasksRef.current = nextTasks;
        setTasks(nextTasks);
      }
      const nextTrash = trashTasksRef.current.filter((t) => t.id !== taskId);
      trashTasksRef.current = nextTrash;
      setTrashTasks(nextTrash);
      if (authUser) {
        return runMutation(
          `task:${taskId}`,
          () => apiFetch(`/api/tasks/${encodeURIComponent(taskId)}/restore`, { method: 'POST' }),
          'The task could not be restored. Your workspace was refreshed.'
        );
      }
      return undefined;
    },
    [apiFetch, authUser, runMutation, setTasks, setTrashTasks]
  );

  const handlePermanentDeleteTask = useCallback(
    (taskId: string) => {
      const nextTrash = trashTasksRef.current.filter((t) => t.id !== taskId);
      trashTasksRef.current = nextTrash;
      setTrashTasks(nextTrash);
      if (authUser) {
        return runMutation(
          `task:${taskId}`,
          () =>
            apiFetch(`/api/tasks/${encodeURIComponent(taskId)}/permanent`, {
              method: 'DELETE',
            }),
          'The task could not be permanently deleted. Your workspace was refreshed.'
        );
      }
      return undefined;
    },
    [apiFetch, authUser, runMutation, setTrashTasks]
  );

  const handleReorderTasks = useCallback(
    (orderedPendingIds: string[]) => {
      const orderIndex = new Map<string, number>();
      orderedPendingIds.forEach((id, idx) => orderIndex.set(id, idx));
      const nextTasks = tasksRef.current.map((t) =>
        orderIndex.has(t.id) ? { ...t, order: orderIndex.get(t.id)! } : t
      );
      tasksRef.current = nextTasks;
      setTasks(nextTasks);
      if (authUser) {
        return runMutation(
          'tasks:reorder',
          () =>
            apiFetch('/api/tasks/reorder', {
              method: 'PUT',
              body: JSON.stringify({ orderedIds: orderedPendingIds }),
            }),
          'Task ordering could not be saved. Your workspace was refreshed.'
        );
      }
      return undefined;
    },
    [apiFetch, authUser, runMutation, setTasks]
  );

  const handleDismissTaskReminder = useCallback(
    (taskId: string) => {
      const target = tasksRef.current.find((t) => t.id === taskId);
      if (!target) return;
      const updated = { ...target, reminderDismissedAt: new Date().toISOString() };
      const nextTasks = tasksRef.current.map((t) => (t.id === taskId ? updated : t));
      tasksRef.current = nextTasks;
      setTasks(nextTasks);
      syncTask(updated);
    },
    [setTasks, syncTask]
  );

  const handleSnoozeTask = useCallback(
    (taskId: string, untilIso: string) => {
      const target = tasksRef.current.find((t) => t.id === taskId);
      if (!target) return;
      const updated = { ...target, snoozedUntil: untilIso };
      const nextTasks = tasksRef.current.map((t) => (t.id === taskId ? updated : t));
      tasksRef.current = nextTasks;
      setTasks(nextTasks);
      syncTask(updated);
    },
    [setTasks, syncTask]
  );

  // Recurring Handlers
  const syncRecurring = useCallback(
    (rule: RecurringRule) => {
      if (!authUser) return;
      return runMutation(
        `recurring:${rule.id}`,
        () => apiFetch('/api/recurring', { method: 'POST', body: JSON.stringify(rule) }),
        'Recurring-task changes could not be saved. Your workspace was refreshed.'
      );
    },
    [apiFetch, authUser, runMutation]
  );

  const handleSaveRecurringRule = useCallback(
    (rule: RecurringRule) => {
      const exists = recurringRulesRef.current.some((r) => r.id === rule.id);
      const nextRules = exists
        ? recurringRulesRef.current.map((r) => (r.id === rule.id ? rule : r))
        : [rule, ...recurringRulesRef.current];
      recurringRulesRef.current = nextRules;
      setRecurringRules(nextRules);
      syncRecurring(rule);
    },
    [setRecurringRules, syncRecurring]
  );

  const handleDeleteRecurringRule = useCallback(
    (ruleId: string) => {
      const nextRules = recurringRulesRef.current.filter((r) => r.id !== ruleId);
      recurringRulesRef.current = nextRules;
      setRecurringRules(nextRules);
      if (authUser) {
        return runMutation(
          `recurring:${ruleId}`,
          () => apiFetch(`/api/recurring/${encodeURIComponent(ruleId)}`, { method: 'DELETE' }),
          'The recurring task could not be deleted. Your workspace was refreshed.'
        );
      }
      return undefined;
    },
    [apiFetch, authUser, runMutation, setRecurringRules]
  );

  const handleToggleRuleActive = useCallback(
    (ruleId: string) => {
      const target = recurringRulesRef.current.find((r) => r.id === ruleId);
      if (!target) return;
      const updated = { ...target, active: !target.active };
      const nextRules = recurringRulesRef.current.map((r) => (r.id === ruleId ? updated : r));
      recurringRulesRef.current = nextRules;
      setRecurringRules(nextRules);
      syncRecurring(updated);
    },
    [setRecurringRules, syncRecurring]
  );

  const handleToggleRecurringComplete = useCallback(
    (ruleId: string, dateKey: string) => {
      const target = recurringRulesRef.current.find((r) => r.id === ruleId);
      if (!target) return;
      const already = target.completedDates.includes(dateKey);
      const updated: RecurringRule = {
        ...target,
        completedDates: already
          ? target.completedDates.filter((d) => d !== dateKey)
          : [...target.completedDates, dateKey],
      };
      const nextRules = recurringRulesRef.current.map((r) => (r.id === ruleId ? updated : r));
      recurringRulesRef.current = nextRules;
      setRecurringRules(nextRules);
      syncRecurring(updated);
    },
    [setRecurringRules, syncRecurring]
  );

  const handleCompleteRecurringStrict = useCallback(
    (ruleId: string, dateKey: string) => {
      const target = recurringRulesRef.current.find((r) => r.id === ruleId);
      if (!target) return;
      const updated: RecurringRule = {
        ...target,
        completedDates: target.completedDates.includes(dateKey)
          ? target.completedDates
          : [...target.completedDates, dateKey],
        dismissedDates: target.dismissedDates.includes(dateKey)
          ? target.dismissedDates
          : [...target.dismissedDates, dateKey],
      };
      const nextRules = recurringRulesRef.current.map((r) => (r.id === ruleId ? updated : r));
      recurringRulesRef.current = nextRules;
      setRecurringRules(nextRules);
      syncRecurring(updated);
    },
    [setRecurringRules, syncRecurring]
  );

  const handleDismissRecurringReminder = useCallback(
    (ruleId: string, dateKey: string) => {
      const target = recurringRulesRef.current.find((r) => r.id === ruleId);
      if (!target || target.dismissedDates.includes(dateKey)) return;
      const updated = { ...target, dismissedDates: [...target.dismissedDates, dateKey] };
      const nextRules = recurringRulesRef.current.map((r) => (r.id === ruleId ? updated : r));
      recurringRulesRef.current = nextRules;
      setRecurringRules(nextRules);
      syncRecurring(updated);
    },
    [setRecurringRules, syncRecurring]
  );

  // Custom Tab Handlers
  const handleAddTab = useCallback(
    (name: string, icon: string) => {
      const id = `tab-${Date.now()}`;
      const newTab: TaskTab = { id, name, icon, order: tabsRef.current.length };
      const nextTabs = [...tabsRef.current, newTab];
      tabsRef.current = nextTabs;
      setTabs(nextTabs);
      if (authUser) {
        return runMutation(
          `tab:${newTab.id}`,
          () => apiFetch('/api/tabs', { method: 'POST', body: JSON.stringify(newTab) }),
          'The tab could not be saved. Your workspace was refreshed.'
        );
      }
      return undefined;
    },
    [apiFetch, authUser, runMutation, setTabs]
  );

  const handleUpdateTab = useCallback(
    (tabId: string, name: string, icon: string) => {
      const target = tabsRef.current.find((t) => t.id === tabId);
      if (!target) return;
      const updated = { ...target, name, icon };
      const nextTabs = tabsRef.current.map((t) => (t.id === tabId ? updated : t));
      tabsRef.current = nextTabs;
      setTabs(nextTabs);
      if (authUser) {
        runMutation(
          `tab:${updated.id}`,
          () => apiFetch('/api/tabs', { method: 'POST', body: JSON.stringify(updated) }),
          'The tab could not be updated. Your workspace was refreshed.'
        );
      }
    },
    [apiFetch, authUser, runMutation, setTabs]
  );

  const handleDeleteTab = useCallback(
    (tabId: string) => {
      if (tabsRef.current.length <= 1) return;
      const remaining = tabsRef.current.filter((t) => t.id !== tabId);
      const fallbackId = remaining[0].id;
      const nextTasks = tasksRef.current.map((t) =>
        t.tabId === tabId ? { ...t, tabId: fallbackId } : t
      );
      const nextRules = recurringRulesRef.current.map((r) =>
        r.tabId === tabId ? { ...r, tabId: fallbackId } : r
      );
      tabsRef.current = remaining;
      tasksRef.current = nextTasks;
      recurringRulesRef.current = nextRules;
      setTabs(remaining);
      setTasks(nextTasks);
      setRecurringRules(nextRules);
      if (selectedTabId === tabId) setSelectedTabId('all');
      if (authUser) {
        runMutation(
          `tab:${tabId}`,
          () =>
            apiFetch(
              `/api/tabs/${encodeURIComponent(tabId)}?fallbackTabId=${encodeURIComponent(fallbackId)}`,
              { method: 'DELETE' }
            ),
          'The tab could not be deleted. Your workspace was refreshed.'
        );
      }
    },
    [apiFetch, authUser, runMutation, selectedTabId, setRecurringRules, setTabs, setTasks]
  );

  // Preferences Sync
  const handleUpdateTheme = useCallback(
    (patch: Partial<ThemeSettings>) => {
      const next = { ...themeSettingsRef.current, ...patch };
      themeSettingsRef.current = next;
      setThemeSettings(next);
      if (authUser) {
        runMutation(
          'preferences:theme',
          () =>
            apiFetch('/api/preferences', {
              method: 'PUT',
              body: JSON.stringify({ themeSettings: next }),
            }),
          'Theme settings could not be saved. Your workspace was refreshed.'
        );
      }
    },
    [apiFetch, authUser, runMutation, setThemeSettings]
  );

  const handleUpdateReminderPrefs = useCallback(
    (patch: Partial<ReminderPreferences>) => {
      const next = { ...reminderPrefsRef.current, ...patch };
      reminderPrefsRef.current = next;
      setReminderPrefs(next);
      if (authUser) {
        runMutation(
          'preferences:reminders',
          () =>
            apiFetch('/api/preferences', {
              method: 'PUT',
              body: JSON.stringify({ reminderPrefs: next }),
            }),
          'Reminder settings could not be saved. Your workspace was refreshed.'
        );
      }
    },
    [apiFetch, authUser, runMutation, setReminderPrefs]
  );

  const handleClearCompleted = useCallback(() => {
    const deletedAt = new Date().toISOString();
    const done = tasksRef.current.filter((t) => t.completed);
    if (done.length === 0) return;
    const nextTrash = [...done.map((d) => ({ ...d, deletedAt })), ...trashTasksRef.current];
    const nextTasks = tasksRef.current.filter((t) => !t.completed);
    trashTasksRef.current = nextTrash;
    tasksRef.current = nextTasks;
    setTrashTasks(nextTrash);
    setTasks(nextTasks);
    if (authUser) {
      done.forEach((d) => {
        runMutation(
          `task:${d.id}`,
          () => apiFetch(`/api/tasks/${encodeURIComponent(d.id)}`, { method: 'DELETE' }),
          'Completed tasks could not be moved to trash. Your workspace was refreshed.'
        );
      });
    }
  }, [apiFetch, authUser, runMutation, setTasks, setTrashTasks]);

  const tasksForReminders = useMemo(
    () => tasks.filter((t) => !unpersistedTaskIds.has(t.id)),
    [tasks, unpersistedTaskIds]
  );

  // Reminder Engine
  const {
    activeAlert,
    acknowledgeAlert,
    completeFromAlert,
    snoozeAlert,
    triggerTestAlert,
  } = useReminderEngine({
    tasks: tasksForReminders,
    recurringRules,
    tabs,
    preferences: reminderPrefs,
    accountUid: authUser?.uid ?? null,
    onDismissTaskReminder: handleDismissTaskReminder,
    onCompleteTask: handleCompleteTaskStrict,
    onSnoozeTask: handleSnoozeTask,
    onDismissRecurringReminder: handleDismissRecurringReminder,
    onCompleteRecurring: handleCompleteRecurringStrict,
    enabled: !!authUser && !authLoading,
  });

  const pendingCount = useMemo(() => tasks.filter((t) => !t.completed).length, [tasks]);
  const completedCount = useMemo(() => tasks.filter((t) => t.completed).length, [tasks]);

  if (authLoading) {
    return (
      <main className="min-h-dvh flex items-center justify-center" style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}>
        <div className="text-sm font-semibold" style={{ color: 'var(--text-secondary)' }}>Checking your session...</div>
      </main>
    );
  }

  if (!authUser) {
    return <LoginScreen loading={authLoading} error={authError} onSignIn={handleSignIn} />;
  }

  if (workspaceError) {
    return (
      <main
        className="min-h-dvh flex items-center justify-center px-5 py-10"
        style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
      >
        <section
          role="alert"
          className="w-full max-w-md rounded-[2rem] border p-7 sm:p-9 shadow-2xl space-y-5"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div className="space-y-2">
            <h1 className="text-2xl font-bold tracking-tight">Workspace unavailable</h1>
            <p className="text-sm leading-6" style={{ color: 'var(--text-secondary)' }}>
              {workspaceError}
            </p>
          </div>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={retryWorkspaceLoad}
              className="flex-1 min-h-12 rounded-2xl font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
            >
              Try again
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="min-h-12 px-4 rounded-2xl border font-semibold cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-surface-elevated)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              Sign out
            </button>
          </div>
        </section>
      </main>
    );
  }

  const openNewTask = (preset?: Partial<Task>) => {
    setEditingTask(null);
    setEditorPreset({
      tabId: selectedTabId === 'all' ? tabs[0]?.id ?? 'home' : selectedTabId,
      date: activeSection === 'schedule' ? selectedScheduleDate : getTodayKey(),
      ...preset,
    });
    setIsEditorOpen(true);
  };

  const openEditTask = (task: Task) => {
    setEditingTask(task);
    setEditorPreset(undefined);
    setIsEditorOpen(true);
  };

  return (
    <div
      className="min-h-dvh flex flex-col md:flex-row relative theme-transition"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        color: 'var(--text-primary)',
      }}
    >
      {operationError && (
        <div
          role="alert"
          className="fixed top-3 left-3 right-3 z-[60] mx-auto flex max-w-2xl items-center justify-between gap-3 rounded-2xl border px-4 py-3 shadow-xl animate-toast-in"
          style={{
            backgroundColor: 'var(--bg-surface-elevated)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <p className="text-sm font-medium">{operationError}</p>
          <button
            type="button"
            onClick={() => setOperationError(null)}
            className="min-h-[36px] rounded-xl px-3 text-xs font-semibold cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Ambient Radial Warm Glow */}
      {themeSettings.ambientGlow && (
        <div
          aria-hidden="true"
          className="fixed inset-0 pointer-events-none z-0 overflow-hidden"
        >
          <div
            className="absolute -top-28 -right-24 w-[460px] h-[460px] rounded-full blur-[110px]"
            style={{ backgroundColor: 'var(--ambient-glow)' }}
          />
          <div
            className="absolute top-1/3 -left-28 w-[420px] h-[420px] rounded-full blur-[120px]"
            style={{ backgroundColor: 'var(--ambient-glow-secondary)' }}
          />
        </div>
      )}

      {/* Navigation Rail (Desktop) & Bottom Dock (Mobile) */}
      <BottomNav
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        onOpenNewTask={() => openNewTask()}
        tabs={tabs}
        selectedTabId={selectedTabId}
        onSelectTab={setSelectedTabId}
        pendingCount={pendingCount}
        recurringCount={recurringRules.filter((r) => r.active).length}
        trashCount={trashTasks.length}
        onOpenTrash={() => setIsTrashOpen(true)}
        userEmail={authUser?.email ?? null}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
      />

      {/* Main Content Workspace */}
      <main className="relative z-10 flex-1 min-w-0 px-4 sm:px-6 lg:px-10 pt-5 sm:pt-8 pb-28 md:pb-12 max-w-6xl w-full mx-auto">
        {activeSection === 'tasks' && (
          <TasksView
            tasks={tasks}
            recurringRules={recurringRules}
            tabs={tabs}
            selectedTabId={selectedTabId}
            onSelectTab={setSelectedTabId}
            onOpenTabManager={() => setIsTabManagerOpen(true)}
            onOpenNewTask={openNewTask}
            onEditTask={openEditTask}
            onQuickAddTask={handleQuickAddTask}
            onToggleTaskComplete={handleToggleTaskComplete}
            onDeleteTask={handleDeleteTask}
            onReorderTasks={handleReorderTasks}
            onToggleRecurringComplete={handleToggleRecurringComplete}
            onNavigateRecurring={() => setActiveSection('recurring')}
            themeSettings={themeSettings}
            resolvedTheme={resolvedTheme}
            onChangeThemeMode={(mode: ThemeMode) => handleUpdateTheme({ mode })}
            trashCount={trashTasks.length}
            onOpenTrash={() => setIsTrashOpen(true)}
            userEmail={authUser?.email ?? null}
            displayName={
              authUser?.displayName?.trim() ||
              authUser?.email?.split('@')[0]?.trim() ||
              null
            }
            onSignIn={handleSignIn}
          />
        )}

        {activeSection === 'schedule' && (
          <ScheduleView
            selectedDate={selectedScheduleDate}
            onSelectDate={setSelectedScheduleDate}
            tasks={tasks}
            recurringRules={recurringRules}
            tabs={tabs}
            timeFormat={themeSettings.timeFormat}
            onOpenNewTask={openNewTask}
            onEditTask={openEditTask}
            onToggleTaskComplete={handleToggleTaskComplete}
            onDeleteTask={handleDeleteTask}
            onToggleRecurringComplete={handleToggleRecurringComplete}
            onNavigateRecurring={() => setActiveSection('recurring')}
          />
        )}

        {activeSection === 'recurring' && (
          <RecurringView
            rules={recurringRules}
            tabs={tabs}
            timeFormat={themeSettings.timeFormat}
            globalReminderPrefs={reminderPrefs}
            onSaveRule={handleSaveRecurringRule}
            onDeleteRule={handleDeleteRecurringRule}
            onToggleRuleActive={handleToggleRuleActive}
            onToggleCompleteToday={handleToggleRecurringComplete}
          />
        )}

        {activeSection === 'settings' && (
          <SettingsView
            themeSettings={themeSettings}
            resolvedTheme={resolvedTheme}
            systemPrefersDark={systemPrefersDark}
            onUpdateTheme={handleUpdateTheme}
            reminderPrefs={reminderPrefs}
            onUpdateReminderPrefs={handleUpdateReminderPrefs}
            onTestPersistentReminder={triggerTestAlert}
            onOpenTabManager={() => setIsTabManagerOpen(true)}
            onClearCompleted={handleClearCompleted}
            completedCount={completedCount}
            trashCount={trashTasks.length}
            onOpenTrash={() => setIsTrashOpen(true)}
            userEmail={authUser?.email ?? null}
            authLoading={authLoading}
            authError={authError}
            onSignIn={handleSignIn}
            onSignOut={handleSignOut}
          />
        )}
      </main>

      {/* Task Add / Edit Bottom Sheet */}
      <TaskEditorSheet
        isOpen={isEditorOpen}
        editingTask={editingTask}
        preset={editorPreset}
        tabs={tabs}
        timeFormat={themeSettings.timeFormat}
        globalReminderPrefs={reminderPrefs}
        onClose={() => setIsEditorOpen(false)}
        onSave={handleSaveTask}
        onDelete={handleDeleteTask}
      />

      {/* Custom Tabs Manager Modal */}
      <TabManagerModal
        isOpen={isTabManagerOpen}
        tabs={tabs}
        onClose={() => setIsTabManagerOpen(false)}
        onAddTab={handleAddTab}
        onUpdateTab={handleUpdateTab}
        onDeleteTab={handleDeleteTab}
      />

      {/* 30-Day Recently Deleted Trash Modal */}
      <TrashModal
        isOpen={isTrashOpen}
        trashTasks={trashTasks}
        tabs={tabs}
        onClose={() => setIsTrashOpen(false)}
        onRestoreTask={handleRestoreTask}
        onPermanentDeleteTask={handlePermanentDeleteTask}
      />

      {/* Continuous Persistent Reminder Overlay */}
      <PersistentAlertOverlay
        alert={activeAlert}
        timeFormat={themeSettings.timeFormat}
        snoozeMinutes={reminderPrefs.snoozeMinutes}
        onAcknowledgeDismiss={acknowledgeAlert}
        onCompleteTask={completeFromAlert}
        onSnooze={() => snoozeAlert()}
      />
    </div>
  );
}
