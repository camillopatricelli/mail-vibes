import { useQuery } from '@tanstack/react-query'
import { useSwipe } from './useSwipe'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { displayName, fullDate, listDate, shortDateTime } from '../lib/format'
import { href, useLocation } from '../lib/router'
import { timeAgo, useNow } from '../lib/time'
import { accountLabel, useSettings, type AccountSettings } from '../settings/store'
import { useStatus } from '../status/store'
import { create } from 'zustand'
import { AccountBadge, Button, EmptyState, FilterChip, Icon, IconButton, type IconName } from '../ui/components'
import { Dialog, Menu, Spinner } from '../ui/overlay'
import { canDeleteForever, canSend, providerFor } from './api'
import { AttachmentList } from './Attachments'
import { defaultSendAccount, openDraft, openForwardFrom, openNew, openReply } from './compose'
import { PecBox } from './imap/PecBox'
import i18n from '../i18n'
import {
  conversationScope,
  mailActions,
  refreshAccountMail,
  useAllFolders,
  useAllTags,
  useFolders,
  mailAccounts,
  useMergedFolder,
  useThread,
  threadRef,
  useUnreadCounts,
  wholeConversations,
  type ThreadSummary,
} from './data'
import type { ThreadMember } from './types'
import { SearchRefusedError } from './imap/search'
import { TagChip, TagDialog, tagColor } from './Tags'
import { MailTaskDialog } from '../tasks/MailTaskDialog'
import { AddressMenu } from './AddressMenu'
import { MessageBody } from './MessageBody'
import { printConversation } from './print'
import { SnoozeDialog } from './SnoozeDialog'
import { goMail, isMixed, mailHref, parseMailParams, sameView, uiFolder, viewTarget, type MailView, type UiFolder } from './routes'
import { folderKinds, type FolderKind, type ListTarget, type MailMessage, type MailSummary } from './types'
import { NewFolderDialog, NewFolderForm } from './NewFolder'

const folderIcons: Record<FolderKind, IconName> = {
  inbox: 'inbox',
  starred: 'star',
  snoozed: 'snooze',
  sent: 'send',
  drafts: 'drafts',
  scheduled: 'schedule_send',
  archive: 'archive',
  trash: 'delete',
  spam: 'warning',
}

function useAccountMap() {
  const accounts = useSettings((s) => s.accounts)
  return useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts])
}

// ---------- Navigation ----------

const NAV_KEY = 'mail-vibes.nav-collapsed'

/** Which sidebar groups are folded ("tags", "folders", account ids); remembered on this device. */
function useNavCollapsed() {
  const [collapsed, setState] = useState<Set<string>>(() => {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(NAV_KEY) ?? '[]')
      return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
    } catch {
      return new Set()
    }
  })
  const set = (next: Set<string>) => {
    setState(next)
    try {
      localStorage.setItem(NAV_KEY, JSON.stringify([...next]))
    } catch {
      // Not remembered; fine.
    }
  }
  const toggle = (key: string) => {
    const n = new Set(collapsed)
    if (n.has(key)) n.delete(key)
    else n.add(key)
    set(n)
  }
  return { collapsed, set, toggle }
}

/** A foldable sidebar heading ("Tags", "Folders"), optionally with the fold-all button. */
function NavSection({ title, open, onToggle, extra }: { title: string; open: boolean; onToggle: () => void; extra?: ReactNode }) {
  return (
    <div className="mail-nav__section">
      <button type="button" className="mail-nav__section-head" aria-expanded={open} onClick={onToggle}>
        <Icon name={open ? 'keyboard_arrow_down' : 'chevron_right'} size={20} />
        <span className="title-small">{title}</span>
      </button>
      {extra}
    </div>
  )
}

