import { useRouter } from '@satilian/router';
import { Button } from '@satilian/ui-kit/button';
import { Checkbox } from '@satilian/ui-kit/checkbox';
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';

interface Item {
  id: string;
  name: string;
  needed: boolean;
}

interface Category {
  id: string;
  name: string;
  items: Item[];
}

type Panel =
  | 'menu'
  | 'category-picker'
  | 'category'
  | 'rename-category'
  | 'item'
  | 'item-menu'
  | 'rename-item'
  | 'move-item'
  | 'members';
type Result = void | boolean | Promise<void | boolean>;

const panelTitles: Record<Panel, string> = {
  menu: 'Меню списка',
  'category-picker': 'Выбрать категорию',
  category: 'Добавить категорию',
  'rename-category': 'Изменить категорию',
  item: 'Добавить товар',
  'item-menu': 'Действия с товаром',
  'rename-item': 'Изменить товар',
  'move-item': 'Переместить товар',
  members: 'Участники и приглашения',
};

interface CategoryListProps<T extends Category> {
  groups: T[];
  shoppingOnly: boolean;
  error?: string;
  menuActions?: ReactNode;
  onAddCategory: (name: string) => Result;
  onRenameCategory: (group: T, name: string) => Result;
  onAddItem: (group: T, name: string) => Result;
  onToggleItem: (group: T, item: Item, needed: boolean) => void;
  onRenameItem: (group: T, item: Item, name: string) => Result;
  onMoveItem: (group: T, item: Item, target: T) => Result;
  onRemoveItem: (group: T, item: Item) => Result;
  onRemoveCategory: (group: T) => Result;
  canManageCategory?: (group: T) => boolean;
  renderMembers?: (group: T) => ReactNode;
}

