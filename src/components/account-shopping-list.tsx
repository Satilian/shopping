import { useRouter } from '@satilian/router';
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { useEffect, useRef, useState } from 'react';
import { CategoryList } from './category-list';
import { ShoppingList, storageKey } from './shopping-list';

interface Account {
  id: string;
  name: string;
}

interface Member extends Account {
  isOwner: boolean;
}

interface Group {
  id: string;
  name: string;
  isOwner: boolean;
  items: { id: string; name: string; needed: boolean }[];
}

const sessionExpired = 'shopping-list:session-expired';
let pendingRefresh: Promise<boolean> | undefined;

function restoreSession(): Promise<boolean> {
  if (pendingRefresh) return pendingRefresh;

  async function refresh() {
    const session = await fetch('/api/auth/session');
    if (session.ok) return true;
    if (session.status !== 401) throw new Error('Не удалось проверить вход.');

    const response = await fetch('/api/auth/refresh', { method: 'POST' });
    if (response.status === 401) return false;
    if (!response.ok) throw new Error('Не удалось восстановить вход.');
    return true;
  }

  const operation = navigator.locks
    ? navigator.locks.request('shopping-list:session', refresh)
    : refresh();
  pendingRefresh = operation.finally(() => {
    pendingRefresh = undefined;
  });
  return pendingRefresh;
}

async function fetchWithSession(path: string, options: RequestInit): Promise<Response> {
  const response = await fetch(`/api/${path}`, options);
  if (response.status !== 401) return response;
  if (path.startsWith('auth/') && path !== 'auth/session' && !path.startsWith('auth/passkeys/register')) {
    return response;
  }

  options.signal?.throwIfAborted();
  const restored = await restoreSession();
  options.signal?.throwIfAborted();
  if (restored) return fetch(`/api/${path}`, options);
  window.dispatchEvent(new Event(sessionExpired));
  return response;
}

async function request<T>(path: string, method = 'GET', body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetchWithSession(path, {
    method,
    signal,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok)
    throw new Error(response.status === 401 ? 'Войдите снова.' : `Ошибка запроса (${response.status}).`);
  return response.status === 204 ? (undefined as T) : response.json();
}

export function AccountShoppingList({ shoppingOnly = false }: { shoppingOnly?: boolean }) {
  const { navigate, pathname } = useRouter();
  const [account, setAccount] = useState<Account | 'local' | null>();
  const [error, setError] = useState('');
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const expire = () => setAccount(null);
    window.addEventListener(sessionExpired, expire);
    async function load() {
      try {
        const response = await fetchWithSession('auth/session', { signal: controller.signal });
        if (response.status === 401) {
          localStorage.removeItem('shopping-list:local-mode');
          setAccount(null);
          return;
        }
        if (!response.ok) throw new Error('Не удалось проверить вход.');
        const session: Account | { mode: 'local' } = await response.json();
        if ('mode' in session) localStorage.setItem('shopping-list:local-mode', '1');
        else localStorage.removeItem('shopping-list:local-mode');
        const returnPath = sessionStorage.getItem('shopping-list:login-category');
        if (returnPath && /^\/categories\/[^/?#]+$/.test(returnPath)) {
          sessionStorage.removeItem('shopping-list:login-category');
          await navigate(returnPath, { replace: true, scrollToTop: false });
        }
        setAccount('mode' in session ? 'local' : session);
      } catch {
        if (controller.signal.aborted) return;
        if (localStorage.getItem('shopping-list:local-mode') === '1') {
          setAccount('local');
          return;
        }
        if (!controller.signal.aborted)
          setError('Не удалось проверить вход. Проверьте подключение и обновите страницу.');
      }
    }
    void load();
    return () => {
      controller.abort();
      window.removeEventListener(sessionExpired, expire);
    };
  }, [navigate]);

  async function signInWithPasskey() {
    setError('');
    setSigningIn(true);
    try {
      const optionsJSON = await request<PublicKeyCredentialRequestOptionsJSON>('auth/passkeys/login/options', 'POST');
      const credential = await startAuthentication({ optionsJSON });
      await request('auth/passkeys/login', 'POST', credential);
      setAccount(await request<Account>('auth/session'));
    } catch (cause) {
      setError(
        cause instanceof Error && cause.name === 'NotAllowedError'
          ? 'Вход отменён или ключ доступа недоступен.'
          : 'Не удалось войти по ключу доступа. Попробуйте снова или войдите через Keycloak.',
      );
    } finally {
      setSigningIn(false);
    }
  }

  if (account === 'local') return <ShoppingList shoppingOnly={shoppingOnly} />;
  if (account) {
    return <SharedList account={account} shoppingOnly={shoppingOnly} onLogout={() => setAccount(null)} />;
  }
  return (
    <main>
      <h1>Список покупок</h1>
      {account === null ? (
        <>
          {browserSupportsWebAuthn() && (
            <p>
              <button type="button" disabled={signingIn} onClick={() => void signInWithPasskey()}>
                Войти по ключу доступа
              </button>
            </p>
          )}
          <a
            href="/api/auth/login"
            onClick={() => {
              const token = new URLSearchParams(location.hash.slice(1)).get('invite');
              if (token) sessionStorage.setItem('shopping-list:invite', token);
              if (pathname.startsWith('/categories/')) sessionStorage.setItem('shopping-list:login-category', pathname);
              else sessionStorage.removeItem('shopping-list:login-category');
            }}
          >
            Войти через Keycloak
          </a>
          {error && <p role="alert">{error}</p>}
        </>
      ) : (
        <p>{error || 'Проверяем вход…'}</p>
      )}
    </main>
  );
}