function FolderNav({ view }: { view: MailView }) {
  const { t } = useTranslation()
  const inboxUnread = useUnreadCounts('inbox')
  // Spam too, so wanted mail caught there isn't missed.
  const spamUnread = useUnreadCounts('spam')
  // Gmail labels are shown as tags, so only Outlook accounts list folders here.
  const accountFolders = useAllFolders().filter((x) => x.account.provider !== 'google')
  const tags = useAllTags()
  const { collapsed, set: setCollapsed, toggle } = useNavCollapsed()
  const [newFolderFor, setNewFolderFor] = useState<string>()
  const groups = [...(tags.length ? ['tags'] : []), ...(accountFolders.length ? ['folders', ...accountFolders.map((x) => x.account.id)] : [])]
  const allFolded = groups.length > 0 && groups.every((k) => collapsed.has(k))
  const foldAll = groups.length > 1 && (
    <IconButton
      icon={allFolded ? 'unfold_more' : 'unfold_less'}
      label={allFolded ? t('mail.expandAll') : t('mail.collapseAll')}
      onClick={() => setCollapsed(allFolded ? new Set([...collapsed].filter((k) => !groups.includes(k))) : new Set([...collapsed, ...groups]))}
    />
  )
  const tagsOpen = !collapsed.has('tags')
  const foldersOpen = !collapsed.has('folders')
  return (
    <nav className="mail-nav" aria-label={t('mail.folders')}>
      <button type="button" className="fab" onClick={() => openNew()}>
        <Icon name="edit" />
        <span className="label-large">{t('compose.compose')}</span>
      </button>
      <ul>
        {folderKinds.map((f) => {
          const active = view.kind === 'well' && view.folder === f
          return (
            <li key={f}>
              <a href={mailHref({ kind: 'well', folder: f })} className={['mail-nav__item', active && 'is-active'].filter(Boolean).join(' ')} aria-current={active ? 'page' : undefined}>
                <Icon name={folderIcons[f]} filled={active} />
                <span className="label-large">{t(`mail.folder.${f}`)}</span>
                {(f === 'inbox' ? inboxUnread : f === 'spam' ? spamUnread : 0) > 0 && (
                  <span className="label-medium mail-nav__count">{f === 'inbox' ? inboxUnread : spamUnread}</span>
                )}
              </a>
            </li>
          )
        })}
      </ul>
      {tags.length > 0 && (
        <>
          <NavSection title={t('tags.heading')} open={tagsOpen} onToggle={() => toggle('tags')} extra={foldAll} />
          {tagsOpen && <ul>
            {tags.map((tag) => {
              const v: MailView = { kind: 'tag', name: tag.name }
              const active = sameView(v, view)
              return (
                <li key={tag.name}>
                  <a href={mailHref(v)} className={['mail-nav__item', 'mail-nav__item--folder', active && 'is-active'].filter(Boolean).join(' ')} aria-current={active ? 'page' : undefined} title={tag.name}>
                    <span className="mail-nav__tag-icon" style={{ color: tagColor(tag.name, tags) }}>
                      <Icon name="label" size={20} filled />
                    </span>
                    <span className="label-large mail-nav__folder-name">{tag.name}</span>
                  </a>
                </li>
              )
            })}
          </ul>}
        </>
      )}
      {accountFolders.length > 0 && (
        <NavSection title={t('mail.myFolders')} open={foldersOpen} onToggle={() => toggle('folders')} extra={!tags.length && foldAll} />
      )}
      {newFolderFor && <NewFolderDialog accountId={newFolderFor} onClose={() => setNewFolderFor(undefined)} />}
      {foldersOpen && accountFolders.map(({ account, folders, error, isPending }) => {
        const open = !collapsed.has(account.id)
        return (
          <div key={account.id} className="mail-nav__account">
            <div className="mail-nav__account-row">
              <button
                type="button"
                className="mail-nav__account-head"
                aria-expanded={open}
                title={open ? t('mail.hideFolders', { account: account.email }) : t('mail.showFolders', { account: account.email })}
                onClick={() => toggle(account.id)}
              >
                <Icon name={open ? 'keyboard_arrow_down' : 'chevron_right'} size={20} />
                <span className="chip__dot" style={{ background: account.color }} />
                <span className="label-large mail-nav__account-name">{accountLabel(account)}</span>
              </button>
              <IconButton icon="create_new_folder" label={t('mail.newFolderIn', { account: accountLabel(account) })} onClick={() => setNewFolderFor(account.id)} />
            </div>
            {open &&
              (isPending ? (
                <Spinner size={18} label={t('mail.loading')} />
              ) : error ? (
                <p className="body-small field-error mail-nav__note">{t('mail.foldersFailed', { reason: error.message })}</p>
              ) : !folders?.length ? (
                <p className="body-small muted mail-nav__note">{t('mail.folderEmptyList')}</p>
              ) : (
                <ul>
                  {folders.map((f) => {
                    const v: MailView = { kind: 'custom', accountId: account.id, folderId: f.id }
                    const active = sameView(v, view)
                    return (
                      <li key={f.id}>
                        <a
                          href={mailHref(v)}
                          className={['mail-nav__item', 'mail-nav__item--folder', active && 'is-active'].filter(Boolean).join(' ')}
                          style={{ paddingLeft: 16 + f.depth * 16 }}
                          aria-current={active ? 'page' : undefined}
                          title={f.name}
                        >
                          <Icon name="folder" size={20} filled={active} />
                          <span className="label-large mail-nav__folder-name">{f.name}</span>
                          {f.unread > 0 && <span className="label-medium mail-nav__count">{f.unread}</span>}
                        </a>
                      </li>
                    )
                  })}
                </ul>
              ))}
          </div>
        )
      })}
    </nav>
  )
}

/** Folder selector for phones (the navigation column is hidden there). */
function FolderPicker({ view }: { view: MailView }) {
  const { t } = useTranslation()
  const accountFolders = useAllFolders().filter((x) => x.account.provider !== 'google')
  const tags = useAllTags()
  const value = view.kind === 'well' ? `w:${view.folder}` : view.kind === 'tag' ? `g:${view.name}` : view.kind === 'search' ? '' : `c:${view.accountId}\n${view.folderId}`
  return (
    <select
      className="select folder-picker compact-only"
      value={value}
      onChange={(e) => {
        const v = e.target.value
        if (v.startsWith('w:')) goMail({ kind: 'well', folder: v.slice(2) as FolderKind })
        else if (v.startsWith('g:')) goMail({ kind: 'tag', name: v.slice(2) })
        else {
          const [accountId, folderId] = v.slice(2).split('\n')
          goMail({ kind: 'custom', accountId, folderId })
        }
      }}
      aria-label={t('mail.folders')}
    >
      {folderKinds.map((f) => (
        <option key={f} value={`w:${f}`}>
          {t(`mail.folder.${f}`)}
        </option>
      ))}
      {tags.length > 0 && (
        <optgroup label={t('tags.heading')}>
          {tags.map((tag) => (
            <option key={tag.name} value={`g:${tag.name}`}>
              {tag.name}
            </option>
          ))}
        </optgroup>
      )}
      {accountFolders.map(({ account, folders }) =>
        folders?.length ? (
          <optgroup key={account.id} label={accountLabel(account)}>
            {folders.map((f) => (
              <option key={f.id} value={`c:${account.id}\n${f.id}`}>
                {' '.repeat(f.depth * 3)}
                {f.name}
                {f.unread ? ` (${f.unread})` : ''}
              </option>
            ))}
          </optgroup>
        ) : null,
      )}
    </select>
  )
}

function itemsOf(threads: ThreadSummary[]) {
  return threads.flatMap((th) => th.messages.map((m) => ({ accountId: m.accountId, id: m.id })))
}

/**
 * All messages of these conversations for an action (see wholeConversations); in the Bin and Spam,
 * and for rows that are single messages (conversations turned off), only those listed.
 */
async function conversationItems(folder: UiFolder, threads: ThreadSummary[], scope: (m: ThreadMember) => boolean) {
  const own = folder === 'trash' || folder === 'spam' ? threads : threads.filter((th) => th.messageId)
  const whole = threads.filter((th) => !own.includes(th))
  return [...own.flatMap((th) => th.messages), ...(whole.length ? await wholeConversations(whole, scope) : [])]
}

function SyncStatus({ accounts }: { accounts: AccountSettings[] }) {
  const { t } = useTranslation()
  const status = useStatus((s) => s.accounts)
  const now = useNow()
  if (!accounts.length) return null
  const times = accounts.map((a) => status[a.id]?.lastSuccessAt ?? 0)
  const oldest = Math.min(...times)
  const anyError = accounts.some((a) => status[a.id]?.error)
  return (
    <span
      className={['body-small', anyError ? 'sync-status--error' : 'muted'].join(' ')}
      title={accounts.map((a) => `${a.email}: ${status[a.id]?.lastSuccessAt ? timeAgo(status[a.id]!.lastSuccessAt!, now) : t('accounts.neverUpdated')}`).join('\n')}
    >
      {anyError ? t('mail.someAccountsFailing') : oldest ? t('accounts.lastUpdated', { ago: timeAgo(oldest, now) }) : t('accounts.neverUpdated')}
    </span>
  )
}

