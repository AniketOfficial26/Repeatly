// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
});