function SharedList({
  account,
  shoppingOnly,
  onLogout,
}: {
  account: Account;
  shoppingOnly: boolean;
  onLogout: () => void;
}) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [addingPasskey, setAddingPasskey] = useState(false);
  const [passkeyAdded, setPasskeyAdded] = useState(false);
  const importKey = `shopping-list:imported:${account.id}`;
  const [canImport, setCanImport] = useState(
    () => !localStorage.getItem(importKey) && Boolean(localStorage.getItem(storageKey)),
  );
  const [invite, setInvite] = useState(
    () => new URLSearchParams(location.hash.slice(1)).get('invite') ?? sessionStorage.getItem('shopping-list:invite'),
  );

  useEffect(() => {
    let pending: AbortController | undefined;
    async function load() {
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      try {
        const result = await request<Group[]>('groups', 'GET', undefined, controller.signal);
        if (!controller.signal.aborted) setGroups(result);
      } catch (cause) {
        if (!controller.signal.aborted && cause instanceof Error) setError(cause.message);
      }
    }
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 15000);
    document.addEventListener('visibilitychange', load);
    return () => {
      pending?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, [revision]);

  async function act(action: () => Promise<unknown>): Promise<boolean> {
    setError('');
    try {
      await action();
      setRevision((value) => value + 1);
      return true;
    } catch (cause) {
      setError(!navigator.onLine ? 'Для изменения общего списка подключитесь к сети.' : String(cause));
      return false;
    }
  }

  async function addPasskey() {
    setAddingPasskey(true);
    setError('');
    try {
      const optionsJSON = await request<PublicKeyCredentialCreationOptionsJSON>(
        'auth/passkeys/register/options',
        'POST',
      );
      const credential = await startRegistration({ optionsJSON });
      await request('auth/passkeys/register', 'POST', credential);
      setPasskeyAdded(true);
    } catch (cause) {
      setError(
        cause instanceof Error && cause.name === 'InvalidStateError'
          ? 'Ключ доступа уже сохранён на этом устройстве.'
          : 'Не удалось добавить ключ доступа. Разблокируйте устройство и попробуйте снова.',
      );
    } finally {
      setAddingPasskey(false);
    }
  }

  return (
    <CategoryList
      groups={groups}
      shoppingOnly={shoppingOnly}
      error={error}
      onAddCategory={(name) => act(() => request('groups', 'POST', { name }))}
      onRenameCategory={(group, name) => act(() => request(`groups/${group.id}`, 'PATCH', { name }))}
      onAddItem={(group, name) => act(() => request(`groups/${group.id}/items`, 'POST', { name }))}
      onToggleItem={(group, item, needed) => {
        void act(() => request(`groups/${group.id}/items/${item.id}`, 'PATCH', { needed }));
      }}
      onRenameItem={(group, item, name) => act(() => request(`groups/${group.id}/items/${item.id}`, 'PATCH', { name }))}
      onMoveItem={(group, item, targetGroup) =>
        act(() => request(`groups/${group.id}/items/${item.id}`, 'PATCH', { targetGroupId: targetGroup.id }))
      }
      onRemoveItem={(group, item) => act(() => request(`groups/${group.id}/items/${item.id}`, 'DELETE'))}
      onRemoveCategory={(group) => act(() => request(`groups/${group.id}`, 'DELETE'))}
      canManageCategory={(group) => group.isOwner}
      renderMembers={(group) => <ManageMembers key={group.id} path={`groups/${group.id}`} act={act} />}
      menuActions={
        <>
          {browserSupportsWebAuthn() && (
            <button type="button" disabled={addingPasskey || passkeyAdded} onClick={() => void addPasskey()}>
              {passkeyAdded ? 'Ключ доступа добавлен' : 'Добавить ключ доступа'}
            </button>
          )}
          {canImport && (
            <button
              type="button"
              onClick={() =>
                void act(async () => {
                  const raw = localStorage.getItem(storageKey);
                  if (!raw) return;
                  const groups: unknown = JSON.parse(raw);
                  if (!Array.isArray(groups)) throw new Error('Локальный список повреждён.');
                  await request('groups/import', 'POST', groups);
                  localStorage.setItem(importKey, '1');
                  setCanImport(false);
                })
              }
            >
              Импортировать локальный список
            </button>
          )}
          {invite && (
            <button
              type="button"
              onClick={() =>
                void act(async () => {
                  await request(`invitations/${encodeURIComponent(invite)}/accept`, 'POST');
                  sessionStorage.removeItem('shopping-list:invite');
                  history.replaceState(history.state, '', location.pathname + location.search);
                  setInvite(null);
                })
              }
            >
              Принять приглашение
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              void act(async () => {
                if (invite) sessionStorage.setItem('shopping-list:invite', invite);
                await request('auth/logout', 'POST');
                onLogout();
                location.replace('/api/auth/login?switch=1');
              })
            }
          >
            Сменить аккаунт
          </button>
          <button
            type="button"
            onClick={() =>
              void act(async () => {
                await request('auth/logout', 'POST');
                onLogout();
              })
            }
          >
            Выйти · {account.name}
          </button>
        </>
      }
    />
  );
}

function ManageMembers({ path, act }: { path: string; act: (action: () => Promise<unknown>) => Promise<boolean> }) {
  const [members, setMembers] = useState<Member[]>();
  const [token, setToken] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const invitationInput = useRef<HTMLInputElement>(null);
  const invitationUrl = token ? `${location.origin}/#invite=${token}` : '';

  async function copyInvitation() {
    try {
      await navigator.clipboard.writeText(invitationUrl);
      setCopyStatus('Ссылка скопирована.');
    } catch {
      invitationInput.current?.focus();
      invitationInput.current?.select();
      setCopyStatus('Не удалось скопировать ссылку. Скопируйте выделенный текст вручную.');
    }
  }

  return (
    <div className="list-menu">
      <button
        type="button"
        onClick={() =>
          void act(async () => {
            setMembers(await request<Member[]>(`${path}/members`));
          })
        }
      >
        Показать участников
      </button>
      <button
        type="button"
        disabled={Boolean(token)}
        onClick={() =>
          void act(async () => {
            const invitation = await request<{ token: string }>(`${path}/invitations`, 'POST');
            setToken(invitation.token);
          })
        }
      >
        Создать приглашение
      </button>
      {token && (
        <div className="invitation-link">
          <input ref={invitationInput} aria-label="Ссылка-приглашение" readOnly value={invitationUrl} />
          <div className="invitation-actions">
            <button type="button" onClick={() => void copyInvitation()}>
              Копировать
            </button>
            <button
              type="button"
              onClick={() =>
                void act(async () => {
                  await request(`${path}/invitations/${token}`, 'DELETE');
                  setToken('');
                  setCopyStatus('');
                })
              }
            >
              Отозвать
            </button>
          </div>
          {copyStatus && <p role="status">{copyStatus}</p>}
        </div>
      )}
      {members && (
        <ul>
          {members.map((member) => (
            <li key={member.id}>
              {member.name}{' '}
              {!member.isOwner && (
                <button
                  type="button"
                  onClick={() =>
                    void act(async () => {
                      await request(`${path}/members/${member.id}`, 'DELETE');
                      setMembers((current) => current?.filter((entry) => entry.id !== member.id));
                    })
                  }
                >
                  Удалить
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