// ---------- List ----------

/** Dialogs a list row can open (they live in the list, not in each row). */
interface RowDialogs {
  onMove: (th: ThreadSummary) => void
  onTags: (th: ThreadSummary) => void
  onTask: (th: ThreadSummary) => void
  onSnooze: (th: ThreadSummary) => void
  onReschedule: (th: ThreadSummary) => void
}

/** Where conversations can be snoozed from (they go back to the Inbox later). */
const canSnooze = (f: UiFolder) => !['sent', 'drafts', 'scheduled', 'trash', 'spam'].includes(f)

/** Opens a scheduled message for editing (it becomes a draft again until sent or rescheduled). */
async function editScheduled(th: ThreadSummary) {
  const m = th.messages[th.messages.length - 1]
  try {
    const id = await providerFor(m.accountId).unschedule(m.accountId, m.id)
    refreshAccountMail(m.accountId)
    useStatus.getState().toast({ tone: 'info', message: i18n.t('mail.editScheduled') })
    void openDraft(m.accountId, id)
  } catch (e) {
    useStatus.getState().toast({ tone: 'error', message: i18n.t('mail.actionFailed', { reason: (e as Error).message }) })
  }
}

/** Phone-sized layout (bottom navigation), where rows are tapped rather than hovered. */
const isCompact = () => window.matchMedia('(max-width: 839px)').matches

function ThreadRow({
  th,
  view,
  account,
  selected,
  selecting,
  onSelect,
  dialogs,
}: {
  th: ThreadSummary
  view: MailView
  account?: AccountSettings
  selected: boolean
  /** Some rows are selected: on phones a tap then selects instead of opening */
  selecting: boolean
  onSelect: (v: boolean) => void
  dialogs: RowDialogs
}) {
  const { t } = useTranslation()
  const folder = uiFolder(view)
  // Phones: swipe left to delete, right to archive, in the Inbox and the account's own folders.
  const swipeFrom: ListTarget | undefined =
    view.kind === 'custom' ? { folderId: view.folderId } : view.kind === 'well' && view.folder === 'inbox' ? 'inbox' : undefined
  const swipe = useSwipe({
    onLeft: swipeFrom && (() => void mailActions.moveWithUndo(itemsOf([th]), 'trash', swipeFrom, 1)),
    onRight: swipeFrom && (() => void mailActions.moveWithUndo(itemsOf([th]), 'archive', swipeFrom, 1)),
    onLongPress: () => onSelect(!selected),
  })
  const items = itemsOf([th])
  const allTags = useAllTags()
  const rowTags = th.tags.filter((n) => view.kind !== 'tag' || n.toLowerCase() !== view.name.toLowerCase())
  const open = () => {
    if (selecting && isCompact()) return onSelect(!selected)
    if (folder === 'scheduled') void editScheduled(th)
    else if (folder === 'drafts' && th.hasDraft && th.messages.length === 1) void openDraft(th.accountId, th.messages[0].id)
    else goMail(view, threadRef(th))
  }
  const senders =
    folder === 'sent' || folder === 'drafts' || folder === 'scheduled'
      ? th.messages[th.messages.length - 1].to.map(displayName).join(', ')
      : th.participants.map(displayName).join(', ')
  const initial = (senders || '?').replace(/^[^\p{L}\p{N}]+/u, '').charAt(0).toUpperCase() || '?'
  return (
    <li className="thread-swipe">
      {swipe.dx !== 0 && (
        <div className={['thread-swipe__under', swipe.dx < 0 ? 'is-delete' : 'is-archive'].join(' ')} aria-hidden>
          <Icon name={swipe.dx < 0 ? 'delete' : 'archive'} />
        </div>
      )}
      <div
        className={['thread-row', th.unread && 'is-unread', selected && 'is-selected', swipe.dx !== 0 && 'is-swiping'].filter(Boolean).join(' ')}
        style={{
          borderLeftColor: account?.color,
          transform: swipe.dx ? `translateX(${swipe.dx}px)` : undefined,
          transition: swipe.settling ? 'transform 180ms ease-out' : undefined,
        }}
        {...swipe.handlers}
      >
      <input type="checkbox" className="thread-row__check" checked={selected} onChange={(e) => onSelect(e.target.checked)} aria-label={t('mail.select', { subject: th.subject })} />
      <button
        type="button"
        className="thread-row__avatar"
        style={{ background: selected ? undefined : account?.color }}
        aria-pressed={selected}
        aria-label={t('mail.select', { subject: th.subject })}
        onClick={() => onSelect(!selected)}
      >
        {selected ? <Icon name="check" size={20} /> : <span aria-hidden>{initial}</span>}
      </button>
      <IconButton
        icon="star"
        className="thread-row__star"
        selected={th.flagged}
        label={th.flagged ? t('mail.unstar') : t('mail.star')}
        onClick={() => void mailActions.setFlagged(th.flagged ? items.filter((_, i) => th.messages[i].isFlagged) : [items[items.length - 1]], !th.flagged)}
      />
      <button type="button" className="thread-row__main" onClick={open}>
        <span className="thread-row__from">
          {account && <AccountBadge color={account.color} label={accountLabel(account)} size={18} />}
          <span className="thread-row__senders">{senders || t('mail.noRecipients')}</span>
          {th.messages.length > 1 && <span className="thread-row__count body-small muted">{th.messages.length}</span>}
          {th.hasDraft && folder !== 'drafts' && folder !== 'scheduled' && <span className="draft-label body-small">{t('mail.draft')}</span>}
        </span>
        <span className="thread-row__text">
          {rowTags.slice(0, 3).map((n) => (
            <TagChip key={n} name={n} tags={allTags} />
          ))}
          {rowTags.length > 3 && <span className="body-small muted">+{rowTags.length - 3} </span>}
          <span className="thread-row__subject">{th.subject || t('mail.noSubject')}</span>
          <span className="thread-row__snippet muted"> – {th.snippet}</span>
        </span>
        <span className="thread-row__meta">
          {th.hasAttachments && <Icon name="attach_file" size={18} label={t('mail.hasAttachments')} />}
          {folder === 'scheduled' && th.messages.some((m) => m.scheduledAt) ? (
            <span className="thread-row__date body-small snooze-until">
              <Icon name="schedule_send" size={16} />
              {shortDateTime(Math.min(...th.messages.flatMap((m) => m.scheduledAt ?? [])))}
            </span>
          ) : folder === 'snoozed' && th.snoozedUntil ? (
            <span className="thread-row__date body-small snooze-until" title={t('snooze.until', { time: fullDate(th.snoozedUntil) })}>
              <Icon name="snooze" size={16} />
              {shortDateTime(th.snoozedUntil)}
            </span>
          ) : (
            <span className="thread-row__date body-small">{listDate(th.date)}</span>
          )}
        </span>
      </button>
      <span className="thread-row__actions">
        {(folder === 'inbox' || folder === 'custom' || isMixed(folder)) && (
          <IconButton icon="archive" label={t('mail.archive')} onClick={() => void mailActions.archive(items, 1, isMixed(folder))} />
        )}
        {folder === 'scheduled' && (
          <>
            <IconButton icon="schedule" label={t('mail.changeTime')} onClick={() => dialogs.onReschedule(th)} />
            <IconButton icon="cancel_schedule_send" label={t('mail.unschedule')} onClick={() => void mailActions.unschedule(items, 1)} />
          </>
        )}
        {folder === 'snoozed' && <IconButton icon="alarm_off" label={t('mail.unsnooze')} onClick={() => void mailActions.unsnooze(items, 1)} />}
        {canSnooze(folder) && <IconButton icon="snooze" label={folder === 'snoozed' ? t('mail.resnooze') : t('mail.snooze')} onClick={() => dialogs.onSnooze(th)} />}
        {folder !== 'trash' ? (
          <IconButton icon="delete" label={t('mail.delete')} onClick={() => void mailActions.trash(items, 1)} />
        ) : (
          <IconButton icon="inbox" label={t('mail.restore')} onClick={() => void mailActions.moveToInbox(items, 1)} />
        )}
        <IconButton
          icon={th.unread ? 'mark_email_read' : 'mark_email_unread'}
          label={th.unread ? t('mail.markRead') : t('mail.markUnread')}
          onClick={() =>
            void (th.unread
              ? conversationItems(folder, [th], conversationScope.all).then((ms) => mailActions.setRead(ms, true))
              : mailActions.setRead([items[items.length - 1]], false))
          }
        />
        {folder !== 'drafts' && folder !== 'scheduled' && <IconButton icon="drive_file_move" label={t('mail.moveTo')} onClick={() => dialogs.onMove(th)} />}
        <IconButton icon="label" label={t('tags.action')} onClick={() => dialogs.onTags(th)} />
        {folder !== 'scheduled' && th.messages.some((m) => !m.isDraft) && <IconButton icon="add_task" label={t('tasks.addFromMail')} onClick={() => dialogs.onTask(th)} />}
      </span>
      </div>
    </li>
  )
}