export function CategoryList<T extends Category>({
  groups,
  shoppingOnly,
  error,
  menuActions,
  onAddCategory,
  onRenameCategory,
  onAddItem,
  onToggleItem,
  onRenameItem,
  onMoveItem,
  onRemoveItem,
  onRemoveCategory,
  canManageCategory,
  renderMembers,
}: CategoryListProps<T>) {
  const [selectedOnly, setSelectedOnly] = useState(shoppingOnly);
  const { navigate, params, pathname } = useRouter();
  const categoryId = params.categoryId;
  const [navigationError, setNavigationError] = useState('');
  const [sheet, setSheet] = useState<{ panel: Panel; groupId?: string; itemId?: string }>();
  const [itemActionPending, setItemActionPending] = useState(false);
  const pages = useRef<HTMLDivElement>(null);
  const scrollTimer = useRef<number | undefined>(undefined);
  const activeIndex = Math.max(
    0,
    groups.findIndex((entry) => encodeURIComponent(entry.id) === categoryId),
  );
  const group = groups[activeIndex];
  const activeCategoryId = group && encodeURIComponent(group.id);
  const panel = sheet?.panel;
  const sheetGroup = groups.find((entry) => entry.id === sheet?.groupId);
  const sheetItem = sheetGroup?.items.find((entry) => entry.id === sheet?.itemId);
  const moveTargets = groups.filter((entry) => entry.id !== sheetGroup?.id);
  const openPanel = (panel: Panel) => setSheet({ panel, groupId: group?.id });
  const closePanel = () => setSheet((current) => (current === sheet ? undefined : current));

  useLayoutEffect(() => {
    window.clearTimeout(scrollTimer.current);
    const viewport = pages.current;
    if (viewport) viewport.scrollLeft = activeIndex * viewport.getBoundingClientRect().width;
    return () => window.clearTimeout(scrollTimer.current);
  }, [activeIndex, categoryId, activeCategoryId]);

  useEffect(() => {
    if (!activeCategoryId || categoryId === activeCategoryId || pathname === '/shopping') return;
    void navigate(`/categories/${activeCategoryId}${location.search}${location.hash}`, {
      replace: true,
      scrollToTop: false,
    }).catch(() => setNavigationError('Не удалось открыть категорию.'));
  }, [activeCategoryId, categoryId, navigate, pathname]);

  function selectCategory(id: string) {
    const target = encodeURIComponent(id);
    if (target === categoryId) return;
    setNavigationError('');
    void navigate(`/categories/${target}${location.search}${location.hash}`, { scrollToTop: false }).catch(() => {
      setNavigationError('Не удалось открыть категорию.');
    });
  }

  function finishSwipe(viewport: HTMLDivElement) {
    const index = Math.round(viewport.scrollLeft / viewport.getBoundingClientRect().width);
    const target = groups[index];
    if (target && index !== activeIndex) selectCategory(target.id);
  }

  async function add(name: string) {
    const result = panel === 'category' ? await onAddCategory(name) : sheetGroup && (await onAddItem(sheetGroup, name));
    if (result === false) return;
    setSelectedOnly(false);
    closePanel();
  }

  async function runItemAction(action: () => Result) {
    if (itemActionPending) return;
    setItemActionPending(true);
    try {
      if ((await action()) !== false) closePanel();
    } finally {
      setItemActionPending(false);
    }
  }

  return (
    <main className="shopping-page">
      <header className="shopping-heading">
        <h1>{group?.name ?? 'Список покупок'}</h1>
      </header>
      {error && !panel && <p role="alert">{error}</p>}
      {navigationError && <p role="alert">{navigationError}</p>}
      {!group && <p className="empty">Добавьте первую категорию через меню.</p>}
      <div
        className="category-pages"
        ref={pages}
        role="region"
        aria-label="Категории"
        tabIndex={groups.length > 1 ? 0 : undefined}
        onScrollEnd={(event) => finishSwipe(event.currentTarget)}
        onScroll={(event) => {
          const viewport = event.currentTarget;
          if ('onscrollend' in viewport) return;
          window.clearTimeout(scrollTimer.current);
          scrollTimer.current = window.setTimeout(() => finishSwipe(viewport), 150);
        }}
      >
        {groups.map((entry) => {
          const items = selectedOnly ? entry.items.filter((item) => item.needed) : entry.items;
          return (
            <section className="category-page" key={entry.id} aria-label={entry.name}>
              {items.length === 0 && (
                <p className="empty">{selectedOnly ? 'Пока ничего не отмечено.' : 'В категории пока нет товаров.'}</p>
              )}
              <ul>
                {items.map((item) => (
                  <li key={item.id}>
                    <Checkbox
                      label={item.name}
                      checked={item.needed}
                      onChange={(event) => onToggleItem(entry, item, event.currentTarget.checked)}
                    />
                    <button
                      type="button"
                      className="item-menu-trigger"
                      aria-label={`Действия с товаром «${item.name}»`}
                      aria-haspopup="dialog"
                      onClick={() => setSheet({ panel: 'item-menu', groupId: entry.id, itemId: item.id })}
                    >
                      <span aria-hidden="true">⋮</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      {group && (
        <button
          type="button"
          className="add-item-trigger"
          aria-label="Добавить товар"
          aria-haspopup="dialog"
          onClick={() => openPanel('item')}
        />
      )}
      <nav className="category-tabs" aria-label="Навигация списка">
        <button type="button" aria-pressed={!selectedOnly} onClick={() => setSelectedOnly(false)}>
          Весь список
        </button>
        <button type="button" aria-pressed={selectedOnly} onClick={() => setSelectedOnly(true)}>
          Выбранные
        </button>
        <button
          type="button"
          className="list-menu-trigger"
          aria-label="Меню списка"
          aria-haspopup="dialog"
          onClick={() => openPanel('menu')}
        >
          <span aria-hidden="true">☰</span>
        </button>
      </nav>
      {panel && (
        <BottomSheet
          title={panel === 'item-menu' && sheetItem ? sheetItem.name : panelTitles[panel]}
          onClose={closePanel}
        >
          {error && <p role="alert">{error}</p>}
          {panel === 'menu' && (
            <div className="list-menu">
              {groups.length > 0 && (
                <button type="button" onClick={() => openPanel('category-picker')}>
                  Выбрать категорию
                </button>
              )}
              <button type="button" onClick={() => openPanel('category')}>
                Добавить категорию
              </button>
              {group && (canManageCategory?.(group) ?? true) && (
                <>
                  <button type="button" onClick={() => openPanel('rename-category')}>
                    Изменить
                  </button>
                  {renderMembers && (
                    <button type="button" onClick={() => openPanel('members')}>
                      Участники и приглашения
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={async () => {
                      if (
                        window.confirm(`Удалить категорию «${group.name}» и её товары?`) &&
                        (await onRemoveCategory(group)) !== false
                      )
                        closePanel();
                    }}
                  >
                    Удалить категорию
                  </button>
                </>
              )}
              {menuActions}
            </div>
          )}
          {panel === 'category-picker' && (
            <div className="list-menu">
              {groups.length === 0 && <p className="empty">Нет доступных категорий.</p>}
              {groups.map((entry) => (
                <button
                  type="button"
                  key={entry.id}
                  aria-current={entry.id === group?.id ? 'true' : undefined}
                  onClick={() => {
                    selectCategory(entry.id);
                    closePanel();
                  }}
                >
                  {entry.name}
                </button>
              ))}
            </div>
          )}
          {panel === 'item-menu' && sheetGroup && sheetItem && (
            <div className="list-menu">
              <button
                type="button"
                disabled={itemActionPending}
                onClick={() => void runItemAction(() => onRemoveItem(sheetGroup, sheetItem))}
              >
                Удалить
              </button>
              <button
                type="button"
                disabled={itemActionPending}
                onClick={() => setSheet({ ...sheet, panel: 'rename-item' })}
              >
                Изменить
              </button>
              <button
                type="button"
                disabled={itemActionPending}
                onClick={() => setSheet({ ...sheet, panel: 'move-item' })}
              >
                Переместить
              </button>
            </div>
          )}
          {panel === 'rename-item' && sheetGroup && sheetItem && (
            <NameForm
              key={panel}
              label="Название товара"
              initialName={sheetItem.name}
              submitLabel="Сохранить"
              onSubmit={(name) => runItemAction(() => onRenameItem(sheetGroup, sheetItem, name))}
            />
          )}
          {panel === 'move-item' && sheetGroup && sheetItem && (
            <div className="list-menu">
              {moveTargets.length === 0 && <p className="empty">Добавьте другую категорию, чтобы переместить товар.</p>}
              {moveTargets.map((target) => (
                <button
                  type="button"
                  key={target.id}
                  disabled={itemActionPending}
                  onClick={() => void runItemAction(() => onMoveItem(sheetGroup, sheetItem, target))}
                >
                  {target.name}
                </button>
              ))}
            </div>
          )}
          {panel === 'members' && sheetGroup && renderMembers?.(sheetGroup)}
          {panel === 'rename-category' && sheetGroup && (
            <NameForm
              key={panel}
              label="Название категории"
              initialName={sheetGroup.name}
              submitLabel="Сохранить"
              onSubmit={async (name) => {
                if ((await onRenameCategory(sheetGroup, name)) !== false) closePanel();
              }}
            />
          )}
          {panel !== 'menu' && panel !== 'category' && panel !== 'category-picker' && !sheetGroup && (
            <p>Категория больше недоступна.</p>
          )}
          {sheet?.itemId && sheetGroup && !sheetItem && <p>Товар больше недоступен.</p>}
          {(panel === 'category' || (panel === 'item' && sheetGroup)) && (
            <NameForm
              key={panel}
              label={panel === 'category' ? 'Название категории' : 'Название товара'}
              submitLabel="Добавить"
              onSubmit={add}
            />
          )}
        </BottomSheet>
      )}
    </main>
  );
}

function BottomSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="bottom-sheet"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="bottom-sheet-content">
        <header>
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="sheet-close" aria-label="Закрыть" onClick={onClose}>
            ×
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

function NameForm({
  label,
  initialName,
  submitLabel,
  onSubmit,
}: {
  label: string;
  initialName?: string;
  submitLabel: string;
  onSubmit: (name: string) => Promise<void>;
}) {
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    if (!name || pending) return;
    setPending(true);
    try {
      await onSubmit(name);
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <input
        type="text"
        name="name"
        aria-label={label}
        placeholder={label}
        defaultValue={initialName}
        maxLength={100}
        required
      />
      <Button type="submit" disabled={pending}>
        {submitLabel}
      </Button>
    </form>
  );
}
