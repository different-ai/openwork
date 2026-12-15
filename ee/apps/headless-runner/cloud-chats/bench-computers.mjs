import { mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

// Distinct, read-only fixture runners. Only their shared notes contain the expected random receipts.
export async function checkComputers({ surface, computers, probe, input, waitFor, dispatch, requireThat, evidenceDir }) {
  requireThat(computers.length === 2 && ['id', 'label', 'note'].every(key =>
    computers.every(row => typeof row[key] === 'string' && row[key].trim()) &&
    new Set(computers.map(row => row[key])).size === computers.length), 'Expected two distinct registered fixture computers and receipts.')
  if (evidenceDir !== undefined) {
    requireThat(typeof evidenceDir === 'string' && isAbsolute(evidenceDir), 'Expected an absolute computer evidence directory.')
    await mkdir(evidenceDir, { recursive: true, mode: 0o700 })
  }

  const picker = '[data-testid="composer-computer-picker"]'
  const approval = '[data-cloud-approval="pending"]'
  const path = '/shared/notes.txt'
  const notes = computers.map(row => row.note)
  const press = label => input.clickTarget(surface, { role: 'button', label })
  const selected = (id, label) => probe((selector, id, label) => {
    const triggers = document.querySelectorAll(selector)
    const trigger = triggers[0]
    return triggers.length === 1 && Boolean(trigger.closest('header [data-session-header-computer-slot]')) &&
      trigger.checkVisibility({ visibilityProperty: true }) && trigger.dataset.computerSelected === id &&
      !trigger.matches(':disabled, [aria-busy="true"]') &&
      (label ? trigger.innerText.includes(label) : trigger.getAttribute('aria-label') === 'Choose computer')
  }, picker, id, label ?? null)
  const currentChat = () => probe(() => new URLSearchParams(location.search).get('chat'))
  const matchedReplies = (chat, count) => probe((chat, notes, count) => {
    if (new URLSearchParams(location.search).get('chat') !== chat) return false
    const thread = document.querySelector(`[data-remote-session-surface="cloud:${CSS.escape(chat)}"][data-remote-thread-state="idle"]`)
    const replies = [...(thread?.querySelectorAll('[data-remote-thread-transcript] [data-message-role="assistant"] [data-assistant-reply-prose]') ?? [])]
      .filter(node => node.checkVisibility({ visibilityProperty: true }))
    return replies.length === count && replies.every((reply, index) =>
      notes.every((note, target) => reply.innerText.includes(note) === (index === target)))
  }, chat, notes, count)

  await waitFor('one header picker in an empty chat', () => selected(''))
  let chat
  for (const [index, { id, label }] of computers.entries()) {
    await input.clickTarget(surface, { role: 'button', testId: 'composer-computer-picker' })
    const point = await waitFor('clickable authorized registered machine', () => probe((id, label) => {
      const row = document.querySelector(`[data-composer-computer-menu] [data-computer-id="${CSS.escape(id)}"]`)
      if (!row?.innerText.includes(label) || row.matches(':disabled, [aria-disabled="true"]')) return null
      const rect = row.getBoundingClientRect()
      const x = rect.left + rect.width / 2
      const y = rect.top + rect.height / 2
      return row.contains(document.elementFromPoint(x, y)) ? { x, y } : null
    }, id, label))
    await dispatch('mouseMoved', point)
    await dispatch('mousePressed', point, { button: 'left', buttons: 1, clickCount: 1 })
    await dispatch('mouseReleased', point, { button: 'left', buttons: 0, clickCount: 1 })
    await waitFor('bound computer in header', () => selected(id, label))
    if (chat) requireThat(await currentChat() === chat, 'Switching computers must not change the chat.')

    await input.clickTarget(surface, 'composer')
    await input.typeText(surface, `Read ${path}`)
    await press(/^Run task$/)
    const current = await waitFor('read permission in an open conversation', () => probe(approval => {
      if (!document.querySelector(approval)?.checkVisibility({ visibilityProperty: true })) return null
      return new URLSearchParams(location.search).get('chat')
    }, approval), 20_000)
    requireThat(!chat || current === chat, 'The follow-up must stay in the same chat.')
    chat = current
    await press(/^Request details$/)
    await waitFor('permission naming the selected computer and path', () => probe((approval, label, path) => {
      const panel = document.querySelector(approval)
      const title = panel && document.getElementById(panel.getAttribute('aria-labelledby'))
      const fields = [...(panel?.querySelectorAll('dl > div') ?? [])]
      return title?.innerText.trim() === `Let the agent read notes.txt on ${label}?` && fields.length === 2 &&
        fields.some(field => field.querySelector('dt')?.innerText === 'Computer' && field.querySelector('dd code')?.innerText === label) &&
        fields.some(field => field.querySelector('dt')?.innerText === 'Path' && field.querySelector('dd code')?.innerText === path)
    }, approval, label, path), 5_000)
    await press(/^Allow once$/)
    await waitFor('completed reply carrying only its selected computer receipt', () => matchedReplies(chat, index + 1), 60_000)
    await waitFor('selection available after task', () => selected(id, label))
    if (evidenceDir !== undefined) {
      const { data } = await surface.client.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
      requireThat(typeof data === 'string' && data.startsWith('iVBORw0KGgo'), 'Chrome did not return PNG evidence.')
      await writeFile(join(evidenceDir, `cloud-chat-computer-${index + 1}.png`), Buffer.from(data, 'base64'), { mode: 0o600 })
    }
  }

  await surface.client.send('Page.reload')
  const last = computers.at(-1)
  // Reload may invalidate an in-flight evaluation before the new document is ready.
  await waitFor('same selected computer after reload', () => selected(last.id, last.label).catch(() => false))
  await waitFor('both distinct receipts in the same chat after reload', () => matchedReplies(chat, computers.length))
  console.log('BENCH_COMPUTERS two approved reads, same chat, and reload passed')
}