/** Move to Inbox, Archive or one of the account's own folders. */
function MoveDialog({
  open,
  onClose,
  accountIds,
  onPick,
}: {
  open: boolean
  onClose: () => void
  accountIds: string[]
  onPick: (dest: ListTarget, name: string) => void
}) {
  const { t } = useTranslation()
  const single = accountIds.length === 1 ? accountIds[0] : undefined
  const folders = useFolders(open ? single : undefined)
  const standard: FolderKind[] = ['inbox', 'archive']
  const [creating, setCreating] = useState(false)
  useEffect(() => {
    if (!open) setCreating(false)
  }, [open])
  return (
    <Dialog open={open} onClose={onClose} title={t('mail.moveTo')}>
      {!single ? (
        <p className="body-medium">{t('mail.moveOneAccount')}</p>
      ) : (
        <ul className="folder-list">
          {standard.map((f) => (
            <li key={f}>
              <button type="button" onClick={() => onPick(f, t(`mail.folder.${f}`))}>
                <Icon name={folderIcons[f]} size={20} />
                <span className="body-large">{t(`mail.folder.${f}`)}</span>
              </button>
            </li>
          ))}
          {folders.isPending ? (
            <li className="folder-list__note">
              <Spinner size={20} label={t('mail.loading')} />
            </li>
          ) : folders.error ? (
            <li className="folder-list__note field-error" role="alert">
              {t('mail.foldersFailed', { reason: (folders.error as Error).message })}
            </li>
          ) : (
            folders.data!.map((f) => (
              <li key={f.id}>
                <button type="button" style={{ paddingLeft: 24 + f.depth * 20 }} onClick={() => onPick({ folderId: f.id }, f.name)}>
                  <Icon name="folder" size={20} />
                  <span className="body-large">{f.name}</span>
                </button>
              </li>
            ))
          )}
          <li>
            {creating ? (
              <NewFolderForm accountId={single} onCreated={(id, name) => onPick({ folderId: id }, name)} onCancel={() => setCreating(false)} submitLabel={t('mail.newFolderAndMove')} />
            ) : (
              <button type="button" onClick={() => setCreating(true)}>
                <Icon name="create_new_folder" size={20} />
                <span className="body-large">{t('mail.newFolder')}</span>
              </button>
            )}
          </li>
        </ul>
      )}
    </Dialog>
  )
}

function CustomFolderTitle({ view }: { view: Extract<MailView, { kind: 'custom' }> }) {
  const { t } = useTranslation()
  const folders = useFolders(view.accountId)
  const account = useSettings((s) => s.accounts.find((a) => a.id === view.accountId))
  const name = folders.data?.find((f) => f.id === view.folderId)?.name ?? '…'
  return (
    <h1 className="title-large custom-folder-title">
      <Icon name="folder" />
      {account ? t('mail.inFolder', { folder: name, account: accountLabel(account) }) : name}
    </h1>
  )
}

function TagTitle({ name }: { name: string }) {
  const tags = useAllTags()
  return (
    <h1 className="title-large custom-folder-title">
      <span className="mail-nav__tag-icon" style={{ color: tagColor(name, tags) }}>
        <Icon name="label" filled />
      </span>
      {name}
    </h1>
  )
}

/** The "Unread" chip: stays on across folders until turned off (memory only). */
const useUnreadOnly = create<{ on: boolean; toggle: () => void }>()((set, get) => ({ on: false, toggle: () => set({ on: !get().on }) }))

