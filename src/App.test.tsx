// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { User } from 'firebase/auth';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type AuthListener = (user: User | null) => void | Promise<void>;

const mockFirebaseState: {
  currentUser: User | null;
  listener: AuthListener | null;
} = {
  currentUser: null,
  listener: null,
};

vi.mock('firebase/auth', () => ({
  onAuthStateChanged: vi.fn((_auth: unknown, cb: AuthListener) => {
    mockFirebaseState.listener = cb;
    return () => {
      if (mockFirebaseState.listener === cb) {
        mockFirebaseState.listener = null;
      }
    };
  }),
  signInWithPopup: vi.fn(),
  signOut: vi.fn(async () => {
    mockFirebaseState.currentUser = null;
  }),
}));

vi.mock('./lib/firebase', () => ({
  auth: {
    get currentUser() {
      return mockFirebaseState.currentUser;
    },
  },
  googleAuthProvider: {},
}));

vi.mock('./utils/soundEngine', () => ({
  alarmEngine: {
    unlockAudio: vi.fn(() => true),
    startContinuous: vi.fn(),
    stop: vi.fn(),
    triggerHapticTap: vi.fn(),
  },
}));

import App from './App';
import { validateTask } from './apiValidation';
import { getTodayKey } from './utils/dateUtils';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeMockUser(uid: string, email: string): User {
  return {
    uid,
    email,
    displayName: uid,
    getIdToken: vi.fn(async () => `token-${uid}`),
  } as unknown as User;
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe('App session-change recovery isolation', () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockFirebaseState.currentUser = null;
    mockFirebaseState.listener = null;

    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('does not block a new user mutation on a prior user recovery or let stale recovery overwrite the new workspace', async () => {
    const userABootstrapInitial = makeJsonResponse({
      tabs: [{ id: 'user-a_home', name: 'Home', icon: 'home', order: 0 }],
      tasks: [
        {
          id: 'task-a1',
          title: 'User A Initial Task',
          date: '2026-12-20',
          tabId: 'user-a_home',
          completed: false,
          order: 0,
          reminderEnabled: false,
          createdAt: '2026-12-20T08:00:00.000Z',
        },
      ],
      trashTasks: [],
      recurringRules: [],
    });

    const userARecoveryDeferred = createDeferred<Response>();

    const userBBootstrap = makeJsonResponse({
      tabs: [{ id: 'user-b_home', name: 'Home', icon: 'home', order: 0 }],
      tasks: [
        {
          id: 'task-b1',
          title: 'User B Initial Task',
          date: '2026-12-20',
          tabId: 'user-b_home',
          completed: false,
          order: 0,
          reminderEnabled: false,
          createdAt: '2026-12-20T08:00:00.000Z',
        },
      ],
      trashTasks: [],
      recurringRules: [],
    });

    let userABootstrapCalls = 0;
    const postTaskTokens: string[] = [];

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const authHeader =
        init?.headers && !Array.isArray(init.headers)
          ? (init.headers as Record<string, string>).Authorization
          : undefined;

      if (url === '/api/bootstrap' && authHeader === 'Bearer token-user-a') {
        userABootstrapCalls += 1;
        if (userABootstrapCalls === 1) {
          return userABootstrapInitial;
        }
        return userARecoveryDeferred.promise;
      }

      if (url === '/api/bootstrap' && authHeader === 'Bearer token-user-b') {
        return userBBootstrap;
      }

      if (url === '/api/tasks' && authHeader === 'Bearer token-user-a') {
        return makeJsonResponse({ error: 'Simulated server error' }, 500);
      }

      if (url === '/api/tasks' && authHeader === 'Bearer token-user-b') {
        postTaskTokens.push(authHeader);
        const parsed = JSON.parse(String(init?.body ?? '{}'));
        return makeJsonResponse(parsed, 200);
      }

      return makeJsonResponse({ ok: true }, 200);
    });

    render(<App />);

    const userA = makeMockUser('user-a', 'a@example.com');
    const userB = makeMockUser('user-b', 'b@example.com');

    // 1. Sign in User A
    await act(async () => {
      mockFirebaseState.currentUser = userA;
      await mockFirebaseState.listener?.(userA);
    });

    expect(await screen.findByText('User A Initial Task')).toBeTruthy();

    // 2. Trigger failing mutation for User A, which starts pending recovery
    const inputA = screen.getByPlaceholderText('Quick add a task for today...');
    fireEvent.change(inputA, { target: { value: 'Failing Task A' } });
    fireEvent.submit(inputA.closest('form')!);

    await waitFor(() => {
      expect(userABootstrapCalls).toBe(2);
    });

    // 3. Log out User A and immediately log in User B while User A's recovery is still pending
    await act(async () => {
      mockFirebaseState.currentUser = null;
      await mockFirebaseState.listener?.(null);
      mockFirebaseState.currentUser = userB;
      await mockFirebaseState.listener?.(userB);
    });

    expect(await screen.findByText('User B Initial Task')).toBeTruthy();

    // 4. User B adds a task — must dispatch immediately without waiting for User A's recovery
    const inputB = screen.getByPlaceholderText('Quick add a task for today...');
    fireEvent.change(inputB, { target: { value: 'User B New Task' } });
    fireEvent.submit(inputB.closest('form')!);

    await waitFor(() => {
      expect(postTaskTokens).toEqual(['Bearer token-user-b']);
    });
    expect(screen.getByText('User B New Task')).toBeTruthy();

    // 5. Resolve User A's stale recovery — must NOT overwrite User B's workspace
    await act(async () => {
      userARecoveryDeferred.resolve(
        makeJsonResponse({
          tabs: [{ id: 'user-a_home', name: 'Home', icon: 'home', order: 0 }],
          tasks: [
            {
              id: 'task-a-stale',
              title: 'Stale User A Recovery Task',
              date: '2026-12-20',
              tabId: 'user-a_home',
              completed: false,
              order: 0,
              reminderEnabled: false,
              createdAt: '2026-12-20T08:00:00.000Z',
            },
          ],
          trashTasks: [],
          recurringRules: [],
        })
      );
      await Promise.resolve();
    });

    expect(screen.queryByText('Stale User A Recovery Task')).toBeNull();
    expect(screen.getByText('User B Initial Task')).toBeTruthy();
    expect(screen.getByText('User B New Task')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalled();
  });

  it('creates a task via TaskEditorSheet with valid order, prevents duplicate submit, and gates reminder until persisted', async () => {
    const todayKey = getTodayKey();
    const postDeferred = createDeferred<Response>();
    const postedTasks: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/bootstrap') {
        return makeJsonResponse({
          tabs: [{ id: 'user-a_home', name: 'Home', icon: 'home', order: 0 }],
          tasks: [],
          trashTasks: [],
          recurringRules: [],
        });
      }
      if (url === '/api/tasks') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        postedTasks.push(body);
        return postDeferred.promise;
      }
      return makeJsonResponse({ ok: true }, 200);
    });

    render(<App />);
    const userA = makeMockUser('user-a', 'a@example.com');

    await act(async () => {
      mockFirebaseState.currentUser = userA;
      await mockFirebaseState.listener?.(userA);
    });

    // Open New Task modal
    const newTaskButtons = await screen.findAllByRole('button', { name: /New Task/i });
    fireEvent.click(newTaskButtons[0]);

    const titleInput = await screen.findByLabelText('Task Title');
    fireEvent.change(titleInput, { target: { value: 'Doctor Appointment' } });

    // Enable specific time (00:00 so it is immediately due today) and reminder
    const timeCheckbox = screen.getByLabelText('Include Specific Time');
    fireEvent.click(timeCheckbox);
    const reminderCheckbox = screen.getByLabelText(/Persistent Continuous Reminder/i);
    fireEvent.click(reminderCheckbox);

    // Double-submit form rapidly — must only trigger one POST /api/tasks
    const form = titleInput.closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);

    await waitFor(() => {
      expect(postedTasks).toHaveLength(1);
    });

    // Payload must pass backend validateTask (specifically order within [-100000, 100000])
    expect(validateTask(postedTasks[0])).toBe(true);
    expect(postedTasks[0].date).toBe(todayKey);

    // While POST /api/tasks is pending, reminder alert MUST NOT fire
    expect(screen.queryByRole('alertdialog')).toBeNull();

    // Resolve POST /api/tasks with persisted task
    await act(async () => {
      postDeferred.resolve(makeJsonResponse(postedTasks[0], 200));
      await Promise.resolve();
    });

    expect((await screen.findAllByText('Doctor Appointment')).length).toBeGreaterThanOrEqual(1);
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
  });

  it('removes unpersisted task, distinguishes refresh failure, and does not fire phantom reminder when save and refresh fail', async () => {
    let bootstrapCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/bootstrap') {
        bootstrapCount += 1;
        if (bootstrapCount === 1) {
          return makeJsonResponse({
            tabs: [{ id: 'user-a_home', name: 'Home', icon: 'home', order: 0 }],
            tasks: [],
            trashTasks: [],
            recurringRules: [],
          });
        }
        return makeJsonResponse({ error: 'Network down' }, 503);
      }
      if (url === '/api/tasks') {
        return makeJsonResponse({ error: 'Save failed' }, 500);
      }
      return makeJsonResponse({ ok: true }, 200);
    });

    render(<App />);
    const userA = makeMockUser('user-a', 'a@example.com');

    await act(async () => {
      mockFirebaseState.currentUser = userA;
      await mockFirebaseState.listener?.(userA);
    });

    const newTaskButtons = await screen.findAllByRole('button', { name: /New Task/i });
    fireEvent.click(newTaskButtons[0]);

    const titleInput = await screen.findByLabelText('Task Title');
    fireEvent.change(titleInput, { target: { value: 'Unsaved Task' } });
    fireEvent.click(screen.getByLabelText('Include Specific Time'));
    fireEvent.click(screen.getByLabelText(/Persistent Continuous Reminder/i));
    fireEvent.submit(titleInput.closest('form')!);

    // Should distinguish save failure + refresh failure and remove unpersisted task
    expect(
      await screen.findByText(/Your workspace could not be refreshed/i)
    ).toBeTruthy();
    expect(screen.queryByText('Unsaved Task')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('retries once with refreshed token on 401 during task creation and succeeds', async () => {
    const userA = makeMockUser('user-a', 'a@example.com');
    let postAttempts = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/bootstrap') {
        return makeJsonResponse({
          tabs: [{ id: 'user-a_home', name: 'Home', icon: 'home', order: 0 }],
          tasks: [],
          trashTasks: [],
          recurringRules: [],
        });
      }
      if (url === '/api/tasks') {
        postAttempts += 1;
        if (postAttempts === 1) {
          return makeJsonResponse({ error: 'Expired token' }, 401);
        }
        return makeJsonResponse(JSON.parse(String(init?.body ?? '{}')), 200);
      }
      return makeJsonResponse({ ok: true }, 200);
    });

    render(<App />);
    await act(async () => {
      mockFirebaseState.currentUser = userA;
      await mockFirebaseState.listener?.(userA);
    });

    const input = await screen.findByPlaceholderText('Quick add a task for today...');
    fireEvent.change(input, { target: { value: 'Retried Auth Task' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(postAttempts).toBe(2);
    });
    expect(userA.getIdToken).toHaveBeenCalledWith(true);
    expect(screen.getByText('Retried Auth Task')).toBeTruthy();
  });
});

