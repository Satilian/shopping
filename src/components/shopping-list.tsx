import { useState, useSyncExternalStore } from 'react';
import { CategoryList } from './category-list';

interface Item {
  id: string;
  name: string;
  needed: boolean;
}

interface Group {
  id: string;
  name: string;
  items: Item[];
}

export const storageKey = 'shopping-list:v1';
const empty: Group[] = [];
const listeners = new Set<() => void>();
let snapshot = empty;
let storedValue: string | null = null;

function getSnapshot(): Group[] {
  const value = localStorage.getItem(storageKey);
  if (value !== storedValue) {
    snapshot = value ? (JSON.parse(value) as Group[]) : empty;
    storedValue = value;
  }
  return snapshot;
}

function subscribe(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === storageKey || event.key === null) listener();
  };
  listeners.add(listener);
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

function update(change: (groups: Group[]) => Group[]) {
  localStorage.setItem(storageKey, JSON.stringify(change(getSnapshot())));
  listeners.forEach((listener) => listener());
}

function updateGroup(id: string, change: (group: Group) => Group) {
  update((groups) => groups.map((group) => (group.id === id ? change(group) : group)));
}

export function ShoppingList({ shoppingOnly = false }: { shoppingOnly?: boolean }) {
  const groups = useSyncExternalStore(subscribe, getSnapshot, () => empty);
  const [error, setError] = useState('');

  function change(action: () => void): boolean {
    setError('');
    try {
      action();
      return true;
    } catch {
      setError('Не удалось сохранить список на устройстве.');
      return false;
    }
  }

  return (
    <CategoryList
      groups={groups}
      shoppingOnly={shoppingOnly}
      error={error}
      onAddCategory={(name) =>
        change(() => update((current) => [...current, { id: crypto.randomUUID(), name, items: [] }]))
      }
      onRenameCategory={(group, name) => change(() => updateGroup(group.id, (current) => ({ ...current, name })))}
      onAddItem={(group, name) =>
        change(() =>
          updateGroup(group.id, (current) => ({
            ...current,
            items: [...current.items, { id: crypto.randomUUID(), name, needed: false }],
          })),
        )
      }
      onToggleItem={(group, item, needed) =>
        change(() =>
          updateGroup(group.id, (current) => ({
            ...current,
            items: current.items.map((entry) => (entry.id === item.id ? { ...entry, needed } : entry)),
          })),
        )
      }
      onRenameItem={(group, item, name) =>
        change(() =>
          updateGroup(group.id, (current) => ({
            ...current,
            items: current.items.map((entry) => (entry.id === item.id ? { ...entry, name } : entry)),
          })),
        )
      }
      onMoveItem={(group, item, targetGroup) =>
        change(() =>
          update((current) => {
            const source = current.find((entry) => entry.id === group.id);
            const target = current.find((entry) => entry.id === targetGroup.id);
            const moving = source?.items.find((entry) => entry.id === item.id);
            if (!moving || !target) throw new Error('Товар или категория больше недоступны.');
            return current.map((entry) => {
              if (entry === target) return { ...entry, items: [...entry.items, moving] };
              if (entry === source) return { ...entry, items: entry.items.filter((product) => product.id !== item.id) };
              return entry;
            });
          }),
        )
      }
      onRemoveItem={(group, item) =>
        change(() =>
          updateGroup(group.id, (current) => ({
            ...current,
            items: current.items.filter((entry) => entry.id !== item.id),
          })),
        )
      }
      onRemoveCategory={(group) => change(() => update((current) => current.filter((entry) => entry.id !== group.id)))}
    />
  );
}