function MailList({ view }: { view: MailView }) {
  const { t } = useTranslation()
  const folder = uiFolder(view)
  const unreadOnly = useUnreadOnly()
  // Drafts and scheduled messages have no read state worth filtering on.
  const canFilterUnread = folder !== 'drafts' && folder !== 'scheduled'
  const unread = unreadOnly.on && canFilterUnread
  // The "PEC" chip appears when the shown accounts mix PEC and ordinary mailboxes (not in one account's own folder).
  const hidePec = useSettings((s) => s.hidePec)
  const mailThreads = useSettings((s) => s.mailThreads)
  const shownAccounts = mailAccounts(useSettings((s) => s.accounts))
  const hasPecChoice = view.kind !== 'custom' && shownAccounts.some((a) => a.imap?.pec) && shownAccounts.some((a) => !a.imap?.pec)
  const { accounts, threads, hasMore, isLoading, isFetching, errors, loadMore, refresh } = useMergedFolder(
    viewTarget(view),
    view.kind === 'custom' ? view.accountId : undefined,
    unread,
    hidePec && hasPecChoice,
  )
  const accountMap = useAccountMap()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [moving, setMoving] = useState(false)
  const [tagging, setTagging] = useState<MailSummary[] | null>(null)
  const [rowMove, setRowMove] = useState<ThreadSummary | null>(null)
  const [taskFrom, setTaskFrom] = useState<MailSummary | null>(null)
  const [snoozing, setSnoozing] = useState<ThreadSummary[] | null>(null)
  const [rescheduling, setRescheduling] = useState<ThreadSummary[] | null>(null)
  const dialogs: RowDialogs = {
    onReschedule: (th) => setRescheduling([th]),
    onSnooze: (th) => setSnoozing([th]),
    onMove: setRowMove,
    onTags: (th) => void conversationItems(folder, [th], conversationScope.all).then(setTagging),
    onTask: (th) => setTaskFrom([...th.messages].reverse().find((m) => !m.isDraft) ?? null),
  }
  const viewKey = mailHref(view)
  useEffect(() => setSelected(new Set()), [viewKey])

  const sel = threads.filter((th) => selected.has(th.key))
  const selItems = itemsOf(sel)
  const deletable = selItems.filter((i) => canDeleteForever(i.accountId))
  const clear = () => setSelected(new Set())
  const allSelected = threads.length > 0 && sel.length === threads.length

  if (!accounts.length) {
    const any = useSettings.getState().accounts.length > 0
    return <EmptyState icon="inbox" title={any ? t('mail.allHidden') : t('accounts.none')} body={!any && <a href={href('settings')}>{t('accounts.addFirst')}</a>} />
  }

  return (
    <div className="mail-list">
      {view.kind === 'well' && <h1 className="visually-hidden">{t(`mail.folder.${view.folder}`)}</h1>}
      {view.kind === 'custom' && <CustomFolderTitle view={view} />}
      {view.kind === 'tag' && <TagTitle name={view.name} />}
      {view.kind === 'search' && (
        <h1 className="title-large custom-folder-title">
          <Icon name="search" />
          {t('search.mailResults', { q: view.q })}
        </h1>
      )}
      <div className="list-toolbar">
        <input
          type="checkbox"
          checked={allSelected}
          ref={(el) => {
            if (el) el.indeterminate = sel.length > 0 && !allSelected
          }}
          onChange={(e) => setSelected(e.target.checked ? new Set(threads.map((th) => th.key)) : new Set())}
          aria-label={t('mail.selectAll')}
        />
        {sel.length === 0 ? (
          <>
            <IconButton icon="refresh" label={t('mail.refresh')} onClick={refresh} disabled={isFetching} />
            {canFilterUnread && (
              <FilterChip selected={unreadOnly.on} onToggle={unreadOnly.toggle}>
                {t('mail.unreadOnly')}
              </FilterChip>
            )}
            {hasPecChoice && (
              <FilterChip selected={!hidePec} onToggle={() => useSettings.getState().update({ hidePec: !hidePec })}>
                {t('mail.pecChip')}
              </FilterChip>
            )}
            <FilterChip selected={mailThreads} onToggle={() => useSettings.getState().update({ mailThreads: !mailThreads })}>
              {t('mail.threadsChip')}
            </FilterChip>
            {isFetching && <Spinner size={18} label={t('mail.loading')} />}
            <span className="spacer" />
            <SyncStatus accounts={accounts} />
          </>
        ) : (
          <>
            {(folder === 'inbox' || folder === 'custom' || isMixed(folder)) && (
              <IconButton icon="archive" label={t('mail.archive')} onClick={() => void mailActions.archive(selItems, sel.length, isMixed(folder)).then(clear)} />
            )}
            {folder === 'trash' ? (
              <>
                <IconButton icon="inbox" label={t('mail.restore')} onClick={() => void mailActions.moveToInbox(selItems, sel.length).then(clear)} />
                {deletable.length > 0 && (
                  <IconButton
                    icon="delete"
                    label={t('mail.deleteForever')}
                    onClick={() => {
                      if (confirm(t('mail.confirmDeleteForever', { count: sel.length }))) void mailActions.deleteForever(deletable, sel.length).then(clear)
                    }}
                  />
                )}
              </>
            ) : (
              <IconButton icon="delete" label={t('mail.delete')} onClick={() => void mailActions.trash(selItems, sel.length).then(clear)} />
            )}
            {folder === 'spam' && <IconButton icon="inbox" label={t('mail.notSpam')} onClick={() => void mailActions.moveToInbox(selItems, sel.length).then(clear)} />}
            {folder === 'snoozed' && <IconButton icon="alarm_off" label={t('mail.unsnooze')} onClick={() => void mailActions.unsnooze(selItems, sel.length).then(clear)} />}
            {folder === 'scheduled' && (
              <>
                <IconButton icon="schedule" label={t('mail.changeTime')} onClick={() => setRescheduling(sel)} />
                <IconButton icon="cancel_schedule_send" label={t('mail.unschedule')} onClick={() => void mailActions.unschedule(selItems, sel.length).then(clear)} />
              </>
            )}
            {canSnooze(folder) && <IconButton icon="snooze" label={folder === 'snoozed' ? t('mail.resnooze') : t('mail.snooze')} onClick={() => setSnoozing(sel)} />}
            <IconButton
              icon="mark_email_read"
              label={t('mail.markRead')}
              onClick={() => void conversationItems(folder, sel, conversationScope.all).then((ms) => mailActions.setRead(ms, true)).then(clear)}
            />
            <IconButton icon="mark_email_unread" label={t('mail.markUnread')} onClick={() => void mailActions.setRead(selItems, false).then(clear)} />
            <IconButton icon="drive_file_move" label={t('mail.moveTo')} onClick={() => setMoving(true)} />
            <IconButton icon="label" label={t('tags.action')} onClick={() => void conversationItems(folder, sel, conversationScope.all).then(setTagging)} />
            <span className="body-medium list-toolbar__count">{t('mail.selected', { count: sel.length })}</span>
          </>
        )}
      </div>

      {errors.map(({ account, error, refetch }) =>
        error instanceof SearchRefusedError ? (
          <div key={account.id} className="banner banner--info list-error" role="status">
            <Icon name="info" />
            <div className="banner__text">
              <p className="body-medium">{t('mail.searchRefused', { account: account.email })}</p>
            </div>
          </div>
        ) : (
        <div key={account.id} className="banner banner--error list-error" role="alert">
          <Icon name="error" />
          <div className="banner__text">
            <p className="body-medium">{t('mail.loadFailed', { account: account.email, reason: error.message })}</p>
          </div>
          <Button variant="text" onClick={() => void refetch()}>
            {t('banner.retry')}
          </Button>
        </div>
        ),
      )}

      {isLoading && !threads.length ? (
        <div className="list-loading">
          <Spinner label={t('mail.loading')} />
        </div>
      ) : !threads.length && errors.every((e) => e.error instanceof SearchRefusedError) ? (
        <EmptyState icon={view.kind === 'well' ? folderIcons[view.folder] : view.kind === 'tag' ? 'label' : view.kind === 'search' ? 'search' : 'folder'} title={unread ? t('mail.noUnreadHere') : view.kind === 'search' ? t('search.noMail') : t('mail.empty')} />
      ) : (
        <ul className="thread-list">
          {threads.map((th) => (
            <ThreadRow
              key={th.key}
              th={th}
              view={view}
              account={accountMap.get(th.accountId)}
              selected={selected.has(th.key)}
              selecting={selected.size > 0}
              dialogs={dialogs}
              onSelect={(v) =>
                setSelected((s) => {
                  const n = new Set(s)
                  if (v) n.add(th.key)
                  else n.delete(th.key)
                  return n
                })
              }
            />
          ))}
        </ul>
      )}
      {hasMore && threads.length > 0 && (
        <div className="load-more">
          <Button variant="text" onClick={loadMore} disabled={isFetching}>
            {t('mail.loadMore')}
          </Button>
        </div>
      )}
      <MoveDialog
        open={moving}
        onClose={() => setMoving(false)}
        accountIds={[...new Set(sel.map((s) => s.accountId))]}
        onPick={(dest, name) => {
          setMoving(false)
          void conversationItems(folder, sel, conversationScope.move(dest))
            .then((ms) => mailActions.moveTo(ms, dest, name))
            .then(clear)
        }}
      />
      <SnoozeDialog
        mode="send"
        open={!!rescheduling}
        onClose={() => setRescheduling(null)}
        onPick={(at) => {
          const ths = rescheduling ?? []
          setRescheduling(null)
          void mailActions.reschedule(itemsOf(ths), at).then(() => ths.length > 1 && clear())
        }}
      />
      <SnoozeDialog
        open={!!snoozing}
        onClose={() => setSnoozing(null)}
        onPick={(until) => {
          const ths = snoozing ?? []
          setSnoozing(null)
          void mailActions.snooze(itemsOf(ths), until, ths.length).then(() => ths.length > 1 && clear())
        }}
      />
      <MoveDialog
        open={!!rowMove}
        onClose={() => setRowMove(null)}
        accountIds={rowMove ? [rowMove.accountId] : []}
        onPick={(dest, name) => {
          const th = rowMove
          setRowMove(null)
          if (th) void conversationItems(folder, [th], conversationScope.move(dest)).then((ms) => mailActions.moveTo(ms, dest, name))
        }}
      />
      {taskFrom && <MailTaskDialog message={taskFrom} onClose={() => setTaskFrom(null)} />}
      {tagging && (
        <TagDialog
          messages={tagging}
          onClose={() => {
            setTagging(null)
            clear()
          }}
        />
      )}
    </div>
  )
}

