import i18n from '../i18n'
import { displayName, fullDate } from '../lib/format'
import { queryClient } from '../lib/queryClient'
import { useSettings } from '../settings/store'
import { providerFor } from './api'
import { escapeHtml, FRAME_CSS, sanitizeEmail } from './html'
import type { Address, Attachment, MailMessage } from './types'

/**
 * Prints a conversation: every message (collapsed ones too), with its sender, recipients, date and
 * attachment names. The page is built in a hidden block of the app's own document and everything
 * else is hidden while printing, which works in every browser (printing an iframe doesn't on iOS).
 * Each body sits in its own shadow root, so one email's styles can't restyle the others or the page.
 * Remote images follow the same rule as on screen: shown only for senders the user allowed.
 */
export async function printConversation(messages: MailMessage[], subject: string) {
  const t = i18n.t.bind(i18n)
  const allowedFrom = useSettings.getState().imagesAllowedFrom
  // Drafts are not part of what was said, unless there is nothing else.
  const sent = messages.filter((m) => !m.isDraft)
  const list = sent.length ? sent : messages
  // In a conversation, the trimmed history repeats the earlier messages; a lone message keeps it
  // (it may be a forwarded email).
  const keepQuoted = list.length === 1

  const extras = await Promise.all(
    list.map(async (m) => {
      const [inline, attachments] = await Promise.all([
        /\bsrc\s*=\s*["']?cid:/i.test(m.bodyHtml)
          ? queryClient.fetchQuery({
              queryKey: ['mail', 'inline', m.accountId, m.id],
              staleTime: Infinity,
              queryFn: () => providerFor(m.accountId).inlineImages(m.accountId, m.id),
            })
          : new Map<string, Blob>(),
        m.hasAttachments
          ? queryClient.fetchQuery({
              queryKey: ['mail', 'attachments', m.accountId, m.id],
              staleTime: Infinity,
              queryFn: () => providerFor(m.accountId).attachments(m.accountId, m.id),
            })
          : ([] as Attachment[]),
      ])
      return { inline, attachments }
    }),
  )

  document.getElementById('mv-print')?.remove()
  const urls: string[] = []
  const root = document.createElement('div')
  root.id = 'mv-print'
  const addresses = (as: Address[]) => as.map((a) => escapeHtml(a.name && a.name !== a.email ? `${a.name} <${a.email}>` : a.email)).join(', ')
  root.innerHTML = `<h1>${escapeHtml(subject || t('mail.noSubject'))}</h1><p class="mv-print__count">${escapeHtml(t('mail.printMessages', { count: list.length }))}</p>`

  list.forEach((m, i) => {
    const { inline, attachments } = extras[i]
    const inlineUrls = new Map<string, string>()
    inline.forEach((blob, cid) => {
      const u = URL.createObjectURL(blob)
      urls.push(u)
      inlineUrls.set(cid, u)
    })
    const clean = sanitizeEmail(m.bodyHtml, { allowRemoteImages: allowedFrom.includes(m.from.email.toLowerCase()), inlineImages: inlineUrls })
    const files = attachments.filter((a) => !a.isInline)
    const section = document.createElement('section')
    section.className = 'mv-print__message'
    section.innerHTML =
      `<dl>` +
      `<dt>${escapeHtml(t('mail.printFrom'))}</dt><dd><strong>${escapeHtml(displayName(m.from))}</strong> &lt;${escapeHtml(m.from.email)}&gt;</dd>` +
      (m.to.length ? `<dt>${escapeHtml(t('mail.printTo'))}</dt><dd>${addresses(m.to)}</dd>` : '') +
      (m.cc.length ? `<dt>${escapeHtml(t('mail.printCc'))}</dt><dd>${addresses(m.cc)}</dd>` : '') +
      `<dt>${escapeHtml(t('mail.printDate'))}</dt><dd>${escapeHtml(fullDate(m.date))}</dd>` +
      (files.length ? `<dt>${escapeHtml(t('mail.attachments'))}:</dt><dd>${files.map((a) => escapeHtml(a.name)).join(', ')}</dd>` : '') +
      `</dl>`
    const host = document.createElement('div')
    host.className = 'mv-print__body'
    const shadow = host.attachShadow({ mode: 'open' })
    shadow.innerHTML =
      `<style>:host{display:block;color:#202124;font:14px/1.5 Roboto,Arial,sans-serif;overflow-wrap:anywhere;}${FRAME_CSS}` +
      `.mv-trimmed{color:#5f6368;font-style:italic;}img[data-blocked]{display:none;}</style><style>${clean.css}</style><div>${clean.body}</div>`
    const quoted = shadow.querySelector<HTMLElement>('.mv-quoted')
    if (quoted) {
      quoted.hidden = !keepQuoted
      if (!keepQuoted) quoted.insertAdjacentHTML('afterend', `<p class="mv-trimmed">${escapeHtml(t('mail.printTrimmed'))}</p>`)
    }
    section.appendChild(host)
    root.appendChild(section)
  })

  document.body.appendChild(root)
  document.documentElement.classList.add('is-printing')
  const cleanup = () => {
    window.removeEventListener('afterprint', cleanup)
    document.documentElement.classList.remove('is-printing')
    root.remove()
    urls.forEach((u) => URL.revokeObjectURL(u))
  }
  window.addEventListener('afterprint', cleanup)

  // Wait (briefly) for images, so they are on the paper.
  const images = [...root.querySelectorAll<HTMLElement>('.mv-print__body')].flatMap((h) => [...h.shadowRoot!.querySelectorAll('img')])
  await Promise.race([
    Promise.all(
      images.map(
        (img) =>
          img.complete ||
          new Promise((r) => {
            img.addEventListener('load', r, { once: true })
            img.addEventListener('error', r, { once: true })
          }),
      ),
    ),
    new Promise((r) => setTimeout(r, 5000)),
  ])
  window.print()
}