// ---------- Conversation ----------

function MessageCard({ m, expanded, onToggle, account, onAddTask }: { m: MailMessage; expanded: boolean; onToggle: () => void; account?: AccountSettings; onAddTask: (m: MailMessage) => void }) {
  const { t } = useTranslation()
  const attachments = useQuery({
    queryKey: ['mail', 'attachments', m.accountId, m.id],
    enabled: expanded && m.hasAttachments,
    staleTime: Infinity,
    queryFn: () => providerFor(m.accountId).attachments(m.accountId, m.id),
  })
  const recipients = [...m.to, ...m.cc]
  if (!expanded)
    return (
      <li className={['message', 'is-collapsed', !m.isRead && 'is-unread'].filter(Boolean).join(' ')}>
        <button type="button" className="message__collapsed" onClick={onToggle}>
          <AccountBadge color={account?.color ?? '#888'} label={displayName(m.from)} size={32} />
          <span className="message__from-name title-small">{displayName(m.from)}</span>
          {m.isDraft && <span className="draft-label body-small">{t('mail.draft')}</span>}
          <span className="message__snippet body-medium muted">{m.snippet}</span>
          <span className="body-small muted">{listDate(m.date)}</span>
        </button>
      </li>
    )
  return (
    <li className={['message', !m.isRead && 'is-unread'].filter(Boolean).join(' ')}>
      <header className="message__head">
        <AccountBadge color={account?.color ?? '#888'} label={displayName(m.from)} size={40} />
        {/* Clicking the header collapses the message; the addresses open their own menu. */}
        <div className="message__who" onClick={(e) => e.currentTarget.contains(e.target as Node) && onToggle()}>
          <AddressMenu address={m.from} className="title-small" ruleAccountId={m.accountId}>
            {displayName(m.from)}
          </AddressMenu>
          <span className="body-small muted">&lt;{m.from.email}&gt;</span>
          <span className="body-small muted message__to">
            {t('mail.toPrefix')}{' '}
            {recipients.length
              ? recipients.map((a, i) => (
                  <span key={a.email + i}>
                    <AddressMenu address={a}>{displayName(a)}</AddressMenu>
                    {i < recipients.length - 1 && ', '}
                  </span>
                ))
              : '—'}
          </span>
        </div>
        <span className="body-small muted message__date" title={fullDate(m.date)}>
          {listDate(m.date)}
        </span>
        {m.isDraft ? (
          <Button variant="tonal" icon="edit" onClick={() => void openDraft(m.accountId, m.id)}>
            {t('mail.editDraft')}
          </Button>
        ) : (
          <>
            <IconButton icon="star" selected={m.isFlagged} label={m.isFlagged ? t('mail.unstar') : t('mail.star')} onClick={() => void mailActions.setFlagged([m], !m.isFlagged)} />
            {canSend(m.accountId) && <IconButton icon="reply" label={t('mail.reply')} onClick={() => void openReply(m, 'reply')} />}
            <Menu
              label={t('mail.more')}
              trigger={(p) => <IconButton icon="more_vert" label={t('mail.more')} {...p} />}
              items={[
                ...(canSend(m.accountId)
                  ? [
                      { label: t('mail.replyAll'), icon: 'reply_all' as const, onSelect: () => void openReply(m, 'replyAll') },
                      { label: t('mail.forward'), icon: 'forward' as const, onSelect: () => void openReply(m, 'forward') },
                    ]
                  : defaultSendAccount()
                  ? [{ label: t('mail.forward'), icon: 'forward' as const, onSelect: () => void openForwardFrom(m) }]
                  : []),
                m.isRead
                  ? { label: t('mail.markUnread'), icon: 'mark_email_unread', onSelect: () => void mailActions.setRead([m], false) }
                  : { label: t('mail.markRead'), icon: 'mark_email_read', onSelect: () => void mailActions.setRead([m], true) },
                { label: t('tasks.addFromMail'), icon: 'add_task', onSelect: () => onAddTask(m) },
              ]}
            />
          </>
        )}
      </header>
      {m.pec && <PecBox pec={m.pec} />}
      <MessageBody message={m} />
      {m.hasAttachments &&
        (attachments.isPending ? (
          <Spinner size={20} label={t('mail.loading')} />
        ) : attachments.error ? (
          <p className="field-error body-small" role="alert">
            {t('mail.attachmentsFailed', { reason: (attachments.error as Error).message })}
          </p>
        ) : (
          <AttachmentList accountId={m.accountId} messageId={m.id} attachments={attachments.data ?? []} />
        ))}
    </li>
  )
}

/** A conversation, or only one of its messages (`messageId`, when conversations are turned off). */
function ThreadView({ view, accountId, threadId, messageId }: { view: MailView; accountId: string; threadId: string; messageId?: string }) {
  const { t } = useTranslation()
  const q = useThread(accountId, threadId)
  const account = useSettings((s) => s.accounts.find((a) => a.id === accountId))
  const markReadPref = useSettings((s) => s.markRead)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [moving, setMoving] = useState(false)
  const [snoozingThread, setSnoozingThread] = useState(false)
  const [taskFrom, setTaskFrom] = useState<MailMessage | null>(null)
  const [tagging, setTagging] = useState(false)
  const allTags = useAllTags()
  const folder: UiFolder = uiFolder(view)
  const back = () => goMail(view)
  // Messages that were unread when the conversation opened stay expanded after being marked read.
  const initiallyUnread = useRef<Set<string> | null>(null)
  const data = q.data && messageId ? q.data.filter((m) => m.id === messageId) : q.data
  if (data && !initiallyUnread.current) initiallyUnread.current = new Set(data.filter((m) => !m.isRead).map((m) => m.id))

  const all = data ?? []
  const viewingTrash = folder === 'trash' || folder === 'spam'
  const messages = viewingTrash ? all : all.filter((m) => m.folderKind !== 'trash' && m.folderKind !== 'spam')
  const latest = [...messages].reverse().find((m) => !m.isDraft) ?? messages[messages.length - 1]
  const unread = messages.filter((m) => !m.isRead)

  // Automatic "mark as read" only if the user chose it in Settings, and only once per opening,
  // so a deliberate "Mark as unread" is never undone.
  const autoDone = useRef(false)
  const loaded = !!q.data
  useEffect(() => {
    if (!loaded || markReadPref === 'never' || autoDone.current) return
    const run = () => {
      autoDone.current = true
      const ids = initiallyUnread.current
      const targets = all.filter((m) => ids?.has(m.id) && !m.isRead)
      if (targets.length) void mailActions.setRead(targets, true)
    }
    if (markReadPref === 'open') {
      run()
      return
    }
    const h = setTimeout(run, 5000)
    return () => clearTimeout(h)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, markReadPref])

  if (q.isPending)
    return (
      <div className="list-loading">
        <Spinner label={t('mail.loading')} />
      </div>
    )
  if (q.error)
    return (
      <div className="thread">
        <div className="list-toolbar">
          <IconButton icon="arrow_back" label={t('mail.back')} onClick={back} />
        </div>
        <div className="banner banner--error" role="alert">
          <Icon name="error" />
          <div className="banner__text">
            <p className="body-medium">{t('mail.threadFailed', { reason: (q.error as Error).message })}</p>
          </div>
          <Button variant="text" onClick={() => void q.refetch()}>
            {t('banner.retry')}
          </Button>
        </div>
      </div>
    )
  if (!messages.length) return <EmptyState icon="mail" title={messageId ? t('mail.messageGone') : t('mail.threadGone')} body={<a href={mailHref(view)}>{t('mail.back')}</a>} />

  const inInbox = messages.filter((m) => m.folderKind === 'inbox')
  const archivable =
    folder === 'custom' ? messages.filter((m) => !m.folderKind) : isMixed(folder) ? messages.filter((m) => !m.folderKind || m.folderKind === 'inbox') : inInbox
  const threadTags = [...new Map(messages.flatMap((m) => m.tags).map((n) => [n.toLowerCase(), n])).values()]
  const tagged = (n: string) => messages.filter((m) => m.tags.some((x) => x.toLowerCase() === n.toLowerCase()))
  const notTrashed = messages.filter((m) => m.folderKind !== 'trash')
  const movable = messages.filter((m) => m.folderKind !== 'sent' && m.folderKind !== 'drafts' && m.folderKind !== 'trash')
  const snoozedHere = messages.filter((m) => m.snoozedUntil)
  const isExpanded = (m: MailMessage) => expanded.has(m.id) !== (m.id === latest?.id || !!initiallyUnread.current?.has(m.id))

  return (
    <div className="thread">
      <div className="list-toolbar">
        <IconButton icon="arrow_back" label={t('mail.back')} onClick={back} />
        {archivable.length > 0 && <IconButton icon="archive" label={t('mail.archive')} onClick={() => void mailActions.archive(archivable, 1).then(back)} />}
        {notTrashed.length > 0 ? (
          <IconButton icon="delete" label={t('mail.delete')} onClick={() => void mailActions.trash(notTrashed, 1).then((done) => done && back())} />
        ) : (
          messages.some((m) => canDeleteForever(m.accountId)) && (
            <IconButton
              icon="delete"
              label={t('mail.deleteForever')}
              onClick={() => {
                if (confirm(t('mail.confirmDeleteForever', { count: 1 }))) void mailActions.deleteForever(messages, 1).then(back)
              }}
            />
          )
        )}
        {viewingTrash && (
          <IconButton icon="inbox" label={folder === 'spam' ? t('mail.notSpam') : t('mail.restore')} onClick={() => void mailActions.moveToInbox(messages, 1).then(back)} />
        )}
        {unread.length > 0 ? (
          <IconButton icon="mark_email_read" label={t('mail.markRead')} onClick={() => void mailActions.setRead(unread, true)} />
        ) : (
          latest && <IconButton icon="mark_email_unread" label={t('mail.markUnread')} onClick={() => void mailActions.setRead([latest], false)} />
        )}
        {snoozedHere.length > 0 && <IconButton icon="alarm_off" label={t('mail.unsnooze')} onClick={() => void mailActions.unsnooze(snoozedHere, 1).then(back)} />}
        {movable.length > 0 && canSnooze(folder) && (
          <IconButton icon="snooze" label={snoozedHere.length ? t('mail.resnooze') : t('mail.snooze')} onClick={() => setSnoozingThread(true)} />
        )}
        {messages.some(conversationScope.move('archive')) && <IconButton icon="drive_file_move" label={t('mail.moveTo')} onClick={() => setMoving(true)} />}
        <IconButton icon="label" label={t('tags.action')} onClick={() => setTagging(true)} />
        {latest && !latest.isDraft && <IconButton icon="add_task" label={t('tasks.addFromMail')} onClick={() => setTaskFrom(latest)} />}
        <IconButton
          icon="print"
          label={t('mail.print')}
          onClick={() =>
            void printConversation(messages, latest?.subject ?? '').catch((e) =>
              useStatus.getState().toast({ tone: 'error', message: t('mail.printFailed', { reason: (e as Error).message }) }),
            )
          }
        />
        <span className="spacer" />
        {account && (
          <span className="thread__account body-small" style={{ borderColor: account.color }}>
            <AccountBadge color={account.color} label={accountLabel(account)} size={16} />
            {account.email}
          </span>
        )}
      </div>
      <h1 className="headline-small thread__subject">{latest?.subject || t('mail.noSubject')}</h1>
      {snoozedHere.length > 0 && (
        <p className="body-medium thread__snoozed">
          <Icon name="snooze" size={18} />
          {t('snooze.until', { time: fullDate(Math.min(...snoozedHere.map((m) => m.snoozedUntil!))) })}
        </p>
      )}
      {threadTags.length > 0 && (
        <div className="thread__tags">
          {threadTags.map((n) => (
            <TagChip key={n} name={n} tags={allTags} onRemove={() => void mailActions.setTags(tagged(n), [], [n])} />
          ))}
        </div>
      )}
      <ul className="messages">
        {messages.map((m) => (
          <MessageCard
            key={m.id}
            m={m}
            account={account}
            onAddTask={setTaskFrom}
            expanded={isExpanded(m)}
            onToggle={() =>
              setExpanded((s) => {
                const n = new Set(s)
                if (n.has(m.id)) n.delete(m.id)
                else n.add(m.id)
                return n
              })
            }
          />
        ))}
      </ul>
      {latest && !latest.isDraft && canSend(latest.accountId) && (
        <div className="thread__reply">
          <Button variant="outlined" icon="reply" onClick={() => void openReply(latest, 'reply')}>
            {t('mail.reply')}
          </Button>
          <Button variant="outlined" icon="reply_all" onClick={() => void openReply(latest, 'replyAll')}>
            {t('mail.replyAll')}
          </Button>
          <Button variant="outlined" icon="forward" onClick={() => void openReply(latest, 'forward')}>
            {t('mail.forward')}
          </Button>
        </div>
      )}
      {latest && !latest.isDraft && !canSend(latest.accountId) && defaultSendAccount() && (
        <div className="thread__reply">
          <Button variant="outlined" icon="forward" onClick={() => void openForwardFrom(latest)}>
            {t('mail.forward')}
          </Button>
        </div>
      )}
      {tagging && <TagDialog messages={messages} onClose={() => setTagging(false)} />}
      {taskFrom && <MailTaskDialog message={taskFrom} onClose={() => setTaskFrom(null)} />}
      <SnoozeDialog
        open={snoozingThread}
        onClose={() => setSnoozingThread(false)}
        onPick={(until) => {
          setSnoozingThread(false)
          void mailActions.snooze(movable, until, 1).then(back)
        }}
      />
      <MoveDialog
        open={moving}
        onClose={() => setMoving(false)}
        accountIds={[accountId]}
        onPick={(dest, name) => {
          setMoving(false)
          // Your replies in Sent go along too (see conversationScope.move).
          void mailActions.moveTo(messages.filter(conversationScope.move(dest)), dest, name).then(back)
        }}
      />
    </div>
  )
}

export function MailPage() {
  const { t } = useTranslation()
  const { params } = useLocation()
  const { view, thread } = parseMailParams(params)
  return (
    <div className="mail">
      <FolderNav view={view} />
      <section className="mail-main">
        <div className="mail-main__head compact-only">
          <FolderPicker view={view} />
        </div>
        {thread ? (
          <ThreadView
            key={`${thread.accountId}|${thread.threadId}|${thread.messageId ?? ''}`}
            view={view}
            accountId={thread.accountId}
            threadId={thread.threadId}
            messageId={thread.messageId}
          />
        ) : (
          <MailList view={view} />
        )}
      </section>
      <button type="button" className="fab fab--floating compact-only" onClick={() => openNew()} aria-label={t('compose.compose')}>
        <Icon name="edit" />
      </button>
    </div>
  )
}
